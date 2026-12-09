import { Fragment, ReactElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, setAuthHandlers } from './api';
import { clearDrafts } from './lib/drafts';
import { inr0 } from './lib/format';
import type { LoginResult, Meta, Role, User } from './lib/types';
import { BrandMark, Icon } from './ui/Icon';
import { Ctx, Loading, useToasts } from './ui/kit';
import { ROLE_DESK } from './ui/fields';
import { Welcome } from './ui/Welcome';
import { LockScreen } from './ui/LockScreen';
import { Login } from './pages/Login';
import { Setup } from './pages/Setup';
import { ChangePassword } from './pages/ChangePassword';
import { Dashboard } from './pages/Dashboard';
import { EstimateForm } from './pages/EstimateForm';
import { EstimateList } from './pages/EstimateList';
import { Queue } from './pages/Queue';
import { Bills } from './pages/Bills';
import { Dues } from './pages/Dues';
import { Vouchers } from './pages/Vouchers';
import { OldGold } from './pages/OldGold';
import { OldGoldPrice } from './pages/OldGoldPrice';
import { OldGoldQuotes } from './pages/OldGoldQuotes';
import { DayBook } from './pages/DayBook';
import { Stock } from './pages/Stock';
import { Inward, ScanCheck } from './pages/Inventory';
import { Suppliers } from './pages/Suppliers';
import { Categories } from './pages/Categories';
import { TagPrinter } from './pages/TagPrinter';
import { RatesPage } from './pages/Rates';
import { Users } from './pages/Users';
import { SettingsPage } from './pages/Settings';
import { Reports } from './pages/Reports';
import { Audit } from './pages/Audit';
import { Security } from './pages/Security';
import { Approvals } from './pages/Approvals';
import { AttendanceAdmin } from './pages/AttendanceAdmin';
import { MyAttendance, StaffApp } from './pages/MyAttendance';
import { DataTools } from './pages/DataTools';

type View = { key: string; label: string; icon: string; el: () => ReactElement; group?: string };

