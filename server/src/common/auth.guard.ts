import { CanActivate, ExecutionContext, ForbiddenException, HttpException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DbService } from '../db/db.service';
import { readCookie, SESSION_COOKIE } from './cookies';
import { ALLOW_LOCKED, ALLOW_PENDING_PASSWORD, IS_PUBLIC, ROLES, STAFF_OK } from './decorators';
import { AuthUser, hashToken, Role } from './security';

interface SessionRow {
  sid: number; locked: boolean; expired: boolean; idle: boolean; stale: boolean; hours_ok: boolean; lock_minutes: number;
  id: number; username: string; full_name: string; role: Role; active: boolean; must_change_password: boolean;
}

const END_MESSAGES: Record<string, string> = {
  expired: 'Your sign-in has expired. Please sign in again.',
  idle: 'You were signed out after a period of no activity.',
  disabled: 'This account has been disabled. Contact the owner.',
  hours: 'Staff sign-in is closed outside working hours.',
};

/**
 * Global guard. Every request:
 *  1. Must carry the X-KJ-Request header on writes (blocks cross-site form/script submissions).
 *  2. Must have a live server-side session (HttpOnly cookie) unless the route is @Public().
 *  3. Is checked for expiry, inactivity, disabled account, working hours and role.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly db: DbService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const method = String(req.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && req.headers['x-kj-request'] !== '1') {
      throw new ForbiddenException('Request blocked for security reasons. Reload the page and try again.');
    }

    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const token = readCookie(req, SESSION_COOKIE);
    if (!token || token.length < 20 || token.length > 100) throw new UnauthorizedException('Please sign in.');

    const s = await this.db.one<SessionRow>(
      `SELECT s.id AS sid, s.locked, s.expires_at < now() AS expired,
              s.last_seen_at < now() - make_interval(mins => st.session_idle_minutes) AS idle,
              s.last_seen_at < now() - interval '60 seconds' AS stale,
              staff_hours_ok() AS hours_ok, st.lock_minutes,
              u.id, u.username, u.full_name, u.role, u.active, u.must_change_password
         FROM sessions s JOIN users u ON u.id = s.user_id CROSS JOIN settings st
        WHERE s.token_hash = $1 AND s.ended_at IS NULL`,
      [hashToken(token)],
    );
    if (!s) throw new UnauthorizedException('Your session has ended. Please sign in again.');

    // Staff hours apply to the billing counters only; attendance staff must be able to check in early or out late.
    const reason = !s.active ? 'disabled' : s.expired ? 'expired' : s.idle ? 'idle' : (s.role === 'pricing' || s.role === 'cashier') && !s.hours_ok ? 'hours' : null;
    if (reason) {
      await this.db.query(`UPDATE sessions SET ended_at = now(), end_reason = $2 WHERE id = $1 AND ended_at IS NULL`, [s.sid, reason]);
      throw new UnauthorizedException(END_MESSAGES[reason]);
    }
    if (s.stale) await this.db.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1 AND ended_at IS NULL', [s.sid]);

    const user: AuthUser = {
      id: s.id, username: s.username, name: s.full_name, role: s.role, mustChangePassword: s.must_change_password,
      sessionId: s.sid, lockMinutes: s.lock_minutes, locked: s.locked,
    };
    req.user = user;

    if (s.locked && !this.reflector.getAllAndOverride<boolean>(ALLOW_LOCKED, targets)) {
      throw new HttpException('The screen is locked. Enter your password to continue.', 423);
    }
    if (user.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_PASSWORD, targets)) {
      throw new ForbiddenException('Please change your password before continuing.');
    }
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES, targets);
    if (roles && !roles.includes(user.role)) throw new ForbiddenException('You are not allowed to do this.');
    // Attendance-only and inventory logins reach only routes that name them, even routes open to every other role.
    const narrow: Partial<Record<Role, string>> = { staff: 'This login is only for attendance.', inventory: 'This login is only for stock and tags.' };
    if (narrow[user.role] && !roles?.includes(user.role) && !this.reflector.getAllAndOverride<boolean>(STAFF_OK, targets)) {
      throw new ForbiddenException(narrow[user.role]);
    }
    return true;
  }
}
