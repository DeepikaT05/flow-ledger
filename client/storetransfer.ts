// STOCK ISSUE → STORE T/F, as in MARG: Transactions → Stock Issue → Retail / Wholesale / Modify.
// Date → SERIES → party STORE T/F → M.R. → FROM STORE → TO → Tax → SELECT → the products
// (stock of both stores side by side) → BILL DETAILS → BILL LEVIES → SAVE BILL.
// It only moves goods between two stores: no ledger entry, the total stock stays the same.
import { api, esc, toast, h, today, money, openWin, alertBox, confirmBox, reloadOnClose, fmtDate, fyStart, GridList, type Col } from './ui.ts';
import { margBar, margPop, popList, margConfirm } from './margui.ts';
import { allowed, pickMR, normDate, iso, dmy, expShort } from './sale.ts';
import { itemForm, type Item } from './masters.ts';
import { storeForm, type Store } from './storemaster.ts';
import { canAction, canBackdate, canDelete, seeCost, NO_DELETE, NO_DATE } from './session.ts';
import { addExportToWin, exportGridCsv } from './export.ts';

type Kind = 'RETAIL' | 'WHOLESALE';
interface StoreRef { id: number; name: string }
interface TfItem extends Item { from_stock: number; to_stock: number }
interface TfBatch { batch_id: number; batch: string; expiry: string; mrp: number; rate: number; stock: number }
interface Row {
  item_id?: number; code: string; name: string; unit: string; gst: number; conv: number;
  batch_id: number; batch: string; expiry: string; mrp: number; qty: number; rate: number; disc: number;
  /** Stock of this batch / of the product in the FROM store (this challan's own goods not counted out). */
  avail: number; itemAvail: number;
}
interface Loaded { item_id: number; item_name: string; details?: string; unit: string; pack: string; gst_rate: number; batch_id: number; batch: string; expiry: string; mrp: number; rate: number; qty: number; from_stock: number; batch_stock: number }

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const f2 = (n: unknown) => Number(n ?? 0).toFixed(2);
const f3 = (n: unknown) => (n == null ? '****' : Number(n).toFixed(3));
const dash = (n: number) => (Math.abs(n) > 0.0005 ? String(r3(n)) : '-');
const slash = (d: string) => fmtDate(d).replace(/-/g, '/');
const blank = (): Row => ({ code: '', name: '', unit: '', gst: 0, conv: 0, batch_id: 0, batch: '', expiry: '', mrp: 0, qty: 0, rate: 0, disc: 0, avail: 0, itemAvail: 0 });
const detOf = (s?: string): Record<string, string> => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const fullName = (name: string, pack?: string) => `${name} ${pack ?? ''}`.trim().toUpperCase();
const err = (e: unknown) => toast((e as Error).message, true);

// ------------------------------------------------------------------ small boxes
/** STORE LIST — F2 new, F3 modify, Del delete, as in MARG. */
async function pickStore(cur: number, except = 0): Promise<StoreRef | null> {
  const load = async () => (await api<Store[]>('/stores')).filter((s) => s.status !== 'Inactive' && s.id !== except).sort((a, b) => a.name.localeCompare(b.name));
  const rows = await load();
  const at = Math.max(0, rows.findIndex((s) => s.id === (cur || 1)));
  const r = await popList<Store>({
    title: 'STORE LIST', rows, search: (s) => s.name, showHeader: false, width: '460px', findLabel: 'Find ?',
    cols: [{ title: 'Store', get: (s) => s.name }, { title: 'Station', get: (s) => s.station }],
    foot: '<span><b>F2</b>-New</span><span><b>F3</b>-Modify</span><span><b>Del</b>-Delete</span><span><b>Enter</b>-Select</span><span><b>Esc</b>-Back</span>',
    startAt: at,
    onKey: (k, s, pop) => {
      const again = async () => pop.setRows(await load());
      if (k === 'F2') { if (allowed('store.list', 'Store Master')) storeForm().then((n) => { if (n) return again(); }).catch(err); return true; }
      if (k === 'F3' && s) { if (allowed('store.list', 'Store Master')) storeForm(s).then((n) => { if (n) return again(); }).catch(err); return true; }
      if (k === 'Delete' && s) {
        if (!allowed('store.list', 'Store Master')) return true;
        if (!canDelete()) { toast(NO_DELETE, true); return true; }
        confirmBox(`Delete store ${s.name} ?`, false).then(async (y) => { if (y) { await api(`/stores/${s.id}`, { method: 'DELETE' }); toast('Store deleted'); await again(); } }).catch(err);
        return true;
      }
      return false;
    },
  });
  return r ? { id: r.id, name: r.name } : null;
}

interface Series { id: number; code: string; name: string }
function seriesForm(cur?: Series): Promise<boolean> {
  return fieldsBox(cur ? 'MODIFY SERIES' : 'NEW SERIES', [['code', 'Series Code', cur?.code ?? ''], ['name', 'Name', cur?.name ?? 'STORE TRANSFER']], async (v) => {
    await api(cur ? `/store-transfers/series/${cur.id}` : '/store-transfers/series', { method: cur ? 'PUT' : 'POST', body: v });
  }).then((v) => !!v);
}
/** SERIES — the challan number's series (code + 6 digits). */
async function pickSeries(): Promise<Series | null> {
  const load = () => api<Series[]>('/store-transfers/series');
  return popList<Series>({
    title: 'SERIES', rows: await load(), search: (s) => `${s.code} ${s.name}`, showHeader: false, width: '520px', findLabel: 'Find ?',
    cols: [{ title: 'Code', get: (s) => s.code, width: '30%' }, { title: 'Name', get: (s) => s.name }],
    foot: '<span><b>F2</b>-New</span><span><b>F3</b>-Edit</span><span><b>Del</b>-Delete</span><span><b>Enter</b>-Select</span><span><b>Esc</b>-Back</span>',
    onKey: (k, s, pop) => {
      const again = async () => pop.setRows(await load());
      if (k === 'F2') { seriesForm().then((ok) => { if (ok) return again(); }).catch(err); return true; }
      if (k === 'F3' && s) { seriesForm(s).then((ok) => { if (ok) return again(); }).catch(err); return true; }
      if (k === 'Delete' && s) {
        if (!canDelete()) { toast(NO_DELETE, true); return true; }
        confirmBox(`Delete series ${s.code} ?`, false).then(async (y) => { if (y) { await api(`/store-transfers/series/${s.id}`, { method: 'DELETE' }); await again(); } }).catch(err);
        return true;
      }
      return false;
    },
  });
}

