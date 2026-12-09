-- 011: credit sales – part of a bill kept pending and paid later.
--
--  1. At "Collect payment" the cashier asks to keep part of the bill pending: amount paid now, due date, reason.
--  2. An admin (not the person who asked) approves or rejects it.
--  3. The cashier generates the bill: at least the approved amount is paid now, and the pending part can never be
--     more than what the admin approved. GST is charged on the full bill. The bill records the pending amount and
--     the due date (both part of its seal).
--  4. Later payments are taken against the bill as numbered, sealed, locked receipts (RCP/26-27/0001). The balance is
--     always worked out from the bill and its receipts, never typed in.
--  Cash for one sale – at billing plus every later receipt – stays under Rs. 2 lakh (Income Tax Sec 269ST).

ALTER TABLE settings
  ADD COLUMN IF NOT EXISTS credit_max_days int NOT NULL DEFAULT 365 CHECK (credit_max_days BETWEEN 1 AND 1095);

CREATE TABLE credit_requests (
  id             serial PRIMARY KEY,
  estimate_id    int  NOT NULL REFERENCES estimates(id),
  customer_id    int  NOT NULL REFERENCES customers(id),
  bill_type      text NOT NULL CHECK (bill_type IN ('gst','non_gst')),
  bill_total     numeric(14,2) NOT NULL CHECK (bill_total > 0),
  paid_now       numeric(14,2) NOT NULL CHECK (paid_now >= 0),
  pending        numeric(14,2) NOT NULL CHECK (pending > 0),
  due_date       date NOT NULL,
  note           text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','used','cancelled')),
  requested_by   int  NOT NULL REFERENCES users(id),
  requested_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     int  REFERENCES users(id),
  decided_at     timestamptz,
  decision_note  text,
  bill_id        int  REFERENCES bills(id),
  closed_by      int  REFERENCES users(id),
  closed_at      timestamptz,
  close_note     text,
  CHECK (paid_now + pending = bill_total)
);
CREATE UNIQUE INDEX credit_requests_one_open ON credit_requests(estimate_id) WHERE status IN ('pending','approved');
CREATE INDEX credit_requests_status_idx ON credit_requests(status, requested_at DESC);

-- Amounts and dates are fixed once asked; only the status moves forward, and nothing is deleted.
CREATE FUNCTION trg_credit_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Credit requests cannot be deleted'; END IF;
  IF (NEW.estimate_id, NEW.customer_id, NEW.bill_type, NEW.bill_total, NEW.paid_now, NEW.pending, NEW.due_date, NEW.note, NEW.requested_by, NEW.requested_at)
     IS DISTINCT FROM (OLD.estimate_id, OLD.customer_id, OLD.bill_type, OLD.bill_total, OLD.paid_now, OLD.pending, OLD.due_date, OLD.note, OLD.requested_by, OLD.requested_at) THEN
    RAISE EXCEPTION 'The amounts and due date of a credit request cannot be changed. Cancel it and ask again.';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending'  AND NEW.status IN ('approved','rejected','cancelled')) OR
       (OLD.status = 'approved' AND NEW.status IN ('used','cancelled'))) THEN
    RAISE EXCEPTION 'A % credit request cannot become %', OLD.status, NEW.status;
  END IF;
  IF OLD.status IN ('rejected','used','cancelled') THEN RAISE EXCEPTION 'This credit request is closed'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER credit_requests_guard BEFORE UPDATE OR DELETE ON credit_requests FOR EACH ROW EXECUTE FUNCTION trg_credit_request_guard();
CREATE TRIGGER credit_requests_no_truncate BEFORE TRUNCATE ON credit_requests FOR EACH STATEMENT EXECUTE FUNCTION trg_locked();

-- The bill keeps what was pending at the time of sale and the due date (ALTER does not touch the locked rows).
ALTER TABLE bills
  ADD COLUMN IF NOT EXISTS credit_amount     numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  ADD COLUMN IF NOT EXISTS due_date          date,
  ADD COLUMN IF NOT EXISTS credit_request_id int REFERENCES credit_requests(id);
CREATE INDEX IF NOT EXISTS bills_credit_idx ON bills(due_date) WHERE credit_amount > 0;

