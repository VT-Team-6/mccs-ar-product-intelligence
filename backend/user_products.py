"""Business logic for a shopper's likes and product history.

Every function takes an explicit ``user_id`` and a connection, and never reads
request or authentication state. The routers pass the signed-in user's id today;
a future ``/api/users/{user_id}/...`` route can call the same functions without
these queries being duplicated. Ownership is enforced here by always filtering
on ``user_id``, so no caller can read or change another user's rows by accident.
"""

from typing import Any, Literal

from psycopg import Connection, sql

from pagination import InvalidCursor, decode_cursor, encode_cursor
from color_view import apply_option, option_for

# Columns every product response carries, aliased so the joins below can use a
# bare `p` for products. Keeps responses the same shape as GET /api/products/{id}.
# store_inventory is built by _product_columns() and joins inventory at the
# resolved store.
_PRODUCT_COLUMNS = (
    "p.product_id, p.name, p.brand, p.product_type, p.category, p.fit, s.average_rating AS rating, "
    "p.description, p.image_url, p.created_at, p.updated_at"
)
_PRODUCT_KEYS = (
    "product_id", "name", "brand", "product_type", "category", "fit",
    "rating", "description", "image_url", "created_at", "updated_at", "store_inventory",
)

# The store-scoped inventory join. sql.Literal safely embeds store_id here,
# avoiding positional-parameter ordering mistakes where same-length,
# incorrectly ordered parameters could bind without raising an error.
_STORE_INVENTORY = """
    CASE WHEN i.product_id IS NULL OR i.status = 'pending' THEN NULL ELSE
        json_build_object(
            'store_id', i.store_id,
            'price',    i.price,
            'quantity', i.quantity,
            'in_stock', i.quantity > 0 AND i.status = 'active',
            'status',   i.status
        )
    END AS store_inventory
"""


def _store_inventory_join(store_id: int | None) -> sql.Composed:
    return sql.SQL(
        "LEFT JOIN inventory i"
        " ON i.product_id = p.product_id AND i.store_id = {}"
    ).format(sql.Literal(store_id))


def _product_columns(store_id: int | None) -> sql.Composed:
    """Product columns plus the nested store_inventory, scoped to one store."""
    return sql.SQL("{}, {}").format(
        sql.SQL(_PRODUCT_COLUMNS),
        sql.SQL(_STORE_INVENTORY),
    )


# Interactions the client may report itself. Like changes are recorded by
# set_liked, so a client cannot forge them.
CLIENT_INTERACTIONS = ("scanned", "viewed", "viewed-from-search", "viewed-from-recommendation")


LikedSort = Literal["recent", "name", "rating", "price"]

# Newest like first, then stable tie-breakers so keyset paging never skips or
# repeats a row when two products share a sort value.
# A liked color/size sorts by its own price (look.price), else the product's.
_LIKE_PRICE = "COALESCE(look.price, i.price)"
_SORT_ORDERS = {
    "recent": "lit.liked_at DESC, lit.like_id DESC",
    "name": "p.name ASC, lit.like_id ASC",
    "rating": "s.average_rating DESC NULLS LAST, lit.like_id ASC",
    "price": f"{_LIKE_PRICE} ASC NULLS LAST, lit.like_id ASC",
}

NO_STORE_SORT_DETAIL = "Select a store to sort by price."
CURSOR_STORE_MISMATCH_DETAIL = "Cursor does not match the selected store."


class UserProductError(Exception):
    """A caller-correctable problem, mapped to an HTTP status by the router.

    The service stays HTTP-agnostic so it can be reused from a future non-HTTP
    caller; ``status`` says what a web caller should return.
    """

    def __init__(self, detail: str, status: int = 422):
        super().__init__(detail)
        self.detail = detail
        self.status = status


def _fetch_product(conn: Connection, product_id: int, store_id: int | None = None) -> dict:
    row = conn.execute(
        sql.SQL("SELECT {columns} FROM products p"
                " LEFT JOIN product_review_stats s ON s.product_id = p.product_id"
                " {inventory_join}"
                " WHERE p.product_id = %s AND p.deleted_at IS NULL").format(
            columns=_product_columns(store_id),
            inventory_join=_store_inventory_join(store_id),
        ),
        (product_id,),
    ).fetchone()
    if row is None:
        raise UserProductError(f"Product {product_id} not found", status=404)
    return row