/** A box of labelled fields; Enter moves on, the last Enter runs `ok` (its error keeps the box open). null = Esc. */
function fieldsBox(title: string, fields: [string, string, string][], ok?: (v: Record<string, string>) => Promise<unknown> | unknown, width = '480px'): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const w = margPop(title, '<span><b>Enter</b>-Next</span><span><b>Esc</b>-Back</span>', width);
    const form = h('div', { class: 'marg-form' }, fields.map(([k, label, v]) => `<label>${esc(label)}</label><input data-k="${k}" value="${esc(v)}" autocomplete="off" spellcheck="false" style="text-transform:uppercase">`).join(''));
    w.body.append(form);
    const ins = [...form.querySelectorAll('input')];
    let done = false;
    const finish = (v: Record<string, string> | null) => { if (done) return; done = true; w.close(); resolve(v); };
    setTimeout(() => { ins[0].focus(); ins[0].select(); }, 0);
    let busy = false;
    w.onKey = (_e, k) => {
      const i = ins.indexOf(document.activeElement as HTMLInputElement);
      const go = (n: number) => { if (ins[n]) { ins[n].focus(); ins[n].select(); } };
      if (k === 'Escape') { finish(null); return true; }
      if (k === 'ArrowUp') { go(i - 1); return true; }
      if (k === 'ArrowDown') { go(i + 1); return true; }
      if (k === 'Enter') {
        if (i < ins.length - 1) { go(i + 1); return true; }
        if (busy) return true;
        busy = true;
        const v = Object.fromEntries(ins.map((el) => [el.dataset.k!, el.value.trim()]));
        Promise.resolve().then(() => ok?.(v)).then(() => finish(v)).catch((e) => { err(e); go(0); }).finally(() => { busy = false; });
        return true;
      }
      return false;
    };
  });
}
/** FROM / TO dates, checked. Resolves ISO dates. */
async function askPeriod(title: string, from: string, to: string): Promise<{ from: string; to: string } | null> {
  const v = await fieldsBox(title, [['from', 'From Date', dmy(from)], ['to', 'To Date', dmy(to)]], (x) => {
    if (!normDate(x.from) || !normDate(x.to)) throw new Error('Enter dates as DD-MM-YYYY');
    if (iso(normDate(x.from)) > iso(normDate(x.to))) throw new Error('From date is after To date');
  });
  return v && { from: iso(normDate(v.from)), to: iso(normDate(v.to)) };
}

/** LEDGERS with MARG's own STORE T/F account: goods go to another store, not to a party. */
function pickStoreTf(): Promise<boolean> {
  return popList<{ name: string }>({
    title: 'LEDGERS', rows: [{ name: 'STORE T/F' }], search: (r) => r.name, showHeader: false, width: '760px', findLabel: 'Name ? >>',
    cols: [{ title: 'Name', get: (r) => r.name }],
    detail: () => '<div>Address&nbsp;: <b>STORE T/F</b></div><div>[Other]</div><div>Phone&nbsp;&nbsp;&nbsp;:</div><div>[REGISTERED]</div><div>Area&nbsp;&nbsp;&nbsp;&nbsp;: &nbsp; &nbsp; Route&nbsp;&nbsp;:</div><div>[-]</div>',
    foot: '<span><b>Enter</b>-Select</span><span><b>Esc</b>-Back</span>',
  }).then((r) => !!r);
}

const MODES = [
  { id: 'manual', name: 'MANUAL', note: 'Choose the products yourself' },
  { id: 'bill', name: 'BILL BASES', note: 'Products of one purchase bill' },
  { id: 'issue', name: 'ISSUE BASES', note: 'Products sold in a period' },
  { id: 'minimum', name: 'MINIMUM BASES', note: 'Below minimum qty in TO store' },
  { id: 'balance', name: 'BALANCE STOCK', note: 'All stock of the FROM store' },
  { id: 'receive-issue', name: 'RECEIVE - ISSUE', note: 'Purchased less sold in a period' },
];
const pickMode = () => popList({
  title: 'SELECT', rows: MODES, search: (m) => m.name, showHeader: false, width: '760px', findLabel: 'Find ?',
  cols: [{ title: 'Option', get: (m) => m.name, width: '34%' }, { title: '', get: (m) => m.note }],
  foot: '<span><b>↑↓</b>-Move</span><span><b>Enter</b>-Select</span><span><b>Esc</b>-Manual</span>',
});

/** Green box over the entry: [ SAVE BILL ] [ EXIT ]. */
function saveOrExit(): Promise<boolean> {
  return new Promise((resolve) => {
    const p = openWin('SAVE BILL', 'small');
    p.el.classList.add('marg', 'sb-bare');
    p.el.classList.remove('small');
    p.el.style.cssText = 'border:none;background:transparent;box-shadow:none';
    p.setFoot('');
    p.body.style.background = 'transparent';
    p.body.innerHTML = '<div class="sb-save-pop"><button type="button"><u>S</u>AVE BILL</button><button type="button"><u>E</u>XIT</button></div>';
    const b = [...p.body.querySelectorAll('button')];
    let done = false;
    const finish = (v: boolean) => { if (done) return; done = true; p.close(); resolve(v); };
    b.forEach((x, i) => x.addEventListener('click', () => finish(i === 0)));
    setTimeout(() => b[0].focus(), 0);
    p.onKey = (_e, k) => {
      if (k === 'Escape' || k === 'E') { finish(false); return true; }
      if (k === 'S') { finish(true); return true; }
      if (k === 'Enter') { finish(document.activeElement !== b[1]); return true; }
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Tab') { b[document.activeElement === b[0] ? 1 : 0].focus(); return true; }
      return false;
    };
  });
}
/** BILL LEVIES, bottom left. A store transfer takes no cash, so the figures only show. Resolves true when saved. */
function billLevies(total: number, save: () => Promise<boolean>): Promise<boolean> {
  return new Promise((resolve) => {
    const p = margPop('BILL LEVIES', '', '360px');
    p.el.classList.add('stx-levies');
    p.body.append(h('div', { class: 'stx-lev' }, `<div><span>BILL TOTAL</span><b>${f2(total)}</b></div><div class="g"><span>CASH RECEIVED</span><b tabindex="0">0.00</b></div>
      <div><span>BALANCE</span><b>${f2(total)}</b></div><div><span>CLAIM AMOUNT</span><b>0.00</b></div>`));
    const cash = p.body.querySelector('.g b') as HTMLElement;
    setTimeout(() => cash.focus(), 0);
    let busy = false, done = false;
    const finish = (v: boolean) => { if (done) return; done = true; p.close(); resolve(v); };
    const next = async () => {
      if (busy) return;
      busy = true;
      try { if (!(await saveOrExit()) || !(await save())) { finish(false); return; } finish(true); } finally { busy = false; }
    };
    p.onKey = (_e, k) => {
      if (k === 'Enter') { next(); return true; }
      if (k === 'Escape') { finish(false); return true; }
      return false;
    };
    p.body.addEventListener('dblclick', () => next());
  });
}

