"""Colors and sizes: a product's variants, and each variant's stock at a store.

A product has one or more variants, one per color/size combination it comes
in. A product with no options has a single default variant (no color, no
size). Which options make sense depends on the category:

    shoes                  color and size
    backpacks, headphones  color
    coffee, shampoo        size

Photos follow the option that changes how the product looks: color for shoes,
backpacks and headphones, size for coffee and shampoo (a bigger bag is a
different package). See PHOTO_OPTION.

Stock and price live on variant_stock (one row per variant per store). The
inventory row for the product at that store keeps the totals in step through
the triggers in db/migrations/023-product-variants.sql: quantity is the sum,
price the lowest ("from $90").

Like stock.py, every function takes an open connection and raises
stock.InventoryError for problems the caller can fix.
"""

import re

from psycopg import Connection

import stock

# Must match OPTIONS_FOR_CATEGORY in mobile/src/constants/variants.ts
OPTIONS: dict[str, tuple[str, ...]] = {
    "shoes": ("color", "size"),
    "backpacks": ("color",),
    "headphones": ("color",),
    "coffee": ("size",),
    "shampoo": ("size",),
}
PHOTO_OPTION: dict[str, str] = {
    "shoes": "color",
    "backpacks": "color",
    "headphones": "color",
    "coffee": "size",
    "shampoo": "size",
}

MAX_COLORS = 12
MAX_SIZES = 30
HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")

_VARIANT_COLUMNS = """
    v.variant_id, v.product_id, v.color, v.color_hex, v.color_hex_2, v.size, v.sku,
    v.color_order, v.size_order, v.store_id
"""


def options_for(category: str | None) -> tuple[str, ...]:
    return OPTIONS.get(category or "", ())


def label(variant: dict) -> str:
    """'Black / 10', 'Black', '12 oz', or '' for the default variant."""
    return " / ".join(part for part in (variant.get("color"), variant.get("size")) if part)


def _clean(text) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def _sku_part(text: str | None) -> str:
    return re.sub(r"[^A-Za-z0-9.]+", "", text or "").upper()


def make_sku(product_id: int, color: str | None, size: str | None) -> str:
    return "-".join(part for part in (f"P{product_id}", _sku_part(color), _sku_part(size)) if part)


def list_variants(conn: Connection, product_id: int, store_id: int | None = None) -> list[dict]:
    """A product's variants in display order, with stock at the store if one is given.

    A store sees the shared variants plus its own store-only ones; without a
    store, only the shared ones. in_stock also needs the product to be active
    at the store.
    """
    if store_id is None:
        return conn.execute(
            f"SELECT {_VARIANT_COLUMNS}, NULL::INTEGER AS quantity, NULL::NUMERIC AS price,"
            " FALSE AS in_stock FROM product_variants v WHERE v.product_id = %s AND v.store_id IS NULL"
            " ORDER BY v.color_order, v.size_order, v.variant_id",
            (product_id,),
        ).fetchall()
    return conn.execute(
        f"SELECT {_VARIANT_COLUMNS}, vs.quantity, vs.price,"
        " vs.low_stock_threshold AS own_low_stock_threshold,"
        " COALESCE(vs.status, 'active') AS store_status,"
        " COALESCE(vs.quantity > 0 AND i.status = 'active' AND COALESCE(vs.status, 'active') = 'active', FALSE) AS in_stock"
        " FROM product_variants v"
        " LEFT JOIN variant_stock vs ON vs.variant_id = v.variant_id AND vs.store_id = %s"
        " LEFT JOIN inventory i ON i.product_id = v.product_id AND i.store_id = %s"
        " WHERE v.product_id = %s AND (v.store_id IS NULL OR v.store_id = %s)"
        " ORDER BY v.color_order, v.size_order, v.variant_id",
        (store_id, store_id, product_id, store_id),
    ).fetchall()


def get_variant(conn: Connection, variant_id: int) -> dict | None:
    return conn.execute(
        f"SELECT {_VARIANT_COLUMNS} FROM product_variants v WHERE v.variant_id = %s",
        (variant_id,),
    ).fetchone()


