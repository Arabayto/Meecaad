-- Wholesale products: sold in whole units only (a full haaf, sack or kartoon: 1, 2, 3 …),
-- never split (no nus-rodol, no half, no decimals). A wholesale product is not sold by weight.
ALTER TABLE products ADD COLUMN wholesale INTEGER NOT NULL DEFAULT 0;

-- Discounts: on a sale line and on the whole sale. Amounts in US cents; the percentage typed, if any.
-- sale_items.line_total is after the line discount (so returns, profit and summaries use what was paid);
-- sales.subtotal is the sum of the lines, sales.discount the discount on the whole sale.
-- sale_items.mode: 'wholesale' or 'retail', how the line was sold (shown on the receipt).
ALTER TABLE sale_items ADD COLUMN discount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sale_items ADD COLUMN discount_pct REAL;
ALTER TABLE sale_items ADD COLUMN mode TEXT;
ALTER TABLE sales ADD COLUMN discount_pct REAL;
