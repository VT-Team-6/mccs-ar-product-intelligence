-- A product can be liked once per option that changes how it looks and what
-- it costs: each color of a shoe (White and Black Air Force 1), each size of
-- coffee (the 12 oz and 24 oz bags). Shoe sizes don't count, they're the same
-- shoe. A like with neither is the product as a whole (no options, or liked
-- from a list without picking one).
ALTER TABLE user_product_likes ADD COLUMN size VARCHAR(20);
ALTER TABLE user_product_likes ADD COLUMN like_id INTEGER GENERATED ALWAYS AS IDENTITY;
ALTER TABLE user_product_likes DROP CONSTRAINT user_product_likes_pkey;
ALTER TABLE user_product_likes ADD PRIMARY KEY (like_id);
CREATE UNIQUE INDEX user_product_likes_one_per_option
    ON user_product_likes (user_id, product_id, (COALESCE(lower(color), '')), (COALESCE(lower(size), '')));
CREATE INDEX idx_user_product_likes_user_product ON user_product_likes (user_id, product_id);

-- History remembers the size viewed too, for products whose photo follows the size
ALTER TABLE user_product_history ADD COLUMN size VARCHAR(20);
