-- =====================================================================
--  Kanaga Jewellers Billing – Schema
--  Money is numeric(14,2), weights are numeric(10,3). No floating point.
-- =====================================================================

CREATE TABLE settings (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  shop_name   text NOT NULL DEFAULT 'Kanaga Jewellers',
  address     text NOT NULL DEFAULT '',
  phone       text NOT NULL DEFAULT '',
  gstin       text NOT NULL DEFAULT '',
  gst_pct     numeric(5,2) NOT NULL DEFAULT 3 CHECK (gst_pct BETWEEN 0 AND 28),
  terms       text NOT NULL DEFAULT 'Goods once sold will be exchanged only as per shop policy. Weights verified in the presence of the customer. Subject to local jurisdiction.',
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO settings DEFAULT VALUES;

CREATE TABLE users (
  id                    serial PRIMARY KEY,
  username              text NOT NULL UNIQUE CHECK (username = lower(username) AND username ~ '^[a-z0-9._-]{3,32}$'),
  full_name             text NOT NULL CHECK (length(trim(full_name)) > 0),
  role                  text NOT NULL CHECK (role IN ('admin','pricing','cashier')),
  password_hash         text NOT NULL,
  active                boolean NOT NULL DEFAULT true,
  must_change_password  boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  last_login_at         timestamptz
);

-- Purity masters ------------------------------------------------------
CREATE TABLE purities (
  code   text PRIMARY KEY,
  label  text NOT NULL,
  metal  text NOT NULL CHECK (metal IN ('Gold','Silver')),
  sort   smallint NOT NULL
);
INSERT INTO purities VALUES
  ('24K','24K · 999','Gold',1),('22K','22K · 916','Gold',2),('18K','18K · 750','Gold',3),
  ('S999','Silver 999','Silver',4),('S925','Silver 925','Silver',5);

CREATE TABLE old_purities (
  code   text PRIMARY KEY,
  label  text NOT NULL,
  metal  text NOT NULL CHECK (metal IN ('Gold','Silver')),
  touch  numeric(5,2) NOT NULL,
  sort   smallint NOT NULL
);
INSERT INTO old_purities VALUES
  ('24K','24K',  'Gold',99.90,1),('22K','22K','Gold',91.60,2),('20K','20K','Gold',83.30,3),
  ('18K','18K',  'Gold',75.00,4),('14K','14K','Gold',58.50,5),
  ('S925','Silver 925','Silver',92.50,6),('S800','Silver 800','Silver',80.00,7);

-- Daily board rates (per gram). Latest row = current rate. --------------
CREATE TABLE metal_rates (
  id          bigserial PRIMARY KEY,
  g24         numeric(12,2) NOT NULL CHECK (g24 > 0),
  g22         numeric(12,2) NOT NULL CHECK (g22 > 0),
  g18         numeric(12,2) NOT NULL CHECK (g18 > 0),
  s999        numeric(12,2) NOT NULL CHECK (s999 > 0),
  s925        numeric(12,2) NOT NULL CHECK (s925 > 0),
  old_g24     numeric(12,2) NOT NULL CHECK (old_g24 > 0),   -- old gold buying rate per g fine
  old_silver  numeric(12,2) NOT NULL CHECK (old_silver > 0),-- old silver buying rate per g fine
  set_by      int REFERENCES users(id),
  set_at      timestamptz NOT NULL DEFAULT now()
);

-- Tagged stock --------------------------------------------------------
CREATE TABLE products (
  id          serial PRIMARY KEY,
  tag         text NOT NULL UNIQUE CHECK (tag = upper(tag) AND length(tag) BETWEEN 2 AND 30),
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  purity      text NOT NULL REFERENCES purities(code),
  gross_wt    numeric(10,3) NOT NULL CHECK (gross_wt > 0),
  stone_wt    numeric(10,3) NOT NULL DEFAULT 0 CHECK (stone_wt >= 0),
  va_pct      numeric(5,2)  NOT NULL DEFAULT 0 CHECK (va_pct BETWEEN 0 AND 100),
  making      numeric(12,2) NOT NULL DEFAULT 0 CHECK (making >= 0),
  huid        text CHECK (huid IS NULL OR huid ~ '^[A-Z0-9]{6}$'),
  status      text NOT NULL DEFAULT 'stock' CHECK (status IN ('stock','reserved','sold')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (stone_wt < gross_wt)
);

CREATE TABLE customers (
  id          serial PRIMARY KEY,
  phone       text NOT NULL UNIQUE CHECK (phone ~ '^[0-9]{10}$'),
  name        text NOT NULL,
  address     text NOT NULL DEFAULT '',
  pan         text CHECK (pan IS NULL OR pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Estimates (pricing → cashier approval) -------------------------------
CREATE TABLE estimates (
  id             serial PRIMARY KEY,
  est_no         text NOT NULL UNIQUE,
  customer_id    int  NOT NULL REFERENCES customers(id),
  cust_name      text NOT NULL,
  cust_phone     text NOT NULL,
  cust_address   text NOT NULL DEFAULT '',
  cust_pan       text,
  status         text NOT NULL CHECK (status IN ('pending','approved','rejected','billed')),
  rate_id        bigint NOT NULL REFERENCES metal_rates(id),
  gst_pct        numeric(5,2)  NOT NULL,
  discount       numeric(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  sub_total      numeric(14,2) NOT NULL,
  taxable        numeric(14,2) NOT NULL,
  cgst           numeric(12,2) NOT NULL,
  sgst           numeric(12,2) NOT NULL,
  round_off      numeric(6,2)  NOT NULL,
  grand_total    numeric(14,2) NOT NULL,
  net_wt         numeric(12,3) NOT NULL,
  created_by     int NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     int REFERENCES users(id),
  decided_at     timestamptz,
  reject_reason  text,
  revision       int NOT NULL DEFAULT 0,
  bill_id        int
);
CREATE INDEX estimates_status_idx ON estimates(status, created_at DESC);
CREATE INDEX estimates_creator_idx ON estimates(created_by, created_at DESC);

CREATE TABLE estimate_items (
  id            serial PRIMARY KEY,
  estimate_id   int NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
  line_no       smallint NOT NULL,
  product_id    int REFERENCES products(id),
  tag           text,
  description   text NOT NULL,
  purity        text NOT NULL REFERENCES purities(code),
  huid          text,
  gross_wt      numeric(10,3) NOT NULL CHECK (gross_wt > 0),
  stone_wt      numeric(10,3) NOT NULL DEFAULT 0 CHECK (stone_wt >= 0),
  net_wt        numeric(10,3) NOT NULL,
  rate          numeric(12,2) NOT NULL,
  metal_value   numeric(14,2) NOT NULL,
  va_pct        numeric(5,2)  NOT NULL,
  va_amount     numeric(14,2) NOT NULL,
  making        numeric(12,2) NOT NULL,
  stone_amount  numeric(12,2) NOT NULL,
  amount        numeric(14,2) NOT NULL,
  UNIQUE (estimate_id, line_no),
  CHECK (stone_wt < gross_wt)
);

-- Bills (immutable once written) ----------------------------------------
CREATE TABLE bills (
  id            serial PRIMARY KEY,
  bill_no       text NOT NULL UNIQUE,
  fy            text NOT NULL,
  bill_date     date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  estimate_id   int NOT NULL UNIQUE REFERENCES estimates(id),
  customer_id   int NOT NULL REFERENCES customers(id),
  cust_name     text NOT NULL,
  cust_phone    text NOT NULL,
  cust_address  text NOT NULL,
  cust_pan      text,
  gst_pct       numeric(5,2)  NOT NULL,
  discount      numeric(12,2) NOT NULL,
  sub_total     numeric(14,2) NOT NULL,
  taxable       numeric(14,2) NOT NULL,
  cgst          numeric(12,2) NOT NULL,
  sgst          numeric(12,2) NOT NULL,
  round_off     numeric(6,2)  NOT NULL,
  grand_total   numeric(14,2) NOT NULL,
  net_wt        numeric(12,3) NOT NULL,
  priced_by     int NOT NULL REFERENCES users(id),
  approved_by   int NOT NULL REFERENCES users(id),
  cashier_id    int NOT NULL REFERENCES users(id),
  seal          text NOT NULL DEFAULT ''
);
CREATE INDEX bills_date_idx ON bills(bill_date DESC);
CREATE INDEX bills_phone_idx ON bills(cust_phone);
ALTER TABLE estimates ADD CONSTRAINT estimates_bill_fk FOREIGN KEY (bill_id) REFERENCES bills(id);

CREATE TABLE bill_items (
  id            serial PRIMARY KEY,
  bill_id       int NOT NULL REFERENCES bills(id),
  line_no       smallint NOT NULL,
  tag           text,
  description   text NOT NULL,
  purity        text NOT NULL REFERENCES purities(code),
  huid          text,
  gross_wt      numeric(10,3) NOT NULL,
  stone_wt      numeric(10,3) NOT NULL,
  net_wt        numeric(10,3) NOT NULL,
  rate          numeric(12,2) NOT NULL,
  metal_value   numeric(14,2) NOT NULL,
  va_pct        numeric(5,2)  NOT NULL,
  va_amount     numeric(14,2) NOT NULL,
  making        numeric(12,2) NOT NULL,
  stone_amount  numeric(12,2) NOT NULL,
  amount        numeric(14,2) NOT NULL,
  UNIQUE (bill_id, line_no)
);

CREATE TABLE bill_payments (
  id         serial PRIMARY KEY,
  bill_id    int NOT NULL REFERENCES bills(id),
  mode       text NOT NULL CHECK (mode IN ('Cash','UPI','Card','Bank transfer','Cheque')),
  amount     numeric(14,2) NOT NULL CHECK (amount > 0),
  reference  text NOT NULL DEFAULT ''
);
CREATE INDEX bill_payments_bill_idx ON bill_payments(bill_id);

-- Old gold purchase vouchers (immutable once written) -------------------
CREATE TABLE vouchers (
  id              serial PRIMARY KEY,
  voucher_no      text NOT NULL UNIQUE,
  fy              text NOT NULL,
  voucher_date    date NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  seller_name     text NOT NULL,
  seller_phone    text NOT NULL CHECK (seller_phone ~ '^[0-9]{10}$'),
  seller_address  text NOT NULL DEFAULT '',
  id_type         text NOT NULL CHECK (id_type IN ('Aadhaar','PAN','Voter ID','Driving Licence','Passport')),
  id_number       text NOT NULL,
  rate_id         bigint NOT NULL REFERENCES metal_rates(id),
  gross_value     numeric(14,2) NOT NULL,
  less_charges    numeric(12,2) NOT NULL DEFAULT 0 CHECK (less_charges >= 0),
  payable         numeric(14,2) NOT NULL CHECK (payable >= 0),
  pay_mode        text NOT NULL CHECK (pay_mode IN ('Cash','UPI','Bank transfer','Cheque')),
  reference       text NOT NULL DEFAULT '',
  declaration     text NOT NULL,
  signature       bytea NOT NULL,
  cashier_id      int NOT NULL REFERENCES users(id),
  seal            text NOT NULL DEFAULT ''
);
CREATE INDEX vouchers_date_idx ON vouchers(voucher_date DESC);

CREATE TABLE voucher_items (
  id          serial PRIMARY KEY,
  voucher_id  int NOT NULL REFERENCES vouchers(id),
  line_no     smallint NOT NULL,
  description text NOT NULL,
  purity      text NOT NULL REFERENCES old_purities(code),
  metal       text NOT NULL,
  gross_wt    numeric(10,3) NOT NULL CHECK (gross_wt > 0),
  less_wt     numeric(10,3) NOT NULL CHECK (less_wt >= 0),
  net_wt      numeric(10,3) NOT NULL,
  touch_pct   numeric(5,2)  NOT NULL CHECK (touch_pct > 0 AND touch_pct <= 100),
  fine_wt     numeric(10,3) NOT NULL,
  rate        numeric(12,2) NOT NULL,
  value       numeric(14,2) NOT NULL,
  UNIQUE (voucher_id, line_no)
);

-- Numbering, cash, audit ------------------------------------------------
CREATE TABLE doc_sequences (
  kind     text NOT NULL,
  fy       text NOT NULL,
  last_no  int  NOT NULL,
  PRIMARY KEY (kind, fy)
);

CREATE TABLE cash_openings (
  day     date PRIMARY KEY,
  amount  numeric(14,2) NOT NULL CHECK (amount >= 0),
  set_by  int REFERENCES users(id),
  set_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  user_id    int REFERENCES users(id),
  action     text NOT NULL,
  entity     text NOT NULL,
  entity_ref text,
  detail     jsonb
);
CREATE INDEX audit_log_at_idx ON audit_log(at DESC);

-- Every print of a bill/voucher/day book is recorded. First print = Original, later = Duplicate.
CREATE TABLE doc_prints (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('bill','voucher','daybook')),
  doc_ref     text NOT NULL,
  printed_by  int REFERENCES users(id),
  printed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX doc_prints_ref_idx ON doc_prints(kind, doc_ref);

CREATE TABLE schema_migrations (
  name        text PRIMARY KEY,
  applied_at  timestamptz NOT NULL DEFAULT now()
);
