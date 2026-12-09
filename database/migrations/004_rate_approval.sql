-- =====================================================================
--  Special rates: the owner sets the morning board rate. A pricing
--  employee may ask for a different rate per gram on an item; that
--  estimate waits for the owner, who can approve it, change the rate
--  or send it back. Rates the owner enters apply directly.
--
--  Flow:  pricing ──(board rate)──────────────▶ pending ─▶ cashier ─▶ bill
--         pricing ──(special rate)─▶ rate_review ─(owner)─▶ pending ─▶ ...
-- =====================================================================

ALTER TABLE estimates DROP CONSTRAINT estimates_status_check;
ALTER TABLE estimates ADD CONSTRAINT estimates_status_check CHECK (status IN ('rate_review','pending','approved','rejected','billed'));
ALTER TABLE estimates
  ADD COLUMN rate_note        text,
  ADD COLUMN rate_approved_by int REFERENCES users(id),
  ADD COLUMN rate_approved_at timestamptz;

ALTER TABLE estimate_items ADD COLUMN board_rate numeric(12,2);
ALTER TABLE estimate_items DISABLE TRIGGER estimate_items_guard;
UPDATE estimate_items SET board_rate = rate WHERE board_rate IS NULL;
ALTER TABLE estimate_items ENABLE TRIGGER estimate_items_guard;
ALTER TABLE estimate_items ALTER COLUMN board_rate SET NOT NULL;

-- Bills keep the board rate next to the applied rate (new bills only; old bills are untouched).
ALTER TABLE bill_items ADD COLUMN board_rate numeric(12,2);
CREATE FUNCTION trg_bill_item_board_rate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT ei.board_rate INTO NEW.board_rate
    FROM bills b JOIN estimate_items ei ON ei.estimate_id = b.estimate_id AND ei.line_no = NEW.line_no
   WHERE b.id = NEW.bill_id;
  RETURN NEW;
END $$;
CREATE TRIGGER bill_items_board_rate BEFORE INSERT ON bill_items FOR EACH ROW EXECUTE FUNCTION trg_bill_item_board_rate();

-- Status moves now include the owner's rate review.
CREATE OR REPLACE FUNCTION trg_estimate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
       (OLD.status = 'pending'     AND NEW.status IN ('approved','rejected')) OR
       (OLD.status = 'pending'     AND NEW.status = 'rate_review' AND editing) OR
       (OLD.status = 'rate_review' AND NEW.status IN ('pending','rejected')) OR
       (OLD.status = 'rejected'    AND NEW.status IN ('pending','rate_review') AND editing) OR
       (OLD.status = 'approved'    AND NEW.status = 'billed')) THEN
    RAISE EXCEPTION 'Estimate % cannot move from % to %', OLD.est_no, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;

-- Prices every line. The rate is today's board rate unless a special rate is sent;
-- a special rate must stay between half and double the board rate.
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
    v_making   := round(coalesce(nullif(it->>'making', '')::numeric, CASE WHEN v_pid IS NOT NULL THEN pr.making END, 0), 2);
    v_stoneamt := round(coalesce(nullif(it->>'stoneAmount', '')::numeric, 0), 2);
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