let stockOnly = false;   // F10 / ? in the product list, remembered while the program is open
/** STORE:<FROM> — every product with its stock in the FROM and the TO store. */
async function pickTfItem(from: StoreRef, to: StoreRef, edit: number, initial = ''): Promise<TfItem | null> {
  const load = () => api<TfItem[]>(`/store-transfers/items?from_store=${from.id}&to_store=${to.id}&edit=${edit}`);
  let all = await load();
  const show = () => (stockOnly ? all.filter((i) => i.from_stock > 0.0005) : all);
  const foot = '<span><b>F2</b>-New</span><span><b>F3</b>-Modify</span><span><b>F4</b>-Reg.</span><span><b>F10/?</b>-Filter (in stock)</span><span><b>Enter</b>-Select</span><span><b>Esc</b>-Back</span>';
  return popList<TfItem>({
    title: `STORE:${from.name}`, rows: show(), full: true, findLabel: 'Find Name ? >>', initial, detailCols: 3, foot,
    search: (r) => `${r.name} ${r.pack ?? ''} ${detOf(r.details).code ?? ''}`,
    cols: [
      { title: 'CODE', get: (r) => detOf(r.details).code ?? '', width: '13%' },
      { title: 'DESCRIPTION', get: (r) => fullName(r.name, r.pack), width: '49%' },
      { title: 'FROM', get: (r) => `${dash(r.from_stock)} ${r.unit}`, num: true, width: '20%' },
      { title: 'TO', get: (r) => dash(r.to_stock), num: true, width: '18%' },
    ],
    rowCls: (r) => (r.from_stock > 0.0005 ? '' : 'stx-nil'),
    detail: (r) => {
      if (!r) return '<div>No product</div>';
      const cost = r.purchase_rate, m = !seeCost() ? '****' : cost ? (((r.sale_rate - cost) / cost) * 100).toFixed(3) : '0.000', d = detOf(r.details);
      return `<div>PurRate: <b>${seeCost() ? f3(cost) : '****'}</b></div><div>M.R.P. : <b>${f3(r.mrp)}</b></div><div>Company: <b>${esc((r.company || '-BLANK-').toUpperCase())}</b></div>
        <div>Cost &nbsp;&nbsp;: <b>${seeCost() ? f3(cost) : '****'}</b></div><div>Rate &nbsp;&nbsp;: <b>${f3(r.sale_rate)}</b></div><div>HSN/SAC: <b>${esc(r.hsn || '-BLANK-')}</b></div>
        <div>Margin%: <b>${m}</b></div><div>Tax-T-I: <b>${r.gst_rate ? f2(r.gst_rate) : ''}</b></div><div>Stock &nbsp;: <b>${r3(r.stock)}</b> &nbsp; Min. : <b>${r.min_stock || 0}</b></div>
        <div>FROM &nbsp;&nbsp;: <b>${esc(from.name)}</b></div><div>TO &nbsp;&nbsp;&nbsp;&nbsp;: <b>${esc(to.name)}</b></div><div>Barcode: <b>${esc(d.barcode ?? '')}</b></div>`;
    },
    onKey: (k, r, pop) => {
      const again = async () => { all = await load(); pop.setRows(show()); };
      if (k === 'F10' || k === '?') { stockOnly = !stockOnly; pop.setRows(show()); toast(stockOnly ? `Only products in stock at ${from.name}` : 'All products'); return true; }
      if (k === 'F2') { if (allowed('item.add', 'New Item')) itemForm({ details: JSON.stringify({ store_id: String(from.id) }) }).then((i) => { if (i) return again(); }).catch(err); return true; }
      if (k === 'F3' && r) { if (allowed('item.list', 'Edit Item')) itemForm(r).then((i) => { if (i) return again(); }).catch(err); return true; }
      if (k === 'F4' && r) { if (allowed('item.register', 'Item Register')) import('./stock.ts').then((m) => m.itemRegister(r, [from.name])).catch(err); return true; }
      if (k === 'Enter' && r && r.from_stock <= 0.0005) { toast(`${r.name} has no stock in ${from.name}`, true); return true; }
      return false;
    },
  });
}
/** BATCH window, only when the product lies in more than one batch. */
function pickTfBatch(it: TfItem, rows: TfBatch[]) {
  return popList<TfBatch>({
    title: fullName(it.name, it.pack), rows, search: (b) => b.batch, width: '820px', findLabel: 'Batch ? >>',
    cols: [{ title: 'BATCH', get: (b) => b.batch || '-', width: '34%' }, { title: 'STOCK', get: (b) => `${dash(b.stock)} ${it.unit}`, num: true }, { title: 'RATE', get: (b) => f2(b.rate), num: true },
      { title: 'M.R.P.', get: (b) => f2(b.mrp), num: true }, { title: 'EXP.', get: (b) => expShort(b.expiry), num: true }],
    foot: '<span><b>Enter</b>-Select</span><span><b>Esc</b>-Back</span>',
  });
}

