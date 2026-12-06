-- Fuel station: cost price and selling price both in Somaliland Shillings.
-- cost_slsh = what one unit costs, in Shillings, as typed (an average as stock comes in).
-- The books stay in US cents: cost_price is cost_slsh at the exchange rate when it was entered.
ALTER TABLE fuel_items ADD COLUMN cost_slsh REAL;
ALTER TABLE fuel_stock_log ADD COLUMN unit_cost_slsh REAL;

-- Existing items, once, at the fuel station's current rate (nothing changes when no rate is set).
UPDATE fuel_items SET cost_slsh = ROUND(cost_price / 100.0 * (SELECT rate FROM exchange_rates WHERE business_id = 'fuel' AND rate_date <= date('now') ORDER BY rate_date DESC, set_at DESC LIMIT 1), 2)
 WHERE cost_slsh IS NULL AND cost_price > 0
   AND EXISTS (SELECT 1 FROM exchange_rates WHERE business_id = 'fuel' AND rate_date <= date('now'));
UPDATE fuel_items SET price = MAX(1, CAST(ROUND(price / 100.0 * (SELECT rate FROM exchange_rates WHERE business_id = 'fuel' AND rate_date <= date('now') ORDER BY rate_date DESC, set_at DESC LIMIT 1)) AS INTEGER)), currency = 'SLSH'
 WHERE currency = 'USD'
   AND EXISTS (SELECT 1 FROM exchange_rates WHERE business_id = 'fuel' AND rate_date <= date('now'));
