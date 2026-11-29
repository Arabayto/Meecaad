-- Manual debts: money a customer owes that did not come from a sale in the system
-- (an old debt from the notebook, or goods given outside the till). In the books it is
-- receivable (the customer) against owner (opening balance): it is not a sale and not profit.
-- Payments, partial or full, are the usual debt payments (money_movements customer_payment).
CREATE TABLE customer_debts (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES businesses(id),
  customer_id  TEXT NOT NULL REFERENCES customers(id),
  entry_date   TEXT NOT NULL,
  amount       INTEGER NOT NULL CHECK (amount > 0),
  note         TEXT,
  status       TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'voided')),
  void_reason  TEXT,
  voided_by    TEXT REFERENCES users(id),
  voided_at    TEXT,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_customer_debts_customer ON customer_debts(customer_id, business_id);
