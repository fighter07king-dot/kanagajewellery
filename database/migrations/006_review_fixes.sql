-- =====================================================================
--  Fixes found in review (Nov 2026)
--   1. Maker-checker: the person who LAST priced an estimate or old gold
--      quote (not only the one who first created it) cannot approve or pay it.
--      Before, the owner could re-price a sent-back item and approve it himself.
--   2. Old gold: if the owner changes the old gold / silver buying rate after a
--      quote was priced, it must be re-priced before approval or payment.
--   3. Old gold: a short signature is no longer rejected by the photo size rule.
--   4. Seller check: indexes that match how ID numbers are compared.
-- =====================================================================

ALTER TABLE estimates       ADD COLUMN priced_by int REFERENCES users(id);
ALTER TABLE old_gold_quotes ADD COLUMN priced_by int REFERENCES users(id);
ALTER TABLE old_gold_quotes DISABLE TRIGGER ogq_guard;
UPDATE old_gold_quotes SET priced_by = created_by WHERE priced_by IS NULL;
ALTER TABLE old_gold_quotes ENABLE TRIGGER ogq_guard;
-- estimates_guard only protects price columns, so this backfill is allowed
UPDATE estimates SET priced_by = created_by WHERE priced_by IS NULL AND status <> 'billed';

CREATE INDEX vouchers_idnorm_idx ON vouchers(id_type, normalize_id(id_type, id_number));
CREATE INDEX ogq_idnorm_idx      ON old_gold_quotes(id_type, normalize_id(id_type, id_number));
DROP INDEX IF EXISTS vouchers_idnum_idx;
DROP INDEX IF EXISTS ogq_idnum_idx;