def _escape_like(text: str) -> str:
    """Make user text safe inside an ILIKE pattern (same rules as /api/search)."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _text_filter(query: str | None) -> tuple[str, tuple]:
    """A WHERE fragment matching the typed text against product text fields."""
    if not query or not query.strip():
        return "", ()
    pattern = f"%{_escape_like(query.strip())}%"
    return (
        " AND (p.name ILIKE %s OR p.brand ILIKE %s OR p.product_type ILIKE %s)",
        (pattern, pattern, pattern),
    )


def _resume_after(sort: LikedSort, values: dict[str, Any]) -> tuple[str, tuple]:
    """The WHERE fragment that resumes a sorted list right after a cursor row.

    Mirrors _SORT_ORDERS, including each sort's direction and how NULL
    rating/price values sort last. Price resumes on the inventory price at the
    cursor's store (i.price).
    """
    last = values["v"]
    like_id = values["id"]

    # Rating sort: best first (DESC NULLS LAST)
    if sort == "rating":
        column = "s.average_rating"
        if last is None:
            # Sort remaining NULLS by product_id ascending.
            return f" AND ({column} IS NULL AND lit.like_id > %s)", (like_id,)
        return (
            f" AND ({column} < %s"
            f" OR ({column} = %s AND lit.like_id > %s)"
            f" OR {column} IS NULL)",
            (last, last, like_id),
        )

    # Price sort: cheapest first (ASC NULLS LAST) 
    if sort == "price":
        column = _LIKE_PRICE
        if last is None:
            return f" AND ({column} IS NULL AND lit.like_id > %s)", (like_id,)
        return (
            f" AND ({column} > %s"
            f" OR ({column} = %s AND lit.like_id > %s)"
            f" OR {column} IS NULL)",
            (last, last, like_id),
        )

    # Recent sort
    if sort == "recent":
        return (
            " AND (lit.liked_at < %s"
            " OR (lit.liked_at = %s AND lit.like_id < %s))",
            (last, last, like_id),
        )

    # Alphabetical sort
    return (
        " AND (p.name > %s OR (p.name = %s AND lit.like_id > %s))",
        (last, last, like_id),
    )


def _cursor_for(last_row: dict, sort: LikedSort, store_id: int | None) -> str:
    if sort == "recent":
        value = last_row["liked_at"].isoformat()
    elif sort == "name":
        value = last_row["name"]
    elif sort == "price":
        # store_inventory is None whenever the store has no row for the
        # product
        value = last_row["sort_price"]
    else:
        value = last_row["rating"]
    return encode_cursor({"v": value, "id": last_row["like_id"], "s": store_id})


def _page(rows: list[dict], limit: int) -> tuple[list[dict], bool]:
    """Trim the look-ahead row and report whether another page exists."""
    return rows[:limit], len(rows) > limit


def _product_from_row(row: dict, is_liked: bool) -> dict:
    """Extract the product fields from a row and add the user's like state."""
    return {**{key: row[key] for key in _PRODUCT_KEYS}, "is_liked": bool(is_liked)}


def get_product_for_user(
    conn: Connection, user_id: int, product_id: int, store_id: int | None = None
) -> dict:
    """One product plus this user's like state: ``is_liked`` when any color/size
    is liked, and ``liked_options`` saying which (color and size, either may be null)."""
    product = _fetch_product(conn, product_id, store_id)
    liked = conn.execute(
        "SELECT color, size FROM user_product_likes WHERE user_id = %s AND product_id = %s"
        " ORDER BY liked_at, like_id",
        (user_id, product_id),
    ).fetchall()
    return {**product, "is_liked": bool(liked), "liked_options": [dict(row) for row in liked]}


