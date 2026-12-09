import { code128Bars } from '../common/code128';
import { Bitmap, font, FONT_SIZES, Gray } from './raster';

/**
 * Jewellery tags drawn dot by dot for the tag printer (TVS LP 46 Neo and other ZPL / TSPL printers).
 *
 *   Rat-tail tag (tail on the left, flag folded in half):        Dumbbell tag:
 *   ┌───────────┐  fold  ┌───────────┐                          ┌────────┐            ┌────────┐
 *   ═══════tail══┤ |||||| ┊  Ring 22K  │                          │ ||||||| ├════════════┤ G 4.250│
 *   └───────────┘ RG00003┊ G 4.2 N 4.1│                          │ RG00003│   bridge   │ N 4.100│
 *                                                                └────────┘            └────────┘
 * The same picture goes to the printer, into the PDF and to the on-screen preview.
 */
export type TagShape = 'rattail' | 'dumbbell' | 'plain';
export interface TagFields { shop: boolean; supplier: boolean; name: boolean; purity: boolean; weights: boolean; stone: boolean; va: boolean; making: boolean; size: boolean; huid: boolean }
export interface TagSettings {
  preset: string;
  shape: TagShape;
  widthMm: number; heightMm: number; tailMm: number; tailSide: 'left' | 'right'; fold: boolean; gapMm: number; marginMm: number;
  barcodeFace: 'tail' | 'far';
  textSize: 'small' | 'medium' | 'large';
  fields: TagFields;
  dpi: 203 | 300;
  language: 'zpl' | 'tspl';
  media: 'gap' | 'mark' | 'printer';
  darkness: number; speed: number; offsetXmm: number; offsetYmm: number; rotate180: boolean; copies: number;
  connection: 'pdf' | 'windows' | 'network';
  printerName: string; host: string; port: number;
}

export const TAG_PRESETS: Array<{ key: string; label: string; shape: TagShape; widthMm: number; heightMm: number; tailMm: number; fold: boolean }> = [
  { key: 'rattail66', label: 'Rat-tail tag 66 × 10 mm – flag folded in half', shape: 'rattail', widthMm: 66, heightMm: 10, tailMm: 20, fold: true },
  { key: 'rattail66flat', label: 'Rat-tail tag 66 × 10 mm – flag left flat', shape: 'rattail', widthMm: 66, heightMm: 10, tailMm: 20, fold: false },
  { key: 'rattail75', label: 'Rat-tail tag 75 × 12 mm – flag folded in half', shape: 'rattail', widthMm: 75, heightMm: 12, tailMm: 25, fold: true },
  { key: 'dumbbell95', label: 'Dumbbell tag 95 × 12 mm', shape: 'dumbbell', widthMm: 95, heightMm: 12, tailMm: 31, fold: false },
  { key: 'label50', label: 'Sticker label 50 × 25 mm', shape: 'plain', widthMm: 50, heightMm: 25, tailMm: 0, fold: false },
];

export const DEFAULT_TAG: TagSettings = {
  preset: 'rattail66', shape: 'rattail', widthMm: 66, heightMm: 10, tailMm: 20, tailSide: 'left', fold: true, gapMm: 3, marginMm: 0.8,
  barcodeFace: 'tail', textSize: 'medium',
  fields: { shop: true, supplier: true, name: true, purity: true, weights: true, stone: true, va: false, making: false, size: true, huid: true },
  dpi: 203, language: 'zpl', media: 'gap', darkness: 15, speed: 3, offsetXmm: 0, offsetYmm: 0, rotate180: false, copies: 1,
  connection: 'pdf', printerName: '', host: '', port: 9100,
};

const num = (v: unknown, def: number, min: number, max: number, step = 0.1) => {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n / step) * step));
};
const pick = <T extends string>(v: unknown, allowed: readonly T[], def: T): T => (allowed.includes(v as T) ? (v as T) : def);

