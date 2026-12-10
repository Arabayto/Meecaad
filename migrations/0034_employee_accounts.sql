-- Employee financial accounts (every business): advances, money lost or not accounted for, customer debts
-- an employee forgot to record, other charges; each month the salary is paid less what is owed, and a fresh
-- month starts. Nothing is deleted: a loss that is later explained is reversed (with a reason), and a salary
-- payment made by mistake is cancelled (with a reason); both stay in the history.

-- The people paid a salary in a business (with or without a login to the app).
CREATE TABLE employees (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES businesses(id),
  name         TEXT NOT NULL,
  user_id      TEXT REFERENCES users(id),                  -- their login, if they have one (shift closings)
  phone        TEXT,
  job          TEXT,                                        -- e.g. Cashier, Cook, Pump attendant
  salary       INTEGER NOT NULL DEFAULT 0 CHECK (salary >= 0),   -- per month: US cents, or whole Shillings
  currency     TEXT NOT NULL DEFAULT 'USD' CHECK (currency IN ('USD', 'SLSH')),
  active       INTEGER NOT NULL DEFAULT 1,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_employees_business ON employees(business_id, active);
CREATE UNIQUE INDEX uq_employee_user ON employees(business_id, user_id) WHERE user_id IS NOT NULL;

-- A month's salary, marked paid: what was deducted is final, and the next month starts from zero.
CREATE TABLE salary_payments (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id),
  employee_id   TEXT NOT NULL REFERENCES employees(id),
  month         TEXT NOT NULL,                              -- YYYY-MM the salary is for
  entry_date    TEXT NOT NULL,                              -- the day it was paid
  currency      TEXT NOT NULL CHECK (currency IN ('USD', 'SLSH')),
  salary        INTEGER NOT NULL,                           -- the monthly salary then
  deductions    INTEGER NOT NULL,                           -- everything owed that month (credits subtracted)
  deducted      INTEGER NOT NULL,                           -- taken from this salary (at most the salary)
  carried       INTEGER NOT NULL DEFAULT 0,                 -- owed beyond the salary: moved to the next month
  net           INTEGER NOT NULL CHECK (net >= 0),          -- paid to the employee (salary − deducted)
  paid_cents    INTEGER NOT NULL DEFAULT 0,                 -- the same in US cents, as booked
  rate          REAL,                                       -- SLSH for $1 used, when converted
  method_id     TEXT,                                       -- paid with (cash, Zaad …)
  expense_id    TEXT,                                       -- the Salaries expense in the books
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'cancelled')),
  cancel_reason TEXT,
  cancelled_by  TEXT REFERENCES users(id),
  cancelled_at  TEXT,
  paid_by       TEXT NOT NULL REFERENCES users(id),
  paid_at       TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_salary_month ON salary_payments(employee_id, month) WHERE status = 'paid';
CREATE INDEX idx_salary_payments_business ON salary_payments(business_id, month);

-- Each amount an employee is responsible for (or given back), in the employee's salary currency.
CREATE TABLE employee_entries (
  id               TEXT PRIMARY KEY,
  business_id      TEXT NOT NULL REFERENCES businesses(id),
  employee_id      TEXT NOT NULL REFERENCES employees(id),
  entry_date       TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('advance', 'loss', 'unrecorded_debt', 'charge', 'credit', 'carried')),
  amount           INTEGER NOT NULL,                        -- + owed by the employee (deducted), − given back
  typed_amount     INTEGER NOT NULL,                        -- as typed: US cents or whole Shillings
  typed_currency   TEXT NOT NULL CHECK (typed_currency IN ('USD', 'SLSH')),
  rate             REAL,                                    -- SLSH for $1 used to convert, when converted
  method_id        TEXT,                                    -- advance: paid from
  expense_id       TEXT,                                    -- advance: its expense in the books
  shift_closing_id TEXT,                                    -- loss: the restaurant shift closing it came from
  customer_name    TEXT,                                    -- forgotten debt: who took it
  note             TEXT,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  reverse_reason   TEXT,
  reversed_by      TEXT REFERENCES users(id),
  reversed_at      TEXT,
  reverses_id      TEXT,                                    -- credit: the entry it gives back
  debt_id          TEXT,                                    -- reversed: the customer debt it became
  payment_id       TEXT,                                    -- settled in this salary payment (NULL = this month)
  from_payment_id  TEXT,                                    -- carried: left over from this payment
  created_by       TEXT NOT NULL REFERENCES users(id),
  created_at       TEXT NOT NULL
);
CREATE INDEX idx_employee_entries_employee ON employee_entries(employee_id, payment_id, status);
CREATE INDEX idx_employee_entries_business ON employee_entries(business_id, entry_date);

-- History is never deleted.
CREATE TRIGGER employee_entries_no_delete BEFORE DELETE ON employee_entries BEGIN SELECT RAISE(ABORT, 'employee accounts keep their history'); END;
CREATE TRIGGER salary_payments_no_delete BEFORE DELETE ON salary_payments BEGIN SELECT RAISE(ABORT, 'employee accounts keep their history'); END;

-- Advances and salaries paid are also expenses in the books; they are cancelled from the employee's account only.
ALTER TABLE expenses ADD COLUMN employee_id TEXT;
