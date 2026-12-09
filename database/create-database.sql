-- Run ONCE in "SQL Shell (psql)" as the postgres user:
--   \i 'C:/path/to/kanaga-jewellers-billing/database/create-database.sql'
-- (or copy-paste these three lines). The password must match DATABASE_URL in server/.env.
CREATE ROLE kanaga LOGIN PASSWORD 'Kanaga2026';
CREATE DATABASE kanaga_billing OWNER kanaga;
ALTER DATABASE kanaga_billing SET timezone TO 'Asia/Kolkata';
