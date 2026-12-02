"""Store barcodes (UPC/EAN) on products: reading a scanned code and finding
the product, color and size it belongs to."""

import re

from psycopg import Connection

# What phones read off a product: EAN-8, UPC-A (12), EAN-13, GTIN-14
_DIGITS = re.compile(r"^[0-9]{8,14}$")


def normalize_barcode(code: str) -> str | None:
    """The barcode as stored, or None when this isn't a store barcode.

    A 12-digit UPC-A gets a leading 0 (that's how an iPhone reads it, as
    EAN-13), and a GTIN-14 with a leading 0 drops it, so the same printed
    barcode matches however the phone reads it.
    """
    digits = re.sub(r"[\s-]", "", code or "")
    if not _DIGITS.match(digits):
        return None
    if len(digits) == 12:
        return "0" + digits
    if len(digits) == 14 and digits.startswith("0"):
        return digits[1:]
    return digits


def find_barcode(conn: Connection, code: str) -> dict | None:
    """The product, color and size a scanned barcode belongs to, or None."""
    barcode = normalize_barcode(code)
    if barcode is None:
        return None
    return conn.execute(
        """
        SELECT b.product_id, b.color, b.size
          FROM product_barcodes b
          JOIN products p ON p.product_id = b.product_id
         WHERE b.barcode = %s AND p.deleted_at IS NULL
        """,
        (barcode,),
    ).fetchone()


class BarcodeError(Exception):
    def __init__(self, detail: str, status: int = 400):
        super().__init__(detail)
        self.detail = detail
        self.status = status


def _option_kind(category: str | None) -> str | None:
    from variants import PHOTO_OPTION

    return PHOTO_OPTION.get(category or "")


def list_product_barcodes(conn: Connection, product_id: int, category: str | None) -> list[dict]:
    """One row per color (shoes) or size (coffee, shampoo) with its barcode,
    or a single "This product" row when the product has neither."""
    kind = _option_kind(category)
    options: list[dict] = []
    if kind == "color":
        options = conn.execute(
            """
            SELECT color, NULL::text AS size FROM product_variants
             WHERE product_id = %s AND color IS NOT NULL
             GROUP BY color ORDER BY min(color_order), color
            """,
            (product_id,),
        ).fetchall()
    elif kind == "size":
        options = conn.execute(
            """
            SELECT NULL::text AS color, size FROM product_variants
             WHERE product_id = %s AND size IS NOT NULL
             GROUP BY size ORDER BY min(size_order), size
            """,
            (product_id,),
        ).fetchall()
    if not options:
        options = [{"color": None, "size": None}]

    saved = conn.execute(
        "SELECT barcode, color, size FROM product_barcodes WHERE product_id = %s",
        (product_id,),
    ).fetchall()

    def key(color, size):
        return ((color or "").lower(), (size or "").lower())

    # A color/size can have more than one barcode (new packaging, a
    # special-edition label), each its own row
    by_option: dict[tuple, list[str]] = {}
    for row in sorted(saved, key=lambda r: r["barcode"]):
        by_option.setdefault(key(row["color"], row["size"]), []).append(row["barcode"])
    return [
        {
            "color": option["color"],
            "size": option["size"],
            "label": option["color"] or option["size"] or "This product",
            "barcodes": by_option.get(key(option["color"], option["size"]), []),
        }
        for option in options
    ]


def set_product_barcode(
    conn: Connection,
    product_id: int,
    category: str | None,
    color: str | None,
    size: str | None,
    barcode: str | None,
) -> list[dict]:
    """Replace the barcodes of one color/size with the ones given, separated
    by commas ("764302290209, 764302290216"); empty removes them all."""
    options = list_product_barcodes(conn, product_id, category)
    match = next(
        (
            option for option in options
            if (option["color"] or "").lower() == (color or "").lower()
            and (option["size"] or "").lower() == (size or "").lower()
        ),
        None,
    )
    if match is None:
        raise BarcodeError("That color or size isn't one of this product's options.")

    cleaned: list[str] = []
    for part in re.split(r"[,\n;]+", barcode or ""):
        if not part.strip():
            continue
        clean = normalize_barcode(part)
        if clean is None:
            raise BarcodeError(
                f"\"{part.strip()}\" isn't a barcode. A barcode is 8 to 14 digits, like the number under the bars."
            )
        if clean not in cleaned:
            cleaned.append(clean)

    for clean in cleaned:
        taken = conn.execute(
            """
            SELECT b.product_id, b.color, b.size, p.name
              FROM product_barcodes b JOIN products p ON p.product_id = b.product_id
             WHERE b.barcode = %s
            """,
            (clean,),
        ).fetchone()
        same_option = taken and taken["product_id"] == product_id and (
            (taken["color"] or "").lower() == (match["color"] or "").lower()
            and (taken["size"] or "").lower() == (match["size"] or "").lower()
        )
        if taken and not same_option:
            option = taken["color"] or taken["size"]
            shown = clean[1:] if len(clean) == 13 and clean.startswith("0") else clean
            raise BarcodeError(
                f"{shown} is already used by {taken['name']}" + (f" ({option})." if option else "."),
                status=409,
            )

    conn.execute(
        """
        DELETE FROM product_barcodes
         WHERE product_id = %s
           AND lower(COALESCE(color, '')) = lower(COALESCE(%s, ''))
           AND lower(COALESCE(size, '')) = lower(COALESCE(%s, ''))
        """,
        (product_id, match["color"], match["size"]),
    )
    for clean in cleaned:
        conn.execute(
            "INSERT INTO product_barcodes (barcode, product_id, color, size) VALUES (%s, %s, %s, %s)",
            (clean, product_id, match["color"], match["size"]),
        )
    return list_product_barcodes(conn, product_id, category)
