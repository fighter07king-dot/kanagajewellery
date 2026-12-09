import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { g3, inr, words } from '../lib/format';
import type { Line, Meta, Totals, User } from '../lib/types';

// ---------- App context ----------
export interface AppCtx {
  user: User;
  meta: Meta;
  refreshMeta: () => Promise<void>;
  toast: (msg: string, kind?: 'ok' | 'err' | '') => void;
  go: (view: string) => void;
  badges: Record<string, number>;
  refreshBadges: () => void;
}
export const Ctx = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(Ctx);

// ---------- Toasts ----------
export function useToasts() {
  const [items, setItems] = useState<{ id: number; msg: string; kind: string }[]>([]);
  const toast = useCallback((msg: string, kind: 'ok' | 'err' | '' = '') => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x.slice(-3), { id, msg, kind }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === 'err' ? 6000 : 3800);
  }, []);
  const view = (
    <div id="toast-stack" style={{ position: 'fixed', right: 20, bottom: 20, display: 'flex', flexDirection: 'column', gap: 8, zIndex: 80 }} role="status" aria-live="polite">
      {items.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}
    </div>
  );
  return { toast, view };
}

// ---------- Modal ----------
export function Modal({ title, children, footer, wide, onClose }: { title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current(); };
    document.addEventListener('keydown', k);
    ref.current?.querySelector<HTMLElement>('input:not([readonly]),select,textarea')?.focus();
    return () => document.removeEventListener('keydown', k);
  }, []);
  // Rendered straight into <body> so no page container (animations, scroll areas) can clip it.
  return createPortal(
    <div className="ov" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`md ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" ref={ref}>
        <div className="md-h"><h3>{title}</h3><button className="x" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        <div className="md-b">{children}</div>
        {footer && <div className="md-f">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Full-screen layer (photo zoom etc.) rendered into <body>. */
export function Layer({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}

export function Confirm({ title, message, okLabel, danger, onOk, onClose }: { title: string; message: ReactNode; okLabel: string; danger?: boolean; onOk: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${danger ? 'bad' : 'pri'}`} onClick={() => { onClose(); onOk(); }}>{okLabel}</button></>}>
      <p style={{ margin: 0 }}>{message}</p>
    </Modal>
  );
}

// ---------- Small pieces ----------
export function Btn({ busy, children, className = '', ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return <button className={`btn ${className}`} disabled={busy || p.disabled} {...p}>{busy ? <span className="spin" /> : null}{children}</button>;
}

const STATUS: Record<string, string> = { rate_review: 'Owner approval', pending: 'Awaiting cashier', approved: 'Approved', billed: 'Billed', rejected: 'Sent back', stock: 'In stock', reserved: 'Reserved', sold: 'Sold', withdrawn: 'Withdrawn', paid: 'Paid', cancelled: 'Cancelled' };
export const Chip = ({ s }: { s: string }) => <span className={`chip c-${s}`}>{STATUS[s] || s}</span>;

export const Empty = ({ text, icon = 'bills' }: { text: string; icon?: string }) => <div className="empty"><Icon name={icon} />{text}</div>;

export function Note({ kind, children }: { kind: 'w' | 'i' | 'b' | 'o'; children: ReactNode }) {
  return <div className={`note ${kind}`}><Icon name={kind === 'w' || kind === 'b' ? 'warn' : kind === 'o' ? 'check' : 'info'} /><div>{children}</div></div>;
}

export const Loading = () => <div className="loading">Loading…</div>;

export function TotalsBox({ t, nonGst }: { t: Totals; nonGst?: boolean }) {
  const half = t.gstPct / 2;
  return (
    <div className="tot-box">
      <div className="tot-row"><span>Gross amount</span><span className="num">{inr(t.subTotal)}</span></div>
      {t.discount > 0 && <div className="tot-row"><span>Discount</span><span className="num">– {inr(t.discount)}</span></div>}
      <div className="tot-row"><span>{nonGst ? 'Net amount (no GST)' : 'Taxable value'}</span><span className="num">{inr(t.taxable)}</span></div>
      {!nonGst && <div className="tot-row"><span>CGST {half}%</span><span className="num">{inr(t.cgst)}</span></div>}
      {!nonGst && <div className="tot-row"><span>SGST {half}%</span><span className="num">{inr(t.sgst)}</span></div>}
      <div className="tot-row"><span>Round off</span><span className="num">{t.roundOff >= 0 ? '+' : ''}{t.roundOff.toFixed(2)}</span></div>
      <div className="tot-row tot-grand"><span>Grand total</span><span className="num">{inr(t.grandTotal)}</span></div>
      <div className="small muted" style={{ marginTop: 6 }}>{words(t.grandTotal)}</div>
    </div>
  );
}

export function LinesTable({ items }: { items: Line[] }) {
  return (
    <div className="scroll"><table className="t">
      <thead><tr><th>#</th><th>Item</th><th>Purity</th><th className="r">Gross g</th><th className="r">Net g</th><th className="r">Rate/g</th><th className="r">VA</th><th className="r">Making</th><th className="r">Stone</th><th className="r">Amount</th></tr></thead>
      <tbody>{items.map((i) => (
        <tr key={i.lineNo}>
          <td>{i.lineNo}</td>
          <td><b>{i.description}</b>{(i.tag || i.huid) && <div className="small muted">{[i.tag, i.huid && `HUID ${i.huid}`].filter(Boolean).join(' · ')}</div>}</td>
          <td>{i.purityLabel}</td>
          <td className="r num">{g3(i.grossWt)}</td><td className="r num">{g3(i.netWt)}</td><td className="r num">{inr(i.rate)}{i.boardRate != null && Number(i.boardRate) !== Number(i.rate) && <div className="special">Special · board {inr(i.boardRate)}</div>}</td>
          <td className="r num">{inr(i.vaAmount)}<div className="small muted">{Number(i.vaPct)}%</div></td>
          <td className="r num">{inr(i.making)}</td><td className="r num">{inr(i.stoneAmount)}</td>
          <td className="r num"><b>{inr(i.amount)}</b></td>
        </tr>))}
      </tbody>
    </table></div>
  );
}

export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return <div className="kv">{rows.map(([k, v]) => [<span key={k + 'k'}>{k}</span>, <span key={k + 'v'} style={{ color: 'inherit' }}>{v}</span>])}</div>;
}

/** Loads data with a refresh function and error toast. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const { toast } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await fn()); } catch (e: any) { toast(e.message, 'err'); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load(); }, [load]);
  return { data, loading, reload: load, setData };
}

/** A figure that counts up to its value once (about half a second). Shows the final value straight away for reduced motion. */
export function Count({ value, format }: { value: number; format: (v: number) => string }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const target = Number(value) || 0;
    const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || target === from.current) { setShown(target); from.current = target; return; }
    const start = performance.now(), a = from.current, dur = 550;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / dur), e = 1 - Math.pow(1 - k, 3);
      setShown(a + (target - a) * e);
      if (k < 1) raf = requestAnimationFrame(tick); else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(shown)}</>;
}