-- Seal: credit bills add the pending amount and due date; older bills keep exactly the same seal text.
CREATE OR REPLACE FUNCTION bill_seal_payload(p_id int) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws('|', b.bill_no, b.bill_date, b.cust_name, b.cust_phone, coalesce(b.cust_pan, ''), b.gst_pct, b.discount,
           b.sub_total, b.taxable, b.cgst, b.sgst, b.round_off, b.grand_total, b.net_wt, b.priced_by, b.approved_by, b.cashier_id,
           (SELECT string_agg(concat_ws(',', i.line_no, i.tag, i.description, i.purity, i.huid, i.gross_wt, i.stone_wt, i.net_wt,
                                        i.rate, i.va_pct, i.making, i.stone_amount, i.amount), ';' ORDER BY i.line_no)
              FROM bill_items i WHERE i.bill_id = b.id),
           (SELECT string_agg(concat_ws(',', p.mode, p.amount, p.reference), ';' ORDER BY p.id)
              FROM bill_payments p WHERE p.bill_id = b.id),
           CASE WHEN b.bill_type = 'non_gst' THEN 'NON-GST' END,
           CASE WHEN b.credit_amount > 0 THEN concat_ws(',', 'CREDIT', b.credit_amount, b.due_date) END)
    FROM bills b WHERE b.id = p_id
$$;

-- Receipt prints are counted like bills (original, then duplicate copies).
ALTER TABLE doc_prints DROP CONSTRAINT IF EXISTS doc_prints_kind_check;
ALTER TABLE doc_prints ADD CONSTRAINT doc_prints_kind_check CHECK (kind IN ('bill','voucher','daybook','receipt'));

-- Receipts for money paid later against a bill.
CREATE TABLE due_receipts (
  id             serial PRIMARY KEY,
  receipt_no     text NOT NULL UNIQUE,
  fy             text NOT NULL,
  receipt_date   date NOT NULL DEFAULT current_date,
  created_at     timestamptz NOT NULL DEFAULT now(),
  bill_id        int  NOT NULL REFERENCES bills(id),
  customer_id    int  NOT NULL REFERENCES customers(id),
  cust_name      text NOT NULL,
  cust_phone     text NOT NULL,
  amount         numeric(14,2) NOT NULL CHECK (amount > 0),
  balance_before numeric(14,2) NOT NULL,
  balance_after  numeric(14,2) NOT NULL CHECK (balance_after >= 0),
  note           text NOT NULL DEFAULT '',
  received_by    int  NOT NULL REFERENCES users(id),
  seal           text NOT NULL DEFAULT '',
  CHECK (balance_before - amount = balance_after)
);
CREATE INDEX due_receipts_bill_idx ON due_receipts(bill_id);
CREATE INDEX due_receipts_date_idx ON due_receipts(receipt_date DESC);
CREATE TABLE due_receipt_payments (
  id          serial PRIMARY KEY,
  receipt_id  int  NOT NULL REFERENCES due_receipts(id),
  mode        text NOT NULL CHECK (mode IN ('Cash','UPI','Card','Bank transfer','Cheque')),
  amount      numeric(14,2) NOT NULL CHECK (amount > 0),
  reference   text NOT NULL DEFAULT ''
);
CREATE INDEX due_receipt_payments_idx ON due_receipt_payments(receipt_id);

-- Same lock as bills: never changed or deleted; the seal is stamped once.
CREATE OR REPLACE FUNCTION trg_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME IN ('bills', 'vouchers', 'due_receipts') THEN
    IF OLD.seal = '' AND NEW.seal <> '' AND (to_jsonb(NEW) - 'seal') = (to_jsonb(OLD) - 'seal') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'This record is locked: % rows cannot be changed or deleted', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['due_receipts','due_receipt_payments'] LOOP
    EXECUTE format('CREATE TRIGGER %I_locked BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_locked()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION trg_locked()', t, t);
  END LOOP;
END $$;

CREATE FUNCTION receipt_seal_payload(p_id int) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws('|', r.receipt_no, r.receipt_date, b.bill_no, r.cust_name, r.cust_phone, r.amount, r.balance_before, r.balance_after, r.received_by,
           (SELECT string_agg(concat_ws(',', p.mode, p.amount, p.reference), ';' ORDER BY p.id) FROM due_receipt_payments p WHERE p.receipt_id = r.id))
    FROM due_receipts r JOIN bills b ON b.id = r.bill_id WHERE r.id = p_id
