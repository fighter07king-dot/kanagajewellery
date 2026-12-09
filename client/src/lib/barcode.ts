/**
 * Reads Code 128 barcodes (the barcode on our jewellery tags) from a camera picture.
 * Works in every browser – iPhone Safari, Firefox, Chrome on Windows – where the built-in BarcodeDetector is missing.
 *
 * How: across many lines of the picture, find the dark/light edges (to a fraction of a pixel), turn the gaps
 * between edges into bar widths, and match them against the 107 Code 128 patterns. A read only counts when the
 * check digit is right; lines are read both ways, so an upside-down tag works too.
 */
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
].map((p) => [...p].map(Number));

const STOP = 106, START_A = 103, START_B = 104, START_C = 105;
const MAX_AVG = 0.3, MAX_ONE = 0.8;

/** How far the measured widths are from a pattern (0 = perfect). */
function variance(runs: number[], at: number, pat: number[], modules: number) {
  let total = 0;
  for (let i = 0; i < pat.length; i++) total += runs[at + i];
  if (total <= 0) return Infinity;
  const unit = total / modules;
  let sum = 0;
  for (let i = 0; i < pat.length; i++) {
    const d = Math.abs(runs[at + i] / unit - pat[i]);
    if (d > MAX_ONE) return Infinity;
    sum += d;
  }
  return sum / modules;
}

function bestSymbol(runs: number[], at: number, from: number, to: number) {
  let best = -1, bv = MAX_AVG;
  for (let v = from; v <= to; v++) {
    const x = variance(runs, at, PATTERNS[v], 11);
    if (x < bv) { bv = x; best = v; }
  }
  return best;
}

/** Turns symbol values into text (code sets A, B and C with shift and switch codes). */
function toText(vals: number[]): string | null {
  let set = vals[0] === START_A ? 'A' : vals[0] === START_B ? 'B' : 'C';
  let out = '';
  for (let i = 1; i < vals.length; i++) {
    const v = vals[i];
    if (set === 'C') {
      if (v < 100) out += String(v).padStart(2, '0');
      else if (v === 100) set = 'B';
      else if (v === 101) set = 'A';
      else if (v !== 102) return null;
      continue;
    }
    if (v < 96) { out += set === 'A' ? String.fromCharCode(v < 64 ? v + 32 : v - 64) : String.fromCharCode(v + 32); continue; }
    if (v === 99) set = 'C';
    else if (v === 100) set = set === 'A' ? 'B' : set; // CODE B from A; FNC4 in B (ignored)
    else if (v === 101) set = set === 'B' ? 'A' : set; // CODE A from B; FNC4 in A (ignored)
    else if (v === 98) { // shift: next one symbol from the other set
      const n = vals[++i];
      if (n === undefined || n >= 96) return null;
      out += set === 'A' ? String.fromCharCode(n + 32) : String.fromCharCode(n < 64 ? n + 32 : n - 64);
    }
  }
  return out;
}

/** Tries to read a barcode starting at bar `k` of the run list (runs alternate bar, space, bar, …). */
function decodeAt(runs: number[], k: number): string | null {
  if (k + 6 + 13 > runs.length) return null;
  const start = bestSymbol(runs, k, START_A, START_C);
  if (start < 0) return null;
  // quiet zone before the start: at least ~4 modules of light (or the edge of the picture)
  const unit = runs.slice(k, k + 6).reduce((a, b) => a + b, 0) / 11;
  if (k > 0 && runs[k - 1] < unit * 4) return null;
  const vals = [start];
  let i = k + 6;
  while (i + 6 <= runs.length) {
    if (i + 7 <= runs.length && variance(runs, i, PATTERNS[STOP], 13) < MAX_AVG) {
      const after = runs[i + 7];
      if (after !== undefined && after < unit * 3) return null; // stop must be followed by a light gap
      vals.push(STOP);
      break;
    }
    const v = bestSymbol(runs, i, 0, 105);
    if (v < 0 || v >= START_A) return null;
    vals.push(v);
    i += 6;
    if (vals.length > 60) return null;
  }
  if (vals[vals.length - 1] !== STOP || vals.length < 4) return null;
  const data = vals.slice(1, -2), check = vals[vals.length - 2];
  let sum = vals[0];
  data.forEach((v, j) => (sum += v * (j + 1)));
  if (sum % 103 !== check) return null;
  const text = toText([vals[0], ...data]);
  return text && /^[\x20-\x7e]+$/.test(text) ? text : null;
}

/** Sliding-window maximum (or minimum) of `a` over i-r … i+r. */
function sliding(a: Float32Array, r: number, max: boolean) {
  const n = a.length, out = new Float32Array(n), q = new Int32Array(n);
  let h = 0, t = 0;
  const better = (x: number, y: number) => (max ? x >= y : x <= y);
  for (let i = 0, j = 0; i < n; i++) {
    for (; j < n && j <= i + r; j++) { while (t > h && better(a[j], a[q[t - 1]])) t--; q[t++] = j; }
    while (q[h] < i - r) h++;
    out[i] = a[q[h]];
  }
  return out;
}

/**
 * One line of grey values -> widths of its dark and light stretches.
 * runs[0] is the light stretch before the first bar, then bar, space, bar, … (bars at odd places).
 * Edges are where the brightness changes fastest, found to a fraction of a pixel – this still sees the thin
 * white gaps between bars when the picture is slightly out of focus.
 */
