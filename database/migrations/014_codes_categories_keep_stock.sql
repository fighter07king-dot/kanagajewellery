-- =====================================================================
--  v2.2
--  * Supplier code on every tag. Each supplier gets a short code from the
--    first letter of the name: the first "A" supplier is A, the next A1,
--    then A2 … The tag prints it after the shop name: KANAGA-A1. A code
--    is fixed once a piece from that supplier is in the system.
--  * Product categories and types. Inventory and the owner add, rename
--    and switch off categories (each with the code that starts its tag
--    numbers) and the types under them (Ring: Ladies ring, Gents ring …).
--  * Stock is never deleted. Pieces, stock entries, suppliers, categories,
--    types and tag counters stay even when "everything" is deleted. A
--    piece entered by mistake is withdrawn with a reason instead.
--  * Lowering the VA %, making or stone value set on the tag sends a
--    pricing employee's estimate to the owner (switch, on by default).
--    The normal-discount switch is now on by default too.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Supplier codes: A, A1, A2 …
-- ---------------------------------------------------------------------

-- The letter for a supplier's code: the first A–Z letter of the name (after "M/s"); X if there is none.
CREATE FUNCTION supplier_letter(p_name text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(substring(regexp_replace(upper(coalesce(p_name, '')), '^[^A-Z0-9]*(M\s*/\s*S\.?|MESSRS\.?)\s*', '') FROM '[A-Z]'), 'X')
$$;

-- The next free code for a name: its letter alone, else the letter with the smallest free number (A1, A2 …).
CREATE FUNCTION next_supplier_code(p_name text, p_except int DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE l text := supplier_letter(p_name); n int := 0; c text;
BEGIN
  -- one code at a time, so two counters adding an "A" supplier together never get the same code
  PERFORM pg_advisory_xact_lock(hashtext('kj.supplier_code'));
  LOOP
    c := CASE WHEN n = 0 THEN l ELSE l || n END;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM suppliers WHERE code = c AND id IS DISTINCT FROM p_except);
    n := n + 1;
    IF n > 999 THEN RAISE EXCEPTION 'No free supplier code left for the letter %', l; END IF;
  END LOOP;
  RETURN c;
END $$;

-- Codes were never printed before v2.2, so every supplier gets a code by the new rule, oldest first.
ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS suppliers_code_check;
DROP INDEX IF EXISTS suppliers_code_uq;
UPDATE suppliers SET code = NULL;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id, name FROM suppliers ORDER BY created_at, id LOOP
    UPDATE suppliers SET code = next_supplier_code(r.name, r.id) WHERE id = r.id;
  END LOOP;
END $$;
ALTER TABLE suppliers ALTER COLUMN code SET NOT NULL;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_code_check CHECK (code ~ '^[A-Z][0-9]{0,3}$');
CREATE UNIQUE INDEX suppliers_code_uq ON suppliers (code);

-- A new supplier gets the next code by itself. A code can change only while no piece from that supplier
-- exists; renaming such a supplier to a name with another first letter gives it a code with the new letter.
CREATE FUNCTION trg_supplier_code() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE used boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF coalesce(NEW.code, '') = '' THEN NEW.code := next_supplier_code(NEW.name); END IF;
    RETURN NEW;
  END IF;
  used := EXISTS (SELECT 1 FROM products WHERE supplier_id = OLD.id);
  IF coalesce(NEW.code, '') = '' THEN
    IF used THEN RAISE EXCEPTION 'Supplier code % is already printed on tags and cannot change', OLD.code; END IF;
    NEW.code := next_supplier_code(NEW.name, OLD.id);
  ELSIF NEW.code IS DISTINCT FROM OLD.code THEN
    IF used THEN RAISE EXCEPTION 'Supplier code % is already printed on tags and cannot change', OLD.code; END IF;
  ELSIF NEW.name IS DISTINCT FROM OLD.name AND NOT used AND supplier_letter(NEW.name) <> left(OLD.code, 1) THEN
    NEW.code := next_supplier_code(NEW.name, OLD.id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER suppliers_code BEFORE INSERT OR UPDATE ON suppliers FOR EACH ROW EXECUTE FUNCTION trg_supplier_code();

-- ---------------------------------------------------------------------
-- 2. Product categories and types
-- ---------------------------------------------------------------------
ALTER TABLE product_categories
  ADD COLUMN IF NOT EXISTS active     boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_by int REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE product_categories ADD CONSTRAINT product_categories_name_len CHECK (length(trim(name)) BETWEEN 1 AND 40);
CREATE UNIQUE INDEX product_categories_name_uq ON product_categories (lower(trim(name)));

CREATE TABLE product_types (
  id          serial PRIMARY KEY,
  category    text NOT NULL REFERENCES product_categories(code) ON UPDATE CASCADE,
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  active      boolean NOT NULL DEFAULT true,
  sort        int  NOT NULL DEFAULT 100,
  created_by  int REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category, id)
);
CREATE UNIQUE INDEX product_types_name_uq ON product_types (category, lower(trim(name)));

-- A piece's type always belongs to the piece's category.
ALTER TABLE products ADD COLUMN type_id int;
ALTER TABLE products ADD CONSTRAINT products_type_fk FOREIGN KEY (category, type_id) REFERENCES product_types(category, id) ON UPDATE CASCADE;
CREATE INDEX products_type_idx ON products(type_id);

-- ---------------------------------------------------------------------
-- 3. Stock is never deleted: a wrong piece is withdrawn
-- ---------------------------------------------------------------------
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_status_check;
ALTER TABLE products ADD CONSTRAINT products_status_check CHECK (status IN ('stock','reserved','sold','withdrawn'));
ALTER TABLE products
  ADD COLUMN withdrawn_at     timestamptz,
  ADD COLUMN withdrawn_by     int REFERENCES users(id),
  ADD COLUMN withdrawn_reason text CHECK (withdrawn_reason IS NULL OR length(withdrawn_reason) <= 200),
  ADD COLUMN withdrawn_rfid   text;

-- Details lock once a piece is on an estimate, sold or withdrawn; status moves only along the allowed paths;
-- a piece is never deleted.
CREATE OR REPLACE FUNCTION trg_product_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Tag % cannot be deleted – stock records are kept for ever. Withdraw the piece instead.', OLD.tag;
  END IF;
  IF OLD.status <> 'stock' AND
     (NEW.tag, NEW.name, NEW.purity, NEW.gross_wt, NEW.stone_wt, NEW.va_pct, NEW.making, NEW.making_mode, NEW.huid, NEW.category,
      NEW.stone_type, NEW.stone_pcs, NEW.stone_amount, NEW.size, NEW.rfid, NEW.supplier_id, NEW.type_id)
     IS DISTINCT FROM
     (OLD.tag, OLD.name, OLD.purity, OLD.gross_wt, OLD.stone_wt, OLD.va_pct, OLD.making, OLD.making_mode, OLD.huid, OLD.category,
      OLD.stone_type, OLD.stone_pcs, OLD.stone_amount, OLD.size, OLD.rfid, OLD.supplier_id, OLD.type_id) THEN
    RAISE EXCEPTION 'Tag % is % – its details are locked', OLD.tag, OLD.status;
  END IF;
  IF NEW.tag <> OLD.tag THEN RAISE EXCEPTION 'A tag number cannot be changed once printed'; END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'stock'     AND NEW.status IN ('reserved','withdrawn')) OR
       (OLD.status = 'reserved'  AND NEW.status IN ('stock','sold')) OR
       (OLD.status = 'withdrawn' AND NEW.status = 'stock')) THEN
    RAISE EXCEPTION 'Tag % cannot move from % to %', OLD.tag, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;