/** Fills in defaults and keeps every value in a safe range. Throws on a printer address that is not allowed. */
export function normalizeTag(raw: any): TagSettings {
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_TAG;
  const widthMm = num(r.widthMm, d.widthMm, 15, 108);
  const f = r.fields && typeof r.fields === 'object' ? r.fields : {};
  const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  const host = String(r.host ?? '').trim();
  if (host && !/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$|^[A-Za-z0-9](?:[A-Za-z0-9-]{0,62})(?:\.[A-Za-z0-9-]{1,63})*$/.test(host)) {
    throw new Error('Printer address must be an IP address such as 192.168.1.50, or a computer name.');
  }
  const printerName = String(r.printerName ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 200);
  const s: TagSettings = {
    preset: String(r.preset ?? d.preset).slice(0, 30),
    shape: pick(r.shape, ['rattail', 'dumbbell', 'plain'] as const, d.shape),
    widthMm,
    heightMm: num(r.heightMm, d.heightMm, 6, 100),
    tailMm: num(r.tailMm, d.tailMm, 0, Math.max(0, widthMm - 12)),
    tailSide: pick(r.tailSide, ['left', 'right'] as const, d.tailSide),
    fold: bool(r.fold, d.fold),
    gapMm: num(r.gapMm, d.gapMm, 0, 20),
    marginMm: num(r.marginMm, d.marginMm, 0, 3),
    barcodeFace: pick(r.barcodeFace, ['tail', 'far'] as const, d.barcodeFace),
    textSize: pick(r.textSize, ['small', 'medium', 'large'] as const, d.textSize),
    fields: {
      shop: bool(f.shop, d.fields.shop), supplier: bool(f.supplier, d.fields.supplier), name: bool(f.name, d.fields.name), purity: bool(f.purity, d.fields.purity), weights: bool(f.weights, d.fields.weights),
      stone: bool(f.stone, d.fields.stone), va: bool(f.va, d.fields.va), making: bool(f.making, d.fields.making), size: bool(f.size, d.fields.size), huid: bool(f.huid, d.fields.huid),
    },
    dpi: Number(r.dpi) === 300 ? 300 : 203,
    language: pick(r.language, ['zpl', 'tspl'] as const, d.language),
    media: pick(r.media, ['gap', 'mark', 'printer'] as const, d.media),
    darkness: num(r.darkness, d.darkness, 0, 30, 1),
    speed: num(r.speed, d.speed, 1, 6, 1),
    offsetXmm: num(r.offsetXmm, 0, -10, 10),
    offsetYmm: num(r.offsetYmm, 0, -5, 5),
    rotate180: bool(r.rotate180, false),
    copies: num(r.copies, 1, 1, 5, 1),
    connection: pick(r.connection, ['pdf', 'windows', 'network'] as const, d.connection),
    printerName,
    host,
    port: num(r.port, 9100, 1, 65535, 1),
  };
  if (s.shape === 'plain') s.tailMm = 0;
  return s;
}

/** What goes on a tag. */
export interface TagData {
  tag: string; name: string; categoryName?: string | null; purity: string;
  grossWt: number | string; netWt: number | string; stoneWt: number | string; stoneType?: string | null; stonePcs?: number | null;
  vaPct: number | string; making: number | string; makingMode?: string | null; size?: string | null; huid?: string | null;
  /** Supplier's tag code (A, A1 …), printed after the shop name: KANAGA-A1. */
  supplierCode?: string | null;
}
export interface Rect { x: number; y: number; w: number; h: number }
export interface TagRender { bmp: Bitmap; w: number; h: number; faces: Rect[]; shape: Rect[]; tail: Rect | null; fold: number | null; module: number; warnings: string[] }

const g3 = (v: number | string) => Number(v).toFixed(3);
const trimNum = (v: number | string) => String(Math.round(Number(v) * 100) / 100);