// ------------------------------------------------------------------ the entry
/** STOCK ISSUE ENTRY; with `editId` the STOCK ISSUE ALTERATION of a saved challan. */
export async function stockIssue(kindArg = 'RETAIL', editId = 0, onClose?: () => void) {
  let kind: Kind = kindArg === 'WHOLESALE' ? 'WHOLESALE' : 'RETAIL';
  const company = await api<{ working_style?: string }>('/company');
  const fifo = String(company.working_style ?? '').startsWith('Fifo');
  let rows: Row[] = [blank()];
  let series: Series | null = null, autoNo = '';
  let party = false, mr: { id: number; name: string } | null = null;
  let from: StoreRef | null = null, to: StoreRef | null = null;
  let remark = '', dirty = false, cur = 0, ready = false, busy = false;

  const w = openWin(editId ? 'STOCK ISSUE ALTERATION' : 'STOCK ISSUE ENTRY', 'full', '');
  w.el.classList.add('marg', 'stx');
  if (onClose) w.onClose = onClose;
  w.setFoot('<span><b>Enter</b>-Next</span><span><b>←</b>-Challan No.</span><span><b>F5</b>-Select (load products)</span><span><b>F9</b>-Change Store</span><span><b>Ctrl+Del</b>-Delete Row</span><span><b>Ctrl+W/End/F10</b>-Save</span><span><b>Esc</b>-Exit</span>');
  const screen = h('div', { class: 'marg-screen' });
  screen.innerHTML = `
    <div class="stx-head">
      <label>Party Name:</label><input data-f="party" readonly><label>Chal:</label><input data-f="no" maxlength="20" readonly autocomplete="off" spellcheck="false"><label>Date &nbsp; :</label><input data-f="date" maxlength="10" autocomplete="off">
      <label class="pt-l">Patient F2:</label><div class="stx-st"><span class="lab">Name:</span><span class="fs" hidden><b data-s="from" tabindex="-1" title="Click / F9 to change"></b> <span class="lab">TO :</span> <b data-s="to" tabindex="-1" title="Click / F9 to change"></b></span></div>
      <label class="tx-l">Address:</label><span class="tx"><select data-f="tax" hidden><option value="1">Yes</option><option value="0">No</option></select></span>
      <label>Doctor &nbsp;F1:</label><div><span class="lab">Name:</span></div><label>Reg.No.:</label><span></span>
    </div>
    <div class="marg-rows"><table class="marg-grid"><thead><tr><th style="width:40%">PRODUCT <span class="mr" hidden>M.R.: <span data-s="mr"></span></span></th><th style="width:14%">BATCH</th><th class="n" style="width:13%">QTY</th>
      <th class="n" style="width:12%">RATE</th><th class="n" style="width:8%">DIS1%</th><th class="n">AMOUNT</th></tr></thead><tbody></tbody></table></div>
    <div class="marg-foot"><div class="info1"></div><div class="info2"></div><div class="info3"></div></div>
    <div class="cal"></div>
    <div class="marg-tools">${['SALE', 'PURC', 'SC', 'PC', 'SR', 'PR', 'SELECT', 'SAVE'].map((t) => `<span data-t="${t}" class="${t === 'SAVE' ? 'save' : ''}">${t}</span>`).join('')}</div>
    <div class="stx-inv"><div><div class="sale">STOCK ISSUE</div><div class="last">Last Bills :</div></div><div class="n"><span>BOX</span><b data-s="box">0</b></div><div class="n"><span>PCS</span><b data-s="pcs">0</b></div><div class="n"><span>Challan Value</span><b data-s="val">0.00</b></div></div>`;
  screen.prepend(margBar(editId ? 'STOCK ISSUE ALTERATION' : 'STOCK ISSUE ENTRY'));
  w.body.append(screen);
  const q = <T extends HTMLElement = HTMLElement>(s: string) => screen.querySelector(s) as T;
  const partyI = q<HTMLInputElement>('[data-f=party]'), noI = q<HTMLInputElement>('[data-f=no]'), dateI = q<HTMLInputElement>('[data-f=date]'), taxS = q<HTMLSelectElement>('[data-f=tax]');
  const tbody = q('tbody');
  dateI.value = slash(today());
  if (!canBackdate()) { dateI.readOnly = true; dateI.title = NO_DATE; }

  // ---------------------------------------------------------------- painting
  const live = () => rows.filter((r) => r.item_id);
  const amountOf = (r: Row) => r2(r2(r.qty * r.rate) * (1 - r.disc / 100));
  function totals() {
    const l = live(), taxOn = taxS.value === '1';
    const gross = r2(l.reduce((s, r) => s + r2(r.qty * r.rate), 0)), taxable = r2(l.reduce((s, r) => s + amountOf(r), 0));
    const tax = taxOn ? r2(l.reduce((s, r) => s + r2(amountOf(r) * r.gst / 100), 0)) : 0;
    return { gross, taxable, tax, disc: r2(gross - taxable), net: r2(taxable + tax), mrp: r2(l.reduce((s, r) => s + r.qty * r.mrp, 0)), pcs: r3(l.reduce((s, r) => s + r.qty, 0)),
      box: l.reduce((s, r) => s + (r.conv > 1 ? Math.floor(r.qty / r.conv) : 0), 0) };
  }
  function drawHead() {
    partyI.value = party ? 'STORE T/F' : '';
    q('.fs').hidden = !from; (q('.stx-st > .lab')).hidden = !!from;
    q('.pt-l').textContent = from ? 'FROM STORE:' : 'Patient F2:';
    q('[data-s=from]').textContent = from?.name ?? ''; q('[data-s=to]').textContent = to?.name ?? '';
    taxS.hidden = !to; q('.tx-l').innerHTML = to ? 'Tax &nbsp;&nbsp; :' : 'Address:';
    q('.mr').hidden = !party; q('[data-s=mr]').textContent = mr?.name ?? '';
  }
  function draw() {
    const cell = (r: Row, i: number, c: 'qty' | 'rate' | 'disc', v: string) => `<td class="n">${r.item_id ? `<input class="num" data-r="${i}" data-c="${c}" value="${v}" autocomplete="off" inputmode="decimal">` : ''}</td>`;
    tbody.innerHTML = rows.map((r, i) => `<tr data-r="${i}"><td class="nm"><input data-r="${i}" data-c="name" value="${esc(r.item_id ? `${r.code ? `${r.code}  ` : ''}${r.name}` : '')}"${r.item_id ? ' readonly' : ''}${ready && i === 0 && !r.item_id ? ' placeholder="← key to change Challan No."' : ''} autocomplete="off" spellcheck="false"></td>
      <td>${esc(r.batch)}</td>${cell(r, i, 'qty', r.qty ? String(r.qty) : '')}${cell(r, i, 'rate', f2(r.rate))}${cell(r, i, 'disc', f2(r.disc))}<td class="n amt">${r.item_id && r.qty ? f2(amountOf(r)) : ''}</td></tr>`).join('')
      + Array.from({ length: Math.max(0, 11 - rows.length) }, () => '<tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>').join('');
    if (!ready) tbody.querySelectorAll('input').forEach((x) => { (x as HTMLInputElement).disabled = true; });
    drawTotals();
  }
  function drawTotals() {
    const t = totals(), r = rows[cur], on = !!r?.item_id, taxOn = taxS.value === '1';
    q('.info1').innerHTML = `<div><span class="k">Item &nbsp;:</span> <b class="it">${on ? esc(r.name) : ''}</b></div><div><span class="k">BATCH :</span> <b>${on ? esc(r.batch) : ''}</b></div>
      <div><span class="k">Expiry:</span> <b>${on ? esc(expShort(r.expiry)) : ''}</b> <span class="k">Stock:</span> <b class="st">${on ? `${r3(r.avail)}/${r3(r.itemAvail)}` : ''}</b></div>
      <div><span class="k">M.R.P.:</span> <b>${on ? f2(r.mrp) : ''}</b></div><div><span class="k">Chall.:</span> <b>${editId && on ? esc(noI.value) : ''}</b> <span class="k">Date :</span> <b>${editId && on ? esc(dateI.value) : ''}</b></div>`;
    const kv = (k: string, v: string, cls = '') => `<div class="kv ${cls}"><span class="k">${k}</span><b>${v}</b></div>`;
    q('.info2').innerHTML = !ready ? '' : (on ? kv('Bill Value:', f2(t.net), 'blue') + kv('Total Upto:', f2(rows.slice(0, cur + 1).reduce((s, x) => s + (x.item_id ? r2(amountOf(x) * (1 + (taxOn ? x.gst : 0) / 100)) : 0), 0)), 'green') : '')
      + kv('MRP Value :', f2(t.mrp)) + kv('Amount :', f2(t.net)) + kv('Balance :', String(Math.round(t.net)));
    q('.info3').innerHTML = kv('VALUE OF GOODS :', ready ? f2(t.gross) : '') + kv('DISCOUNT :', ready ? f2(t.disc) : '') + kv(`GST${ready ? '%' : ''} :`, ready ? f2(t.tax) : '');
    q('.cal').textContent = ready ? `Cal:9,${live().length + 1},PCS:${t.pcs}(${live().length})` : '';
    q('.marg-tools').style.visibility = ready ? '' : 'hidden';
    screen.querySelectorAll<HTMLElement>('.stx-inv .n').forEach((x) => { x.style.visibility = ready ? '' : 'hidden'; });
    q('[data-s=box]').textContent = String(t.box); q('[data-s=pcs]').textContent = String(t.pcs); q('[data-s=val]').textContent = f2(t.net);
    tbody.querySelectorAll('tr[data-r]').forEach((tr, i) => {
      tr.classList.toggle('on', i === cur);
      const x = rows[i]; (tr.querySelector('.amt') as HTMLElement).textContent = x.item_id && x.qty ? f2(amountOf(x)) : '';
    });
  }
  const focusCell = (i: number, c: string) => {
    cur = Math.min(Math.max(0, i), rows.length - 1);
    const el = tbody.querySelector(`input[data-r="${cur}"][data-c="${c}"]`) as HTMLInputElement | null;
    el?.focus(); el?.select(); drawTotals();
  };
  const toBlank = () => { if (rows[rows.length - 1].item_id) rows.push(blank()); draw(); focusCell(rows.length - 1, 'name'); };
  const lastBill = () => api<{ no: string; net: number } | null>('/store-transfers/last').then((l) => { q('.last').innerHTML = `Last Bills : ${l ? `<b>${esc(l.no)}</b> &nbsp; ${f2(l.net)}` : ''}`; }).catch(() => { });

  // ---------------------------------------------------------------- header steps, in MARG's order
  const checkDate = () => {
    if (dateI.readOnly) return true;
    const d = normDate(dateI.value);
    if (!d) { toast('Enter a valid date as DD-MM-YYYY', true); dateI.focus(); dateI.select(); return false; }
    dateI.value = d.replace(/-/g, '/');
    return true;
  };
  const isoDate = () => iso(normDate(dateI.value));
  const newNo = async () => { autoNo = (await api<{ no: string }>(`/store-transfers/next-no?series=${encodeURIComponent(series?.code ?? '')}`)).no; noI.value = autoNo; };
  async function seriesStep() {
    if (!checkDate()) return;
    const s = await pickSeries();
    if (!s) { dateI.focus(); dateI.select(); return; }
    series = s;
    await partyStep();
  }
  async function partyStep() {
    if (!(await pickStoreTf())) { partyI.focus(); return; }
    // As in MARG: a store transfer needs a second store.
    if ((await api<Store[]>('/stores')).filter((s) => s.status !== 'Inactive').length < 2) {
      await alertBox('Only used if Multi Store — add another store first (Masters → Master → Store Master)', 'STORE T/F');
      partyI.focus();
      return;
    }
    if (!series) series = (await api<Series[]>('/store-transfers/series'))[0] ?? null;
    party = true; dirty = true;
    await newNo();
    drawHead();
    const m = await pickMR();
    mr = m ? { id: m.id, name: m.name } : null;
    drawHead();
    await storeStep();
  }
  async function storeStep() {
    const f = await pickStore(from?.id ?? 0);
    if (!f) { if (!ready) partyI.focus(); return false; }
    const old = from, oldTo = to;
    if (ready && old?.id !== f.id && live().length && !(await margConfirm('Changing the FROM store clears the products. Go on ?', false))) return false;
    from = f; if (to?.id === f.id) to = null;
    drawHead();
    const t = await pickStore(oldTo?.id ?? 0, f.id);
    if (!t) { if (ready) { from = old; to = oldTo; drawHead(); } else { from = to = null; drawHead(); partyI.focus(); } return false; }
    if (ready && old?.id !== f.id && live().length) rows = [blank()];   // the goods were of the other store
    to = t; dirty = true;
    drawHead();
    if (ready) { draw(); focusCell(0, 'name'); } else { taxS.value = '1'; taxS.focus(); }
    return true;
  }
  /** F9 / click on a store. A new FROM store empties the lines: its stock and batches are different. */
  async function changeStore() {
    if (!ready) return;
    if (!(await storeStep())) focusCell(cur, 'name');
  }
  async function taxStep() {
    ready = true;
    draw();
    await loadStep();
  }
  async function loadStep() {
    const m = await pickMode();
    try { if (m && m.id !== 'manual') await autoLoad(m.id); } catch (e) { err(e); }
    toBlank();
  }
  async function autoLoad(mode: string) {
    let extra = '';
    if (mode === 'bill') {
      const b = await popList<{ id: number; no: string; ref_no: string; date: string; party: string; items: number }>({
        title: 'PURCHASE BILLS', rows: await api('/store-transfers/purchase-bills'), search: (r) => `${r.no} ${r.ref_no} ${r.party}`, width: '900px', findLabel: 'Bill ? >>',
        cols: [{ title: 'DATE', get: (r) => fmtDate(r.date) }, { title: 'ENTRY NO.', get: (r) => r.no }, { title: 'INVOICE NO.', get: (r) => r.ref_no }, { title: 'PARTY', get: (r) => r.party.toUpperCase() }, { title: 'ITEMS', get: (r) => r.items, num: true }],
        foot: '<span><b>Enter</b>-Select</span><span><b>Esc</b>-Back</span>',
      });
      if (!b) return;
      extra = `&bill_id=${b.id}`;
    } else if (mode === 'issue' || mode === 'receive-issue') {
      const p = await askPeriod('PERIOD', `${isoDate().slice(0, 7)}-01`, isoDate());
      if (!p) return;
      extra = `&from=${p.from}&to=${p.to}`;
    }
    const got = await api<Loaded[]>(`/store-transfers/load?mode=${mode}&kind=${kind}&from_store=${from!.id}&to_store=${to!.id}&edit=${editId}${extra}`);
    const have = new Set(live().map((r) => `${r.item_id}|${r.batch_id}`));
    const add = got.filter((l) => !have.has(`${l.item_id}|${l.batch_id}`));
    rows = [...live(), ...add.map((l): Row => ({ item_id: l.item_id, code: detOf(l.details).code ?? '', name: fullName(l.item_name, l.pack), unit: l.unit, gst: l.gst_rate, conv: Number(detOf(l.details).conv_box) || 0,
      batch_id: l.batch_id, batch: l.batch, expiry: l.expiry, mrp: l.mrp, qty: l.qty, rate: l.rate, disc: 0, avail: l.batch_stock, itemAvail: l.from_stock })), blank()];
    if (add.length) dirty = true;
    toast(add.length ? `${add.length} line(s) loaded` : `Nothing to load from ${from!.name}`, !add.length);
  }

  // ---------------------------------------------------------------- lines
  const stockOf = (item: number) => api<{ stock: number; rows: TfBatch[] }>(`/store-transfers/batches?item=${item}&store=${from!.id}&edit=${editId}`);
  /** Quantity of this batch already on other lines. */
  const used = (r: { item_id?: number; batch_id: number }, except = -1) => rows.reduce((s, x, i) => s + (i !== except && x.item_id === r.item_id && x.batch_id === r.batch_id ? x.qty : 0), 0);
  async function addItem(i: number, typed: string) {
    const it = await pickTfItem(from!, to!, editId, typed);
    if (!it) { draw(); focusCell(i, 'name'); return; }
    const st = await stockOf(it.id);
    const free = st.rows.map((b) => ({ ...b, stock: r3(b.stock - used({ item_id: it.id, batch_id: b.batch_id })) })).filter((b) => b.stock > 0.0005);
    if (!free.length) {
      const at = rows.findIndex((r) => r.item_id === it.id);
      toast(at >= 0 ? `All stock of ${it.name} is already in this challan` : `${it.name} has no stock in ${from!.name}`, true);
      draw(); focusCell(at >= 0 ? at : i, at >= 0 ? 'qty' : 'name');
      return;
    }
    const b = free.length === 1 || fifo ? free[0] : await pickTfBatch(it, free);
    if (!b) { draw(); focusCell(i, 'name'); return; }
    const d = detOf(it.details);
    rows[i] = { item_id: it.id, code: d.code ?? '', name: fullName(it.name, it.pack), unit: it.unit, gst: it.gst_rate, conv: Number(d.conv_box) || 0, batch_id: b.batch_id, batch: b.batch, expiry: b.expiry, mrp: b.mrp,
      qty: 0, rate: kind === 'RETAIL' ? b.mrp || b.rate : b.rate, disc: 0, avail: b.stock, itemAvail: st.stock };
    dirty = true;
    draw(); focusCell(i, 'qty');
  }
  tbody.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement, r = rows[Number(el.dataset.r)], c = el.dataset.c;
    if (!r?.item_id || c === 'name') return;
    const n = Number(el.value);
    if (c === 'qty') r.qty = Number.isFinite(n) && n > 0 ? r3(n) : 0;
    if (c === 'rate') r.rate = Number.isFinite(n) && n >= 0 ? n : 0;
    if (c === 'disc') r.disc = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
    dirty = true;
    drawTotals();
  });
  tbody.addEventListener('focusin', (e) => { const el = e.target as HTMLElement; if (el.dataset.r) { cur = Number(el.dataset.r); drawTotals(); } });
  tbody.addEventListener('dblclick', (e) => { const el = e.target as HTMLInputElement; if (ready && el.dataset.c === 'name') enterCell(el); });
  /** Not more than the FROM store has (other lines of the same batch counted). */
  function qtyOk(i: number) {
    const r = rows[i];
    if (!r?.item_id) return true;
    const total = r3(used(r));
    if (!(r.qty > 0)) { toast('Enter the quantity', true); return false; }
    const others = r3(used(r, i));
    if (total > maxOf(r) + 0.0005) { toast(`Only ${r3(maxOf(r) - others)} ${r.unit} in ${from!.name} (${r.batch || 'no batch'})`, true); return false; }
    return true;
  }
  /** Stock of the line's batch in the FROM store before this challan. */
  const maxOf = (r: Row) => Math.max(...rows.filter((x) => x.item_id === r.item_id && x.batch_id === r.batch_id).map((x) => x.avail));
  function removeRow(i: number) {
    if (!rows[i]?.item_id) return;
    rows.splice(i, 1);
    if (!rows.length || rows[rows.length - 1].item_id) rows.push(blank());
    dirty = true; draw(); focusCell(Math.min(i, rows.length - 1), 'name');
  }
  function enterCell(el: HTMLInputElement) {
    const i = Number(el.dataset.r), c = el.dataset.c;
    if (c === 'name') { if (rows[i].item_id) focusCell(i, 'qty'); else run(() => addItem(i, el.value.trim())); return; }
    if (c === 'qty') { if (!qtyOk(i)) { focusCell(i, 'qty'); return; } focusCell(i, 'rate'); return; }
    if (c === 'rate') { focusCell(i, 'disc'); return; }
    if (rows[i + 1]) { draw(); focusCell(i + 1, 'name'); } else toBlank();
  }
  /** One pop-up flow at a time; whatever fails is told and the entry stays as it is. */
  function run(fn: () => Promise<unknown>) {
    if (busy) return;
    busy = true;
    fn().catch(err).finally(() => { busy = false; });
  }

  // ---------------------------------------------------------------- save
  async function saveStep() {
    if (!ready || !from || !to) return;
    const l = live();
    if (!l.length) { toast('Enter at least one product', true); toBlank(); return; }
    for (let i = 0; i < rows.length; i++) if (rows[i].item_id && !qtyOk(i)) { focusCell(i, 'qty'); return; }
    if (!checkDate()) return;
    const back = () => { draw(); focusCell(rows.length - 1, 'name'); };
    const v = await fieldsBox('BILL DETAILS', [['remark', 'BILL REMARK', remark]], undefined, '620px');
    if (!v) { back(); return; }
    remark = v.remark.toUpperCase();
    const no = noI.value.trim().toUpperCase();
    const body = {
      date: isoDate(), kind, series: series?.code ?? '', no: editId || no !== autoNo ? no : '', mr_id: mr?.id ?? null, from_store: from.id, to_store: to.id, tax: taxS.value === '1', remark,
      lines: l.map((r) => ({ item_id: r.item_id, batch_id: r.batch_id || null, batch: r.batch, expiry: r.expiry, qty: r.qty, rate: r.rate, disc_pct: r.disc })),
    };
    let saved: { no: string } | null = null;
    const ok = await billLevies(totals().net, async () => {
      if (editId && !(await margConfirm('Value changed : Save Changes', true))) return false;
      try { saved = await api<{ id: number; no: string }>(editId ? `/store-transfers/${editId}` : '/store-transfers', { method: editId ? 'PUT' : 'POST', body }); return true; } catch (e) { err(e); return false; }
    });
    if (!ok) { back(); return; }
    toast(`Challan ${(saved as { no: string } | null)?.no ?? ''} saved — ${from.name} to ${to.name}`);
    dirty = false;
    if (editId) { w.close(); return; }
    // MARG keeps the window open: a fresh entry with the cursor on Party Name.
    rows = [blank()]; party = false; mr = null; from = null; to = null; remark = ''; ready = false; noI.value = ''; cur = 0;
    drawHead(); draw(); lastBill();
    partyI.focus();
  }

  // ---------------------------------------------------------------- keys + clicks
  noI.addEventListener('blur', () => { noI.readOnly = true; if (!noI.value.trim()) noI.value = autoNo; });
  const editNo = () => { if (!ready) return; noI.readOnly = false; noI.focus(); noI.select(); };
  noI.addEventListener('mousedown', () => { if (ready) noI.readOnly = false; });
  noI.addEventListener('input', () => { dirty = true; });
  partyI.addEventListener('click', () => { if (!ready) run(partyStep); });
  taxS.addEventListener('change', () => { dirty = true; drawTotals(); });
  screen.querySelectorAll('[data-s=from],[data-s=to]').forEach((x) => x.addEventListener('click', () => { if (ready) run(changeStore); }));
  q('.marg-tools').addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).dataset.t;
    const open: Record<string, string> = { SALE: 'SALE', PURC: 'PURCHASE', SC: 'SALE_CHALLAN', PC: 'PURCHASE_CHALLAN', SR: 'SALE_RETURN', PR: 'PURCHASE_RETURN' };
    if (t === 'SAVE') run(saveStep);
    else if (t === 'SELECT') run(loadStep);
    else if (t && open[t] && allowed(`bill.new:${open[t]}`, t)) import('./sale.ts').then((m) => m.saleEntry(open[t]));
  });
  w.onKey = (_e, k) => {
    const el = document.activeElement as HTMLInputElement;
    if (busy) return k !== 'Escape' && k !== 'Tab' ? false : true;
    if (['Ctrl+W', 'Ctrl+S', 'End', 'F10'].includes(k) && ready) { if (k === 'End' && el === noI) return false; run(saveStep); return true; }
    if (k === 'F5' && ready) { run(loadStep); return true; }
    if (k === 'F9' && ready) { run(changeStore); return true; }
    if (el === dateI) {
      if (k === 'Enter') { if (ready) { if (checkDate()) focusCell(cur, 'name'); } else run(seriesStep); return true; }
      return false;
    }
    if (el === partyI) { if (k === 'Enter' || /^[A-Z]$/.test(k)) { if (!ready) run(partyStep); return true; } if (k === 'ArrowRight' || k === 'ArrowDown') { dateI.focus(); dateI.select(); return true; } return false; }
    if (el === noI) { if (k === 'Enter' || k === 'ArrowDown') { focusCell(cur, 'name'); return true; } return false; }
    if (el === taxS as unknown) {
      if (k === 'Y' || k === 'N') { taxS.value = k === 'Y' ? '1' : '0'; drawTotals(); return true; }
      if (k === 'Enter') { if (ready) focusCell(cur, 'name'); else run(taxStep); return true; }
      return false;
    }
    const i = Number(el?.dataset?.r), c = el?.dataset?.c;
    if (!ready || !c) {
      if (k === 'Enter') { if (ready) focusCell(cur, 'name'); else if (party && to) taxS.focus(); else partyI.focus(); return true; }
      return false;
    }
    if (k === 'Enter') { enterCell(el); return true; }
    if (k === 'Ctrl+Delete') { removeRow(i); return true; }
    if (k === 'ArrowDown') { if (c === 'qty' && !qtyOk(i)) { focusCell(i, 'qty'); return true; } if (rows[i + 1]) focusCell(i + 1, rows[i + 1].item_id ? c : 'name'); else if (rows[i].item_id) toBlank(); return true; }
    if (k === 'ArrowUp') { if (i > 0) focusCell(i - 1, rows[i - 1].item_id ? c : 'name'); return true; }
    if (k === 'ArrowLeft' && c === 'name' && (rows[i].item_id || !el.value)) { editNo(); return true; }
    if (c === 'name' && rows[i].item_id && (k === 'Tab')) { focusCell(i, 'qty'); return true; }
    return false;
  };
  w.beforeEsc = async () => (!busy && !dirty ? true : margConfirm('Exit W/o Save', false));

  drawHead(); draw(); lastBill();
  if (!editId) { setTimeout(() => { dateI.focus(); dateI.select(); }, 0); return; }
  // ---- alteration: the saved challan
  try {
    const t = await api<any>(`/store-transfers/${editId}`);
    kind = t.kind; party = true; dateI.value = slash(t.date); autoNo = t.no; noI.value = t.no; remark = t.remark ?? '';
    mr = t.mr_id ? { id: t.mr_id, name: t.mr_name ?? '' } : null; from = { id: t.from_store, name: t.from_name ?? '' }; to = { id: t.to_store, name: t.to_name ?? '' };
    taxS.value = t.tax ? '1' : '0';
    const ids = [...new Set((t.lines as any[]).map((l) => l.item_id as number))];
    const st = new Map(await Promise.all(ids.map(async (id) => [id, await stockOf(id)] as const)));
    rows = (t.lines as any[]).map((l): Row => ({ item_id: l.item_id, code: detOf(l.details).code ?? '', name: fullName(l.item_name, l.pack), unit: l.unit, gst: l.gst_rate, conv: Number(detOf(l.details).conv_box) || 0, batch_id: l.batch_id ?? 0, batch: l.batch,
      expiry: l.expiry, mrp: l.mrp, qty: l.qty, rate: l.rate, disc: l.disc_pct, avail: st.get(l.item_id)?.rows.find((b) => b.batch_id === (l.batch_id ?? 0))?.stock ?? 0, itemAvail: st.get(l.item_id)?.stock ?? 0 }));
    ready = true; dirty = false;
    rows.push(blank());
    drawHead(); draw(); focusCell(0, 'name');
  } catch (e) { err(e); w.close(); }
}