def has_options(conn: Connection, product_id: int) -> bool:
    """True when the product comes in more than its single default variant."""
    row = conn.execute(
        "SELECT count(*) AS n, bool_or(color IS NOT NULL OR size IS NOT NULL) AS named"
        " FROM product_variants WHERE product_id = %s",
        (product_id,),
    ).fetchone()
    return bool(row and (row["n"] > 1 or row["named"]))


def default_variant_id(conn: Connection, product_id: int) -> int | None:
    """The only variant of a product without options, else None."""
    rows = conn.execute(
        "SELECT variant_id FROM product_variants WHERE product_id = %s LIMIT 2",
        (product_id,),
    ).fetchall()
    return rows[0]["variant_id"] if len(rows) == 1 else None


def current_options(conn: Connection, product_id: int) -> dict:
    """What a product comes in now: the shared colors/sizes (and the shared
    combinations turned off), and each store's own extra colors/sizes."""
    rows = conn.execute(
        "SELECT color, color_hex, color_hex_2, size, color_order, size_order, store_id"
        " FROM product_variants WHERE product_id = %s ORDER BY color_order, size_order, variant_id",
        (product_id,),
    ).fetchall()

    def collect(subset, key, make):
        seen: dict[str, dict | str] = {}
        for row in sorted(subset, key=lambda r: (r[f"{key}_order"], r[key] or "")):
            name = row[key]
            if name and name.lower() not in seen:
                seen[name.lower()] = make(row)
        return list(seen.values())

    def color_of(row):
        return {"name": row["color"], "hex": row["color_hex"], "hex2": row["color_hex_2"]}

    shared = [r for r in rows if r["store_id"] is None]
    colors = collect(shared, "color", color_of)
    sizes = collect(shared, "size", lambda r: r["size"])
    present = {((r["color"] or "").lower(), (r["size"] or "").lower()) for r in shared}
    skip = [
        {"color": c["name"], "size": z}
        for c in colors for z in sizes
        if (c["name"].lower(), z.lower()) not in present
    ]
    shared_colors = {c["name"].lower() for c in colors}
    shared_sizes = {z.lower() for z in sizes}
    extras: dict[int, dict] = {}
    for store_id in sorted({r["store_id"] for r in rows if r["store_id"] is not None}):
        own = [r for r in rows if r["store_id"] == store_id]
        extras[store_id] = {
            "colors": [c for c in collect(own, "color", color_of) if c["name"].lower() not in shared_colors],
            "sizes": [z for z in collect(own, "size", lambda r: r["size"]) if z.lower() not in shared_sizes],
        }
    return {"colors": colors, "sizes": sizes, "skip": skip, "extras": extras}


def _validate(category: str | None, colors: list[dict], sizes: list[str]) -> tuple[list[dict], list[str]]:
    allowed = options_for(category)
    # hex2 is a second swatch color for a two-tone colorway ("White/Black")
    colors = [
        {
            "name": _clean(c.get("name")),
            "hex": (c.get("hex") or "").strip() or None,
            "hex2": (c.get("hex2") or "").strip() or None,
        }
        for c in colors
    ]
    sizes = [_clean(s) for s in sizes]
    if colors and "color" not in allowed:
        raise stock.InventoryError(f"{(category or 'This category').capitalize()} don't come in colors")
    if sizes and "size" not in allowed:
        raise stock.InventoryError(f"{(category or 'This category').capitalize()} don't come in sizes")
    if len(colors) > MAX_COLORS:
        raise stock.InventoryError(f"Up to {MAX_COLORS} colors")
    if len(sizes) > MAX_SIZES:
        raise stock.InventoryError(f"Up to {MAX_SIZES} sizes")
    for color in colors:
        if not color["name"]:
            raise stock.InventoryError("Every color needs a name")
        if len(color["name"]) > 40:
            raise stock.InventoryError("Color names can be up to 40 characters")
        for code in (color["hex"], color["hex2"]):
            if code and not HEX.match(code):
                raise stock.InventoryError(f"'{code}' isn't a color code like #1A1A1A")
        if color["hex2"] and not color["hex"]:
            raise stock.InventoryError("A two-tone color needs its first swatch color too")
    for size in sizes:
        if not size:
            raise stock.InventoryError("Sizes can't be blank")
        if len(size) > 20:
            raise stock.InventoryError("Sizes can be up to 20 characters")
    lowered = [c["name"].lower() for c in colors]
    if len(set(lowered)) != len(lowered):
        raise stock.InventoryError("A color is listed twice")
    if len({s.lower() for s in sizes}) != len(sizes):
        raise stock.InventoryError("A size is listed twice")
    return colors, sizes