def list_liked_products(
    conn: Connection,
    user_id: int,
    query: str | None,
    sort: LikedSort,
    limit: int,
    cursor: str | None,
    store_id: int | None = None,
) -> tuple[list[dict], str | None]:
    """One page of currently liked products, most recently liked first by default.

    ``query`` only narrows this user's likes; it never searches the catalog.
    ``sort=price`` orders by the inventory price at ``store_id`` and requires a
    store: without one, every row would sort as NULL (all equal) instead of
    failing, so the request is rejected up front.
    """
    if sort == "price" and store_id is None:
        raise UserProductError(NO_STORE_SORT_DETAIL, status=400)

    filter_sql, filter_params = _text_filter(query)
    sql_text = sql.SQL("""
        SELECT {columns}, lit.like_id, lit.liked_at,
               lit.color AS liked_color, lit.size AS liked_size,
               {like_price} AS sort_price
        FROM user_product_likes lit
        JOIN products p ON p.product_id = lit.product_id
        LEFT JOIN product_review_stats s
            ON s.product_id = p.product_id
        {inventory_join}
        -- The liked color/size's own price at the store, for sorting by price
        LEFT JOIN LATERAL (
            SELECT min(vs.price) AS price
              FROM variant_stock vs
              JOIN product_variants v ON v.variant_id = vs.variant_id
             WHERE (lit.color IS NOT NULL OR lit.size IS NOT NULL)
               AND v.product_id = p.product_id AND vs.store_id = i.store_id
               AND vs.status = 'active'
               AND (lit.color IS NULL OR lower(v.color) = lower(lit.color))
               AND (lit.size IS NULL OR lower(v.size) = lower(lit.size))
        ) look ON true
        WHERE lit.user_id = %s AND p.deleted_at IS NULL{filter_sql}
    """).format(
        columns=_product_columns(store_id),
        inventory_join=_store_inventory_join(store_id),
        like_price=sql.SQL(_LIKE_PRICE),
        filter_sql=sql.SQL(filter_sql),
    )
    params: tuple = (user_id, *filter_params)

    # Add a WHERE clause to resume after the last row of the previous page, if any.
    if cursor:
        try:
            values = decode_cursor(cursor, ("v", "id", "s"))
        except InvalidCursor as error:
            raise UserProductError(str(error), status=400) from error
        # A price cursor is store-scoped: resuming store A's cursor under
        # store B would skip or repeat rows, so the mismatch is rejected
        # instead of silently accepted.
        if sort == "price" and values.get("s") != store_id:
            raise UserProductError(CURSOR_STORE_MISMATCH_DETAIL, status=400)
        resume_sql, resume_params = _resume_after(sort, values)
        sql_text += sql.SQL(resume_sql)
        params = (*params, *resume_params)

    sql_text += sql.SQL(f" ORDER BY {_SORT_ORDERS[sort]} LIMIT %s")
    rows, has_more = _page(conn.execute(sql_text, (*params, limit + 1)).fetchall(), limit)
    next_cursor = _cursor_for(rows[-1], sort, store_id) if has_more else None
    # Each like shows its color/size: that one's first photo, price and stock
    items = [
        apply_option(conn, row, row["liked_color"], store_id, row["liked_size"])
        for row in rows
    ]
    for item in items:
        item.pop("sort_price", None)
    # return the rows and a cursor for the last row if there is another page, else None
    return items, next_cursor