-- Old gold buying rate used by a quote must still be today's board rate.
CREATE FUNCTION assert_ogq_rate_current(q old_gold_quotes) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r metal_rates := current_rates(); has_gold boolean; has_silver boolean;
BEGIN
  SELECT bool_or(metal = 'Gold'), bool_or(metal = 'Silver') INTO has_gold, has_silver FROM old_gold_quote_items WHERE quote_id = q.id;
  IF (coalesce(has_gold, false) AND r.old_g24 <> q.board_gold) OR (coalesce(has_silver, false) AND r.old_silver <> q.board_silver) THEN
    RAISE EXCEPTION 'The owner changed the old gold / silver buying rate after quote % was priced. Send it back so it is priced at the new rate.', q.quote_no;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION fn_decide_estimate(p_user int, p_id int, p_approve boolean, p_reason text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e estimates;
BEGIN
  PERFORM assert_role(p_user, ARRAY['cashier','admin']);
  SELECT * INTO e FROM estimates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
  IF e.status <> 'pending' THEN RAISE EXCEPTION 'Estimate % is no longer waiting for approval', e.est_no; END IF;
  IF p_user IN (e.created_by, coalesce(e.priced_by, e.created_by)) THEN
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
  PERFORM check_pan(p_id);
  PERFORM fn_route_estimate(p_user, p_id, p->>'rateNote');
  PERFORM set_config('kj.editing_estimate', '', true);
  SELECT * INTO e FROM estimates WHERE id = p_id;
  PERFORM log_audit(p_user, 'estimate.revise', 'estimate', e.est_no,
    jsonb_build_object('grand_total', e.grand_total, 'revision', e.revision, 'status', e.status));
  RETURN p_id;
END $$;

CREATE OR REPLACE FUNCTION fn_decide_rate(p_user int, p_id int, p_approve boolean, p_rates jsonb, p_reason text) RETURNS void LANGUAGE plpgsql AS $$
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
    IF jsonb_array_length(changes) > 0 THEN UPDATE estimates SET priced_by = p_user WHERE id = p_id; END IF;
    PERFORM check_pan(p_id);
    PERFORM set_config('kj.editing_estimate', '', true);
  END IF;

  UPDATE estimates SET status = 'pending', rate_approved_by = p_user, rate_approved_at = now() WHERE id = p_id;
  SELECT * INTO e FROM estimates WHERE id = p_id;
  PERFORM log_audit(p_user, CASE WHEN jsonb_array_length(changes) > 0 THEN 'estimate.rate_changed' ELSE 'estimate.rate_approve' END,
    'estimate', e.est_no, jsonb_build_object('grand_total', e.grand_total, 'changes', changes));
END $$;

CREATE OR REPLACE FUNCTION fn_create_ogq(p_user int, p jsonb, p_photo bytea, p_id_photo bytea) RETURNS int LANGUAGE plpgsql AS $$
DECLARE r metal_rates := current_rates(); v_id int; q old_gold_quotes;
BEGIN
  PERFORM assert_role(p_user, ARRAY['pricing','admin']);
  IF r.id IS NULL THEN RAISE EXCEPTION 'Today''s rates are not set. Ask the owner to update rates.'; END IF;
  PERFORM assert_image(p_photo, 'seller''s photo', true);
  PERFORM assert_image(p_id_photo, 'ID card photo', false);
  INSERT INTO old_gold_quotes(quote_no, fy, seller_name, seller_phone, id_type, id_number, seller_photo, id_photo,
                              rate_id, board_gold, board_silver, gold_rate, silver_rate, created_by, priced_by)
  VALUES (next_doc_no('OGQ', fin_year(current_date)), fin_year(current_date), '-', '0000000000', 'PAN', '-', p_photo, p_id_photo,
          r.id, r.old_g24, r.old_silver, r.old_g24, r.old_silver, p_user, p_user)
  RETURNING id INTO v_id;
  PERFORM set_config('kj.editing_ogq', v_id::text, true);
  PERFORM fn_fill_ogq(v_id, p);
  PERFORM set_config('kj.editing_ogq', '', true);
  SELECT * INTO q FROM old_gold_quotes WHERE id = v_id;
  PERFORM log_audit(p_user, 'oldgold.quote', 'oldgold', q.quote_no,
    jsonb_build_object('payable', q.payable, 'fine', q.fine_wt, 'gold_rate', q.gold_rate, 'flags', jsonb_array_length(q.checks->'flags')));
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION fn_revise_ogq(p_user int, p_id int, p jsonb, p_photo bytea, p_id_photo bytea) RETURNS int LANGUAGE plpgsql AS $$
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
  UPDATE old_gold_quotes SET status = 'pending', reject_reason = NULL, decided_by = NULL, decided_at = NULL, revision = revision + 1, priced_by = p_user,
         seller_photo = coalesce(p_photo, seller_photo), id_photo = coalesce(p_id_photo, id_photo)
   WHERE id = p_id;
  PERFORM fn_fill_ogq(p_id, p);
  PERFORM set_config('kj.editing_ogq', '', true);
  SELECT * INTO q FROM old_gold_quotes WHERE id = p_id;
  PERFORM log_audit(p_user, 'oldgold.reprice', 'oldgold', q.quote_no,
    jsonb_build_object('payable', q.payable, 'revision', q.revision, 'new_photo', p_photo IS NOT NULL));
  RETURN p_id;
END $$;

CREATE OR REPLACE FUNCTION fn_decide_ogq(p_user int, p_id int, p_approve boolean, p_reason text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE q old_gold_quotes;
BEGIN
  PERFORM assert_role(p_user, ARRAY['cashier','admin']);
  SELECT * INTO q FROM old_gold_quotes WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found'; END IF;
  IF p_user IN (q.created_by, coalesce(q.priced_by, q.created_by)) THEN
    RAISE EXCEPTION 'Maker-checker rule: the person who priced the old gold cannot approve it';
  END IF;
  IF p_approve THEN
    IF q.status <> 'pending' THEN RAISE EXCEPTION 'Quote % is no longer waiting for approval', q.quote_no; END IF;
    IF q.priced_at::date <> current_date THEN
      RAISE EXCEPTION 'Quote % was priced on an earlier day. Send it back so it is priced at today''s rate.', q.quote_no;
    END IF;
    PERFORM assert_ogq_rate_current(q);
    UPDATE old_gold_quotes SET status = 'approved', decided_by = p_user, decided_at = now() WHERE id = p_id;
    PERFORM log_audit(p_user, 'oldgold.approve', 'oldgold', q.quote_no, jsonb_build_object('payable', q.payable));
  ELSE
    IF q.status NOT IN ('pending','approved') THEN RAISE EXCEPTION 'Quote % cannot be sent back now', q.quote_no; END IF;
    IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason for sending it back'; END IF;
    UPDATE old_gold_quotes SET status = 'rejected', reject_reason = trim(p_reason), decided_by = p_user, decided_at = now() WHERE id = p_id;
    PERFORM log_audit(p_user, 'oldgold.reject', 'oldgold', q.quote_no, jsonb_build_object('reason', trim(p_reason)));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION fn_pay_ogq(p_user int, p_id int, p jsonb, p_signature bytea, p_key text) RETURNS text LANGUAGE plpgsql AS $$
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
  IF p_user IN (q.created_by, coalesce(q.priced_by, q.created_by)) THEN RAISE EXCEPTION 'Maker-checker rule: the person who priced the old gold cannot pay it'; END IF;
  PERFORM assert_ogq_rate_current(q);
  IF q.priced_at::date <> current_date THEN
    RAISE EXCEPTION 'Quote % was priced on an earlier day. Send it back so it is priced at today''s rate.', q.quote_no;
  END IF;
  IF v_mode IS NULL OR v_mode NOT IN ('Cash','UPI','Bank transfer','Cheque') THEN RAISE EXCEPTION 'Choose how the seller is paid'; END IF;
  IF v_mode <> 'Cash' AND v_ref = '' THEN RAISE EXCEPTION 'Enter the payment reference number'; END IF;
  IF coalesce((p->>'declarationAccepted')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'The seller must accept the declaration'; END IF;
  -- A short signature is a small image, so only the format is checked here (not the photo size limit).
  IF p_signature IS NULL OR length(p_signature) < 200 THEN RAISE EXCEPTION 'The seller must sign before payment'; END IF;
  IF length(p_signature) > 600000 THEN RAISE EXCEPTION 'The signature image is too large'; END IF;
  IF NOT (substring(p_signature FROM 1 FOR 3) = '\xffd8ff'::bytea OR substring(p_signature FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea) THEN
    RAISE EXCEPTION 'The signature must be a JPEG or PNG image';
  END IF;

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
