-- 012: inventory manager – jewellery comes into the shop with a printed tag, pricing scans it.
--
--  * New login role "inventory" (inventory manager): records stock coming in (supplier, supplier bill), one line per
--    piece with product type, purity, weights, stone details, VA, making charge (per piece or per gram), size, HUID
--    and an optional RFID tag ID. Each piece gets the next tag number for its product type (RG00001, CH00001 …),
--    and the tags are printed with a barcode.
--  * Pricing scans the tag (phone camera, barcode gun or RFID reader – by tag no., RFID ID or HUID); the piece's
--    stored stone value and making charge are used for the price.
--  * A piece's details can be corrected only while it is in stock; once it is on an estimate or sold, it is locked.
--  * Estimates get an extra discount / round-off that applies only if the cashier bills it as a Non-GST bill.

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','pricing','cashier','staff','inventory'));

CREATE TABLE product_categories (
  code   text PRIMARY KEY CHECK (code ~ '^[A-Z]{2,3}$'),
  name   text NOT NULL UNIQUE,
  sort   int  NOT NULL DEFAULT 100
);
INSERT INTO product_categories(code, name, sort) VALUES
  ('RG','Ring',10), ('CH','Chain',20), ('BG','Bangle',30), ('NK','Necklace',40), ('ER','Earrings',50), ('PD','Pendant',60),
  ('BR','Bracelet',70), ('MS','Mangalsutra',80), ('HR','Haram',90), ('AN','Anklet',100), ('NP','Nose pin',110),
  ('CN','Coin',120), ('SV','Silver article',130), ('OT','Other',200);

CREATE TABLE tag_counters (code text PRIMARY KEY REFERENCES product_categories(code), last int NOT NULL DEFAULT 0);