/** Tag outline and the printable faces, in dots. */
function geometry(s: TagSettings) {
  const d = (mm: number) => Math.round((mm * s.dpi) / 25.4);
  const W = d(s.widthMm), H = d(s.heightMm), T = d(s.tailMm), m = d(s.marginMm), foldGap = d(0.6);
  const inset = (r: Rect, l: number, rt: number): Rect => ({ x: r.x + l, y: r.y + m, w: Math.max(0, r.w - l - rt), h: Math.max(0, r.h - 2 * m) });
  let faces: Rect[] = [], shape: Rect[] = [], tail: Rect | null = null, fold: number | null = null;
  if (s.shape === 'rattail' && T > 0) {
    const flag: Rect = s.tailSide === 'left' ? { x: T, y: 0, w: W - T, h: H } : { x: 0, y: 0, w: W - T, h: H };
    const th = Math.max(2, Math.round(H * 0.28));
    tail = { x: s.tailSide === 'left' ? 0 : W - T, y: Math.round((H - th) / 2), w: T, h: th };
    shape = [flag];
    if (s.fold) {
      const half = Math.floor(flag.w / 2);
      fold = flag.x + half;
      const left: Rect = { x: flag.x, y: 0, w: half, h: H }, right: Rect = { x: flag.x + half, y: 0, w: flag.w - half, h: H };
      const [near, far] = s.tailSide === 'left' ? [left, right] : [right, left];
      // near the fold, keep text off the crease
      const nearI = s.tailSide === 'left' ? inset(near, m, foldGap) : inset(near, foldGap, m);
      const farI = s.tailSide === 'left' ? inset(far, foldGap, m) : inset(far, m, foldGap);
      faces = [nearI, farI];
    } else {
      faces = [inset(flag, m, m)];
    }
  } else if (s.shape === 'dumbbell' && T > 0) {
    const head = Math.floor((W - T) / 2);
    const lh: Rect = { x: 0, y: 0, w: head, h: H }, rh: Rect = { x: W - head, y: 0, w: head, h: H };
    shape = [lh, rh];
    const bh = Math.max(2, Math.round(H * 0.3));
    tail = { x: head, y: Math.round((H - bh) / 2), w: W - 2 * head, h: bh };
    faces = [inset(lh, m, m), inset(rh, m, m)];
  } else {
    const all: Rect = { x: 0, y: 0, w: W, h: H };
    shape = [all];
    faces = [inset(all, m, m)];
  }
  return { W, H, faces, shape, tail, fold };
}

/** Text sizes allowed for the chosen text size, scaled for the printer's dpi. */
function sizeRange(s: TagSettings) {
  const k = s.dpi / 203;
  const [lo, hi] = s.textSize === 'small' ? [12, 16] : s.textSize === 'large' ? [16, 24] : [13, 20];
  const sizes = FONT_SIZES.filter((x) => x >= Math.round(lo * k) && x <= Math.round(hi * k));
  return sizes.length ? sizes : [FONT_SIZES[0]];
}

/**
 * Barcode with the tag number under it, and the heading above it if there is room: the first of `heads` that fits
 * (KANAGA-A1, else just the supplier code A1). Returns the bar width used.
 */
