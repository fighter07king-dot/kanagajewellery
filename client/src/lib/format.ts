import type { Rates } from './types';

export const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
export const n = (v: unknown) => { const x = parseFloat(String(v ?? '')); return Number.isFinite(x) ? x : 0; };
export const inr = (v: number) => '₹' + Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const inr0 = (v: number) => '₹' + Math.round(Number(v || 0)).toLocaleString('en-IN');
export const g3 = (v: number) => Number(v || 0).toFixed(3);

export function dt(v: string) {
  const d = new Date(v);
  return d.toLocaleString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
}
export const dOnly = (k: string) => { const [y, m, d] = k.slice(0, 10).split('-'); return `${d}-${m}-${y}`; };
export function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (x: number) => (x < 20 ? ONES[x] : TENS[Math.floor(x / 10)] + (x % 10 ? ' ' + ONES[x % 10] : ''));
const three = (x: number) => (x >= 100 ? ONES[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' + two(x % 100) : '') : two(x));
export function words(amount: number) {
  let x = Math.round(Math.abs(amount));
  if (!x) return 'Rupees Zero Only';
  const out: string[] = [];
  const cr = Math.floor(x / 1e7); x %= 1e7;
  const lk = Math.floor(x / 1e5); x %= 1e5;
  const th = Math.floor(x / 1e3); x %= 1e3;
  if (cr) out.push(three(cr) + ' Crore');
  if (lk) out.push(two(lk) + ' Lakh');
  if (th) out.push(two(th) + ' Thousand');
  if (x) out.push(three(x));
  return 'Rupees ' + out.join(' ') + ' Only';
}

// ---- Live preview. The server recalculates everything; these mirror its rounding. ----
export function rateFor(r: Rates | null, purity: string) {
  if (!r) return 0;
  return ({ '24K': r.g24, '22K': r.g22, '18K': r.g18, S999: r.s999, S925: r.s925 } as Record<string, number>)[purity] ?? 0;
}
export function priceLine(it: { purity: string; grossWt: unknown; stoneWt: unknown; vaPct: unknown; making: unknown; stoneAmount: unknown; rate?: unknown }, rates: Rates | null) {
  const gross = n(it.grossWt), stone = n(it.stoneWt), net = Math.max(0, r2((gross - stone) * 1000) / 1000) ;
  const board = rateFor(rates, it.purity);
  const custom = it.rate !== undefined && it.rate !== null && String(it.rate).trim() !== '' ? n(it.rate) : null;
  const rate = custom ?? board;
  const metal = r2(net * rate), va = r2(metal * n(it.vaPct) / 100);
  return { net, board, rate, special: custom !== null && r2(custom) !== r2(board), metal, va, amount: r2(metal + va + r2(n(it.making)) + r2(n(it.stoneAmount))) };
}
/** Making charge of a tagged piece in rupees (per-gram making × net weight, or the fixed amount). */
export function pieceMaking(p: { making: unknown; makingMode?: string; netWt?: unknown; grossWt?: unknown; stoneWt?: unknown }) {
  const net = p.netWt !== undefined ? n(p.netWt) : n(p.grossWt) - n(p.stoneWt);
  return p.makingMode === 'per_g' ? r2(n(p.making) * net) : r2(n(p.making));
}
export function totals(amounts: number[], discount: unknown, gstPct: number, netWts: number[]) {
  const subTotal = r2(amounts.reduce((s, a) => s + a, 0));
  const disc = Math.min(r2(n(discount)), subTotal);
  const taxable = r2(subTotal - disc);
  const half = r2(taxable * gstPct / 200);
  const raw = taxable + 2 * half, grandTotal = Math.round(raw);
  return { gstPct, discount: disc, subTotal, taxable, cgst: half, sgst: half, roundOff: r2(grandTotal - raw), grandTotal, netWt: netWts.reduce((s, w) => s + w, 0) };
}
export function oldLine(it: { grossWt: unknown; lessWt: unknown; touchPct: unknown }, rate: number) {
  const net = Math.max(0, n(it.grossWt) - n(it.lessWt));
  const fine = Math.round(net * n(it.touchPct) / 100 * 1000) / 1000;
  return { net, fine, value: r2(fine * rate) };
}

export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
