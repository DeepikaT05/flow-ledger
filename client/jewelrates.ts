// JEWELLERY company only — modelled on MARG ERP 9+ (Gold edition):
//  • Masters → Rate & Discount Master → Gold Rates & Makings → TODAY'S GOLD RATES
//    (Todays Date, Gold / Silver Sale & Purchase Rate; bills pick the rate in force on their date).
//  • … → Making Charges->General: the GROUP list with SALE RATE / PURCHASE RATE (Enter-Change).
//  • Stocks → Stock Valuation: SELECT GROUP with its CONTROL BOX, the STOCK VALUATION box
//    (Format / Sales Rate / Purity & Polish / As on Date, View · Print · Excel · Cancel),
//    "Please Relax", then the VIEW report: tag-wise SET, GROSS_WT, DIM_WT, DIM_AMT, STN_WT,
//    STN_AMT, NET_WT, MAKING … with Sub Total / Continued / Page No. and group / item totals.
import { api, esc, h, toast, today, openWin, type Win } from './ui.ts';
import { margPop, margConfirm } from './margui.ts';
import { downloadCsv } from './export.ts';

const f2 = (n: unknown) => Number(n ?? 0).toFixed(2);
const f3 = (n: unknown) => Number(n ?? 0).toFixed(3);
const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** dd/mm/yyyy as MARG shows it in these boxes. */
const dslash = (iso: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
/** Typed date → YYYY-MM-DD (7/3/27, 07-03-2027, 2027-03-07); '' when not a real date. */
function isoOf(d: string): string {
  const s = d.trim();
  let y: number, mo: number, dd: number;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) { y = +m[1]; mo = +m[2]; dd = +m[3]; } else {
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
    if (!m) return '';
    dd = +m[1]; mo = +m[2]; y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  }
  const t = new Date(Date.UTC(y, mo - 1, dd));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== dd) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

export interface JwRates { date: string; rate_date: string; gold_sale: number; gold_purchase: number; silver_sale: number; silver_purchase: number }
export interface JwGroup { group: string; sale_rate: number; purchase_rate: number }

/** A small MARG box in the middle of the screen (title bar + body), like TODAY'S GOLD RATES. */
function margBox(title: string, width: string): Win {
  const p = margPop(title, '', width);
  p.el.classList.add('jr-box');
  return p;
}

// ------------------------------------------------------------------ TODAY'S GOLD RATES
export async function todaysGoldRates() {
  const first = await api<JwRates>(`/jewel/rates?date=${today()}`);
  const p = margBox("TODAY'S GOLD RATES", '560px');
  p.setFoot('<span><b>Enter</b>-Next</span><span><b>Esc</b>-Exit</span>');
  const box = h('div', { class: 'jr-form' });
  const row = (k: string, a: string, b: string) => `<label>${a}</label><label>${b}</label><span>:</span><input data-k="${k}" autocomplete="off" spellcheck="false">`;
  box.innerHTML = row('date', 'Todays', 'Date') + row('gold_sale', 'Gold', 'Sale &nbsp; &nbsp; &nbsp;Rate') + row('gold_purchase', 'Gold', 'Purchase Rate')
    + row('silver_sale', 'Silver', 'Sale &nbsp; &nbsp; &nbsp;Rate') + row('silver_purchase', 'Silver', 'Purchase Rate');
  p.body.append(box);
  const inputs = [...box.querySelectorAll('input')] as HTMLInputElement[];
  const by = (k: string) => inputs.find((i) => i.dataset.k === k)!;
  const RATES = ['gold_sale', 'gold_purchase', 'silver_sale', 'silver_purchase'] as const;
  let dirty = false;
  const fill = (r: JwRates) => {
    by('date').value = dslash(r.date);
    for (const k of RATES) by(k).value = f2(r[k]);
    dirty = false;
  };
  fill(first);
  inputs.forEach((i) => {
    i.addEventListener('focus', () => i.select());
    i.addEventListener('input', () => { dirty = true; });
    if (i.dataset.k !== 'date') i.classList.add('n');
  });
  by('date').focus();

  const save = async () => {
    const date = isoOf(by('date').value);
    if (!date) { toast('Invalid date — enter it as DD/MM/YYYY', true); by('date').focus(); return false; }
    const body: Record<string, unknown> = { date };
    for (const k of RATES) {
      const v = Number(by(k).value || 0);
      if (!Number.isFinite(v) || v < 0) { toast('Enter a valid rate', true); by(k).focus(); return false; }
      body[k] = v;
    }
    try {
      await api('/jewel/rates', { method: 'PUT', body });
      toast(`Gold / Silver rates saved for ${dslash(date)}`);
      dirty = false;
      return true;
    } catch (e) { toast((e as Error).message, true); return false; }
  };
  p.beforeEsc = async () => {
    if (!dirty) return true;
    if (await margConfirm('Save Rates ?')) return save();
    return true;
  };
  p.onKey = (e, k) => {
    const t = e.target as HTMLInputElement;
    const i = inputs.indexOf(t);
    if (i < 0) return false;
    if (k === 'Enter') {
      if (t.dataset.k === 'date') {
        const iso = isoOf(t.value);
        if (!iso) { toast('Invalid date — enter it as DD/MM/YYYY', true); t.select(); return true; }
        // A date typed here shows the rates already set for it (or the last ones before it).
        api<JwRates>(`/jewel/rates?date=${iso}`).then((r) => { fill({ ...r, date: iso }); dirty = r.rate_date !== iso; by('gold_sale').focus(); })
          .catch((er) => toast((er as Error).message, true));
        return true;
      }
      if (i < inputs.length - 1) { inputs[i + 1].focus(); return true; }
      save().then((ok) => { if (ok) { p.close(); makingChargesGeneral(); } });
      return true;
    }
    if (k === 'ArrowDown' && i < inputs.length - 1) { inputs[i + 1].focus(); return true; }
    if (k === 'ArrowUp' && i > 0) { inputs[i - 1].focus(); return true; }
    return false;
  };
}

