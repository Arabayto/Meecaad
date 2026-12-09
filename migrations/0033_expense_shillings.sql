-- Restaurant expenses are typed in Somaliland Shillings. Until now only the dollar amount (rounded to the
-- cent) was kept and the screen converted it back at today's rate: 20,000 typed came back as 19,975, and old
-- expenses changed whenever the rate changed. amount_slsh keeps what was typed; the books stay in US cents.
ALTER TABLE expenses ADD COLUMN amount_slsh INTEGER;

-- Earlier restaurant expenses, once: back to Shillings at the rate in force when each was entered,
-- to the nearest 100 (the cent rounding moved them by at most half a cent, under 50 SLSH at today's rates).
UPDATE expenses SET amount_slsh = CAST(ROUND(amount / 100.0 * (
    SELECT r.rate FROM exchange_rates r WHERE r.business_id = 'restaurant' AND r.rate_date <= substr(expenses.created_at, 1, 10) AND r.set_at <= expenses.created_at
    ORDER BY r.rate_date DESC, r.set_at DESC LIMIT 1) / 100.0) * 100 AS INTEGER)
 WHERE business_id = 'restaurant' AND amount_slsh IS NULL
   AND EXISTS (SELECT 1 FROM exchange_rates r WHERE r.business_id = 'restaurant' AND r.rate_date <= substr(expenses.created_at, 1, 10) AND r.set_at <= expenses.created_at);