def set_options(
    conn: Connection,
    product_id: int,
    category: str | None,
    colors: list[dict],
    sizes: list[str],
    skip: list[dict] | None = None,
    store_id: int | None = None,
    approved_at: int | None = None,
) -> list[dict]:
    """Replace a product's colors and sizes: the shared ones (store_id None),
    or one store's own extra ones (store_id given).

    colors: [{"name": "Black", "hex": "#1A1A1A", "hex2": None}], sizes: ["9", "9.5"], in
    display order. Shared colors come in every shared size except the
    combinations in skip ([{"color": "Black", "size": "6"}]). A store's extra
    color comes in every size that store has (shared and its own), and a
    store's extra size in every color it has.

    A store can only add more of what the product already comes in (more
    colors when it has colors), and not a name that's already shared. Adding a
    shared color a store had as its own makes that store's one shared, stock
    and all.

    A new shared color/size waits as 'pending' at each store that carries the
    product until that store approves it, except at approved_at (the store that
    added the product, making the change itself). A store's own new ones are
    selling at once: that store added them.

    A combination that already exists keeps its variant, so its stock and SKU
    stay. A combination that's gone is removed with its stock. No options at all
    leaves the single default variant. Options the category doesn't use are
    refused, so a shampoo can't get colors.
    """
    colors, sizes = _validate(category, colors, sizes)
    # New shared variants (and their stock rows) wait for each store's approval
    new_shared: list[int] = []
    # Serialize option edits on this product
    conn.execute("SELECT 1 FROM products WHERE product_id = %s FOR NO KEY UPDATE", (product_id,))
    current = current_options(conn, product_id)
    extras = current["extras"]
    # A product getting its first colors/sizes (it was one plain version) has
    # nothing to approve against, so those start selling everywhere
    had_options = bool(current["colors"] or current["sizes"])

    if store_id is None:
        shared_colors, shared_sizes, shared_skip = colors, sizes, skip or []
        # A store's own color/size that's now shared stops being its own
        taken_colors = {c["name"].lower() for c in colors}
        taken_sizes = {z.lower() for z in sizes}
        extras = {
            store: {
                "colors": [c for c in own["colors"] if c["name"].lower() not in taken_colors],
                "sizes": [z for z in own["sizes"] if z.lower() not in taken_sizes],
            }
            for store, own in extras.items()
        }
    else:
        shared_colors, shared_sizes, shared_skip = current["colors"], current["sizes"], current["skip"]
        shared_color_names = {c["name"].lower() for c in shared_colors}
        shared_size_names = {z.lower() for z in shared_sizes}
        for color in colors:
            if color["name"].lower() in shared_color_names:
                raise stock.InventoryError(f"{color['name']} is already one of this product's colors")
        for size in sizes:
            if size.lower() in shared_size_names:
                raise stock.InventoryError(f"{size} is already one of this product's sizes")
        if colors and not shared_colors:
            raise stock.InventoryError(
                "This product doesn't come in colors. The store that added it, or MCCS, can add colors."
            )
        if sizes and not shared_sizes:
            raise stock.InventoryError(
                "This product doesn't come in sizes. The store that added it, or MCCS, can add sizes."
            )
        if len(shared_colors) + len(colors) > MAX_COLORS:
            raise stock.InventoryError(f"Up to {MAX_COLORS} colors")
        if len(shared_sizes) + len(sizes) > MAX_SIZES:
            raise stock.InventoryError(f"Up to {MAX_SIZES} sizes")
        extras = {**extras, store_id: {"colors": colors, "sizes": sizes}}

    skipped = {
        (_clean(s.get("color")).lower() or None, _clean(s.get("size")).lower() or None)
        for s in shared_skip
    }
    # (color, hex, hex2, size, color_order, size_order, store_id)
    wanted = []
    for ci, color in enumerate(shared_colors or [None], start=1):
        for si, size in enumerate(shared_sizes or [None], start=1):
            key = ((color or {}).get("name", "").lower() or None, (size or "").lower() or None)
            if (shared_colors or shared_sizes) and key in skipped:
                continue
            wanted.append((
                color["name"] if color else None,
                color["hex"] if color else None,
                color["hex2"] if color else None,
                size,
                ci if color else 0,
                si if size else 0,
                None,
            ))
    if (shared_colors or shared_sizes) and not wanted:
        raise stock.InventoryError("Every combination is turned off. Keep at least one.")

    # Each store's own colors/sizes, after the shared ones in display order
    for store, own in sorted(extras.items()):
        if not own["colors"] and not own["sizes"]:
            continue
        all_colors = list(shared_colors) + own["colors"]
        all_sizes = list(shared_sizes) + own["sizes"]
        own_colors = {c["name"].lower() for c in own["colors"]}
        own_sizes = {z.lower() for z in own["sizes"]}
        for ci, color in enumerate(all_colors or [None], start=1):
            for si, size in enumerate(all_sizes or [None], start=1):
                is_own = (color and color["name"].lower() in own_colors) or (size and size.lower() in own_sizes)
                if not is_own:
                    continue
                wanted.append((
                    color["name"] if color else None,
                    color["hex"] if color else None,
                    color["hex2"] if color else None,
                    size,
                    ci if color else 0,
                    si if size else 0,
                    store,
                ))

    rows = conn.execute(
        "SELECT variant_id, color, size, store_id FROM product_variants WHERE product_id = %s",
        (product_id,),
    ).fetchall()
    existing = {
        ((row["color"] or "").lower() or None, (row["size"] or "").lower() or None, row["store_id"]): row
        for row in rows
    }

    keep: set[int] = set()
    for color, hex_code, hex_code_2, size, color_order, size_order, store in wanted:
        key = ((color or "").lower() or None, (size or "").lower() or None, store)
        row = existing.get(key)
        if row is None and store is None:
            # A store's own one that's now shared: it becomes shared, stock and
            # all, and every other store carrying the product gets it at 0
            row = next(
                (r for k, r in existing.items() if k[:2] == key[:2] and k[2] is not None and r["variant_id"] not in keep),
                None,
            )
            if row is not None:
                conn.execute("UPDATE product_variants SET store_id = NULL WHERE variant_id = %s", (row["variant_id"],))
                # The other stores get it to approve; the store that had it keeps selling it
                conn.execute(
                    "INSERT INTO variant_stock (variant_id, store_id, quantity, price, status)"
                    " SELECT %s, i.store_id, 0, i.price,"
                    "        CASE WHEN i.store_id = %s THEN 'active' ELSE 'pending' END"
                    " FROM inventory i WHERE i.product_id = %s"
                    " ON CONFLICT (variant_id, store_id) DO NOTHING",
                    (row["variant_id"], approved_at, product_id),
                )
        if row:
            conn.execute(
                "UPDATE product_variants SET color = %s, color_hex = %s, color_hex_2 = %s, size = %s,"
                " color_order = %s, size_order = %s WHERE variant_id = %s",
                (color, hex_code, hex_code_2, size, color_order, size_order, row["variant_id"]),
            )
            keep.add(row["variant_id"])
            continue
        sku = make_sku(product_id, color, size)
        # A SKU taken already (another store's own "Red", or edited by hand) gets a number on the end
        n = 2
        while conn.execute("SELECT 1 FROM product_variants WHERE sku = %s", (sku,)).fetchone():
            sku = f"{make_sku(product_id, color, size)}-{n}"
            n += 1
        new = conn.execute(
            "INSERT INTO product_variants"
            " (product_id, color, color_hex, color_hex_2, size, color_order, size_order, sku, store_id)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING variant_id",
            (product_id, color, hex_code, hex_code_2, size, color_order, size_order, sku, store),
        ).fetchone()
        keep.add(new["variant_id"])
        if store is None:
            new_shared.append(new["variant_id"])

    if new_shared and had_options:
        conn.execute(
            "UPDATE variant_stock SET status = 'pending', updated_at = CURRENT_TIMESTAMP"
            " WHERE variant_id = ANY(%s) AND store_id IS DISTINCT FROM %s",
            (new_shared, approved_at),
        )

    # Open low-stock alerts for removed options are closed first; their history stays.
    conn.execute(
        "UPDATE low_stock_alerts a SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP"
        " FROM product_variants v WHERE v.variant_id = a.variant_id AND v.product_id = %s"
        " AND NOT (v.variant_id = ANY(%s)) AND a.status <> 'resolved'",
        (product_id, sorted(keep)),
    )
    conn.execute(
        "DELETE FROM product_variants WHERE product_id = %s AND NOT (variant_id = ANY(%s))",
        (product_id, sorted(keep)),
    )
    return list_variants(conn, product_id, store_id)