// ------------------------------------------------------------------ print
export async function printTransfer(id: number) {
  const [t, c] = await Promise.all([api<any>(`/store-transfers/${id}`), api<any>('/company')]);
  const n = (v: unknown) => `<td class="n">${v}</td>`;
  const html = `<h2 style="text-align:center;margin:0">${esc(c.name)}</h2><div style="text-align:center">${esc([c.address1, c.address2].filter(Boolean).join(', '))}${c.gstin ? `<br>GSTIN : ${esc(c.gstin)}` : ''}</div>
    <h3 style="text-align:center;margin:8px 0">STOCK ISSUE - STORE TRANSFER</h3>
    <table style="width:100%;margin-bottom:8px"><tr><td>FROM STORE : <b>${esc(t.from_name)}</b><br>TO STORE : <b>${esc(t.to_name)}</b></td><td style="text-align:right">Challan No. : <b>${esc(t.no)}</b><br>Date : <b>${fmtDate(t.date)}</b>${t.mr_name ? `<br>M.R. : ${esc(t.mr_name)}` : ''}</td></tr></table>
    <table class="grid"><tr><th>S.N.</th><th>Product</th><th>Batch</th><th>Exp.</th><th class="n">Qty</th><th>Unit</th><th class="n">Rate</th><th class="n">Dis%</th><th class="n">Amount</th></tr>
    ${t.lines.map((l: any, i: number) => `<tr><td>${i + 1}</td><td>${esc(fullName(l.item_name, l.pack))}</td><td>${esc(l.batch)}</td><td>${esc(expShort(l.expiry))}</td>${n(r3(l.qty))}<td>${esc(l.unit)}</td>${n(f2(l.rate))}${n(f2(l.disc_pct))}${n(f2(l.amount))}</tr>`).join('')}
    <tr class="total"><td colspan="4"><b>Total</b></td>${n(`<b>${r3(t.qty)}</b>`)}<td colspan="3"></td>${n(`<b>${f2(t.taxable)}</b>`)}</tr>
    ${t.tax ? `<tr><td colspan="8" class="n">GST</td>${n(f2(t.tax_amt))}</tr>` : ''}<tr class="total"><td colspan="8" class="n"><b>Challan Value</b></td>${n(`<b>${f2(t.net)}</b>`)}</tr></table>
    ${t.remark ? `<p>Remark : ${esc(t.remark)}</p>` : ''}<table style="width:100%;margin-top:46px"><tr><td>Issued by</td><td style="text-align:center">Received by</td><td style="text-align:right">For ${esc(c.name)}</td></tr></table>`;
  (await import('./billing.ts')).printHtml(html, 1);
}