$$;
CREATE FUNCTION receipt_seal_ok(p_id int, p_key text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT r.seal = make_seal(receipt_seal_payload(r.id), p_key) FROM due_receipts r WHERE r.id = p_id
$$;

-- What is still to be paid on a bill.
CREATE FUNCTION bill_balance(p_bill int) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT b.credit_amount - coalesce((SELECT sum(r.amount) FROM due_receipts r WHERE r.bill_id = b.id), 0) FROM bills b WHERE b.id = p_bill
$$;

-- Cash already taken for one sale (at billing and in later receipts).
CREATE FUNCTION bill_cash_total(p_bill int) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT sum(amount) FROM bill_payments WHERE bill_id = p_bill AND mode = 'Cash'), 0)
       + coalesce((SELECT sum(p.amount) FROM due_receipt_payments p JOIN due_receipts r ON r.id = p.receipt_id WHERE r.bill_id = p_bill AND p.mode = 'Cash'), 0)
$$;

-- Amount of the bill for an estimate, by bill type (the same figures fn_generate_bill uses).
CREATE FUNCTION estimate_bill_total(p_est int, p_type text) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_type = 'non_gst' THEN round(e.taxable, 0) ELSE e.grand_total END FROM estimates e WHERE e.id = p_est
$$;

-- Checks a payment list; returns total and cash. Shared by bills and receipts.
CREATE FUNCTION check_payments(p_payments jsonb, OUT total numeric, OUT cash numeric) LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE p jsonb; v_mode text; v_amt numeric; v_ref text;
BEGIN
  total := 0; cash := 0;
  IF p_payments IS NULL OR jsonb_typeof(p_payments) <> 'array' THEN RETURN; END IF;
  FOR p IN SELECT * FROM jsonb_array_elements(p_payments) LOOP
    v_mode := p->>'mode';
    v_amt  := round(nullif(p->>'amount', '')::numeric, 2);
    v_ref  := trim(coalesce(p->>'reference', ''));
    IF v_mode IS NULL OR v_mode NOT IN ('Cash','UPI','Card','Bank transfer','Cheque') THEN RAISE EXCEPTION 'Invalid payment mode'; END IF;
    IF v_amt IS NULL OR v_amt <= 0 THEN RAISE EXCEPTION 'Payment amounts must be more than zero'; END IF;
    IF v_mode <> 'Cash' AND v_ref = '' THEN RAISE EXCEPTION 'Enter the reference number for %', v_mode; END IF;
    total := total + v_amt;
    IF v_mode = 'Cash' THEN cash := cash + v_amt; END IF;
  END LOOP;
END $$;

-- Customer's dues on other bills right now (shown to the cashier and the admin before credit is given).
CREATE FUNCTION customer_dues(p_customer int, OUT open_balance numeric, OUT overdue numeric, OUT open_bills int) LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(bill_balance(b.id)), 0),
         coalesce(sum(bill_balance(b.id)) FILTER (WHERE b.due_date < current_date), 0),
         count(*) FILTER (WHERE bill_balance(b.id) > 0)::int
    FROM bills b WHERE b.customer_id = p_customer AND b.credit_amount > 0
$$;

