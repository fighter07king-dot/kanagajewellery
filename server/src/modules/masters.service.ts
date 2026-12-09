import { randomInt } from 'crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuthUser, hashPassword, Role } from '../common/security';

@Injectable()
export class MastersService {
  constructor(private readonly db: DbService) {}

  private audit(user: AuthUser, action: string, entity: string, ref: string, detail?: unknown) {
    return this.db.query('SELECT log_audit($1,$2,$3,$4,$5::jsonb)', [user.id, action, entity, ref, detail ? JSON.stringify(detail) : null]);
  }

  // ---------- Meta: everything a screen needs at start ----------
  async meta() {
    const [purities, oldPurities, settings, rates, today] = await Promise.all([
      this.db.query('SELECT code, label, metal FROM purities ORDER BY sort'),
      this.db.query('SELECT code, label, metal, touch FROM old_purities ORDER BY sort'),
      this.settings(),
      this.currentRates(),
      this.db.one<{ d: string }>('SELECT current_date AS d'),
    ]);
    return { purities, oldPurities, settings, rates, today: today!.d };
  }

  // ---------- Settings ----------
  settings() {
    return this.db.one(`SELECT shop_name AS "shopName", address, phone, gstin, gst_pct AS "gstPct", terms, updated_at AS "updatedAt",
                               approve_nongst_discount AS "approveNonGstDiscount", approve_discount AS "approveDiscount",
                               approve_tag_charges AS "approveTagCharges" FROM settings WHERE id = 1`);
  }

  async updateSettings(user: AuthUser, s: { shopName: string; address: string; phone: string; gstin: string; gstPct: number; terms: string }) {
    await this.db.query(
      'UPDATE settings SET shop_name=$1, address=$2, phone=$3, gstin=$4, gst_pct=$5, terms=$6, updated_at=now() WHERE id=1',
      [s.shopName, s.address, s.phone, s.gstin, s.gstPct, s.terms],
    );
    await this.audit(user, 'settings.update', 'settings', 'shop', s);
    return this.settings();
  }

  /** Owner's switches: does a pricing employee's discount, or lower charges than the tag, need the owner's approval? */
  async updateApprovals(user: AuthUser, s: { approveNonGstDiscount: boolean; approveDiscount: boolean; approveTagCharges?: boolean }) {
    await this.db.query('UPDATE settings SET approve_nongst_discount = $1, approve_discount = $2, approve_tag_charges = coalesce($3, approve_tag_charges), updated_at = now() WHERE id = 1',
      [s.approveNonGstDiscount, s.approveDiscount, s.approveTagCharges ?? null]);
    await this.audit(user, 'settings.approvals', 'settings', 'approvals', s);
    return this.settings();
  }

  // ---------- Rates ----------
  currentRates() {
    return this.db.one(
      `SELECT r.id, r.g24, r.g22, r.g18, r.s999, r.s925, r.old_g24 AS "oldG24", r.old_silver AS "oldSilver",
              r.set_at AS "setAt", u.full_name AS "setBy", (r.set_at AT TIME ZONE current_setting('TimeZone'))::date = current_date AS "isToday"
         FROM metal_rates r LEFT JOIN users u ON u.id = r.set_by ORDER BY r.id DESC LIMIT 1`,
    );
  }

  rateHistory() {
    return this.db.query(
      `SELECT r.id, r.g24, r.g22, r.g18, r.s999, r.s925, r.old_g24 AS "oldG24", r.old_silver AS "oldSilver", r.set_at AS "setAt", u.full_name AS "setBy"
         FROM metal_rates r LEFT JOIN users u ON u.id = r.set_by ORDER BY r.id DESC LIMIT 60`,
    );
  }

