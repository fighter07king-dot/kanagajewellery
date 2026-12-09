// The sign-in lives in an HttpOnly cookie that page scripts cannot read.
// Every write carries X-KJ-Request so other websites cannot submit on the user's behalf.

export class ApiError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) { super(message); }
}

let onUnauthorized: (msg: string) => void = () => {};
let onLocked: () => void = () => {};
export function setAuthHandlers(h: { unauthorized: (msg: string) => void; locked: () => void }) { onUnauthorized = h.unauthorized; onLocked = h.locked; }

const NO_REDIRECT = ['/auth/login', '/auth/setup', '/auth/me', '/auth/unlock'];

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`/api${path}`, { credentials: 'same-origin', ...init, headers: { 'X-KJ-Request': '1', ...(init.headers || {}) } });
  } catch {
    throw new ApiError(0, 'Cannot reach the billing server. Check the network connection.');
  }
}

async function fail(r: Response, path: string): Promise<never> {
  const data = await r.json().catch(() => null);
  if (!data && r.status >= 500) throw new ApiError(r.status, 'The billing server is not running or not reachable. Start it (server folder: npm run dev) and try again.');
  const msg = data?.message || `Request failed (${r.status})`;
  if (r.status === 401 && !NO_REDIRECT.includes(path)) onUnauthorized(msg);
  if (r.status === 423) onLocked();
  throw new ApiError(r.status, msg, typeof data?.retryAfter === 'number' ? data.retryAfter : undefined);
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await send(path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (!r.ok) return fail(r, path);
  const text = await r.text();
  return (text ? JSON.parse(text) : null) as T;
}

/** Opens a server-generated PDF in a new tab (ready to print). */
export async function openPdf(path: string) {
  const w = window.open('', '_blank');
  if (w) { w.opener = null; w.document.write('<p style="font-family:system-ui;padding:32px;color:#0d0d0d">Preparing PDF…</p>'); }
  const r = await send(path, {});
  if (!r.ok) { w?.close(); return fail(r, path); }
  const url = URL.createObjectURL(await r.blob());
  if (w) w.location.href = url;
  else { const a = document.createElement('a'); a.href = url; a.download = 'document.pdf'; a.click(); }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Downloads a server file (CSV, Excel or PDF). The file name comes from the server unless given. */
export async function download(path: string, name = '') {
  const r = await send(path, {});
  if (!r.ok) return fail(r, path);
  const url = URL.createObjectURL(await r.blob());
  const cd = r.headers.get('Content-Disposition') || '';
  const fromServer = /filename="([^"]+)"/.exec(cd)?.[1];
  const a = document.createElement('a');
  a.href = url; a.download = name || fromServer || 'download';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
