import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuthUser } from '../common/security';
import { clientInfo } from '../common/cookies';
import { csvRow, dateTime } from '../common/format';
import { imageBytes } from './oldgold.service';

export interface AttendanceSettings {
  lat: number | null; lng: number | null; radiusM: number; maxAccuracyM: number; geofence: boolean; selfieRequired: boolean; label: string;
  /** Shop timings, 'HH:MM' 24-hour. */
  start: string; end: string; graceMin: number; openBeforeMin: number; halfDayHours: number;
  /** Weekly holiday, ISO weekday numbers: 1 = Monday … 7 = Sunday. */
  weekOff: number[];
}

const SETTINGS_SQL = `
  SELECT att_lat AS lat, att_lng AS lng, att_radius_m AS "radiusM", att_max_accuracy_m AS "maxAccuracyM", att_geofence AS geofence,
         att_selfie_required AS "selfieRequired", att_location_label AS label,
         to_char(att_start, 'HH24:MI') AS start, to_char(att_end, 'HH24:MI') AS "end", att_grace_min AS "graceMin",
         att_open_before_min AS "openBeforeMin", att_halfday_hours AS "halfDayHours", att_week_off::int[] AS "weekOff"
    FROM settings WHERE id = 1`;

const RECORD = `
  a.id, a.day, a.check_in_at AS "checkInAt", a.in_lat AS "inLat", a.in_lng AS "inLng", a.in_accuracy_m AS "inAccuracy", a.in_distance_m AS "inDistance",
  a.in_selfie IS NOT NULL AS "hasSelfie", a.in_ip AS "inIp", a.in_ua AS "inUa",
  a.check_out_at AS "checkOutAt", a.out_lat AS "outLat", a.out_lng AS "outLng", a.out_accuracy_m AS "outAccuracy", a.out_distance_m AS "outDistance",
  a.out_manual AS "outManual", a.out_note AS "outNote", ob.full_name AS "outBy",
  to_char(a.sched_start, 'HH24:MI') AS "schedStart", to_char(a.sched_end, 'HH24:MI') AS "schedEnd", a.late_min AS "lateMin", a.early_min AS "earlyMin",
  round(extract(epoch FROM (coalesce(a.check_out_at, CASE WHEN a.day = current_date THEN now() END) - a.check_in_at)) / 60)::int AS minutes`;

/** GPS attendance: check-in / check-out inside the shop's circle, optional selfie, every refusal recorded. */
@Injectable()
export class AttendanceService {
  constructor(private readonly db: DbService) {}

  settings() { return this.db.one<AttendanceSettings>(SETTINGS_SQL); }