  async setRates(user: AuthUser, r: { g24: number; g22: number; g18: number; s999: number; s925: number; oldG24: number; oldSilver: number }) {
    if (r.g22 > r.g24 || r.g18 > r.g22) throw new BadRequestException('Check the rates: 24K must be highest, then 22K, then 18K.');
    if (r.s925 > r.s999) throw new BadRequestException('Check the rates: Silver 999 must be higher than Silver 925.');
    await this.db.query(
      'INSERT INTO metal_rates(g24,g22,g18,s999,s925,old_g24,old_silver,set_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [r.g24, r.g22, r.g18, r.s999, r.s925, r.oldG24, r.oldSilver, user.id],
    );
    await this.audit(user, 'rates.set', 'rates', 'board', r);
    return this.currentRates();
  }

  // ---------- Users ----------
  users() {
    return this.db.query(
      `SELECT id, username, full_name AS "name", role, active, mobile, designation,
              to_char(shift_start, 'HH24:MI') AS "shiftStart", to_char(shift_end, 'HH24:MI') AS "shiftEnd", must_change_password AS "mustChangePassword", last_login_at AS "lastLoginAt", created_at AS "createdAt",
              EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id AND s.ended_at IS NULL) AS "online"
         FROM users ORDER BY active DESC, role, full_name`,
    );
  }

  async createUser(actor: AuthUser, d: { username: string; name: string; role: Role; password: string; mobile?: string; designation?: string }) {
    const exists = await this.db.one('SELECT 1 FROM users WHERE username = $1', [d.username]);
    if (exists) throw new ConflictException('That username is already taken.');
    const u = await this.db.one<{ id: number }>(
      'INSERT INTO users(username, full_name, role, password_hash, must_change_password, mobile, designation) VALUES ($1,$2,$3,$4,true,$5,$6) RETURNING id',
      [d.username, d.name, d.role, hashPassword(d.password), d.mobile ?? '', d.designation || (d.role === 'staff' ? 'Salesperson' : d.role === 'inventory' ? 'Inventory manager' : '')],
    );
    await this.audit(actor, 'user.create', 'user', d.username, { role: d.role });
    return { id: u!.id };
  }

  /** Adds many employees in one go. Usernames come from the first name (ravi, ravi2 …); each gets a random temporary password. */
  async bulkUsers(actor: AuthUser, role: Role, list: { name: string; mobile: string; designation: string }[]) {
    const taken = new Set((await this.db.query<{ username: string }>('SELECT username FROM users')).map((r) => r.username));
    const made = list.map((e) => {
      const base = (e.name.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim().split(/\s+/)[0] || 'staff').slice(0, 20).padEnd(3, '0');
      let username = base, n = 2;
      while (taken.has(username)) username = `${base}${n++}`;
      taken.add(username);
      return { ...e, username, password: tempPassword(), designation: e.designation || (role === 'staff' ? 'Salesperson' : role === 'inventory' ? 'Inventory manager' : '') };
    });
    // One statement, so either everyone is added or no one is.
    await this.db.query(
      `INSERT INTO users(username, full_name, role, password_hash, must_change_password, mobile, designation)
       SELECT u, n, $1, h, true, m, d FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[]) AS t(u, n, h, m, d)`,
      [role, made.map((x) => x.username), made.map((x) => x.name), made.map((x) => hashPassword(x.password)), made.map((x) => x.mobile), made.map((x) => x.designation)]);
    await this.audit(actor, 'user.bulk_create', 'user', `${made.length} users`, { role, usernames: made.map((x) => x.username) });
    return made.map(({ name, username, password, mobile, designation }) => ({ name, username, password, mobile, designation }));
  }