-- Stock tables refuse deletes and truncation, even from inside the database.
CREATE FUNCTION trg_keep_stock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Stock records are kept for ever (% cannot be deleted)', TG_TABLE_NAME;
END $$;
CREATE TRIGGER products_keep           BEFORE TRUNCATE ON products           FOR EACH STATEMENT EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER stock_inwards_keep      BEFORE TRUNCATE ON stock_inwards      FOR EACH STATEMENT EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER stock_inwards_keep_row  BEFORE DELETE   ON stock_inwards      FOR EACH ROW       EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER suppliers_keep          BEFORE TRUNCATE ON suppliers          FOR EACH STATEMENT EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER suppliers_keep_row      BEFORE DELETE   ON suppliers          FOR EACH ROW       EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER product_categories_keep     BEFORE TRUNCATE ON product_categories FOR EACH STATEMENT EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER product_categories_keep_row BEFORE DELETE   ON product_categories FOR EACH ROW       EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER product_types_keep      BEFORE TRUNCATE ON product_types      FOR EACH STATEMENT EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER product_types_keep_row  BEFORE DELETE   ON product_types      FOR EACH ROW       EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER tag_counters_keep       BEFORE TRUNCATE ON tag_counters       FOR EACH STATEMENT EXECUTE FUNCTION trg_keep_stock();
CREATE TRIGGER tag_counters_keep_row   BEFORE DELETE   ON tag_counters       FOR EACH ROW       EXECUTE FUNCTION trg_keep_stock();