def set_stock(
    conn: Connection,
    variant_id: int,
    store_id: int,
    quantity: int | None = None,
    price=None,
    actor_user_id: int | None = None,
    source: str = "manual",
) -> dict:
    """Set one variant's stock and/or price at a store. The product must be in that store's inventory."""
    if quantity is None and price is None:
        raise stock.InventoryError("Give a quantity or a price")
    if quantity is not None and quantity < 0:
        raise stock.InventoryError("Quantity cannot be negative")
    if price is not None and price < 0:
        raise stock.InventoryError("Price cannot be negative")
    variant = get_variant(conn, variant_id)
    if variant is None:
        raise stock.InventoryError(f"Variant {variant_id} not found", status=404)
    entry = conn.execute(
        "SELECT status FROM inventory WHERE product_id = %s AND store_id = %s FOR NO KEY UPDATE",
        (variant["product_id"], store_id),
    ).fetchone()
    if entry is None:
        raise stock.InventoryError(
            f"Product {variant['product_id']} is not stocked at store {store_id}", status=404
        )
    current = conn.execute(
        "SELECT quantity, price FROM variant_stock WHERE variant_id = %s AND store_id = %s FOR UPDATE",
        (variant_id, store_id),
    ).fetchone()
    old_quantity = current["quantity"] if current else None
    conn.execute(
        "INSERT INTO variant_stock (variant_id, store_id, quantity, price)"
        " VALUES (%s, %s, COALESCE(%s, 0), %s)"
        " ON CONFLICT (variant_id, store_id) DO UPDATE SET"
        "   quantity = COALESCE(%s, variant_stock.quantity),"
        "   price = COALESCE(%s, variant_stock.price),"
        "   updated_at = CURRENT_TIMESTAMP",
        (variant_id, store_id, quantity, price, quantity, price),
    )
    if quantity is not None and quantity != old_quantity:
        stock.log_change(
            conn, variant["product_id"], store_id, old_quantity, quantity, source, actor_user_id,
            variant_id=variant_id,
        )
    row = list_variants(conn, variant["product_id"], store_id)
    return next(v for v in row if v["variant_id"] == variant_id)