def list_product_history(
    conn: Connection,
    user_id: int,
    query: str | None,
    limit: int,
    cursor: str | None,
    store_id: int | None = None,
) -> tuple[list[dict], str | None]:
    """Viewed and scanned products, newest first, each color/size once.

    The White and Black Air Force 1 are two entries; viewing one again moves
    it to the top instead of listing it twice. Every event stays stored, and
    likes and unlikes are left out of this list.
    ``is_liked`` says whether that color/size is liked (or the whole product).
    """
    filter_sql, filter_params = _text_filter(query)
    sql_text = sql.SQL("""
        WITH latest AS (
            SELECT DISTINCT ON (h.product_id, lower(COALESCE(h.color, '')), lower(COALESCE(h.size, '')))
                   h.history_id
              FROM user_product_history h
             WHERE h.user_id = %s AND h.interaction::text IN {views}
             ORDER BY h.product_id, lower(COALESCE(h.color, '')), lower(COALESCE(h.size, '')),
                      h.occurred_at DESC, h.history_id DESC
        )
        SELECT
            h.history_id,
            h.interaction::text AS interaction,
            h.occurred_at,
            h.store_id,
            st.name AS store_name,
            h.price_at_interaction,
            h.color AS viewed_color,
            h.size AS viewed_size,
            {columns},
            lit.user_id IS NOT NULL AS is_liked
        FROM latest
        JOIN user_product_history h ON h.history_id = latest.history_id
        JOIN products p
            ON p.product_id = h.product_id
        LEFT JOIN product_review_stats s
            ON s.product_id = p.product_id
        LEFT JOIN stores st
            ON st.store_id = h.store_id
        -- This color/size liked, or the product as a whole
        LEFT JOIN LATERAL (
            SELECT l.user_id FROM user_product_likes l
             WHERE l.product_id = p.product_id AND l.user_id = %s
               AND ((l.color IS NULL AND l.size IS NULL)
                 OR (lower(COALESCE(l.color, '')) = lower(COALESCE(h.color, ''))
                     AND lower(COALESCE(l.size, '')) = lower(COALESCE(h.size, ''))))
             LIMIT 1
        ) lit ON true
        {inventory_join}
        WHERE p.deleted_at IS NULL
          {filter_sql}
    """).format(
        columns=_product_columns(store_id),
        inventory_join=_store_inventory_join(store_id),
        views=sql.SQL(_VIEWS),
        filter_sql=sql.SQL(filter_sql),
    )
    params: tuple = (user_id, user_id, *filter_params)

    # Resume after the last entry of the previous page
    if cursor:
        try:
            values = decode_cursor(cursor, ("at", "id"))
        except InvalidCursor as error:
            raise UserProductError(str(error), status=400) from error
        sql_text += sql.SQL(
            " AND (h.occurred_at < %s"
            " OR (h.occurred_at = %s AND h.history_id < %s))"
        )
        params = (*params, values["at"], values["at"], values["id"])

    sql_text += sql.SQL(" ORDER BY h.occurred_at DESC, h.history_id DESC LIMIT %s")
    rows, has_more = _page(conn.execute(sql_text, (*params, limit + 1)).fetchall(), limit)

    # build the response items and a cursor for the last row if there is another page, else None
    items = [
        {
            "history_id": row["history_id"],
            "interaction": row["interaction"],
            "occurred_at": row["occurred_at"],
            "store_id": row["store_id"],
            "store_name": row["store_name"],
            "price_at_interaction": row["price_at_interaction"],
            "color": row["viewed_color"],
            "size": row["viewed_size"],
            # Shown in the color/size it was viewed in: that one's photo and price
            "product": apply_option(
                conn, _product_from_row(row, row["is_liked"]), row["viewed_color"], store_id, row["viewed_size"]
            ),
        }
        for row in rows
    ]
    next_cursor = None
    if has_more and rows:
        last = rows[-1]
        next_cursor = encode_cursor(
            {"at": last["occurred_at"].isoformat(), "id": last["history_id"]}
        )
    # returns the items and a cursor for the last row if there is another page, else None
    return items, next_cursor


