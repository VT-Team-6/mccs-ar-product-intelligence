"""Show a product as one of its options: that option's photo, price and stock.

The option is the one that changes how a product looks and what it costs:
the color of a shoe (the Black Air Force 1), the size of coffee (the 24 oz
bag). Used where the shopper picked one elsewhere (liked the Black one,
viewed the 24 oz one) so Likes, compare and History don't fall back to the
main photo and the cheapest option's price.
"""

from psycopg import Connection

from variants import PHOTO_OPTION


def option_for(category: str | None, color: str | None, size: str | None) -> tuple[str | None, str | None]:
    """Keep only the option that matters for this kind of product.

    Shoes keep the color (a shoe size is the same shoe), coffee keeps the size,
    products without either keep nothing.
    """
    color = (color or "").strip()[:40] or None
    size = (size or "").strip()[:20] or None
    kind = PHOTO_OPTION.get(category or "")
    if kind == "color":
        return color, None
    if kind == "size":
        return None, size
    return None, None


def apply_option(
    conn: Connection,
    product: dict,
    color: str | None,
    store_id: int | None,
    size: str | None = None,
) -> dict:
    """Return a copy of the product shown in this color/size. Unknown ones change nothing."""
    if not color and not size:
        return product
    product = dict(product)
    row = conn.execute(
        """
        SELECT
            (SELECT pi.image_url FROM product_images pi
              WHERE pi.product_id = %(pid)s
                AND ((%(color)s::text IS NOT NULL AND lower(pi.color) = lower(%(color)s))
                  OR (%(size)s::text IS NOT NULL AND lower(pi.size) = lower(%(size)s)))
              ORDER BY pi.image_id LIMIT 1) AS image_url,
            (SELECT json_build_object('price', min(vs.price), 'quantity', COALESCE(sum(vs.quantity), 0))
               FROM variant_stock vs
               JOIN product_variants v ON v.variant_id = vs.variant_id
              WHERE v.product_id = %(pid)s
                AND (%(color)s::text IS NULL OR lower(v.color) = lower(%(color)s))
                AND (%(size)s::text IS NULL OR lower(v.size) = lower(%(size)s))
                AND vs.store_id = %(store)s AND vs.status = 'active'
             HAVING count(*) > 0) AS stock
        """,
        {"pid": product["product_id"], "color": color, "size": size, "store": store_id},
    ).fetchone()
    if row["image_url"]:
        product["image_url"] = row["image_url"]
    inventory = product.get("store_inventory")
    stock = row["stock"]
    if inventory and stock:
        quantity = int(stock["quantity"])
        product["store_inventory"] = {
            **inventory,
            "price": stock["price"] if stock["price"] is not None else inventory.get("price"),
            "quantity": quantity,
            "in_stock": quantity > 0 and inventory.get("status") == "active",
        }
    return product
