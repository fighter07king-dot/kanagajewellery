import { config } from '../config';

export const SESSION_COOKIE = 'kj_sid';

export function readCookie(req: any, name: string): string | undefined {
  const raw: string = req.headers?.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

function secure(req: any): boolean {
  if (config.cookieSecure === 'true') return true;
  if (config.cookieSecure === 'false') return false;
  return !!req.secure;
}

/** HttpOnly + SameSite=Strict: page scripts cannot read it and other sites cannot send it. */
export function setSessionCookie(req: any, res: any, token: string, maxAgeSeconds: number) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure(req) ? '; Secure' : ''}`);
}

export function clearSessionCookie(req: any, res: any) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure(req) ? '; Secure' : ''}`);
}

export function clientInfo(req: any) {
  return {
    ip: String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 60),
    ua: String(req.headers?.['user-agent'] || '').slice(0, 300),
  };
}