// ------------------------------------------------------------------ GROUP RATE LISTS
// Making Charg/Polish->General / ->Party and Diamond/Stone Rates->General / ->Party: the MARG
// GROUP list with two rate columns; Enter-Change edits the first, then the second, and saves the row.
interface GrpRate { group: string; rate1: number; rate2: number }
type RateKind = 'MK' | 'DS';
const KIND_COLS: Record<RateKind, [string, string]> = { MK: ['SALE RATE', 'PURCHASE RATE'], DS: ['DIAMOND RATE', 'STONE RATE'] };

async function groupRateList(kind: RateKind, party?: { id: number; name: string }) {
  let groups = await api<GrpRate[]>(`/jewel/group-rates?kind=${kind}&party=${party?.id ?? 0}`);
  const [c1, c2] = KIND_COLS[kind];
  const w = openWin('GROUP', 'full', '');
  w.el.classList.add('marg', 'jr-win');
  w.setFoot('<span><b>Enter</b>-Change</span>');
  w.body.innerHTML = `<div class="jr-grp">
      <div class="cap">GROUP${party ? `<span class="pty">${esc(party.name.toUpperCase())}</span>` : ''}</div>
      <div class="hd"><span></span><span>${c1}</span><span>${c2}</span></div>
      <div class="rows"></div>
      <div class="find">Find ? &gt;&gt; &nbsp;<span>[</span><input autocomplete="off" spellcheck="false"><span>]</span></div>
    </div>`;
  const rowsBox = w.body.querySelector('.rows') as HTMLElement;
  const find = w.body.querySelector('.find input') as HTMLInputElement;
  let sel = 0;
  /** Rows changed in this visit show their rates as 160.00, as MARG does. */
  const changed = new Set<string>();
  /** Which cell is being changed: 1 = first rate, 2 = second rate. */
  let edit: 1 | 2 | null = null;
  const cell = (g: GrpRate, i: number, f: 1 | 2) => {
    const v = f === 1 ? g.rate1 : g.rate2;
    if (i === sel && edit === f) return `<span class="n"><input class="ed" value="${f2(v)}" autocomplete="off"></span>`;
    return `<span class="n">${changed.has(g.group) ? f2(v) : Number(v) ? String(r2(v)) : '0'}</span>`;
  };
  const draw = () => {
    rowsBox.innerHTML = groups.map((g, i) => `<div class="r${i === sel ? ' sel' : ''}" data-i="${i}"><span>${esc(g.group)}</span>${cell(g, i, 1)}${cell(g, i, 2)}</div>`).join('');
    rowsBox.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    const ed = rowsBox.querySelector('input.ed') as HTMLInputElement | null;
    if (ed) { ed.focus(); ed.select(); } else find.focus();
  };
  const saveRow = (g: GrpRate) => api('/jewel/group-rates', { method: 'PUT', body: { kind, party: party?.id ?? 0, group: g.group, rate1: g.rate1, rate2: g.rate2 } });
  find.addEventListener('input', () => {
    const q = find.value.trim().toUpperCase();
    if (!q) return;
    const i = groups.findIndex((g) => g.group.startsWith(q));
    const j = i >= 0 ? i : groups.findIndex((g) => g.group.includes(q));
    if (j >= 0) { sel = j; draw(); }
  });
  rowsBox.addEventListener('click', (e) => {
    const r = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null;
    if (r && !edit) { sel = Number(r.dataset.i); draw(); }
  });
  rowsBox.addEventListener('dblclick', () => { if (!edit) { edit = 1; draw(); } });
  w.beforeEsc = () => {
    if (edit) { edit = null; draw(); return false; }   // Esc leaves the cell, a second Esc the list
    return true;
  };
  w.onKey = (_e, k) => {
    const g = groups[sel];
    if (edit && g) {
      const ed = rowsBox.querySelector('input.ed') as HTMLInputElement | null;
      if (k === 'Enter' && ed) {
        const v = Number(ed.value || 0);
        if (!Number.isFinite(v) || v < 0) { toast('Enter a valid rate', true); ed.select(); return true; }
        if (edit === 1) { g.rate1 = r2(v); edit = 2; changed.add(g.group); draw(); return true; }
        g.rate2 = r2(v);
        edit = null;
        saveRow(g).then(() => { sel = Math.min(groups.length - 1, sel + 1); draw(); })
          .catch((er) => { toast((er as Error).message, true); draw(); });
        return true;
      }
      return false;   // typing goes into the cell
    }
    if (k === 'ArrowDown') { sel = Math.min(groups.length - 1, sel + 1); draw(); return true; }
    if (k === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); return true; }
    if (k === 'PageDown') { sel = Math.min(groups.length - 1, sel + 15); draw(); return true; }
    if (k === 'PageUp') { sel = Math.max(0, sel - 15); draw(); return true; }
    if (k === 'Home' || k === 'Ctrl+Home') { sel = 0; draw(); return true; }
    if (k === 'End' || k === 'Ctrl+End') { sel = groups.length - 1; draw(); return true; }
    if (k === 'Enter' && g) { find.value = ''; edit = 1; draw(); return true; }
    return false;
  };
  draw();
  w.onClose = () => { groups = []; };
}

