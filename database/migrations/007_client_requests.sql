-- =====================================================================
--  Client requests (Nov 2026)
--   1. GST or Non-GST bill: the cashier chooses the bill type at payment.
--   2. Day book in grams: opening gold/silver grams and manual entries in
--      grams (goldsmith issue/receipt, repairs, expenses …).
--   3. Delete all data: needs the approval of EVERY active admin.
--   4. Attendance: a "staff" login only for attendance, with GPS location
--      at check-in and check-out, a shop geofence and an optional selfie.
-- =====================================================================

-- ---------- 4a. New login type: attendance-only staff -------------------
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','pricing','cashier','staff'));

-- ---------- 1. GST / Non-GST bills ---------------------------------------
-- Existing bills stay 'gst'. A Non-GST bill has no CGST/SGST and its own number series (NGB/26-27/0001).
ALTER TABLE bills ADD COLUMN bill_type text NOT NULL DEFAULT 'gst' CHECK (bill_type IN ('gst','non_gst'));
CREATE INDEX bills_type_date_idx ON bills(bill_type, bill_date);

-- Old bills keep the same seal (concat_ws skips the NULL); Non-GST bills also seal their type.
CREATE OR REPLACE FUNCTION bill_seal_payload(p_id int) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws('|', b.bill_no, b.bill_date, b.cust_name, b.cust_phone, coalesce(b.cust_pan, ''), b.gst_pct, b.discount,
           b.sub_total, b.taxable, b.cgst, b.sgst, b.round_off, b.grand_total, b.net_wt, b.priced_by, b.approved_by, b.cashier_id,
           (SELECT string_agg(concat_ws(',', i.line_no, i.tag, i.description, i.purity, i.huid, i.gross_wt, i.stone_wt, i.net_wt,
                                        i.rate, i.va_pct, i.making, i.stone_amount, i.amount), ';' ORDER BY i.line_no)
              FROM bill_items i WHERE i.bill_id = b.id),
           (SELECT string_agg(concat_ws(',', p.mode, p.amount, p.reference), ';' ORDER BY p.id)
              FROM bill_payments p WHERE p.bill_id = b.id),
           CASE WHEN b.bill_type = 'non_gst' THEN 'NON-GST' END)
    FROM bills b WHERE b.id = p_id
$$;

DROP FUNCTION fn_generate_bill(int, int, jsonb, text);
CREATE FUNCTION fn_generate_bill(p_user int, p_estimate_id int, p_payments jsonb, p_key text, p_bill_type text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  e estimates; v_fy text := fin_year(current_date); v_no text; v_id int;
  p jsonb; v_mode text; v_amt numeric; v_ref text; v_paid numeric := 0; v_cash numeric := 0;
  v_type text := coalesce(nullif(p_bill_type, ''), 'gst');
  v_gst numeric; v_cgst numeric; v_sgst numeric; v_round numeric; v_grand numeric;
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
  IF v_paid <> v_grand THEN
    RAISE EXCEPTION 'Payment total Rs. % does not match the % bill amount Rs. %', inr_fmt(v_paid),
      CASE WHEN v_type = 'gst' THEN 'GST' ELSE 'Non-GST' END, inr_fmt(v_grand);
  END IF;
  IF v_cash >= 200000 THEN
    RAISE EXCEPTION 'Cash of Rs. 2,00,000 or more for one bill is not allowed (Income Tax Sec 269ST)';
  END IF;
  IF v_grand >= 200000 AND e.cust_pan IS NULL THEN
    RAISE EXCEPTION 'Bill is Rs. 2 lakh or more – the customer''s PAN is needed. Send the estimate back to add it.';
  END IF;

  v_no := next_doc_no(CASE WHEN v_type = 'gst' THEN 'INV' ELSE 'NGB' END, v_fy);
  INSERT INTO bills(bill_no, fy, bill_date, estimate_id, customer_id, cust_name, cust_phone, cust_address, cust_pan,
                    gst_pct, discount, sub_total, taxable, cgst, sgst, round_off, grand_total, net_wt,
                    priced_by, approved_by, cashier_id, bill_type)
  VALUES (v_no, v_fy, current_date, e.id, e.customer_id, e.cust_name, e.cust_phone, e.cust_address, e.cust_pan,
          v_gst, e.discount, e.sub_total, e.taxable, v_cgst, v_sgst, v_round, v_grand, e.net_wt,
          coalesce(e.priced_by, e.created_by), e.decided_by, p_user, v_type)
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
    jsonb_build_object('estimate', e.est_no, 'bill_type', v_type, 'grand_total', v_grand, 'payments', p_payments));
  RETURN v_no;
