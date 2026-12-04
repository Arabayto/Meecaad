-- WhatsApp debt reminders: each reminder sent to a customer who owes money (who sent it, when, and
-- what was owed at that moment). Kept as a record only: it changes no balance.
-- The message wording per business is in app_settings (key wa_template_<business>).
CREATE TABLE debt_reminders (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES businesses(id),
  customer_id  TEXT NOT NULL REFERENCES customers(id),
  owed_usd     INTEGER NOT NULL DEFAULT 0,
  owed_slsh    INTEGER NOT NULL DEFAULT 0,
  phone        TEXT NOT NULL,
  sent_by      TEXT NOT NULL REFERENCES users(id),
  sent_at      TEXT NOT NULL
);
CREATE INDEX idx_debt_reminders ON debt_reminders(business_id, customer_id, sent_at);