def store_variants(conn: Connection, store_id: int, product_id: int) -> list[dict]:
    """A product's variants at a store, for the staff inventory screen, with low-stock flags."""
    stock._require_store(conn, store_id)
    entry = conn.execute(
        "SELECT status, low_stock_threshold FROM inventory WHERE product_id = %s AND store_id = %s",
        (product_id, store_id),
    ).fetchone()
    if entry is None:
        raise stock.InventoryError(f"Product {product_id} is not stocked at store {store_id}", status=404)
    rows = list_variants(conn, product_id, store_id)
    for row in rows:
        row["label"] = label(row)
        # Its own level if it has one, else the product's
        own = row["own_low_stock_threshold"]
        row["low_stock_threshold"] = own if own is not None else entry["low_stock_threshold"]
        row["status"] = row["store_status"]
        row["low_stock"] = (
            entry["status"] == "active" and row["status"] == "active"
            and (row["quantity"] or 0) <= row["low_stock_threshold"]
        )
    return rows


def photo_matches(image: dict, variant: dict) -> bool:
    """Whether a tagged photo belongs to this variant (an untagged photo belongs to all)."""
    for option in ("color", "size"):
        tag = image.get(option)
        if tag and (variant.get(option) or "").lower() != tag.lower():
            return False
    return True