-- Recalculates line amounts and totals from the rates on the lines (used when the owner changes a rate).
CREATE FUNCTION fn_recalc_estimate(p_id int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e estimates; v_sub numeric; v_taxable numeric; v_half numeric; v_total numeric; v_grand numeric;
BEGIN
  SELECT * INTO e FROM estimates WHERE id = p_id;
  UPDATE estimate_items SET metal_value = round(net_wt * rate, 2), va_amount = round(round(net_wt * rate, 2) * va_pct / 100, 2) WHERE estimate_id = p_id;
  UPDATE estimate_items SET amount = metal_value + va_amount + making + stone_amount WHERE estimate_id = p_id;
  SELECT sum(amount) INTO v_sub FROM estimate_items WHERE estimate_id = p_id;
  IF e.discount > v_sub THEN RAISE EXCEPTION 'Discount cannot be more than the gross amount'; END IF;
  v_taxable := v_sub - e.discount;
  v_half    := round(v_taxable * e.gst_pct / 200, 2);
  v_total   := v_taxable + 2 * v_half;
  v_grand   := round(v_total, 0);
  UPDATE estimates SET sub_total = v_sub, taxable = v_taxable, cgst = v_half, sgst = v_half,
         round_off = v_grand - v_total, grand_total = v_grand WHERE id = p_id;
END $$;

-- After pricing: special rate from pricing staff -> owner review; owner's own rates apply directly.
CREATE FUNCTION fn_route_estimate(p_user int, p_id int, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u users; special boolean;
BEGIN
  SELECT * INTO u FROM users WHERE id = p_user;
  SELECT bool_or(rate <> board_rate) INTO special FROM estimate_items WHERE estimate_id = p_id;
  IF special AND u.role = 'pricing' THEN
    IF length(trim(coalesce(p_note, ''))) < 3 THEN
      RAISE EXCEPTION 'Enter the reason for the special rate – the owner will see it before approving';
    END IF;
    UPDATE estimates SET status = 'rate_review', rate_note = trim(p_note), rate_approved_by = NULL, rate_approved_at = NULL WHERE id = p_id;
  ELSIF special THEN
    UPDATE estimates SET rate_note = nullif(trim(coalesce(p_note, '')), ''), rate_approved_by = p_user, rate_approved_at = now() WHERE id = p_id;
  ELSE
    UPDATE estimates SET rate_note = NULL, rate_approved_by = NULL, rate_approved_at = NULL WHERE id = p_id;
  END IF;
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
         status = 'pending', reject_reason = NULL, decided_by = NULL, decided_at = NULL, revision = revision + 1
   WHERE id = p_id;
  PERFORM fn_fill_estimate(p_id, p->'items', nullif(p->>'discount', '')::numeric);
  PERFORM check_pan(p_id);
  PERFORM fn_route_estimate(p_user, p_id, p->>'rateNote');
  PERFORM set_config('kj.editing_estimate', '', true);
  SELECT * INTO e FROM estimates WHERE id = p_id;
  PERFORM log_audit(p_user, 'estimate.revise', 'estimate', e.est_no,
    jsonb_build_object('grand_total', e.grand_total, 'revision', e.revision, 'status', e.status));
  RETURN p_id;
END $$;

-- Owner's decision on a special rate: approve as asked, approve with the owner's own rates, or send back.
CREATE FUNCTION fn_decide_rate(p_user int, p_id int, p_approve boolean, p_rates jsonb, p_reason text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e estimates; x jsonb; li estimate_items; v_rate numeric; changes jsonb := '[]';
BEGIN
  PERFORM assert_role(p_user, ARRAY['admin']);
  SELECT * INTO e FROM estimates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
  IF e.status <> 'rate_review' THEN RAISE EXCEPTION 'Estimate % is not waiting for a rate approval', e.est_no; END IF;

  IF NOT p_approve THEN
    IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason for sending it back'; END IF;
    UPDATE estimates SET status = 'rejected', reject_reason = trim(p_reason), decided_by = p_user, decided_at = now() WHERE id = p_id;
    UPDATE products SET status = 'stock', updated_at = now()
     WHERE status = 'reserved' AND id IN (SELECT product_id FROM estimate_items WHERE estimate_id = p_id AND product_id IS NOT NULL);
    PERFORM log_audit(p_user, 'estimate.rate_reject', 'estimate', e.est_no, jsonb_build_object('reason', trim(p_reason)));
    RETURN;
  END IF;

  IF p_rates IS NOT NULL AND jsonb_typeof(p_rates) = 'array' AND jsonb_array_length(p_rates) > 0 THEN
    PERFORM set_config('kj.editing_estimate', p_id::text, true);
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
      END IF;
    END LOOP;
    PERFORM fn_recalc_estimate(p_id);
    PERFORM check_pan(p_id);
    PERFORM set_config('kj.editing_estimate', '', true);
  END IF;

  UPDATE estimates SET status = 'pending', rate_approved_by = p_user, rate_approved_at = now() WHERE id = p_id;
  SELECT * INTO e FROM estimates WHERE id = p_id;
  PERFORM log_audit(p_user, CASE WHEN jsonb_array_length(changes) > 0 THEN 'estimate.rate_changed' ELSE 'estimate.rate_approve' END,
    'estimate', e.est_no, jsonb_build_object('grand_total', e.grand_total, 'changes', changes));
END $$;