function drawBarcode(b: Bitmap, r: Rect, text: string, heads: string[], s: TagSettings, warnings: string[]) {
  const code = code128Bars(text);
  let m = 0, q = 0;
  for (const mm of [4, 3, 2, 1]) {
    for (const qq of [10, 6]) if (!m && (code.modules + 2 * qq) * mm <= r.w) { m = mm; q = qq; }
    if (m) break;
  }
  if (!m) {
    m = 1; q = Math.max(0, Math.floor((r.w - code.modules) / 2));
    warnings.push(code.modules > r.w ? 'The barcode is wider than the tag face – use a bigger tag or fold the flag less.' : 'Very little white space beside the barcode – it may not scan well.');
  }
  const k = s.dpi / 203;
  const minBar = Math.round(24 * k); // about 3 mm
  // tag number under the bars: the biggest size that fits the width
  const sizes = sizeRange(s);
  let ts = sizes[0];
  for (const sz of sizes) if (Bitmap.measure(text, sz) <= r.w) ts = sz;
  let tf = font(ts);
  const gap = Math.max(1, Math.round(2 * k));
  let shopSize = 0, shop = '';
  for (const h of heads) {
    const ss = sizes.filter((x) => x <= ts).reverse().find((x) => Bitmap.measure(h, x) <= r.w);
    if (ss && r.h - (tf.cap + gap) - (font(ss).cap + gap) >= minBar) { shopSize = ss; shop = h; break; }
  }
  if (heads.length && !shop) warnings.push(`No room for “${heads[0]}” above the barcode – use a bigger tag or smaller text.`);
  else if (shop && shop !== heads[0]) warnings.push(`Only “${shop}” fits above the barcode – the shop name is left out.`);
  let barH = r.h - tf.cap - gap - (shopSize ? font(shopSize).cap + gap : 0);
  while (barH < minBar && ts > FONT_SIZES[0]) { // squeeze the number before the bars
    ts = FONT_SIZES[FONT_SIZES.indexOf(ts) - 1]; tf = font(ts);
    barH = r.h - tf.cap - gap - (shopSize ? font(shopSize).cap + gap : 0);
  }
  if (barH < Math.round(16 * k)) warnings.push('The barcode is very short – check that it scans.');
  let y = r.y;
  if (shopSize) {
    const sw = Bitmap.measure(shop, shopSize);
    b.text(r.x + (r.w - sw) / 2, y + font(shopSize).cap, shop, shopSize);
    y += font(shopSize).cap + gap;
  }
  const bw = code.modules * m;
  const x0 = Math.round(r.x + (r.w - bw) / 2);
  for (const [start, width] of code.bars) b.fill(x0 + start * m, y, width * m, Math.max(1, barH));
  y += Math.max(1, barH) + gap;
  const tw = Bitmap.measure(text, ts);
  b.text(r.x + (r.w - tw) / 2, y + tf.cap, text, ts);
  void q;
  return m;
}

/** The detail lines for a piece, most important first; each line has shorter versions to try. */
function detailLines(s: TagSettings, d: TagData, withTag: boolean) {
  const F = s.fields;
  const lines: Array<{ prio: number; alts: string[] }> = [];
  const type = (d.categoryName || d.name || '').trim();
  const name = (d.name || '').trim();
  if (F.weights) {
    const same = Number(d.grossWt) === Number(d.netWt);
    lines.push({ prio: 0, alts: same ? [`Wt ${g3(d.grossWt)} g`, `Wt ${g3(d.grossWt)}`] : [`G ${g3(d.grossWt)} N ${g3(d.netWt)}`, `G${g3(d.grossWt)} N${g3(d.netWt)}`, `N ${g3(d.netWt)}`] });
  }
  if (F.name || F.purity || F.size) {
    const pur = F.purity ? d.purity : '';
    const sz = F.size && d.size ? `Sz ${d.size}` : '';
    const parts = (n: string) => [n, pur, sz].filter(Boolean).join(' ');
    const alts = [F.name ? parts(name) : parts(''), F.name ? parts(type) : '', F.name ? [type, pur].filter(Boolean).join(' ') : '', pur].filter(Boolean);
    if (alts.length) lines.push({ prio: 1, alts: [...new Set(alts)] });
  }
  if (F.stone && (Number(d.stoneWt) > 0 || (d.stoneType || '').trim())) {
    const st = (d.stoneType || '').trim(), pcs = d.stonePcs ? `${d.stonePcs}pc` : '';
    lines.push({ prio: 2, alts: [[`St ${g3(d.stoneWt)}`, st, pcs].filter(Boolean).join(' '), [`St ${g3(d.stoneWt)}`, st].filter(Boolean).join(' '), `St ${g3(d.stoneWt)}`] });
  }
  if (F.va || F.making) {
    const va = F.va && Number(d.vaPct) > 0 ? `VA ${trimNum(d.vaPct)}%` : '';
    const mc = F.making && Number(d.making) > 0 ? `MC ${trimNum(d.making)}${d.makingMode === 'per_g' ? '/g' : ''}` : '';
    const t = [va, mc].filter(Boolean).join(' ');
    if (t) lines.push({ prio: 3, alts: [t] });
  }
  if (F.huid && d.huid) lines.push({ prio: 4, alts: [`HUID ${d.huid}`, d.huid] });
  if (withTag) lines.push({ prio: 5, alts: [d.tag] });
  return lines;
}

