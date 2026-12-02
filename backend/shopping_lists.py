"""Shopping-list database"""

from psycopg import Connection

import store_selection

class ShoppingListError(Exception):
    def __init__(self, detail: str, status: int = 400):
        super().__init__(detail)
        self.detail = detail
        self.status = status

def _owned_list(conn: Connection, user_id: int, list_id: int) -> dict:
    row = conn.execute(
        """
        SELECT shopping_list_id, user_id, name, is_active,
               created_at, updated_at
        FROM shopping_lists
        WHERE shopping_list_id = %s AND user_id = %s
        """,
        (list_id, user_id),
    ).fetchone()
    if row is None:
        raise ShoppingListError("Shopping list not found", 404)
    return row

def list_lists(conn: Connection, user_id: int) -> list[dict]:
    """All of this customer's lists, with their item counts."""
    return conn.execute(
        """
        SELECT l.shopping_list_id, l.name, l.is_active,
               l.created_at, l.updated_at,
               -- Counted by quantity: 5 of the same shampoo are 5 items
               COALESCE(SUM(i.quantity), 0)::int AS total_items,
               COALESCE(SUM(i.quantity) FILTER (WHERE i.is_completed), 0)::int AS completed_items
        FROM shopping_lists l
        LEFT JOIN shopping_list_items i
            ON i.shopping_list_id = l.shopping_list_id
        WHERE l.user_id = %s
        GROUP BY l.shopping_list_id
        ORDER BY l.is_active DESC, l.created_at DESC,
                 l.shopping_list_id DESC
        """,
        (user_id,),
    ).fetchall()

def get_list(conn: Connection, user_id: int, list_id: int) -> dict:
    """One owned list and its products, including completion statuses.

    Each item is priced at the shopper's selected store: the exact size/color's
    price, else the lowest price of the picked color (or of the product), with
    ``price_varies`` when that's a "from" price. ``estimated_total`` adds up
    price x quantity for the priced items. MCCS exchanges don't charge sales
    tax, so there's no tax to add.
    """
    shopping_list = dict(_owned_list(conn, user_id, list_id))
    store_id = store_selection.resolve_store_id(conn, user_id, None)

    items = conn.execute(
        """
        SELECT i.shopping_list_item_id, i.product_id,
               i.is_completed, i.added_at, i.quantity,
               p.name, p.brand, p.product_type,
               i.variant_id,
               COALESCE(v.color, i.color) AS variant_color, v.size AS variant_size,
               -- The picked color's first photo, else the main photo
               COALESCE(
                   (SELECT pi.image_url FROM product_images pi
                     WHERE pi.product_id = i.product_id
                       AND lower(pi.color) = lower(COALESCE(v.color, i.color))
                     ORDER BY pi.image_id LIMIT 1),
                   p.image_url
               ) AS image_url,
               price.unit_price,
               COALESCE(price.price_varies, FALSE) AS price_varies
        FROM shopping_list_items i
        JOIN products p ON p.product_id = i.product_id
        LEFT JOIN product_variants v ON v.variant_id = i.variant_id
        LEFT JOIN inventory inv
            ON inv.product_id = i.product_id AND inv.store_id = %(store)s
        -- The price at the shopper's store: the exact size/color, else the
        -- lowest of the picked color (or any), selling sizes only
        LEFT JOIN LATERAL (
            SELECT COALESCE(min(vs.price), inv.price) AS unit_price,
                   count(DISTINCT vs.price) > 1 AS price_varies
              FROM product_variants pv
              JOIN variant_stock vs
                ON vs.variant_id = pv.variant_id AND vs.store_id = %(store)s
               AND vs.status = 'active'
             WHERE pv.product_id = i.product_id
               AND (i.variant_id IS NULL OR pv.variant_id = i.variant_id)
               AND (i.variant_id IS NOT NULL OR COALESCE(v.color, i.color) IS NULL
                    OR lower(pv.color) = lower(COALESCE(v.color, i.color)))
        ) price ON %(store)s::int IS NOT NULL
        WHERE i.shopping_list_id = %(list)s
        ORDER BY i.is_completed ASC, i.added_at ASC,
                 i.shopping_list_item_id ASC
        """,
        {"store": store_id, "list": list_id},
    ).fetchall()

    priced = [item for item in items if item["unit_price"] is not None]
    shopping_list["store_id"] = store_id
    shopping_list["estimated_total"] = round(
        sum(float(item["unit_price"]) * (item["quantity"] or 1) for item in priced), 2
    ) if priced else None
    # Some rows are "from" prices or have no price here, so the total is an estimate
    shopping_list["total_is_estimate"] = any(item["price_varies"] for item in items) or len(priced) < len(items)
    shopping_list["items"] = items
    # Counted by quantity: 5 of the same shampoo are 5 items
    shopping_list["total_items"] = sum(item["quantity"] or 1 for item in items)
    shopping_list["completed_items"] = sum(
        (item["quantity"] or 1) for item in items if item["is_completed"]
    )
    return shopping_list

