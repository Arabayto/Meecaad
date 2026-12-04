-- Restaurant prices in Somaliland Shillings (the primary currency there).
-- products.price_slsh: the price in whole Shillings; when set, the dollar price of a sale is worked
-- out from it at the restaurant's exchange rate of that day (the books stay in US dollars).
-- Takeaway (Safari) charges are menu products with sku SAFARI_FOOD / SAFARI_TEA (hidden from the menu).
ALTER TABLE products ADD COLUMN price_slsh INTEGER;
