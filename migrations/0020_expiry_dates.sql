-- Expiry dates for store products (like the pharmacy): the date the stock on hand expires.
-- products.expiry_date: YYYY-MM-DD, NULL = no expiry kept
-- purchase_items.expiry_date: the expiry written on that delivery
ALTER TABLE products ADD COLUMN expiry_date TEXT;
ALTER TABLE purchase_items ADD COLUMN expiry_date TEXT;
