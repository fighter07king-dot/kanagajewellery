-- =====================================================================
--  Employees: each salesperson gets their own login (attendance), with
--  a mobile number and a designation shown in the attendance reports.
-- =====================================================================
ALTER TABLE users
  ADD COLUMN mobile      text NOT NULL DEFAULT '' CHECK (mobile = '' OR mobile ~ '^[6-9][0-9]{9}$'),
  ADD COLUMN designation text NOT NULL DEFAULT '' CHECK (length(designation) <= 40);

-- Existing attendance-only logins are salespeople unless the owner says otherwise.
UPDATE users SET designation = 'Salesperson' WHERE role = 'staff' AND designation = '';
