-- Products sold by weight (rice, sugar, flour, dates, lentils, xalwad, …), one setting for any product.
-- Stock, prices and cost stay in the selling unit (e.g. 1 nus-rodol = 250 g), so sales, stock and the
-- books work exactly as before; these columns only describe the unit and the supplier's pack.
-- unit_grams: weight of one selling unit in grams (NULL = not sold by weight)
-- pack_name:  what the supplier sells (bag, sack, carton)
-- pack_units: selling units in one pack (a 25 kg bag of 250 g units = 100)
-- quick_qty:  quick buttons at the till, e.g. "1,2,3,4"
-- purchase_items.pack_qty: packs bought, when bought by the pack
ALTER TABLE products ADD COLUMN unit_grams REAL;
ALTER TABLE products ADD COLUMN pack_name TEXT;
ALTER TABLE products ADD COLUMN pack_units REAL;
ALTER TABLE products ADD COLUMN quick_qty TEXT;
ALTER TABLE purchase_items ADD COLUMN pack_qty REAL;