/** The LEDGERS window first, as MARG does for the ->Party lists. */
async function partyThen(kind: RateKind) {
  const p = await (await import('./sale.ts')).pickParty();
  if (p) await groupRateList(kind, { id: p.id, name: p.name });
}
export const makingChargesGeneral = () => groupRateList('MK');
export const makingChargesParty = () => partyThen('MK');
export const diamondStoneGeneral = () => groupRateList('DS');
export const diamondStoneParty = () => partyThen('DS');

// ------------------------------------------------------------------ STOCK VALUATION
/**
 * SELECT GROUP + CONTROL BOX: + select one, - unselect one, * select all, / unselect all,
 * Space select / unselect, Enter select & execute (the highlighted group when none is ticked),
 * Tab multiple select (tick and move down), F11 select all, Esc exit. Typing goes into Find ?.
 */
function selectGroup(groups: string[]): Promise<string[] | null> {
  return new Promise((resolve) => {
    const w = openWin('SELECT GROUP', 'small');
    w.el.classList.add('marg', 'jr-sel');
    w.el.classList.remove('small');
    w.setFoot('<span><b>?</b>-Search</span><span><b>Tab</b>-Multiple Select</span><span><b>F10</b>-Selected Supplier</span><span><b>F11</b>-Select All Active</span>');
    w.body.innerHTML = `<div class="ss-wrap jr-sg">
      <div class="ss-ctrl"><div class="bar">CONTROL BOX</div>
        <div>+ &nbsp; - Select One</div><div>- &nbsp; - Unselect One</div><div>* &nbsp; - Select All</div><div>/ &nbsp; - Unselect All</div>
        <div>S_Bar- Select/Unselect</div><div>&#8629; &nbsp; - Select&amp; Execute</div><div>Tab - No. Selection</div><div>Esc - Exit</div></div>
      <div class="ss-list"><div class="bar">SELECT GROUP</div><div class="rows"></div>
        <div class="find">Find ? &nbsp;<span>[</span><input autocomplete="off" spellcheck="false"><span>]</span></div>
        <div class="pref"><span>Preference : List/Reorder &nbsp;:</span><span>Bill &nbsp;:</span><span>Dump Days &nbsp;:</span><span>Exp.Upto :</span><span>GP.% :</span></div></div></div>`;
    const rowsBox = w.body.querySelector('.rows') as HTMLElement;
    const find = w.body.querySelector('.find input') as HTMLInputElement;
    const picked = new Set<string>();
    let sel = groups.length > 1 ? 1 : 0;   // MARG starts on the first real group, below -BLANK-
    const draw = () => {
      rowsBox.innerHTML = groups.map((g, i) => `<div class="${i === sel ? 'sel' : ''}" data-i="${i}">${picked.has(g) ? '&#8730;' : '&nbsp;'}${esc(g)}</div>`).join('');
      rowsBox.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    };
    let done = false;
    const finish = (v: string[] | null) => { if (done) return; done = true; w.close(); resolve(v); };
    find.addEventListener('input', () => {
      const q = find.value.trim().toUpperCase();
      if (!q) return;
      let i = groups.findIndex((g) => g.startsWith(q));
      if (i < 0) i = groups.findIndex((g) => g.includes(q));
      if (i >= 0) { sel = i; draw(); }
    });
    rowsBox.addEventListener('click', (e) => {
      const r = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null;
      if (r) { sel = Number(r.dataset.i); draw(); find.focus(); }
    });
    rowsBox.addEventListener('dblclick', () => finish(picked.size ? groups.filter((g) => picked.has(g)) : [groups[sel]]));
    w.beforeEsc = () => { finish(null); return false; };
    find.focus();
    w.onKey = (_e, k) => {
      const cur = groups[sel];
      if (k === 'ArrowDown') { sel = Math.min(groups.length - 1, sel + 1); draw(); return true; }
      if (k === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); return true; }
      if (k === 'PageDown') { sel = Math.min(groups.length - 1, sel + 12); draw(); return true; }
      if (k === 'PageUp') { sel = Math.max(0, sel - 12); draw(); return true; }
      if (k === '+') { picked.add(cur); draw(); return true; }
      if (k === '-') { picked.delete(cur); draw(); return true; }
      if (k === '*' || k === 'F11') { groups.forEach((g) => picked.add(g)); draw(); return true; }
      if (k === '/') { picked.clear(); draw(); return true; }
      if (k === 'Space') { if (picked.has(cur)) picked.delete(cur); else picked.add(cur); draw(); return true; }
      if (k === 'Tab') { picked.add(cur); sel = Math.min(groups.length - 1, sel + 1); draw(); return true; }
      if (k === 'Enter') { finish(picked.size ? groups.filter((g) => picked.has(g)) : [cur]); return true; }
      if (k === 'Escape') { finish(null); return true; }
      return false;
    };
    draw();
  });
}

