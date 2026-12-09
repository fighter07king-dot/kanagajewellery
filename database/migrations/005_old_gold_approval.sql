-- =====================================================================
--  Old gold buying with two people and a photo
--
--  Flow:  pricing  ── photo + ID + items + price ──▶ pending
--         cashier  ── checks photo, ID, seller history ──▶ approved | sent back
--         cashier  ── seller signs, payment made ──▶ paid  (sealed voucher)
--
--  * The person who priced a quote can never approve or pay it.
--  * A quote can be paid only once (row lock + unique voucher link).
--  * Paid / cancelled quotes, their items and photos cannot be changed.
--  * Vouchers can now only be created from an approved quote.
-- =====================================================================

CREATE TABLE old_gold_quotes (
  id              serial PRIMARY KEY,
  quote_no        text NOT NULL UNIQUE,
  fy              text NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','paid','cancelled')),
  seller_name     text NOT NULL,
  seller_phone    text NOT NULL CHECK (seller_phone ~ '^[0-9]{10}$'),
  seller_address  text NOT NULL DEFAULT '',
  id_type         text NOT NULL CHECK (id_type IN ('Aadhaar','PAN','Voter ID','Driving Licence','Passport')),
  id_number       text NOT NULL,
  seller_photo    bytea NOT NULL,
  id_photo        bytea,
  rate_id         bigint NOT NULL REFERENCES metal_rates(id),
  board_gold      numeric(12,2) NOT NULL,
  board_silver    numeric(12,2) NOT NULL,
  gold_rate       numeric(12,2) NOT NULL CHECK (gold_rate > 0),
  silver_rate     numeric(12,2) NOT NULL CHECK (silver_rate > 0),
  fine_wt         numeric(12,3) NOT NULL DEFAULT 0,
  gross_value     numeric(14,2) NOT NULL DEFAULT 0,
  less_charges    numeric(12,2) NOT NULL DEFAULT 0 CHECK (less_charges >= 0),
  payable         numeric(14,2) NOT NULL DEFAULT 0 CHECK (payable >= 0),
  price_note      text NOT NULL DEFAULT '',
  checks          jsonb NOT NULL DEFAULT '{}',
  revision        int  NOT NULL DEFAULT 1,
  created_by      int  NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  priced_at       timestamptz NOT NULL DEFAULT now(),
  decided_by      int REFERENCES users(id),
  decided_at      timestamptz,
  reject_reason   text,
  paid_by         int REFERENCES users(id),
  paid_at         timestamptz,
  voucher_id      int REFERENCES vouchers(id),
  cancel_reason   text
);
CREATE INDEX ogq_status_idx ON old_gold_quotes(status, id);
CREATE INDEX ogq_phone_idx  ON old_gold_quotes(seller_phone);
CREATE INDEX ogq_idnum_idx  ON old_gold_quotes(upper(id_number));

CREATE TABLE old_gold_quote_items (
  id          serial PRIMARY KEY,
  quote_id    int NOT NULL REFERENCES old_gold_quotes(id),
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
  UNIQUE (quote_id, line_no)
);

-- Vouchers remember which quote they paid and who priced / approved it.
ALTER TABLE vouchers
  ADD COLUMN quote_id    int REFERENCES old_gold_quotes(id),
  ADD COLUMN priced_by   int REFERENCES users(id),
  ADD COLUMN approved_by int REFERENCES users(id);
CREATE UNIQUE INDEX vouchers_quote_uq ON vouchers(quote_id) WHERE quote_id IS NOT NULL;
CREATE INDEX vouchers_phone_idx ON vouchers(seller_phone);
CREATE INDEX vouchers_idnum_idx ON vouchers(upper(id_number));