-- Next free tag for a product type: RG00001, RG00002 … (skips any tag already typed in by hand).
CREATE FUNCTION next_tag(p_code text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v int; t text;
BEGIN
  LOOP
    INSERT INTO tag_counters(code, last) VALUES (p_code, 1)
      ON CONFLICT (code) DO UPDATE SET last = tag_counters.last + 1 RETURNING last INTO v;
    t := p_code || lpad(v::text, 5, '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM products WHERE tag = t);
  END LOOP;
  RETURN t;
END $$;

CREATE TABLE stock_inwards (
  id            serial PRIMARY KEY,
  inward_no     text NOT NULL UNIQUE,
  fy            text NOT NULL,
  inward_date   date NOT NULL DEFAULT current_date,
  supplier      text NOT NULL CHECK (length(trim(supplier)) > 0),
  supplier_ref  text NOT NULL DEFAULT '',
  note          text NOT NULL DEFAULT '',
  created_by    int  NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS category     text REFERENCES product_categories(code),
  ADD COLUMN IF NOT EXISTS stone_type   text NOT NULL DEFAULT '' CHECK (length(stone_type) <= 60),
  ADD COLUMN IF NOT EXISTS stone_pcs    int  NOT NULL DEFAULT 0 CHECK (stone_pcs BETWEEN 0 AND 9999),
  ADD COLUMN IF NOT EXISTS stone_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (stone_amount >= 0),
  ADD COLUMN IF NOT EXISTS making_mode  text NOT NULL DEFAULT 'fixed' CHECK (making_mode IN ('fixed','per_g')),
  ADD COLUMN IF NOT EXISTS size         text NOT NULL DEFAULT '' CHECK (length(size) <= 20),
  ADD COLUMN IF NOT EXISTS rfid         text UNIQUE CHECK (rfid IS NULL OR rfid ~ '^[A-Z0-9]{4,64}$'),
  ADD COLUMN IF NOT EXISTS inward_id    int REFERENCES stock_inwards(id),
  ADD COLUMN IF NOT EXISTS created_by   int REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS note         text NOT NULL DEFAULT '' CHECK (length(note) <= 200);
CREATE INDEX IF NOT EXISTS products_inward_idx ON products(inward_id);
CREATE INDEX IF NOT EXISTS products_huid_idx ON products(huid) WHERE huid IS NOT NULL;

-- Details of a piece are fixed once it is on an estimate or sold; status changes and RFID linking stay possible in stock.
CREATE FUNCTION trg_product_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'stock' THEN RAISE EXCEPTION 'Tag % is % and cannot be removed', OLD.tag, OLD.status; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'stock' AND
     (NEW.tag, NEW.name, NEW.purity, NEW.gross_wt, NEW.stone_wt, NEW.va_pct, NEW.making, NEW.making_mode, NEW.huid, NEW.category,
      NEW.stone_type, NEW.stone_pcs, NEW.stone_amount, NEW.size, NEW.rfid)
     IS DISTINCT FROM
     (OLD.tag, OLD.name, OLD.purity, OLD.gross_wt, OLD.stone_wt, OLD.va_pct, OLD.making, OLD.making_mode, OLD.huid, OLD.category,
      OLD.stone_type, OLD.stone_pcs, OLD.stone_amount, OLD.size, OLD.rfid) THEN
    RAISE EXCEPTION 'Tag % is % – its details are locked', OLD.tag, OLD.status;
  END IF;
  IF NEW.tag <> OLD.tag THEN RAISE EXCEPTION 'A tag number cannot be changed once printed'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER products_guard BEFORE UPDATE OR DELETE ON products FOR EACH ROW EXECUTE FUNCTION trg_product_guard();

-- Tag prints are counted like bills.
ALTER TABLE doc_prints DROP CONSTRAINT IF EXISTS doc_prints_kind_check;
ALTER TABLE doc_prints ADD CONSTRAINT doc_prints_kind_check CHECK (kind IN ('bill','voucher','daybook','receipt','tag'));

-- Extra discount / round-off for a Non-GST bill, set at pricing, locked with the rest of the price.
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS nongst_discount numeric(12,2) NOT NULL DEFAULT 0 CHECK (nongst_discount >= 0);

CREATE FUNCTION fn_set_nongst_discount(p_id int, p_value text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e estimates; v numeric := round(coalesce(nullif(trim(coalesce(p_value, '')), '')::numeric, 0), 2);
BEGIN
  SELECT * INTO e FROM estimates WHERE id = p_id;
  IF v < 0 THEN RAISE EXCEPTION 'Non-GST discount cannot be negative'; END IF;
  IF v >= e.taxable THEN RAISE EXCEPTION 'Non-GST discount must be less than the amount after discount (Rs. %)', inr_fmt(e.taxable); END IF;
  UPDATE estimates SET nongst_discount = v WHERE id = p_id;
END $$;

CREATE OR REPLACE FUNCTION estimate_bill_total(p_est int, p_type text) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_type = 'non_gst' THEN round(greatest(e.taxable - e.nongst_discount, 0), 0) ELSE e.grand_total END FROM estimates e WHERE e.id = p_est
$$;

CREATE OR REPLACE FUNCTION trg_estimate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE editing boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Estimates cannot be deleted'; END IF;
  editing := coalesce(current_setting('kj.editing_estimate', true), '') = OLD.id::text;
  IF OLD.status = 'billed' THEN
    RAISE EXCEPTION 'Estimate % is billed and locked', OLD.est_no;
  END IF;
  IF NOT editing AND (NEW.sub_total, NEW.discount, NEW.taxable, NEW.cgst, NEW.sgst, NEW.grand_total, NEW.customer_id, NEW.rate_id, NEW.net_wt, NEW.nongst_discount)
       IS DISTINCT FROM (OLD.sub_total, OLD.discount, OLD.taxable, OLD.cgst, OLD.sgst, OLD.grand_total, OLD.customer_id, OLD.rate_id, OLD.net_wt, OLD.nongst_discount) THEN
    RAISE EXCEPTION 'Estimate % is locked – the price cannot be changed', OLD.est_no;
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending'     AND NEW.status IN ('approved','rejected')) OR
       (OLD.status = 'pending'     AND NEW.status = 'rate_review' AND editing) OR
       (OLD.status = 'rate_review' AND NEW.status IN ('pending','rejected')) OR
       (OLD.status = 'rejected'    AND NEW.status IN ('pending','rate_review') AND editing) OR
       (OLD.status = 'approved'    AND NEW.status = 'billed')) THEN
    RAISE EXCEPTION 'Estimate % cannot move from % to %', OLD.est_no, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION fn_fill_estimate(p_id int, p_items jsonb, p_discount numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r metal_rates := current_rates();
  s settings;
  it jsonb; ln int := 0; pr products;
  v_pid int; v_tag text; v_huid text; v_desc text; v_purity text;
  v_gross numeric; v_stone numeric; v_net numeric; v_board numeric; v_rate numeric; v_metal numeric;
  v_vapct numeric; v_va numeric; v_making numeric; v_stoneamt numeric;
  v_sub numeric := 0; v_wt numeric := 0; v_disc numeric; v_taxable numeric; v_half numeric; v_total numeric; v_grand numeric;
BEGIN
  IF r.id IS NULL THEN RAISE EXCEPTION 'Today''s rates are not set. Ask the owner to update rates.'; END IF;
  SELECT * INTO s FROM settings WHERE id = 1;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one item';
  END IF;
  IF jsonb_array_length(p_items) > 60 THEN RAISE EXCEPTION 'An estimate can have at most 60 items'; END IF;

  PERFORM set_config('kj.editing_estimate', p_id::text, true);
  DELETE FROM estimate_items WHERE estimate_id = p_id;

  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    ln := ln + 1; v_pid := NULL; v_tag := NULL;
    v_huid := nullif(upper(trim(coalesce(it->>'huid', ''))), '');
    IF nullif(it->>'productId', '') IS NOT NULL THEN
      SELECT * INTO pr FROM products WHERE id = (it->>'productId')::int FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Item %: tagged item not found', ln; END IF;
      IF pr.status <> 'stock' THEN RAISE EXCEPTION 'Item %: % is not available (%)', ln, pr.tag, pr.status; END IF;
      v_pid := pr.id; v_tag := pr.tag; v_purity := pr.purity;
      v_gross := pr.gross_wt; v_stone := pr.stone_wt;
      v_desc := coalesce(nullif(trim(it->>'description'), ''), pr.name);
      v_huid := coalesce(v_huid, pr.huid);
      UPDATE products SET status = 'reserved', updated_at = now() WHERE id = pr.id;
    ELSE
      v_purity := it->>'purity';
      v_gross  := nullif(it->>'grossWt', '')::numeric;
      v_stone  := coalesce(nullif(it->>'stoneWt', '')::numeric, 0);
      v_desc   := trim(coalesce(it->>'description', ''));
    END IF;

    IF v_desc = '' THEN RAISE EXCEPTION 'Item %: enter a description', ln; END IF;
    IF NOT EXISTS (SELECT 1 FROM purities WHERE code = v_purity) THEN RAISE EXCEPTION 'Item %: choose a valid purity', ln; END IF;
    IF v_gross IS NULL OR v_gross <= 0 THEN RAISE EXCEPTION 'Item %: enter the gross weight', ln; END IF;
    IF v_stone < 0 OR v_stone >= v_gross THEN RAISE EXCEPTION 'Item %: stone weight must be less than gross weight', ln; END IF;

    v_vapct    := coalesce(nullif(it->>'vaPct', '')::numeric, CASE WHEN v_pid IS NOT NULL THEN pr.va_pct END, 0);
    v_making   := round(coalesce(nullif(it->>'making', '')::numeric,
                    CASE WHEN v_pid IS NOT NULL THEN CASE WHEN pr.making_mode = 'per_g' THEN pr.making * (v_gross - v_stone) ELSE pr.making END END, 0), 2);
    v_stoneamt := round(coalesce(nullif(it->>'stoneAmount', '')::numeric, CASE WHEN v_pid IS NOT NULL THEN pr.stone_amount END, 0), 2);
    IF v_vapct < 0 OR v_vapct > 100 THEN RAISE EXCEPTION 'Item %: VA %% must be between 0 and 100', ln; END IF;
    IF v_making < 0 OR v_stoneamt < 0 THEN RAISE EXCEPTION 'Item %: charges cannot be negative', ln; END IF;

    v_board := rate_of(r, v_purity);
    v_rate  := round(coalesce(nullif(it->>'rate', '')::numeric, v_board), 2);
    IF v_rate < round(v_board * 0.5, 2) OR v_rate > round(v_board * 2, 2) THEN
      RAISE EXCEPTION 'Item %: special rate must be between Rs. % and Rs. % per gram (board rate Rs. %)',
        ln, inr_fmt(v_board * 0.5), inr_fmt(v_board * 2), inr_fmt(v_board);
    END IF;

    v_gross := round(v_gross, 3); v_stone := round(v_stone, 3);
    v_net   := v_gross - v_stone;
    v_metal := round(v_net * v_rate, 2);
    v_va    := round(v_metal * v_vapct / 100, 2);

    INSERT INTO estimate_items(estimate_id, line_no, product_id, tag, description, purity, huid, gross_wt, stone_wt, net_wt,
                               board_rate, rate, metal_value, va_pct, va_amount, making, stone_amount, amount)
    VALUES (p_id, ln, v_pid, v_tag, v_desc, v_purity, v_huid, v_gross, v_stone, v_net,
            v_board, v_rate, v_metal, v_vapct, v_va, v_making, v_stoneamt, v_metal + v_va + v_making + v_stoneamt);

    v_sub := v_sub + v_metal + v_va + v_making + v_stoneamt;
    v_wt  := v_wt + v_net;
  END LOOP;

  v_disc := round(coalesce(p_discount, 0), 2);
  IF v_disc < 0 THEN RAISE EXCEPTION 'Discount cannot be negative'; END IF;
  IF v_disc > v_sub THEN RAISE EXCEPTION 'Discount cannot be more than the gross amount'; END IF;
  v_taxable := v_sub - v_disc;
  v_half    := round(v_taxable * s.gst_pct / 200, 2);
  v_total   := v_taxable + 2 * v_half;
  v_grand   := round(v_total, 0);

  UPDATE estimates SET rate_id = r.id, gst_pct = s.gst_pct, discount = v_disc, sub_total = v_sub, taxable = v_taxable,
         cgst = v_half, sgst = v_half, round_off = v_grand - v_total, grand_total = v_grand, net_wt = v_wt
   WHERE id = p_id;
END $$;

CREATE OR REPLACE FUNCTION fn_create_estimate(p_user int, p jsonb) RETURNS int LANGUAGE plpgsql AS $$
DECLARE c customers; r metal_rates := current_rates(); v_id int; e estimates;
BEGIN
  PERFORM assert_role(p_user, ARRAY['pricing','admin']);
  IF r.id IS NULL THEN RAISE EXCEPTION 'Today''s rates are not set. Ask the owner to update rates.'; END IF;
  c := upsert_customer(p->'customer');
  INSERT INTO estimates(est_no, customer_id, cust_name, cust_phone, cust_address, cust_pan, status, rate_id, gst_pct,
                        sub_total, taxable, cgst, sgst, round_off, grand_total, net_wt, created_by)
  VALUES (next_doc_no('EST', fin_year(current_date)), c.id, c.name, c.phone, c.address, c.pan, 'pending', r.id, 0,
          0, 0, 0, 0, 0, 0, 0, p_user)
  RETURNING id INTO v_id;
  PERFORM fn_fill_estimate(v_id, p->'items', nullif(p->>'discount', '')::numeric);
  PERFORM fn_set_nongst_discount(v_id, p->>'nonGstDiscount');
  PERFORM check_pan(v_id);
  PERFORM fn_route_estimate(p_user, v_id, p->>'rateNote');
  PERFORM set_config('kj.editing_estimate', '', true);
  SELECT * INTO e FROM estimates WHERE id = v_id;
  PERFORM log_audit(p_user, 'estimate.create', 'estimate', e.est_no,
    jsonb_build_object('grand_total', e.grand_total, 'status', e.status, 'rate_note', e.rate_note));
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION fn_revise_estimate(p_user int, p_id int, p jsonb) RETURNS int LANGUAGE plpgsql AS $$
DECLARE u users; e estimates; c customers;
BEGIN
  u := assert_role(p_user, ARRAY['pricing','admin']);
  SELECT * INTO e FROM estimates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
  IF e.status <> 'rejected' THEN RAISE EXCEPTION 'Only estimates that were sent back can be revised'; END IF;
  IF u.role <> 'admin' AND e.created_by <> p_user THEN
    RAISE EXCEPTION 'Only the person who priced this estimate can revise it';
  END IF;
  PERFORM set_config('kj.editing_estimate', p_id::text, true);
  c := upsert_customer(p->'customer');
  UPDATE estimates SET customer_id = c.id, cust_name = c.name, cust_phone = c.phone, cust_address = c.address, cust_pan = c.pan,
         status = 'pending', reject_reason = NULL, decided_by = NULL, decided_at = NULL, revision = revision + 1, priced_by = p_user
   WHERE id = p_id;
  PERFORM fn_fill_estimate(p_id, p->'items', nullif(p->>'discount', '')::numeric);
  PERFORM fn_set_nongst_discount(p_id, p->>'nonGstDiscount');
  PERFORM check_pan(p_id);
  PERFORM fn_route_estimate(p_user, p_id, p->>'rateNote');
  PERFORM set_config('kj.editing_estimate', '', true);
  SELECT * INTO e FROM estimates WHERE id = p_id;
  PERFORM log_audit(p_user, 'estimate.revise', 'estimate', e.est_no,
    jsonb_build_object('grand_total', e.grand_total, 'revision', e.revision, 'status', e.status));
  RETURN p_id;
END $$;

CREATE OR REPLACE FUNCTION fn_generate_bill(p_user int, p_estimate_id int, p_payments jsonb, p_key text, p_bill_type text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  e estimates; v_fy text := fin_year(current_date); v_no text; v_id int; pay record; cr credit_requests;
  v_type text := coalesce(nullif(p_bill_type, ''), 'gst');
  v_gst numeric; v_cgst numeric; v_sgst numeric; v_round numeric; v_grand numeric;
  v_credit numeric := 0; v_due date; v_cr int; v_disc numeric; v_taxable numeric;
BEGIN
  PERFORM assert_role(p_user, ARRAY['cashier','admin']);
  IF v_type NOT IN ('gst','non_gst') THEN RAISE EXCEPTION 'Choose the bill type: GST or Non-GST'; END IF;
  SELECT * INTO e FROM estimates WHERE id = p_estimate_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
  IF e.status <> 'approved' THEN
    RAISE EXCEPTION 'Estimate % is not approved for billing (status: %)', e.est_no, e.status;
  END IF;

  IF v_type = 'gst' THEN
    v_gst := e.gst_pct; v_cgst := e.cgst; v_sgst := e.sgst; v_round := e.round_off; v_grand := e.grand_total;
    v_disc := e.discount; v_taxable := e.taxable;
  ELSE
    v_gst := 0; v_cgst := 0; v_sgst := 0;
    -- Non-GST bill: the extra discount / round-off set at pricing applies only here.
    v_disc := e.discount + e.nongst_discount; v_taxable := greatest(e.taxable - e.nongst_discount, 0);
    v_grand := round(v_taxable, 0);
    v_round := v_grand - v_taxable;
  END IF;

  SELECT * INTO pay FROM check_payments(p_payments);
  SELECT * INTO cr FROM credit_requests WHERE estimate_id = e.id AND status = 'approved' FOR UPDATE;

  IF pay.total > v_grand THEN
    RAISE EXCEPTION 'Payment total Rs. % is more than the % bill amount Rs. %', inr_fmt(pay.total),
      CASE WHEN v_type = 'gst' THEN 'GST' ELSE 'Non-GST' END, inr_fmt(v_grand);
  ELSIF pay.total < v_grand THEN
    IF cr.id IS NULL THEN
      IF pay.total = 0 THEN RAISE EXCEPTION 'Enter the payment received'; END IF;
      RAISE EXCEPTION 'Payment total Rs. % does not match the % bill amount Rs. %. To keep the rest pending, ask for admin approval first.',
        inr_fmt(pay.total), CASE WHEN v_type = 'gst' THEN 'GST' ELSE 'Non-GST' END, inr_fmt(v_grand);
    END IF;
    IF cr.bill_type <> v_type OR cr.bill_total <> v_grand THEN
      RAISE EXCEPTION 'The pending amount was approved for a % bill of Rs. %. Choose that bill type, or cancel the approval and ask again.',
        CASE WHEN cr.bill_type = 'gst' THEN 'GST' ELSE 'Non-GST' END, inr_fmt(cr.bill_total);
    END IF;
    IF pay.total < cr.paid_now THEN
      RAISE EXCEPTION 'The admin approved Rs. % pending, so at least Rs. % must be paid now (entered Rs. %)',
        inr_fmt(cr.pending), inr_fmt(cr.paid_now), inr_fmt(pay.total);
    END IF;
    v_credit := v_grand - pay.total; v_due := cr.due_date; v_cr := cr.id;
  END IF;

  IF pay.cash >= 200000 THEN
    RAISE EXCEPTION 'Cash of Rs. 2,00,000 or more for one bill is not allowed (Income Tax Sec 269ST)';
  END IF;
  IF v_grand >= 200000 AND e.cust_pan IS NULL THEN
    RAISE EXCEPTION 'Bill is Rs. 2 lakh or more – the customer''s PAN is needed. Send the estimate back to add it.';
  END IF;

  v_no := next_doc_no(CASE WHEN v_type = 'gst' THEN 'INV' ELSE 'NGB' END, v_fy);
  INSERT INTO bills(bill_no, fy, bill_date, estimate_id, customer_id, cust_name, cust_phone, cust_address, cust_pan,
                    gst_pct, discount, sub_total, taxable, cgst, sgst, round_off, grand_total, net_wt,
                    priced_by, approved_by, cashier_id, bill_type, credit_amount, due_date, credit_request_id)
  VALUES (v_no, v_fy, current_date, e.id, e.customer_id, e.cust_name, e.cust_phone, e.cust_address, e.cust_pan,
          v_gst, v_disc, e.sub_total, v_taxable, v_cgst, v_sgst, v_round, v_grand, e.net_wt,
          coalesce(e.priced_by, e.created_by), e.decided_by, p_user, v_type, v_credit, v_due, v_cr)
  RETURNING id INTO v_id;

  INSERT INTO bill_items(bill_id, line_no, tag, description, purity, huid, gross_wt, stone_wt, net_wt, rate, metal_value,
                         va_pct, va_amount, making, stone_amount, amount)
  SELECT v_id, line_no, tag, description, purity, huid, gross_wt, stone_wt, net_wt, rate, metal_value,
         va_pct, va_amount, making, stone_amount, amount
    FROM estimate_items WHERE estimate_id = e.id ORDER BY line_no;

  IF pay.total > 0 THEN
    INSERT INTO bill_payments(bill_id, mode, amount, reference)
    SELECT v_id, x->>'mode', round((x->>'amount')::numeric, 2), trim(coalesce(x->>'reference', ''))
      FROM jsonb_array_elements(p_payments) WITH ORDINALITY AS t(x, o) ORDER BY o;
  END IF;

  UPDATE bills SET seal = make_seal(bill_seal_payload(v_id), p_key) WHERE id = v_id;
  UPDATE estimates SET status = 'billed', bill_id = v_id WHERE id = e.id;
  UPDATE products SET status = 'sold', updated_at = now()
   WHERE id IN (SELECT product_id FROM estimate_items WHERE estimate_id = e.id AND product_id IS NOT NULL);
  IF cr.id IS NOT NULL THEN
    IF v_credit > 0 THEN
      UPDATE credit_requests SET status = 'used', bill_id = v_id, closed_by = p_user, closed_at = now(), close_note = 'Bill ' || v_no WHERE id = cr.id;
    ELSE
      UPDATE credit_requests SET status = 'cancelled', closed_by = p_user, closed_at = now(), close_note = 'Paid in full at billing (' || v_no || ')' WHERE id = cr.id;
    END IF;
  END IF;
  -- An unanswered request is closed by the bill too.
  UPDATE credit_requests SET status = 'cancelled', closed_by = p_user, closed_at = now(), close_note = 'Billed without waiting (' || v_no || ')'
   WHERE estimate_id = e.id AND status = 'pending';
  PERFORM log_audit(p_user, 'bill.create', 'bill', v_no,
    jsonb_build_object('estimate', e.est_no, 'bill_type', v_type, 'grand_total', v_grand, 'payments', p_payments,
                       'pending', NULLIF(v_credit, 0), 'due', v_due));
  RETURN v_no;
END $$;

CREATE OR REPLACE FUNCTION fn_attendance_punch(p_user int, p_action text, p jsonb, p_selfie bytea, p_ip text, p_ua text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  u users; s settings; a attendance; chk record;
  v_lat numeric := round(nullif(p->>'lat', '')::numeric, 6);
  v_lng numeric := round(nullif(p->>'lng', '')::numeric, 6);
  v_acc numeric := round(nullif(p->>'accuracy', '')::numeric, 1);
  v_age numeric := nullif(p->>'ageMs', '')::numeric;
  v_now time := localtime(0);
  v_start time; v_end time; v_opens time;
BEGIN
  u := assert_role(p_user, ARRAY['staff','pricing','cashier','inventory']);
  SELECT * INTO s FROM settings WHERE id = 1;
  IF p_action NOT IN ('in','out') THEN RAISE EXCEPTION 'Unknown attendance action'; END IF;
  v_start := coalesce(u.shift_start, s.att_start);
  v_end   := coalesce(u.shift_end, s.att_end);
  v_opens := CASE WHEN v_start - make_interval(mins => s.att_open_before_min) > v_start THEN '00:00'::time
                  ELSE v_start - make_interval(mins => s.att_open_before_min) END;

  SELECT * INTO chk FROM fn_attendance_check(v_lat, v_lng, v_acc, v_age);

  -- Timing window (checked after the location so a refusal always says the most useful thing first).
  IF chk.refusal IS NULL AND p_action = 'in' THEN
    IF v_now < v_opens THEN
      chk.refusal := format('Check-in opens at %s. Your timing is %s to %s.', fmt_time12(v_opens), fmt_time12(v_start), fmt_time12(v_end));
    ELSIF v_now >= v_end THEN
      chk.refusal := format('Check-in is closed for today. Your timing ended at %s.', fmt_time12(v_end));
    END IF;
  END IF;

  IF chk.refusal IS NULL AND p_action = 'in' THEN
    IF p_selfie IS NULL AND s.att_selfie_required THEN
      chk.refusal := 'A selfie is required to check in. Take the photo with the camera.';
    ELSIF p_selfie IS NOT NULL THEN
      BEGIN
        PERFORM assert_image(p_selfie, 'selfie', true);
      EXCEPTION WHEN OTHERS THEN chk.refusal := SQLERRM;
      END;
    END IF;
  END IF;

  SELECT * INTO a FROM attendance WHERE user_id = p_user AND day = current_date FOR UPDATE;
  IF chk.refusal IS NULL THEN
    IF p_action = 'in' AND FOUND THEN
      chk.refusal := CASE WHEN a.check_out_at IS NULL THEN format('You already checked in today at %s.', fmt_time12(a.check_in_at::time))
                          ELSE 'You already checked in and out today.' END;
    ELSIF p_action = 'out' AND NOT FOUND THEN
      chk.refusal := 'You have not checked in today.';
    ELSIF p_action = 'out' AND a.check_out_at IS NOT NULL THEN
      chk.refusal := format('You already checked out today at %s.', fmt_time12(a.check_out_at::time));
    ELSIF p_action = 'out' AND a.check_in_at > now() - interval '1 minute' THEN
      chk.refusal := 'You checked in less than a minute ago.';
    END IF;
  END IF;

  IF chk.refusal IS NOT NULL THEN
    INSERT INTO attendance_attempts(user_id, action, reason, lat, lng, accuracy_m, distance_m, ip, user_agent)
    VALUES (p_user, p_action, chk.refusal, v_lat, v_lng, v_acc, chk.distance, coalesce(p_ip, ''), left(coalesce(p_ua, ''), 300));
    RETURN jsonb_build_object('ok', false, 'message', chk.refusal, 'distance', chk.distance);
  END IF;

  IF p_action = 'in' THEN
    INSERT INTO attendance(user_id, day, in_lat, in_lng, in_accuracy_m, in_distance_m, in_selfie, in_ip, in_ua,
                           sched_start, sched_end, grace_min, late_min)
    VALUES (p_user, current_date, v_lat, v_lng, v_acc, chk.distance, p_selfie, coalesce(p_ip, ''), left(coalesce(p_ua, ''), 300),
            v_start, v_end, s.att_grace_min, att_late_minutes(v_now, v_start, s.att_grace_min))
    RETURNING * INTO a;
    PERFORM log_audit(p_user, 'attendance.in', 'attendance', u.username,
      jsonb_build_object('distance_m', chk.distance, 'accuracy_m', v_acc, 'late_min', a.late_min));
  ELSE
    UPDATE attendance SET check_out_at = now(), out_lat = v_lat, out_lng = v_lng, out_accuracy_m = v_acc, out_distance_m = chk.distance,
           out_ip = coalesce(p_ip, ''), out_ua = left(coalesce(p_ua, ''), 300), early_min = att_early_minutes(v_now, a.sched_end)
     WHERE id = a.id RETURNING * INTO a;
    PERFORM log_audit(p_user, 'attendance.out', 'attendance', u.username,
      jsonb_build_object('distance_m', chk.distance, 'accuracy_m', v_acc, 'early_min', a.early_min));
  END IF;
  RETURN jsonb_build_object('ok', true, 'distance', chk.distance, 'checkInAt', a.check_in_at, 'checkOutAt', a.check_out_at,
                            'lateMin', a.late_min, 'earlyMin', a.early_min);
END $$;

CREATE OR REPLACE FUNCTION fn_wipe_execute(p_admin int, p_id int) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r data_wipe_requests; t text; n bigint; counts jsonb := '{}';
  locked_tables text[] := ARRAY['due_receipt_payments','due_receipts','credit_requests','bill_payments','bill_items','bills','voucher_items','vouchers','old_gold_quote_items','old_gold_quotes',
                                'daybook_entries','attendance','attendance_attempts'];
  sales_tables text[] := ARRAY['due_receipt_payments','due_receipts','credit_requests','bill_payments','bill_items','bills','estimate_items','estimates','voucher_items','vouchers',
                               'old_gold_quote_items','old_gold_quotes','daybook_entries','cash_openings','doc_prints'];
  all_tables text[];
BEGIN
  PERFORM assert_role(p_admin, ARRAY['admin']);
  SELECT * INTO r FROM data_wipe_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found'; END IF;
  IF r.status <> 'approved' THEN RAISE EXCEPTION 'All admins must approve before the data can be deleted'; END IF;
  IF r.expires_at < now() THEN RAISE EXCEPTION 'This request has expired. Make a new request.'; END IF;
  IF cardinality(wipe_missing_admins(p_id)) > 0 THEN
    UPDATE data_wipe_requests SET status = 'pending' WHERE id = p_id;
    RAISE EXCEPTION 'A new admin was added after the approvals. Every active admin must approve.';
  END IF;

  all_tables := sales_tables;
  IF r.scope = 'everything' THEN
    all_tables := all_tables || ARRAY['attendance','attendance_attempts','products','stock_inwards','customers','metal_rates'];
  END IF;

  FOREACH t IN ARRAY all_tables LOOP
    EXECUTE format('SELECT count(*) FROM %I', t) INTO n;
    counts := counts || jsonb_build_object(t, n);
  END LOOP;

  FOREACH t IN ARRAY locked_tables LOOP
    EXECUTE format('ALTER TABLE %I DISABLE TRIGGER USER', t);
  END LOOP;
  EXECUTE 'TRUNCATE ' || (SELECT string_agg(quote_ident(x), ', ') FROM unnest(all_tables) x) || ' RESTART IDENTITY CASCADE';
  FOREACH t IN ARRAY locked_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE TRIGGER USER', t);
  END LOOP;

  IF r.scope = 'transactions' THEN
    UPDATE products SET status = 'stock', updated_at = now() WHERE status = 'reserved';
  END IF;
  IF r.reset_numbering THEN
    DELETE FROM doc_sequences;
  ELSE
    -- Keep numbering going so no bill number is ever issued twice.
    NULL;
  END IF;

  UPDATE data_wipe_requests SET status = 'executed', closed_by = p_admin, closed_at = now(), summary = counts WHERE id = p_id;
  PERFORM log_audit(p_admin, 'data.wipe_execute', 'data', p_id::text,
    jsonb_build_object('scope', r.scope, 'reset_numbering', r.reset_numbering, 'deleted_rows', counts));
  RETURN counts;
END $$;

-- Stock coming in: one inward entry, one tagged product per piece, all or nothing.
CREATE FUNCTION fn_stock_inward(p_user int, p jsonb) RETURNS int LANGUAGE plpgsql AS $$
DECLARE
  u users; v_id int; v_fy text := fin_year(current_date); it jsonb; ln int := 0;
  v_cat text; v_tag text; v_name text; v_pur text; v_gross numeric; v_stone numeric; v_va numeric; v_mk numeric; v_mode text;
  v_stype text; v_spcs int; v_samt numeric; v_huid text; v_rfid text; v_size text; v_note text; v_date date;
BEGIN
  u := assert_role(p_user, ARRAY['inventory','admin']);
  IF length(trim(coalesce(p->>'supplier', ''))) = 0 THEN RAISE EXCEPTION 'Enter who brought the stock (supplier / karigar)'; END IF;
  IF p->'items' IS NULL OR jsonb_typeof(p->'items') <> 'array' OR jsonb_array_length(p->'items') = 0 THEN RAISE EXCEPTION 'Add at least one piece'; END IF;
  IF jsonb_array_length(p->'items') > 200 THEN RAISE EXCEPTION 'At most 200 pieces in one entry'; END IF;
  v_date := coalesce(nullif(p->>'date', '')::date, current_date);
  IF v_date > current_date OR v_date < current_date - 31 THEN RAISE EXCEPTION 'Inward date must be within the last 31 days'; END IF;
  INSERT INTO stock_inwards(inward_no, fy, inward_date, supplier, supplier_ref, note, created_by)
  VALUES (next_doc_no('INW', v_fy), v_fy, v_date, trim(p->>'supplier'), trim(coalesce(p->>'supplierRef', '')), trim(coalesce(p->>'note', '')), p_user)
  RETURNING id INTO v_id;
  FOR it IN SELECT * FROM jsonb_array_elements(p->'items') LOOP
    ln := ln + 1;
    v_cat   := upper(trim(coalesce(it->>'category', '')));
    v_name  := trim(coalesce(it->>'name', ''));
    v_pur   := it->>'purity';
    v_gross := round(nullif(it->>'grossWt', '')::numeric, 3);
    v_stone := round(coalesce(nullif(it->>'stoneWt', '')::numeric, 0), 3);
    v_va    := coalesce(nullif(it->>'vaPct', '')::numeric, 0);
    v_mk    := round(coalesce(nullif(it->>'making', '')::numeric, 0), 2);
    v_mode  := coalesce(nullif(it->>'makingMode', ''), 'fixed');
    v_stype := trim(coalesce(it->>'stoneType', ''));
    v_spcs  := coalesce(nullif(it->>'stonePcs', '')::int, 0);
    v_samt  := round(coalesce(nullif(it->>'stoneAmount', '')::numeric, 0), 2);
    v_huid  := nullif(upper(trim(coalesce(it->>'huid', ''))), '');
    v_rfid  := nullif(upper(regexp_replace(coalesce(it->>'rfid', ''), '[^A-Za-z0-9]', '', 'g')), '');
    v_size  := trim(coalesce(it->>'size', ''));
    v_note  := trim(coalesce(it->>'note', ''));
    IF NOT EXISTS (SELECT 1 FROM product_categories WHERE code = v_cat) THEN RAISE EXCEPTION 'Piece %: choose the product type', ln; END IF;
    IF v_name = '' THEN v_name := (SELECT name FROM product_categories WHERE code = v_cat); END IF;
    IF NOT EXISTS (SELECT 1 FROM purities WHERE code = v_pur) THEN RAISE EXCEPTION 'Piece %: choose the purity', ln; END IF;
    IF v_gross IS NULL OR v_gross <= 0 THEN RAISE EXCEPTION 'Piece %: enter the gross weight', ln; END IF;
    IF v_stone < 0 OR v_stone >= v_gross THEN RAISE EXCEPTION 'Piece %: stone weight must be less than gross weight', ln; END IF;
    IF v_va < 0 OR v_va > 100 THEN RAISE EXCEPTION 'Piece %: VA %% must be between 0 and 100', ln; END IF;
    IF v_mk < 0 OR v_samt < 0 OR v_spcs < 0 THEN RAISE EXCEPTION 'Piece %: amounts cannot be negative', ln; END IF;
    IF v_mode NOT IN ('fixed','per_g') THEN RAISE EXCEPTION 'Piece %: making charge must be per piece or per gram', ln; END IF;
    IF v_huid IS NOT NULL AND v_huid !~ '^[A-Z0-9]{6}$' THEN RAISE EXCEPTION 'Piece %: HUID must be 6 letters/numbers', ln; END IF;
    IF v_huid IS NOT NULL AND EXISTS (SELECT 1 FROM products WHERE huid = v_huid AND status <> 'sold') THEN RAISE EXCEPTION 'Piece %: HUID % is already in stock', ln, v_huid; END IF;
    IF v_rfid IS NOT NULL AND v_rfid !~ '^[A-Z0-9]{4,64}$' THEN RAISE EXCEPTION 'Piece %: RFID tag ID looks wrong', ln; END IF;
    IF v_rfid IS NOT NULL AND EXISTS (SELECT 1 FROM products WHERE rfid = v_rfid) THEN RAISE EXCEPTION 'Piece %: RFID tag % is already linked to another piece', ln, v_rfid; END IF;
    v_tag := next_tag(v_cat);
    INSERT INTO products(tag, name, purity, gross_wt, stone_wt, va_pct, making, making_mode, huid, category, stone_type, stone_pcs, stone_amount,
                         size, rfid, inward_id, created_by, note)
    VALUES (v_tag, left(v_name, 80), v_pur, v_gross, v_stone, v_va, v_mk, v_mode, v_huid, v_cat, left(v_stype, 60), v_spcs, v_samt,
            left(v_size, 20), v_rfid, v_id, p_user, left(v_note, 200));
  END LOOP;
  PERFORM log_audit(p_user, 'stock.inward', 'inward', (SELECT inward_no FROM stock_inwards WHERE id = v_id),
    jsonb_build_object('supplier', trim(p->>'supplier'), 'pieces', ln,
                       'gross_wt', (SELECT sum(gross_wt) FROM products WHERE inward_id = v_id)));
  RETURN v_id;
END $$;