type Fmt = 'TAG' | 'ITEM' | 'GROUP';
interface ValOpts { format: Fmt; salesRate: boolean; purity: boolean; upto: string; act: 'view' | 'print' | 'excel' }

/** STOCK VALUATION box: Format, Sales Rate, Purity & Polish, As on Date — View · Print · Excel · Cancel. */
function valuationBox(init: Omit<ValOpts, 'act'>): Promise<ValOpts | null> {
  return new Promise((resolve) => {
    const p = margBox('STOCK VALUATION', '520px');
    p.setFoot('<span><b>Enter</b>-Next</span><span><b>V/P/E</b>-View / Print / Excel</span><span><b>Esc</b>-Cancel</span>');
    const box = h('div', { class: 'jr-form jr-sv' });
    box.innerHTML = `
      <label>Format</label><span>:</span><select data-k="format"><option value="TAG">Tag Wise</option><option value="ITEM">Item Wise</option><option value="GROUP">Group Wise</option></select>
      <label>Sales Rate</label><span>:</span><select data-k="sales"><option>No</option><option>Yes</option></select>
      <label>Purity &amp; Polish</label><span>:</span><select data-k="purity"><option>No</option><option>Yes</option></select>
      <label>As on Date</label><span>:</span><input data-k="upto" autocomplete="off" spellcheck="false">
      <div class="btns"><button data-a="view"><u>V</u>iew</button><button data-a="print"><u>P</u>rint</button><button data-a="excel"><u>E</u>xcel</button><button data-a="cancel"><u>C</u>ancel</button></div>`;
    p.body.append(box);
    const fmt = box.querySelector('[data-k=format]') as HTMLSelectElement;
    const sales = box.querySelector('[data-k=sales]') as HTMLSelectElement;
    const pur = box.querySelector('[data-k=purity]') as HTMLSelectElement;
    const upto = box.querySelector('[data-k=upto]') as HTMLInputElement;
    const btns = [...box.querySelectorAll('button')] as HTMLButtonElement[];
    fmt.value = init.format; sales.value = init.salesRate ? 'Yes' : 'No'; pur.value = init.purity ? 'Yes' : 'No'; upto.value = dslash(init.upto);
    const order: HTMLElement[] = [fmt, sales, pur, upto, btns[0]];
    let done = false;
    const finish = (v: ValOpts | null) => { if (done) return; done = true; p.close(); resolve(v); };
    const go = (act: string) => {
      if (act === 'cancel') { finish(null); return; }
      const iso = isoOf(upto.value);
      if (!iso) { toast('Invalid date — enter it as DD/MM/YYYY', true); upto.focus(); upto.select(); return; }
      finish({ format: fmt.value as Fmt, salesRate: sales.value === 'Yes', purity: pur.value === 'Yes', upto: iso, act: act as ValOpts['act'] });
    };
    btns.forEach((b) => b.addEventListener('click', () => go(b.dataset.a!)));
    p.beforeEsc = () => { finish(null); return false; };
    fmt.focus();
    p.onKey = (e, k) => {
      const t = e.target as HTMLElement;
      // Space on a Yes / No box flips it, as in MARG.
      if (k === 'Space' && (t === sales || t === pur)) { (t as HTMLSelectElement).value = (t as HTMLSelectElement).value === 'Yes' ? 'No' : 'Yes'; return true; }
      if (t.tagName === 'BUTTON') {
        const i = btns.indexOf(t as HTMLButtonElement);
        if (k === 'ArrowRight' || k === 'Tab') { btns[(i + 1) % btns.length].focus(); return true; }
        if (k === 'ArrowLeft') { btns[(i + btns.length - 1) % btns.length].focus(); return true; }
        if (k === 'Enter') { go((t as HTMLButtonElement).dataset.a!); return true; }
        if (k === 'ArrowUp') { upto.focus(); return true; }
      }
      if (t !== upto && ['V', 'P', 'E', 'C'].includes(k)) { go({ V: 'view', P: 'print', E: 'excel', C: 'cancel' }[k]!); return true; }
      if (k === 'Enter' || k === 'ArrowDown') {
        const i = order.indexOf(t);
        if (i >= 0 && i < order.length - 1) { order[i + 1].focus(); if (order[i + 1] === upto) upto.select(); return true; }
      }
      if (k === 'ArrowUp') {
        const i = order.indexOf(t);
        if (i > 0) { order[i - 1].focus(); return true; }
      }
      return false;
    };
  });
}

