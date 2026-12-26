// KOT ENTRY, KOT ALTERATION and the KOT view with its action bar, plus the touch item buttons.
import { esc, h, toast, today } from './ui.ts';
import { popList, margConfirm, notExist } from './margui.ts';
import { itemForm } from './masters.ts';
import { canAction, canDelete, NO_DELETE, seeCost } from './session.ts';
import {
  rest, r2, f2, dmy, hm, fail, machine, changed, greenAsk, titleAsk, pendingAlert, fieldsPop, printingBar, preview, kotSlip, packingSlip, entryShell, paintFoot,
  paintLevies, askDiscount, askWaiterFoot, lineCalc, totalsOf, type ERow, type Kot, type LastBill, type RItem, type RTable, type Shell, type Waiter,
} from './restcommon.ts';
import { company } from './restaurant.ts';

export interface KotSettings { ask_waiter: string; touch_billing: string; touch_items: string; virtual_keyboard: string; terms: string; thanks: string }
const blank = (): ERow => ({ name: '', qty: 0, rate: 0, gst: 0, mrp: 0 });

// ------------------------------------------------------------------ pickers
export async function pickWaiter(last: number | null): Promise<Waiter | null> {
  const list = await rest<Waiter[]>('/waiters');
  // Marg opens on the waiter of the table's previous KOT, else on a blank first row.
  let rows = last ? [...list].sort((a, b) => Number(b.id === last) - Number(a.id === last)) : [{ id: 0, name: '', active: 1 }, ...list];
  return popList<Waiter>({
    title: 'WAITER', rows, search: (r) => r.name, showHeader: false, width: '560px', findLabel: 'Find ? >>', cols: [{ title: 'Name', get: (r) => r.name || '\u00a0' }], foot: askWaiterFoot,
    onKey: (k, _c, pop) => {
      const find = document.activeElement as HTMLInputElement | null;
      const all = () => { if (find?.closest('.marg-find')) find.value = ''; pop.setRows(rows); };
      if (k === 'F2') { newWaiter().then(async (ok) => { if (ok) { rows = await rest('/waiters'); all(); } }).catch(fail); return true; }
      if (k === 'F7') { all(); return true; }
      return false;
    },
  });
}
export async function newWaiter(cur?: Waiter): Promise<boolean> {
  const v = await fieldsPop('WAITER', [{ name: 'name', label: 'Name', value: cur?.name ?? '', width: '320px' }, { name: 'commission', label: 'Commission %', value: String(cur?.commission || 0), num: true, width: '80px' }], { check: (x) => (x.name ? undefined : 'Waiter name is required') });
  if (!v) return false;
  await rest(cur ? `/waiters/${cur.id}` : '/waiters', cur ? 'PUT' : 'POST', v);
  return true;
}
const rack = (r: RItem) => { try { return (JSON.parse(r.details || '{}') as Record<string, string>).rack || '-'; } catch { return '-'; } };
export async function pickItem(typed: () => string): Promise<RItem | null> {
  const rows = await rest<RItem[]>('/items'), initial = typed();   // read after loading: fast typing goes on meanwhile
  // popList selects the typed letters; put the cursor behind them so the next letter adds to the search.
  const popup = popList<RItem>({
    title: 'ITEMS', rows, search: (r) => r.name, width: '980px', findLabel: 'Find Name ? >>', initial, detailCols: 3,
    cols: [{ title: 'DESCRIPTION', get: (r) => r.name.toUpperCase(), width: '58%' }, { title: 'STOCK', get: (r) => (r.stock ? r2(r.stock) : '-'), num: true, width: '13%' },
      { title: 'UNIT', get: (r) => r.unit, width: '10%' }, { title: 'RATE-A', get: (r) => f2(r.sale_rate), num: true, width: '19%' }],
    detail: (r) => !r ? '' : `<div>PurRate: <b>${seeCost() ? f2(r.purchase_rate) : ''}</b></div><div>M.R.P. : <b>${f2(r.mrp)}</b></div><div>Group &nbsp;: <b>${esc(r.company ?? '')}</b></div>
      <div>Cost &nbsp;&nbsp;: <b>${seeCost() ? f2(r.purchase_rate) : ''}</b></div><div>Rate &nbsp;&nbsp;: <b>${f2(r.sale_rate)}</b></div><div>Categor: &nbsp; HSN/SAC: <b>${esc(r.hsn ?? '')}</b></div>
      <div>Margin%:</div><div>Tax-T &nbsp;: <b>${f2(r.gst_rate)}</b></div><div>Mfr. &nbsp;&nbsp;:</div>
      <div>W/oDeal:</div><div>F.Rate : <b>${f2(r.sale_rate * (1 + r.gst_rate / 100))}</b></div><div>Conv. &nbsp;: 0 &nbsp; BOX : 0</div>
      <div>PurDeal:</div><div>Deal[F]:</div><div>Barcode:</div><div>PurDisc:</div><div>Scheme : 0</div><div>Rack No: ${esc(rack(r))}</div>`,
    foot: '<span><b>F2</b>-New</span><span><b>F3</b>-Modify</span><span><b>F4</b>-Reg.</span><span><b>?</b>-Filter</span>',
    onKey: (k, cur, pop) => {
      const reload = async (i: unknown) => { if (i) pop.setRows(await rest('/items')); };
      if ((k === 'F2' || k === 'F3') && !canAction('item.add')) { toast('Access denied — your role cannot change items', true); return true; }
      if (k === 'F2') { itemForm({ name: initial.toUpperCase() }).then(reload).catch(fail); return true; }
      if (k === 'F3' && cur) { itemForm(cur as any).then(reload).catch(fail); return true; }
      if (k === 'F4' && cur) { if (canAction('item.register')) import('./masters.ts').then((m) => m.itemRegister(cur as any)).catch(fail); return true; }
      return false;
    },
  });
  setTimeout(() => { const i = document.activeElement as HTMLInputElement; if (initial && i?.closest('.marg-find')) i.setSelectionRange(i.value.length, i.value.length); }, 0);
  return popup;
}
/** `pct` = the table's Extra Charge %, already on every rate of that table. */
export const rowOf = (i: RItem, pct = 0): ERow => ({ item_id: i.id, name: i.name.toUpperCase(), qty: 1, rate: r2(i.sale_rate * (1 + pct / 100)), gst: i.gst_rate, mrp: i.mrp, stock: i.stock });

