import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'crypto';

export type Role = 'admin' | 'pricing' | 'cashier' | 'staff' | 'inventory';

export interface AuthUser {
  id: number;
  username: string;
  name: string;
  role: Role;
  mustChangePassword: boolean;
  sessionId: number;
  lockMinutes: number;
  locked: boolean;
}

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 64, SCRYPT);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, saltHex, keyHex] = (stored || '').split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const key = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, SCRYPT);
  return timingSafeEqual(expected, key);
}

/** A dummy hash so a wrong username takes as long as a wrong password (no user enumeration by timing). */
export const DUMMY_HASH = hashPassword(randomBytes(12).toString('hex'));

/** Random session token for the cookie; only its SHA-256 hash is stored. */
export function newSessionToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** One-time setup code shown in the server window on first start. */
export function setupCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 8 }, () => chars[randomInt(chars.length)]).join('');
}

export const PASSWORD_RULE = 'Use at least 8 characters with letters and numbers';
export function strongPassword(p: string): boolean {
  return p.length >= 8 && p.length <= 100 && /[A-Za-z]/.test(p) && /\d/.test(p);
}