interface ValRow {
  group: string; item_id: number; item: string; ref: string; sets: number; gross: number; dim_wt: number; dim_amt: number;
  stn_wt: number; stn_amt: number; net: number; pure: number; polish_wt: number; purity: number; purity_unit: string;
  making: number; making_unit: string; metal: string;
  // worked out here
  rate?: number; metal_amt?: number; mkg_amt?: number; value?: number;
}
interface ValData { upto: string; rates: { gold_sale: number; silver_sale: number; rate_date: string }; group_making: Record<string, number>; rows: ValRow[] }

const UNIT: Record<string, string> = { GM: 'G', '%': '%', PCS: 'P', FIX: 'F' };
/** Metal value at the As-on date's sale rate, making on it, and the piece's value. */
function valueRows(d: ValData) {
  for (const r of d.rows) {
    // A piece with no making of its own takes its GROUP's sale making (per gram of net weight).
    if (!r.making && d.group_making[r.group]) { r.making = d.group_making[r.group]; r.making_unit = 'GM'; }
    const rate = r.metal === 'GOLD' ? d.rates.gold_sale : r.metal === 'SILVER' ? d.rates.silver_sale : 0;
    const metalAmt = r2((r.pure + r.polish_wt) * rate);
    const u = r.making_unit;
    const mkg = u === 'GM' ? r.making * r.net : u === '%' ? (metalAmt * r.making) / 100 : u === 'PCS' ? r.making * r.sets : r.making;
    r.rate = rate; r.metal_amt = metalAmt; r.mkg_amt = r2(mkg); r.value = r2(metalAmt + mkg + r.dim_amt + r.stn_amt);
  }
}

interface Col { t: string; w: number; get: (r: Tot) => string; num?: boolean }
interface Tot { sets: number; gross: number; dim_wt: number; dim_amt: number; stn_wt: number; stn_amt: number; net: number; pure: number; polish_wt: number; mkg_amt: number; metal_amt: number; value: number; making?: string; purity?: string; rate?: string }
const zero = (): Tot => ({ sets: 0, gross: 0, dim_wt: 0, dim_amt: 0, stn_wt: 0, stn_amt: 0, net: 0, pure: 0, polish_wt: 0, mkg_amt: 0, metal_amt: 0, value: 0 });
function add(t: Tot, r: ValRow | Tot) {
  t.sets = r2(t.sets + r.sets); t.gross = r3(t.gross + r.gross); t.dim_wt = r3(t.dim_wt + r.dim_wt); t.dim_amt = r2(t.dim_amt + r.dim_amt);
  t.stn_wt = r3(t.stn_wt + r.stn_wt); t.stn_amt = r2(t.stn_amt + r.stn_amt); t.net = r3(t.net + r.net); t.pure = r3(t.pure + r.pure);
  t.polish_wt = r3(t.polish_wt + r.polish_wt); t.mkg_amt = r2(t.mkg_amt + (r.mkg_amt ?? 0)); t.metal_amt = r2(t.metal_amt + (r.metal_amt ?? 0)); t.value = r2(t.value + (r.value ?? 0));
}