def create_list(conn: Connection, user_id: int, name: str) -> dict:
    """Create a shopping list and make it the customer's active list."""
    clean_name = name.strip()

    if not clean_name or len(clean_name) > 100:
        raise ShoppingListError(
            "List name must be 1 to 100 characters"
        )

    # Serialize changes to this customer's active list.
    conn.execute(
        """
        SELECT user_id
        FROM users
        WHERE user_id = %s
        FOR UPDATE
        """,
        (user_id,),
    ).fetchone()

    # Deactivate any previously active list.
    conn.execute(
        """
        UPDATE shopping_lists
        SET is_active = FALSE,
            updated_at = NOW()
        WHERE user_id = %s
          AND is_active = TRUE
        """,
        (user_id,),
    )

    # The newly created list is always active.
    created = conn.execute(
        """
        INSERT INTO shopping_lists (user_id, name, is_active)
        VALUES (%s, %s, TRUE)
        RETURNING shopping_list_id
        """,
        (user_id, clean_name),
    ).fetchone()

    return get_list(
        conn,
        user_id,
        created["shopping_list_id"],
    )

def rename_list(conn: Connection, user_id: int, list_id: int, name: str) -> dict:
    """Give one of the customer's lists a new name."""
    _owned_list(conn, user_id, list_id)
    clean_name = name.strip()
    if not clean_name or len(clean_name) > 100:
        raise ShoppingListError("List name must be 1 to 100 characters")
    conn.execute(
        "UPDATE shopping_lists SET name = %s, updated_at = NOW() WHERE shopping_list_id = %s",
        (clean_name, list_id),
    )
    return get_list(conn, user_id, list_id)


def delete_list(conn: Connection, user_id: int, list_id: int) -> dict:
    """Delete one of the customer's lists and its items. If it was the active
    list, their most recently updated other list becomes active, so scanning
    in the store still has a list to check off. Returns the list now active
    (or None when it was their last one)."""
    deleted = _owned_list(conn, user_id, list_id)
    # Serialize with creating/activating lists
    conn.execute("SELECT user_id FROM users WHERE user_id = %s FOR UPDATE", (user_id,)).fetchone()
    conn.execute("DELETE FROM shopping_lists WHERE shopping_list_id = %s", (list_id,))

    active = conn.execute(
        "SELECT shopping_list_id FROM shopping_lists WHERE user_id = %s AND is_active",
        (user_id,),
    ).fetchone()
    if active is None and deleted["is_active"]:
        active = conn.execute(
            """
            SELECT shopping_list_id FROM shopping_lists
             WHERE user_id = %s ORDER BY updated_at DESC, shopping_list_id DESC LIMIT 1
            """,
            (user_id,),
        ).fetchone()
        if active is not None:
            conn.execute(
                "UPDATE shopping_lists SET is_active = TRUE, updated_at = NOW() WHERE shopping_list_id = %s",
                (active["shopping_list_id"],),
            )
    return {
        "deleted_list_id": list_id,
        "active_list_id": active["shopping_list_id"] if active else None,
    }


def activate_list(conn: Connection, user_id: int, list_id: int) -> dict:
    """Make this the customer's only active list."""
    _owned_list(conn, user_id, list_id)

    # Serialize activation with other list creation/activation requests.
    conn.execute(
        "SELECT user_id FROM users WHERE user_id = %s FOR UPDATE",
        (user_id,),
    ).fetchone()

    conn.execute(
        """
        UPDATE shopping_lists
        SET is_active = FALSE, updated_at = NOW()
        WHERE user_id = %s AND is_active = TRUE
          AND shopping_list_id <> %s
        """,
        (user_id, list_id),
    )
    conn.execute(
        """
        UPDATE shopping_lists
        SET is_active = TRUE, updated_at = NOW()
        WHERE shopping_list_id = %s AND user_id = %s
          AND is_active = FALSE
        """,
        (list_id, user_id),
    )
    return get_list(conn, user_id, list_id)