// ------------------------------------------------------------------ Modify
/** Stock Issue → Modify: the MODIFY box (dates + challan no.), then STOCK ISSUE AS ON; Enter opens the alteration. */
export async function modifyTransfers() {
  const v = await fieldsBox('MODIFY', [['no', 'Challan No.', ''], ['from', 'From Date', dmy(fyStart())], ['to', 'To Date', dmy(today())]], (x) => {
    if (!normDate(x.from) || !normDate(x.to)) throw new Error('Enter dates as DD-MM-YYYY');
    if (iso(normDate(x.from)) > iso(normDate(x.to))) throw new Error('From date is after To date');
  });
  if (!v) return;
  const from = iso(normDate(v.from)), to = iso(normDate(v.to));
  const w = openWin(`STOCK ISSUE AS ON : ${dmy(to)}`, 'full', '<span><b>Enter / F3</b> Modify</span><span><b>F2</b> New</span><span><b>F10</b> Print</span><span><b>Alt+X</b> Export CSV</span><span><b>Del</b> Delete</span><span><b>Esc</b> Close</span>');
  w.body.style.height = '100%';
  const g = new GridList<any>(w.body, [
    { title: 'Date', get: (r) => fmtDate(r.date) }, { title: 'Challan No.', get: (r) => r.no }, { title: 'Particulars', get: () => 'STORE T/F' }, { title: 'From Store', get: (r) => r.from_name }, { title: 'To Store', get: (r) => r.to_name },
    { title: 'M.R.', get: (r) => r.mr_name ?? '' }, { title: 'Remark', get: (r) => r.remark }, { title: 'Qty', get: (r) => r3(r.qty), num: true }, { title: 'Amount', get: (r) => r.net, money: true },
  ], (r) => `${r.no} ${r.from_name} ${r.to_name} ${r.remark}`);
  g.footerRow = (rows) => `<tr class="total"><td colspan="7">Total (${rows.length} challans)</td><td class="n">${r3(rows.reduce((s, r) => s + r.qty, 0))}</td><td class="n">${money(rows.reduce((s, r) => s + r.net, 0))}</td></tr>`;
  const csv = () => exportGridCsv('Store_Transfers.csv', g.cols, g.view);
  addExportToWin(w, { onCsv: csv });
  const load = async () => g.setRows(await api(`/store-transfers?from=${from}&to=${to}`), true);
  await load();
  if (v.no) { g.search.value = v.no; g.filter(); }
  g.focus();
  const open = (r: any) => stockIssue(r.kind, r.id, () => load().catch(err));
  g.table.addEventListener('dblclick', () => { if (g.current) open(g.current); });
  w.onKey = (_e, k) => {
    if (g.nav(k)) return true;
    const cur = g.current;
    if (k === 'Alt+X') { csv(); return true; }
    if (k === 'F2') { if (allowed('transfer.new', 'Stock Issue')) { stockIssue('RETAIL'); reloadOnClose(() => load().catch(err)); } return true; }
    if ((k === 'Enter' || k === 'F3') && cur) { open(cur); return true; }
    if (k === 'F10' && cur) { printTransfer(cur.id).catch(err); return true; }
    if (k === 'Delete' && cur) {
      if (!canDelete()) { toast(NO_DELETE, true); return true; }
      confirmBox(`Delete challan ${cur.no} ? The goods go back to ${cur.from_name}.`, false).then(async (y) => {
        if (!y) return;
        await api(`/store-transfers/${cur.id}`, { method: 'DELETE' });
        toast('Challan deleted'); await load();
      }).catch(err);
      return true;
    }
    return false;
  };
}

