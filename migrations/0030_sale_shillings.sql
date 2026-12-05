-- Restaurant sales in Shillings, worked out side by side with the dollars (never converted back from them):
-- each line keeps its Shilling price and Shilling total (price × quantity), the sale its Shilling total.
-- The books stay in US dollars; these are what the customer was charged in Shillings.
ALTER TABLE sales ADD COLUMN total_slsh INTEGER;
ALTER TABLE sale_items ADD COLUMN unit_slsh INTEGER;
ALTER TABLE sale_items ADD COLUMN line_slsh INTEGER;
