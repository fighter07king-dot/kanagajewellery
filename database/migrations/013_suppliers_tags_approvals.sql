-- =====================================================================
--  v2.1
--  * Suppliers / karigars: a proper list. Every stock inward and every
--    piece points to its supplier, so the supplier shows with the tag.
--  * Owner approval for discounts: when the owner switches it on, a
--    Non-GST discount (and, if chosen, the normal discount) given by a
--    pricing employee waits for the owner before it reaches the cashier.
--    Uses the same "owner approval" step as special rates.
--  * Tag printer settings (tag shape and size, TVS / ZPL / TSPL printer,
--    how it is connected) are kept with the shop settings.
-- =====================================================================

-- Suppliers ------------------------------------------------------------
CREATE TABLE suppliers (
  id          serial PRIMARY KEY,
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  code        text CHECK (code ~ '^[A-Z0-9]{1,6}$'),
  phone       text NOT NULL DEFAULT '' CHECK (phone = '' OR phone ~ '^[0-9]{6,12}$'),
  gstin       text NOT NULL DEFAULT '' CHECK (gstin = '' OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  city        text NOT NULL DEFAULT '' CHECK (length(city) <= 60),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  active      boolean NOT NULL DEFAULT true,
  created_by  int REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX suppliers_name_uq ON suppliers (lower(trim(name)));
CREATE UNIQUE INDEX suppliers_code_uq ON suppliers (code) WHERE code IS NOT NULL;

-- Everyone who brought stock before v2.1 becomes a supplier.
INSERT INTO suppliers(name, created_by, created_at)
SELECT DISTINCT ON (lower(left(trim(supplier), 80))) left(trim(supplier), 80), created_by, created_at
  FROM stock_inwards ORDER BY lower(left(trim(supplier), 80)), created_at;

ALTER TABLE stock_inwards ADD COLUMN supplier_id int REFERENCES suppliers(id);
UPDATE stock_inwards i SET supplier_id = s.id FROM suppliers s WHERE lower(trim(s.name)) = lower(left(trim(i.supplier), 80));

ALTER TABLE products ADD COLUMN supplier_id int REFERENCES suppliers(id);
UPDATE products p SET supplier_id = i.supplier_id FROM stock_inwards i WHERE i.id = p.inward_id;
CREATE INDEX products_supplier_idx ON products(supplier_id);

-- The supplier is part of a piece's locked details once it is on an estimate or sold.
CREATE OR REPLACE FUNCTION trg_product_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'stock' THEN RAISE EXCEPTION 'Tag % is % and cannot be removed', OLD.tag, OLD.status; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'stock' AND
     (NEW.tag, NEW.name, NEW.purity, NEW.gross_wt, NEW.stone_wt, NEW.va_pct, NEW.making, NEW.making_mode, NEW.huid, NEW.category,
      NEW.stone_type, NEW.stone_pcs, NEW.stone_amount, NEW.size, NEW.rfid, NEW.supplier_id)
     IS DISTINCT FROM
     (OLD.tag, OLD.name, OLD.purity, OLD.gross_wt, OLD.stone_wt, OLD.va_pct, OLD.making, OLD.making_mode, OLD.huid, OLD.category,
      OLD.stone_type, OLD.stone_pcs, OLD.stone_amount, OLD.size, OLD.rfid, OLD.supplier_id) THEN
    RAISE EXCEPTION 'Tag % is % – its details are locked', OLD.tag, OLD.status;
  END IF;
  IF NEW.tag <> OLD.tag THEN RAISE EXCEPTION 'A tag number cannot be changed once printed'; END IF;
  RETURN NEW;
END $$;

-- A supplier by id, or by name (a new name is added to the list).
CREATE FUNCTION supplier_for(p_user int, p_id text, p_name text) RETURNS suppliers LANGUAGE plpgsql AS $$
DECLARE s suppliers; v_name text := left(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), 80);
BEGIN
  IF nullif(trim(coalesce(p_id, '')), '') IS NOT NULL THEN
    SELECT * INTO s FROM suppliers WHERE id = trim(p_id)::int;
    IF NOT FOUND THEN RAISE EXCEPTION 'Supplier not found'; END IF;
    IF NOT s.active THEN RAISE EXCEPTION 'Supplier % is marked inactive. Turn it back on under Suppliers first.', s.name; END IF;
    RETURN s;
  END IF;
  IF v_name = '' THEN RAISE EXCEPTION 'Choose who brought the stock (supplier / karigar)'; END IF;
  SELECT * INTO s FROM suppliers WHERE lower(trim(name)) = lower(v_name);
  IF FOUND THEN
    IF NOT s.active THEN RAISE EXCEPTION 'Supplier % is marked inactive. Turn it back on under Suppliers first.', s.name; END IF;
    RETURN s;
  END IF;
  INSERT INTO suppliers(name, created_by) VALUES (v_name, p_user) ON CONFLICT DO NOTHING RETURNING * INTO s;
  IF s.id IS NULL THEN SELECT * INTO s FROM suppliers WHERE lower(trim(name)) = lower(v_name); END IF;
  PERFORM log_audit(p_user, 'supplier.create', 'supplier', s.name, jsonb_build_object('via', 'stock entry'));
  RETURN s;
END $$;

-- Stock inward now records the supplier from the list (or adds a new one by name).
CREATE OR REPLACE FUNCTION fn_stock_inward(p_user int, p jsonb) RETURNS int LANGUAGE plpgsql AS $$
DECLARE
  u users; s suppliers; v_id int; v_fy text := fin_year(current_date); it jsonb; ln int := 0;
  v_cat text; v_tag text; v_name text; v_pur text; v_gross numeric; v_stone numeric; v_va numeric; v_mk numeric; v_mode text;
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
                         size, rfid, inward_id, supplier_id, created_by, note)
    VALUES (v_tag, left(v_name, 80), v_pur, v_gross, v_stone, v_va, v_mk, v_mode, v_huid, v_cat, left(v_stype, 60), v_spcs, v_samt,
            left(v_size, 20), v_rfid, v_id, s.id, p_user, left(v_note, 200));
  END LOOP;
  PERFORM log_audit(p_user, 'stock.inward', 'inward', (SELECT inward_no FROM stock_inwards WHERE id = v_id),
    jsonb_build_object('supplier', s.name, 'pieces', ln,
                       'gross_wt', (SELECT sum(gross_wt) FROM products WHERE inward_id = v_id)));
  RETURN v_id;