// ------------------------------------------------------------------ reports
/** Godown Transfer Report: every product moved in a period. */
export async function transferReport() {
  let p = await askPeriod('GODOWN TRANSFER REPORT', fyStart(), today());
  if (!p) return;
  const w = openWin('GODOWN TRANSFER REPORT', 'full', '<span><b>F2</b> Date</span><span><b>Enter</b> Open challan</span><span><b>F10</b> Print challan</span><span><b>Alt+X</b> Export CSV</span><span><b>Esc</b> Close</span>');
  w.body.style.height = '100%';
  const g = new GridList<any>(w.body, [
    { title: 'Date', get: (r) => fmtDate(r.date) }, { title: 'Challan No.', get: (r) => r.no }, { title: 'From Store', get: (r) => r.from_name }, { title: 'To Store', get: (r) => r.to_name },
    { title: 'Product', get: (r) => fullName(r.item_name, r.pack) }, { title: 'Batch', get: (r) => r.batch }, { title: 'Exp.', get: (r) => expShort(r.expiry) }, { title: 'Qty', get: (r) => r3(r.qty), num: true }, { title: 'Unit', get: (r) => r.unit },
    { title: 'Rate', get: (r) => r.rate, money: true }, { title: 'Amount', get: (r) => r.amount, money: true }, { title: 'M.R.', get: (r) => r.mr_name ?? '' }, { title: 'Entered by', get: (r) => r.created_by },
  ], (r) => `${r.no} ${r.from_name} ${r.to_name} ${r.item_name} ${r.batch}`);
  g.footerRow = (rows) => `<tr class="total"><td colspan="7">Total (${rows.length} lines)</td><td class="n">${r3(rows.reduce((s, r) => s + r.qty, 0))}</td><td colspan="2"></td><td class="n">${money(rows.reduce((s, r) => s + r.amount, 0))}</td><td colspan="2"></td></tr>`;
  const csv = () => exportGridCsv('Godown_Transfer_Report.csv', g.cols, g.view);
  addExportToWin(w, { onCsv: csv });
  const load = async () => { g.setRows(await api(`/reports/store-transfers?from=${p!.from}&to=${p!.to}`), true); const t = w.el.querySelector('.win-title-text'); if (t) t.textContent = `GODOWN TRANSFER REPORT : ${fmtDate(p!.from)} TO ${fmtDate(p!.to)}`; };
  await load();
  g.focus();
  const open = (r: any) => (canAction('transfer.list') ? stockIssue(r.kind, r.id, () => load().catch(err)) : printTransfer(r.id).catch(err));
  g.table.addEventListener('dblclick', () => { if (g.current) open(g.current); });
  w.onKey = (_e, k) => {
    if (g.nav(k)) return true;
    if (k === 'Alt+X') { csv(); return true; }
    if (k === 'F2') { askPeriod('GODOWN TRANSFER REPORT', p!.from, p!.to).then((n) => { if (n) { p = n; return load(); } }).catch(err); return true; }
    if (k === 'Enter' && g.current) { open(g.current); return true; }
    if (k === 'F10' && g.current) { printTransfer(g.current.id).catch(err); return true; }
    return false;
  };
}