function runsByEdges(line: Float32Array): number[] {
  const n = line.length;
  const g = new Float32Array(n), mag = new Float32Array(n);
  for (let i = 1; i < n - 1; i++) {
    const a = (line[Math.max(0, i - 2)] + 2 * line[i - 1] + line[i]) / 4, b = (line[i] + 2 * line[i + 1] + line[Math.min(n - 1, i + 2)]) / 4;
    g[i] = b - a; mag[i] = Math.abs(g[i]);
  }
  const near = sliding(mag, Math.max(8, Math.min(48, Math.round(n / 24))), true);
  const pos: number[] = [], sign: number[] = [], strength: number[] = [];
  for (let i = 2; i < n - 2; i++) {
    const m = mag[i];
    if (m < 10 || m < near[i] * 0.22 || m < mag[i - 1] || m <= mag[i + 1]) continue;
    const sg = g[i] < 0 ? -1 : 1;
    if (Math.sign(g[i - 1]) === -sg && Math.sign(g[i + 1]) === -sg) continue;
    const l = mag[i - 1], r = mag[i + 1], den = l - 2 * m + r;
    const x = i + (den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0);
    const k = pos.length - 1;
    if (k >= 0 && sign[k] === sg) { if (m > strength[k]) { pos[k] = x; strength[k] = m; } continue; }
    pos.push(x); sign.push(sg); strength.push(m);
  }
  let first = sign.indexOf(-1); // first light -> dark edge starts the first bar
  if (first < 0) return [];
  const runs: number[] = [pos[first]];
  for (let k = first; k + 1 < pos.length; k++) runs.push(pos[k + 1] - pos[k]);
  runs.push(n - pos[pos.length - 1]);
  return runs;
}

/** Same, by comparing each pixel with the middle of the nearby darkest and lightest values. */
function runsByLevel(line: Float32Array): number[] {
  const n = line.length;
  const r = Math.max(8, Math.min(48, Math.round(n / 24)));
  const lo = sliding(line, r, false), hi = sliding(line, r, true);
  const dark = (i: number) => hi[i] - lo[i] >= 28 && line[i] < (lo[i] + hi[i]) / 2;
  const runs: number[] = [];
  let state = dark(0), prev = 0;
  if (state) runs.push(0);
  for (let i = 1; i < n; i++) {
    const d = dark(i);
    if (d === state) continue;
    const t = (lo[i] + hi[i] + lo[i - 1] + hi[i - 1]) / 4;
    const a = line[i - 1], b = line[i];
    const edge = i - 1 + (a === b ? 0.5 : Math.min(1, Math.max(0, (t - a) / (b - a))));
    runs.push(edge - prev);
    prev = edge; state = d;
  }
  runs.push(n - prev);
  return runs;
}

function readRuns(runs: number[]): string | null {
  for (let k = 1; k + 19 < runs.length; k += 2) {
    const t = decodeAt(runs, k);
    if (t) return t;
  }
  return null;
}

function readLine(line: Float32Array, out: string[]) {
  const rev = line.slice().reverse();
  for (const f of [runsByEdges, runsByLevel]) {
    const t = readRuns(f(line)) || readRuns(f(rev));
    if (t) { out.push(t); return; }
  }
}

/** Every barcode read along rows and columns of a grey picture (one byte per pixel); the same text may appear several times. */
export function scanPicture(gray: Uint8Array | Uint8ClampedArray, w: number, h: number, lines = 40): string[] {
  const out: string[] = [];
  const row = new Float32Array(w), col = new Float32Array(h);
  for (let k = 0; k < lines; k++) {
    // rows over the middle 70 %, each the average of 3 neighbouring rows to calm the noise
    const y = Math.round(h * (0.15 + (0.7 * k) / Math.max(1, lines - 1)));
    const y0 = Math.max(0, y - 1), y1 = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) row[x] = (gray[y0 * w + x] + gray[y * w + x] + gray[y1 * w + x]) / 3;
    readLine(row, out);
  }
  for (let k = 0; k < lines; k++) {
    const x = Math.round(w * (0.15 + (0.7 * k) / Math.max(1, lines - 1)));
    const x0 = Math.max(0, x - 1), x1 = Math.min(w - 1, x + 1);
    for (let y = 0; y < h; y++) col[y] = (gray[y * w + x0] + gray[y * w + x] + gray[y * w + x1]) / 3;
    readLine(col, out);
  }
  return out;
}

/** The barcode in a picture, when at least two lines agree (so a smudge cannot give a wrong tag number). */
export function decodeCode128(gray: Uint8Array | Uint8ClampedArray, w: number, h: number, lines = 40): string | null {
  const count = new Map<string, number>();
  for (const t of scanPicture(gray, w, h, lines)) count.set(t, (count.get(t) || 0) + 1);
  let best: string | null = null, n = 0;
  for (const [t, c] of count) if (c > n) { best = t; n = c; }
  return n >= 2 ? best : null;
}

/** Grey values from a canvas picture (RGBA). */
export function toGray(rgba: Uint8ClampedArray, w: number, h: number) {
  const g = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return g;
}