-- 1. Cashier asks.
CREATE FUNCTION fn_credit_request(p_user int, p_estimate int, p_type text, p_paid_now numeric, p_due date, p_note text) RETURNS int
LANGUAGE plpgsql AS $$
DECLARE e estimates; s settings; v_total numeric; v_paid numeric := round(coalesce(p_paid_now, -1), 2); v_id int; u users;
BEGIN
  u := assert_role(p_user, ARRAY['cashier','admin']);
  SELECT * INTO s FROM settings WHERE id = 1;
  IF p_type NOT IN ('gst','non_gst') THEN RAISE EXCEPTION 'Choose the bill type: GST or Non-GST'; END IF;
  SELECT * INTO e FROM estimates WHERE id = p_estimate FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found'; END IF;
  IF e.status <> 'approved' THEN RAISE EXCEPTION 'Estimate % must be approved before a pending amount can be asked for', e.est_no; END IF;
  IF EXISTS (SELECT 1 FROM credit_requests WHERE estimate_id = e.id AND status IN ('pending','approved')) THEN
    RAISE EXCEPTION 'A pending-amount request for % is already open. Cancel it to ask again.', e.est_no;
  END IF;
  v_total := estimate_bill_total(e.id, p_type);
  IF v_paid < 0 THEN RAISE EXCEPTION 'Enter the amount paid now (0 if nothing is paid now)'; END IF;
  IF v_paid >= v_total THEN RAISE EXCEPTION 'Amount paid now must be less than the bill amount Rs. %', inr_fmt(v_total); END IF;
  IF p_due IS NULL OR p_due <= current_date THEN RAISE EXCEPTION 'The due date must be after today'; END IF;
  IF p_due > current_date + s.credit_max_days THEN RAISE EXCEPTION 'The due date can be at most % days from today', s.credit_max_days; END IF;
  IF length(trim(coalesce(p_note, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason for the admin (at least 3 letters)'; END IF;
  INSERT INTO credit_requests(estimate_id, customer_id, bill_type, bill_total, paid_now, pending, due_date, note, requested_by)
  VALUES (e.id, e.customer_id, p_type, v_total, v_paid, v_total - v_paid, p_due, trim(p_note), p_user)
  RETURNING id INTO v_id;
  PERFORM log_audit(p_user, 'credit.request', 'estimate', e.est_no,
    jsonb_build_object('bill_type', p_type, 'total', v_total, 'paid_now', v_paid, 'pending', v_total - v_paid, 'due', p_due, 'note', trim(p_note)));
  RETURN v_id;
END $$;

-- 2. Admin decides (a different person from the one who asked).
CREATE FUNCTION fn_credit_decide(p_admin int, p_id int, p_approve boolean, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r credit_requests; e estimates;
BEGIN
  PERFORM assert_role(p_admin, ARRAY['admin']);
  SELECT * INTO r FROM credit_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Credit request not found'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'This request is already %', r.status; END IF;
  IF r.requested_by = p_admin THEN RAISE EXCEPTION 'You asked for this pending amount. Another admin must approve it.'; END IF;
  SELECT * INTO e FROM estimates WHERE id = r.estimate_id;
  IF p_approve AND e.status <> 'approved' THEN RAISE EXCEPTION 'Estimate % is no longer waiting for payment', e.est_no; END IF;
  IF NOT p_approve AND length(trim(coalesce(p_note, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason for rejecting'; END IF;
  UPDATE credit_requests SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
         decided_by = p_admin, decided_at = now(), decision_note = nullif(trim(coalesce(p_note, '')), '')
   WHERE id = p_id;
  PERFORM log_audit(p_admin, CASE WHEN p_approve THEN 'credit.approve' ELSE 'credit.reject' END, 'estimate', e.est_no,
    jsonb_build_object('pending', r.pending, 'due', r.due_date, 'note', nullif(trim(coalesce(p_note, '')), '')));
END $$;

-- Cancel (the person who asked, or an admin) while it is still open.
CREATE FUNCTION fn_credit_cancel(p_user int, p_id int, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r credit_requests; u users; e estimates;
BEGIN
  u := assert_role(p_user, ARRAY['cashier','admin']);
  SELECT * INTO r FROM credit_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Credit request not found'; END IF;
  IF r.status NOT IN ('pending','approved') THEN RAISE EXCEPTION 'This request is already %', r.status; END IF;
  IF u.role <> 'admin' AND r.requested_by <> p_user THEN RAISE EXCEPTION 'Only the person who asked or an admin can cancel this request'; END IF;
  UPDATE credit_requests SET status = 'cancelled', closed_by = p_user, closed_at = now(), close_note = coalesce(nullif(trim(p_note), ''), 'Cancelled')
   WHERE id = p_id;
  SELECT * INTO e FROM estimates WHERE id = r.estimate_id;
  PERFORM log_audit(p_user, 'credit.cancel', 'estimate', e.est_no, jsonb_build_object('note', p_note));
END $$;

-- 3. Billing, now with an approved pending amount.
CREATE OR REPLACE FUNCTION fn_generate_bill(p_user int, p_estimate_id int, p_payments jsonb, p_key text, p_bill_type text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  e estimates; v_fy text := fin_year(current_date); v_no text; v_id int; pay record; cr credit_requests;
  v_type text := coalesce(nullif(p_bill_type, ''), 'gst');
  v_gst numeric; v_cgst numeric; v_sgst numeric; v_round numeric; v_grand numeric;
  v_credit numeric := 0; v_due date; v_cr int;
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
  ELSE
    v_gst := 0; v_cgst := 0; v_sgst := 0;
    v_grand := round(e.taxable, 0);
    v_round := v_grand - e.taxable;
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
          v_gst, e.discount, e.sub_total, e.taxable, v_cgst, v_sgst, v_round, v_grand, e.net_wt,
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

-- 4. Money paid later.
CREATE FUNCTION fn_receive_due(p_user int, p_bill int, p_payments jsonb, p_note text, p_key text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE b bills; pay record; v_bal numeric; v_no text; v_id int; v_fy text := fin_year(current_date);
BEGIN
  PERFORM assert_role(p_user, ARRAY['cashier','admin']);
  SELECT * INTO b FROM bills WHERE id = p_bill FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bill not found'; END IF;
  IF b.credit_amount <= 0 THEN RAISE EXCEPTION 'Bill % has no pending amount', b.bill_no; END IF;
  v_bal := bill_balance(b.id);
  IF v_bal <= 0 THEN RAISE EXCEPTION 'Bill % is already fully paid', b.bill_no; END IF;
  SELECT * INTO pay FROM check_payments(p_payments);
  IF pay.total <= 0 THEN RAISE EXCEPTION 'Enter the amount received'; END IF;
  IF pay.total > v_bal THEN RAISE EXCEPTION 'Only Rs. % is pending on bill %. Enter that amount or less.', inr_fmt(v_bal), b.bill_no; END IF;
  IF bill_cash_total(b.id) + pay.cash >= 200000 THEN
    RAISE EXCEPTION 'Cash for this sale would reach Rs. 2,00,000 (Rs. % already taken in cash). Take the rest by UPI, card or bank transfer (Income Tax Sec 269ST).',
      inr_fmt(bill_cash_total(b.id));
  END IF;
  v_no := next_doc_no('RCP', v_fy);
  INSERT INTO due_receipts(receipt_no, fy, bill_id, customer_id, cust_name, cust_phone, amount, balance_before, balance_after, note, received_by)
  VALUES (v_no, v_fy, b.id, b.customer_id, b.cust_name, b.cust_phone, pay.total, v_bal, v_bal - pay.total, trim(coalesce(p_note, '')), p_user)
  RETURNING id INTO v_id;
  INSERT INTO due_receipt_payments(receipt_id, mode, amount, reference)
  SELECT v_id, x->>'mode', round((x->>'amount')::numeric, 2), trim(coalesce(x->>'reference', ''))
    FROM jsonb_array_elements(p_payments) WITH ORDINALITY AS t(x, o) ORDER BY o;
  UPDATE due_receipts SET seal = make_seal(receipt_seal_payload(v_id), p_key) WHERE id = v_id;
  PERFORM log_audit(p_user, 'due.receive', 'bill', b.bill_no,
    jsonb_build_object('receipt', v_no, 'amount', pay.total, 'balance_after', v_bal - pay.total, 'payments', p_payments));
  RETURN v_no;
END $$;

-- If an approved estimate goes back (sent back, revised, re-priced), any open credit request for it is cancelled.
CREATE FUNCTION trg_estimate_credit_close() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'approved' AND NEW.status NOT IN ('approved','billed') THEN
    UPDATE credit_requests SET status = 'cancelled', closed_at = now(), close_note = 'Estimate went back to ' || NEW.status
     WHERE estimate_id = NEW.id AND status IN ('pending','approved');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER estimates_credit_close AFTER UPDATE OF status ON estimates FOR EACH ROW EXECUTE FUNCTION trg_estimate_credit_close();

-- Delete-all-data now also clears credit requests and receipts.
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
    all_tables := all_tables || ARRAY['attendance','attendance_attempts','products','customers','metal_rates'];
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