-- Withdraw a piece that is in stock (wrong entry, sent back to the supplier …). Its RFID tag is freed for reuse.
CREATE FUNCTION fn_withdraw_piece(p_user int, p_id int, p_reason text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE pr products;
BEGIN
  PERFORM assert_role(p_user, ARRAY['inventory','admin']);
  SELECT * INTO pr FROM products WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item not found'; END IF;
  IF pr.status <> 'stock' THEN RAISE EXCEPTION 'Only a piece in stock can be withdrawn – % is %', pr.tag, pr.status; END IF;
  IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'Enter the reason for withdrawing %', pr.tag; END IF;
  UPDATE products SET status = 'withdrawn', rfid = NULL, withdrawn_rfid = pr.rfid, withdrawn_at = now(), withdrawn_by = p_user,
         withdrawn_reason = left(trim(p_reason), 200), updated_at = now()
   WHERE id = p_id;
  PERFORM log_audit(p_user, 'product.withdraw', 'product', pr.tag, jsonb_build_object('reason', trim(p_reason), 'rfid', pr.rfid));
END $$;

-- Bring a withdrawn piece back to stock (its HUID must not be on another piece in stock).
CREATE FUNCTION fn_restore_piece(p_user int, p_id int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE pr products; other text;
BEGIN
  PERFORM assert_role(p_user, ARRAY['inventory','admin']);
  SELECT * INTO pr FROM products WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item not found'; END IF;
  IF pr.status <> 'withdrawn' THEN RAISE EXCEPTION '% is not withdrawn', pr.tag; END IF;
  IF pr.huid IS NOT NULL THEN
    SELECT tag INTO other FROM products WHERE huid = pr.huid AND status IN ('stock','reserved') AND id <> p_id LIMIT 1;
    IF other IS NOT NULL THEN RAISE EXCEPTION 'HUID % is now on %, which is in stock', pr.huid, other; END IF;
  END IF;
  UPDATE products SET status = 'stock', withdrawn_at = NULL, withdrawn_by = NULL, withdrawn_reason = NULL, updated_at = now() WHERE id = p_id;
  PERFORM log_audit(p_user, 'product.restore', 'product', pr.tag, jsonb_build_object('was_withdrawn_for', pr.withdrawn_reason));
END $$;

-- Stock inward: category switched on, type from that category (needed when the category has types),
-- the name defaults to the type, then the category. A HUID may repeat only on sold or withdrawn pieces.
CREATE OR REPLACE FUNCTION fn_stock_inward(p_user int, p jsonb) RETURNS int LANGUAGE plpgsql AS $$
DECLARE
  u users; s suppliers; v_id int; v_fy text := fin_year(current_date); it jsonb; ln int := 0;
  v_cat text; v_cat_name text; v_type int; v_type_name text; v_tag text; v_name text; v_pur text; v_gross numeric; v_stone numeric; v_va numeric; v_mk numeric; v_mode text;
  v_stype text; v_spcs int; v_samt numeric; v_huid text; v_rfid text; v_size text; v_note text; v_date date;
BEGIN
  u := assert_role(p_user, ARRAY['inventory','admin']);
  s := supplier_for(p_user, p->>'supplierId', p->>'supplier');
  IF p->'items' IS NULL OR jsonb_typeof(p->'items') <> 'array' OR jsonb_array_length(p->'items') = 0 THEN RAISE EXCEPTION 'Add at least one piece'; END IF;
  IF jsonb_array_length(p->'items') > 200 THEN RAISE EXCEPTION 'At most 200 pieces in one entry'; END IF;
  v_date := coalesce(nullif(p->>'date', '')::date, current_date);
  IF v_date > current_date OR v_date < current_date - 31 THEN RAISE EXCEPTION 'Inward date must be within the last 31 days'; END IF;
  INSERT INTO stock_inwards(inward_no, fy, inward_date, supplier, supplier_id, supplier_ref, note, created_by)
  VALUES (next_doc_no('INW', v_fy), v_fy, v_date, s.name, s.id, trim(coalesce(p->>'supplierRef', '')), trim(coalesce(p->>'note', '')), p_user)
  RETURNING id INTO v_id;
  FOR it IN SELECT * FROM jsonb_array_elements(p->'items') LOOP
    ln := ln + 1;
    v_cat   := upper(trim(coalesce(it->>'category', '')));
    v_type  := nullif(trim(coalesce(it->>'typeId', '')), '')::int;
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
    SELECT name INTO v_cat_name FROM product_categories WHERE code = v_cat AND active;
    IF v_cat_name IS NULL THEN RAISE EXCEPTION 'Piece %: choose the category', ln; END IF;
    v_type_name := NULL;
    IF v_type IS NOT NULL THEN
      SELECT name INTO v_type_name FROM product_types WHERE id = v_type AND category = v_cat AND active;
      IF v_type_name IS NULL THEN RAISE EXCEPTION 'Piece %: choose a type of %', ln, v_cat_name; END IF;
    ELSIF EXISTS (SELECT 1 FROM product_types WHERE category = v_cat AND active) THEN
      RAISE EXCEPTION 'Piece %: choose the type of % (for example %)', ln, v_cat_name,
        (SELECT string_agg(name, ', ' ORDER BY sort, name) FROM (SELECT name, sort FROM product_types WHERE category = v_cat AND active ORDER BY sort, name LIMIT 2) t);
    END IF;
    IF v_name = '' THEN v_name := coalesce(v_type_name, v_cat_name); END IF;
    IF NOT EXISTS (SELECT 1 FROM purities WHERE code = v_pur) THEN RAISE EXCEPTION 'Piece %: choose the purity', ln; END IF;
    IF v_gross IS NULL OR v_gross <= 0 THEN RAISE EXCEPTION 'Piece %: enter the gross weight', ln; END IF;
    IF v_stone < 0 OR v_stone >= v_gross THEN RAISE EXCEPTION 'Piece %: stone weight must be less than gross weight', ln; END IF;
    IF v_va < 0 OR v_va > 100 THEN RAISE EXCEPTION 'Piece %: VA %% must be between 0 and 100', ln; END IF;
    IF v_mk < 0 OR v_samt < 0 OR v_spcs < 0 THEN RAISE EXCEPTION 'Piece %: amounts cannot be negative', ln; END IF;
    IF v_mode NOT IN ('fixed','per_g') THEN RAISE EXCEPTION 'Piece %: making charge must be per piece or per gram', ln; END IF;
    IF v_huid IS NOT NULL AND v_huid !~ '^[A-Z0-9]{6}$' THEN RAISE EXCEPTION 'Piece %: HUID must be 6 letters/numbers', ln; END IF;
    IF v_huid IS NOT NULL AND EXISTS (SELECT 1 FROM products WHERE huid = v_huid AND status IN ('stock','reserved')) THEN RAISE EXCEPTION 'Piece %: HUID % is already in stock', ln, v_huid; END IF;
    IF v_rfid IS NOT NULL AND v_rfid !~ '^[A-Z0-9]{4,64}$' THEN RAISE EXCEPTION 'Piece %: RFID tag ID looks wrong', ln; END IF;
    IF v_rfid IS NOT NULL AND EXISTS (SELECT 1 FROM products WHERE rfid = v_rfid) THEN RAISE EXCEPTION 'Piece %: RFID tag % is already linked to another piece', ln, v_rfid; END IF;
    v_tag := next_tag(v_cat);
    INSERT INTO products(tag, name, purity, gross_wt, stone_wt, va_pct, making, making_mode, huid, category, type_id, stone_type, stone_pcs, stone_amount,
                         size, rfid, inward_id, supplier_id, created_by, note)
    VALUES (v_tag, left(v_name, 80), v_pur, v_gross, v_stone, v_va, v_mk, v_mode, v_huid, v_cat, v_type, left(v_stype, 60), v_spcs, v_samt,
            left(v_size, 20), v_rfid, v_id, s.id, p_user, left(v_note, 200));
  END LOOP;
  PERFORM log_audit(p_user, 'stock.inward', 'inward', (SELECT inward_no FROM stock_inwards WHERE id = v_id),
    jsonb_build_object('supplier', s.name, 'supplier_code', s.code, 'pieces', ln,
                       'gross_wt', (SELECT sum(gross_wt) FROM products WHERE inward_id = v_id)));
  RETURN v_id;
END $$;

-- Delete-all-data never touches stock: pieces, stock entries, suppliers, categories, types, tag counters and the
-- record of printed tags all stay. Bill numbering may restart; stock-entry numbers (INW) always continue.
CREATE OR REPLACE FUNCTION fn_wipe_execute(p_admin int, p_id int) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r data_wipe_requests; t text; n bigint; counts jsonb := '{}';
  locked_tables text[] := ARRAY['due_receipt_payments','due_receipts','credit_requests','bill_payments','bill_items','bills','voucher_items','vouchers','old_gold_quote_items','old_gold_quotes',
                                'daybook_entries','attendance','attendance_attempts'];
  sales_tables text[] := ARRAY['due_receipt_payments','due_receipts','credit_requests','bill_payments','bill_items','bills','estimate_items','estimates','voucher_items','vouchers',
                               'old_gold_quote_items','old_gold_quotes','daybook_entries','cash_openings'];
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
    all_tables := all_tables || ARRAY['attendance','attendance_attempts','customers','metal_rates'];
  END IF;

  FOREACH t IN ARRAY all_tables LOOP
    EXECUTE format('SELECT count(*) FROM %I', t) INTO n;
    counts := counts || jsonb_build_object(t, n);
  END LOOP;
  SELECT count(*) INTO n FROM doc_prints WHERE kind <> 'tag';
  counts := counts || jsonb_build_object('doc_prints', n);

  FOREACH t IN ARRAY locked_tables LOOP
    EXECUTE format('ALTER TABLE %I DISABLE TRIGGER USER', t);
  END LOOP;
  EXECUTE 'TRUNCATE ' || (SELECT string_agg(quote_ident(x), ', ') FROM unnest(all_tables) x) || ' RESTART IDENTITY CASCADE';
  FOREACH t IN ARRAY locked_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE TRIGGER USER', t);
  END LOOP;
  DELETE FROM doc_prints WHERE kind <> 'tag';

  -- pieces that were on a deleted estimate go back to stock; sold pieces stay sold
  UPDATE products SET status = 'stock', updated_at = now() WHERE status = 'reserved';
  IF r.reset_numbering THEN
    DELETE FROM doc_sequences WHERE kind <> 'INW';
  END IF;

  UPDATE data_wipe_requests SET status = 'executed', closed_by = p_admin, closed_at = now(), summary = counts WHERE id = p_id;
  PERFORM log_audit(p_admin, 'data.wipe_execute', 'data', p_id::text,
    jsonb_build_object('scope', r.scope, 'reset_numbering', r.reset_numbering, 'deleted_rows', counts));
  RETURN counts;
END $$;

-- ---------------------------------------------------------------------
-- 4. Owner approval when tag charges are lowered; discount switch on
-- ---------------------------------------------------------------------
ALTER TABLE settings ADD COLUMN IF NOT EXISTS approve_tag_charges boolean NOT NULL DEFAULT true;
ALTER TABLE settings ALTER COLUMN approve_discount SET DEFAULT true;
UPDATE settings SET approve_discount = true;

-- Making charge set on the tag, as an amount for the piece.
CREATE FUNCTION tag_making(p products, p_net numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT round(CASE WHEN p.making_mode = 'per_g' THEN p.making * p_net ELSE p.making END, 2)
$$;

-- Does any tagged line of the estimate have a lower VA %, making or stone value than its tag?
CREATE FUNCTION tag_charges_lowered(p_id int) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM estimate_items i JOIN products p ON p.id = i.product_id
                  WHERE i.estimate_id = p_id
                    AND (i.va_pct < p.va_pct OR i.making < tag_making(p, i.net_wt) OR i.stone_amount < p.stone_amount))
$$;

-- After pricing: a special rate, a discount the owner wants to approve, or charges below the tag wait for the owner.
-- The owner's own estimates never wait.
CREATE OR REPLACE FUNCTION fn_route_estimate(p_user int, p_id int, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u users; e estimates; st settings; special boolean; needs_ok boolean;
BEGIN
  SELECT * INTO u FROM users WHERE id = p_user;
  SELECT * INTO e FROM estimates WHERE id = p_id;
  SELECT * INTO st FROM settings WHERE id = 1;
  SELECT coalesce(bool_or(rate <> board_rate), false) INTO special FROM estimate_items WHERE estimate_id = p_id;
  needs_ok := special OR (st.approve_nongst_discount AND e.nongst_discount > 0) OR (st.approve_discount AND e.discount > 0)
              OR (st.approve_tag_charges AND tag_charges_lowered(p_id));
  IF needs_ok AND u.role = 'pricing' THEN
    IF special AND length(trim(coalesce(p_note, ''))) < 3 THEN
      RAISE EXCEPTION 'Enter the reason for the special rate – the owner will see it before approving';
    END IF;
    UPDATE estimates SET status = 'rate_review', rate_note = nullif(trim(coalesce(p_note, '')), ''), rate_approved_by = NULL, rate_approved_at = NULL WHERE id = p_id;
  ELSIF needs_ok THEN
    UPDATE estimates SET rate_note = nullif(trim(coalesce(p_note, '')), ''), rate_approved_by = p_user, rate_approved_at = now() WHERE id = p_id;
  ELSE
    UPDATE estimates SET rate_note = NULL, rate_approved_by = NULL, rate_approved_at = NULL WHERE id = p_id;
  END IF;
END $$;