-- Old vouchers keep the same seal (concat_ws skips NULLs). New vouchers also seal
-- the quote link, both people and the seller's photo.
CREATE OR REPLACE FUNCTION voucher_seal_payload(p_id int) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws('|', v.voucher_no, v.voucher_date, v.seller_name, v.seller_phone, v.id_type, v.id_number,
           v.gross_value, v.less_charges, v.payable, v.pay_mode, v.reference, v.cashier_id,
           encode(sha256(v.signature), 'hex'), md5(v.declaration),
           (SELECT string_agg(concat_ws(',', i.line_no, i.description, i.purity, i.gross_wt, i.less_wt, i.net_wt,
                                        i.touch_pct, i.fine_wt, i.rate, i.value), ';' ORDER BY i.line_no)
              FROM voucher_items i WHERE i.voucher_id = v.id),
           CASE WHEN v.quote_id IS NOT NULL THEN
             (SELECT concat_ws(',', q.quote_no, v.priced_by, v.approved_by, encode(sha256(q.seller_photo), 'hex'),
                               encode(sha256(coalesce(q.id_photo, ''::bytea)), 'hex'))
                FROM old_gold_quotes q WHERE q.id = v.quote_id)
           END)
    FROM vouchers v WHERE v.id = p_id
$$;

-- New vouchers must come from a quote.
CREATE FUNCTION trg_voucher_needs_quote() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.quote_id IS NULL THEN
    RAISE EXCEPTION 'Old gold must be priced at the pricing counter and approved by the cashier before payment';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vouchers_need_quote BEFORE INSERT ON vouchers FOR EACH ROW EXECUTE FUNCTION trg_voucher_needs_quote();

