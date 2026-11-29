-- Customer debts in Somaliland Shillings, kept apart from the dollar debts.
-- A customer can owe $103 and 15,000 SLSH at the same time: the two are never converted
-- or added together. Dollar debts stay in the books (journal, receivable); Shilling debts
-- are this ledger: kind 'debt' raises what is owed, kind 'payment' lowers it.
-- amount: whole Shillings. method_id: how a payment was received (debts have none).
CREATE TABLE slsh_entries (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES businesses(id),
  customer_id  TEXT NOT NULL REFERENCES customers(id),
  entry_date   TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('debt', 'payment')),
  amount       INTEGER NOT NULL CHECK (amount > 0),
  method_id    TEXT REFERENCES payment_methods(id),
  note         TEXT,
  status       TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'voided')),
  void_reason  TEXT,
  voided_by    TEXT REFERENCES users(id),
  voided_at    TEXT,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_slsh_customer ON slsh_entries(customer_id, business_id);
CREATE INDEX idx_slsh_business_date ON slsh_entries(business_id, entry_date);

-- Each business keeps its own exchange rate (1 USD = ? SLSH). The rates set so far were the
-- fuel station's (the store also showed them), so they are kept for both.
ALTER TABLE exchange_rates ADD COLUMN business_id TEXT REFERENCES businesses(id);
UPDATE exchange_rates SET business_id = 'fuel' WHERE business_id IS NULL;
INSERT INTO exchange_rates (id, rate_date, rate, set_by, set_at, business_id)
SELECT lower(hex(randomblob(16))), rate_date, rate, set_by, set_at, 'store' FROM exchange_rates WHERE business_id = 'fuel';
CREATE INDEX idx_rates_business ON exchange_rates(business_id, rate_date);