/** Fits the detail lines into a box: as many lines as possible, then the biggest text. */
function drawDetails(b: Bitmap, r: Rect, s: TagSettings, d: TagData, withTag: boolean, warnings: string[]) {
  const lines = detailLines(s, d, withTag);
  if (!lines.length || r.w <= 0 || r.h <= 0) return;
  // Readable first: the biggest text at which the main lines (weights, item, stone) all fit; HUID and the
  // tag number are added only if they still fit at that size.
  const core = lines.filter((l) => l.prio <= 2).length;
  const order = lines.map((l, idx) => ({ ...l, idx })).sort((a, b2) => a.prio - b2.prio);
  const layoutAt = (size: number) => {
    const f = font(size);
    const lh = f.cap + Math.max(2, Math.round(f.desc * 0.8)) + 1;
    const maxLines = Math.max(0, Math.floor((r.h + (lh - f.cap)) / lh));
    const shown: Array<{ text: string; idx: number; prio: number }> = [];
    for (const l of order) {
      if (shown.length >= maxLines) break;
      const text = l.alts.find((t) => Bitmap.measure(t, size) <= r.w);
      if (text) shown.push({ text, idx: l.idx, prio: l.prio });
    }
    return { size, shown };
  };
  const sizes = sizeRange(s).slice().reverse();
  let best = sizes.map(layoutAt).find((x) => x.shown.filter((l) => l.prio <= 2).length >= core) ?? null;
  if (!best) {
    for (const x of sizes.map(layoutAt)) if (!best || x.shown.length > best.shown.length) best = x;
  }
  if (!best || !best.shown.length) { warnings.push('No room for the weights on this tag.'); return; }
  const f = font(best.size);
  const lh = f.cap + Math.max(2, Math.round(f.desc * 0.8)) + 1;
  const shown = best.shown.sort((a, b2) => a.idx - b2.idx);
  const total = shown.length * lh - (lh - f.cap);
  let y = r.y + Math.max(0, Math.floor((r.h - total) / 2)) + f.cap;
  for (const l of shown) { b.text(r.x, y, l.text, best.size); y += lh; }
  const missing = lines.filter((l) => !shown.some((x) => x.idx === lines.indexOf(l)) && l.prio < 5);
  if (missing.length) warnings.push(`Not everything fits: ${missing.map((l) => l.alts[l.alts.length - 1].split(' ')[0]).join(', ')} left out. Use smaller text or a bigger tag.`);
}

/** The heading over the barcode: shop name and supplier code (KANAGA-A1), and the code alone if that is all that fits. */
export function tagHeads(s: TagSettings, d: Pick<TagData, 'supplierCode'>, shop: string) {
  const code = s.fields.supplier ? String(d.supplierCode || '').trim().toUpperCase() : '';
  const name = s.fields.shop ? shop : '';
  return [...new Set([[name, code].filter(Boolean).join('-'), code].filter(Boolean))];
}

