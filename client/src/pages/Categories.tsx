import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Category, ProductType } from '../lib/types';
import { Icon } from '../ui/Icon';
import { Btn, Empty, Loading, Modal, Note, useApp } from '../ui/kit';
import { reloadCategories, useCategories } from './Inventory';

/** A free tag code for a new category: first letters of the words (Toe ring → TR), else more letters of the name. */
function suggestCode(name: string, taken: Set<string>) {
  const words = name.toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const letters = words.join('');
  const tries = [
    words.length > 1 ? words[0][0] + words[1][0] : letters.slice(0, 2),
    ...Array.from(letters.slice(1), (ch) => letters[0] + ch),
    ...(words.length > 2 ? [words[0][0] + words[1][0] + words[2][0]] : []),
    ...Array.from(letters.slice(2), (ch) => letters.slice(0, 2) + ch),
  ].filter((c) => /^[A-Z]{2,3}$/.test(c));
  return tries.find((c) => !taken.has(c)) || '';
}

function CategoryModal({ c, all, onClose }: { c: Category | null; all: Category[]; onClose: () => void }) {
  const { toast } = useApp();
  // the code is in tag numbers once a piece was given one, so it stays
  const fixed = !!c && (c.pieces > 0 || c.lastTag != null);
  const taken = new Set(all.filter((x) => x.code !== c?.code).map((x) => x.code));
  const [name, setName] = useState(c?.name || '');
  const [code, setCode] = useState(c?.code || '');
  const [typed, setTyped] = useState(!!c);
  const [active, setActive] = useState(c?.active ?? true);
  const [busy, setBusy] = useState(false);
  const shown = typed ? code : suggestCode(name, taken);
  async function save() {
    if (!name.trim()) return toast('Enter the category name', 'err');
    if (!/^[A-Z]{2,3}$/.test(shown)) return toast('Tag code: 2 or 3 letters', 'err');
    setBusy(true);
    try {
      await api(c ? `/product-categories/${c.code}` : '/product-categories', { method: c ? 'PUT' : 'POST', body: { name, code: shown, active } });
      await reloadCategories();
      toast(c ? `${name.trim()} saved` : `${name.trim()} added – tag numbers ${shown}00001 …`, 'ok');
      onClose();
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <Modal title={c ? `Edit ${c.name}` : 'Add category'} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><Btn className="pri" busy={busy} onClick={save}><Icon name="check" />Save</Btn></>}>
      <label className="f"><span>Category name *</span><input className="in" autoFocus value={name} maxLength={40} placeholder="e.g. Toe ring" onChange={(e) => setName(e.target.value)} /></label>
      {fixed ? (
        <div className="f"><span>Tag code</span><div className="calc-box num"><b>{c!.code}</b> <span className="small muted">· tag numbers {c!.code}00001 … · fixed</span></div></div>
      ) : (
        <label className="f"><span>Tag code * <span className="muted" style={{ fontWeight: 500 }}>(2 or 3 letters – every tag number starts with it)</span></span>
          <input className="in" value={shown} maxLength={3} style={{ textTransform: 'uppercase' }} onChange={(e) => { setTyped(true); setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, '')); }} />
          {shown && <span className={`small ${taken.has(shown) ? 'warn-t' : 'muted'}`}>{taken.has(shown) ? `${shown} is already used` : `Tag numbers: ${shown}00001, ${shown}00002 …`}</span>}</label>
      )}
      {c && <label className="chk"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /><span>Switched on – shows when stock comes in</span></label>}
    </Modal>
  );
}