END $$;

-- Owner approval switches and tag printer settings ----------------------
ALTER TABLE settings
  ADD COLUMN IF NOT EXISTS approve_nongst_discount boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS approve_discount        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS tag_printer             jsonb   NOT NULL DEFAULT '{}'::jsonb;

-- After pricing: a special rate, or a discount the owner wants to approve, waits for the owner.
-- The owner's own estimates never wait.
CREATE OR REPLACE FUNCTION fn_route_estimate(p_user int, p_id int, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u users; e estimates; st settings; special boolean; needs_ok boolean;
BEGIN
  SELECT * INTO u FROM users WHERE id = p_user;
  SELECT * INTO e FROM estimates WHERE id = p_id;
  SELECT * INTO st FROM settings WHERE id = 1;
  SELECT coalesce(bool_or(rate <> board_rate), false) INTO special FROM estimate_items WHERE estimate_id = p_id;
  needs_ok := special OR (st.approve_nongst_discount AND e.nongst_discount > 0) OR (st.approve_discount AND e.discount > 0);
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

-- Owner's decision: approve as asked, approve with the owner's own rates and/or discounts, or send back.
DROP FUNCTION IF EXISTS fn_decide_rate(int, int, boolean, jsonb, text);
CREATE FUNCTION fn_decide_rate(p_user int, p_id int, p_approve boolean, p_rates jsonb, p_reason text,
                               p_discount text DEFAULT NULL, p_nongst text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e estimates; x jsonb; li estimate_items; v_rate numeric; v_disc numeric; v_ng numeric; changes jsonb := '[]'; edited boolean := false;
BEGIN
  PERFORM assert_role(p_user, ARRAY['admin']);
  SELECT * INTO e FROM estimates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
  IF e.status <> 'rate_review' THEN RAISE EXCEPTION 'Estimate % is not waiting for the owner''s approval', e.est_no; END IF;

  IF NOT p_approve THEN
    IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason for sending it back'; END IF;
    UPDATE estimates SET status = 'rejected', reject_reason = trim(p_reason), decided_by = p_user, decided_at = now() WHERE id = p_id;
    UPDATE products SET status = 'stock', updated_at = now()
     WHERE status = 'reserved' AND id IN (SELECT product_id FROM estimate_items WHERE estimate_id = p_id AND product_id IS NOT NULL);
    PERFORM log_audit(p_user, 'estimate.rate_reject', 'estimate', e.est_no, jsonb_build_object('reason', trim(p_reason)));
    RETURN;
  END IF;

  PERFORM set_config('kj.editing_estimate', p_id::text, true);
  IF p_rates IS NOT NULL AND jsonb_typeof(p_rates) = 'array' AND jsonb_array_length(p_rates) > 0 THEN
    FOR x IN SELECT * FROM jsonb_array_elements(p_rates) LOOP
      SELECT * INTO li FROM estimate_items WHERE estimate_id = p_id AND line_no = (x->>'lineNo')::int;
      IF NOT FOUND THEN RAISE EXCEPTION 'Item % not found on this estimate', x->>'lineNo'; END IF;
      v_rate := round(nullif(x->>'rate', '')::numeric, 2);
      IF v_rate IS NULL OR v_rate < round(li.board_rate * 0.5, 2) OR v_rate > round(li.board_rate * 2, 2) THEN
        RAISE EXCEPTION 'Item %: rate must be between Rs. % and Rs. % per gram', li.line_no, inr_fmt(li.board_rate * 0.5), inr_fmt(li.board_rate * 2);
      END IF;
      IF v_rate <> li.rate THEN
        changes := changes || jsonb_build_object('line', li.line_no, 'asked', li.rate, 'set', v_rate);
        UPDATE estimate_items SET rate = v_rate WHERE id = li.id;
        edited := true;
      END IF;
    END LOOP;
  END IF;
  -- The owner may change the discount and the Non-GST extra discount before approving.
  v_disc := round(nullif(trim(coalesce(p_discount, '')), '')::numeric, 2);
  IF v_disc IS NOT NULL AND v_disc <> e.discount THEN
    IF v_disc < 0 THEN RAISE EXCEPTION 'Discount cannot be negative'; END IF;
    UPDATE estimates SET discount = v_disc WHERE id = p_id;
    changes := changes || jsonb_build_object('discount_asked', e.discount, 'discount_set', v_disc);
    edited := true;
  END IF;
  IF edited THEN PERFORM fn_recalc_estimate(p_id); END IF;
  v_ng := round(nullif(trim(coalesce(p_nongst, '')), '')::numeric, 2);
  IF v_ng IS NOT NULL AND v_ng <> e.nongst_discount THEN
    changes := changes || jsonb_build_object('nongst_asked', e.nongst_discount, 'nongst_set', v_ng);
    edited := true;
  END IF;
  IF edited THEN
    -- Checked again against the new amount even if only the discount changed.
    PERFORM fn_set_nongst_discount(p_id, coalesce(v_ng, e.nongst_discount)::text);
    PERFORM check_pan(p_id);
  END IF;
  PERFORM set_config('kj.editing_estimate', '', true);

  UPDATE estimates SET status = 'pending', rate_approved_by = p_user, rate_approved_at = now() WHERE id = p_id;
  SELECT * INTO e FROM estimates WHERE id = p_id;
  PERFORM log_audit(p_user, CASE WHEN jsonb_array_length(changes) > 0 THEN 'estimate.rate_changed' ELSE 'estimate.rate_approve' END,
    'estimate', e.est_no, jsonb_build_object('grand_total', e.grand_total, 'nongst_discount', e.nongst_discount, 'changes', changes));
END $$;

-- Delete-all-data ("everything") also clears the supplier list.
DO $$
DECLARE src text;
BEGIN
  SELECT pg_get_functiondef('fn_wipe_execute(int,int)'::regprocedure) INTO src;
  IF position('''stock_inwards'',''customers''' IN src) = 0 THEN
    RAISE EXCEPTION 'fn_wipe_execute changed – update migration 013';
  END IF;
  src := replace(src, '''stock_inwards'',''customers''', '''stock_inwards'',''suppliers'',''customers''');
  EXECUTE src;
END $$;