/** Draws one tag. `shop` is the short shop name for the barcode face. */
export function renderTag(s: TagSettings, d: TagData, shop: string): TagRender {
  const g = geometry(s);
  const warnings: string[] = [];
  const art = new Bitmap(g.W, g.H);
  const heads = tagHeads(s, d, shop);
  let module = 0;
  if (g.faces.length === 2) {
    const [near, far] = g.faces;
    const [bf, df] = s.barcodeFace === 'tail' ? [near, far] : [far, near];
    module = drawBarcode(art, bf, d.tag, heads, s, warnings);
    drawDetails(art, df, s, d, true, warnings);
  } else {
    const f = g.faces[0];
    if (f.w >= f.h * 3) {
      // side by side: barcode next to the tail (or on the left), details beside it
      const code = code128Bars(d.tag);
      const k = s.dpi / 203;
      let bw = (code.modules + 12) * 2;
      if (f.w - bw < f.w * 0.38) bw = code.modules + 12;
      const gap = Math.round(6 * k);
      const nearLeft = !(s.shape === 'rattail' && s.tailSide === 'right');
      const barcodeLeft = s.barcodeFace === 'tail' ? nearLeft : !nearLeft;
      const br: Rect = barcodeLeft ? { x: f.x, y: f.y, w: bw, h: f.h } : { x: f.x + f.w - bw, y: f.y, w: bw, h: f.h };
      const dr: Rect = barcodeLeft ? { x: f.x + bw + gap, y: f.y, w: f.w - bw - gap, h: f.h } : { x: f.x, y: f.y, w: f.w - bw - gap, h: f.h };
      module = drawBarcode(art, br, d.tag, heads, s, warnings);
      drawDetails(art, dr, s, d, false, warnings);
    } else {
      // stacked: barcode block on top, details under it
      const top = Math.round(f.h * 0.55);
      module = drawBarcode(art, { x: f.x, y: f.y, w: f.w, h: top }, d.tag, heads, s, warnings);
      drawDetails(art, { x: f.x, y: f.y + top + Math.round(4 * s.dpi / 203), w: f.w, h: f.h - top - Math.round(4 * s.dpi / 203) }, s, d, false, warnings);
    }
  }
  if (module === 1) warnings.push('Barcode bars are 0.125 mm wide (one printer dot). Most scanners read this; print darkness matters.');
  // printer position adjustment
  const dx = Math.round((s.offsetXmm * s.dpi) / 25.4), dy = Math.round((s.offsetYmm * s.dpi) / 25.4);
  let bmp = art;
  if (dx || dy) { bmp = new Bitmap(g.W, g.H); bmp.blit(art, dx, dy); }
  return { bmp, w: g.W, h: g.H, faces: g.faces, shape: g.shape, tail: g.tail, fold: g.fold, module, warnings: [...new Set(warnings)] };
}

/** A test tag: frames around the printable faces, so position and size can be checked on the real tag. */
export function renderTestTag(s: TagSettings, shop: string): TagRender {
  const r = renderTag(s, {
    tag: 'TEST01', name: 'Test print', categoryName: 'Test', purity: '22K', grossWt: 1.234, netWt: 1.111, stoneWt: 0.123,
    stoneType: '', stonePcs: 0, vaPct: 10, making: 100, makingMode: 'fixed', size: '', huid: 'ABC123', supplierCode: 'A1',
  }, shop);
  const dx = Math.round((s.offsetXmm * s.dpi) / 25.4), dy = Math.round((s.offsetYmm * s.dpi) / 25.4);
  for (const f of r.faces) r.bmp.frame(f.x + dx - 2, f.y + dy - 2, f.w + 4, f.h + 4, 1);
  return r;
}

