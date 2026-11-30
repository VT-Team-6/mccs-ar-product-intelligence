-- Store barcodes (UPC/EAN) printed on products. Each barcode is one product
-- in one color (shoes) or one size (coffee, shampoo), the same way Likes and
-- History treat them: a shoe size isn't a different product. Both null means
-- the product as a whole (no colors or sizes).
--
-- Stored as 13 digits: a 12-digit UPC-A gets a leading 0, so the iPhone's
-- reading (EAN-13, "0764302290209") and Android's (UPC-A, "764302290209")
-- match the same row. See barcodes.normalize_barcode.
CREATE TABLE product_barcodes (
    barcode     VARCHAR(14) PRIMARY KEY CHECK (barcode ~ '^[0-9]{8,14}$'),
    product_id  INTEGER NOT NULL REFERENCES products(product_id) ON DELETE CASCADE,
    color       VARCHAR(40),
    size        VARCHAR(20),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_product_barcodes_product ON product_barcodes (product_id);