function columns(o: ValOpts): Col[] {
  const cols: Col[] = [
    { t: 'SET', w: 7, get: (r) => String(r2(r.sets)), num: true },
    { t: 'GROSS_WT', w: 11, get: (r) => f3(r.gross), num: true },
    { t: 'DIM_WT', w: 10, get: (r) => f3(r.dim_wt), num: true },
    { t: 'DIM_AMT', w: 11, get: (r) => f2(r.dim_amt), num: true },
    { t: 'STN_WT', w: 10, get: (r) => f3(r.stn_wt), num: true },
    { t: 'STN_AMT', w: 11, get: (r) => f2(r.stn_amt), num: true },
    { t: 'NET_WT', w: 11, get: (r) => f3(r.net), num: true },
  ];
  if (o.purity) {
    cols.push({ t: 'PURITY', w: 9, get: (r) => r.purity ?? '', num: true });
    cols.push({ t: 'PURE_WT', w: 11, get: (r) => f3(r.pure), num: true });
    cols.push({ t: 'POLISH', w: 10, get: (r) => f3(r.polish_wt), num: true });
  }
  // MAKING: the piece's rate with its unit (70.00G = per gram); a total line shows the making amount.
  cols.push({ t: 'MAKING', w: 11, get: (r) => r.making ?? String(Math.round(r.mkg_amt)), num: true });
  if (o.salesRate) {
    cols.push({ t: 'RATE', w: 10, get: (r) => r.rate ?? '', num: true });
    cols.push({ t: 'METAL_AMT', w: 13, get: (r) => f2(r.metal_amt), num: true });
    cols.push({ t: 'MKG_AMT', w: 11, get: (r) => f2(r.mkg_amt), num: true });
    cols.push({ t: 'VALUE', w: 14, get: (r) => f2(r.value), num: true });
  }
  return cols;
}

type LineKind = 'head' | 'group' | 'item' | 'tag' | 'sub' | 'tot' | 'gtot' | 'dash' | 'blank' | 'cont' | 'page' | 'end' | 'colhd';
interface Line { kind: LineKind; text?: string; tot?: Tot; desc?: string; item_id?: number }

/** The report as MARG prints it: pages of PAGE lines, each ending in Sub Total / Continued. */
function buildLines(d: ValData, o: ValOpts, company: { name: string; station: string }): Line[] {
  const PAGE = 55;
  const out: Line[] = [];
  let page = 1;
  let onPage = 0;
  let pageTot = zero();
  const header = () => {
    out.push({ kind: 'head', text: company.name });
    if (company.station && page === 1) out.push({ kind: 'head', text: company.station });
    if (page > 1) out.push({ kind: 'page', text: `Page No..${page}` });
    out.push({ kind: 'dash' }, { kind: 'colhd' }, { kind: 'dash' });
  };
  const push = (l: Line, counts = true) => {
    if (counts && onPage >= PAGE) {
      out.push({ kind: 'dash' }, { kind: 'sub', desc: 'Sub Total', tot: pageTot }, { kind: 'dash' }, { kind: 'cont', text: `Continued..${page + 1}` }, { kind: 'blank' });
      page += 1; onPage = 0; pageTot = zero();
      header();
    }
    out.push(l);
    if (counts) onPage += 1;
  };
  header();
  const grand = zero();
  const groups = [...new Set(d.rows.map((r) => r.group))];
  for (const g of groups) {
    const gRows = d.rows.filter((r) => r.group === g);
    const gTot = zero();
    if (o.format !== 'GROUP') push({ kind: 'group', desc: g });
    const items = [...new Set(gRows.map((r) => `${r.item_id}`))];
    for (const id of items) {
      const iRows = gRows.filter((r) => `${r.item_id}` === id);
      const iTot = zero();
      for (const r of iRows) add(iTot, r);
      if (o.format === 'TAG') {
        push({ kind: 'item', desc: iRows[0].item.toUpperCase(), item_id: iRows[0].item_id });
        for (const r of iRows) {
          const t: Tot = { ...zero(), making: `${f2(r.making)}${UNIT[r.making_unit] ?? ''}`, purity: r.purity ? `${r2(r.purity)}${r.purity_unit === 'K' ? 'K' : ''}` : '', rate: r.rate ? f2(r.rate) : '' };
          add(t, r);
          push({ kind: 'tag', desc: r.ref, tot: t, item_id: r.item_id });
          add(pageTot, r);
        }
        if (iRows.length > 1 || items.length > 1) {
          push({ kind: 'dash' }, false);
          push({ kind: 'tot', desc: `${iRows[0].item.toUpperCase()} To`, tot: iTot });
          push({ kind: 'dash' }, false);
        }
      } else if (o.format === 'ITEM') {
        push({ kind: 'tag', desc: iRows[0].item.toUpperCase(), tot: iTot, item_id: iRows[0].item_id });
        add(pageTot, iTot);
      } else {
        add(pageTot, iTot);
      }
      add(gTot, iTot);
    }
    if (o.format === 'GROUP') push({ kind: 'tag', desc: g, tot: gTot });
    else {
      push({ kind: 'dash' }, false);
      push({ kind: 'gtot', desc: `${g} To`, tot: gTot });
      push({ kind: 'dash' }, false);
    }
    add(grand, gTot);
  }
  out.push({ kind: 'dash' }, { kind: 'gtot', desc: 'Total', tot: grand }, { kind: 'dash' }, { kind: 'end', text: '*** End of Report ***' });
  return out;
}