/** Godown Wise Stock Status: products down, stores across. */
export async function storeStockReport() {
  interface R { id: number; name: string; pack: string; unit: string; stock: number; mrp: number; by: Record<string, number> }
  const d = await api<{ stores: { id: number; name: string; status: string }[]; rows: R[] }>('/reports/store-stock');
  const stores = d.stores.filter((s) => s.status !== 'Inactive' || d.rows.some((r) => r.by[s.id]));
  let nonZero = true;
  const w = openWin('GODOWN WISE STOCK STATUS', 'full', '<span><b>F10</b> In stock / All</span><span><b>Enter</b> Item register</span><span><b>Alt+X</b> Export CSV</span><span><b>Esc</b> Close</span>');
  w.body.style.height = '100%';
  const cols: Col<R>[] = [{ title: 'Product', get: (r) => fullName(r.name, r.pack) }, { title: 'Unit', get: (r) => r.unit }, ...stores.map((s): Col<R> => ({ title: s.name, get: (r) => dash(r.by[s.id] ?? 0), num: true })),
    { title: 'Total', get: (r) => dash(r.stock), num: true }, { title: 'M.R.P.', get: (r) => r.mrp, money: true }];
  const g = new GridList<any>(w.body, cols as Col<any>[], (r) => r.name);
  g.footerRow = (rows: R[]) => `<tr class="total"><td colspan="2">Total (${rows.length} products)</td>${stores.map((s) => `<td class="n">${r3(rows.reduce((t, r) => t + (r.by[s.id] ?? 0), 0))}</td>`).join('')}<td class="n">${r3(rows.reduce((t, r) => t + r.stock, 0))}</td><td></td></tr>`;
  const show = () => g.setRows(nonZero ? d.rows.filter((r) => Object.keys(r.by).length) : d.rows, true);
  const csv = () => exportGridCsv('Godown_Wise_Stock.csv', g.cols, g.view);
  addExportToWin(w, { onCsv: csv });
  show();
  g.focus();
  const open = () => { const r = g.current; if (r) api<Item[]>('/items').then((l) => { const it = l.find((x) => x.id === r.id); if (it) return import('./stock.ts').then((m) => m.itemRegister(it, stores.map((s) => s.name))); }).catch(err); };
  g.table.addEventListener('dblclick', open);
  w.onKey = (_e, k) => {
    if (g.nav(k)) return true;
    if (k === 'Alt+X') { csv(); return true; }
    if (k === 'F10') { nonZero = !nonZero; show(); toast(nonZero ? 'Products in stock' : 'All products'); return true; }
    if (k === 'Enter') { open(); return true; }
    return false;
  };
}
