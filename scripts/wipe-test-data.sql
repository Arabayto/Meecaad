-- ONE-TIME CLEAN START — removes all test activity from every business before real use.
--
-- Clears: products and stock, sales, returns, orders, purchases, expenses, debt payments,
-- customers, suppliers, the books (journal, balances, daily totals), daily and shift closings,
-- month locks, fuel shifts/sales/inventory/tanks, profit summaries, the audit log and
-- sign-in throttling.
-- Keeps: users and their roles, employees (their advances, losses and salaries paid are cleared), businesses, payment methods, settings (shift times …),
-- expense categories, restaurant tables, exchange rates, the migrations record.
--
-- It cannot be undone except from a D1 backup (Time Travel). Run it once:
--   npx wrangler d1 time-travel info meecaad            (note the time, in case)
--   npx wrangler d1 execute meecaad --remote --file=scripts/wipe-test-data.sql
--
-- The journal and the audit log are append-only (triggers refuse deletes). For this one-time
-- reset the triggers are dropped, the rows deleted, and the triggers created again exactly as in
-- migrations/0001_init.sql. Rows are deleted children first, so it also runs in the D1 console
-- (dashboard) with foreign keys on.

DROP TRIGGER IF EXISTS journal_entries_no_update;
DROP TRIGGER IF EXISTS journal_entries_no_delete;
DROP TRIGGER IF EXISTS journal_lines_no_update;
DROP TRIGGER IF EXISTS journal_lines_no_delete;
DROP TRIGGER IF EXISTS audit_no_update;
DROP TRIGGER IF EXISTS audit_no_delete;
DROP TRIGGER IF EXISTS employee_entries_no_delete;
DROP TRIGGER IF EXISTS salary_payments_no_delete;

-- The books and their summaries
DELETE FROM journal_lines;
DELETE FROM journal_entries;
DELETE FROM account_balances;
DELETE FROM daily_totals;
DELETE FROM item_daily;
DELETE FROM sales_daily;

-- Sales, returns, restaurant orders
DELETE FROM sale_return_items;
DELETE FROM sale_returns;
DELETE FROM sale_payments;
DELETE FROM order_sales;
DELETE FROM sale_items;
DELETE FROM open_order_items;
DELETE FROM open_orders;
DELETE FROM sales;

-- Purchases, expenses, debt payments, closings, locks
-- Employee accounts (the employees themselves stay, like users)
DELETE FROM employee_entries;
DELETE FROM salary_payments;

DELETE FROM purchase_items;
DELETE FROM purchases;
DELETE FROM expenses;
DELETE FROM money_movements;
DELETE FROM customer_debts;
DELETE FROM slsh_entries;
DELETE FROM debt_reminders;
DELETE FROM daily_closing_lines;
DELETE FROM daily_closings;
DELETE FROM shift_closing_items;
DELETE FROM shift_closing_lines;
DELETE FROM shift_closings;
DELETE FROM period_locks;

-- Stock history first (it points at products and fuel tanks)
DELETE FROM stock_movements;

-- Fuel station
DELETE FROM duty_sales;
DELETE FROM duty_shifts;
DELETE FROM fuel_sales;
DELETE FROM fuel_sessions;
DELETE FROM fuel_shift_payments;
DELETE FROM fuel_shift_readings;
DELETE FROM fuel_shifts;
DELETE FROM tank_dips;
DELETE FROM fuel_stock_log;
DELETE FROM fuel_items;
DELETE FROM fuel_pumps;
DELETE FROM fuel_tanks;

-- Products
DELETE FROM price_changes;
DELETE FROM product_images;
DELETE FROM products;

-- Customers and suppliers
DELETE FROM customer_businesses;
DELETE FROM customers;
DELETE FROM supplier_businesses;
DELETE FROM suppliers;

-- Housekeeping
DELETE FROM idempotency_keys;
DELETE FROM login_attempts;
DELETE FROM audit_log;

-- Append-only again (same definitions as migrations/0001_init.sql)
CREATE TRIGGER journal_entries_no_update BEFORE UPDATE ON journal_entries BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
CREATE TRIGGER journal_entries_no_delete BEFORE DELETE ON journal_entries BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
CREATE TRIGGER journal_lines_no_update BEFORE UPDATE ON journal_lines BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
CREATE TRIGGER journal_lines_no_delete BEFORE DELETE ON journal_lines BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER employee_entries_no_delete BEFORE DELETE ON employee_entries BEGIN SELECT RAISE(ABORT, 'employee accounts keep their history'); END;
CREATE TRIGGER salary_payments_no_delete BEFORE DELETE ON salary_payments BEGIN SELECT RAISE(ABORT, 'employee accounts keep their history'); END;

-- The first line of the new audit log says when the system was cleared and by whom (the owner).
INSERT INTO audit_log (user_id, business_id, action, entity, entity_id, details, created_at)
SELECT id, NULL, 'clean_start', 'system', NULL, '{"note":"All test data cleared before real use"}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1;
