-- =====================================================================
--  Kanaga Jewellers Billing – Business rules enforced inside PostgreSQL
--  Every money calculation and every state change happens here, in one
--  transaction, so no client or API bug can create a wrong or edited bill.
-- =====================================================================

-- ---------- Helpers ----------------------------------------------------
CREATE FUNCTION fin_year(d date) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN extract(month FROM d) >= 4
              THEN to_char(d,'YY') || '-' || to_char(d + interval '1 year','YY')
              ELSE to_char(d - interval '1 year','YY') || '-' || to_char(d,'YY') END
$$;

CREATE FUNCTION next_doc_no(p_kind text, p_fy text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  INSERT INTO doc_sequences(kind, fy, last_no) VALUES (p_kind, p_fy, 1)
  ON CONFLICT (kind, fy) DO UPDATE SET last_no = doc_sequences.last_no + 1
  RETURNING last_no INTO n;
  RETURN p_kind || '/' || p_fy || '/' || lpad(n::text, 4, '0');
END $$;

CREATE FUNCTION current_rates() RETURNS metal_rates LANGUAGE sql STABLE AS $$
  SELECT * FROM metal_rates ORDER BY id DESC LIMIT 1
$$;

CREATE FUNCTION rate_of(r metal_rates, p_purity text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_purity WHEN '24K' THEN r.g24 WHEN '22K' THEN r.g22 WHEN '18K' THEN r.g18
                       WHEN 'S999' THEN r.s999 WHEN 'S925' THEN r.s925 END
$$;

-- Indian number format: 1,68,766.00
CREATE FUNCTION inr_fmt(n numeric) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s text; ip text; dp text; rest text; grp text := '';
BEGIN
  s  := to_char(abs(round(n, 2)), 'FM999999999999990.00');
  ip := split_part(s, '.', 1); dp := split_part(s, '.', 2);
  IF length(ip) > 3 THEN
    rest := left(ip, length(ip) - 3);
    WHILE length(rest) > 2 LOOP
      grp := ',' || right(rest, 2) || grp; rest := left(rest, length(rest) - 2);
    END LOOP;
    ip := rest || grp || ',' || right(ip, 3);
  END IF;
  RETURN CASE WHEN n < 0 THEN '-' ELSE '' END || ip || '.' || dp;
END $$;

CREATE FUNCTION _w2(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN n = 0 THEN ''
    WHEN n < 20 THEN (ARRAY['One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'])[n]
    ELSE (ARRAY['','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'])[n / 10]
         || CASE WHEN n % 10 > 0 THEN ' ' || (ARRAY['One','Two','Three','Four','Five','Six','Seven','Eight','Nine'])[n % 10] ELSE '' END
  END
$$;
CREATE FUNCTION _w3(n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN n >= 100 THEN _w2(n / 100) || ' Hundred' || CASE WHEN n % 100 > 0 THEN ' ' || _w2(n % 100) ELSE '' END
              ELSE _w2(n) END
$$;
CREATE FUNCTION amount_words(p numeric) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE n bigint := round(abs(p)); parts text[] := '{}';
BEGIN
  IF n = 0 THEN RETURN 'Rupees Zero Only'; END IF;
  IF n >= 10000000 THEN parts := parts || (_w3((n / 10000000)::int) || ' Crore'); n := n % 10000000; END IF;
  IF n >= 100000   THEN parts := parts || (_w2((n / 100000)::int)   || ' Lakh');  n := n % 100000;   END IF;
  IF n >= 1000     THEN parts := parts || (_w2((n / 1000)::int)     || ' Thousand'); n := n % 1000;  END IF;
  IF n > 0         THEN parts := parts || _w3(n::int); END IF;
  RETURN 'Rupees ' || array_to_string(parts, ' ') || ' Only';
END $$;

CREATE FUNCTION make_seal(p_payload text, p_key text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT upper(encode(sha256(convert_to(coalesce(p_key, '') || '|' || p_payload, 'UTF8')), 'hex'))
$$;

CREATE FUNCTION assert_role(p_user int, p_roles text[]) RETURNS users LANGUAGE plpgsql AS $$
DECLARE u users;
BEGIN
  SELECT * INTO u FROM users WHERE id = p_user AND active;
  IF NOT FOUND OR NOT (u.role = ANY (p_roles)) THEN
    RAISE EXCEPTION 'You are not allowed to do this' USING ERRCODE = '42501';
  END IF;
  RETURN u;
END $$;

CREATE FUNCTION log_audit(p_user int, p_action text, p_entity text, p_ref text, p_detail jsonb DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO audit_log(user_id, action, entity, entity_ref, detail) VALUES (p_user, p_action, p_entity, p_ref, p_detail)
$$;

-- ---------- Locks -------------------------------------------------------
-- Bills, vouchers, their lines, payments and the audit log can never be
-- updated or deleted. The only allowed write is stamping the seal once.
CREATE FUNCTION trg_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME IN ('bills', 'vouchers') THEN
    IF OLD.seal = '' AND NEW.seal <> '' AND (to_jsonb(NEW) - 'seal') = (to_jsonb(OLD) - 'seal') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'This record is locked: % rows cannot be changed or deleted', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bills','bill_items','bill_payments','vouchers','voucher_items','audit_log'] LOOP
    EXECUTE format('CREATE TRIGGER %I_locked BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_locked()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION trg_locked()', t, t);
  END LOOP;
END $$;

-- Estimates: price locked unless a revision is in progress; only valid status moves.
CREATE FUNCTION trg_estimate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE editing boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Estimates cannot be deleted'; END IF;
  editing := coalesce(current_setting('kj.editing_estimate', true), '') = OLD.id::text;
  IF OLD.status = 'billed' THEN
    RAISE EXCEPTION 'Estimate % is billed and locked', OLD.est_no;
  END IF;
  IF NOT editing AND (NEW.sub_total, NEW.discount, NEW.taxable, NEW.cgst, NEW.sgst, NEW.grand_total, NEW.customer_id, NEW.rate_id, NEW.net_wt)
       IS DISTINCT FROM (OLD.sub_total, OLD.discount, OLD.taxable, OLD.cgst, OLD.sgst, OLD.grand_total, OLD.customer_id, OLD.rate_id, OLD.net_wt) THEN
    RAISE EXCEPTION 'Estimate % is locked – the price cannot be changed', OLD.est_no;
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending'  AND NEW.status IN ('approved','rejected')) OR
       (OLD.status = 'rejected' AND NEW.status = 'pending' AND editing) OR
       (OLD.status = 'approved' AND NEW.status = 'billed')) THEN
    RAISE EXCEPTION 'Estimate % cannot move from % to %', OLD.est_no, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER estimates_guard BEFORE UPDATE OR DELETE ON estimates FOR EACH ROW EXECUTE FUNCTION trg_estimate_guard();

CREATE FUNCTION trg_estimate_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE eid int;
BEGIN
  IF TG_OP = 'DELETE' THEN eid := OLD.estimate_id; ELSE eid := NEW.estimate_id; END IF;
  IF coalesce(current_setting('kj.editing_estimate', true), '') <> eid::text THEN
    RAISE EXCEPTION 'Estimate items can only be changed by revising an estimate that was sent back';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER estimate_items_guard BEFORE INSERT OR UPDATE OR DELETE ON estimate_items FOR EACH ROW EXECUTE FUNCTION trg_estimate_items_guard();

-- ---------- Customers ---------------------------------------------------
CREATE FUNCTION upsert_customer(p jsonb) RETURNS customers LANGUAGE plpgsql AS $$
DECLARE
  c customers;
  v_name  text := trim(coalesce(p->>'name', ''));
  v_phone text := regexp_replace(coalesce(p->>'phone', ''), '\D', '', 'g');
  v_addr  text := trim(coalesce(p->>'address', ''));
  v_pan   text := nullif(upper(trim(coalesce(p->>'pan', ''))), '');
BEGIN
  IF v_name = '' THEN RAISE EXCEPTION 'Enter the customer name'; END IF;
  IF v_phone !~ '^[0-9]{10}$' THEN RAISE EXCEPTION 'Enter a 10-digit mobile number'; END IF;
  IF v_pan IS NOT NULL AND v_pan !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' THEN
    RAISE EXCEPTION 'PAN format is not valid (example: ABCDE1234F)';
  END IF;
  INSERT INTO customers(phone, name, address, pan) VALUES (v_phone, v_name, v_addr, v_pan)
  ON CONFLICT (phone) DO UPDATE SET
    name = EXCLUDED.name,
    address = CASE WHEN EXCLUDED.address <> '' THEN EXCLUDED.address ELSE customers.address END,
    pan = coalesce(EXCLUDED.pan, customers.pan),
    updated_at = now()
  RETURNING * INTO c;
  RETURN c;
END $$;

-- ---------- Estimates ---------------------------------------------------
-- Prices every line from today's board rate (the client cannot send a rate).
CREATE FUNCTION fn_fill_estimate(p_id int, p_items jsonb, p_discount numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r metal_rates := current_rates();
  s settings;
  it jsonb; ln int := 0; pr products;
  v_pid int; v_tag text; v_huid text; v_desc text; v_purity text;
  v_gross numeric; v_stone numeric; v_net numeric; v_rate numeric; v_metal numeric;
  v_vapct numeric; v_va numeric; v_making numeric; v_stoneamt numeric;
  v_sub numeric := 0; v_wt numeric := 0; v_disc numeric; v_taxable numeric; v_half numeric; v_total numeric; v_grand numeric;
BEGIN
  IF r.id IS NULL THEN RAISE EXCEPTION 'Today''s rates are not set. Ask the admin to update rates.'; END IF;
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
    v_making   := round(coalesce(nullif(it->>'making', '')::numeric, CASE WHEN v_pid IS NOT NULL THEN pr.making END, 0), 2);
    v_stoneamt := round(coalesce(nullif(it->>'stoneAmount', '')::numeric, 0), 2);
    IF v_vapct < 0 OR v_vapct > 100 THEN RAISE EXCEPTION 'Item %: VA %% must be between 0 and 100', ln; END IF;
    IF v_making < 0 OR v_stoneamt < 0 THEN RAISE EXCEPTION 'Item %: charges cannot be negative', ln; END IF;

    v_gross := round(v_gross, 3); v_stone := round(v_stone, 3);
    v_net   := v_gross - v_stone;
    v_rate  := rate_of(r, v_purity);
    v_metal := round(v_net * v_rate, 2);
    v_va    := round(v_metal * v_vapct / 100, 2);

    INSERT INTO estimate_items(estimate_id, line_no, product_id, tag, description, purity, huid, gross_wt, stone_wt, net_wt,
                               rate, metal_value, va_pct, va_amount, making, stone_amount, amount)
    VALUES (p_id, ln, v_pid, v_tag, v_desc, v_purity, v_huid, v_gross, v_stone, v_net,
            v_rate, v_metal, v_vapct, v_va, v_making, v_stoneamt, v_metal + v_va + v_making + v_stoneamt);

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

CREATE FUNCTION check_pan(p_id int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e estimates;
BEGIN
  SELECT * INTO e FROM estimates WHERE id = p_id;
  IF e.grand_total >= 200000 AND e.cust_pan IS NULL THEN
    RAISE EXCEPTION 'Bill is Rs. 2 lakh or more – enter the customer''s PAN';
  END IF;
END $$;

CREATE FUNCTION fn_create_estimate(p_user int, p jsonb) RETURNS int LANGUAGE plpgsql AS $$
DECLARE c customers; r metal_rates := current_rates(); v_id int; e estimates;
BEGIN
  PERFORM assert_role(p_user, ARRAY['pricing','admin']);
  IF r.id IS NULL THEN RAISE EXCEPTION 'Today''s rates are not set. Ask the admin to update rates.'; END IF;
  c := upsert_customer(p->'customer');
  INSERT INTO estimates(est_no, customer_id, cust_name, cust_phone, cust_address, cust_pan, status, rate_id, gst_pct,
                        sub_total, taxable, cgst, sgst, round_off, grand_total, net_wt, created_by)
  VALUES (next_doc_no('EST', fin_year(current_date)), c.id, c.name, c.phone, c.address, c.pan, 'pending', r.id, 0,
          0, 0, 0, 0, 0, 0, 0, p_user)
  RETURNING id INTO v_id;
  PERFORM fn_fill_estimate(v_id, p->'items', nullif(p->>'discount', '')::numeric);
  PERFORM check_pan(v_id);
  PERFORM set_config('kj.editing_estimate', '', true);
  SELECT * INTO e FROM estimates WHERE id = v_id;
  PERFORM log_audit(p_user, 'estimate.create', 'estimate', e.est_no, jsonb_build_object('grand_total', e.grand_total));
  RETURN v_id;
END $$;

CREATE FUNCTION fn_revise_estimate(p_user int, p_id int, p jsonb) RETURNS int LANGUAGE plpgsql AS $$
DECLARE u users; e estimates; c customers;
BEGIN
  u := assert_role(p_user, ARRAY['pricing','admin']);
  SELECT * INTO e FROM estimates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
  IF e.status <> 'rejected' THEN RAISE EXCEPTION 'Only estimates sent back by the cashier can be revised'; END IF;
  IF u.role <> 'admin' AND e.created_by <> p_user THEN
    RAISE EXCEPTION 'Only the person who priced this estimate can revise it';
  END IF;
  PERFORM set_config('kj.editing_estimate', p_id::text, true);
  c := upsert_customer(p->'customer');
  UPDATE estimates SET customer_id = c.id, cust_name = c.name, cust_phone = c.phone, cust_address = c.address, cust_pan = c.pan,
         status = 'pending', reject_reason = NULL, decided_by = NULL, decided_at = NULL, revision = revision + 1
   WHERE id = p_id;
  PERFORM fn_fill_estimate(p_id, p->'items', nullif(p->>'discount', '')::numeric);
  PERFORM check_pan(p_id);
  PERFORM set_config('kj.editing_estimate', '', true);
  SELECT * INTO e FROM estimates WHERE id = p_id;
  PERFORM log_audit(p_user, 'estimate.revise', 'estimate', e.est_no, jsonb_build_object('grand_total', e.grand_total, 'revision', e.revision));
  RETURN p_id;
END $$;

CREATE FUNCTION fn_decide_estimate(p_user int, p_id int, p_approve boolean, p_reason text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e estimates;
BEGIN
  PERFORM assert_role(p_user, ARRAY['cashier','admin']);
  SELECT * INTO e FROM estimates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
  IF e.status <> 'pending' THEN RAISE EXCEPTION 'Estimate % is no longer waiting for approval', e.est_no; END IF;
  IF e.created_by = p_user THEN
    RAISE EXCEPTION 'Maker-checker rule: the person who priced an estimate cannot approve it';
  END IF;
  IF p_approve THEN
    UPDATE estimates SET status = 'approved', decided_by = p_user, decided_at = now() WHERE id = p_id;
    PERFORM log_audit(p_user, 'estimate.approve', 'estimate', e.est_no, jsonb_build_object('grand_total', e.grand_total));
  ELSE
    IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason for sending it back'; END IF;
    UPDATE estimates SET status = 'rejected', reject_reason = trim(p_reason), decided_by = p_user, decided_at = now() WHERE id = p_id;
    UPDATE products SET status = 'stock', updated_at = now()
     WHERE status = 'reserved' AND id IN (SELECT product_id FROM estimate_items WHERE estimate_id = p_id AND product_id IS NOT NULL);
    PERFORM log_audit(p_user, 'estimate.reject', 'estimate', e.est_no, jsonb_build_object('reason', trim(p_reason)));
  END IF;
END $$;

-- ---------- Bills -------------------------------------------------------
CREATE FUNCTION bill_seal_payload(p_id int) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws('|', b.bill_no, b.bill_date, b.cust_name, b.cust_phone, coalesce(b.cust_pan, ''), b.gst_pct, b.discount,
           b.sub_total, b.taxable, b.cgst, b.sgst, b.round_off, b.grand_total, b.net_wt, b.priced_by, b.approved_by, b.cashier_id,
           (SELECT string_agg(concat_ws(',', i.line_no, i.tag, i.description, i.purity, i.huid, i.gross_wt, i.stone_wt, i.net_wt,
                                        i.rate, i.va_pct, i.making, i.stone_amount, i.amount), ';' ORDER BY i.line_no)
              FROM bill_items i WHERE i.bill_id = b.id),
           (SELECT string_agg(concat_ws(',', p.mode, p.amount, p.reference), ';' ORDER BY p.id)
              FROM bill_payments p WHERE p.bill_id = b.id))
    FROM bills b WHERE b.id = p_id
$$;

CREATE FUNCTION fn_generate_bill(p_user int, p_estimate_id int, p_payments jsonb, p_key text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  e estimates; v_fy text := fin_year(current_date); v_no text; v_id int;
  p jsonb; v_mode text; v_amt numeric; v_ref text; v_paid numeric := 0; v_cash numeric := 0;
BEGIN
  PERFORM assert_role(p_user, ARRAY['cashier','admin']);
  SELECT * INTO e FROM estimates WHERE id = p_estimate_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
  IF e.status <> 'approved' THEN
    RAISE EXCEPTION 'Estimate % is not approved for billing (status: %)', e.est_no, e.status;
  END IF;
  IF p_payments IS NULL OR jsonb_typeof(p_payments) <> 'array' OR jsonb_array_length(p_payments) = 0 THEN
    RAISE EXCEPTION 'Enter the payment received';
  END IF;
  FOR p IN SELECT * FROM jsonb_array_elements(p_payments) LOOP
    v_mode := p->>'mode';
    v_amt  := round(nullif(p->>'amount', '')::numeric, 2);
    v_ref  := trim(coalesce(p->>'reference', ''));
    IF v_mode IS NULL OR v_mode NOT IN ('Cash','UPI','Card','Bank transfer','Cheque') THEN RAISE EXCEPTION 'Invalid payment mode'; END IF;
    IF v_amt IS NULL OR v_amt <= 0 THEN RAISE EXCEPTION 'Payment amounts must be more than zero'; END IF;
    IF v_mode <> 'Cash' AND v_ref = '' THEN RAISE EXCEPTION 'Enter the reference number for %', v_mode; END IF;
    v_paid := v_paid + v_amt;
    IF v_mode = 'Cash' THEN v_cash := v_cash + v_amt; END IF;
  END LOOP;
  IF v_paid <> e.grand_total THEN
    RAISE EXCEPTION 'Payment total Rs. % does not match the bill amount Rs. %', inr_fmt(v_paid), inr_fmt(e.grand_total);
  END IF;
  IF v_cash >= 200000 THEN
    RAISE EXCEPTION 'Cash of Rs. 2,00,000 or more for one bill is not allowed (Income Tax Sec 269ST)';
  END IF;

  v_no := next_doc_no('INV', v_fy);
  INSERT INTO bills(bill_no, fy, bill_date, estimate_id, customer_id, cust_name, cust_phone, cust_address, cust_pan,
                    gst_pct, discount, sub_total, taxable, cgst, sgst, round_off, grand_total, net_wt,
                    priced_by, approved_by, cashier_id)
  VALUES (v_no, v_fy, current_date, e.id, e.customer_id, e.cust_name, e.cust_phone, e.cust_address, e.cust_pan,
          e.gst_pct, e.discount, e.sub_total, e.taxable, e.cgst, e.sgst, e.round_off, e.grand_total, e.net_wt,
          e.created_by, e.decided_by, p_user)
  RETURNING id INTO v_id;

  INSERT INTO bill_items(bill_id, line_no, tag, description, purity, huid, gross_wt, stone_wt, net_wt, rate, metal_value,
                         va_pct, va_amount, making, stone_amount, amount)
  SELECT v_id, line_no, tag, description, purity, huid, gross_wt, stone_wt, net_wt, rate, metal_value,
         va_pct, va_amount, making, stone_amount, amount
    FROM estimate_items WHERE estimate_id = e.id ORDER BY line_no;

  INSERT INTO bill_payments(bill_id, mode, amount, reference)
  SELECT v_id, x->>'mode', round((x->>'amount')::numeric, 2), trim(coalesce(x->>'reference', ''))
    FROM jsonb_array_elements(p_payments) WITH ORDINALITY AS t(x, o) ORDER BY o;

  UPDATE bills SET seal = make_seal(bill_seal_payload(v_id), p_key) WHERE id = v_id;
  UPDATE estimates SET status = 'billed', bill_id = v_id WHERE id = e.id;
  UPDATE products SET status = 'sold', updated_at = now()
   WHERE id IN (SELECT product_id FROM estimate_items WHERE estimate_id = e.id AND product_id IS NOT NULL);
  PERFORM log_audit(p_user, 'bill.create', 'bill', v_no,
    jsonb_build_object('estimate', e.est_no, 'grand_total', e.grand_total, 'payments', p_payments));
  RETURN v_no;
END $$;

CREATE FUNCTION bill_seal_ok(p_id int, p_key text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT b.seal = make_seal(bill_seal_payload(b.id), p_key) FROM bills b WHERE b.id = p_id
$$;

-- ---------- Old gold purchase vouchers ----------------------------------
CREATE FUNCTION voucher_seal_payload(p_id int) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws('|', v.voucher_no, v.voucher_date, v.seller_name, v.seller_phone, v.id_type, v.id_number,
           v.gross_value, v.less_charges, v.payable, v.pay_mode, v.reference, v.cashier_id,
           encode(sha256(v.signature), 'hex'), md5(v.declaration),
           (SELECT string_agg(concat_ws(',', i.line_no, i.description, i.purity, i.gross_wt, i.less_wt, i.net_wt,
                                        i.touch_pct, i.fine_wt, i.rate, i.value), ';' ORDER BY i.line_no)
              FROM voucher_items i WHERE i.voucher_id = v.id))
    FROM vouchers v WHERE v.id = p_id
$$;

CREATE FUNCTION fn_create_voucher(p_user int, p jsonb, p_signature bytea, p_key text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  r metal_rates := current_rates(); s settings; op old_purities;
  v_fy text := fin_year(current_date); v_no text; v_id int; it jsonb; ln int := 0; v_rows jsonb := '[]';
  v_name  text := trim(coalesce(p->>'sellerName', ''));
  v_phone text := regexp_replace(coalesce(p->>'sellerPhone', ''), '\D', '', 'g');
  v_addr  text := trim(coalesce(p->>'sellerAddress', ''));
  v_idt   text := p->>'idType';
  v_idn   text := upper(trim(coalesce(p->>'idNumber', '')));
  v_mode  text := p->>'payMode';
  v_ref   text := trim(coalesce(p->>'reference', ''));
  v_less  numeric := round(coalesce(nullif(p->>'lessCharges', '')::numeric, 0), 2);
  v_desc text; v_g numeric; v_l numeric; v_t numeric; v_net numeric; v_fine numeric; v_rate numeric; v_val numeric;
  v_gross numeric := 0; v_pay numeric; v_decl text;
BEGIN
  PERFORM assert_role(p_user, ARRAY['cashier','admin']);
  IF r.id IS NULL THEN RAISE EXCEPTION 'Today''s rates are not set. Ask the admin to update rates.'; END IF;
  IF v_name = '' THEN RAISE EXCEPTION 'Enter the seller name'; END IF;
  IF v_phone !~ '^[0-9]{10}$' THEN RAISE EXCEPTION 'Enter the seller''s 10-digit mobile number'; END IF;
  IF v_idt IS NULL OR v_idt NOT IN ('Aadhaar','PAN','Voter ID','Driving Licence','Passport') THEN RAISE EXCEPTION 'Choose the ID proof type'; END IF;
  IF length(v_idn) < 4 THEN RAISE EXCEPTION 'Enter the ID proof number'; END IF;
  IF p->'items' IS NULL OR jsonb_typeof(p->'items') <> 'array' OR jsonb_array_length(p->'items') = 0 THEN
    RAISE EXCEPTION 'Add at least one item';
  END IF;

  FOR it IN SELECT * FROM jsonb_array_elements(p->'items') LOOP
    ln := ln + 1;
    v_desc := trim(coalesce(it->>'description', ''));
    SELECT * INTO op FROM old_purities WHERE code = it->>'purity';
    IF NOT FOUND THEN RAISE EXCEPTION 'Item %: choose a valid purity', ln; END IF;
    IF v_desc = '' THEN RAISE EXCEPTION 'Item %: enter a description', ln; END IF;
    v_g := round(nullif(it->>'grossWt', '')::numeric, 3);
    v_l := round(coalesce(nullif(it->>'lessWt', '')::numeric, 0), 3);
    v_t := round(coalesce(nullif(it->>'touchPct', '')::numeric, op.touch), 2);
    IF v_g IS NULL OR v_g <= 0 THEN RAISE EXCEPTION 'Item %: enter the gross weight', ln; END IF;
    IF v_l < 0 OR v_l >= v_g THEN RAISE EXCEPTION 'Item %: less weight must be less than gross weight', ln; END IF;
    IF v_t <= 0 OR v_t > 100 THEN RAISE EXCEPTION 'Item %: touch %% must be between 0 and 100', ln; END IF;
    v_net  := v_g - v_l;
    v_fine := round(v_net * v_t / 100, 3);
    v_rate := CASE WHEN op.metal = 'Gold' THEN r.old_g24 ELSE r.old_silver END;
    v_val  := round(v_fine * v_rate, 2);
    v_gross := v_gross + v_val;
    v_rows := v_rows || jsonb_build_object('ln', ln, 'desc', v_desc, 'purity', op.code, 'metal', op.metal, 'g', v_g, 'l', v_l,
                                           'net', v_net, 't', v_t, 'fine', v_fine, 'rate', v_rate, 'val', v_val);
  END LOOP;

  IF v_less < 0 OR v_less > v_gross THEN RAISE EXCEPTION 'Less charges must be between zero and the gross value'; END IF;
  v_pay := round(v_gross - v_less, 0);
  IF v_mode IS NULL OR v_mode NOT IN ('Cash','UPI','Bank transfer','Cheque') THEN RAISE EXCEPTION 'Choose how the seller is paid'; END IF;
  IF v_mode <> 'Cash' AND v_ref = '' THEN RAISE EXCEPTION 'Enter the payment reference number'; END IF;
  IF coalesce((p->>'declarationAccepted')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'The seller must accept the declaration';
  END IF;
  IF p_signature IS NULL OR length(p_signature) < 200 THEN
    RAISE EXCEPTION 'The seller must sign before the voucher is saved';
  END IF;

  SELECT * INTO s FROM settings WHERE id = 1;
  v_decl := format('I, %s, %sholding %s no. %s, declare that the old gold/silver ornaments listed in this voucher are my own lawful property, acquired through legitimate means and free from any loan, pledge or dispute. I am selling them to %s of my own free will after the weight and purity were tested in my presence. I have received Rs. %s (%s) by %s as full and final settlement. If any claim arises over the ownership of these items, I alone shall be responsible and %s shall not be held liable.',
    v_name, CASE WHEN v_addr <> '' THEN 'residing at ' || v_addr || ', ' ELSE '' END, v_idt, v_idn,
    s.shop_name, inr_fmt(v_pay), amount_words(v_pay), v_mode, s.shop_name);

  v_no := next_doc_no('PV', v_fy);
  INSERT INTO vouchers(voucher_no, fy, voucher_date, seller_name, seller_phone, seller_address, id_type, id_number, rate_id,
                       gross_value, less_charges, payable, pay_mode, reference, declaration, signature, cashier_id)
  VALUES (v_no, v_fy, current_date, v_name, v_phone, v_addr, v_idt, v_idn, r.id,
          v_gross, v_less, v_pay, v_mode, v_ref, v_decl, p_signature, p_user)
  RETURNING id INTO v_id;

  INSERT INTO voucher_items(voucher_id, line_no, description, purity, metal, gross_wt, less_wt, net_wt, touch_pct, fine_wt, rate, value)
  SELECT v_id, (x->>'ln')::int, x->>'desc', x->>'purity', x->>'metal', (x->>'g')::numeric, (x->>'l')::numeric,
         (x->>'net')::numeric, (x->>'t')::numeric, (x->>'fine')::numeric, (x->>'rate')::numeric, (x->>'val')::numeric
    FROM jsonb_array_elements(v_rows) x;

  UPDATE vouchers SET seal = make_seal(voucher_seal_payload(v_id), p_key) WHERE id = v_id;
  PERFORM log_audit(p_user, 'voucher.create', 'voucher', v_no, jsonb_build_object('payable', v_pay, 'mode', v_mode));
  RETURN v_no;
END $$;

CREATE FUNCTION voucher_seal_ok(p_id int, p_key text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT v.seal = make_seal(voucher_seal_payload(v.id), p_key) FROM vouchers v WHERE v.id = p_id
$$;