/** Preview picture: the tag outline in grey with the printed dots in black, scaled up for the screen. */
export function previewPng(r: TagRender, scale = 3) {
  const pad = 6;
  const W = (r.w + pad * 2) * scale, H = (r.h + pad * 2) * scale;
  const img = new Gray(W, H, 236);
  const S = (v: number) => Math.round((v + pad) * scale);
  const outline = (q: Rect, v = 255) => {
    img.fill(S(q.x), S(q.y), q.w * scale, q.h * scale, 150);
    img.fill(S(q.x) + 2, S(q.y) + 2, q.w * scale - 4, q.h * scale - 4, v);
  };
  if (r.tail) outline(r.tail);
  for (const q of r.shape) outline(q);
  if (r.tail) { // open the outline where the tail (or bridge) joins the flag
    const t = r.tail;
    for (const q of r.shape) {
      const x = t.x + t.w === q.x ? q.x : q.x + q.w === t.x ? q.x + q.w : null;
      if (x != null) img.fill(S(x) - 3, S(t.y) + 2, 6, t.h * scale - 4, 255);
    }
  }
  for (const f of r.faces) { // faint printable area
    for (let x = S(f.x); x < S(f.x + f.w); x += 6) { img.set(x, S(f.y), 205); img.set(x, S(f.y + f.h) - 1, 205); }
    for (let y = S(f.y); y < S(f.y + f.h); y += 6) { img.set(S(f.x), y, 205); img.set(S(f.x + f.w) - 1, y, 205); }
  }
  if (r.fold != null) for (let y = S(0); y < S(r.h); y += 10) img.fill(S(r.fold), y, 2, 5, 170);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) if (r.bmp.get(x, y)) img.fill(S(x), S(y), scale, scale, 20);
  return img.png();
}

/** The tag alone, one pixel per printer dot, black on white (for the PDF). */
export function tagPng(b: Bitmap) {
  const img = new Gray(b.w, b.h, 255);
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) if (b.get(x, y)) img.set(x, y, 0);
  return img.png();
}

/** Printer commands for a batch of tags. */
export function printJob(s: TagSettings, tags: Bitmap[]) {
  const copies = Math.max(1, Math.min(5, s.copies));
  const parts: Buffer[] = [];
  const W = tags[0]?.w ?? Math.round((s.widthMm * s.dpi) / 25.4), H = tags[0]?.h ?? Math.round((s.heightMm * s.dpi) / 25.4);
  if (s.language === 'zpl') {
    parts.push(Buffer.from(`~SD${String(s.darkness).padStart(2, '0')}\n`, 'latin1'));
    const media = s.media === 'gap' ? '^MNY' : s.media === 'mark' ? '^MNM' : '';
    for (const t of tags) {
      const b = s.rotate180 ? t.rotate180() : t;
      parts.push(Buffer.from(`^XA^PW${W}^LL${H}^LH0,0^PR${s.speed}${media}^PON^FO0,0${b.zplGraphic()}^FS^PQ${copies}^XZ\n`, 'latin1'));
    }
  } else {
    const mm = (v: number) => String(Math.round(v * 10) / 10);
    let head = `SIZE ${mm(s.widthMm)} mm,${mm(s.heightMm)} mm\r\n`;
    if (s.media === 'gap') head += `GAP ${mm(s.gapMm)} mm,0 mm\r\n`;
    if (s.media === 'mark') head += `BLINE ${mm(s.gapMm)} mm,0 mm\r\n`;
    head += `DIRECTION 0,0\r\nREFERENCE 0,0\r\nDENSITY ${Math.round(s.darkness / 2)}\r\nSPEED ${s.speed}\r\n`;
    parts.push(Buffer.from(head, 'latin1'));
    for (const t of tags) {
      const b = s.rotate180 ? t.rotate180() : t;
      parts.push(Buffer.from('CLS\r\n', 'latin1'), b.tsplBitmap(0, 0), Buffer.from(`PRINT 1,${copies}\r\n`, 'latin1'));
    }
  }
  return Buffer.concat(parts);
}

/** Makes the printer feed a few tags and measure them (after loading a new roll). */
export function calibrateJob(s: TagSettings) {
  if (s.language === 'zpl') return Buffer.from('~JC\n', 'latin1');
  return Buffer.from(s.media === 'mark' ? 'BLINEDETECT\r\n' : 'GAPDETECT\r\n', 'latin1');
}
