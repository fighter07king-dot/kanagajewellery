-- 010: attendance timings set by the owner.
--   * Shop timings (opening / closing), grace minutes, how early check-in opens, half-day hours, weekly holiday.
--   * An optional shift per employee (blank = shop timings).
--   * Each check-in stores the timing that applied that day and how many minutes late it was;
--     each check-out stores how many minutes early it was. Later changes to the timings never rewrite history.
--   * Check-in is accepted only from "opens before" minutes ahead of the start time until the closing time.

ALTER TABLE settings
  ADD COLUMN IF NOT EXISTS att_start          time     NOT NULL DEFAULT '10:00',
  ADD COLUMN IF NOT EXISTS att_end            time     NOT NULL DEFAULT '20:30',
  ADD COLUMN IF NOT EXISTS att_grace_min      int      NOT NULL DEFAULT 10  CHECK (att_grace_min BETWEEN 0 AND 180),
  ADD COLUMN IF NOT EXISTS att_open_before_min int     NOT NULL DEFAULT 60  CHECK (att_open_before_min BETWEEN 0 AND 360),
  ADD COLUMN IF NOT EXISTS att_halfday_hours  numeric(3,1) NOT NULL DEFAULT 4 CHECK (att_halfday_hours BETWEEN 0 AND 12),
  ADD COLUMN IF NOT EXISTS att_week_off       smallint[] NOT NULL DEFAULT '{}';   -- ISO weekday: 1 = Monday … 7 = Sunday
ALTER TABLE settings DROP CONSTRAINT IF EXISTS settings_att_hours_chk;
ALTER TABLE settings ADD CONSTRAINT settings_att_hours_chk CHECK (att_end > att_start AND att_week_off <@ ARRAY[1,2,3,4,5,6,7]::smallint[]);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS shift_start time,
  ADD COLUMN IF NOT EXISTS shift_end   time;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_shift_chk;
ALTER TABLE users ADD CONSTRAINT users_shift_chk CHECK ((shift_start IS NULL) = (shift_end IS NULL) AND (shift_end IS NULL OR shift_end > shift_start));

ALTER TABLE attendance
  ADD COLUMN IF NOT EXISTS sched_start time,
  ADD COLUMN IF NOT EXISTS sched_end   time,
  ADD COLUMN IF NOT EXISTS grace_min   int,
  ADD COLUMN IF NOT EXISTS late_min    int,
  ADD COLUMN IF NOT EXISTS early_min   int;

-- Check-in details (including the timing and late minutes) are written once; check-out details once.
CREATE OR REPLACE FUNCTION trg_attendance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE outcols text[] := ARRAY['check_out_at','out_lat','out_lng','out_accuracy_m','out_distance_m','out_ip','out_ua','out_manual','out_by','out_note','early_min'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Attendance records cannot be deleted'; END IF;
  IF OLD.check_out_at IS NOT NULL THEN RAISE EXCEPTION 'This attendance day is already closed'; END IF;
  IF (to_jsonb(NEW) - outcols) IS DISTINCT FROM (to_jsonb(OLD) - outcols) THEN
    RAISE EXCEPTION 'Check-in details cannot be changed';
  END IF;
  RETURN NEW;
END $$;

-- 12-hour clock text for messages, e.g. "9:05 AM".
CREATE OR REPLACE FUNCTION fmt_time12(t time) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT ltrim(to_char(('2000-01-01'::date + t)::timestamp, 'HH12:MI AM'), '0')
$$;

-- Minutes late for a check-in at local time t: counted from the start time, but only once past the grace period.
CREATE OR REPLACE FUNCTION att_late_minutes(t time, p_start time, p_grace int) RETURNS int LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN t > p_start + make_interval(mins => p_grace) THEN floor(extract(epoch FROM (t - p_start)) / 60)::int ELSE 0 END
$$;

-- Minutes early for a check-out at local time t.
CREATE OR REPLACE FUNCTION att_early_minutes(t time, p_end time) RETURNS int LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_end IS NULL THEN NULL WHEN t < p_end THEN ceil(extract(epoch FROM (p_end - t)) / 60)::int ELSE 0 END
$$;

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
  u := assert_role(p_user, ARRAY['staff','pricing','cashier']);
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

-- Owner closes a day for someone who forgot to check out (early minutes worked out the same way).
CREATE OR REPLACE FUNCTION fn_attendance_close(p_admin int, p_id bigint, p_time timestamptz, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE a attendance; u users;
BEGIN
  PERFORM assert_role(p_admin, ARRAY['admin']);
  SELECT * INTO a FROM attendance WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Attendance record not found'; END IF;
  IF a.check_out_at IS NOT NULL THEN RAISE EXCEPTION 'This day is already checked out'; END IF;
  IF length(trim(coalesce(p_note, ''))) < 3 THEN RAISE EXCEPTION 'Enter a reason'; END IF;
  IF p_time IS NULL OR p_time < a.check_in_at OR p_time > now() THEN RAISE EXCEPTION 'Check-out time must be after the check-in time and not in the future'; END IF;
  IF p_time::date <> a.day THEN RAISE EXCEPTION 'Check-out must be on the same day as the check-in'; END IF;
  UPDATE attendance SET check_out_at = p_time, out_manual = true, out_by = p_admin, out_note = trim(p_note),
         early_min = att_early_minutes(p_time::time, a.sched_end)
   WHERE id = p_id;
  SELECT * INTO u FROM users WHERE id = a.user_id;
  PERFORM log_audit(p_admin, 'attendance.close', 'attendance', u.username, jsonb_build_object('day', a.day, 'time', p_time, 'note', trim(p_note)));
END $$;
