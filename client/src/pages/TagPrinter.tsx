import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { TagPreset, TagSettings } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Loading, Note, useApp } from '../ui/kit';
import { setTagCache } from './Inventory';

interface Info { settings: TagSettings; presets: TagPreset[]; platform: string }
interface Preview { png: string; tag: string; widthDots: number; heightDots: number; dpi: number; barWidthMm: number | null; warnings: string[] }
interface PrinterRow { name: string; driver?: string; port?: string; shared?: boolean; isDefault?: boolean; offline?: boolean }

const FIELDS: [keyof TagSettings['fields'], string][] = [
  ['shop', 'Shop name'], ['supplier', 'Supplier code (KANAGA-A1)'], ['name', 'Item name / type'], ['purity', 'Purity'], ['weights', 'Gross & net weight'], ['stone', 'Stone'],
  ['size', 'Size'], ['huid', 'HUID'], ['va', 'VA %'], ['making', 'Making charge'],
];

/**
 * Tag printer: the shape and size of the jewellery tag, what is printed on it, and how the printer is connected.
 * The picture on the right is exactly what the printer gets.
 */
export function TagPrinter() {
  const { toast, user } = useApp();
  const owner = user.role === 'admin';
  const [info, setInfo] = useState<Info | null>(null);
  const [s, setS] = useState<TagSettings | null>(null);
  const [saved, setSaved] = useState('');
  const [pv, setPv] = useState<Preview | null>(null);
  const [pvErr, setPvErr] = useState('');
  const [sample, setSample] = useState('');
  const [sampleId, setSampleId] = useState<number | undefined>();
  const [printers, setPrinters] = useState<PrinterRow[] | null>(null);
  const [busy, setBusy] = useState('');
  const timer = useRef(0);

  useEffect(() => {
    api<Info>('/tag-printer').then((r) => { setInfo(r); setS(r.settings); setSaved(JSON.stringify(r.settings)); }).catch((e) => toast(e.message, 'err'));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!s) return;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api<Preview>('/tag-printer/preview', { method: 'POST', body: { settings: s, productId: sampleId } })
        .then((r) => { setPv(r); setPvErr(''); }).catch((e) => setPvErr(e.message));
    }, 250);
  }, [s, sampleId]);

  if (!info || !s) return <Loading />;
  const set = <K extends keyof TagSettings>(k: K, v: TagSettings[K]) => setS((x) => ({ ...x!, [k]: v, ...(k === 'widthMm' || k === 'heightMm' || k === 'tailMm' || k === 'shape' || k === 'fold' ? { preset: 'custom' } : {}) }));
  const setNum = (k: keyof TagSettings) => (e: React.ChangeEvent<HTMLInputElement>) => set(k as any, e.target.value as any);
  const dirty = JSON.stringify(s) !== saved;
  const usePreset = (key: string) => {
    const p = info.presets.find((x) => x.key === key);
    if (!p) { setS({ ...s, preset: 'custom' }); return; }
    setS({ ...s, preset: p.key, shape: p.shape, widthMm: p.widthMm, heightMm: p.heightMm, tailMm: p.tailMm, fold: p.fold });
  };

  async function save() {
    setBusy('save');
    try {
      const r = await api<Info>('/tag-printer', { method: 'PUT', body: { settings: s } });
      setInfo(r); setS(r.settings); setSaved(JSON.stringify(r.settings)); setTagCache(r.settings);
      toast('Tag printer settings saved', 'ok');
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(''); }
  }
  async function act(kind: 'test' | 'calibrate') {
    setBusy(kind);
    try {
      await api(`/tag-printer/${kind}`, { method: 'POST', body: { settings: s } });
      toast(kind === 'test' ? 'Test tag sent. Check that the frames sit inside the tag.' : 'Sent. The printer feeds a few tags to measure them.', 'ok');
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(''); }
  }
  async function findPrinters() {
    setBusy('list');
    try { setPrinters(await api<PrinterRow[]>('/tag-printer/printers')); } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(''); }
  }
  async function pickSample() {
    if (!sample.trim()) { setSampleId(undefined); return; }
    try { const r = await api<{ product: { id: number } }>(`/products/scan/${encodeURIComponent(sample.trim())}`); setSampleId(r.product.id); }
    catch (e: any) { toast(e.message, 'err'); }
  }
  const nudge = (k: 'offsetXmm' | 'offsetYmm', d: number) => set(k, Math.round((Number(s[k]) + d) * 10) / 10);
  const win = info.platform === 'win32';

  return (
    <div className="tp">
      <div className="tp-preview card">
        <div className="card-h"><h3>Tag preview</h3><span className="small muted">{pv ? `${pv.tag} · ${s.widthMm} × ${s.heightMm} mm · ${pv.dpi} dpi` : ''}</span></div>
        <div className="card-b">
          {pv ? <img className="tp-img" src={`data:image/png;base64,${pv.png}`} alt={`Tag ${pv.tag} as it will print`} /> : <Loading />}
          {pvErr && <Note kind="b">{pvErr}</Note>}
          <div className="tp-facts small">
            {pv?.barWidthMm && <span>Barcode bar width <b>{pv.barWidthMm} mm</b></span>}
            <span>Grey = tag outline · dotted = printable area{s.shape === 'rattail' && s.fold ? ' · dashed = fold' : ''}</span>
          </div>
          {pv?.warnings.map((w) => <Note key={w} kind={/one printer dot/.test(w) ? 'i' : 'w'}>{w}</Note>)}
          <div className="row mt">
            <input className="in" style={{ maxWidth: 200 }} placeholder="Preview another tag no." value={sample} onChange={(e) => setSample(e.target.value.toUpperCase())} onKeyDown={(e) => { if (e.key === 'Enter') pickSample(); }} aria-label="Tag number to preview" />
            <button className="btn sm" onClick={pickSample}>Show</button>
          </div>
        </div>
        <div className="card-b tp-actions">
          <Btn className="pri" busy={busy === 'save'} disabled={!dirty} onClick={save}><Icon name="check" />{dirty ? 'Save settings' : 'Saved'}</Btn>
          {s.connection !== 'pdf' && <>
            <Btn busy={busy === 'test'} onClick={() => act('test')}><Icon name="print" />Print test tag</Btn>
            <Btn busy={busy === 'calibrate'} onClick={() => act('calibrate')}>Measure tags (after a new roll)</Btn>
          </>}
          {s.connection === 'pdf' && <span className="small muted">Tags print as a PDF from the browser. Connect the printer to the server below for one-click printing.</span>}
        </div>
      </div>

      <div className="grid">
        <div className="card"><div className="card-h"><h3>Tag</h3></div><div className="card-b">
          <label className="f"><span>Tag type</span>
            <select className="in" value={info.presets.some((p) => p.key === s.preset) ? s.preset : 'custom'} onChange={(e) => usePreset(e.target.value)}>
              {info.presets.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              <option value="custom">Custom size</option>
            </select></label>
          <div className="grid g3 tight">
            <label className="f"><span>Shape</span><select className="in" value={s.shape} onChange={(e) => set('shape', e.target.value as TagSettings['shape'])}>
              <option value="rattail">Rat-tail (flag + tail)</option><option value="dumbbell">Dumbbell (two heads)</option><option value="plain">Plain label</option></select></label>
            <label className="f"><span>Full length (mm)</span><input className="in r" inputMode="decimal" value={s.widthMm} onChange={setNum('widthMm')} /></label>
            <label className="f"><span>Height (mm)</span><input className="in r" inputMode="decimal" value={s.heightMm} onChange={setNum('heightMm')} /></label>
            {s.shape !== 'plain' && <label className="f"><span>{s.shape === 'rattail' ? 'Tail length (mm)' : 'Middle strip (mm)'}</span><input className="in r" inputMode="decimal" value={s.tailMm} onChange={setNum('tailMm')} /></label>}
            {s.shape === 'rattail' && <label className="f"><span>Tail comes out on the</span><select className="in" value={s.tailSide} onChange={(e) => set('tailSide', e.target.value as 'left' | 'right')}><option value="left">Left</option><option value="right">Right</option></select></label>}
            <label className="f"><span>Gap between tags (mm)</span><input className="in r" inputMode="decimal" value={s.gapMm} onChange={setNum('gapMm')} /></label>
          </div>
          {s.shape === 'rattail' && <label className="chk"><input type="checkbox" checked={s.fold} onChange={(e) => set('fold', e.target.checked)} /><span>Flag is folded in half around the tail (printed on both halves)</span></label>}
          <p className="hint-row">Measure one tag with a ruler: full length = flag + tail, height = the flag’s short side. Tail side = where the tail is as the tag comes out of the printer, looking at the printer’s front.</p>
        </div></div>

        <div className="card"><div className="card-h"><h3>What is printed</h3></div><div className="card-b">
          <div className="tp-fields">{FIELDS.map(([k, l]) => (
            <label key={k} className="chk"><input type="checkbox" checked={s.fields[k]} onChange={(e) => setS({ ...s, fields: { ...s.fields, [k]: e.target.checked } })} /><span>{l}</span></label>))}</div>
          <div className="grid g3 tight mt">
            <label className="f"><span>Text size</span><select className="in" value={s.textSize} onChange={(e) => set('textSize', e.target.value as TagSettings['textSize'])}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label>
            {(s.shape === 'dumbbell' || (s.shape === 'rattail')) && <label className="f"><span>Barcode on</span><select className="in" value={s.barcodeFace} onChange={(e) => set('barcodeFace', e.target.value as 'tail' | 'far')}>
              <option value="tail">{s.shape === 'dumbbell' ? 'Left head' : 'Half by the tail'}</option><option value="far">{s.shape === 'dumbbell' ? 'Right head' : 'Other half'}</option></select></label>}
            <label className="f"><span>Edge margin (mm)</span><input className="in r" inputMode="decimal" value={s.marginMm} onChange={setNum('marginMm')} /></label>
          </div>
          <p className="hint-row">VA and making are off by default because customers see the tag. The software always keeps every detail of the piece.</p>
        </div></div>

        <div className="card"><div className="card-h"><h3>Printer</h3></div><div className="card-b">
          {!owner && <Note kind="i">Only the owner can change how the printer is connected. You can change the tag, what is printed, darkness and position.</Note>}
          <label className="f"><span>How is the tag printer connected?</span>
            <select className="in" value={s.connection} disabled={!owner} onChange={(e) => set('connection', e.target.value as TagSettings['connection'])}>
              <option value="pdf">PDF from the browser (any printer)</option>
              <option value="windows">{win ? 'Printer on the server computer (USB)' : 'Printer on the server (CUPS queue)'}</option>
              <option value="network">Network printer (IP address)</option>
            </select></label>
          {s.connection === 'windows' && <>
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <label className="f" style={{ flex: 1, marginBottom: 0 }}><span>Printer name (as in Windows “Printers & scanners”)</span>
                <input className="in" list="kj-printers" value={s.printerName} disabled={!owner} placeholder="e.g. TVS LP 46 NEO" onChange={(e) => set('printerName', e.target.value)} /></label>
              {owner && <Btn busy={busy === 'list'} onClick={findPrinters}>Find printers</Btn>}
            </div>
            <datalist id="kj-printers">{(printers || []).map((p) => <option key={p.name} value={p.name}>{[p.driver, p.port].filter(Boolean).join(' · ')}</option>)}</datalist>
            {printers && (printers.length ? <div className="tp-printers">{printers.map((p) => (
              <button key={p.name} type="button" className={`btn sm ${p.name === s.printerName ? 'on' : ''}`} onClick={() => set('printerName', p.name)}>{p.name}{p.offline ? ' (offline)' : ''}</button>))}</div>
              : <Note kind="w">No printers found on the server computer.</Note>)}
            <p className="hint-row">A printer plugged into another computer: share it in Windows and type <b>\\COMPUTER-NAME\SHARE-NAME</b> here.</p>
          </>}
          {s.connection === 'network' && <div className="grid g2 tight">
            <label className="f"><span>Printer IP address</span><input className="in" value={s.host} disabled={!owner} placeholder="192.168.1.50" onChange={(e) => set('host', e.target.value.trim())} /></label>
            <label className="f"><span>Port</span><input className="in r" inputMode="numeric" value={s.port} disabled={!owner} onChange={setNum('port')} /></label>
          </div>}
          {s.connection !== 'pdf' && <>
            <div className="grid g3 tight">
              <label className="f"><span>Printer language</span><select className="in" value={s.language} onChange={(e) => set('language', e.target.value as 'zpl' | 'tspl')}>
                <option value="zpl">ZPL – TVS LP 46 Neo / Dlite, Zebra</option><option value="tspl">TSPL – TSC, TVS LP 46 Lite / Plus</option></select></label>
              <label className="f"><span>Resolution</span><select className="in" value={s.dpi} onChange={(e) => set('dpi', Number(e.target.value) as 203 | 300)}><option value={203}>203 dpi (TVS LP 46 Neo)</option><option value={300}>300 dpi</option></select></label>
              <label className="f"><span>Tag roll has</span><select className="in" value={s.media} onChange={(e) => set('media', e.target.value as TagSettings['media'])}>
                <option value="gap">Gaps between tags</option><option value="mark">Black marks</option><option value="printer">Use the printer’s setting</option></select></label>
              <label className="f"><span>Darkness (0–30)</span><input className="in r" inputMode="numeric" value={s.darkness} onChange={setNum('darkness')} /></label>
              <label className="f"><span>Speed (inch/s)</span><select className="in" value={s.speed} onChange={(e) => set('speed', Number(e.target.value))}>{[1, 2, 3, 4, 5, 6].map((v) => <option key={v} value={v}>{v}{v === 3 ? ' – best for small tags' : ''}</option>)}</select></label>
              <label className="f"><span>Copies of each tag</span><select className="in" value={s.copies} onChange={(e) => set('copies', Number(e.target.value))}>{[1, 2, 3].map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
            </div>
            <div className="sec-t mt">Position on the tag</div>
            <div className="tp-nudge">
              <span>Left / right <b className="num">{Number(s.offsetXmm).toFixed(1)} mm</b></span>
              <button className="btn sm" onClick={() => nudge('offsetXmm', -0.5)} aria-label="Move left">◀ 0.5</button>
              <button className="btn sm" onClick={() => nudge('offsetXmm', 0.5)} aria-label="Move right">0.5 ▶</button>
              <span>Up / down <b className="num">{Number(s.offsetYmm).toFixed(1)} mm</b></span>
              <button className="btn sm" onClick={() => nudge('offsetYmm', -0.25)} aria-label="Move up">▲ 0.25</button>
              <button className="btn sm" onClick={() => nudge('offsetYmm', 0.25)} aria-label="Move down">0.25 ▼</button>
            </div>
            <label className="chk"><input type="checkbox" checked={s.rotate180} onChange={(e) => set('rotate180', e.target.checked)} /><span>Print upside down (turn on if the tail ends up on the wrong side)</span></label>
            <p className="hint-row">Print a test tag: the thin frames must sit inside the flag. If they are off, move the print with the arrows, save and test again. After loading a new roll, press “Measure tags”.</p>
          </>}
        </div></div>
      </div>
    </div>
  );
}
