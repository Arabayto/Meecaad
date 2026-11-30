-- Several prices per product (each one set by the owner, none worked out from another):
--   retail  = products.sale_price, per selling unit (nus-rodol, 250 g); 1×, 2×, 3× and kg at the till
--   half    = products.half_price, for half a pack (half a sack / haaf)
--   whole   = products.pack_price, for a whole pack (the wholesale price)
-- products.multi_price = 1: only the prices filled in are sold (retail 0 = not sold in small amounts).
-- A sale line says which price it used: sale_items.tier ('retail', 'half', 'whole') and tier_qty
-- (how many halves or packs). sale_items.qty stays in selling units (what leaves stock).
ALTER TABLE products ADD COLUMN multi_price INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN half_price INTEGER;
ALTER TABLE products ADD COLUMN pack_price INTEGER;
ALTER TABLE sale_items ADD COLUMN tier TEXT;
ALTER TABLE sale_items ADD COLUMN tier_qty REAL;