const DESC_W = 34;
const pad = (s: string, w: number, right = false) => (right ? s.slice(0, w).padStart(w) : s.slice(0, w).padEnd(w));
/** One line of the report as plain text (also what F3 / Print / the screen show). */
function lineText(l: Line, cols: Col[], width: number): string {
  const nums = (t: Tot) => cols.map((c) => pad(c.get(t), c.w, true)).join('');
  switch (l.kind) {
    case 'head': { const t = l.text ?? ''; return ' '.repeat(Math.max(0, Math.floor((width - t.length) / 2))) + t; }
    case 'page': return pad(l.text ?? '', width, true);
    case 'cont': return pad(l.text ?? '', width, true);
    case 'end': return l.text ?? '';
    case 'dash': return '-'.repeat(width);
    case 'blank': return '';
    case 'colhd': return pad('DESCRIPTION', DESC_W) + cols.map((c) => pad(c.t, c.w, true)).join('');
    case 'group': return pad(l.desc ?? '', width);
    case 'item': return pad(`  ${l.desc ?? ''}`, width);
    case 'tag': return pad(`      ${l.desc ?? ''}`, DESC_W) + nums(l.tot!);
    case 'sub': case 'tot': case 'gtot': return pad(l.desc ?? '', DESC_W) + nums(l.tot!);
    default: return '';
  }
}

/** "Please Relax" while the report is worked out. */
export function pleaseRelax() {
  const el = h('div', { class: 'jr-relax' }, '<span>Please Relax</span>');
  document.body.append(el);
  return () => el.remove();
}

export async function jewelStockValuation() {
  // MARG asks the store first (SELECT STORE with its CONTROL BOX), then the groups.
  const stores = await (await import('./stock.ts')).selectStore();
  if (!stores) return;
  const groups = (await api<JwGroup[]>('/jewel/groups')).map((g) => g.group);
  const chosen = await selectGroup(groups);
  if (!chosen) return;
  let opts: Omit<ValOpts, 'act'> = { format: 'TAG', salesRate: false, purity: false, upto: today() };
  for (;;) {
    const o = await valuationBox(opts);
    if (!o) return;
    opts = { format: o.format, salesRate: o.salesRate, purity: o.purity, upto: o.upto };
    const done = pleaseRelax();
    let data: ValData;
    let company: { name: string; address2?: string; station?: string };
    try {
      [data, company] = await Promise.all([
        api<ValData>(`/reports/jewel-stock-valuation?upto=${o.upto}&groups=${encodeURIComponent(chosen.join(','))}`),
        api<{ name: string; address2?: string; station?: string }>('/company'),
      ]);
    } catch (e) { done(); toast((e as Error).message, true); return; }
    done();
    if (!data.rows.length) { toast('No stock in the selected group(s)', true); continue; }
    valueRows(data);
    const cols = columns(o);
    const width = DESC_W + cols.reduce((s, c) => s + c.w, 0);
    const lines = buildLines(data, o, { name: company.name.toUpperCase(), station: String(company.station || company.address2 || '').toUpperCase() });
    const text = lines.map((l) => lineText(l, cols, width));
    if (o.act === 'excel') { exportCsv(data, o, cols); continue; }
    if (o.act === 'print') {
      (await import('./billing.ts')).printHtml(`<pre style="font:11px 'Courier New',monospace;margin:0">${esc(text.join('\n'))}</pre>`, 1);
      continue;
    }
    await viewReport(lines, text, data, o, cols);
    return;
  }
}

function exportCsv(d: ValData, o: ValOpts, cols: Col[]) {
  const head = ['GROUP', 'ITEM', 'TAG', ...cols.map((c) => c.t)];
  const rows = d.rows.map((r) => {
    const t: Tot = { ...zero(), making: `${f2(r.making)}${UNIT[r.making_unit] ?? ''}`, purity: r.purity ? String(r2(r.purity)) : '', rate: r.rate ? f2(r.rate) : '' };
    add(t, r);
    return [r.group, r.item, r.ref, ...cols.map((c) => c.get(t))];
  });
  downloadCsv(`Stock_Valuation_${o.upto}.csv`, head, rows);
}