END $$;

-- ---------- 2. Day book in grams -----------------------------------------
-- Opening metal in hand (grams) next to the opening cash.
ALTER TABLE cash_openings
  ADD COLUMN gold_g   numeric(12,3) NOT NULL DEFAULT 0 CHECK (gold_g >= 0),
  ADD COLUMN silver_g numeric(12,3) NOT NULL DEFAULT 0 CHECK (silver_g >= 0);

-- Manual day book entries: metal in grams and/or money, in or out.
-- Entries are never deleted; a wrong entry is cancelled with a reason (still visible, not counted).
CREATE TABLE daybook_entries (
  id            bigserial PRIMARY KEY,
  day           date NOT NULL DEFAULT current_date,
  direction     text NOT NULL CHECK (direction IN ('in','out')),
  category      text NOT NULL CHECK (length(trim(category)) BETWEEN 2 AND 40),
  description   text NOT NULL CHECK (length(trim(description)) BETWEEN 2 AND 200),
  metal         text CHECK (metal IN ('Gold','Silver')),
  purity        text NOT NULL DEFAULT '',
  grams         numeric(12,3) NOT NULL DEFAULT 0 CHECK (grams >= 0),
  amount        numeric(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  pay_mode      text CHECK (pay_mode IN ('Cash','UPI','Card','Bank transfer','Cheque')),
  reference     text NOT NULL DEFAULT '',
  created_by    int NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  cancelled_by  int REFERENCES users(id),
  cancelled_at  timestamptz,
  cancel_reason text,
  CHECK (grams > 0 OR amount > 0),
  CHECK ((metal IS NULL) = (grams = 0)),
  CHECK ((pay_mode IS NULL) = (amount = 0))
);
CREATE INDEX daybook_entries_day_idx ON daybook_entries(day, id);

CREATE FUNCTION trg_daybook_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Day book entries cannot be deleted – cancel the entry instead'; END IF;
  IF OLD.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'This day book entry is already cancelled'; END IF;
  IF (to_jsonb(NEW) - ARRAY['cancelled_by','cancelled_at','cancel_reason']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['cancelled_by','cancelled_at','cancel_reason']) THEN
    RAISE EXCEPTION 'Day book entries cannot be changed – cancel and enter again';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER daybook_entries_guard BEFORE UPDATE OR DELETE ON daybook_entries FOR EACH ROW EXECUTE FUNCTION trg_daybook_entry_guard();
CREATE TRIGGER daybook_entries_no_truncate BEFORE TRUNCATE ON daybook_entries FOR EACH STATEMENT EXECUTE FUNCTION trg_locked();

-- ---------- 4b. Attendance -----------------------------------------------
ALTER TABLE settings
  ADD COLUMN att_lat             numeric(9,6) CHECK (att_lat BETWEEN -90 AND 90),
  ADD COLUMN att_lng             numeric(9,6) CHECK (att_lng BETWEEN -180 AND 180),
  ADD COLUMN att_radius_m        int     NOT NULL DEFAULT 100 CHECK (att_radius_m BETWEEN 10 AND 5000),
  ADD COLUMN att_max_accuracy_m  int     NOT NULL DEFAULT 100 CHECK (att_max_accuracy_m BETWEEN 5 AND 2000),
  ADD COLUMN att_geofence        boolean NOT NULL DEFAULT true,
  ADD COLUMN att_selfie_required boolean NOT NULL DEFAULT false,
  ADD COLUMN att_location_label  text    NOT NULL DEFAULT '';

CREATE TABLE attendance (
  id               bigserial PRIMARY KEY,
  user_id          int  NOT NULL REFERENCES users(id),
  day              date NOT NULL,
  check_in_at      timestamptz NOT NULL DEFAULT now(),
  in_lat           numeric(9,6) NOT NULL,
  in_lng           numeric(9,6) NOT NULL,
  in_accuracy_m    numeric(8,1) NOT NULL,
  in_distance_m    numeric(10,1),
  in_selfie        bytea,
  in_ip            text NOT NULL DEFAULT '',
  in_ua            text NOT NULL DEFAULT '',
  check_out_at     timestamptz,
  out_lat          numeric(9,6),
  out_lng          numeric(9,6),
  out_accuracy_m   numeric(8,1),
  out_distance_m   numeric(10,1),
  out_ip           text,
  out_ua           text,
  out_manual       boolean NOT NULL DEFAULT false,   -- closed by the owner (forgot to check out)
  out_by           int REFERENCES users(id),
  out_note         text,
  UNIQUE (user_id, day),
  CHECK (check_out_at IS NULL OR check_out_at >= check_in_at)
);
CREATE INDEX attendance_day_idx ON attendance(day);

-- Check-in is written once; check-out is written once. Nothing can be deleted or rewritten.
CREATE FUNCTION trg_attendance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE outcols text[] := ARRAY['check_out_at','out_lat','out_lng','out_accuracy_m','out_distance_m','out_ip','out_ua','out_manual','out_by','out_note'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Attendance records cannot be deleted'; END IF;
  IF OLD.check_out_at IS NOT NULL THEN RAISE EXCEPTION 'This attendance day is already closed'; END IF;
  IF (to_jsonb(NEW) - outcols) IS DISTINCT FROM (to_jsonb(OLD) - outcols) THEN
    RAISE EXCEPTION 'Check-in details cannot be changed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER attendance_guard BEFORE UPDATE OR DELETE ON attendance FOR EACH ROW EXECUTE FUNCTION trg_attendance_guard();
CREATE TRIGGER attendance_no_truncate BEFORE TRUNCATE ON attendance FOR EACH STATEMENT EXECUTE FUNCTION trg_locked();

-- Every refused attempt (outside the shop, weak GPS, old position, no selfie …) so the owner can see it.
CREATE TABLE attendance_attempts (
  id           bigserial PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  user_id      int NOT NULL REFERENCES users(id),
  action       text NOT NULL CHECK (action IN ('in','out')),
  reason       text NOT NULL,
  lat          numeric(9,6),
  lng          numeric(9,6),
  accuracy_m   numeric(8,1),
  distance_m   numeric(10,1),
  ip           text NOT NULL DEFAULT '',
  user_agent   text NOT NULL DEFAULT ''
);
CREATE INDEX attendance_attempts_at_idx ON attendance_attempts(at DESC);
CREATE TRIGGER attendance_attempts_locked      BEFORE UPDATE OR DELETE ON attendance_attempts FOR EACH ROW EXECUTE FUNCTION trg_locked();
CREATE TRIGGER attendance_attempts_no_truncate BEFORE TRUNCATE ON attendance_attempts FOR EACH STATEMENT EXECUTE FUNCTION trg_locked();

-- Great-circle distance in metres.
CREATE FUNCTION geo_distance_m(lat1 numeric, lng1 numeric, lat2 numeric, lng2 numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT round((2 * 6371008.8 * asin(least(1, sqrt(
           power(sin(radians((lat2 - lat1)::float8) / 2), 2) +
           cos(radians(lat1::float8)) * cos(radians(lat2::float8)) * power(sin(radians((lng2 - lng1)::float8) / 2), 2)))))::numeric, 1)
$$;

-- Validates a GPS fix against the shop settings. Returns the distance (NULL when no shop location is set
-- and the geofence is off). Raises a staff-readable message when the punch must be refused.
CREATE FUNCTION fn_attendance_check(p_lat numeric, p_lng numeric, p_acc numeric, p_age_ms numeric, OUT distance numeric, OUT refusal text)
LANGUAGE plpgsql STABLE AS $$
DECLARE s settings;
BEGIN
  SELECT * INTO s FROM settings WHERE id = 1;
  distance := NULL; refusal := NULL;
  IF p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 OR (p_lat = 0 AND p_lng = 0) THEN
    refusal := 'Location not received. Turn on location (GPS) and allow it for this app.'; RETURN;
  END IF;
  IF p_age_ms IS NULL OR p_age_ms > 120000 OR p_age_ms < -120000 THEN
    refusal := 'The location is old. Wait for a fresh GPS reading and try again.'; RETURN;
  END IF;
  IF p_acc IS NULL OR p_acc <= 0 OR p_acc > s.att_max_accuracy_m THEN
    refusal := format('GPS is not accurate enough (±%s m, needs ±%s m or better). Step near a window or outside and try again.',
                      coalesce(round(p_acc)::text, '?'), s.att_max_accuracy_m);
    RETURN;
  END IF;
  IF s.att_lat IS NOT NULL AND s.att_lng IS NOT NULL THEN
    distance := geo_distance_m(s.att_lat, s.att_lng, p_lat, p_lng);
  END IF;
  IF s.att_geofence THEN
    IF distance IS NULL THEN
      refusal := 'The owner has not set the shop location yet. Attendance cannot be marked.'; RETURN;
    END IF;
    -- Strict: the reported position itself must be inside the circle (weak readings were refused above).
    IF distance > s.att_radius_m THEN
      refusal := format('You are %s m away from %s. Attendance can be marked only inside the shop (within %s m).',
                        round(distance), coalesce(nullif(s.att_location_label, ''), 'the shop'), s.att_radius_m);
      RETURN;
    END IF;
  END IF;
END $$;

CREATE FUNCTION fn_attendance_punch(p_user int, p_action text, p jsonb, p_selfie bytea, p_ip text, p_ua text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  u users; s settings; a attendance; chk record;
  v_lat numeric := round(nullif(p->>'lat', '')::numeric, 6);
  v_lng numeric := round(nullif(p->>'lng', '')::numeric, 6);
  v_acc numeric := round(nullif(p->>'accuracy', '')::numeric, 1);
  v_age numeric := nullif(p->>'ageMs', '')::numeric;
BEGIN
  u := assert_role(p_user, ARRAY['staff','pricing','cashier']);
  SELECT * INTO s FROM settings WHERE id = 1;
  IF p_action NOT IN ('in','out') THEN RAISE EXCEPTION 'Unknown attendance action'; END IF;

  SELECT * INTO chk FROM fn_attendance_check(v_lat, v_lng, v_acc, v_age);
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
      chk.refusal := CASE WHEN a.check_out_at IS NULL THEN format('You already checked in today at %s.', to_char(a.check_in_at, 'HH12:MI AM'))
                          ELSE 'You already checked in and out today.' END;
    ELSIF p_action = 'out' AND NOT FOUND THEN
      chk.refusal := 'You have not checked in today.';
    ELSIF p_action = 'out' AND a.check_out_at IS NOT NULL THEN
      chk.refusal := format('You already checked out today at %s.', to_char(a.check_out_at, 'HH12:MI AM'));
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
    INSERT INTO attendance(user_id, day, in_lat, in_lng, in_accuracy_m, in_distance_m, in_selfie, in_ip, in_ua)
    VALUES (p_user, current_date, v_lat, v_lng, v_acc, chk.distance, p_selfie, coalesce(p_ip, ''), left(coalesce(p_ua, ''), 300))
    RETURNING * INTO a;
    PERFORM log_audit(p_user, 'attendance.in', 'attendance', u.username, jsonb_build_object('distance_m', chk.distance, 'accuracy_m', v_acc));
  ELSE
    UPDATE attendance SET check_out_at = now(), out_lat = v_lat, out_lng = v_lng, out_accuracy_m = v_acc, out_distance_m = chk.distance,
           out_ip = coalesce(p_ip, ''), out_ua = left(coalesce(p_ua, ''), 300)
     WHERE id = a.id RETURNING * INTO a;
    PERFORM log_audit(p_user, 'attendance.out', 'attendance', u.username, jsonb_build_object('distance_m', chk.distance, 'accuracy_m', v_acc));
  END IF;
  RETURN jsonb_build_object('ok', true, 'distance', chk.distance, 'checkInAt', a.check_in_at, 'checkOutAt', a.check_out_at);
END $$;

-- Owner closes a day for someone who forgot to check out.
CREATE FUNCTION fn_attendance_close(p_admin int, p_id bigint, p_time timestamptz, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE a attendance; u users;
BEGIN
  PERFORM assert_role(p_admin, ARRAY['admin']);
  SELECT * INTO a FROM attendance WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Attendance record not found'; END IF;
  IF a.check_out_at IS NOT NULL THEN RAISE EXCEPTION 'This day is already checked out'; END IF;
  IF length(trim(coalesce(p_note, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason'; END IF;
  IF p_time IS NULL OR p_time < a.check_in_at OR p_time > now() THEN RAISE EXCEPTION 'Check-out time must be after the check-in time and not in the future'; END IF;
  UPDATE attendance SET check_out_at = p_time, out_manual = true, out_by = p_admin, out_note = trim(p_note) WHERE id = p_id;
  SELECT * INTO u FROM users WHERE id = a.user_id;
  PERFORM log_audit(p_admin, 'attendance.close', 'attendance', u.username, jsonb_build_object('day', a.day, 'time', p_time, 'note', trim(p_note)));
END $$;

-- ---------- 3. Delete all data (every active admin must approve) ---------
CREATE TABLE data_wipe_requests (
  id              serial PRIMARY KEY,
  scope           text NOT NULL CHECK (scope IN ('transactions','everything')),
  reset_numbering boolean NOT NULL DEFAULT false,
  reason          text NOT NULL CHECK (length(trim(reason)) >= 5),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','executed','rejected','cancelled')),
  requested_by    int NOT NULL REFERENCES users(id),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  closed_by       int REFERENCES users(id),
  closed_at       timestamptz,
  close_note      text,
  summary         jsonb
);
CREATE UNIQUE INDEX data_wipe_one_open ON data_wipe_requests((true)) WHERE status IN ('pending','approved');

CREATE TABLE data_wipe_votes (
  request_id  int NOT NULL REFERENCES data_wipe_requests(id),
  admin_id    int NOT NULL REFERENCES users(id),
  approve     boolean NOT NULL,
  note        text,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, admin_id)
);
CREATE TRIGGER data_wipe_votes_locked BEFORE UPDATE OR DELETE ON data_wipe_votes FOR EACH ROW EXECUTE FUNCTION trg_locked();

-- Admins whose approval is still missing (every ACTIVE admin must approve).
CREATE FUNCTION wipe_missing_admins(p_id int) RETURNS int[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(u.id ORDER BY u.id), '{}') FROM users u
   WHERE u.role = 'admin' AND u.active
     AND NOT EXISTS (SELECT 1 FROM data_wipe_votes v WHERE v.request_id = p_id AND v.admin_id = u.id AND v.approve)
$$;

CREATE FUNCTION fn_wipe_request(p_admin int, p_scope text, p_reset boolean, p_reason text) RETURNS int LANGUAGE plpgsql AS $$
DECLARE v_id int;
BEGIN
  PERFORM assert_role(p_admin, ARRAY['admin']);
  UPDATE data_wipe_requests SET status = 'cancelled', closed_at = now(), close_note = 'Expired'
   WHERE status IN ('pending','approved') AND expires_at < now();
  IF EXISTS (SELECT 1 FROM data_wipe_requests WHERE status IN ('pending','approved')) THEN
    RAISE EXCEPTION 'A delete request is already open. Approve, reject or cancel it first.';
  END IF;
  IF p_scope NOT IN ('transactions','everything') THEN RAISE EXCEPTION 'Choose what to delete'; END IF;
  IF length(trim(coalesce(p_reason, ''))) < 5 THEN RAISE EXCEPTION 'Enter the reason for deleting the data'; END IF;
  INSERT INTO data_wipe_requests(scope, reset_numbering, reason, requested_by) VALUES (p_scope, coalesce(p_reset, false), trim(p_reason), p_admin)
  RETURNING id INTO v_id;
  -- The person asking approves their own request.
  INSERT INTO data_wipe_votes(request_id, admin_id, approve, note) VALUES (v_id, p_admin, true, 'Requested');
  IF cardinality(wipe_missing_admins(v_id)) = 0 THEN UPDATE data_wipe_requests SET status = 'approved' WHERE id = v_id; END IF;
  PERFORM log_audit(p_admin, 'data.wipe_request', 'data', v_id::text, jsonb_build_object('scope', p_scope, 'reset_numbering', p_reset, 'reason', trim(p_reason)));
  RETURN v_id;
END $$;

CREATE FUNCTION fn_wipe_vote(p_admin int, p_id int, p_approve boolean, p_note text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r data_wipe_requests;
BEGIN
  PERFORM assert_role(p_admin, ARRAY['admin']);
  SELECT * INTO r FROM data_wipe_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found'; END IF;
  IF r.status NOT IN ('pending','approved') THEN RAISE EXCEPTION 'This request is already %', r.status; END IF;
  IF r.expires_at < now() THEN
    UPDATE data_wipe_requests SET status = 'cancelled', closed_at = now(), close_note = 'Expired' WHERE id = p_id;
    RAISE EXCEPTION 'This request has expired. Make a new request.';
  END IF;
  IF EXISTS (SELECT 1 FROM data_wipe_votes WHERE request_id = p_id AND admin_id = p_admin) THEN
    RAISE EXCEPTION 'You have already answered this request';
  END IF;
  INSERT INTO data_wipe_votes(request_id, admin_id, approve, note) VALUES (p_id, p_admin, p_approve, nullif(trim(coalesce(p_note, '')), ''));
  IF NOT p_approve THEN
    UPDATE data_wipe_requests SET status = 'rejected', closed_by = p_admin, closed_at = now(), close_note = nullif(trim(coalesce(p_note, '')), '') WHERE id = p_id;
    PERFORM log_audit(p_admin, 'data.wipe_reject', 'data', p_id::text, jsonb_build_object('note', p_note));
    RETURN 'rejected';
  END IF;
  PERFORM log_audit(p_admin, 'data.wipe_approve', 'data', p_id::text, NULL);
  IF cardinality(wipe_missing_admins(p_id)) = 0 THEN
    UPDATE data_wipe_requests SET status = 'approved' WHERE id = p_id;
    RETURN 'approved';
  END IF;
  RETURN 'pending';
END $$;

CREATE FUNCTION fn_wipe_cancel(p_admin int, p_id int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r data_wipe_requests;
BEGIN
  PERFORM assert_role(p_admin, ARRAY['admin']);
  SELECT * INTO r FROM data_wipe_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status NOT IN ('pending','approved') THEN RAISE EXCEPTION 'This request is not open'; END IF;
  UPDATE data_wipe_requests SET status = 'cancelled', closed_by = p_admin, closed_at = now(), close_note = 'Cancelled' WHERE id = p_id;
  PERFORM log_audit(p_admin, 'data.wipe_cancel', 'data', p_id::text, NULL);
END $$;

-- Runs as the table owner (SECURITY DEFINER) because the record locks must be lifted for a moment.
-- Users, settings, the sign-in history and the audit log are always kept.
CREATE FUNCTION fn_wipe_execute(p_admin int, p_id int) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r data_wipe_requests; t text; n bigint; counts jsonb := '{}';
  locked_tables text[] := ARRAY['bill_payments','bill_items','bills','voucher_items','vouchers','old_gold_quote_items','old_gold_quotes',
                                'daybook_entries','attendance','attendance_attempts'];
  sales_tables text[] := ARRAY['bill_payments','bill_items','bills','estimate_items','estimates','voucher_items','vouchers',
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
