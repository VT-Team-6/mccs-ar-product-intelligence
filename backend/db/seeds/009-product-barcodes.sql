-- Real barcodes for the scanning showcase, the same way only a few products
-- have real colors and sizes. Stored as 13 digits (see migration 034).
--
-- SheaMoisture Coconut & Hibiscus Curl & Shine Shampoo, 13 fl oz:
-- UPC 7 64302 29020 9, from the bottle.
INSERT INTO product_barcodes (barcode, product_id, size)
SELECT '0764302290209', product_id, '13 fl oz'
  FROM products
 WHERE name = 'SheaMoisture Coconut & Hibiscus Curl & Shine Shampoo'
ON CONFLICT (barcode) DO NOTHING;