const VIEWS: Record<Role, View[]> = {
  admin: [
    { group: 'Counter', key: 'dashboard', label: 'Dashboard', icon: 'dash', el: () => <Dashboard /> },
    { key: 'approvals', label: 'Price approvals', icon: 'shield', el: () => <Approvals /> },
    { key: 'new', label: 'New estimate', icon: 'plus', el: () => <EstimateForm /> },
    { key: 'estimates', label: 'Estimates', icon: 'est', el: () => <EstimateList scope="all" /> },
    { key: 'bills', label: 'Sales bills', icon: 'bills', el: () => <Bills /> },
    { key: 'dues', label: 'Pending dues', icon: 'due', el: () => <Dues /> },
    { group: 'Old gold', key: 'oldgold', label: 'Old gold approvals', icon: 'oldgold', el: () => <OldGold /> },
    { key: 'ogbuy', label: 'Price old gold', icon: 'camera', el: () => <OldGoldPrice /> },
    { key: 'ogmine', label: 'Old gold quotes', icon: 'list', el: () => <OldGoldQuotes /> },
    { key: 'vouchers', label: 'Old gold purchases', icon: 'vouchers', el: () => <Vouchers /> },
    { group: 'Accounts', key: 'daybook', label: 'Day book', icon: 'daybook', el: () => <DayBook /> },
    { key: 'reports', label: 'GST & reports', icon: 'reports', el: () => <Reports /> },
    { key: 'rates', label: 'Today’s rates', icon: 'rates', el: () => <RatesPage /> },
    { group: 'Stock', key: 'inward', label: 'Stock inward', icon: 'inward', el: () => <Inward /> },
    { key: 'stock', label: 'Products & tags', icon: 'tag', el: () => <Stock /> },
    { key: 'categories', label: 'Categories & types', icon: 'list', el: () => <Categories /> },
    { key: 'suppliers', label: 'Suppliers', icon: 'users', el: () => <Suppliers /> },
    { key: 'scan', label: 'Scan & price', icon: 'scan', el: () => <ScanCheck /> },
    { key: 'tagprinter', label: 'Tag printer', icon: 'print', el: () => <TagPrinter /> },
    { group: 'Staff', key: 'attendance', label: 'Attendance', icon: 'pin', el: () => <AttendanceAdmin /> },
    { key: 'users', label: 'Staff logins', icon: 'users', el: () => <Users /> },
    { key: 'security', label: 'Login activity', icon: 'activity', el: () => <Security /> },
    { key: 'audit', label: 'Audit log', icon: 'audit', el: () => <Audit /> },
    { group: 'System', key: 'data', label: 'Backup & data', icon: 'database', el: () => <DataTools /> },
    { key: 'settings', label: 'Settings', icon: 'settings', el: () => <SettingsPage /> },
  ],
  pricing: [
    { key: 'new', label: 'New estimate', icon: 'plus', el: () => <EstimateForm /> },
    { key: 'scan', label: 'Scan & price', icon: 'scan', el: () => <ScanCheck /> },
    { key: 'mine', label: 'My estimates', icon: 'list', el: () => <EstimateList scope="mine" /> },
    { key: 'ogbuy', label: 'Buy old gold', icon: 'camera', el: () => <OldGoldPrice /> },
    { key: 'ogmine', label: 'My old gold quotes', icon: 'oldgold', el: () => <OldGoldQuotes /> },
    { key: 'stock', label: 'Products & tags', icon: 'tag', el: () => <Stock /> },
    { key: 'rates', label: 'Today’s rates', icon: 'rates', el: () => <RatesPage /> },
    { key: 'attendance', label: 'My attendance', icon: 'pin', el: () => <MyAttendance /> },
  ],
  cashier: [
    { key: 'queue', label: 'Billing queue', icon: 'queue', el: () => <Queue /> },
    { key: 'oldgold', label: 'Old gold – approve & pay', icon: 'oldgold', el: () => <OldGold /> },
    { key: 'bills', label: 'Sales bills', icon: 'bills', el: () => <Bills /> },
    { key: 'dues', label: 'Pending dues', icon: 'due', el: () => <Dues /> },
    { key: 'vouchers', label: 'Old gold purchases', icon: 'vouchers', el: () => <Vouchers /> },
    { key: 'daybook', label: 'Day book', icon: 'daybook', el: () => <DayBook /> },
    { key: 'scan', label: 'Scan a tag', icon: 'scan', el: () => <ScanCheck /> },
    { key: 'attendance', label: 'My attendance', icon: 'pin', el: () => <MyAttendance /> },
  ],
  inventory: [
    { key: 'inward', label: 'Stock inward', icon: 'inward', el: () => <Inward /> },
    { key: 'stock', label: 'Products & tags', icon: 'tag', el: () => <Stock /> },
    { key: 'categories', label: 'Categories & types', icon: 'list', el: () => <Categories /> },
    { key: 'suppliers', label: 'Suppliers', icon: 'users', el: () => <Suppliers /> },
    { key: 'scan', label: 'Scan & price', icon: 'scan', el: () => <ScanCheck /> },
    { key: 'tagprinter', label: 'Tag printer', icon: 'print', el: () => <TagPrinter /> },
    { key: 'rates', label: 'Today’s rates', icon: 'rates', el: () => <RatesPage /> },
    { key: 'attendance', label: 'My attendance', icon: 'pin', el: () => <MyAttendance /> },
  ],
  staff: [],
};