MAX_QUANTITY = 99


def add_item(
    conn: Connection, user_id: int, list_id: int, product_id: int,
    variant_id: int | None = None, color: str | None = None, quantity: int = 1,
) -> dict:
    """Add a catalog product in a color/size, without resetting check-off.

    variant_id is the exact color and size picked; color alone is a color in
    any size; neither is any color and size. The same product with the same
    pick adds to that row's quantity (up to 99) instead of a second row.
    """
    _owned_list(conn, user_id, list_id)
    if not 1 <= quantity <= MAX_QUANTITY:
        raise ShoppingListError(f"Quantity must be 1 to {MAX_QUANTITY}")

    product = conn.execute(
        """
        SELECT product_id FROM products
        WHERE product_id = %s AND deleted_at IS NULL
        """,
        (product_id,),
    ).fetchone()
    if product is None:
        raise ShoppingListError("Product not found", 404)
    color = (color or "").strip() or None
    if variant_id is not None:
        variant = conn.execute(
            "SELECT color FROM product_variants WHERE variant_id = %s AND product_id = %s",
            (variant_id, product_id),
        ).fetchone()
        if variant is None:
            raise ShoppingListError("That size or color isn't available for this product", 404)
        color = variant["color"]
    elif color is not None:
        known = conn.execute(
            "SELECT color FROM product_variants WHERE product_id = %s AND lower(color) = lower(%s) LIMIT 1",
            (product_id, color),
        ).fetchone()
        if known is None:
            raise ShoppingListError("That color isn't available for this product", 404)
        color = known["color"]

    conn.execute(
        """
        INSERT INTO shopping_list_items (shopping_list_id, product_id, variant_id, color, quantity)
        VALUES (%s, %s, %s, %s, %s)
        ON CONFLICT (shopping_list_id, product_id, (COALESCE(variant_id, 0)), (COALESCE(lower(color), '')))
            DO UPDATE SET quantity = LEAST(%s, shopping_list_items.quantity + EXCLUDED.quantity)
        """,
        (list_id, product_id, variant_id, color, quantity, MAX_QUANTITY),
    )
    conn.execute(
        "UPDATE shopping_lists SET updated_at = NOW() WHERE shopping_list_id = %s",
        (list_id,),
    )
    return get_list(conn, user_id, list_id)


def set_item_quantity(
    conn: Connection, user_id: int, list_id: int, item_id: int, quantity: int
) -> dict:
    """Set how many of one row; removing it is a separate call."""
    _owned_list(conn, user_id, list_id)
    if not 1 <= quantity <= MAX_QUANTITY:
        raise ShoppingListError(f"Quantity must be 1 to {MAX_QUANTITY}")
    updated = conn.execute(
        "UPDATE shopping_list_items SET quantity = %s"
        " WHERE shopping_list_id = %s AND shopping_list_item_id = %s RETURNING shopping_list_item_id",
        (quantity, list_id, item_id),
    ).fetchone()
    if updated is None:
        raise ShoppingListError("That item is not on this list", 404)
    conn.execute(
        "UPDATE shopping_lists SET updated_at = NOW() WHERE shopping_list_id = %s",
        (list_id,),
    )
    return get_list(conn, user_id, list_id)

def set_item_completion(
    conn: Connection,
    user_id: int,
    list_id: int,
    item_id: int,
    completed: bool,
) -> dict:
    """Manually check or uncheck exactly one row (product, color, size) in an owned list."""
    _owned_list(conn, user_id, list_id)

    updated = conn.execute(
        """
        UPDATE shopping_list_items
        SET is_completed = %s
        WHERE shopping_list_id = %s AND shopping_list_item_id = %s
        RETURNING shopping_list_item_id
        """,
        (completed, list_id, item_id),
    ).fetchone()

    if updated is None:
        raise ShoppingListError("That item is not on this list", 404)

    conn.execute(
        """
        UPDATE shopping_lists SET updated_at = NOW()
        WHERE shopping_list_id = %s
        """,
        (list_id,),
    )

    return get_list(conn, user_id, list_id)

