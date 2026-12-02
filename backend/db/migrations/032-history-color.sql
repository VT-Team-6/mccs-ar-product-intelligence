-- The color a product was viewed in (e.g. the Black Air Force 1), so History
-- shows that color's photo and opens the product on it. NULL for products
-- without colors and for views recorded before this column existed.
ALTER TABLE user_product_history ADD COLUMN color VARCHAR(40);
