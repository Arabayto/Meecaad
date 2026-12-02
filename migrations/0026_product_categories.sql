-- Product categories, registered first (per business) and then chosen from a list when a
-- product or menu item is added — never typed into the product form.
-- The categories products already use are registered, so nothing changes for them.
CREATE TABLE product_categories (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES businesses(id),
  name         TEXT NOT NULL COLLATE NOCASE,
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort         INTEGER NOT NULL DEFAULT 0,
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_product_category ON product_categories(business_id, name);
INSERT OR IGNORE INTO product_categories (id, business_id, name, created_at)
SELECT lower(hex(randomblob(16))), business_id, TRIM(category), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (SELECT DISTINCT business_id, category FROM products WHERE TRIM(COALESCE(category, '')) <> '' AND kind IN ('item', 'menu'));