/** VIEW: the report on screen — a line bar to move, Find ?, Line: n, Enter-Edit, F3-Save. */
function viewReport(lines: Line[], text: string[], d: ValData, o: ValOpts, cols: Col[]): Promise<void> {
  return new Promise((resolve) => {
    const w = openWin('VIEW', 'full', '');
    w.el.classList.add('marg', 'jr-view');
    w.setFoot('');
    w.body.innerHTML = `<div class="jv">
      <div class="jv-top"><span class="dt"></span></div>
      <div class="jv-page"></div>
      <div class="jv-foot"><span class="help">HELP</span><span>Find ? &nbsp;[</span><input autocomplete="off" spellcheck="false"><span>]</span>
        <span class="ln"></span><span>Enter-Edit &nbsp;F3-Save &nbsp;Tab-Line</span><span class="rt"></span></div></div>`;
    const page = w.body.querySelector('.jv-page') as HTMLElement;
    const find = w.body.querySelector('.jv-foot input') as HTMLInputElement;
    const lnEl = w.body.querySelector('.jv-foot .ln') as HTMLElement;
    (w.body.querySelector('.jv-foot .rt') as HTMLElement).textContent = d.rates.rate_date && o.salesRate
      ? `Rate: Gold ${f2(d.rates.gold_sale)} Silver ${f2(d.rates.silver_sale)} (${dslash(d.rates.rate_date)})` : `As on ${dslash(o.upto)}`;
    page.innerHTML = text.map((t, i) => `<div class="l k-${lines[i].kind}" data-i="${i}">${esc(t) || '&nbsp;'}</div>`).join('');
    const dtEl = w.body.querySelector('.jv-top .dt') as HTMLElement;
    const tick = () => {
      const n = new Date();
      const dd = `${String(n.getDate()).padStart(2, '0')}/${String(n.getMonth() + 1).padStart(2, '0')}/${n.getFullYear()}`;
      dtEl.textContent = `${dd}(${n.toLocaleDateString('en-US', { weekday: 'short' })})(F) ${n.toTimeString().slice(0, 8)}`;
    };
    tick();
    const clock = window.setInterval(tick, 1000);
    const els = [...page.children] as HTMLElement[];
    // The bar moves over the lines that carry figures or names, as in MARG.
    const movable = (i: number) => !['dash', 'blank', 'colhd'].includes(lines[i].kind);
    let sel = 0;   // MARG opens the view on Line:1
    const draw = () => {
      els.forEach((e, i) => e.classList.toggle('sel', i === sel));
      els[sel]?.scrollIntoView({ block: 'nearest' });
      lnEl.textContent = `Line:${sel + 1}`;
    };
    const step = (dir: number, n = 1) => {
      let i = sel;
      for (let c = 0; c < n; c++) {
        let j = i + dir;
        while (j >= 0 && j < lines.length && !movable(j)) j += dir;
        if (j < 0 || j >= lines.length) break;
        i = j;
      }
      sel = i; draw();
    };
    page.addEventListener('click', (e) => {
      const r = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null;
      if (r && movable(Number(r.dataset.i))) { sel = Number(r.dataset.i); draw(); find.focus(); }
    });
    find.addEventListener('input', () => {
      const q = find.value.trim().toUpperCase();
      if (!q) return;
      const i = text.findIndex((t, k) => k > 0 && movable(k) && t.toUpperCase().includes(q));
      if (i >= 0) { sel = i; draw(); }
    });
    const saveText = () => {
      const blob = new Blob([text.join('\r\n')], { type: 'text/plain' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `Stock_Valuation_${o.upto}.txt` });
      document.body.append(a); a.click(); a.remove();
      toast('Report saved');
    };
    w.onClose = () => { clearInterval(clock); resolve(); };
    w.onKey = (_e, k) => {
      const pageN = Math.max(1, Math.floor(page.clientHeight / 22) - 1);
      if (k === 'ArrowDown') { step(1); return true; }
      if (k === 'ArrowUp') { step(-1); return true; }
      if (k === 'PageDown') { step(1, pageN); return true; }
      if (k === 'PageUp') { step(-1, pageN); return true; }
      if (k === 'Ctrl+Home' || k === 'Home') { sel = 0; step(1); step(-1); return true; }
      if (k === 'Ctrl+End' || k === 'End') { sel = lines.length - 1; step(-1); step(1); return true; }
      if (k === 'ArrowRight') { page.scrollLeft += 80; return true; }
      if (k === 'ArrowLeft') { page.scrollLeft -= 80; return true; }
      if (k === 'F3') { saveText(); return true; }
      if (k === 'Alt+X') { exportCsv(d, o, cols); return true; }
      if (k === 'Alt+P' || k === 'F10' || k === 'Ctrl+P') {
        import('./billing.ts').then((m) => m.printHtml(`<pre style="font:11px 'Courier New',monospace;margin:0">${esc(text.join('\n'))}</pre>`, 1));
        return true;
      }
      if (k === 'Enter') {
        // Enter-Edit: open the item of the tag / item line under the bar.
        const id = lines[sel]?.item_id;
        if (id) {
          Promise.all([api(`/items/${id}`), import('./masters.ts')]).then(([it, m]) => m.itemForm(it as never)).catch((e) => toast((e as Error).message, true));
        }
        return true;
      }
      return false;
    };
    draw();
    find.focus();
  });
}
