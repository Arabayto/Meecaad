-- Roles made simple: Super Admin (the owner, everything), Branch Admin (users_businesses.role
-- 'manager': runs one business and its sales team) and Sales ('staff'). Cashiers become Sales.
UPDATE user_businesses SET role = 'staff' WHERE role = 'cashier';
