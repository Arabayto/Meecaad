-- What each restaurant shift sold, product by product, saved when the shift is closed: the shift report keeps it
-- even if a sale is returned later, or a product renamed or removed. Only the sales of that person in that shift
-- (after their previous closing, up to this one) are counted, never the whole day.
CREATE TABLE shift_closing_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  closing_id  TEXT NOT NULL REFERENCES shift_closings(id),
  product_id  TEXT,
  name        TEXT NOT NULL,
  qty         REAL NOT NULL,                 -- sold, less what was returned before the closing
  total       INTEGER NOT NULL,              -- US cents, after discounts
  total_slsh  INTEGER,                       -- Shillings, when the menu has Shilling prices
  sales       INTEGER NOT NULL DEFAULT 0     -- how many sales had it
);
CREATE INDEX idx_shift_closing_items ON shift_closing_items(closing_id);

-- Closings made before this: their products, once, from their own sales.
INSERT INTO shift_closing_items (closing_id, product_id, name, qty, total, total_slsh, sales)
SELECT c.id, i.product_id, MAX(i.name), ROUND(SUM(i.qty - i.returned_qty), 3),
  CAST(ROUND(SUM(i.line_total * (1.0 - i.returned_qty / i.qty) * (CASE WHEN s.subtotal > 0 THEN s.total * 1.0 / s.subtotal ELSE 0 END))) AS INTEGER),
  CASE WHEN SUM(i.line_slsh IS NOT NULL) > 0 THEN CAST(ROUND(SUM(COALESCE(i.line_slsh, 0) * (1.0 - i.returned_qty / i.qty))) AS INTEGER) END,
  COUNT(DISTINCT i.sale_id)
FROM shift_closings c
JOIN sales s ON s.business_id = c.business_id AND s.created_by = c.user_id AND s.created_at > c.from_ts AND s.created_at <= c.to_ts AND s.status = 'completed'
JOIN sale_items i ON i.sale_id = s.id
GROUP BY c.id, i.product_id
HAVING SUM(i.qty - i.returned_qty) > 0.0005;

ALTER TABLE shift_closings ADD COLUMN items_saved INTEGER NOT NULL DEFAULT 0;
UPDATE shift_closings SET items_saved = 1;
