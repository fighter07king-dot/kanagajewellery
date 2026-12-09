import { join } from 'path';

function need(name: string): string {
  const v = process.env[name];
  if (!v || v.startsWith('CHANGE_ME') || v.length < 16) {
    throw new Error(`${name} is missing or too short in server/.env – set a long random value (see .env.example).`);
  }
  return v;
}

export const config = {
  port: Number(process.env.PORT || 3000),
  databaseUrl: process.env.DATABASE_URL || 'postgres://kanaga:kanaga@localhost:5432/kanaga_billing',
  /** Seals every bill and voucher. Never change after go-live. */
  get sealKey() { return need('SEAL_KEY'); },
  /** Longest a sign-in can last, even when active (hours). */
  sessionHours: Number(process.env.SESSION_HOURS || process.env.TOKEN_HOURS || 12),
  /** 'auto' marks the cookie Secure when the request came over HTTPS. */
  cookieSecure: (process.env.COOKIE_SECURE || 'auto') as 'auto' | 'true' | 'false',
  /** true = other computers must use the encrypted https:// address; plain http works only on the server PC itself. */
  forceHttps: (process.env.FORCE_HTTPS || 'false') === 'true',
  /** Which proxy may tell the app the visitor used https (Express "trust proxy"). 'loopback' = Caddy on the same PC. */
  trustProxy: ((v: string): boolean | number | string => (v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) ? Number(v) : v))(process.env.TRUST_PROXY || 'loopback'),
  timezone: /^[A-Za-z0-9_+\-\/]{1,64}$/.test(process.env.DB_TIMEZONE || '') ? (process.env.DB_TIMEZONE as string) : 'Asia/Kolkata',
  autoMigrate: (process.env.AUTO_MIGRATE ?? 'true') !== 'false',
  clientDir: process.env.CLIENT_DIR || join(__dirname, '..', '..', 'client', 'dist'),
  migrationsDir: process.env.MIGRATIONS_DIR || join(__dirname, '..', '..', 'database', 'migrations'),
};