def remove_item(
    conn: Connection, user_id: int, list_id: int, item_id: int
) -> dict:
    """Remove one row without changing any other item."""
    _owned_list(conn, user_id, list_id)

    deleted = conn.execute(
        """
        DELETE FROM shopping_list_items
        WHERE shopping_list_id = %s AND shopping_list_item_id = %s
        RETURNING shopping_list_item_id
        """,
        (list_id, item_id),
    ).fetchone()

    if deleted is None:
        raise ShoppingListError("That item is not on this list", 404)

    conn.execute(
        """
        UPDATE shopping_lists SET updated_at = NOW()
        WHERE shopping_list_id = %s
        """,
        (list_id,),
    )
    return get_list(conn, user_id, list_id)



def complete_active_product(
    conn: Connection, user_id: int, product_id: int
) -> bool:
    """Scanner check-off: complete every unchecked row of the product on the active list.

    Returns True if at least one row was changed.
    Returns False if no match exists or it was already completed.
    """
    updated = conn.execute(
        """
        UPDATE shopping_list_items i
        SET is_completed = TRUE
        FROM shopping_lists l
        WHERE i.shopping_list_id = l.shopping_list_id
          AND l.user_id = %s
          AND l.is_active = TRUE
          AND i.product_id = %s
          AND i.is_completed = FALSE
        -- A scan names a product, not a color/size, so every row of it on the
        -- list is checked off (the White and the Black Air Force 1 together)
        RETURNING i.shopping_list_item_id, i.shopping_list_id
        """,
        (user_id, product_id),
    ).fetchone()

    if updated is None:
        return False

    conn.execute(
        """
        UPDATE shopping_lists SET updated_at = NOW()
        WHERE shopping_list_id = %s
        """,
        (updated["shopping_list_id"],),
    )
    return True


def _active_list(conn: Connection, user_id: int) -> dict | None:
    """The customer's active list (id and name), or None if they have none."""
    return conn.execute(
        """
        SELECT shopping_list_id, name
        FROM shopping_lists
        WHERE user_id = %s AND is_active = TRUE
        """,
        (user_id,),
    ).fetchone()


def _item_on_list(conn: Connection, list_id: int, product_id: int) -> dict | None:
    """Whether any row of this product is on the list, and whether all are checked."""
    return conn.execute(
        """
        SELECT bool_and(is_completed) AS is_completed
        FROM shopping_list_items
        WHERE shopping_list_id = %s AND product_id = %s
        HAVING count(*) > 0
        """,
        (list_id, product_id),
    ).fetchone()


def check_off_scanned(conn: Connection, user_id: int, product_id: int) -> dict:
    """Called after a scan: check the product off the active list if it is on it.

    status says what happened, so the app can show the right message:
      checked_off     the product was on the list and is now checked off
      already_checked it was on the list and already checked off
      not_on_list     the active list does not have this product
      no_active_list  the customer has no active list
    "list" is the updated active list (None when there is no active list).
    """
    active = _active_list(conn, user_id)
    if active is None:
        return {"status": "no_active_list", "product_id": product_id, "list": None}

    list_id = active["shopping_list_id"]
    if complete_active_product(conn, user_id, product_id):
        status = "checked_off"
    elif _item_on_list(conn, list_id, product_id) is not None:
        status = "already_checked"
    else:
        status = "not_on_list"

    return {
        "status": status,
        "product_id": product_id,
        "list": get_list(conn, user_id, list_id),
    }


def active_list_status(conn: Connection, user_id: int, product_id: int) -> dict:
    """Where this product stands on the active list, for the product page.

    on_list is False when there is no active list or the product isn't on it.
    """
    active = _active_list(conn, user_id)
    if active is None:
        return {
            "list_id": None,
            "list_name": None,
            "on_list": False,
            "is_completed": False,
        }

    item = _item_on_list(conn, active["shopping_list_id"], product_id)
    return {
        "list_id": active["shopping_list_id"],
        "list_name": active["name"],
        "on_list": item is not None,
        "is_completed": bool(item and item["is_completed"]),
    }
