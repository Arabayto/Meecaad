-- Sold as one item (coca-cola, soap…): three prices like the sacked products —
--   retail  = products.sale_price, one piece
--   offer   = products.half_price for products.offer_units pieces (e.g. 6 for $5): an offer, not a discount
--   whole   = products.pack_price for products.pack_units pieces (e.g. carton of 24 for $20)
-- Stock goes down by the pieces sold. For sacked products offer_units stays empty (half = half a sack).
ALTER TABLE products ADD COLUMN offer_units REAL;
