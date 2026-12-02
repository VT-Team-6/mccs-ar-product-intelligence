-- Store-only colors and sizes. A product's colors and sizes are shared by
-- every store that carries it, but any of those stores can add a color or
-- size just for itself (store_id set): only that store stocks it and only its
-- shoppers see it. The store that added the product, or MCCS, still edits the
-- shared ones (store_id NULL). See variants.set_options.
ALTER TABLE product_variants
    ADD COLUMN store_id INTEGER REFERENCES stores(store_id) ON DELETE CASCADE;

-- Two stores can each add their own "Red"
ALTER TABLE product_variants DROP CONSTRAINT uq_product_variant;
ALTER TABLE product_variants
    ADD CONSTRAINT uq_product_variant UNIQUE NULLS NOT DISTINCT (product_id, color, size, store_id);

-- A new variant gets a stock row at every store carrying the product, or only
-- at its own store when it's store-only
CREATE OR REPLACE FUNCTION variant_added() RETURNS trigger AS $$
BEGIN
    INSERT INTO variant_stock (variant_id, store_id, quantity, price)
    SELECT NEW.variant_id, i.store_id, 0, i.price
      FROM inventory i
     WHERE i.product_id = NEW.product_id
       AND (NEW.store_id IS NULL OR i.store_id = NEW.store_id)
    ON CONFLICT (variant_id, store_id) DO NOTHING;
    RETURN NULL;
END $$ LANGUAGE plpgsql;

-- A product added to a store gets the shared variants (and any of that
-- store's own), not other stores' store-only ones
CREATE OR REPLACE FUNCTION inventory_added() RETURNS trigger AS $$
BEGIN
    INSERT INTO variant_stock (variant_id, store_id, quantity, price)
    SELECT v.variant_id, NEW.store_id,
           CASE WHEN row_number() OVER (ORDER BY v.color_order, v.size_order, v.variant_id) = 1
                THEN COALESCE(NEW.quantity, 0) ELSE 0 END,
           NEW.price
      FROM product_variants v
     WHERE v.product_id = NEW.product_id
       AND (v.store_id IS NULL OR v.store_id = NEW.store_id)
    ON CONFLICT (variant_id, store_id) DO UPDATE
        SET quantity = EXCLUDED.quantity, price = EXCLUDED.price, updated_at = CURRENT_TIMESTAMP;
    RETURN NULL;
END $$ LANGUAGE plpgsql;

-- A store that stops carrying a product loses its stock there, and its
-- store-only colors and sizes of it are deleted (nobody else has them)
CREATE OR REPLACE FUNCTION inventory_removed() RETURNS trigger AS $$
BEGIN
    DELETE FROM variant_stock vs
     USING product_variants v
     WHERE v.variant_id = vs.variant_id AND v.product_id = OLD.product_id
       AND vs.store_id = OLD.store_id;
    DELETE FROM product_variants
     WHERE product_id = OLD.product_id AND store_id = OLD.store_id;
    RETURN NULL;
END $$ LANGUAGE plpgsql;

-- A direct edit of a product's quantity/price flows to its variants at that
-- store; "one variant" counts only the ones that store has
CREATE OR REPLACE FUNCTION inventory_edited() RETURNS trigger AS $$
DECLARE
    variants INTEGER;
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NULL;
    END IF;
    SELECT count(*) INTO variants FROM product_variants
     WHERE product_id = NEW.product_id AND (store_id IS NULL OR store_id = NEW.store_id);
    IF variants = 1 THEN
        UPDATE variant_stock vs
           SET quantity = COALESCE(NEW.quantity, 0), price = NEW.price, updated_at = CURRENT_TIMESTAMP
          FROM product_variants v
         WHERE v.variant_id = vs.variant_id AND v.product_id = NEW.product_id
           AND vs.store_id = NEW.store_id;
    ELSIF NEW.price IS DISTINCT FROM OLD.price THEN
        UPDATE variant_stock vs
           SET price = NEW.price, updated_at = CURRENT_TIMESTAMP
          FROM product_variants v
         WHERE v.variant_id = vs.variant_id AND v.product_id = NEW.product_id
           AND vs.store_id = NEW.store_id;
    END IF;
    RETURN NULL;
END $$ LANGUAGE plpgsql;
