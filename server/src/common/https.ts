import { config } from '../config';

/** The server PC itself: no network hop, nothing to intercept. Requests relayed by a proxy never count. */
export function isLocal(req: any): boolean {
  const a = String(req.socket?.remoteAddress || '');
  return !req.headers?.['x-forwarded-for'] && (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1');
}

/**
 * Encrypted connections only (FORCE_HTTPS=true): anything not over https from another computer is refused,
 * so passwords, bills, seller photos and ID details never cross the shop network in plain text.
 * Pages are redirected to https://; API calls get a clear error. Returns false when the request was answered here.
 */
export function allowConnection(req: any, res: any, force = config.forceHttps): boolean {
  if (!force || req.secure || isLocal(req)) return true;
  const url = String(req.url || '/');
  if (url.startsWith('/api/')) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ statusCode: 403, message: 'This connection is not encrypted. Open the secure https:// address of the billing server.' }));
    return false;
  }
  const host = String(req.headers?.host || '').replace(/:\d+$/, '');
  if ((req.method === 'GET' || req.method === 'HEAD') && /^[A-Za-z0-9.-]+$/.test(host) && url.startsWith('/') && !url.startsWith('//')) {
    res.statusCode = 301;
    res.setHeader('Location', `https://${host}${url}`);
    res.end();
    return false;
  }
  res.statusCode = 403;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end('This connection is not encrypted. Open the secure https:// address of the billing server.');
  return false;
}