  async updateSettings(admin: AuthUser, input: Partial<AttendanceSettings>) {
    // Fields left out keep their saved values (older screens send only the location rules).
    const s = { ...(await this.settings())!, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) } as AttendanceSettings;
    if ((s.lat == null) !== (s.lng == null)) throw new BadRequestException('Enter both latitude and longitude, or clear both.');
    if (s.geofence && s.lat == null) throw new BadRequestException('Set the shop location first, or turn off “Only inside the shop”.');
    if (s.end <= s.start) throw new BadRequestException('Closing time must be after the opening time.');
    if (s.weekOff.length > 6) throw new BadRequestException('Keep at least one working day in the week.');
    await this.db.query(
      `UPDATE settings SET att_lat = $1, att_lng = $2, att_radius_m = $3, att_max_accuracy_m = $4, att_geofence = $5, att_selfie_required = $6,
              att_location_label = $7, att_start = $8::time, att_end = $9::time, att_grace_min = $10, att_open_before_min = $11,
              att_halfday_hours = $12, att_week_off = $13::smallint[], updated_at = now() WHERE id = 1`,
      [s.lat, s.lng, s.radiusM, s.maxAccuracyM, s.geofence, s.selfieRequired, s.label.trim(),
        s.start, s.end, s.graceMin, s.openBeforeMin, s.halfDayHours, [...new Set(s.weekOff)].sort()]);
    await this.db.query(`SELECT log_audit($1, 'attendance.settings', 'settings', 'attendance', $2::jsonb)`, [admin.id, JSON.stringify(s)]);
    return this.settings();
  }

  /** What the employee's screen needs: today's status, the rules, and their last 31 days. */
  async me(user: AuthUser) {
    const [s, today, history, now] = await Promise.all([
      this.settings(),
      this.db.one(`SELECT ${RECORD} FROM attendance a LEFT JOIN users ob ON ob.id = a.out_by WHERE a.user_id = $1 AND a.day = current_date`, [user.id]),
      this.db.query(`SELECT ${RECORD} FROM attendance a LEFT JOIN users ob ON ob.id = a.out_by WHERE a.user_id = $1 AND a.day > current_date - 31 ORDER BY a.day DESC`, [user.id]),
      this.db.one<{ now: string; today: string; clock: string; dow: number; start: string; end: string; opens: string; custom: boolean }>(
        `SELECT now() AS now, current_date AS today, to_char(localtime, 'HH24:MI') AS clock, extract(isodow FROM current_date)::int AS dow,
                to_char(coalesce(u.shift_start, s.att_start), 'HH24:MI') AS start, to_char(coalesce(u.shift_end, s.att_end), 'HH24:MI') AS "end",
                to_char(CASE WHEN coalesce(u.shift_start, s.att_start) - make_interval(mins => s.att_open_before_min) > coalesce(u.shift_start, s.att_start)
                             THEN '00:00'::time ELSE coalesce(u.shift_start, s.att_start) - make_interval(mins => s.att_open_before_min) END, 'HH24:MI') AS opens,
                u.shift_start IS NOT NULL AS custom
           FROM users u, settings s WHERE u.id = $1 AND s.id = 1`, [user.id]),
    ]);
    return {
      rules: { selfieRequired: s!.selfieRequired, geofence: s!.geofence, radiusM: s!.radiusM, maxAccuracyM: s!.maxAccuracyM, locationSet: s!.lat != null, label: s!.label },
      timing: { start: now!.start, end: now!.end, opensAt: now!.opens, graceMin: s!.graceMin, customShift: now!.custom, weekOff: s!.weekOff, todayOff: s!.weekOff.includes(now!.dow) },
      today, history, serverTime: now!.now, date: now!.today, clock: now!.clock,
    };
  }

  async punch(user: AuthUser, action: 'in' | 'out', d: { lat: number; lng: number; accuracy: number; ageMs: number; selfie?: string | null }, req: any) {
    const selfie = action === 'in' ? imageBytes(d.selfie, 'selfie', 700_000) : null;
    const { ip, ua } = clientInfo(req);
    const r = await this.db.one<{ res: { ok: boolean; message?: string; distance: number | null } }>(
      'SELECT fn_attendance_punch($1, $2, $3::jsonb, $4, $5, $6) AS res',
      [user.id, action, JSON.stringify({ lat: d.lat, lng: d.lng, accuracy: d.accuracy, ageMs: d.ageMs }), selfie, ip, ua]);
    if (!r!.res.ok) throw new BadRequestException(r!.res.message || 'Attendance was not marked.');
    return { ...(await this.me(user)), distance: r!.res.distance };
  }

  /** Expected timing for every employee (their own shift, or the shop timings). */
  private shiftSql() {
    return `to_char(coalesce(u.shift_start, st.att_start), 'HH24:MI') AS "shiftStart", to_char(coalesce(u.shift_end, st.att_end), 'HH24:MI') AS "shiftEnd",
            u.shift_start IS NOT NULL AS "customShift"`;
  }

  // ---------- Owner ----------
  async day(date: string) {
    const [people, attempts, s] = await Promise.all([
      this.db.query(
        `SELECT u.id AS "userId", u.full_name AS name, u.username, u.role, u.active, u.designation, u.mobile, ${this.shiftSql()}, ${RECORD}
           FROM users u CROSS JOIN settings st LEFT JOIN attendance a ON a.user_id = u.id AND a.day = $1 LEFT JOIN users ob ON ob.id = a.out_by
          WHERE st.id = 1 AND u.role <> 'admin' AND (u.active OR a.id IS NOT NULL) AND (u.created_at::date <= $1 OR a.id IS NOT NULL)
          ORDER BY (a.id IS NULL), a.check_in_at, u.full_name`, [date]),
      this.db.query(
        `SELECT t.id, t.at, u.full_name AS name, t.action, t.reason, t.distance_m AS distance, t.accuracy_m AS accuracy, t.lat, t.lng, t.ip
           FROM attendance_attempts t JOIN users u ON u.id = t.user_id WHERE t.at::date = $1 ORDER BY t.id DESC LIMIT 300`, [date]),
      this.settings(),
    ]);
    const info = await this.db.one<{ today: string; clock: string; dow: number }>(
      `SELECT current_date AS today, to_char(localtime, 'HH24:MI') AS clock, extract(isodow FROM $1::date)::int AS dow`, [date]);
    const present = people.filter((p) => p.id);
    const weekOff = s!.weekOff.includes(info!.dow);
    // Today, someone whose shift has not started (plus grace) is "not in yet", not absent.
    const graceEnd = (start: string) => { const [h, m] = start.split(':').map(Number); const t = h * 60 + m + s!.graceMin; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
    const waiting = date === info!.today ? people.filter((p) => !p.id && info!.clock < graceEnd(p.shiftStart)).length : 0;
    return {
      date, people, attempts, settings: s, today: info!.today, clock: info!.clock, weekOff,
      counts: {
        staff: people.length, present: present.length, inShop: present.filter((p) => !p.checkOutAt).length, refused: attempts.length,
        late: present.filter((p) => p.lateMin > 0).length, waiting,
        absent: weekOff ? 0 : Math.max(0, people.length - present.length - waiting),
      },
    };
  }

  async month(month: string) {
    const from = `${month}-01`;
    const rows = await this.db.query(
      `WITH st AS (SELECT * FROM settings WHERE id = 1),
            cal AS (SELECT d::date AS day, extract(isodow FROM d)::smallint = ANY (st.att_week_off) AS off
                      FROM st, generate_series($1::date, least(($1::date + interval '1 month' - interval '1 day')::date, current_date), interval '1 day') d)
       SELECT u.id, u.full_name AS name, u.role, u.active, u.designation,
              to_char(coalesce(u.shift_start, (SELECT att_start FROM st)), 'HH24:MI') AS "shiftStart",
              to_char(coalesce(u.shift_end, (SELECT att_end FROM st)), 'HH24:MI') AS "shiftEnd",
              count(a.id)::int AS days,
              count(a.id) FILTER (WHERE a.late_min > 0)::int AS "lateDays",
              coalesce(sum(a.late_min) FILTER (WHERE a.late_min > 0), 0)::int AS "lateMinutes",
              count(a.id) FILTER (WHERE a.early_min > 0)::int AS "earlyDays",
              count(a.id) FILTER (WHERE a.check_out_at IS NOT NULL
                AND extract(epoch FROM (a.check_out_at - a.check_in_at)) < (SELECT att_halfday_hours FROM st) * 3600)::int AS "halfDays",
              (SELECT count(*)::int FROM cal WHERE cal.day >= u.created_at::date AND NOT cal.off) AS "workingDays",
              coalesce(round(sum(extract(epoch FROM (a.check_out_at - a.check_in_at))) / 3600, 1), 0) AS hours,
              count(a.id) FILTER (WHERE a.check_out_at IS NULL AND a.day < current_date)::int AS "noCheckout",
              count(a.id) FILTER (WHERE a.out_manual)::int AS "closedByOwner",
              min(to_char(a.check_in_at, 'HH24:MI')) AS "earliestIn", max(to_char(a.check_in_at, 'HH24:MI')) AS "latestIn",
              (SELECT count(*)::int FROM attendance_attempts t WHERE t.user_id = u.id AND t.at >= $1::date AND t.at < ($1::date + interval '1 month')) AS refused,
              coalesce(json_agg(json_build_object('day', a.day, 'in', to_char(a.check_in_at, 'HH24:MI'), 'out', to_char(a.check_out_at, 'HH24:MI'), 'late', a.late_min)
                ORDER BY a.day) FILTER (WHERE a.id IS NOT NULL), '[]') AS days_list
         FROM users u LEFT JOIN attendance a ON a.user_id = u.id AND a.day >= $1::date AND a.day < ($1::date + interval '1 month')
        WHERE u.role <> 'admin' AND (u.active OR a.id IS NOT NULL)
        GROUP BY u.id ORDER BY u.full_name`, [from]);
    const info = await this.db.one<{ days: number; last: string }>(
      `SELECT extract(day FROM ($1::date + interval '1 month' - interval '1 day'))::int AS days, ($1::date + interval '1 month' - interval '1 day')::date AS last`, [from]);
    const s = await this.settings();
    return {
      month, daysInMonth: info!.days, weekOff: s!.weekOff,
      rows: rows.map(({ days_list, ...r }) => ({ ...r, absent: Math.max(0, r.workingDays - r.days), list: days_list })),
    };
  }

  async selfie(id: number) {
    const r = await this.db.one<{ img: string | null }>(`SELECT encode(in_selfie, 'base64') AS img FROM attendance WHERE id = $1`, [id]);
    if (!r || !r.img) throw new NotFoundException('No selfie for this day.');
    return { image: `data:image/jpeg;base64,${r.img}` };
  }

  async close(admin: AuthUser, id: number, time: string, note: string) {
    await this.db.query('SELECT fn_attendance_close($1, $2, $3::timestamptz, $4)', [admin.id, id, time, note]);
    return { ok: true };
  }

  async csv(from: string, to: string) {
    const r = await this.db.query(
      `SELECT a.day, u.full_name, u.username, u.role, u.designation, a.check_in_at, a.in_distance_m, a.in_accuracy_m, a.in_lat, a.in_lng, a.in_selfie IS NOT NULL AS selfie,
              a.check_out_at, a.out_distance_m, a.out_accuracy_m, a.out_lat, a.out_lng, a.out_manual, a.out_note,
              to_char(a.sched_start, 'HH24:MI') || '–' || to_char(a.sched_end, 'HH24:MI') AS timing, a.late_min, a.early_min,
              round(extract(epoch FROM (a.check_out_at - a.check_in_at)) / 3600, 2) AS hours
         FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.day BETWEEN $1 AND $2 ORDER BY a.day, u.full_name`, [from, to]);
    const rows = [csvRow(['Date', 'Name', 'Username', 'Login', 'Designation', 'Timing', 'Check in', 'Late (min)', 'Check out', 'Early leave (min)', 'In distance (m)', 'In GPS accuracy (m)', 'In latitude', 'In longitude', 'Selfie',
      'Out distance (m)', 'Out GPS accuracy (m)', 'Out latitude', 'Out longitude', 'Hours', 'Note']),
      ...r.map((x) => csvRow([x.day, x.full_name, x.username, x.role, x.designation, x.timing || '', dateTime(x.check_in_at).slice(11), x.late_min ?? '',
        x.check_out_at ? dateTime(x.check_out_at).slice(11) : '', x.early_min ?? '', x.in_distance_m, x.in_accuracy_m, x.in_lat, x.in_lng, x.selfie ? 'Yes' : 'No',
        x.out_distance_m, x.out_accuracy_m, x.out_lat, x.out_lng, x.hours,
        x.out_manual ? `Check-out entered by owner: ${x.out_note || ''}` : '']))];
    return { name: `attendance-${from}-to-${to}.csv`, data: '﻿' + rows.join('\r\n') };
  }
}