-- The old one-step purchase is retired.
CREATE OR REPLACE FUNCTION fn_create_voucher(p_user int, p jsonb, p_signature bytea, p_key text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Old gold must be priced at the pricing counter and approved by the cashier before payment';
END $$;

-- ---------- Helpers -----------------------------------------------------
-- Show only the last 4 digits of an Aadhaar number on screens and prints.
CREATE FUNCTION mask_id(p_type text, p_no text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_type = 'Aadhaar' AND length(regexp_replace(p_no, '\D', '', 'g')) >= 4
              THEN 'XXXX XXXX ' || right(regexp_replace(p_no, '\D', '', 'g'), 4)
              ELSE p_no END
$$;

CREATE FUNCTION normalize_id(p_type text, p_no text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_type = 'Aadhaar' THEN regexp_replace(coalesce(p_no, ''), '\D', '', 'g')
              ELSE upper(regexp_replace(coalesce(p_no, ''), '\s', '', 'g')) END
$$;

-- Only real JPEG / PNG images of a sensible size.
CREATE FUNCTION assert_image(p bytea, p_what text, p_required boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p IS NULL THEN
    IF p_required THEN RAISE EXCEPTION 'Take the % before sending', p_what; END IF;
    RETURN;
  END IF;
  IF length(p) < 2000 THEN RAISE EXCEPTION 'The % is not clear enough. Take it again.', p_what; END IF;
  IF length(p) > 800000 THEN RAISE EXCEPTION 'The % is too large', p_what; END IF;
  IF NOT (substring(p FROM 1 FOR 3) = '\xffd8ff'::bytea OR substring(p FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea) THEN
    RAISE EXCEPTION 'The % must be a JPEG or PNG photo', p_what;
  END IF;
END $$;

-- ---------- Seller check ------------------------------------------------
-- What the shop already knows about this seller: past sales, other names used with
-- the same ID, other IDs used with the same mobile, and other open quotes.
CREATE FUNCTION fn_seller_checks(p_name text, p_phone text, p_id_type text, p_id_no text, p_exclude int DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_id    text := normalize_id(p_id_type, p_id_no);
  v_name  text := lower(trim(coalesce(p_name, '')));
  sales int; sales30 int; fine30 numeric; value30 numeric; last_at timestamptz;
  names jsonb; ids jsonb; open_q int; flags jsonb := '[]';
BEGIN
  IF length(v_phone) <> 10 AND length(v_id) < 4 THEN
    RETURN jsonb_build_object('sales', 0, 'flags', '[]'::jsonb);
  END IF;

  SELECT count(*), count(*) FILTER (WHERE v.created_at > now() - interval '30 days'),
         coalesce(sum(f.fine) FILTER (WHERE v.created_at > now() - interval '30 days'), 0),
         coalesce(sum(v.payable) FILTER (WHERE v.created_at > now() - interval '30 days'), 0),
         max(v.created_at)
    INTO sales, sales30, fine30, value30, last_at
    FROM vouchers v
    LEFT JOIN LATERAL (SELECT sum(i.fine_wt) AS fine FROM voucher_items i WHERE i.voucher_id = v.id) f ON true
   WHERE v.seller_phone = v_phone
      OR (length(v_id) >= 4 AND v.id_type = p_id_type AND normalize_id(v.id_type, v.id_number) = v_id);

  -- Same ID number, different name
  SELECT coalesce(jsonb_agg(DISTINCT n), '[]') INTO names FROM (
    SELECT seller_name AS n FROM vouchers WHERE length(v_id) >= 4 AND id_type = p_id_type AND normalize_id(id_type, id_number) = v_id
    UNION SELECT seller_name FROM old_gold_quotes WHERE length(v_id) >= 4 AND id_type = p_id_type AND normalize_id(id_type, id_number) = v_id
      AND id IS DISTINCT FROM p_exclude AND status <> 'cancelled'
  ) x WHERE v_name <> '' AND lower(trim(n)) <> v_name;

  -- Same mobile, different ID number
  SELECT coalesce(jsonb_agg(DISTINCT d), '[]') INTO ids FROM (
    SELECT id_type || ' ' || mask_id(id_type, id_number) AS d, normalize_id(id_type, id_number) AS k, id_type AS t FROM vouchers WHERE seller_phone = v_phone
    UNION SELECT id_type || ' ' || mask_id(id_type, id_number), normalize_id(id_type, id_number), id_type FROM old_gold_quotes
     WHERE seller_phone = v_phone AND id IS DISTINCT FROM p_exclude AND status <> 'cancelled'
  ) x WHERE length(v_id) >= 4 AND NOT (x.t = p_id_type AND x.k = v_id);

  SELECT count(*) INTO open_q FROM old_gold_quotes
   WHERE status IN ('pending','approved','rejected') AND id IS DISTINCT FROM p_exclude
     AND (seller_phone = v_phone OR (length(v_id) >= 4 AND id_type = p_id_type AND normalize_id(id_type, id_number) = v_id));

  IF jsonb_array_length(names) > 0 THEN
    flags := flags || jsonb_build_object('level', 'bad', 'text', 'This ID number was used before under a different name: ' || (SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(names) x));
  END IF;
  IF jsonb_array_length(ids) > 0 THEN
    flags := flags || jsonb_build_object('level', 'warn', 'text', 'This mobile number was used before with a different ID: ' || (SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(ids) x));
  END IF;
  IF sales30 >= 3 THEN
    flags := flags || jsonb_build_object('level', 'warn', 'text', format('Sold old gold %s times in the last 30 days (%s g fine, Rs. %s)', sales30, round(fine30, 3), inr_fmt(value30)));
  END IF;
  IF open_q > 0 THEN
    flags := flags || jsonb_build_object('level', 'warn', 'text', format('%s other open old gold quote(s) for this seller', open_q));
  END IF;
  IF sales = 0 THEN
    flags := flags || jsonb_build_object('level', 'info', 'text', 'First time selling old gold to the shop');
  ELSE
    flags := flags || jsonb_build_object('level', 'info', 'text', format('Sold to the shop %s time(s) before, last on %s', sales, to_char(last_at, 'DD-MM-YYYY')));
  END IF;

  RETURN jsonb_build_object('sales', sales, 'sales30', sales30, 'fine30', round(fine30, 3), 'value30', value30,
                            'lastAt', last_at, 'otherNames', names, 'otherIds', ids, 'openQuotes', open_q, 'flags', flags,
                            'checkedAt', now());
END $$;

-- ---------- Guards ------------------------------------------------------
CREATE FUNCTION trg_ogq_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE editing boolean;
  fixed text[] := ARRAY['status','decided_by','decided_at','reject_reason','paid_by','paid_at','voucher_id','cancel_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Old gold quotes cannot be deleted'; END IF;
  IF OLD.status IN ('paid','cancelled') THEN
    RAISE EXCEPTION 'Quote % is % and locked', OLD.quote_no, OLD.status;
  END IF;
  editing := coalesce(current_setting('kj.editing_ogq', true), '') = OLD.id::text;
  IF NOT editing AND (to_jsonb(NEW) - fixed) IS DISTINCT FROM (to_jsonb(OLD) - fixed) THEN
    RAISE EXCEPTION 'Quote % is locked – the price, seller or photo cannot be changed', OLD.quote_no;
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending'  AND NEW.status IN ('approved','rejected','cancelled')) OR
       (OLD.status = 'approved' AND NEW.status IN ('paid','rejected','cancelled')) OR
       (OLD.status = 'rejected' AND NEW.status = 'pending' AND editing) OR
       (OLD.status = 'rejected' AND NEW.status = 'cancelled')) THEN
    RAISE EXCEPTION 'Quote % cannot move from % to %', OLD.quote_no, OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'paid' AND NEW.voucher_id IS NULL THEN RAISE EXCEPTION 'A paid quote needs its voucher'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ogq_guard BEFORE UPDATE OR DELETE ON old_gold_quotes FOR EACH ROW EXECUTE FUNCTION trg_ogq_guard();
CREATE TRIGGER ogq_no_truncate BEFORE TRUNCATE ON old_gold_quotes FOR EACH STATEMENT EXECUTE FUNCTION trg_locked();

CREATE FUNCTION trg_ogq_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE qid int;
BEGIN
  IF TG_OP = 'DELETE' THEN qid := OLD.quote_id; ELSE qid := NEW.quote_id; END IF;
  IF coalesce(current_setting('kj.editing_ogq', true), '') <> qid::text THEN
    RAISE EXCEPTION 'Old gold items can only be changed by re-pricing a quote that was sent back';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ogq_items_guard BEFORE INSERT OR UPDATE OR DELETE ON old_gold_quote_items FOR EACH ROW EXECUTE FUNCTION trg_ogq_items_guard();
CREATE TRIGGER ogq_items_no_truncate BEFORE TRUNCATE ON old_gold_quote_items FOR EACH STATEMENT EXECUTE FUNCTION trg_locked();

-- ---------- Pricing -----------------------------------------------------
-- Fills seller, rates, items and totals of quote p_id (caller sets kj.editing_ogq).
-- The pricing employee may set the buying rate per gram of fine metal between
-- 70% and 105% of the owner's board buying rate; a different rate needs a note.
CREATE FUNCTION fn_fill_ogq(p_id int, p jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r metal_rates := current_rates(); op old_purities; it jsonb; ln int := 0;
  v_name  text := trim(coalesce(p->>'sellerName', ''));
  v_phone text := regexp_replace(coalesce(p->>'sellerPhone', ''), '\D', '', 'g');
  v_addr  text := trim(coalesce(p->>'sellerAddress', ''));
  v_idt   text := p->>'idType';
  v_idn   text := upper(trim(coalesce(p->>'idNumber', '')));
  v_gold  numeric := round(coalesce(nullif(p->>'goldRate', '')::numeric, r.old_g24), 2);
  v_silv  numeric := round(coalesce(nullif(p->>'silverRate', '')::numeric, r.old_silver), 2);
  v_less  numeric := round(coalesce(nullif(p->>'lessCharges', '')::numeric, 0), 2);
  v_note  text := trim(coalesce(p->>'priceNote', ''));
  v_desc text; v_g numeric; v_l numeric; v_t numeric; v_net numeric; v_fine numeric; v_rate numeric; v_val numeric;
  v_gross numeric := 0; v_fine_tot numeric := 0; has_gold boolean := false; has_silver boolean := false;
BEGIN
  IF r.id IS NULL THEN RAISE EXCEPTION 'Today''s rates are not set. Ask the owner to update rates.'; END IF;
  IF length(v_name) < 2 THEN RAISE EXCEPTION 'Enter the seller name'; END IF;
  IF v_phone !~ '^[0-9]{10}$' THEN RAISE EXCEPTION 'Enter the seller''s 10-digit mobile number'; END IF;
  IF v_idt IS NULL OR v_idt NOT IN ('Aadhaar','PAN','Voter ID','Driving Licence','Passport') THEN RAISE EXCEPTION 'Choose the ID proof type'; END IF;
  IF v_idt = 'Aadhaar' AND regexp_replace(v_idn, '\D', '', 'g') !~ '^[0-9]{12}$' THEN RAISE EXCEPTION 'Enter the 12-digit Aadhaar number'; END IF;
  IF v_idt = 'PAN' AND v_idn !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' THEN RAISE EXCEPTION 'Enter a valid PAN (e.g. ABCDE1234F)'; END IF;
  IF length(v_idn) < 4 THEN RAISE EXCEPTION 'Enter the ID proof number'; END IF;
  IF p->'items' IS NULL OR jsonb_typeof(p->'items') <> 'array' OR jsonb_array_length(p->'items') = 0 THEN
    RAISE EXCEPTION 'Add at least one item';
  END IF;
  IF jsonb_array_length(p->'items') > 30 THEN RAISE EXCEPTION 'Too many items on one quote'; END IF;
  IF v_gold < round(r.old_g24 * 0.70, 2) OR v_gold > round(r.old_g24 * 1.05, 2) THEN
    RAISE EXCEPTION 'Gold buying rate must be between Rs. % and Rs. % per gram fine', inr_fmt(r.old_g24 * 0.70), inr_fmt(r.old_g24 * 1.05);
  END IF;
  IF v_silv < round(r.old_silver * 0.70, 2) OR v_silv > round(r.old_silver * 1.05, 2) THEN
    RAISE EXCEPTION 'Silver buying rate must be between Rs. % and Rs. % per gram fine', inr_fmt(r.old_silver * 0.70), inr_fmt(r.old_silver * 1.05);
  END IF;

  DELETE FROM old_gold_quote_items WHERE quote_id = p_id;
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
    IF v_g > 5000 THEN RAISE EXCEPTION 'Item %: gross weight looks wrong', ln; END IF;
    IF v_l < 0 OR v_l >= v_g THEN RAISE EXCEPTION 'Item %: less weight must be less than gross weight', ln; END IF;
    IF v_t <= 0 OR v_t > 100 THEN RAISE EXCEPTION 'Item %: touch %% must be between 0 and 100', ln; END IF;
    v_net  := v_g - v_l;
    v_fine := round(v_net * v_t / 100, 3);
    IF op.metal = 'Gold' THEN v_rate := v_gold; has_gold := true; ELSE v_rate := v_silv; has_silver := true; END IF;
    v_val  := round(v_fine * v_rate, 2);
    v_gross := v_gross + v_val; v_fine_tot := v_fine_tot + v_fine;
    INSERT INTO old_gold_quote_items(quote_id, line_no, description, purity, metal, gross_wt, less_wt, net_wt, touch_pct, fine_wt, rate, value)
    VALUES (p_id, ln, v_desc, op.code, op.metal, v_g, v_l, v_net, v_t, v_fine, v_rate, v_val);
  END LOOP;

  IF v_less < 0 OR v_less > v_gross THEN RAISE EXCEPTION 'Less charges must be between zero and the gross value'; END IF;
  IF ((has_gold AND v_gold <> r.old_g24) OR (has_silver AND v_silv <> r.old_silver)) AND length(v_note) < 3 THEN
    RAISE EXCEPTION 'Enter the reason for the changed buying rate – the cashier will see it before approving';
  END IF;

  UPDATE old_gold_quotes SET
    seller_name = v_name, seller_phone = v_phone, seller_address = v_addr, id_type = v_idt, id_number = v_idn,
    rate_id = r.id, board_gold = r.old_g24, board_silver = r.old_silver, gold_rate = v_gold, silver_rate = v_silv,
    fine_wt = v_fine_tot, gross_value = v_gross, less_charges = v_less, payable = round(v_gross - v_less, 0),
    price_note = v_note, priced_at = now(),
    checks = fn_seller_checks(v_name, v_phone, v_idt, v_idn, p_id)
  WHERE id = p_id;
END $$;

CREATE FUNCTION fn_create_ogq(p_user int, p jsonb, p_photo bytea, p_id_photo bytea) RETURNS int LANGUAGE plpgsql AS $$
DECLARE r metal_rates := current_rates(); v_id int; q old_gold_quotes;
BEGIN
  PERFORM assert_role(p_user, ARRAY['pricing','admin']);
  IF r.id IS NULL THEN RAISE EXCEPTION 'Today''s rates are not set. Ask the owner to update rates.'; END IF;
  PERFORM assert_image(p_photo, 'seller''s photo', true);
  PERFORM assert_image(p_id_photo, 'ID card photo', false);
  INSERT INTO old_gold_quotes(quote_no, fy, seller_name, seller_phone, id_type, id_number, seller_photo, id_photo,
                              rate_id, board_gold, board_silver, gold_rate, silver_rate, created_by)
  VALUES (next_doc_no('OGQ', fin_year(current_date)), fin_year(current_date), '-', '0000000000', 'PAN', '-', p_photo, p_id_photo,
          r.id, r.old_g24, r.old_silver, r.old_g24, r.old_silver, p_user)
  RETURNING id INTO v_id;
  PERFORM set_config('kj.editing_ogq', v_id::text, true);
  PERFORM fn_fill_ogq(v_id, p);
  PERFORM set_config('kj.editing_ogq', '', true);
  SELECT * INTO q FROM old_gold_quotes WHERE id = v_id;
  PERFORM log_audit(p_user, 'oldgold.quote', 'oldgold', q.quote_no,
    jsonb_build_object('payable', q.payable, 'fine', q.fine_wt, 'gold_rate', q.gold_rate, 'flags', jsonb_array_length(q.checks->'flags')));
  RETURN v_id;
END $$;

-- Re-price a quote the cashier sent back. A new photo is optional (NULL keeps the old one).
CREATE FUNCTION fn_revise_ogq(p_user int, p_id int, p jsonb, p_photo bytea, p_id_photo bytea) RETURNS int LANGUAGE plpgsql AS $$
DECLARE u users; q old_gold_quotes;
BEGIN
  u := assert_role(p_user, ARRAY['pricing','admin']);
  SELECT * INTO q FROM old_gold_quotes WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found'; END IF;
  IF q.status <> 'rejected' THEN RAISE EXCEPTION 'Only quotes that were sent back can be re-priced'; END IF;
  IF u.role <> 'admin' AND q.created_by <> p_user THEN RAISE EXCEPTION 'Only the person who priced this quote can re-price it'; END IF;
  IF p_photo IS NOT NULL THEN PERFORM assert_image(p_photo, 'seller''s photo', true); END IF;
  PERFORM assert_image(p_id_photo, 'ID card photo', false);
  PERFORM set_config('kj.editing_ogq', p_id::text, true);
  UPDATE old_gold_quotes SET status = 'pending', reject_reason = NULL, decided_by = NULL, decided_at = NULL, revision = revision + 1,
         seller_photo = coalesce(p_photo, seller_photo), id_photo = coalesce(p_id_photo, id_photo)
   WHERE id = p_id;
  PERFORM fn_fill_ogq(p_id, p);
  PERFORM set_config('kj.editing_ogq', '', true);
  SELECT * INTO q FROM old_gold_quotes WHERE id = p_id;
  PERFORM log_audit(p_user, 'oldgold.reprice', 'oldgold', q.quote_no,
    jsonb_build_object('payable', q.payable, 'revision', q.revision, 'new_photo', p_photo IS NOT NULL));
  RETURN p_id;
END $$;

-- ---------- Cashier -----------------------------------------------------
CREATE FUNCTION fn_decide_ogq(p_user int, p_id int, p_approve boolean, p_reason text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE q old_gold_quotes;
BEGIN
  PERFORM assert_role(p_user, ARRAY['cashier','admin']);
  SELECT * INTO q FROM old_gold_quotes WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found'; END IF;
  IF q.created_by = p_user THEN
    RAISE EXCEPTION 'Maker-checker rule: the person who priced the old gold cannot approve it';
  END IF;
  IF p_approve THEN
    IF q.status <> 'pending' THEN RAISE EXCEPTION 'Quote % is no longer waiting for approval', q.quote_no; END IF;
    IF q.priced_at::date <> current_date THEN
      RAISE EXCEPTION 'Quote % was priced on an earlier day. Send it back so it is priced at today''s rate.', q.quote_no;
    END IF;
    UPDATE old_gold_quotes SET status = 'approved', decided_by = p_user, decided_at = now() WHERE id = p_id;
    PERFORM log_audit(p_user, 'oldgold.approve', 'oldgold', q.quote_no, jsonb_build_object('payable', q.payable));
  ELSE
    IF q.status NOT IN ('pending','approved') THEN RAISE EXCEPTION 'Quote % cannot be sent back now', q.quote_no; END IF;
    IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason for sending it back'; END IF;
    UPDATE old_gold_quotes SET status = 'rejected', reject_reason = trim(p_reason), decided_by = p_user, decided_at = now() WHERE id = p_id;
    PERFORM log_audit(p_user, 'oldgold.reject', 'oldgold', q.quote_no, jsonb_build_object('reason', trim(p_reason)));
  END IF;
END $$;

-- Seller walked away: the pricing employee who made it, a cashier, or the owner can cancel.
CREATE FUNCTION fn_cancel_ogq(p_user int, p_id int, p_reason text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u users; q old_gold_quotes;
BEGIN
  u := assert_role(p_user, ARRAY['pricing','cashier','admin']);
  SELECT * INTO q FROM old_gold_quotes WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found'; END IF;
  IF q.status NOT IN ('pending','approved','rejected') THEN RAISE EXCEPTION 'Quote % cannot be cancelled now', q.quote_no; END IF;
  IF u.role = 'pricing' AND q.created_by <> p_user THEN RAISE EXCEPTION 'You can only cancel quotes you priced'; END IF;
  IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason for cancelling'; END IF;
  UPDATE old_gold_quotes SET status = 'cancelled', cancel_reason = trim(p_reason) WHERE id = p_id;
  PERFORM log_audit(p_user, 'oldgold.cancel', 'oldgold', q.quote_no, jsonb_build_object('reason', trim(p_reason)));
END $$;

-- Pay an approved quote: seller signs, cashier pays, a sealed voucher is written.
CREATE FUNCTION fn_pay_ogq(p_user int, p_id int, p jsonb, p_signature bytea, p_key text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  q old_gold_quotes; s settings; v_no text; v_id int; v_decl text;
  v_mode text := p->>'payMode';
  v_ref  text := trim(coalesce(p->>'reference', ''));
BEGIN
  PERFORM assert_role(p_user, ARRAY['cashier','admin']);
  SELECT * INTO q FROM old_gold_quotes WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found'; END IF;
  IF q.status = 'paid' THEN RAISE EXCEPTION 'Quote % is already paid', q.quote_no; END IF;
  IF q.status <> 'approved' THEN RAISE EXCEPTION 'Quote % must be approved before payment', q.quote_no; END IF;
  IF q.created_by = p_user THEN RAISE EXCEPTION 'Maker-checker rule: the person who priced the old gold cannot pay it'; END IF;
  IF q.priced_at::date <> current_date THEN
    RAISE EXCEPTION 'Quote % was priced on an earlier day. Send it back so it is priced at today''s rate.', q.quote_no;
  END IF;
  IF v_mode IS NULL OR v_mode NOT IN ('Cash','UPI','Bank transfer','Cheque') THEN RAISE EXCEPTION 'Choose how the seller is paid'; END IF;
  IF v_mode <> 'Cash' AND v_ref = '' THEN RAISE EXCEPTION 'Enter the payment reference number'; END IF;
  IF coalesce((p->>'declarationAccepted')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'The seller must accept the declaration'; END IF;
  IF p_signature IS NULL OR length(p_signature) < 200 THEN RAISE EXCEPTION 'The seller must sign before payment'; END IF;
  PERFORM assert_image(p_signature, 'signature', true);

  SELECT * INTO s FROM settings WHERE id = 1;
  v_decl := format('I, %s, %sholding %s no. %s, declare that the old gold/silver ornaments listed in this voucher are my own lawful property, acquired through legitimate means and free from any loan, pledge or dispute. I am selling them to %s of my own free will after the weight and purity were tested in my presence. I have received Rs. %s (%s) by %s as full and final settlement. If any claim arises over the ownership of these items, I alone shall be responsible and %s shall not be held liable.',
    q.seller_name, CASE WHEN q.seller_address <> '' THEN 'residing at ' || q.seller_address || ', ' ELSE '' END, q.id_type, mask_id(q.id_type, q.id_number),
    s.shop_name, inr_fmt(q.payable), amount_words(q.payable), v_mode, s.shop_name);

  v_no := next_doc_no('PV', fin_year(current_date));
  INSERT INTO vouchers(voucher_no, fy, voucher_date, seller_name, seller_phone, seller_address, id_type, id_number, rate_id,
                       gross_value, less_charges, payable, pay_mode, reference, declaration, signature, cashier_id,
                       quote_id, priced_by, approved_by)
  VALUES (v_no, fin_year(current_date), current_date, q.seller_name, q.seller_phone, q.seller_address, q.id_type, q.id_number, q.rate_id,
          q.gross_value, q.less_charges, q.payable, v_mode, v_ref, v_decl, p_signature, p_user,
          q.id, q.created_by, q.decided_by)
  RETURNING id INTO v_id;
  INSERT INTO voucher_items(voucher_id, line_no, description, purity, metal, gross_wt, less_wt, net_wt, touch_pct, fine_wt, rate, value)
  SELECT v_id, line_no, description, purity, metal, gross_wt, less_wt, net_wt, touch_pct, fine_wt, rate, value
    FROM old_gold_quote_items WHERE quote_id = q.id ORDER BY line_no;
  UPDATE vouchers SET seal = make_seal(voucher_seal_payload(v_id), p_key) WHERE id = v_id;
  UPDATE old_gold_quotes SET status = 'paid', paid_by = p_user, paid_at = now(), voucher_id = v_id WHERE id = q.id;
  PERFORM log_audit(p_user, 'voucher.create', 'voucher', v_no, jsonb_build_object('payable', q.payable, 'mode', v_mode, 'quote', q.quote_no));
  PERFORM log_audit(p_user, 'oldgold.pay', 'oldgold', q.quote_no, jsonb_build_object('voucher', v_no, 'payable', q.payable, 'mode', v_mode));
  RETURN v_no;
END $$;