def set_liked(
    conn: Connection,
    user_id: int,
    product_id: int,
    liked: bool,
    store_id: int | None = None,
    color: str | None = None,
    size: str | None = None,
) -> dict:
    """Like or unlike a product in one color/size, recording a history event on a real change.

    Each color of a shoe and each size of coffee is its own like (see
    color_view.option_for); a shoe size is ignored. Liking one replaces a like
    of the product as a whole. Unliking a color/size removes that one (and a
    whole-product like); unliking without one removes every like of the product.

    Idempotent: repeating a like or an unlike writes nothing. Unliking never
    removes history, so the timeline still shows the earlier interaction.
    """
    product = _fetch_product(conn, product_id, store_id)
    color, size = option_for(product["category"], color, size)
    has_option = color is not None or size is not None

    if liked:
        if has_option:
            # Liked from a list earlier without picking one: now it's this one
            conn.execute(
                "DELETE FROM user_product_likes WHERE user_id = %s AND product_id = %s"
                " AND color IS NULL AND size IS NULL",
                (user_id, product_id),
            )
        added = conn.execute(
            """
            INSERT INTO user_product_likes (product_id, user_id, color, size)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (user_id, product_id, (COALESCE(lower(color), '')), (COALESCE(lower(size), '')))
            DO NOTHING
            RETURNING like_id
            """,
            (product_id, user_id, color, size),
        ).fetchone()
        if added:
            _append_history(conn, user_id, product_id, "liked", store_id, color, size)
    else:
        if has_option:
            removed = conn.execute(
                """
                DELETE FROM user_product_likes
                 WHERE user_id = %s AND product_id = %s
                   AND ((color IS NULL AND size IS NULL)
                     OR (COALESCE(lower(color), '') = COALESCE(lower(%s), '')
                         AND COALESCE(lower(size), '') = COALESCE(lower(%s), '')))
                RETURNING like_id
                """,
                (user_id, product_id, color, size),
            ).fetchall()
        else:
            removed = conn.execute(
                "DELETE FROM user_product_likes WHERE user_id = %s AND product_id = %s RETURNING like_id",
                (user_id, product_id),
            ).fetchall()
        if removed:
            _append_history(conn, user_id, product_id, "unliked", store_id, color, size)

    return get_product_for_user(conn, user_id, product_id, store_id)


def record_interaction(
    conn: Connection,
    user_id: int,
    product_id: int,
    interaction: str,
    store_id: int | None = None,
    color: str | None = None,
    size: str | None = None,
) -> dict:
    """Append a client-reported interaction event, in the color/size on screen, and return it."""
    if interaction not in CLIENT_INTERACTIONS:
        raise UserProductError(
            f"Interaction must be one of: {', '.join(CLIENT_INTERACTIONS)}"
        )
    product = _fetch_product(conn, product_id, store_id)
    color, size = option_for(product["category"], color, size)
    return _append_history(conn, user_id, product_id, interaction, store_id, color, size)


# The price of a color/size at a store when it has its own, else the product's
_OPTION_PRICE = """
    COALESCE(
        (SELECT min(vs.price) FROM variant_stock vs
           JOIN product_variants v ON v.variant_id = vs.variant_id
          WHERE v.product_id = {pid} AND vs.store_id = {store} AND vs.status = 'active'
            AND ({color}::text IS NOT NULL OR {size}::text IS NOT NULL)
            AND ({color}::text IS NULL OR lower(v.color) = lower({color}))
            AND ({size}::text IS NULL OR lower(v.size) = lower({size}))),
        (SELECT price FROM inventory WHERE product_id = {pid} AND store_id = {store})
    )
"""

_VIEWS = "('scanned', 'viewed', 'viewed-from-search', 'viewed-from-recommendation')"


def _append_history(
    conn: Connection,
    user_id: int,
    product_id: int,
    interaction: str,
    store_id: int | None = None,
    color: str | None = None,
    size: str | None = None,
) -> dict:
    """Insert a history row with a snapshot of the store and price at the time of the event.

    The price resolves in the same statement, so the snapshot equals what the
    user saw (the color/size's own price when it has one): NULL when no store
    was selected or the store does not carry the product, without a separate
    lookup. Both fields are nullable by design.
    """
    price = _OPTION_PRICE.format(pid="%(pid)s", store="%(store)s", color="%(color)s", size="%(size)s")
    return conn.execute(
        f"""
        INSERT INTO user_product_history
            (product_id, user_id, interaction, store_id, price_at_interaction, color, size)
        VALUES (%(pid)s, %(uid)s, %(interaction)s, %(store)s, {price}, %(color)s::text, %(size)s::text)
        RETURNING history_id, interaction::text AS interaction, occurred_at,
                  store_id, price_at_interaction, color, size
        """,
        {"pid": product_id, "uid": user_id, "interaction": interaction, "store": store_id,
         "color": color, "size": size},
    ).fetchone()