function TypeModal({ cat, t, onClose }: { cat: Category; t: ProductType | null; onClose: () => void }) {
  const { toast } = useApp();
  const [name, setName] = useState(t?.name || '');
  const [active, setActive] = useState(t?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  async function save(another: boolean) {
    if (!name.trim()) return toast('Enter the type name', 'err');
    setBusy(true);
    try {
      await api(t ? `/product-types/${t.id}` : '/product-types', { method: t ? 'PUT' : 'POST', body: { category: cat.code, name, active } });
      await reloadCategories();
      toast(t ? `${name.trim()} saved` : `${name.trim()} added to ${cat.name}`, 'ok');
      if (another) { setAdded((a) => [...a, name.trim()]); setName(''); } else onClose();
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  }
  return (
    <Modal title={t ? `Edit type · ${t.name}` : `Add a type of ${cat.name}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{added.length ? 'Done' : 'Cancel'}</button>
        {!t && <Btn busy={busy} onClick={() => save(true)}><Icon name="plus" />Save &amp; add another</Btn>}
        <Btn className="pri" busy={busy} onClick={() => save(false)}><Icon name="check" />Save</Btn></>}>
      <label className="f"><span>Type name *</span><input className="in" autoFocus value={name} maxLength={60} placeholder={`e.g. Ladies ${cat.name.toLowerCase()}`}
        onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !t) { e.preventDefault(); save(true); } }} /></label>
      {added.length > 0 && <p className="small muted" style={{ marginTop: 0 }}>Added: {added.join(', ')}</p>}
      {t && <label className="chk"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /><span>Switched on – shows when stock comes in</span></label>}
      {!t && !cat.types.length && <p className="small muted" style={{ margin: 0 }}>Once {cat.name} has a type, every new {cat.name.toLowerCase()} entered needs one.</p>}
    </Modal>
  );
}

/** Categories (each with the code that starts its tag numbers) and the types under them. Inventory and owner. */
export function Categories() {
  const cats = useCategories();
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { reloadCategories().catch(() => undefined).finally(() => setLoaded(true)); }, []);
  const [edit, setEdit] = useState<Category | 'new' | null>(null);
  const [typeEdit, setTypeEdit] = useState<{ cat: Category; t: ProductType | null } | null>(null);
  const [all, setAll] = useState(false);
  const rows = cats.filter((c) => all || c.active);
  return (
    <>
      <div className="card">
        <div className="card-h">
          <div className="filters"><label className="chk" style={{ margin: 0 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /><span>Show switched-off</span></label></div>
          <div className="sp"><button className="btn sm pri" onClick={() => setEdit('new')}><Icon name="plus" />Add category</button></div>
        </div>
        {!loaded && !cats.length ? <Loading /> : !rows.length ? <Empty icon="list" text="No categories" /> : (
          <div className="scroll"><table className="t cat-t">
            <thead><tr><th>Category</th><th>Tag code</th><th>Types</th><th className="r">In stock</th><th /></tr></thead>
            <tbody>{rows.map((c) => (
              <tr key={c.code} className={c.active ? '' : 'muted'}>
                <td><b>{c.name}</b>{!c.active && <div className="small warn-t">Switched off</div>}</td>
                <td className="num"><b>{c.code}</b><div className="small muted">{c.lastTag ? `last ${c.code}${String(c.lastTag).padStart(5, '0')}` : `${c.code}00001 …`}</div></td>
                <td><div className="type-chips">
                  {c.types.filter((t) => all || t.active).map((t) => (
                    <button key={t.id} type="button" className={`type-chip ${t.active ? '' : 'off'}`} title={`Edit ${t.name}`} onClick={() => setTypeEdit({ cat: c, t })}>{t.name}</button>))}
                  <button type="button" className="linkbtn" onClick={() => setTypeEdit({ cat: c, t: null })}>+ Add type</button>
                </div></td>
                <td className="r num">{c.inStock}</td>
                <td className="r acts"><button className="btn sm" onClick={() => setEdit(c)}>Edit</button></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
      <Note kind="i">A category’s tag code starts its tag numbers (Ring RG → RG00001). When a category has types, every new piece of it needs a type. Switching a category or type off hides it from new stock entries; pieces already entered keep it. Nothing here is ever deleted.</Note>
      {edit && <CategoryModal c={edit === 'new' ? null : edit} all={cats} onClose={() => setEdit(null)} />}
      {typeEdit && <TypeModal cat={typeEdit.cat} t={typeEdit.t} onClose={() => setTypeEdit(null)} />}
    </>
  );
}