const readHash = () => (typeof location !== 'undefined' ? location.hash.replace(/^#/, '') : '');

/** Copies each table's column headings onto its cells so tables can turn into labelled cards on phones. */
function useTableLabels() {
  useEffect(() => {
    let raf = 0;
    const run = () => {
      raf = 0;
      document.querySelectorAll<HTMLTableElement>('table.t').forEach((t) => {
        const heads = Array.from(t.querySelectorAll('thead th')).map((th) => (th.textContent || '').trim());
        t.querySelectorAll('tbody tr').forEach((tr) => Array.from(tr.children).forEach((td, i) => {
          const l = heads[i] ?? '';
          if (td.getAttribute('data-l') !== l) td.setAttribute('data-l', l);
        }));
      });
    };
    const mo = new MutationObserver(() => { if (!raf) raf = requestAnimationFrame(run); });
    mo.observe(document.body, { childList: true, subtree: true });
    run();
    return () => { mo.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, []);
}

/** Locks the screen after `minutes` without keyboard, mouse or touch. */
function useIdle(minutes: number, active: boolean, onIdle: () => void) {
  const cb = useRef(onIdle); cb.current = onIdle;
  useEffect(() => {
    if (!active) return;
    let t = setTimeout(() => cb.current(), minutes * 60000);
    let last = Date.now();
    const reset = () => { const n = Date.now(); if (n - last < 1000) return; last = n; clearTimeout(t); t = setTimeout(() => cb.current(), minutes * 60000); };
    const ev = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'];
    ev.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => { clearTimeout(t); ev.forEach((e) => window.removeEventListener(e, reset)); };
  }, [minutes, active]);
}

export function App() {
  const { toast, view: toasts } = useToasts();
  const [boot, setBoot] = useState<{ needsSetup: boolean; shopName: string } | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [welcome, setWelcome] = useState<LoginResult | null>(null);
  const [locked, setLocked] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [view, setView] = useState(readHash());
  const [badges, setBadges] = useState<Record<string, number>>({});
  useTableLabels();

  const signedOut = useCallback((msg?: string) => {
    clearDrafts(); // unfinished forms (photos, ID numbers) never carry over to the next person
    setUser(null); setMeta(null); setLocked(false); setWelcome(null); setDrawer(false);
    if (msg) toast(msg, 'err');
  }, [toast]);
  useEffect(() => setAuthHandlers({ unauthorized: (m) => signedOut(m), locked: () => setLocked(true) }), [signedOut]);

  const logout = useCallback(async () => {
    try { await api('/auth/logout', { method: 'POST' }); } catch { /* already signed out */ }
    signedOut();
  }, [signedOut]);

  const lockNow = useCallback(async () => {
    setLocked(true); setDrawer(false);
    try { await api('/auth/lock', { method: 'POST' }); } catch { /* locked locally anyway */ }
  }, []);

  const refreshMeta = useCallback(async () => { setMeta(await api<Meta>('/meta')); }, []);

  // Start-up: first-run setup, or restore an open session.
  useEffect(() => {
    (async () => {
      try {
        const s = await api<{ needsSetup: boolean; shopName: string }>('/auth/setup');
        if (!s.needsSetup) {
          try { const u = await api<User>('/auth/me'); setUser(u); setLocked(!!u.locked); } catch { /* not signed in */ }
        }
        setBoot(s);
      } catch (e: any) { setBoot({ needsSetup: false, shopName: 'Kanaga Jewellers' }); toast(e.message, 'err'); }
    })();
  }, [toast]);

  const ready = !!user && !user.mustChangePassword && !locked;
  const isStaff = user?.role === 'staff';
  useEffect(() => { if (ready && !isStaff) refreshMeta().catch((e) => toast(e.message, 'err')); }, [ready, isStaff, refreshMeta, toast]);
  useEffect(() => { const h = () => setView(readHash()); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h); }, []);
  useIdle(user?.lockMinutes ?? 10, ready && !welcome, lockNow);

  const refreshBadges = useCallback(async () => {
    if (!ready || !user || user.role === 'staff') return;
    try {
      if (user.role === 'cashier') {
        const [est, og] = await Promise.all([api<any[]>('/estimates'), api<any[]>('/old-gold/quotes?status=pending,approved')]);
        setBadges({ queue: est.length, oldgold: og.length });
      } else if (user.role === 'inventory') {
        setBadges({}); // nothing waits on the inventory desk
      } else if (user.role === 'pricing') {
        const [est, og] = await Promise.all([api<any[]>('/estimates?status=rejected'), api<any[]>('/old-gold/quotes?status=rejected')]);
        setBadges({ mine: est.length, ogmine: og.length });
      } else {
        const [rr, pe, og, cr] = await Promise.all([api<any[]>('/estimates?status=rate_review'), api<any[]>('/estimates?status=pending'), api<any[]>('/old-gold/quotes?status=pending'), api<any[]>('/credit-requests?status=pending')]);
        setBadges({ approvals: rr.length, estimates: pe.length, oldgold: og.length, dues: cr.length });
      }
    } catch { /* ignore */ }
  }, [ready, user]);
  useEffect(() => {
    if (!ready) return;
    refreshBadges();
    if (isStaff) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') { refreshBadges(); refreshMeta().catch(() => {}); } }, 20000);
    return () => clearInterval(t);
  }, [ready, isStaff, refreshBadges, refreshMeta]);

  const views = user ? VIEWS[user.role] : [];
  const current = views.find((v) => v.key === view) || views[0];
  const go = useCallback((k: string) => { location.hash = k; setView(k); setDrawer(false); window.scrollTo(0, 0); }, []);
  const ctx = useMemo(() => (user && meta ? { user, meta, refreshMeta, toast, go, badges, refreshBadges } : null), [user, meta, refreshMeta, toast, go, badges, refreshBadges]);

  const shopName = meta?.settings.shopName || boot?.shopName || 'Kanaga Jewellers';
  const signedIn = (r: LoginResult) => { setBoot((b) => (b ? { ...b, needsSetup: false } : b)); setUser(r.user); setLocked(false); setWelcome(r); location.hash = ''; setView(''); };

  if (!boot) return <Loading />;
  if (boot.needsSetup && !user) return <>{<Setup onDone={signedIn} />}{toasts}</>;
  if (!user) return <>{<Login shopName={shopName} onLogin={signedIn} />}{toasts}</>;
  if (user.mustChangePassword) return <>{<ChangePassword user={user} shopName={shopName} onDone={(u) => { setUser(u); toast('Password saved', 'ok'); }} onLogout={logout} />}{welcome && <Welcome info={welcome} onDone={() => setWelcome(null)} />}{toasts}</>;
  if (locked) return <>{<LockScreen user={user} onUnlock={() => { setLocked(false); toast('Unlocked', 'ok'); }} onLogout={logout} />}{toasts}</>;
  // Attendance-only staff get one simple screen: check in / check out.
  if (isStaff) return <>{<StaffApp user={user} shopName={shopName} toast={toast} onLock={lockNow} onLogout={logout} />}{welcome && <Welcome info={welcome} onDone={() => setWelcome(null)} />}{toasts}</>;
  if (!ctx) return <>{<Loading />}{welcome && <Welcome info={welcome} onDone={() => setWelcome(null)} />}</>;

  const r = meta!.rates;
  const ticker = r && (
    <div className="ticker" aria-label="Board rate per gram">
      <span className="tk-h">Rate / g</span>
      <span className="tk"><i>24K</i><b className="num">{inr0(r.g24)}</b></span><span className="tk"><i>22K</i><b className="num">{inr0(r.g22)}</b></span>
      <span className="tk"><i>18K</i><b className="num">{inr0(r.g18)}</b></span><span className="tk"><i>Silver</i><b className="num">{inr0(r.s999)}</b></span>
    </div>
  );
  const nav = (
    <nav aria-label="Main">
      {views.map((v) => (
        <Fragment key={v.key}>{v.group && <div className="nv-g">{v.group}</div>}
        <button className={`nv ${current.key === v.key ? 'on' : ''}`} onClick={() => go(v.key)} aria-current={current.key === v.key ? 'page' : undefined}>
          <Icon name={v.icon} /><span>{v.label}</span>{badges[v.key] ? <span className="bd" aria-label={`${badges[v.key]} waiting`}>{badges[v.key]}</span> : null}
        </button></Fragment>
      ))}
    </nav>
  );
  const foot = (
    <div className="side-foot">
      <div className="av" aria-hidden="true">{user.name[0]}</div>
      <div><b>{user.name}</b><small className="secure" title={`Locks after ${user.lockMinutes} minutes without use`}>{ROLE_DESK[user.role]}</small></div>
      <button onClick={lockNow} title="Lock screen" aria-label="Lock screen"><Icon name="lock" /></button>
      <button onClick={logout} title="Sign out" aria-label="Sign out"><Icon name="logout" /></button>
    </div>
  );

  return (
    <Ctx.Provider value={ctx}>
      <a className="skip" href="#main">Skip to content</a>
      <div className="app">
        <aside className="side" aria-label="Sidebar">
          <div className="brand"><BrandMark /><div><b>{shopName}</b><small>{ROLE_DESK[user.role]}</small></div></div>
          {nav}{foot}
        </aside>
        {drawer && <div className="drawer-ov" onClick={() => setDrawer(false)} aria-hidden="true" />}
        <aside className={`drawer ${drawer ? 'open' : ''}`} aria-label="Menu" aria-hidden={!drawer}>
          <div className="brand"><BrandMark /><div><b>{shopName}</b><small>{ROLE_DESK[user.role]}</small></div>
            <button className="x drawer-x" onClick={() => setDrawer(false)} aria-label="Close menu"><Icon name="x" /></button></div>
          {nav}
          {r && <div className="drawer-rates"><small>Board rate per gram</small>{ticker}</div>}
          {foot}
        </aside>
        <main id="main">
          <header className="top">
            <button className="menu-btn" onClick={() => setDrawer(true)} aria-label="Open menu" aria-expanded={drawer}><Icon name="menu" />{Object.values(badges).some(Boolean) && <span className="dot" />}</button>
            <div className="top-t"><h1>{current.label}</h1><p>{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p></div>
            <div className="top-rates">{ticker}</div>
            <button className="top-av" onClick={() => setDrawer(true)} aria-label="Account menu">{user.name[0]}</button>
          </header>
          {(!r || !r.isToday) && (
            <div className="banner" role="status"><Icon name="warn" />
              <span>{!r ? 'Gold and silver rates are not set yet. Estimates and purchases are blocked until the owner sets them.' : `Rates were last updated on ${new Date(r.setAt).toLocaleDateString('en-IN')}. Update today’s rates before billing.`}</span>
              {user.role === 'admin' && <button className="btn sm" onClick={() => go('rates')}>Set rates</button>}
            </div>
          )}
          <div className="wrap" key={current.key}>{current.el()}</div>
        </main>
      </div>
      {welcome && <Welcome info={welcome} onDone={() => setWelcome(null)} />}
      {toasts}
    </Ctx.Provider>
  );
}