  async updateUser(actor: AuthUser, id: number, d: { name?: string; role?: Role; active?: boolean; password?: string; mobile?: string; designation?: string; shiftStart?: string; shiftEnd?: string }) {
    if (d.shiftStart !== undefined || d.shiftEnd !== undefined) {
      const a = d.shiftStart || '', b = d.shiftEnd || '';
      if (!!a !== !!b) throw new BadRequestException('Enter both shift start and end, or leave both blank to use the shop timings.');
      if (a && b <= a) throw new BadRequestException('Shift end must be after the shift start.');
    }
    const u = await this.db.one<{ id: number; username: string; role: Role; active: boolean }>('SELECT id, username, role, active FROM users WHERE id = $1', [id]);
    if (!u) throw new NotFoundException('User not found.');
    if (id === actor.id && (d.active === false || (d.role && d.role !== actor.role))) {
      throw new BadRequestException('You cannot disable your own account or change your own role.');
    }
    if ((d.active === false || (d.role && d.role !== 'admin')) && u.role === 'admin') {
      const admins = await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE role='admin' AND active AND id <> $1`, [id]);
      if (!admins || admins.n === 0) throw new BadRequestException('There must be at least one active admin.');
    }
    await this.db.query(
      `UPDATE users SET full_name = coalesce($2, full_name), role = coalesce($3, role), active = coalesce($4, active),
              password_hash = coalesce($5, password_hash), must_change_password = CASE WHEN $5::text IS NULL THEN must_change_password ELSE true END,
              mobile = coalesce($6, mobile), designation = coalesce($7, designation)
        WHERE id = $1`,
      [id, d.name ?? null, d.role ?? null, d.active ?? null, d.password ? hashPassword(d.password) : null, d.mobile ?? null, d.designation ?? null],
    );
    if (d.shiftStart !== undefined || d.shiftEnd !== undefined) {
      await this.db.query('UPDATE users SET shift_start = $2::time, shift_end = $3::time WHERE id = $1', [id, d.shiftStart || null, d.shiftEnd || null]);
    }
    // Disabling, a password reset or a role change signs the person out everywhere immediately.
    const reason = d.active === false ? 'disabled' : d.password || (d.role && d.role !== u.role) ? 'revoked' : null;
    if (reason) {
      await this.db.query(`UPDATE sessions SET ended_at = now(), end_reason = $2, ended_by = $3 WHERE user_id = $1 AND ended_at IS NULL`, [id, reason, actor.id]);
    }
    await this.audit(actor, 'user.update', 'user', u.username, { name: d.name, role: d.role, active: d.active, passwordReset: !!d.password,
      shift: d.shiftStart !== undefined ? (d.shiftStart ? `${d.shiftStart}-${d.shiftEnd}` : 'shop timings') : undefined });
    return { ok: true };
  }

  // ---------- Customers ----------
  async customerByPhone(phone: string) {
    const c = await this.db.one(
      `SELECT c.id, c.name, c.phone, c.address, c.pan,
              (SELECT count(*)::int FROM bills b WHERE b.customer_id = c.id) AS "billCount",
              (SELECT coalesce(sum(grand_total),0) FROM bills b WHERE b.customer_id = c.id) AS "totalSpent",
              (SELECT max(bill_date) FROM bills b WHERE b.customer_id = c.id) AS "lastBillDate"
         FROM customers c WHERE c.phone = $1`,
      [phone],
    );
    return c ?? null;
  }

  // ---------- Audit log ----------
  audit_log(limit: number, offset: number, q?: string) {
    return this.db.query(
      `SELECT a.id, a.at, a.action, a.entity, a.entity_ref AS "ref", a.detail, u.full_name AS "user", u.role
         FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
        WHERE ($3::text IS NULL OR a.entity_ref ILIKE '%'||$3||'%' OR a.action ILIKE '%'||$3||'%' OR u.full_name ILIKE '%'||$3||'%')
        ORDER BY a.id DESC LIMIT $1 OFFSET $2`,
      [limit, offset, q || null],
    );
  }
}

/** 8+ characters, letters and digits, no look-alike characters (0/O, 1/l). */
function tempPassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz', digits = '23456789';
  let p = 'kj';
  for (let i = 0; i < 6; i++) p += i % 2 ? digits[randomInt(digits.length)] : letters[randomInt(letters.length)];
  return p;
}
