import { BadRequestException, ForbiddenException, HttpException, Injectable, Logger, OnApplicationBootstrap, UnauthorizedException } from '@nestjs/common';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { clearSessionCookie, clientInfo, setSessionCookie } from '../common/cookies';
import { AuthUser, DUMMY_HASH, hashPassword, newSessionToken, PASSWORD_RULE, Role, setupCode, strongPassword, verifyPassword } from '../common/security';

interface UserRow { id: number; username: string; full_name: string; role: Role; active: boolean; must_change_password: boolean; password_hash: string }

const MAX_FAILS = 5;          // wrong passwords before a login is locked
const LOCK_MINUTES = 15;      // how long the lock lasts
const MAX_IP_FAILS = 20;      // wrong passwords from one computer before it is blocked
const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', pricing: 'Pricing', cashier: 'Cashier', staff: 'Attendance', inventory: 'Inventory' };

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  private readonly log = new Logger('Security');
  private code: string | null = null;
  private readonly unlockFails = new Map<number, number>();

  constructor(private readonly db: DbService) {}

  /** No staff yet: print a one-time code in the server window. Only someone at the server can create the owner login. */
  async onApplicationBootstrap() {
    await this.db.query('SELECT close_stale_sessions()');
    if (await this.needsSetup()) {
      this.code = setupCode();
      this.log.warn('==============================================================');
      this.log.warn(` FIRST-TIME SETUP CODE:  ${this.code}`);
      this.log.warn(' Open the billing app in a browser and enter this code to create the owner login.');
      this.log.warn('==============================================================');
    }
  }

  async needsSetup(): Promise<boolean> {
    const r = await this.db.one<{ v: boolean }>('SELECT NOT EXISTS (SELECT 1 FROM users) AS v');
    return !!r?.v;
  }

  async shopName(): Promise<string> {
    const r = await this.db.one<{ n: string }>('SELECT shop_name AS n FROM settings WHERE id = 1');
    return r?.n || 'Kanaga Jewellers';
  }

  private event(username: string, success: boolean, reason: string, req: any, extra: { userId?: number; counter?: string; sessionId?: number } = {}) {
    const { ip, ua } = clientInfo(req);
    return this.db.query(
      'INSERT INTO login_events(username, user_id, counter, success, reason, ip, user_agent, session_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [username.slice(0, 60), extra.userId ?? null, extra.counter ?? null, success, reason, ip, ua, extra.sessionId ?? null],
    );
  }

  private async lockState(username: string) {
    const r = await this.db.one<{ n: number; mins: number | null; secs: number | null }>(
      `SELECT count(*)::int AS n, ceil(extract(epoch FROM (max(at) + make_interval(mins => $2) - now())) / 60)::int AS mins,
              ceil(extract(epoch FROM (max(at) + make_interval(mins => $2) - now())))::int AS secs
         FROM login_events
        WHERE lower(username) = $1 AND NOT success AND reason IN ('bad_password','unknown_user','locked')
          AND at > now() - make_interval(mins => $2)
          AND at > coalesce((SELECT max(at) FROM login_events WHERE lower(username) = $1 AND success), '-infinity')`,
      [username, LOCK_MINUTES],
    );
    return { fails: r?.n ?? 0, minutes: Math.max(1, r?.mins ?? LOCK_MINUTES), seconds: Math.max(1, r?.secs ?? LOCK_MINUTES * 60), locked: (r?.n ?? 0) >= MAX_FAILS };
  }

  async setup(d: { code: string; shopName: string; name: string; username: string; password: string }, req: any, res: any) {
    if (!(await this.needsSetup())) throw new BadRequestException('Setup is already complete. Please sign in.');
    if (!this.code || d.code.trim().toUpperCase() !== this.code) {
      await this.event(d.username || 'setup', false, 'bad_setup_code', req);
      throw new UnauthorizedException('The setup code is not correct. Use the code shown in the server window.');
    }
    if (!strongPassword(d.password)) throw new BadRequestException(PASSWORD_RULE);
    const u = await this.db.one<UserRow>(
      `INSERT INTO users(username, full_name, role, password_hash, must_change_password, password_changed_at)
       SELECT $1, $2, 'admin', $3, false, now() WHERE NOT EXISTS (SELECT 1 FROM users) RETURNING *`,
      [d.username, d.name, hashPassword(d.password)],
    );
    if (!u) throw new BadRequestException('Setup is already complete. Please sign in.');
    await this.db.query('UPDATE settings SET shop_name = $1, updated_at = now() WHERE id = 1', [d.shopName]);
    await this.db.query(`SELECT log_audit($1, 'setup.owner', 'user', $2)`, [u.id, u.username]);
    this.code = null;
    this.log.log(`Owner login "${u.username}" created. Setup is complete.`);
    return this.startSession(u, 'admin', req, res);
  }

  async login(username: string, password: string, counter: Role, req: any, res: any) {
    const uname = username.trim().toLowerCase();
    const { ip } = clientInfo(req);

    const ipFails = await this.db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM login_events WHERE ip = $1 AND NOT success AND at > now() - make_interval(mins => $2)`, [ip, LOCK_MINUTES]);
    if ((ipFails?.n ?? 0) >= MAX_IP_FAILS) {
      await this.event(uname, false, 'ip_blocked', req, { counter });
      throw new HttpException({ message: `Too many failed sign-ins from this computer. Try again in ${LOCK_MINUTES} minutes.`, retryAfter: LOCK_MINUTES * 60 }, 429);
    }

    const lock = await this.lockState(uname);
    if (lock.locked) {
      await this.event(uname, false, 'locked', req, { counter });
      throw new HttpException({ message: `This login is locked after ${MAX_FAILS} wrong attempts. Try again in ${lock.minutes} minute(s), or ask the owner to unlock it.`, retryAfter: lock.seconds }, 429);
    }

    const u = await this.db.one<UserRow>('SELECT * FROM users WHERE username = $1', [uname]);
    const ok = verifyPassword(password, u?.password_hash ?? DUMMY_HASH) && !!u;
    if (!u || !ok) {
      await this.event(uname, false, u ? 'bad_password' : 'unknown_user', req, { userId: u?.id, counter });
      const left = MAX_FAILS - (lock.fails + 1);
      if (left <= 0) throw new HttpException({ message: `Username or password is incorrect. This login is now locked for ${LOCK_MINUTES} minutes.`, retryAfter: LOCK_MINUTES * 60 }, 429);
      throw new UnauthorizedException(`Username or password is incorrect.${left > 0 && left <= 2 ? ` ${left} attempt${left > 1 ? 's' : ''} left before this login is locked.` : left <= 0 ? ' This login is now locked for 15 minutes.' : ''}`);
    }
    if (!u.active) {
      await this.event(uname, false, 'disabled', req, { userId: u.id, counter });
      throw new UnauthorizedException('This account is disabled. Contact the owner.');
    }
    if (u.role !== counter) {
      await this.event(uname, false, 'wrong_counter', req, { userId: u.id, counter });
      throw new UnauthorizedException(`This account belongs to the ${ROLE_LABEL[u.role]} counter. Select “${ROLE_LABEL[u.role]}” above.`);
    }
    if (u.role === 'pricing' || u.role === 'cashier') {
      const h = await this.db.one<{ ok: boolean; f: string | null; t: string | null }>(
        `SELECT staff_hours_ok() AS ok, to_char(staff_hours_from, 'HH12:MI AM') AS f, to_char(staff_hours_to, 'HH12:MI AM') AS t FROM settings WHERE id = 1`);
      if (h && !h.ok) {
        await this.event(uname, false, 'outside_hours', req, { userId: u.id, counter });
        throw new ForbiddenException(`Staff sign-in is allowed only between ${h.f} and ${h.t}.`);
      }
    }
    return this.startSession(u, counter, req, res);
  }

  private async startSession(u: UserRow, counter: Role, req: any, res: any) {
    const { ip, ua } = clientInfo(req);
    const prev = await this.db.one<{ at: string; ip: string }>(
      'SELECT created_at AS at, ip FROM sessions WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [u.id]);
    const failed = await this.db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM login_events
        WHERE lower(username) = $1 AND NOT success AND reason IN ('bad_password','locked')
          AND at > coalesce((SELECT max(at) FROM login_events WHERE lower(username) = $1 AND success AND reason = 'ok'), now() - interval '30 days')`,
      [u.username]);
    // First sign-in from this browser + network address? Tell the person on the welcome screen.
    const seen = await this.db.one<{ any: boolean; same: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM login_events WHERE user_id = $1 AND success) AS any,
              EXISTS (SELECT 1 FROM login_events WHERE user_id = $1 AND success AND ip = $2 AND user_agent = $3) AS same`,
      [u.id, ip, ua]);
    const newDevice = !!seen?.any && !seen?.same;
    const st = await this.db.one<{ single_session: boolean; lock_minutes: number }>('SELECT single_session, lock_minutes FROM settings WHERE id = 1');
    if (st?.single_session) {
      await this.db.query(`UPDATE sessions SET ended_at = now(), end_reason = 'replaced' WHERE user_id = $1 AND ended_at IS NULL`, [u.id]);
    }
    const { token, hash } = newSessionToken();
    const s = await this.db.one<{ id: number }>(
      `INSERT INTO sessions(token_hash, user_id, expires_at, ip, user_agent, secure) VALUES ($1, $2, now() + make_interval(hours => $3), $4, $5, $6) RETURNING id`,
      [hash, u.id, config.sessionHours, ip, ua, !!req.secure]);
    await this.db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [u.id]);
    await this.event(u.username, true, 'ok', req, { userId: u.id, counter, sessionId: s!.id });
    setSessionCookie(req, res, token, config.sessionHours * 3600);
    const user: AuthUser = { id: u.id, username: u.username, name: u.full_name, role: u.role, mustChangePassword: u.must_change_password, sessionId: s!.id, lockMinutes: st?.lock_minutes ?? 10, locked: false };
    if (newDevice) await this.db.query(`SELECT log_audit($1, 'auth.new_device', 'user', $2, $3::jsonb)`, [u.id, u.username, JSON.stringify({ ip, ua: ua.slice(0, 120) })]);
    return { user, lastLogin: prev, failedSince: failed?.n ?? 0, newDevice };
  }

  /** Lock the screen on the server too, so a page refresh cannot skip the lock. */
  async lock(user: AuthUser) {
    await this.db.query('UPDATE sessions SET locked = true WHERE id = $1 AND ended_at IS NULL', [user.sessionId]);
    return { ok: true };
  }

  async logout(user: AuthUser, req: any, res: any) {
    await this.db.query(`UPDATE sessions SET ended_at = now(), end_reason = 'logout' WHERE id = $1 AND ended_at IS NULL`, [user.sessionId]);
    clearSessionCookie(req, res);
    return { ok: true };
  }

  /** Screen lock: re-enter the password to continue the same session. */
  async unlock(user: AuthUser, password: string, req: any, res: any) {
    const u = await this.db.one<UserRow>('SELECT * FROM users WHERE id = $1', [user.id]);
    if (u && verifyPassword(password, u.password_hash)) {
      this.unlockFails.delete(user.sessionId);
      await this.db.query('UPDATE sessions SET last_seen_at = now(), locked = false WHERE id = $1 AND ended_at IS NULL', [user.sessionId]);
      return { ...user, locked: false };
    }
    const n = (this.unlockFails.get(user.sessionId) ?? 0) + 1;
    this.unlockFails.set(user.sessionId, n);
    await this.event(user.username, false, 'bad_unlock', req, { userId: user.id, counter: user.role, sessionId: user.sessionId });
    if (n >= MAX_FAILS) {
      this.unlockFails.delete(user.sessionId);
      await this.db.query(`UPDATE sessions SET ended_at = now(), end_reason = 'lock_failed' WHERE id = $1 AND ended_at IS NULL`, [user.sessionId]);
      clearSessionCookie(req, res);
      throw new UnauthorizedException('Too many wrong attempts. You have been signed out.');
    }
    throw new BadRequestException(`Password is incorrect. ${MAX_FAILS - n} attempt${MAX_FAILS - n > 1 ? 's' : ''} left.`);
  }

  async changePassword(user: AuthUser, current: string, next: string) {
    const u = await this.db.one<UserRow>('SELECT * FROM users WHERE id = $1', [user.id]);
    if (!u || !verifyPassword(current, u.password_hash)) throw new BadRequestException('Current password is incorrect.');
    if (!strongPassword(next)) throw new BadRequestException(PASSWORD_RULE);
    if (current === next) throw new BadRequestException('Choose a new password that is different from the current one.');
    if (next.toLowerCase().includes(u.username.toLowerCase())) throw new BadRequestException('The password must not contain your username.');
    await this.db.query('UPDATE users SET password_hash = $2, must_change_password = false, password_changed_at = now() WHERE id = $1', [user.id, hashPassword(next)]);
    await this.db.query(`UPDATE sessions SET ended_at = now(), end_reason = 'password_change' WHERE user_id = $1 AND id <> $2 AND ended_at IS NULL`, [user.id, user.sessionId]);
    await this.db.query(`SELECT log_audit($1, 'auth.password_change', 'user', $2)`, [user.id, u.username]);
    return { ...user, mustChangePassword: false };
  }
}