/** Home Delivery : No / Yes; Yes asks where to. Null = Esc. */
export async function askDelivery(cur: { on: boolean; name: string; mobile: string; address: string }) {
  const v = await fieldsPop('DELIVERY', [{ name: 'on', label: 'Home Delivery', options: ['No', 'Yes'], value: cur.on ? 'Yes' : 'No' }], { width: '320px' });
  if (!v) return null;
  if (v.on === 'No') return { on: false, name: '', mobile: '', address: '' };
  const a = await fieldsPop('DELIVERY', [{ name: 'name', label: 'Cus. Name', value: cur.name }, { name: 'mobile', label: 'Mobile', value: cur.mobile }, { name: 'address', label: 'Address', value: cur.address }], { width: '560px' });
  return a ? { on: true, name: a.name.toUpperCase(), mobile: a.mobile, address: a.address.toUpperCase() } : null;
}

// ------------------------------------------------------------------ the editable grid, shared by KOT and bill conversion
export interface Grid { rows: ERow[]; paint: () => void; focus: () => void; add: (r: ERow) => void; edit: () => void; cur: () => ERow; key: (e: KeyboardEvent, k: string) => boolean; commit: () => boolean }
export function editGrid(s: Shell, o: { alter: boolean; charge?: number; hint?: string; mark?: boolean; onPaint: (cur: ERow, editing: boolean) => void; onEnd: () => void; onHint?: () => void }): Grid {
  const g: { r: number; c: 'name' | 'qty' | 'rate' } = { r: 0, c: 'name' };
  const rows: ERow[] = [blank()];
  let busy = false;
  const inp = () => s.tbody.querySelector('input') as HTMLInputElement | null;
  const paint = () => {
    s.tbody.innerHTML = rows.map((r, i) => {
      const on = i === g.r;
      if (!r.item_id) return on ? `<tr class="act" data-r="${i}"><td colspan="4"><input data-c="name" autocomplete="off" placeholder="${i === 0 ? esc(o.hint ?? '') : ''}"></td></tr>` : `<tr data-r="${i}"><td></td><td></td><td></td><td></td></tr>`;
      const cell = (c: 'qty' | 'rate', v: string) => `<td class="n" data-c="${c}">${on && g.c === c ? `<input data-c="${c}" value="${v}" inputmode="decimal" autocomplete="off">` : v}</td>`;
      if (r.deleted) return `<tr class="del${on ? ' cur' : ''}" data-r="${i}"><td>${esc(r.name)}</td><td class="n">-</td><td class="n">Deleted -</td><td></td></tr>`;
      return `<tr class="${on ? 'cur' : ''}" data-r="${i}"><td>${esc(r.name)}${o.mark && r.kot_id ? '<em>#</em>' : ''}</td>${cell('qty', String(r.qty))}${cell('rate', f2(r.rate))}<td class="n">${f2(lineCalc(r).amount)}</td></tr>`;
    }).join('') + '<tr><td></td><td></td><td></td><td></td></tr>'.repeat(Math.max(0, 14 - rows.length));
    o.onPaint(rows[g.r], !!rows[g.r]?.item_id);
    const el = inp();
    if (el) { el.focus(); el.select(); } else { s.tbody.tabIndex = -1; s.tbody.focus(); }
    s.tbody.querySelector(`tr[data-r="${g.r}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const at = (r: number, c: typeof g.c = 'name') => { g.r = Math.max(0, Math.min(rows.length - 1, r)); g.c = c; paint(); };
  /** Takes what is typed in the open cell. False (and stays there) when it is not a valid number. */
  const commit = () => {
    const el = inp(), r = rows[g.r];
    if (!el || g.c === 'name' || !r.item_id) return true;
    const v = Number(el.value);
    if (!Number.isFinite(v) || (g.c === 'qty' ? v <= 0 : v < 0) || el.value.trim() === '') { toast(g.c === 'qty' ? 'Enter a quantity more than 0' : 'Enter a rate', true); el.select(); return false; }
    r[g.c] = g.c === 'qty' ? Math.round(v * 1000) / 1000 : r2(v);
    return true;
  };
  const put = (it: RItem) => {
    const old = rows[g.r];
    rows[g.r] = { ...rowOf(it, o.charge), kot_id: old?.kot_id };
    if (rows[rows.length - 1].item_id) rows.push(blank());
    at(g.r, 'qty');
  };
  const pick = async (t: string) => {
    if (busy) return;
    busy = true;
    const el = g.c === 'name' ? inp() : null;
    if (el) el.value = t;
    try { const it = await pickItem(() => el?.value.trim() || t); if (it) put(it); else paint(); } catch (e) { fail(e); } finally { busy = false; }
  };
  const remove = () => {
    const r = rows[g.r];
    if (!r.item_id) return;
    if (o.alter) r.deleted = !r.deleted; else rows.splice(g.r, 1);
    at(o.alter ? g.r + 1 : g.r);
  };
  // Phone / tablet keyboards and paste give text without key presses.
  s.tbody.addEventListener('input', (e) => { const el = e.target as HTMLInputElement; if (el.dataset.c === 'name' && el.value.trim()) pick(el.value.trim()); });
  s.tbody.addEventListener('mousedown', (e) => {
    const tr = (e.target as HTMLElement).closest('tr[data-r]') as HTMLElement | null;
    if (!tr || (e.target as HTMLElement).tagName === 'INPUT') return;
    e.preventDefault();
    if (!commit()) return;
    const i = Number(tr.dataset.r), c = ((e.target as HTMLElement).closest('td') as HTMLElement | null)?.dataset.c as 'qty' | 'rate' | undefined;
    if (rows[i].item_id) at(i, rows[i].deleted ? 'name' : c ?? 'name'); else if (g.r === i) pick(''); else at(i);
  });
  return {
    rows, paint, commit, focus: () => at(rows.findIndex((r) => !r.item_id)), cur: () => rows[g.r],
    add: (r) => { if (!commit()) return; const i = rows.length - 1; rows.splice(i, 0, r); at(rows.length - 1); },
    edit: () => { if (rows[g.r]?.item_id && !rows[g.r].deleted) at(g.r, 'qty'); },
    key: (_e, k) => {
      const r = rows[g.r];
      if (busy) return !(k.length === 1 || k === 'Space' || k === 'Backspace');   // the item list is loading: letters still go into the row
      if (k === 'End' || k === 'F10' || k === 'Ctrl+W') { if (commit()) o.onEnd(); return true; }
      if (k === 'Ctrl+Delete' || k === 'Shift+Delete' || (k === 'Delete' && g.c === 'name' && r.item_id)) { remove(); return true; }
      if (g.c !== 'name') {
        if (k === 'Enter') { if (commit()) at(g.r + 1); return true; }
        if (k === 'Tab') { if (commit()) at(g.r, g.c === 'qty' ? 'rate' : 'qty'); return true; }
        if (k === 'ArrowUp' || k === 'ArrowDown') { if (commit()) at(g.r + (k === 'ArrowUp' ? -1 : 1)); return true; }
        if (k === 'Escape') { at(g.r); return true; }
        return false;
      }
      if (k === 'ArrowUp' || k === 'ArrowDown') { at(g.r + (k === 'ArrowUp' ? -1 : 1)); return true; }
      if (r.item_id) {
        if (k === 'Enter' || k === 'ArrowRight' || k === 'Tab') { if (!r.deleted) at(g.r, 'qty'); return true; }
        if (k.length === 1 && /[A-Z0-9]/.test(k) && !r.deleted) { pick(k); return true; }
        return false;
      }
      if (k === 'ArrowLeft' && g.r === 0 && o.onHint) { o.onHint(); return true; }
      if (k === 'Enter') { if (rows.some((x) => x.item_id)) o.onEnd(); else pick(''); return true; }
      if (k === '?' || (k.length === 1 && k !== ' ')) { pick(k === '?' ? '' : k); return true; }
      return false;
    },
  };
}

// ------------------------------------------------------------------ touch item buttons
interface TouchItem { id: number; name: string; company: string; sale_rate: number; mrp: number; gst_rate: number }
/** Quantity by finger or keyboard. Null = cancelled. */
export function qtyPad(title: string, def = 1): Promise<number | null> {
  return new Promise((resolve) => {
    import('./ui.ts').then(({ openWin }) => {
      const w = openWin('QTY', 'small');
      w.el.className = 'win marg rest rest-box rest-pad';
      w.el.querySelector('.win-title')?.remove(); w.setFoot('');
      w.body.innerHTML = `<div class="cap">${esc(title)}</div><div class="disp">${def}</div><div class="keys">${['7', '8', '9', '4', '5', '6', '1', '2', '3', '0', '.', 'C'].map((k) => `<button type="button" data-k="${k}">${k}</button>`).join('')}
        <button type="button" data-k="Escape" class="no">Cancel</button><button type="button" data-k="Enter" class="ok">Enter</button></div>`;
      let v = String(def), fresh = true, done = false;
      const finish = (n: number | null) => { if (done) return; done = true; w.close(); resolve(n); };
      const press = (k: string) => {
        if (k === 'Escape') return finish(null);
        if (k === 'Enter') { const n = Number(v); if (n > 0) finish(Math.round(n * 1000) / 1000); else toast('Enter a quantity more than 0', true); return; }
        if (k === 'C') v = ''; else if (k === 'Backspace') v = v.slice(0, -1); else if (/^[\d.]$/.test(k)) v = (fresh ? '' : v) + (k === '.' && !fresh && v.includes('.') ? '' : k);
        fresh = false;
        w.body.querySelector('.disp')!.textContent = v || '0';
      };
      w.body.addEventListener('mousedown', (e) => e.preventDefault());
      w.body.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest('button'); if (b) press(b.dataset.k!); });
      w.onKey = (_e, k) => { press(k); return true; };
      w.onClose = () => finish(null);
    });
  });
}
/** A tap on Save does what End/F10 does: it saves, or while the discount is asked it goes on. */
export const tapSave = (s: Shell) => { s.w.onKey?.(new KeyboardEvent('keydown', { key: 'F10' }), 'F10'); };
async function touchPanel(s: Shell, set: KotSettings, g: Grid, busy: () => boolean, charge = 0) {
  const t = await rest<{ items: TouchItem[]; grouped: boolean }>('/touch');
  const [cols, per] = set.touch_items === '2' ? [3, 18] : [5, 40];
  let page = 0, group: string | null = null, showGroups = t.grouped;
  const gname = (i: TouchItem) => (i.company || 'GENERAL').toUpperCase();
  s.side.className = 'rest-side touch';
  const draw = () => {
    const groups = [...new Set(t.items.map(gname))].sort(), all = group == null ? t.items : t.items.filter((i) => gname(i) === group);
    const list: { id: string; label: string }[] = showGroups ? groups.map((x) => ({ id: `g:${x}`, label: x })) : all.map((i) => ({ id: `i:${i.id}`, label: i.name }));
    const last = Math.max(0, Math.ceil(list.length / per) - 1);
    page = Math.min(page, last);
    const view = list.slice(page * per, page * per + per);
    s.side.innerHTML = `<div class="tg" style="grid-template-columns:repeat(${cols},1fr);grid-template-rows:repeat(${per / cols},1fr)">${Array.from({ length: per }, (_x, i) => (view[i]
      ? `<button type="button" class="${showGroups ? 'grp' : ''}" data-id="${esc(view[i].id)}">${esc(view[i].label.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()))}</button>` : '<button type="button" disabled></button>')).join('')}</div>
      <div class="tb"><button type="button" data-a="group">Group</button><button type="button" data-a="prev" ${page ? '' : 'disabled'}>◀ Prev</button><button type="button" data-a="next" ${page < last ? '' : 'disabled'}>▶ Next</button>
      <button type="button" data-a="modify">✎ Modify</button><button type="button" data-a="save">💾 Save</button></div>`;
  };
  s.side.addEventListener('mousedown', (e) => e.preventDefault());   // the grid keeps the cursor
  s.side.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
    if (!b || b.disabled) return;
    const a = b.dataset.a, id = b.dataset.id ?? '';
    if (a === 'save') { tapSave(s); return; }
    if (busy()) return;   // the KOT is being saved: no more items
    if (a === 'group') { showGroups = !showGroups; group = null; page = 0; draw(); } else if (a === 'prev') { page--; draw(); } else if (a === 'next') { page++; draw(); } else if (a === 'modify') {
      const lines = g.rows.filter((r) => r.item_id && !r.deleted);
      const r = g.cur()?.item_id && !g.cur().deleted ? g.cur() : lines[lines.length - 1];
      if (!r) return;
      const what = await titleAsk(r.name, ['Qty', 'Delete', 'Exit']);
      if (what === 'Qty') { const n = await qtyPad(r.name, r.qty); if (n) r.qty = n; } else if (what === 'Delete') { if (s.w.el.classList.contains('is-alter')) r.deleted = true; else g.rows.splice(g.rows.indexOf(r), 1); }
      g.focus();
    } else if (id.startsWith('g:')) { group = id.slice(2); showGroups = false; page = 0; draw(); } else if (id.startsWith('i:')) {
      const it = t.items.find((x) => x.id === Number(id.slice(2)))!;
      const n = await qtyPad(it.name);
      if (n) g.add({ ...rowOf(it as unknown as RItem, charge), qty: n });
    }
  });
  draw();
}

// ------------------------------------------------------------------ KOT ENTRY / KOT ALTERATION
const printHtmlFor = (k: Kot, set: { terms: string; thanks: string }) => (what: string) =>
  what === 'Packing Slip' ? packingSlip(company().name, k) : what === 'Estm.' ? kotSlip('TAX INVOICE', company(), k, set) : what === 'Challan' ? kotSlip('CHALLAN', company(), k, set) : null;
const printKot = (k: Kot, set: { terms: string; thanks: string }) => printingBar('Challan', printHtmlFor(k, set), (copies) => { rest(`/kots/${k.id}/printed`, 'POST', { copies }).catch(() => undefined); });

/** New order for a table. Resolves when the screen is closed. */
export async function kotEntry(tableId: number): Promise<void> {
  const st = await rest<{ table: RTable; next_no: string; open: number; amount: number; last_waiter: number | null; last_bills: LastBill[]; settings: KotSettings }>(`/kot-start/${tableId}`);
  await kotScreen(st);
}
async function kotScreen(st: { table: RTable; next_no: string; open: number; amount: number; last_waiter: number | null; last_bills: LastBill[]; settings: KotSettings }, old?: Kot): Promise<void> {
  const s = entryShell(old ? 'KOT ALTERATION' : 'KOT ENTRY', 'kot', old ? 'Challan' : 'KOT');
  const closed = new Promise<void>((r) => { s.w.onClose = () => { clearTip(); r(); }; });
  let waiter: Waiter | null = old?.waiter_id ? { id: old.waiter_id, name: old.waiter ?? '', active: 1 } : null;
  let date = old?.date ?? today(), no = '', disc = old?.discount ?? 0, saving = false, touched = false;
  let del = { on: !!old?.home_delivery, name: old?.cust_name ?? '', mobile: old?.cust_mobile ?? '', address: old?.cust_address ?? '' };
  if (old) s.w.el.classList.add('is-alter');
  s.head({ name: `${st.table.code} ${st.table.name}`, no: old?.kot_no ?? st.next_no, date: dmy(date), type: 'LOCAL', waiter: waiter?.name });
  s.lastBills(st.last_bills);
  s.w.setFoot('<span><b>Enter</b>-Next</span><span><b>Del</b>-Delete Line</span><span><b>Tab</b>-Rate</span><span><b>F4</b>-Waiter</span><span><b>End/F10</b>-Save</span><span><b>Esc</b>-Exit</span>');
  const g = editGrid(s, {
    alter: !!old, charge: st.table.charge_pct, hint: '← key to change KOT No.', onEnd: () => { finish().catch(fail); }, onHint: () => { header().catch(fail); },
    onPaint: (cur, editing) => {
      const t = totalsOf(g.rows, disc);
      let extra: string | undefined;
      if (old && editing && !cur.deleted) {
        const c = lineCalc(cur), half = f2(cur.gst / 2).replace(/\.?0+$/, ''), kv = (k: string, v: string, cl = '') => `<div class="kv ${cl}"><span>${k}</span><b>${v}</b></div>`;
        const upto = r2(g.rows.slice(0, g.rows.indexOf(cur) + 1).filter((r) => r.item_id && !r.deleted).reduce((x, r) => x + lineCalc(r).amount, 0));
        extra = kv('Bill Value:', f2(old.total), 'bl') + kv('Total Upto:', f2(upto), 'gn') + kv('Amount :', f2(c.amount)) + kv(`SGST ${half}% :`, f2(c.tax / 2)) + kv(`CGST ${half}% :`, f2(c.tax / 2)) + kv('Balance :', String(r2(t.total - old.total)));
      }
      paintFoot(s, g.rows, cur, disc, { extra, balance: old ? r2(t.total - old.total) : undefined });
      s.value(t.sub);
      s.$('.qt').textContent = old ? `QT-${t.qty}(${t.live.length})/DY-0/LR-/CS-0` : '';
    },
  });
  const body = () => ({
    table_id: st.table.id, kot_no: no, date, waiter_id: waiter?.id || null, discount: disc, home_delivery: del.on, cust_name: del.name, cust_mobile: del.mobile, cust_address: del.address,
    machine: machine(), rev: old?.rev, lines: g.rows.filter((r) => r.item_id).map((r) => ({ item_id: r.item_id, qty: r.qty, rate: r.rate, is_deleted: !!r.deleted })),
  });
  let tip: HTMLElement | null = null;
  const clearTip = () => { tip?.remove(); tip = null; };
  async function header() {
    const v = await fieldsPop(old ? 'KOT ALTERATION' : 'KOT ENTRY', [{ name: 'no', label: 'KOT No.', value: no || old?.kot_no || st.next_no }, { name: 'date', label: 'Date', value: dmy(date), date: true }], { width: '360px' });
    if (v) { const base = old?.kot_no ?? st.next_no; no = v.no.toUpperCase() === base ? no : v.no.toUpperCase(); date = v.date; s.head({ no: no || base, date: dmy(date) }); touched = true; }
    g.paint();
  }
  async function chooseWaiter() {
    const w = await pickWaiter(waiter?.id ?? st.last_waiter);
    if (w) { waiter = w.id ? w : null; s.head({ waiter: waiter?.name ?? '' }); }
    g.paint();
  }
  async function finish() {
    if (saving) return;
    if (!g.rows.some((r) => r.item_id && !r.deleted)) { toast(old ? 'At least one item must stay — use Cancel to drop the whole KOT' : 'Enter at least one item', true); return; }
    saving = true;
    try {
      const d = await askDelivery(del);
      if (!d) return;
      del = d;
      const n = await askDiscount(s, g.rows, disc);
      if (n == null) return;
      disc = n;
      const t = paintFoot(s, g.rows, undefined, disc, { balance: old ? r2(totalsOf(g.rows, disc).total - old.total) : undefined });
      paintLevies(s, { total: t.total, received: 0, old: old?.total });
      s.value(t.total);
      if (old && t.total !== old.total) { clearTip(); tip = h('div', { class: 'rest-tip' }, `VALUE CHANGED !<br>DIFFERENCE ${f2(t.total - old.total)} !`); s.screen.append(tip); }
      const a = await greenAsk('Save Changes', old ? ['Yes', 'No'] : ['Yes', 'No', 'Bill']);
      if (a === 'No') { s.w.close(); return; }
      if (!a) return;
      const k = await rest<Kot>(old ? `/kots/${old.id}` : '/kots', old ? 'PUT' : 'POST', body());
      s.head({ no: k.kot_no });
      changed();
      if (a === 'Bill') { s.w.close(); await (await import('./restbill.ts')).billConversion(st.table.id); return; }
      await printKot(k, st.settings);
      s.w.close();
    } catch (e) { fail(e); } finally {
      saving = false;
      if (s.w.el.isConnected) { clearTip(); paintLevies(s, null); g.focus(); }
    }
  }
  s.w.onKey = (e, k) => {
    if (saving) return true;
    if (k === 'F4') { chooseWaiter().catch(fail); return true; }
    return g.key(e, k);
  };
  s.w.beforeEsc = async () => (g.rows.some((r) => r.item_id) || touched ? margConfirm('Exit W/o Save') : true);
  s.$('.rest-head .wt').addEventListener('click', () => { chooseWaiter().catch(fail); });
  s.$('[data-h=no]').addEventListener('click', () => { header().catch(fail); });
  tools(s, () => tapSave(s));
  if (st.settings.touch_billing === 'Y') await touchPanel(s, st.settings, g, () => saving, st.table.charge_pct);
  else customerStatus(s, st.table, old?.total ?? st.amount);
  if (old) {
    g.rows.splice(0, 1, ...old.lines.map((l) => ({ item_id: l.item_id, name: l.item_name.toUpperCase(), qty: l.qty, rate: l.rate, gst: l.tax_pct, mrp: l.mrp, deleted: !!l.is_deleted })), blank());
    g.paint();
  } else {
    g.paint();
    // Marg asks about the table's open KOTs, then who is serving.
    if (st.open && !(await pendingAlert(st.open, st.amount))) { s.w.close(); return closed; }
    if (st.settings.ask_waiter !== 'N') await chooseWaiter();
  }
  if (st.table.charge_pct) toast(`${st.table.name} : ${st.table.charge_pct > 0 ? 'Extra Charge' : 'Less'} ${Math.abs(st.table.charge_pct)}% on every rate`);
  return closed;
}
export function customerStatus(s: Shell, t: { code: string; name: string }, amount: number) {
  s.side.querySelector('.cap')!.textContent = 'CUSTOMER STATUS';
  s.side.querySelector('.sb')!.innerHTML = `<div class="bl">${esc(t.code)} ${esc(t.name)}</div><div>Phone &nbsp;:</div><div>Mobile :</div><div>Type &nbsp;&nbsp;: Manual-Only Indicate</div>
    <pre>DESC.    LIMIT PRIMARY BALANCE</pre><pre>Amount :     0       0 ${String(amount).padStart(7)}</pre>`;
}
/** SALE, PURC … open the ERP's own screens over this one; SAVE saves. The rest exist only as Marg's labels. */
export function tools(s: Shell, save: () => void) {
  const open: Record<string, string> = { SALE: 'SALE', PURC: 'PURCHASE', SC: 'SALE_CHALLAN', PC: 'PURCHASE_CHALLAN', SR: 'SALE_RETURN', PR: 'PURCHASE_RETURN' };
  s.$('.rest-tools').addEventListener('mousedown', (e) => e.preventDefault());
  s.$('.rest-tools').addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).dataset.t;
    if (!t) return;
    if (t === 'SAVE') save();
    else if (open[t]) { if (canAction(`bill.new:${open[t]}`)) import('./sale.ts').then((m) => m.saleEntry(open[t])).catch(fail); else toast('Access denied for your role', true); } else notExist(t);
  });
}

// ------------------------------------------------------------------ KOT view: Next Modify Print Delete Cancel View Amendment Detail Email Exit Previous
const ACTIONS: [string, number][] = [['Next', 0], ['Modify', 0], ['Print', 0], ['Delete', 0], ['Cancel', 0], ['View', 0], ['Amendment', 0], ['Detail', 2], ['Email', 0], ['Exit', 1], ['Previous', 1]];
export async function kotView(ids: number[], index: number): Promise<void> {
  let i = Math.max(0, index), k: Kot, sel = 0, busy = false;
  const settings = (await rest<{ settings: KotSettings }>('/settings')).settings;
  const s = entryShell('KOT ALTERATION', 'kot', 'Challan');
  const closed = new Promise<void>((r) => { s.w.onClose = () => r(); });
  const bar = s.$('.rest-actions');
  const drawBar = () => { bar.innerHTML = ACTIONS.map(([l, n], x) => `<span class="${x === sel ? 'on' : ''}" data-x="${x}">${esc(l.slice(0, n))}<u>${l[n]}</u>${esc(l.slice(n + 1))}</span>`).join(''); };
  const load = async () => {
    k = await rest<Kot>(`/kots/${ids[i]}`);
    s.head({ name: `${k.table_code} ${k.table_name}`, no: k.kot_no, waiter: k.waiter ?? '', date: dmy(k.date), type: k.type });
    const rows: ERow[] = k.lines.map((l) => ({ item_id: l.item_id, name: l.item_name.toUpperCase(), qty: l.qty, rate: l.rate, gst: l.tax_pct, mrp: l.mrp, deleted: !!l.is_deleted }));
    s.tbody.innerHTML = rows.map((r) => (r.deleted ? `<tr class="del"><td>${esc(r.name)}</td><td class="n">-</td><td class="n">Deleted -</td><td></td></tr>`
      : `<tr><td>${esc(r.name)}</td><td class="n">${r.qty}</td><td class="n">${f2(r.rate)}</td><td class="n">${f2(lineCalc(r).amount)}</td></tr>`)).join('') + '<tr><td></td><td></td><td></td><td></td></tr>'.repeat(Math.max(0, 14 - rows.length));
    const t = paintFoot(s, rows, undefined, k.discount, { balance: 0 });
    paintLevies(s, { total: k.total, received: 0 });
    s.value(k.total);
    s.$('.qt').textContent = `QT-${t.qty}(${t.live.length})/DY-0/LR-/CS-0${k.status === 'pending' ? '' : `   ${k.status.toUpperCase()}${k.bill_no ? ` ${k.bill_no}` : ''}`}`;
    s.lastBills(k.last_bills ?? []);
    customerStatus(s, { code: k.table_code, name: k.table_name }, k.total);
    drawBar();
  };
  const act = async (a: string) => {
    if (busy) return;
    busy = true;
    try {
      if (a === 'Next') { if (i < ids.length - 1) { i++; await load(); } else toast('This is the last KOT'); }
      if (a === 'Previous') { if (i > 0) { i--; await load(); } else toast('This is the first KOT'); }
      if (a === 'Modify') {
        if (k.status === 'billed') { toast(`KOT ${k.kot_no} is billed in ${k.bill_no ?? ''} — change the bill instead`, true); return; }
        if (k.status === 'cancelled') { toast(`KOT ${k.kot_no} is cancelled`, true); return; }
        await kotScreen({ table: { id: k.table_id, code: k.table_code, name: k.table_name, charge_pct: (await rest<RTable[]>('/tables')).find((t) => t.id === k.table_id)?.charge_pct ?? 0 } as RTable, next_no: k.kot_no, open: 0, amount: k.total, last_waiter: k.waiter_id, last_bills: k.last_bills ?? [], settings }, k);
        await load();
      }
      if (a === 'Print') await printKot(k, settings);
      if (a === 'View') await preview(kotSlip('CHALLAN', company(), k, settings));
      if (a === 'Delete' || a === 'Cancel') {
        if (a === 'Delete' && !canDelete()) { toast(NO_DELETE, true); return; }
        if (!(await margConfirm(`${a} KOT ${k.kot_no} ?`, false))) return;
        const why = a === 'Cancel' ? await fieldsPop('CANCEL REMARK', [{ name: 'reason', label: k.kot_no, width: '320px' }], { width: '480px', check: (v) => (v.reason ? undefined : 'Remark is required') }) : {};
        if (!why) return;
        await rest(`/kots/${k.id}/${a.toLowerCase()}`, 'POST', { machine: machine(), ...why });
        changed(); toast(`KOT ${k.kot_no} ${a === 'Delete' ? 'deleted' : 'cancelled'}`);
        s.w.close();
      }
      if (a === 'Amendment') await amendments(k);
      if (a === 'Detail') {
        await titleAsk(`KOT ${k.kot_no} — ${k.user_name} ${dmy(k.date)} ${hm(k.created_at)} ${k.machine}${k.cleared_at ? ` — CLEARED BY ${k.cleared_by} ${hm(k.cleared_at)}${k.kitchen_remark ? ` : ${k.kitchen_remark}` : ''}` : ''}${k.note ? ` — NOTE : ${k.note}` : ''}${k.cancel_reason ? ` — CANCELLED : ${k.cancel_reason}` : ''}`, ['OK']);
      }
      if (a === 'Email') await notExist('Email');
      if (a === 'Exit') s.w.close();
    } catch (e) { fail(e); } finally { busy = false; }
  };
  bar.addEventListener('click', (e) => { const x = (e.target as HTMLElement).closest('span'); if (x) { sel = Number(x.dataset.x); drawBar(); act(ACTIONS[sel][0]); } });
  s.w.onKey = (_e, key) => {
    if (busy) return true;
    if (key === 'ArrowRight' || key === 'Tab') { sel = (sel + 1) % ACTIONS.length; drawBar(); return true; }
    if (key === 'ArrowLeft') { sel = (sel - 1 + ACTIONS.length) % ACTIONS.length; drawBar(); return true; }
    if (key === 'Enter') { act(ACTIONS[sel][0]); return true; }
    if (key === 'Escape') { s.w.close(); return true; }
    const n = ACTIONS.findIndex(([l, c]) => l[c].toUpperCase() === key);
    if (n >= 0) { sel = n; drawBar(); act(ACTIONS[n][0]); return true; }
    return false;
  };
  tools(s, () => undefined);
  await load();
  return closed;
}

interface Snap { total: number; waiter: string; status: string; lines: { item: string; qty: number; rate: number; amount: number; deleted: number }[] }
async function amendments(k: Kot) {
  const rows = (await rest<{ id: number; action: string; at: string; user_name: string; machine: string; diff_amount: number; old_json: string; new_json: string }[]>(`/kots/${k.id}/amendments`));
  if (!rows.length) { toast('No amendment in this KOT'); return; }
  const side = (t: string, j: string) => { const v = JSON.parse(j) as Snap; return `<div><u>${t} : ${f2(v.total)}</u>${v.lines.map((l) => `<br>${esc(l.item)} ${l.deleted ? '- Deleted -' : `${l.qty} x ${f2(l.rate)} = ${f2(l.amount)}`}`).join('')}</div>`; };
  const pop = popList({
    title: `AMENDMENT ${k.kot_no}`, rows, search: (r) => `${r.user_name} ${r.action}`, width: '900px', foot: '<span><b>Esc</b>-Exit</span>',
    cols: [{ title: 'DATE', get: (r) => dmy(r.at), width: '18%' }, { title: 'TIME', get: (r) => hm(r.at), width: '12%' }, { title: 'USER', get: (r) => r.user_name, width: '20%' }, { title: 'COMPUTER', get: (r) => r.machine, width: '18%' },
      { title: 'ACTION', get: (r) => r.action, width: '14%' }, { title: 'DIFFERENCE', get: (r) => f2(r.diff_amount), num: true, width: '18%' }],
    detail: (r) => (r ? side('OLD', r.old_json) + side('NEW', r.new_json) : ''),
  });
  [...document.querySelectorAll('.marg-pop')].pop()?.classList.add('look-only');   // a tap shows a row, it doesn't pick one
  await pop;
}
