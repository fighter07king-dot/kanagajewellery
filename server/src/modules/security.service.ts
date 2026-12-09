import { config } from '../config';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuthUser } from '../common/security';

export interface SecuritySettings { lockMinutes: number; sessionIdleMinutes: number; singleSession: boolean; staffHoursFrom: string | null; staffHoursTo: string | null }

/** Owner's view of who signed in, when, from where, and live session control. */
@Injectable()
export class SecurityService {
  constructor(private readonly db: DbService) {}

  async overview(date: string, secureNow = false) {
    await this.db.query('SELECT close_stale_sessions()');
    const [counts, locked, staff] = await Promise.all([
      this.db.one(`
        SELECT (SELECT count(*)::int FROM sessions WHERE ended_at IS NULL) AS "activeNow",
               (SELECT count(*)::int FROM login_events WHERE at::date = $1 AND success AND reason = 'ok') AS "signIns",
               (SELECT count(*)::int FROM login_events WHERE at::date = $1 AND NOT success) AS "failed",
               (SELECT count(*)::int FROM sessions WHERE created_at::date = $1 AND NOT secure
                   AND ip NOT IN ('127.0.0.1', '::1')) AS "plainSignIns"`, [date]),
      this.db.query(`
        SELECT lower(e.username) AS username, count(*)::int AS fails, max(e.at) AS "lastAt"
          FROM login_events e
         WHERE NOT e.success AND e.reason IN ('bad_password','unknown_user','locked') AND e.at > now() - interval '15 minutes'
           AND e.at > coalesce((SELECT max(s.at) FROM login_events s WHERE lower(s.username) = lower(e.username) AND s.success), '-infinity')
         GROUP BY lower(e.username) HAVING count(*) >= 5`),
      this.db.query(`
        SELECT u.id, u.full_name AS name, u.role, count(*)::int AS sessions,
               min(s.created_at) AS "firstIn",
               CASE WHEN bool_or(s.ended_at IS NULL) THEN NULL ELSE max(s.ended_at) END AS "lastOut",
               round(sum(extract(epoch FROM (coalesce(s.ended_at, now()) - s.created_at))) / 60)::int AS minutes,
               bool_or(s.ended_at IS NULL) AS "activeNow"
          FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.created_at::date = $1
         GROUP BY u.id, u.full_name, u.role ORDER BY min(s.created_at)`, [date]),
    ]);
    return { ...counts, locked, staff, encryption: { thisConnection: secureNow, forceHttps: config.forceHttps } };
  }

  async sessions(date: string, userId?: number) {
    await this.db.query('SELECT close_stale_sessions()');
    return this.db.query(
      `SELECT s.id, u.full_name AS name, u.username, u.role, s.created_at AS "signedIn", s.last_seen_at AS "lastSeen",
              s.ended_at AS "signedOut", s.end_reason AS "endReason", e.full_name AS "endedBy", s.ip, s.user_agent AS "userAgent",
              round(extract(epoch FROM (coalesce(s.ended_at, now()) - s.created_at)) / 60)::int AS minutes
         FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN users e ON e.id = s.ended_by
        WHERE s.created_at::date = $1 AND ($2::int IS NULL OR s.user_id = $2)
        ORDER BY s.id DESC LIMIT 500`,
      [date, userId ?? null],
    );
  }

  attempts(date: string, failedOnly: boolean) {
    return this.db.query(
      `SELECT e.id, e.at, e.username, u.full_name AS name, e.counter, e.success, e.reason, e.ip, e.user_agent AS "userAgent", b.full_name AS "byUser"
         FROM login_events e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN users b ON b.id = e.by_user
        WHERE e.at::date = $1 AND ($2::boolean IS FALSE OR NOT e.success)
        ORDER BY e.id DESC LIMIT 500`,
      [date, failedOnly],
    );
  }

  async endSession(admin: AuthUser, id: number) {
    const s = await this.db.one<{ username: string }>(
      `UPDATE sessions s SET ended_at = now(), end_reason = 'revoked', ended_by = $2 FROM users u
        WHERE s.id = $1 AND s.ended_at IS NULL AND u.id = s.user_id RETURNING u.username`, [id, admin.id]);
    if (!s) throw new NotFoundException('This session has already ended.');
    await this.db.query(`SELECT log_audit($1, 'security.end_session', 'session', $2)`, [admin.id, `${s.username} #${id}`]);
    return { ok: true };
  }

  async unlockLogin(admin: AuthUser, username: string) {
    await this.db.query(
      `INSERT INTO login_events(username, success, reason, by_user, ip, user_agent) VALUES ($1, true, 'admin_unlock', $2, '', '')`, [username.toLowerCase(), admin.id]);
    await this.db.query(`SELECT log_audit($1, 'security.unlock', 'user', $2)`, [admin.id, username.toLowerCase()]);
    return { ok: true };
  }

  settings(): Promise<SecuritySettings | null> {
    return this.db.one(
      `SELECT lock_minutes AS "lockMinutes", session_idle_minutes AS "sessionIdleMinutes", single_session AS "singleSession",
              to_char(staff_hours_from, 'HH24:MI') AS "staffHoursFrom", to_char(staff_hours_to, 'HH24:MI') AS "staffHoursTo"
         FROM settings WHERE id = 1`);
  }

  async updateSettings(admin: AuthUser, s: SecuritySettings) {
    if ((s.staffHoursFrom && !s.staffHoursTo) || (!s.staffHoursFrom && s.staffHoursTo)) {
      throw new BadRequestException('Set both the start and end of staff working hours, or leave both empty.');
    }
    if (s.lockMinutes > s.sessionIdleMinutes) throw new BadRequestException('Screen lock time must be shorter than the automatic sign-out time.');
    await this.db.query(
      `UPDATE settings SET lock_minutes = $1, session_idle_minutes = $2, single_session = $3,
              staff_hours_from = $4::time, staff_hours_to = $5::time, updated_at = now() WHERE id = 1`,
      [s.lockMinutes, s.sessionIdleMinutes, s.singleSession, s.staffHoursFrom || null, s.staffHoursTo || null]);
    await this.db.query(`SELECT log_audit($1, 'security.settings', 'settings', 'security', $2::jsonb)`, [admin.id, JSON.stringify(s)]);
    return this.settings();
  }
}
