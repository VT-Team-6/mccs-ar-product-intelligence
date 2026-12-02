-- A color or size added for every store waits at each store until it's
-- approved, the same way a product sent to stores does: 'pending' is hidden
-- from shoppers, left out of totals, and skipped for low-stock alerts and
-- reorders (everything only counts 'active'). The store approves it (selling)
-- or turns it down (discontinued) on its inventory screen. See
-- variants.set_options.
ALTER TABLE variant_stock DROP CONSTRAINT variant_stock_status_check;
ALTER TABLE variant_stock
    ADD CONSTRAINT variant_stock_status_check CHECK (status IN ('active', 'discontinued', 'pending'));
