// SALE ENTRY — modelled on the MARG ERP 9+ screen: header (Name / Bill No. / M.R. /
// Date / Type), the PRODUCT grid, the item + batch pickers, MODE OF PAYMENT and
// the "Exit W/o Save" box. Everything is driven from the keyboard.
import { api, esc, toast, h, today, money, openWin, topWin, type Win, alertBox, setFooterAccountNo } from './ui.ts';
import { margBar, margPop, popList, margConfirm, margNumber, margAsk } from './margui.ts';
import { billDetails, pickBillItems, pickSold, saveInBox, type ReturnInfo } from './salereturn.ts';
import { ledgerForm, itemForm, type Ledger, type Item } from './masters.ts';
import { creditStatus, creditBadge } from './creditlimit.ts';
import { canAction, seeCost, canBackdate, session, NO_DATE } from './session.ts';
import { isJewellery, pickJewelItem, jewelDetail, askPurchaseRef, pickSaleRef, jwFromRef, partyHistory, partyMetal, type JwLine, type JwRef } from './jewellery.ts';
import { resolveBillType } from './companyform.ts';

/** A store from STORE MASTER: a sale bills the products kept in that store. */
export interface StoreRef { id: number; name: string }
const MAIN_STORE: StoreRef = { id: 1, name: 'MAIN STORE' };
/** SELECT STORE for a sale: always shows active stores (MAIN STORE if none returned). null = Esc. */
async function pickSaleStore(cur: StoreRef, ask = true): Promise<StoreRef | null> {
  const fetched = (await api<{ id: number; name: string; store_type: string; station: string; status: string }[]>('/stores').catch(() => []))
    .filter((st) => st.status !== 'Inactive');
  const list = fetched.length ? fetched : [{ id: MAIN_STORE.id, name: MAIN_STORE.name, store_type: 'STORE', station: '', status: 'Active' }];
  if (!ask) return cur;
  const start = list.findIndex((st) => st.id === cur.id);
  const r = await popList({
    title: 'SELECT STORE', rows: start > 0 ? [...list.slice(start), ...list.slice(0, start)] : list,
    search: (st) => st.name, width: '560px', findLabel: 'Find ? >>',
    cols: [{ title: 'STORE', get: (st) => st.name }, { title: 'TYPE', get: (st) => st.store_type }, { title: 'STATION', get: (st) => st.station }],
    foot: '<span><b>Enter</b>-Select</span><span><b>Esc</b>-Keep current</span>',
  });
  return r ? { id: r.id, name: r.name } : null;
}

/** Run `fn` only if the role may do `action`; otherwise say so. */
export function allowed(action: string, what: string): boolean {
  if (canAction(action)) return true;
  toast(`Access denied — role ${session()?.role ?? ''} cannot use ${what}. Ask SuperAdmin.`, true);
  return false;
}
 
export const ENTRY_TITLE: Record<string, string> = {
  SALE: 'SALE ENTRY', PURCHASE: 'PURCHASE ENTRY', SALE_CHALLAN: 'SALE CHALLAN ENTRY',
  PURCHASE_CHALLAN: 'PURCHASE CHALLAN ENTRY', SALE_RETURN: 'SALE RETURN ENTRY',
  PURCHASE_RETURN: 'PURCHASE RETURN ENTRY', COUNTER_SALE: 'COUNTER SALE ENTRY',
};
export const FOOT_LABEL: Record<string, string> = {
  SALE: 'SALE', PURCHASE: 'PURCHASE', SALE_CHALLAN: 'SALE CHALLAN', PURCHASE_CHALLAN: 'PURCHASE CHALLAN',
  SALE_RETURN: 'SALE RETURN', PURCHASE_RETURN: 'PURC RETURN', COUNTER_SALE: 'COUNTER SALE',
};
const isPurchase = (t: string) => t.startsWith('PURCHASE');
/** Entries that debit the party (its balance goes up); returns and purchases credit it. */
const PARTY_DR = new Set(['SALE', 'COUNTER_SALE', 'SALE_CHALLAN', 'PURCHASE_RETURN']);

interface Batch {
  id: number; item_id: number; batch: string; expiry: string; mrp: number; rate: number; f_rate: number;
  purchase_rate: number; stock: number; supplier: string; invoice_no: string; invoice_date: string;
  item_name: string; unit: string; pack: string; gst_rate: number; company: string; hsn: string;
}
interface Salesman { id: number; name: string; area: string }
interface Row {
  item_id?: number; name?: string; pack?: string; batch_id?: number; batch?: string; expiry?: string;
  qty: number; free: number; rate: number; disc: number; gst: number; mrp?: number; cost?: number;
  stock?: number; unit?: string;
  /** JEWELLERY company: the line's DESCRIPTION window. */
  jw?: JwLine;
}
interface Payment { ledger_id: number; ledger: string; amount: number; remark: string; detail: string }


const blank = (): Row => ({ qty: 0, free: 0, rate: 0, disc: 0, gst: 0 });
const r2 = (n: number) => Math.round(n * 100) / 100;
const f2 = (n: unknown) => Number(n ?? 0).toFixed(2);
/** Cost figures arrive as null for roles without "See purchase rate, cost…". */
const c2 = (n: unknown) => (n == null ? '****' : f2(n));
const margin = (rate: number, cost: number | null) => (cost == null ? '****' : cost ? (((rate - cost) / cost) * 100).toFixed(2) : '0.00');
export const dmy = (iso: string) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');
export const iso = (d: string) => {
  const m = d.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : d;
};
/** Typed date → DD-MM-YYYY: accepts 5-12-26, 05/12/2026, 05.12.2026, 051226, 05122026. '' when not a real date. */
export const normDate = (d: string): string => {
  const s = d.trim();
  let m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (!m) m = s.match(/^(\d{2})(\d{2})(\d{2}|\d{4})$/);
  if (!m) return '';
  const dd = Number(m[1]), mm = Number(m[2]), yy = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const dt = new Date(yy, mm - 1, dd);
  if (dt.getFullYear() !== yy || dt.getMonth() !== mm - 1 || dt.getDate() !== dd) return '';
  return `${String(dd).padStart(2, '0')}-${String(mm).padStart(2, '0')}-${yy}`;
};
/** Purchase / purchase challan may be entered on an earlier date (the supplier's bill comes late) by every role. */
const PAST_DATE_OK = new Set(['PURCHASE', 'PURCHASE_CHALLAN']);
export const expShort = (e: string) => {
  if (!e) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(e)) return `${e.slice(5, 7)}/${e.slice(2, 4)}`;
  const m = e.match(/^(\d{1,2})[/-]?(\d{2})$/);
  if (m) return `${m[1].padStart(2, '0')}/${m[2]}`;
  return e;
};
function parseExpiry(e: string): string | null {
  if (!e) return '';
  const s = e.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = s.match(/^(\d{1,2})[/-](\d{2}|\d{4})$/);
  if (!m) m = s.match(/^(\d{2})(\d{2})$/);
  if (!m) m = s.match(/^(\d{1})(\d{2})$/);
  if (m) {
    const mm = Number(m[1]);
    if (mm >= 1 && mm <= 12) {
      const yy = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
      const lastDay = new Date(yy, mm, 0).getDate();
      return `${yy}-${String(mm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    }
  }
  return null;
}
function calc(r: Row) {
  const gross = r.jw ? r2(r.jw.amount) : r2(r.qty * r.rate);
  const taxable = r2(gross * (1 - r.disc / 100));
  const tax = r2(taxable * r.gst / 100);
  return { gross, taxable, tax, amount: r2(taxable + tax) };
}

/**
 * Automatic round off to the whole rupee; base = bill value before the Cash Discount.
 * It never swallows the discount: where rounding would bring the bill back to what it was without
 * the discount (84.00 less 0.40 = 83.60 → 84), the discount is taken off in full instead.
 */
function autoRoundOff(base: number, cd: number): number {
  const sub = r2(base - cd), whole = Math.round(base);
  if (cd > 0 && Math.round(sub) >= whole) return r2(whole - base);
  return r2(Math.round(sub) - sub);
}

const GRID_COLS: { key: keyof Row; label: string; w: string; num?: boolean; edit?: boolean; center?: boolean }[] = [
  { key: 'name', label: 'PRODUCT', w: '28%' },
  { key: 'pack', label: 'PACK', w: '7%' },
  { key: 'batch', label: 'BATCH', w: '11%', edit: true },
  { key: 'expiry', label: 'EXP.', w: '8%', edit: true, center: true },
  { key: 'qty', label: 'QTY', w: '8%', num: true, edit: true },
  { key: 'free', label: 'FREE', w: '6%', num: true, edit: true },
  { key: 'rate', label: 'RATE', w: '10%', num: true, edit: true },
  { key: 'disc', label: 'DIS1%', w: '7%', num: true, edit: true },
];
/** JEWELLERY business type: the grid of a MARG jewellery company's sale / purchase. */
const JW_COLS: { label: string; w: string; get: (j: JwLine) => string; num?: boolean }[] = [
  { label: 'DESCRIPTION', w: '25%', get: () => '' },
  { label: 'SET', w: '6%', get: (j) => (j.sets ? String(j.sets) : ''), num: true },
  { label: 'DMND', w: '8%', get: (j) => (j.diamondWt ? j.diamondWt.toFixed(3) : ''), num: true },
  { label: 'STONE', w: '8%', get: (j) => (j.stone ? j.stone.toFixed(3) : ''), num: true },
  { label: 'GROSS', w: '9%', get: (j) => j.gross.toFixed(3), num: true },
  { label: 'PURE%', w: '8%', get: (j) => (j.purityUnit === 'K' ? `${j.purity}K` : j.purity.toFixed(2)), num: true },
  { label: 'PURE', w: '9%', get: (j) => j.pure.toFixed(3), num: true },
  { label: 'RATE', w: '9%', get: (j) => f2(j.rate), num: true },
];
const TOOLS = ['SALE', 'PURC', 'SC', 'PC', 'SR', 'PR', 'O/S', 'CASH', 'CHG', 'VOU', 'SAVE'];
const TOOL_TYPE: Record<string, string> = { SALE: 'SALE', PURC: 'PURCHASE', SC: 'SALE_CHALLAN', PC: 'PURCHASE_CHALLAN', SR: 'SALE_RETURN', PR: 'PURCHASE_RETURN' };

// ------------------------------------------------------------------ pickers
/** LEDGERS popup — two-column party list with balances and the party detail panel. */
export async function pickParty(initial = '', group?: string, current?: Ledger | null): Promise<Ledger | null> {
  // group: e.g. 'Cash-in-hand,Bank Accounts' for a contra entry.
  const load = () => api<Ledger[]>(`/ledgers${group ? `?group=${encodeURIComponent(group)}` : ''}`);
  let rows = await load();
  let balanceOnly = false;
  // current: the party already on the bill (alteration). It comes first, with its name in "Name ? >>".
  const show = (all: Ledger[]) => {
    const list = balanceOnly ? all.filter((l) => Math.abs(l.balance) > 0.004) : all;
    return current ? [...list.filter((l) => l.id === current.id), ...list.filter((l) => l.id !== current.id)] : list;
  };
  return popList<Ledger>({
    title: 'LEDGERS', rows: show(rows), findLabel: 'Name ? >>', full: true, showHeader: false, initial, prefill: current?.name.toUpperCase(),
    search: (r) => r.name,
    cols: [
      { title: 'Name', get: (r) => r.name.toUpperCase(), width: '50%' },
      { title: 'Station', get: (r) => (r.city ?? '').toUpperCase(), width: '25%' },
      { title: 'Balance', get: (r) => (Math.abs(r.balance) > 0.004 ? `${f2(Math.abs(r.balance))} ${r.balance >= 0 ? 'Dr' : 'Cr'}` : ''), num: true, width: '25%' },
    ],
    rowCls: (r) => `${r.balance < -0.004 ? 'due' : ''} ${(() => { const c = creditStatus(r).level; return c === 'none' ? '' : `cl-row-${c}`; })()}`,
    detail: (r) => !r ? '' : `<div>Address&nbsp;: <b>${esc((r.address || r.name).toUpperCase())}</b></div><div>[${esc(r.group_name)}]</div>
      <div>Cr.Limit&nbsp;: <b>${r.credit_limit ? money(r.credit_limit) : '0.00'}</b>${creditBadge(creditStatus(r))}</div><div>[${r.gstin ? esc(r.gstin) : 'UNREGISTERED'}]</div>
      <div>Phone&nbsp;&nbsp;&nbsp;: <b>${esc(r.phone ?? '')}</b></div><div>[${esc((r.state ?? '').toUpperCase())}]</div>
      <div>D.L.No.&nbsp;: &nbsp; &nbsp; S.T.No.:</div><div></div>
      <div>Area&nbsp;&nbsp;&nbsp;&nbsp;: &nbsp; &nbsp; Route&nbsp;&nbsp;:</div><div></div>`,
    foot: '<span><b>F2</b>-New</span><span><b>F3</b>-Edit</span><span><b>F4</b>-Ledger</span><span><b>F6</b>-PDC</span><span><b>F7</b>-All</span>' +
      '<span><b>F8</b>-O/S</span><span><b>F10</b>-Balance Only</span><span><b>?</b>-Search</span><span><b>Alt+S</b>-Filter</span><span>[Top Ordering]</span>',
    onKey: (k, cur, pop) => {
      if (k === 'F2') { if (!allowed('ledger.add', 'New Ledger')) return true; ledgerForm().then(async (l) => { if (l) { rows = await load(); pop.setRows(show(rows)); } }); return true; }
      if (k === 'F3' && cur) { if (!allowed('ledger.list', 'Edit Ledger')) return true; ledgerForm(cur).then(async (l) => { if (l) { rows = await load(); pop.setRows(show(rows)); } }); return true; }
      if (k === 'F10') { balanceOnly = !balanceOnly; pop.setRows(show(rows)); return true; }
      if (k === 'F7') { balanceOnly = false; pop.setRows(show(rows)); return true; }
      if (k === 'F4' || k === 'F8') {
        if (cur && allowed(k === 'F4' ? 'report.ledger' : 'report.outstanding:receivable', k === 'F4' ? 'Ledger statement' : 'Outstanding')) import('./reports.ts').then((m) => m.ledgerStatement(cur)).catch((e) => toast((e as Error).message, true));
        return true;
      }
      return false;
    },
  });
}

/** PARTY DETAIL — the walk-in customer box that MARG shows for a CASH party. */
interface Walkin {
  name: string;
  gstin: string;
  mobile: string;
  address: string;
  dl_no?: string;
  state?: string;
  pin?: string;
  pan?: string;
  email?: string;
  order_no?: string;
  booked_by?: string;
  remark?: string;
}
function partyDetail(company: { state: string }, init: Walkin): Promise<Walkin | null> {
  return new Promise((resolve) => {
    const w = margPop('PARTY DETAIL', '<span><b>F2</b>-Party List</span><span><b>Enter</b>-Next</span><span><b>Esc</b>-Back</span>', '760px');
    const form = h('div', { class: 'marg-form' });
    const fields: [string, keyof Walkin][] = [
      ['Party Name', 'name'], ['GST No.', 'gstin'], ['State', 'state'], ['D.L.No.', 'dl_no'],
      ['Mobile', 'mobile'], ['Address', 'address'], ['Pin Code', 'pin'], ['PAN/Lic.No.', 'pan'],
      ['E-Mail', 'email'], ['Order No', 'order_no'], ['Booked by', 'booked_by'], ['Remark', 'remark'],
    ];
    form.innerHTML = `
      <label>Party Name</label><input data-k="name" style="text-transform:uppercase">
      <label>GST No.</label><input data-k="gstin" style="text-transform:uppercase">
      <label>State</label><div><select data-k="state_on"><option>Yes</option><option>No</option></select> &nbsp; <input data-k="state" value="${esc(init.state || company.state || '22-CHHATTISGARH')}" style="width:180px;font-weight:bold;display:inline-block"></div>
      <label>D.L.No.</label><input data-k="dl_no" style="text-transform:uppercase">
      <label>Mobile</label><input data-k="mobile">
      <label>Address</label><input data-k="address" style="text-transform:uppercase">
      <label>Pin Code</label><input data-k="pin"><label>PAN/Lic.No.</label><input data-k="pan" style="text-transform:uppercase">
      <label>E-Mail</label><input data-k="email"><label>Order No</label><input data-k="order_no">
      <label>Booked by</label><input data-k="booked_by"><label>Remark</label><input data-k="remark">`;
    w.body.append(form);
    const inputs = [...form.querySelectorAll('input')] as HTMLInputElement[];
    const get = (k: keyof Walkin) => (form.querySelector(`[data-k="${k}"]`) as HTMLInputElement | null)?.value ?? '';
    for (const [, k] of fields) {
      const el = form.querySelector(`[data-k="${k}"]`) as HTMLInputElement | null;
      if (el && init[k] != null) el.value = init[k] ?? '';
    }
    inputs[0].focus();
    let done = false;
    const finish = (v: Walkin | null) => { if (done) return; done = true; w.close(); resolve(v); };
    const collect = (): Walkin => ({
      name: get('name'),
      gstin: get('gstin'),
      mobile: get('mobile'),
      address: get('address'),
      dl_no: get('dl_no'),
      state: get('state'),
      pin: get('pin'),
      pan: get('pan'),
      email: get('email'),
      order_no: get('order_no'),
      booked_by: get('booked_by'),
      remark: get('remark'),
    });
    w.onKey = (e, k) => {
      const i = inputs.indexOf(e.target as HTMLInputElement);
      if (k === 'Enter') {
        if (i >= 0 && i < inputs.length - 1) { inputs[i + 1].focus(); return true; }
        finish(collect());
        return true;
      }
      if (k === 'ArrowDown' && i >= 0 && i < inputs.length - 1) { inputs[i + 1].focus(); return true; }
      if (k === 'ArrowUp' && i > 0) { inputs[i - 1].focus(); return true; }
      if (k === 'Escape') { finish(collect()); return true; }
      return false;
    };
  });
}

/** M.R. (salesman) list. */
export async function pickMR(): Promise<Salesman | null> {
  const rows = await api<Salesman[]>('/salesmen');
  return popList<Salesman>({
    title: 'M.R.', rows, search: (r) => r.name, showHeader: false, width: '640px', findLabel: 'Find ? >>',
    cols: [{ title: 'Name', get: (r) => r.name }, { title: 'Area', get: (r) => r.area }],
    foot: '<span><b>F2</b>-New</span><span><b>F7</b>-Clear Filter</span><span><b>?</b>-Search</span><span><b>Tab</b>-Multiple Select</span><span><b>Esc</b>-Skip</span>',
    onKey: (k, _cur, pop) => {
      if (k === 'F2') {
        if (!allowed('salesman.list', 'Salesman master')) return true;
        const name = prompt('New M.R. name');
        if (name) api('/salesmen', { method: 'POST', body: { name } }).then(async () => pop.setRows(await api('/salesmen')));
        return true;
      }
      return false;
    },
  });
}

/** Item search — STORE:<store>, only that store's products, with the rate / margin / company detail panel. */
async function pickProduct(initial: string, isJewel = false, store?: StoreRef): Promise<Item | null> {
  const load = () => api<Item[]>(store ? `/items?store_id=${store.id}` : '/items');
  const rows = await load();
  return popList<Item>({
    title: `STORE:${store?.name ?? 'MAIN STORE'}`, rows, search: (r) => `${r.name} ${r.company}`, full: true, findLabel: 'Find Name ? >>', initial,
    detailCols: 3,
    cols: [
      { title: 'DESCRIPTION', get: (r) => r.name.toUpperCase(), width: '42%' },
      { title: 'PACKING', get: (r) => (r.pack ?? '').toUpperCase(), width: '18%' },
      { title: 'STOCK', get: (r) => (r.stock > 0 ? r.stock : '-'), num: true, width: '10%' },
      { title: 'UNIT', get: (r) => r.unit, width: '10%' },
      { title: 'RATE-A', get: (r) => f2(r.sale_rate), num: true, width: '20%' },
    ],
    detail: (r) => !r ? '' : `
      <div>PurRate: <b>${c2(r.purchase_rate)}</b></div><div>M.R.P. &nbsp;: <b>${f2(r.mrp)}</b></div><div>Company: <b>${esc(r.company || 'OTHERS')}</b></div>
      <div>Cost &nbsp;&nbsp;: <b>${c2(r.purchase_rate)}</b></div><div>Rate &nbsp;&nbsp;: <b>${f2(r.sale_rate)}</b></div><div>Salt &nbsp;&nbsp;:</div>
      <div>Margin%: <b>${margin(r.sale_rate, r.purchase_rate)}</b></div>
      <div>Tax-T-I: <b>${f2(r.gst_rate)}</b></div><div>HSN/SAC: <b>${esc(r.hsn ?? '')}</b></div>
      <div>W/oDeal: <b>${c2(r.purchase_rate)}</b></div><div>F.Rate&nbsp;: <b>${f2(r.sale_rate)}</b></div><div>Mfr. &nbsp;&nbsp;: &nbsp; Stock : <b>${r.stock}</b></div>
      <div>PurDeal:</div><div>Deal[F]:</div><div>Conv. &nbsp;: 0 &nbsp; BOX : 0</div>
      <div>PurDisc:</div><div>Scheme&nbsp;: 0</div><div>Barcode:</div>`,
    foot: `<span><b>F2</b>-New</span><span><b>F3</b>-Modify</span>${isJewel ? '<span><b>Alt+P</b>-Print Tag</span>' : ''}<span><b>F4</b>-Reg.</span>`,
    onKey: (k, cur, pop) => {
      if (k === 'F2') { if (!allowed('item.add', 'New Item')) return true; itemForm({ name: initial.toUpperCase(), ...(store ? { details: JSON.stringify({ store_id: String(store.id) }) } : {}) }).then(async (i) => { if (i) pop.setRows(await load()); }); return true; }
      if (k === 'F3' && cur) { if (!allowed('item.list', 'Edit Item')) return true; itemForm(cur).then(async (i) => { if (i) pop.setRows(await load()); }); return true; }
      if ((k === 'Alt+P' || k === 'Alt+p') && cur) { import('./jeweltag.ts').then((m) => m.printItemTag(cur)); return true; }
      if (k === 'F4' && cur) { if (allowed('item.register', 'Item Register')) import('./masters.ts').then((m) => m.itemRegister(cur)).catch((e) => toast((e as Error).message, true)); return true; }
      return false;
    },
  });
}

/** Returned by pickBatch when the user asks for a new batch (F2), or the item has none yet on a purchase. */
const NEW_BATCH = { id: -1, batch: '< NEW BATCH >' } as Batch;

async function promptNewBatch(it: Item, defaultBatch = '', isPur = true): Promise<{ batch: string; expiry: string; mrp: number; rate: number } | null> {
  const cleanDefault = defaultBatch.includes('< NEW BATCH >') ? '' : defaultBatch;
  const batch = await margAsk('Batch', cleanDefault);
  if (batch == null || !batch.trim()) return null;
  let expiry = '';
  for (;;) {
    const e = await margAsk('Expiry (MM/YY)', '');
    if (e == null) return null;
    if (!e) break;
    const parsed = parseExpiry(e);
    if (parsed) { expiry = parsed; break; }
    toast('Enter the expiry as MM/YY or MMYY, e.g. 03/27 or 0327', true);
  }
  const mrpS = await margAsk(isPur ? 'M.R.P.' : 'MRP for Search', f2(it.mrp));
  if (mrpS == null) return null;
  const pRateS = isPur ? await margAsk('Purchase Rate', f2(it.purchase_rate ?? 0)) : null;
  const pRate = pRateS != null ? (Number(pRateS) || it.purchase_rate || 0) : (it.purchase_rate ?? 0);
  return {
    batch: batch.trim().toUpperCase(),
    expiry,
    mrp: Number(mrpS) || it.mrp,
    rate: pRate,
  };
}

/** The item's batches; with a store, their stock in that store (once the product was moved between stores). */
const batchesOf = (itemId: number, storeId = 0) => api<Batch[]>(`/items/${itemId}/batches${storeId ? `?store_id=${storeId}` : ''}`);

/** BATCH window for the chosen item. `allowNew`: purchase-side entries, where new batches come in (F2-New Batch). */
async function pickBatch(item: Item, allowNew = false, storeId = 0): Promise<Batch | null> {
  const rows = await batchesOf(item.id, storeId);
  const total = rows.reduce((s, b) => s + b.stock, 0);
  if (!rows.length && !allowNew) {
    toast('No batch found — purchase this item first (Purchase → Batch)', true);
    return null;
  }
  if (!rows.length && allowNew) {
    return NEW_BATCH;
  }
  const newRow: Batch = {
    id: -1,
    item_id: item.id,
    item_name: item.name,
    batch: '< NEW BATCH >',
    stock: 0,
    unit: item.unit ?? '',
    rate: item.sale_rate ?? 0,
    f_rate: item.sale_rate ?? 0,
    mrp: item.mrp ?? 0,
    expiry: '',
    purchase_rate: item.purchase_rate ?? 0,
    supplier: '',
    invoice_no: '',
    invoice_date: '',
    pack: item.pack ?? '',
    gst_rate: item.gst_rate ?? 0,
    company: item.company ?? '',
    hsn: item.hsn ?? '',
  };
  const listRows: Batch[] = allowNew ? [newRow, ...rows] : rows;
  return popList<Batch>({
    onKey: (k, _cur, pop) => {
      if (allowNew && (k === 'F2' || k === 'Insert')) {
        pop.close(NEW_BATCH);
        return true;
      }
    },
    onEnterNotFound: (typed, pop) => {
      if (allowNew && typed) {
        pop.close({ id: -1, batch: typed.toUpperCase() } as Batch);
        return true;
      }
    },
    title: `${item.name.toUpperCase()} ${item.pack ?? ''}`,
    rows: listRows,
    search: (r) => (r.id === -1 ? '' : r.batch),
    full: true,
    findLabel: allowNew ? 'Batch ? >>' : 'Find ? >>',
    extra: `Total : ${total}`,
    extraHtml: allowNew
      ? `Total : ${total} &nbsp; <button type="button" data-pop-action="new" style="background:#006633;color:#fff;border:1px solid #fff;padding:2px 10px;font-weight:bold;cursor:pointer;border-radius:2px;font-size:11px;">+ NEW BATCH (F2)</button>`
      : undefined,
    detailCols: 3,
    rowCls: (r) => (r.id === -1 ? 'row-new-batch' : ''),
    cols: [
      {
        title: 'BATCH',
        get: (r) => (r.id === -1 ? '✦ < NEW BATCH >' : r.batch),
        cls: (r) => (r.id === -1 ? 'batch-new-cell' : ''),
        width: '22%',
      },
      { title: 'STOCK', get: (r) => (r.id === -1 ? '-' : r.stock), num: true, width: '10%' },
      { title: 'UNIT', get: (r) => r.unit, width: '10%' },
      { title: 'RATE-A', get: (r) => (r.id === -1 ? '-' : f2(r.rate)), num: true, width: '14%' },
      { title: 'F.RATE', get: (r) => (r.id === -1 ? '-' : f2(r.f_rate)), num: true, width: '14%' },
      { title: 'M.R.P.', get: (r) => (r.id === -1 ? '-' : f2(r.mrp)), num: true, width: '14%' },
      { title: 'EXP.', get: (r) => (r.id === -1 ? '-' : expShort(r.expiry)), width: '10%' },
    ],
    detail: (r) => {
      if (!r) return '';
      if (r.id === -1) {
        return `<div style="grid-column:1/-1;padding:8px 12px;color:#007a3d;font-size:13px;font-weight:bold;background:#eefbf2;border:1px dashed #007a3d;">
          ✦ Press Enter or F2 to create a brand new batch for ${esc(item.name.toUpperCase())}. You will be prompted for Batch No., Expiry (MM/YY), M.R.P., and Purchase Rate.
        </div>`;
      }
      return `
        <div>PurRate: <b>${c2(r.purchase_rate)}</b></div><div>M.R.P. &nbsp;: <b>${f2(r.mrp)}</b></div><div>Supp. &nbsp;: <b>${esc(r.supplier ?? '')}</b></div>
        <div>Cost &nbsp;&nbsp;: <b>${c2(r.purchase_rate)}</b></div><div>Rate &nbsp;&nbsp;: <b>${f2(r.rate)}</b></div>
        <div>Invoice: <b>${esc(r.invoice_no ?? '')}</b> &nbsp; Hold: 0</div>
        <div>Margin%: <b>${margin(r.rate, r.purchase_rate)}</b></div>
        <div>Tax-T-I: <b>${f2(r.gst_rate)}</b></div>
        <div>Date &nbsp;&nbsp;: <b>${dmy(r.invoice_date ?? '')}</b> &nbsp; Days: ${r.invoice_date ? Math.max(0, Math.round((Date.now() - new Date(r.invoice_date).getTime()) / 864e5)) : 0}</div>
        <div>W/oDeal: <b>${c2(r.purchase_rate)}</b></div><div>F.Rate&nbsp;: <b>${f2(r.f_rate)}</b></div><div>Packin&nbsp;: <b>${esc(r.pack ?? '')}</b></div>
        <div>PurDeal:</div><div>Deal[F]:</div><div>Conv. &nbsp;: 0</div>
        <div>PurDisc:</div><div>Scheme&nbsp;: 0</div><div>Barcode:</div>`;
    },
    foot: (allowNew ? '<span data-pop-action="new" style="background:#006633;color:#fff;padding:1px 6px;cursor:pointer;border-radius:2px;"><b>F2</b>-New Batch</span>' : '') +
      '<span><b>F3</b>-Edit</span><span><b>F5</b>-Register</span><span><b>Ins</b>-Balance</span><span><b>F10</b>-All</span><span><b>Alt+~</b>-Rates</span>',
  });
}

/**
 * Sale side batch, by the company's Selection (as in MARG):
 * Self — the BATCH window; Fifo — the earliest-expiring batch in stock, no window;
 * Manual — type the batch number (the BATCH window opens if it isn't found).
 */
async function chooseBatch(item: Item, style: string, storeId = 0): Promise<Batch | null> {
  if (style.startsWith('Fifo')) {
    const rows = await batchesOf(item.id, storeId);
    const first = rows.filter((b) => b.stock > 0).sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999') || a.id - b.id)[0];
    if (first) return first;
    toast('No batch in stock — choose from the list', true);
  } else if (style.startsWith('Manual')) {
    const rows = await batchesOf(item.id, storeId);
    for (;;) {
      const t = await margAsk('Batch', '');
      if (t == null) return null;
      const hit = rows.find((b) => b.batch.toUpperCase() === t.trim().toUpperCase());
      if (hit) return hit;
      toast(`Batch "${t.toUpperCase()}" not found — choose from the list`, true);
      break;
    }
  }
  return pickBatch(item, false, storeId);
}

// ------------------------------------------------------------------ the screen
/** `onClose` runs when this window closes, so the list it was opened from can reload. */
export async function saleEntry(type = 'SALE', billId?: number, onClose?: () => void) {
  const [company, modes] = await Promise.all([api<any>('/company'), api<Ledger[]>('/payment-modes')]);
  // JEWELLERY business: weight-based grid + DESCRIPTION window instead of batch / expiry / qty.
  const jewel = isJewellery(company.business_type);
  let rows: Row[] = [blank()];
  let party: Ledger | null = null;
  let walkin: Walkin = { name: '', gstin: '', mobile: '', address: '' };
  let mr: Salesman | null = null;
  let payments: Payment[] = [];
  let editing = billId;
  let origPartyId: number | null = null;
  let dirty = false;
  let saleType = 'LOCAL';
  // SALE RETURN: Party No. / Dt (the customer's slip) and the BILL DETAILS answers.
  const isRet = type === 'SALE_RETURN';
  // SALE RETURN, PURCHASE, and PURCHASE CHALLAN carry the party's own bill/slip number: Entry No / Party No / Dt.
  const refEntry = isRet || type === 'PURCHASE_CHALLAN' || type === 'PURCHASE';
  /** JEWELLERY: the party's metal account from PARTY HISTORY (pure weight; + = with the party). */
  let metalBal = { gold: 0, silver: 0 };
  let retInfo: ReturnInfo | null = null;
  /** JEWELLERY: old silver / gold taken from the party. Signed: less (−) or add (+) on the bill value. */
  let oldMetal = 0;
  let cdPct = 0;
  let cdAmt = 0;
  let freight = 0;
  let otherCharges = 0;
  let manualRoundOff: number | null = null;
  let oldAutoRound = false;         // the saved bill's round off had swallowed its Cash Discount: kept until the discount is changed
  // STORE: a sale (not a purchase) is billed from one store and lists only that store's products. Alt+S changes it.
  const storeAware = !isPurchase(type);
  let store: StoreRef = MAIN_STORE;
  let storeChosen = false;
  // Altering a saved sale follows MARG's order: Party Name → LEDGERS → SURE → Patient → Date → Load Rates → items.
  const altFlow = !!billId && !isPurchase(type) && !refEntry;
  let askRates = false;             // the party was changed: ask "Load Rates" after the date
  let origNet: number | null = null;

  const w = openWin(ENTRY_TITLE[type], 'full', '');
  w.onClose = onClose;
  if (altFlow) w.el.classList.add('sale-alter');
  w.el.classList.add('marg');
  const screen = h('div', { class: 'marg-screen' });
  const bar = margBar(ENTRY_TITLE[type]);
  screen.innerHTML = `
    ${refEntry ? `
    <div class="marg-head marg-head-ref">
      <div class="mhr-row">
        <span class="mhr-lbl">Name</span><span class="mhr-col">:</span>
        <input class="val mhr-name" data-f="name" readonly style="cursor:pointer" title="Click or press F4 / Enter to change Party">
        <span class="mhr-lbl mhr-date-lbl">Date</span><span class="mhr-col">:</span>
        <input class="val date" data-f="date" size="10" maxlength="10" autocomplete="off">
      </div>
      <div class="mhr-row">
        <span class="mhr-lbl">Entry No</span><span class="mhr-col">:</span>
        <input class="val" data-f="no" size="9">
        <span class="mhr-pno-lbl">${PAST_DATE_OK.has(type) ? 'Invoice No:' : 'Party No:'}</span>
        <input class="val mhr-pno" data-f="pno" autocomplete="off" spellcheck="false"${PAST_DATE_OK.has(type) ? ' placeholder="Supplier Invoice No." title="Supplier\'s Invoice No."' : ''}>
        <span class="mhr-dt-lbl">${PAST_DATE_OK.has(type) ? 'Inv. Dt:' : 'Dt:'}</span>
        <input class="val date mhr-dt" data-f="pdt" size="10" maxlength="10" autocomplete="off">
        <span class="mhr-type-lbl">Type</span><span class="mhr-col">:</span>
        <div class="mhr-type-wrap"><input class="val" data-f="type" readonly>${!isPurchase(type) ? `<select class="val" data-f="rateType" title="Party Selling Rate (A/B)"><option value="">Default</option><option value="A">Rate A</option><option value="B">Rate B</option></select>` : ''}</div>
        <input type="hidden" data-f="mr">
      </div>
    </div>` : `
    <div class="marg-head">
      <label>${altFlow ? 'Party Name' : 'Name'}</label><input class="val" data-f="name" readonly style="cursor:pointer" title="Click or press F4 / Enter to change Party">
      <label>Date</label><input class="val date" data-f="date" size="10" maxlength="10" autocomplete="off">
      <label>Bill No.</label><div><input class="val" data-f="no" size="10"> <span style="color:var(--marg-lbl)">M.R.:</span> <input class="val" data-f="mr" readonly size="10"></div>
      <label>Type</label><div style="display:flex;gap:6px;align-items:center;"><input class="val" data-f="type" readonly style="flex:1;min-width:75px;">${!isPurchase(type) ? `<select class="val" data-f="rateType" title="Party Selling Rate (A/B)" style="width:92px;font-weight:700;"><option value="">Default</option><option value="A">Rate A</option><option value="B">Rate B</option></select>` : ''}</div>
      ${altFlow ? '<label>Patient F2</label><input class="val" data-f="patient" autocomplete="off" spellcheck="false" style="text-transform:uppercase"><label>Address</label><input class="val" data-f="paddr" readonly tabindex="-1">' : ''}
    </div>`}
    <div class="marg-rows"><table class="marg-grid${jewel ? ' jw-grid-bill' : ''}"><thead><tr>
      ${jewel ? JW_COLS.map((c) => `<th class="${c.num ? 'n' : ''}" style="width:${c.w}">${c.label}</th>`).join('') : GRID_COLS.map((c) => `<th class="${c.num ? 'n' : ''}${c.center ? ' c' : ''}" style="width:${c.w};${c.center ? 'text-align:center;' : ''}">${c.key === 'rate' && isPurchase(type) ? 'P.RATE' : c.label}</th>`).join('')}
      <th class="n">AMOUNT</th></tr></thead><tbody></tbody></table></div>
    <div class="marg-foot">
      <div class="info1"></div><div class="info2"></div><div class="info3"></div>
    </div>
    <div style="font-size:12px;padding:1px 8px" class="cal"></div>
    <div class="marg-tools">${TOOLS.map((t) => `<span data-t="${t}" class="${t === 'SAVE' ? 'save' : ''}">${t}</span>`).join('')}</div>
    <div class="marg-invoice">
      <div><div class="store"${storeAware ? ' title="Alt+S to change the store" style="cursor:pointer"' : ''}>Store : <b class="store-nm">MAIN STORE</b></div><div class="sale">${FOOT_LABEL[type]}</div><div style="font-size:13px">Last Bills :</div></div>
      <div class="amt">Invoice Value<b class="inv">0.00</b></div>
    </div>`;
  screen.prepend(bar);
  w.body.append(screen);

  const $ = (s: string) => screen.querySelector(s) as HTMLInputElement;
  const nameI = $('[data-f=name]'), dateI = $('[data-f=date]'), noI = $('[data-f=no]'), mrI = $('[data-f=mr]'), typeI = $('[data-f=type]');
  nameI.addEventListener('click', () => { partyStep(); });
  const patI = $('[data-f=patient]') as HTMLInputElement | null, paddrI = $('[data-f=paddr]') as HTMLInputElement | null;
  /** The bill prints the patient / walk-in name as the buyer, so only a Cash bill can take one here. */
  const showPatient = () => {
    if (!patI || !paddrI) return;
    patI.value = walkin.name;
    patI.readOnly = party?.group_name !== 'Cash-in-hand';
    patI.title = patI.readOnly ? 'Only a Cash bill takes a patient / walk-in name' : '';
    paddrI.value = (walkin.address || (patI.readOnly ? party?.address : '') || '').toUpperCase();
  };
  patI?.addEventListener('input', () => { walkin.name = patI.value.trim().toUpperCase(); dirty = true; });
  const rateTypeI = screen.querySelector('[data-f=rateType]') as HTMLSelectElement | null;
  let billRateType: '' | 'A' | 'B' = '';
  const itemRateFor = (it: Item, fallback?: number): number => {
    let det: Record<string, unknown> = {};
    try { det = JSON.parse(String(it.details || '{}')); } catch { /* ignore */ }
    const rA = Number(it.rate_a ?? it.sale_rate ?? 0);
    const rB = Number(it.rate_b || det.rate_b || 0);
    if (billRateType === 'B') return rB > 0 ? rB : rA;
    if (billRateType === 'A') return rA;
    return Number(fallback ?? rA ?? 0);
  };
  const reapplyRateType = async () => {
    if (isPurchase(type)) return;
    const activeRows = rows.filter((r) => r.item_id && !r.jw);
    if (!activeRows.length) return;
    const uniqIds = [...new Set(activeRows.map((r) => r.item_id!))];
    const fetched = await Promise.all(uniqIds.map((id) => api<Item>(`/items/${id}`).catch(() => null)));
    const map = new Map<number, Item>();
    for (const it of fetched) if (it) map.set(it.id, it);
    for (const r of activeRows) {
      const it = map.get(r.item_id!);
      if (it) r.rate = netRate(itemRateFor(it), r.gst);
    }
    dirty = true;
    renderRows();
  };
  rateTypeI?.addEventListener('change', () => {
    const v = rateTypeI.value;
    billRateType = (v === 'A' || v === 'B') ? v : '';
    reapplyRateType();
  });
  const pnoI = $('[data-f=pno]') as HTMLInputElement | null, pdtI = $('[data-f=pdt]') as HTMLInputElement | null;
  // "No back-dated entry" roles bill on today's date only (the server checks too) —
  // except a purchase, which may carry an earlier date (never a future one).
  if (!canBackdate() && !PAST_DATE_OK.has(type)) { dateI.readOnly = true; dateI.title = NO_DATE; }
  /** Check the typed bill date; false (and a message) when it cannot be used. */
  const checkDate = (): boolean => {
    if (dateI.readOnly) return true;
    const d = normDate(dateI.value);
    if (!d) { toast('Enter a valid date as DD-MM-YYYY', true); dateI.focus(); dateI.select(); return false; }
    dateI.value = d;
    if (!canBackdate() && iso(d) > today()) {
      toast('Future date not allowed for your role', true);
      dateI.value = dmy(today()); dateI.focus(); dateI.select(); return false;
    }
    return true;
  };
  const tbody = screen.querySelector('tbody')!;
  const setBar = (t: string) => { (bar.firstElementChild as HTMLElement).textContent = t; };
  const storeNm = screen.querySelector('.store-nm') as HTMLElement;
  const setStore = (st: StoreRef) => { store = st; storeNm.textContent = st.name; };
  /** Alt+S / click on Store: choose the store this sale is billed from. */
  async function changeStore() {
    if (!storeAware) return;
    const back = document.activeElement as HTMLElement | null;
    const st = await pickSaleStore(store);
    if (st) { setStore(st); storeChosen = true; toast(`Store : ${st.name}`); renderRows(); }
    // renderRows() rebuilds the grid: go back to the product line when the old cell is gone.
    if (back?.isConnected) back.focus();
    else if (party) focusCell(Math.max(0, rows.length - 1), 'name');
    else dateI.focus();
  }
  if (storeAware) screen.querySelector('.store')!.addEventListener('click', () => changeStore());

  // ---------------------------------------------------------------- painting
  function renderRows() {
    const filler = Math.max(0, 12 - rows.length);
    if (jewel) {
      tbody.innerHTML = rows.map((r, i) => `<tr data-r="${i}"><td><input data-r="${i}" data-c="name" value="${esc(r.name ?? '')}" autocomplete="off"${!r.item_id && i === 0 && party ? ' placeholder="← key to change Bill No."' : ''}></td>
          ${JW_COLS.slice(1).map((c) => `<td class="${c.num ? 'n' : ''}">${r.jw ? esc(c.get(r.jw)) : ''}</td>`).join('')}
          <td class="n">${r.item_id ? f2(calc(r).amount) : ''}</td></tr>`).join('')
        + Array.from({ length: filler }, () => `<tr>${JW_COLS.map(() => '<td></td>').join('')}<td></td></tr>`).join('');
      renderTotals();
      return;
    }
    const cell = (r: Row, i: number, c: typeof GRID_COLS[number]) => {
      const v = r[c.key];
      if (c.key === 'name') {
        const hint = !r.item_id && i === 0 && party ? ' placeholder="← key to change Bill No."' : '';
        return `<td><input data-r="${i}" data-c="name" value="${esc(v ?? '')}" autocomplete="off"${hint}></td>`;
      }
      if (c.key === 'expiry') {
        const expStr = expShort(String(r.expiry || ''));
        if (r.item_id) {
          return `<td class="c"><input data-r="${i}" data-c="expiry" class="exp-inp" value="${esc(expStr)}" placeholder="MM/YY" maxlength="7" autocomplete="off" style="text-align:center;text-transform:uppercase"></td>`;
        }
        return `<td class="c"></td>`;
      }
      if (c.key === 'batch') {
        if (r.item_id && isPurchase(type)) {
          return `<td><input data-r="${i}" data-c="batch" class="batch-inp" value="${esc(v ?? '')}" placeholder="BATCH" autocomplete="off" style="text-transform:uppercase"></td>`;
        }
        return `<td>${esc(v ?? '')}</td>`;
      }
      if (c.edit) return `<td class="n"><input data-r="${i}" data-c="${c.key}" class="num" value="${r.item_id ? (v ?? 0) : ''}"></td>`;
      return `<td class="${c.num ? 'n' : ''}">${esc(v ?? '')}</td>`;
    };
    tbody.innerHTML = rows.map((r, i) => `<tr data-r="${i}">${GRID_COLS.map((c) => cell(r, i, c)).join('')}
        <td class="n">${r.item_id ? f2(calc(r).amount) : ''}</td></tr>`).join('')
      + Array.from({ length: filler }, () => `<tr>${GRID_COLS.map(() => '<td></td>').join('')}<td></td></tr>`).join('');
    renderTotals();
  }
  function totals() {
    const live = rows.filter((r) => r.item_id);
    const t = live.map(calc);
    const gross = r2(t.reduce((s, x) => s + x.gross, 0));
    const taxable = r2(t.reduce((s, x) => s + x.taxable, 0));
    const tax = r2(t.reduce((s, x) => s + x.tax, 0));
    const effectiveCd = cdPct > 0 ? r2(taxable * (cdPct / 100)) : r2(cdAmt);
    const base = r2(taxable + tax + oldMetal + freight + otherCharges);
    const subtotal = r2(base - effectiveCd);
    const roundOff = manualRoundOff != null ? manualRoundOff : autoRoundOff(base, effectiveCd);
    const net = r2(subtotal + roundOff);
    const mrpValue = r2(live.reduce((s, r) => s + (r.jw ? r.jw.mrp * (r.jw.sets || 1) : r.qty * (r.mrp ?? 0)), 0));
    return { live, gross, taxable, tax, oldMetal, cdPct, cdAmt: effectiveCd, freight, otherCharges, roundOff, net, mrpValue };
  }
  function renderTotals() {
    const { live, gross, taxable, tax, net, mrpValue, cdPct: cdp, cdAmt: cda, freight: fr, otherCharges: ot, roundOff: ro } = totals();
    const cur = rows[curRow];
    if (jewel) {
      const sum = (f: (j: JwLine) => number) => r2(live.reduce((s, r) => s + (r.jw ? f(r.jw) : 0), 0));
      const w3 = (f: (j: JwLine) => number) => live.reduce((s, r) => s + (r.jw ? f(r.jw) : 0), 0).toFixed(3);
      screen.querySelector('.info1')!.innerHTML = `
        <div><span class="k">Store</span>: <b>${esc(store.name)}</b></div>
        <div><span class="k">Ref.</span>: <b class="jw-ref-cur">${esc(cur?.jw?.ref ?? '')}</b> &nbsp; &nbsp; <span class="k">BOX</span>: <b>${esc(cur?.jw?.tray ?? '')}</b></div>
        <div><span class="k">Chall.</span>: &nbsp; &nbsp; &nbsp; &nbsp; <span class="k">Date</span> :</div>
        <div><span class="k">Gr/Net</span>: <b>${w3((j) => j.gross)}</b> / <b>${w3((j) => j.net)}</b></div>`;
      // Party's metal after this bill: a sale puts pure weight with the party, a purchase takes it in.
      const sign = PARTY_DR.has(type) ? 1 : -1;
      const metalOf = (m: string) => live.reduce((t, r) => t + (r.jw && (r.jw.metal || 'GOLD') === m ? r.jw.pure : 0), 0);
      screen.querySelector('.info2')!.innerHTML = `
        <div class="kv"><span class="k">MRP Value :</span><b>${f2(mrpValue)}</b></div>
        <div class="kv"><span class="k">Amount :</span><b>${f2(net)}</b></div>
        <div class="kv"><span class="k">Making :</span><b>${f2(sum((j) => j.makingAmt))}</b></div>
        <div class="kv"><span class="k">Extra Good :</span><b>${f2(sum((j) => j.extra))}</b></div>
        <div class="kv"><span class="k">Balance :</span><b>${party ? f2(Math.abs(party.balance + (PARTY_DR.has(type) ? net : -net))) : '0.00'}</b></div>
        <div class="kv"><span class="k">Gold :</span><b>${(metalBal.gold + sign * metalOf('GOLD')).toFixed(3)}</b></div>
        <div class="kv"><span class="k">Silver :</span><b>${(metalBal.silver + sign * metalOf('SILVER')).toFixed(3)}</b></div>`;
      screen.querySelector('.info3')!.innerHTML = `
        <div class="kv"><span class="k">VALUE OF GOODS</span><b>${f2(taxable)}</b></div>
        <div class="kv"><span class="k">DISCOUNT</span><b>${f2(gross - taxable)}</b></div>
        <div class="kv"><span class="k">GST%</span><b>${f2(tax)}</b></div>
        ${isPurchase(type) ? '<div class="kv"><span class="k">CASH PURCHASE</span><b>0.00</b></div>'
          : '<div class="kv"><span class="k">PURCHASE TAX CAR:</span><b>0.00</b></div><div class="kv"><span class="k">TAX PAID ON PURC:</span><b>0.00</b></div>'}
        <div class="kv clickable" data-fld="old" title="Click to edit Old Silver &amp; Gold"><span class="k">OLD SILVER &amp; GOLD</span><b>${f2(oldMetal)}</b></div>
        <div class="kv clickable" data-fld="cd" title="Click or Press F8 to edit Cash Discount"><span class="k">CASH DISCOUNT ${cdp ? `(${cdp}%)` : ''}</span><b>${f2(cda)}</b></div>`;
      void ro;   // round-off is applied in BILL ADJUSTMENT; MARG's jewellery footer does not list it
      void fr; void ot;
      screen.querySelectorAll('.info3 .clickable').forEach((el) => el.addEventListener('click', () => billAdjustmentsWindow((el as HTMLElement).dataset.fld as any)));
      // As MARG: Cal:2,<line>,Qt:<gross weight>(<lines>)
      screen.querySelector('.cal')!.textContent = `Cal:2,${live.length + 1},Qt:${Number(w3((j) => j.gross))}(${live.length})`;
      screen.querySelector('.inv')!.textContent = f2(net);
      tbody.querySelectorAll('tr').forEach((tr, i) => {
        const r = rows[i];
        const td = tr.lastElementChild as HTMLElement | null;
        if (td && r) td.textContent = r.item_id ? f2(calc(r).amount) : '';
      });
      return;
    }
    screen.querySelector('.info1')!.innerHTML = `
      <div><span class="k">Item</span>: <b>${esc(cur?.name ?? '')}</b></div>
      <div><span class="k">Batch</span>: <b>${esc(cur?.batch ?? '')}</b></div>
      <div><span class="k">Expiry</span>: <b>${esc(expShort(cur?.expiry ?? ''))}</b> &nbsp; Stock: <b>${cur?.stock ?? ''}</b></div>
      ${refEntry ? `<div><span class="k">M.R.P.</span>: <b>${cur?.mrp ? f2(cur.mrp) : ''}</b> &nbsp; SRate: <b>${cur?.item_id ? f2(cur.rate) : ''}</b></div>` : ''}
      <div><span class="k">Chall.</span>: &nbsp; Date :</div>`;
    screen.querySelector('.info2')!.innerHTML = `
      <div class="kv"><span class="k">MRP Value :</span><b>${f2(mrpValue)}</b></div>
      <div class="kv"><span class="k">Amount :</span><b>${f2(net)}</b></div>
      <div class="kv"><span class="k">Balance :</span><b>${party ? f2(Math.abs(party.balance + (PARTY_DR.has(type) ? net : -net))) : '0.00'}</b></div>
      <div class="kv"><span class="k">Cr.Limit :</span><b>${party?.credit_limit ? f2(party.credit_limit) : '0.00'}</b>${party && (type === 'SALE' || type === 'SALE_CHALLAN') ? creditBadge(creditStatus(party, editing && party.id === origPartyId ? 0 : net)) : ''}</div>`;
    screen.querySelector('.info3')!.innerHTML = `
      <div class="kv"><span class="k">VALUE OF GOODS</span><b>${f2(taxable)}</b></div>
      <div class="kv"><span class="k">DISCOUNT</span><b>${f2(gross - taxable)}</b></div>
      <div class="kv"><span class="k">GST%</span><b>${f2(tax)}</b></div>
      <div class="kv clickable" data-fld="cd" title="Click or Press F8 to edit Cash Discount"><span class="k">CASH DISCOUNT ${cdp ? `(${cdp}%)` : ''}</span><b>${f2(cda)}</b></div>
      <div class="kv clickable" data-fld="freight" title="Click or Press F9 to edit Freight"><span class="k">FREIGHT</span><b>${f2(fr)}</b></div>
      ${ot ? `<div class="kv clickable" data-fld="other" title="Click to edit Other Charges"><span class="k">OTHER CHARGES</span><b>${f2(ot)}</b></div>` : ''}
      <div class="kv clickable" data-fld="round" title="Click to edit Round Off"><span class="k">ROUND OFF</span><b>${f2(ro)}</b></div>`;
    screen.querySelectorAll('.info3 .clickable').forEach((el) => {
      el.addEventListener('click', () => {
        const fld = (el as HTMLElement).dataset.fld as any;
        billAdjustmentsWindow(fld);
      });
    });
    const pcs = live.reduce((s, r) => s + r.qty + r.free, 0);
    screen.querySelector('.cal')!.textContent = `Cal:9,${live.length + 1},Qt:${live.length}(${live.length}),PCS:${pcs}`;
    screen.querySelector('.inv')!.textContent = f2(net);
    tbody.querySelectorAll('tr').forEach((tr, i) => {
      const r = rows[i];
      const td = tr.lastElementChild as HTMLElement | null;
      if (td && r) td.textContent = r.item_id ? f2(calc(r).amount) : '';
    });
  }
  let curRow = 0;
  const focusCell = (r: number, c: string) => {
    const el = tbody.querySelector(`input[data-r="${r}"][data-c="${c}"]`) as HTMLInputElement | null;
    if (!el) return;
    curRow = r;
    el.focus();
    el.select();
    renderTotals();
  };

  /** MARG crimson popup: WANT TO CHANGE PARTY <SURE> : [ SURE ] (Screenshot 7). */
  function confirmPartyChangeSure(): Promise<boolean> {
    return new Promise((resolve) => {
      const pw = openWin('WANT TO CHANGE PARTY', 'small');
      pw.el.classList.add('marg', 'sb-bare');
      pw.el.classList.remove('small');
      pw.el.style.border = 'none';
      pw.el.style.background = 'transparent';
      pw.el.style.boxShadow = 'none';
      pw.setFoot('');
      pw.body.style.background = 'transparent';
      pw.body.innerHTML = `<div class="sb-sure-pop"><span>WANT TO CHANGE PARTY &lt;SURE&gt; :</span><input class="sure-in" maxlength="10" autocomplete="off" spellcheck="false"></div>`;
      const inp = pw.body.querySelector('.sure-in') as HTMLInputElement;
      let done = false;
      const finish = (ok: boolean) => { if (done) return; done = true; pw.close(); resolve(ok); };
      setTimeout(() => { inp.focus(); inp.select(); }, 0);
      pw.onKey = (_e, k) => {
        if (k === 'Escape') { finish(false); return true; }
        if (k === 'Enter') {
          if (inp.value.trim().toUpperCase() === 'SURE') { finish(true); return true; }
          toast('Type SURE to change party, or press Esc to cancel', true);
          inp.focus(); inp.select();
          return true;
        }
        return false;
      };
    });
  }

  /** MARG CHANGE popup: Load Rates : [ No / Yes ] (Screenshot 9). */
  function askLoadRates(): Promise<boolean> {
    return new Promise((resolve) => {
      const pw = margPop('CHANGE', '<span><b>Enter</b>-OK</span><span><b>Y/N/Space</b>-Change</span><span><b>Esc</b>-No</span>', '420px');
      const box = h('div', { class: 'sb-load-rates' });
      box.innerHTML = `<span>Load Rates</span><span>:</span><select><option value="No">No</option><option value="Yes">Yes</option></select>`;
      pw.body.append(box);
      const sel = box.querySelector('select') as HTMLSelectElement;
      let done = false;
      const finish = (yes: boolean) => { if (done) return; done = true; pw.close(); resolve(yes); };
      setTimeout(() => sel.focus(), 0);
      pw.onKey = (_e, k) => {
        if (k === 'Escape') { finish(false); return true; }
        if (k === 'Y' || k === 'y') { sel.value = 'Yes'; return true; }
        if (k === 'N' || k === 'n') { sel.value = 'No'; return true; }
        if (k === 'Space') { sel.value = sel.value === 'Yes' ? 'No' : 'Yes'; return true; }
        if (k === 'Enter') { finish(sel.value === 'Yes'); return true; }
        return false;
      };
    });
  }

  /** MARG centered teal confirmation over MODE OF PAYMENT: [ SAVE BILL ] [ EXIT ] (Screenshot 11). */
  function confirmSaveBillPop(): Promise<'save' | 'exit'> {
    return new Promise((resolve) => {
      const pw = openWin('SAVE BILL', 'small');
      pw.el.classList.add('marg', 'sb-bare');
      pw.el.classList.remove('small');
      pw.el.style.border = 'none';
      pw.el.style.background = 'transparent';
      pw.el.style.boxShadow = 'none';
      pw.setFoot('');
      pw.body.style.background = 'transparent';
      pw.body.innerHTML = `<div class="sb-save-pop"><button type="button" data-v="save">SAVE BILL</button><button type="button" data-v="exit">EXIT</button></div>`;
      const btns = [...pw.body.querySelectorAll('button')] as HTMLButtonElement[];
      let done = false;
      const finish = (v: 'save' | 'exit') => { if (done) return; done = true; pw.close(); resolve(v); };
      btns.forEach((b) => b.addEventListener('click', () => finish(b.dataset.v as 'save' | 'exit')));
      setTimeout(() => btns[0].focus(), 0);
      pw.onKey = (_e, k) => {
        if (k === 'Escape') { finish('exit'); return true; }
        if (k === 'Enter') { finish(document.activeElement === btns[1] ? 'exit' : 'save'); return true; }
        if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Tab') {
          btns[document.activeElement === btns[0] ? 1 : 0].focus();
          return true;
        }
        return false;
      };
    });
  }

  function setParty(l: Ledger, reloadRates = true) {
    party = l;
    nameI.value = l.name.toUpperCase();
    setFooterAccountNo(l.account_no, l.name);
    if ((type === 'SALE' || type === 'SALE_CHALLAN') && l.approval_status && l.approval_status !== 'Active') {
      const reason = l.approval_remarks ? ` (${l.approval_remarks})` : '';
      toast(`⚠ Credit sales blocked: "${l.name}" is ${l.approval_status}${reason}`, true);
    }
    saleType = resolveBillType(l, company);
    typeI.value = saleType;
    if (!isPurchase(type)) {
      const dr = (l.default_selling_rate || '').toUpperCase();
      billRateType = (dr === 'A' || dr === 'B') ? dr : '';
      if (rateTypeI) rateTypeI.value = billRateType;
      if (reloadRates) reapplyRateType();
    }
    dirty = true;
  }

  // ---------------------------------------------------------------- header flow
  let busy = false;
  async function partyStep() {
    if (busy) return;
    busy = true;
    try {
      const l = await pickParty('', undefined, editing ? party : null);
      if (!l) { (altFlow ? nameI : dateI).focus(); return; }
      const isPartyChange = Boolean(editing && party && l.id !== party.id);
      // The saved bill keeps its own rates unless Load Rates is answered Yes.
      let reloadRates = !editing;
      if (isPartyChange) {
        nameI.value = l.name.toUpperCase();   // the new party already shows behind the SURE box
        const sure = await confirmPartyChangeSure();
        if (!sure) {
          nameI.value = party!.name.toUpperCase();
          toast('Party change cancelled');
          (altFlow ? nameI : dateI).focus();
          return;
        }
        if (altFlow) askRates = rows.some((x) => x.item_id);
        else reloadRates = rows.some((x) => x.item_id) ? await askLoadRates() : false;
      }
      setParty(l, reloadRates);
      if (isPartyChange && !altFlow && !isPurchase(type) && type === 'SALE') {
        setBar('GST INVOICE ALTERATION');
      }
      if (l.group_name === 'Cash-in-hand') {
        const wk = await partyDetail(company, walkin);
        if (wk) walkin = wk;
      } else {
        walkin = { name: '', gstin: '', mobile: '', address: '' };
      }
      showPatient();
      if (!noI.value) noI.value = (await api<{ no: string }>(`/bills/next-no?type=${type}`)).no;
      if (jewel) {
        // MARG jewellery: a purchase shows PARTY HISTORY; a sale goes straight to the items.
        // Neither asks for an M.R.; the party's Gold / Silver show in the footer either way.
        if (isPurchase(type)) {
          const mb = await partyHistory(l.id, true);
          if (mb) metalBal = mb;
        } else {
          metalBal = await partyMetal(l.id).catch(() => metalBal);
        }
        renderRows();
        if (altFlow) { patI!.focus(); patI!.select(); return; }
        if (editing && rows.some((x) => x.item_id)) { focusCell(0, 'name'); return; }
        if (refEntry && pnoI) { pnoI.focus(); pnoI.select(); } else focusCell(0, 'name');
        return;
      }
      let partyMR: Salesman | null = null;
      if (l.details && (!editing || isPartyChange)) {
        try {
          const pDet = JSON.parse(l.details);
          if (pDet.mr_id || pDet.mr_name) {
            const salesmen = await api<Salesman[]>('/salesmen');
            partyMR = salesmen.find((s) => String(s.id) === String(pDet.mr_id)) || (pDet.mr_name ? { id: Number(pDet.mr_id) || 0, name: pDet.mr_name, area: '' } : null);
          }
        } catch { /* ignore */ }
      }
      const m = partyMR || (editing ? mr : await pickMR());
      if (m) { mr = m; mrI.value = m.name; }
      renderRows();
      if (altFlow) { patI!.focus(); patI!.select(); return; }
      if (editing && rows.some((x) => x.item_id)) { focusCell(0, 'name'); return; }
      if (refEntry && pnoI) { pnoI.focus(); pnoI.select(); } else focusCell(0, 'name');
    } finally { busy = false; }
  }

  /** After a changed party: CHANGE → Load Rates : No / Yes, then the title turns to GST INVOICE ALTERATION. */
  async function loadRatesStep() {
    if (!askRates) return;
    askRates = false;
    if (await askLoadRates()) {
      if (rows.some((r) => r.item_id && !r.jw)) await reapplyRateType();
      else toast('Jewellery lines keep the rate and making of the bill — change them on the line');
    }
    if (type === 'SALE') setBar('GST INVOICE ALTERATION');
  }

  /** SALE RETURN: Party No. → Dt → BILL DETAILS → the returned bill's items. */
  async function returnDetailsStep() {
    if (busy || !party) return;
    busy = true;
    try {
      const r = await billDetails(party.id, retInfo);
      if (!r) { pdtI?.focus(); return; }
      retInfo = r;
      dirty = true;
      if (r.bill) {
        const lines = await pickBillItems(r.bill);
        if (lines?.length) {
          const loaded: Row[] = lines.map((l: any) => ({
            item_id: l.item_id, name: String(l.item_name).toUpperCase(), pack: (l.pack ?? '').toUpperCase(), batch_id: l.batch_id ?? undefined,
            batch: l.batch ?? '', expiry: l.expiry ?? '', qty: l.qty, free: 0, rate: l.rate, disc: l.disc_pct ?? 0, gst: l.gst_rate ?? 0, mrp: l.mrp, unit: l.unit,
            ...(l.jw ? { jw: typeof l.jw === 'string' ? JSON.parse(l.jw) : l.jw } : {}),
          }));
          const first = rows.filter((x) => x.item_id).length;
          rows = [...rows.filter((x) => x.item_id), ...loaded, blank()];
          renderRows();
          focusCell(first, 'qty');
          return;
        }
      }
      renderRows();
      focusCell(Math.max(0, rows.findIndex((x) => !x.item_id)), 'name');
    } finally { busy = false; }
  }
  /** "9 All Inclusive": the rate found includes GST, so the bill rate is taken out of it. */
  const netRate = (rate: number, gst: number) => (isRet && retInfo?.calc.startsWith('9') ? r2(rate / (1 + gst / 100)) : rate);

  async function productStep(rowIdx: number, typed: string) {
    if (busy) return;
    busy = true;
    try {
      if (jewel) {
        // DESCRIPTION: an item from the list — or a Ref. (tag no.) typed / scanned, which brings its item.
        const it = await pickJewelItem(typed);
        if (!it) { focusCell(rowIdx, 'name'); return; }
        const inward = type === 'PURCHASE' || type === 'PURCHASE_CHALLAN';
        const retJw = type === 'SALE_RETURN';
        let init: Partial<JwLine> | undefined;
        if (inward || retJw) {
          // Purchase / Sale Return: next Ref. No. prefilled & manually editable (Sale Return also allows an existing returned Ref.).
          const used = rows.filter((x, i) => i !== rowIdx && x.jw?.ref).map((x) => x.jw!.ref.toUpperCase());
          let ref: string | null = null;
          for (;;) {
            ref = await askPurchaseRef(it, retJw ? (it.ref?.ref ?? '') : '', used, retJw);
            if (!ref || !used.includes(ref)) break;
            toast(`Ref. ${ref} is already on this bill`, true);
          }
          if (!ref) { focusCell(rowIdx, 'name'); return; }
          init = it.ref && retJw ? { ...jwFromRef(it, it.ref), ref } : { ref };
        } else {
          // Sale: the Ref. being sold (scanned tag, or chosen from AVAILABLE STOCKS) fills the weights.
          const pick: JwRef | null | undefined = it.ref ?? await pickSaleRef(it);
          if (pick) {
            if (rows.some((x, i) => i !== rowIdx && x.jw?.ref && x.jw.ref.toUpperCase() === pick.ref.toUpperCase())) {
              toast(`Ref. ${pick.ref} is already on this bill`, true); focusCell(rowIdx, 'name'); return;
            }
            init = jwFromRef(it, pick);
          }
        }
        const jw = await jewelDetail(it, isPurchase(type) && type !== 'PURCHASE_RETURN', init as JwLine | undefined, true, party?.id ?? 0);
        if (!jw) { focusCell(rowIdx, 'name'); return; }
        rows[rowIdx] = {
          item_id: it.id, name: it.name.toUpperCase(), pack: (it.pack ?? '').toUpperCase(), qty: jw.sets, free: 0,
          rate: jw.rate, disc: 0, gst: it.gst_rate, mrp: jw.mrp, cost: it.purchase_rate, unit: it.unit, jw, batch: jw.ref || '',
        };
        if (rowIdx === rows.length - 1) rows.push(blank());
        dirty = true; renderRows(); focusCell(rowIdx + 1, 'name');
        return;
      }
      if (isRet && party && retInfo?.batchSel === 'Select From Sold') {
        const s = await pickSold(party.id, typed);
        if (!s) { focusCell(rowIdx, 'name'); return; }
        rows[rowIdx] = {
          item_id: s.item_id, name: s.name.toUpperCase(), pack: (s.pack ?? '').toUpperCase(), batch_id: s.batch_id ?? undefined, batch: s.batch,
          expiry: s.expiry, qty: 1, free: 0, rate: s.rate, disc: 0, gst: s.gst_rate, mrp: s.mrp, unit: s.unit,
        };
        dirty = true; renderRows(); focusCell(rowIdx, 'qty');
        return;
      }
      // Batch sticker barcode (BT + batch id, printed from Batch Details): that item + batch directly.
      if (/^BT\d{3,}$/i.test(typed.trim())) {
        const hit = await api<Batch | null>(`/batches/scan/${encodeURIComponent(typed.trim())}`).catch(() => null);
        if (hit?.id) {
          if (storeAware) hit.stock = (await batchesOf(hit.item_id, store.id).catch(() => [])).find((b) => b.id === hit.id)?.stock ?? hit.stock;
          rows[rowIdx] = {
            item_id: hit.item_id, name: String(hit.item_name).toUpperCase(), pack: (hit.pack ?? '').toUpperCase(), batch_id: hit.id, batch: hit.batch,
            expiry: hit.expiry, qty: 1, free: 0, rate: isPurchase(type) ? (hit.purchase_rate ?? 0) : netRate(hit.rate ?? 0, hit.gst_rate), disc: 0, gst: hit.gst_rate,
            mrp: hit.mrp, cost: hit.purchase_rate, stock: hit.stock, unit: hit.unit,
          };
          dirty = true; renderRows(); focusCell(rowIdx, 'qty');
          return;
        }
        toast(`Batch barcode ${typed.trim().toUpperCase()} not found`, true);
      }
      // Just before the items list opens on a sale, ask SELECT STORE once (Alt+S changes it anytime).
      if (storeAware && !storeChosen) {
        const st = await pickSaleStore(store);
        if (!st) { focusCell(rowIdx, 'name'); return; }
        setStore(st);
        storeChosen = true;
        renderRows();
      }
      const it = await pickProduct(typed, jewel, storeAware ? store : undefined);
      if (!it) { focusCell(rowIdx, 'name'); return; }
      // Purchase / purchase challan / sale return bring stock in: a new batch can be typed here.
      const inward = isPurchase(type) && type !== 'PURCHASE_RETURN' || refEntry;
      // Working Style (company): "Normal W/o Secondary" keeps no batches; otherwise Self / Fifo / Manual.
      const style = String(company.working_style || 'Self-Secondary');
      if (style.startsWith('Normal')) {
        rows[rowIdx] = {
          item_id: it.id, name: it.name.toUpperCase(), pack: (it.pack ?? '').toUpperCase(),
          batch: (it.batch || '').toUpperCase(), expiry: it.expiry || '',
          qty: 1, free: 0, rate: isPurchase(type) ? (it.purchase_rate ?? 0) : netRate(itemRateFor(it), it.gst_rate), disc: 0, gst: it.gst_rate,
          mrp: it.mrp, cost: it.purchase_rate, stock: it.stock, unit: it.unit,
        };
        dirty = true; renderRows();
        if (isPurchase(type)) {
          if (!rows[rowIdx].batch) focusCell(rowIdx, 'batch');
          else if (!rows[rowIdx].expiry) focusCell(rowIdx, 'expiry');
          else focusCell(rowIdx, 'qty');
        } else {
          focusCell(rowIdx, 'qty');
        }
        return;
      }
      const inStore = storeAware ? store.id : 0;
      const b = inward ? await pickBatch(it, true, inStore) : await chooseBatch(it, style, inStore);
      if (b === NEW_BATCH || b?.id === -1) {
        const nb = await promptNewBatch(it, b?.batch || '', isPurchase(type));
        if (!nb) { focusCell(rowIdx, 'name'); return; }
        rows[rowIdx] = {
          item_id: it.id, name: it.name.toUpperCase(), pack: (it.pack ?? '').toUpperCase(), batch: nb.batch, expiry: nb.expiry,
          qty: 1, free: 0, rate: isPurchase(type) ? nb.rate : netRate(itemRateFor(it, nb.rate), it.gst_rate), disc: 0, gst: it.gst_rate, mrp: nb.mrp, unit: it.unit,
          cost: nb.rate,
        };
        delete rows[rowIdx].batch_id;
        dirty = true; renderRows();
        if (isPurchase(type) && !nb.expiry) focusCell(rowIdx, 'expiry');
        else focusCell(rowIdx, 'qty');
        return;
      }
      if (!b) { focusCell(rowIdx, 'name'); return; }
      rows[rowIdx] = {
        item_id: it.id, name: it.name.toUpperCase(), pack: (it.pack ?? '').toUpperCase(), batch_id: b.id, batch: b.batch,
        expiry: b.expiry, qty: 1, free: 0, rate: isPurchase(type) ? (b.purchase_rate ?? 0) : netRate(itemRateFor(it, b.rate ?? 0), it.gst_rate), disc: 0, gst: it.gst_rate,
        mrp: b.mrp, cost: b.purchase_rate, stock: b.stock, unit: it.unit,
      };
      dirty = true;
      renderRows();
      if (isPurchase(type)) {
        if (!b.batch) focusCell(rowIdx, 'batch');
        else if (!b.expiry) focusCell(rowIdx, 'expiry');
        else focusCell(rowIdx, 'qty');
      } else {
        focusCell(rowIdx, 'qty');
      }
    } finally { busy = false; }
  }

  // ---------------------------------------------------------------- save
  function collect() {
    const t = totals();
    return {
      // CASH only when the whole bill was received; any pending part makes it a credit bill.
      type, no: noI.value, date: iso(dateI.value), party_id: party?.id, mode: pendingAmt() > 0.005 ? 'CREDIT' : 'CASH',
      mr_id: mr?.id, sale_type: saleType, walkin_name: walkin.name, walkin_gstin: walkin.gstin,
      walkin_mobile: walkin.mobile, walkin_address: walkin.address,
      ref_no: pnoI?.value.trim().toUpperCase() ?? '', ref_date: pdtI?.value ? iso(pdtI.value) : '', reason: retInfo?.reason ?? '',
      against_bill_id: retInfo?.bill?.id ?? null, calc_type: retInfo?.calc ?? '',
      store_id: storeAware ? store.id : null,
      payments: payments.map((p) => ({ ledger_id: p.ledger_id, amount: p.amount, remark: p.remark, detail: p.detail })),
      old_metal: t.oldMetal,
      cd_pct: t.cdPct,
      cd_amt: t.cdAmt,
      freight: t.freight,
      other_charges: t.otherCharges,
      round_off: t.roundOff,
      lines: t.live.map((r) => ({
        item_id: r.item_id, batch_id: r.batch_id, batch: r.batch, expiry: r.expiry,
        qty: r.qty, free: r.free, rate: r.rate, disc_pct: r.disc, gst_rate: r.gst, mrp: r.mrp,
        ...(r.jw ? { jw: r.jw } : {}),
      })),
    };
  }
  function pendingAmt() {
    return r2(totals().net - payments.reduce((s, x) => s + x.amount, 0));
  }
  async function save() {
    if (!party) { toast('Select party first', true); partyStep(); return; }
    if (!checkDate()) return;
    if (!totals().live.length) { toast('Enter at least one product', true); focusCell(0, 'name'); return; }
    if ((type === 'COUNTER_SALE' || party.group_name === 'Cash-in-hand') && totals().net > 0.005 && pendingAmt() > 0.005) {
      toast(`Full payment (${f2(totals().net)}) is required for Cash bill`, true);
      return;
    }
    const onCredit = pendingAmt() > 0.005;
    if ((type === 'SALE' || type === 'SALE_CHALLAN') && onCredit && party.approval_status && party.approval_status !== 'Active') {
      const reason = party.approval_remarks ? ` (${party.approval_remarks})` : '';
      toast(`Credit sale blocked: "${party.name}" is ${party.approval_status}${reason}. Only Active ledgers can take credit.`, true);
      return;
    }
    if ((type === 'SALE' || type === 'SALE_CHALLAN') && onCredit) {
      const cl = creditStatus(party, editing ? 0 : pendingAmt());
      if (cl.level === 'red') {
        toast(cl.stop ? `Credit billing stopped for "${party.name}" (Stop Billing = Yes).`
          : `Credit Limit exceeded for "${party.name}": ${cl.pct.toFixed(0)}% of limit ${money(cl.limit)} — no more credit allowed.`, true);
        return;
      }
    }
    try {
      const body = collect();
      const res = editing ? await api<any>(`/bills/${editing}`, { method: 'PUT', body }) : await api<any>('/bills', { method: 'POST', body });
      toast(`${FOOT_LABEL[type]} ${res.no} saved — Invoice Value ${money(res.net)}`);
      dirty = false;
      // As in MARG: after saving, ask how many copies and print them (Esc = don't print).
      const liveItems = totals().live;
      const copies = await margNumber('No. of Copies', 1);
      if (copies) await import('./billing.ts').then((m) => m.printCopies(res.id, copies)).catch((e) => toast((e as Error).message, true));

      // Option to print QR Tags for items in this bill (Jewellery only)
      if (jewel && liveItems.length > 0) {
        const askQr = await margConfirm('Print Jewellery QR Tags for this Bill ?');
        if (askQr) {
          const jm = await import('./jeweltag.ts');
          const allItems = await api<Item[]>('/items').catch(() => []);
          const tags = liveItems.map((r) => {
            const rawIt = allItems.find((it) => it.id === r.item_id);
            let d: any = {};
            try { d = JSON.parse((rawIt as any)?.details || '{}'); } catch {}
            return jm.tagOfItem({ ...rawIt, name: r.name, details: JSON.stringify({ ...d, ...(r.jw || {}) }) });
          });
          jm.printMultipleJewelTags(tags);
        }
      }
      if (billId) { w.close(); return; }
      await reset();
    } catch (e) { toast((e as Error).message, true); }
  }

  /** BILL ADJUSTMENT / BILL SUNDRY window (Old Silver & Gold for jewellery, Cash Discount, Freight, Other charges, Round Off). */
  function billAdjustmentsWindow(initialFocus: 'old' | 'cd' | 'freight' | 'round' | 'other' = jewel ? 'old' : 'cd'): Promise<boolean> {
    return new Promise((resolve) => {
      const curTotals = totals();
      const p = margPop('BILL ADJUSTMENT / BILL SUNDRY',
        '<span><b>Enter</b>-Next</span><span><b>F10/End</b>-Save</span><span><b>Esc</b>-Close</span>',
        jewel ? '620px' : '540px');
      const box = h('div', { class: 'marg-bill-sundry' });

      let tempOldAmt = Math.abs(oldMetal);
      let tempOldSign = oldMetal > 0 ? 1 : -1;   // LESS unless the bill was saved with ADD
      let tempCdPct = cdPct;
      let tempCdAmt = curTotals.cdAmt;
      let tempFreight = freight;
      let tempOther = otherCharges;
      let tempRound = curTotals.roundOff;
      let autoRound = manualRoundOff == null;

      let cdByAmt = tempCdPct === 0 && tempCdAmt > 0;
      const calcPreviewNet = () => {
        const effCd = (!cdByAmt && tempCdPct > 0) ? r2(curTotals.taxable * (tempCdPct / 100)) : r2(tempCdAmt);
        const base = r2(curTotals.taxable + curTotals.tax + tempOldSign * tempOldAmt + tempFreight + tempOther);
        const sub = r2(base - effCd);
        if (autoRound) tempRound = autoRoundOff(base, effCd);
        const n = r2(sub + tempRound);
        return { effCd, sub, n };
      };

      box.innerHTML = `
        <div class="sundry-head">BILL SUNDRY / CHARGES &amp; ADJUSTMENTS</div>
        <table class="sundry-table">
          <tr>
            <td class="lbl">Goods Value (Taxable)</td>
            <td class="val">₹ ${f2(curTotals.taxable)}</td>
          </tr>
          <tr>
            <td class="lbl">Total GST</td>
            <td class="val">₹ ${f2(curTotals.tax)}</td>
          </tr>
          ${jewel ? `<tr>
            <td class="lbl">Old Silver &amp; Gold</td>
            <td style="white-space:nowrap">₹ <input type="number" step="0.01" min="0" class="sundry-inp" data-f="old_metal" value="${tempOldAmt ? f2(tempOldAmt) : ''}" placeholder="0.00">
              <select class="sundry-sign" data-f="old_sign" title="Press - for Less, + for Add"><option value="-1">Less (-)</option><option value="1">Add (+)</option></select></td>
          </tr>` : ''}
          <tr>
            <td class="lbl">Cash Discount (CD %)</td>
            <td><input type="number" step="0.01" class="sundry-inp" data-f="cd_pct" value="${tempCdPct ? f2(tempCdPct) : ''}" placeholder="0.00"> %</td>
          </tr>
          <tr>
            <td class="lbl">Cash Discount Amt</td>
            <td>₹ <input type="number" step="0.01" class="sundry-inp" data-f="cd_amt" value="${tempCdAmt ? f2(tempCdAmt) : ''}" placeholder="0.00"></td>
          </tr>
          <tr>
            <td class="lbl">Freight Charges (FREIGHT)</td>
            <td>₹ <input type="number" step="0.01" class="sundry-inp" data-f="freight" value="${tempFreight ? f2(tempFreight) : ''}" placeholder="0.00"></td>
          </tr>
          <tr>
            <td class="lbl">Other / Misc Charges</td>
            <td>₹ <input type="number" step="0.01" class="sundry-inp" data-f="other" value="${tempOther ? f2(tempOther) : ''}" placeholder="0.00"></td>
          </tr>
          <tr>
            <td class="lbl">Round Off (+/-)</td>
            <td>₹ <input type="number" step="0.01" class="sundry-inp" data-f="round" value="${f2(tempRound)}" placeholder="0.00">
              <button type="button" class="btn-sundry-auto" title="Auto calculate round-off">Auto</button>
            </td>
          </tr>
          <tr class="sundry-net-tr">
            <td class="lbl">NET INVOICE VALUE</td>
            <td class="val net-val" id="sundry-net-display">₹ ${f2(curTotals.net)}</td>
          </tr>
        </table>
        <div class="sundry-btns">
          <button type="button" class="btn-primary" data-a="ok"><u>O</u>K (Enter)</button>
          <button type="button" data-a="cancel"><u>C</u>ancel (Esc)</button>
        </div>
      `;
      p.body.append(box);

      const oldInp = box.querySelector('input[data-f="old_metal"]') as HTMLInputElement | null;
      const oldSign = box.querySelector('select[data-f="old_sign"]') as HTMLSelectElement | null;
      const cdPctInp = box.querySelector('input[data-f="cd_pct"]') as HTMLInputElement;
      const cdAmtInp = box.querySelector('input[data-f="cd_amt"]') as HTMLInputElement;
      const frInp = box.querySelector('input[data-f="freight"]') as HTMLInputElement;
      const otInp = box.querySelector('input[data-f="other"]') as HTMLInputElement;
      const rdInp = box.querySelector('input[data-f="round"]') as HTMLInputElement;
      const netDisp = box.querySelector('#sundry-net-display') as HTMLElement;
      const autoBtn = box.querySelector('.btn-sundry-auto') as HTMLButtonElement;

      const refreshNet = () => {
        const { effCd, n } = calcPreviewNet();
        if (document.activeElement !== cdAmtInp) {
          cdAmtInp.value = effCd ? f2(effCd) : '';
        }
        if (autoRound) {
          rdInp.value = f2(tempRound);
        }
        netDisp.textContent = `₹ ${f2(n)}`;
      };

      const setOldSign = (sign: number) => {
        tempOldSign = sign;
        if (oldSign) oldSign.value = String(sign);
        refreshNet();
      };
      if (oldSign) oldSign.value = String(tempOldSign);
      oldInp?.addEventListener('input', () => {
        tempOldAmt = r2(Math.abs(Number(oldInp.value) || 0));
        refreshNet();
      });
      oldSign?.addEventListener('change', () => setOldSign(Number(oldSign.value)));

      cdPctInp.addEventListener('input', () => {
        cdByAmt = false;
        if (oldAutoRound) autoRound = true;
        tempCdPct = Math.max(0, Number(cdPctInp.value) || 0);
        tempCdAmt = tempCdPct > 0 ? r2(curTotals.taxable * (tempCdPct / 100)) : 0;
        refreshNet();
      });

      cdAmtInp.addEventListener('input', () => {
        cdByAmt = true;
        if (oldAutoRound) autoRound = true;
        tempCdAmt = Math.max(0, Number(cdAmtInp.value) || 0);
        tempCdPct = 0;
        cdPctInp.value = '';
        refreshNet();
      });

      frInp.addEventListener('input', () => {
        tempFreight = Math.max(0, Number(frInp.value) || 0);
        refreshNet();
      });

      otInp.addEventListener('input', () => {
        tempOther = Math.max(0, Number(otInp.value) || 0);
        refreshNet();
      });

      rdInp.addEventListener('input', () => {
        autoRound = false;
        tempRound = Number(rdInp.value) || 0;
        refreshNet();
      });

      autoBtn.addEventListener('click', () => {
        autoRound = true;
        refreshNet();
      });

      const applyAndClose = () => {
        oldMetal = tempOldAmt ? r2(tempOldSign * tempOldAmt) : 0;
        const rawPct = Math.max(0, Number(cdPctInp.value) || 0);
        const rawAmt = Math.max(0, Number(cdAmtInp.value) || 0);
        if (cdByAmt) {
          cdPct = 0;
          cdAmt = rawAmt;
        } else if (rawPct > 0) {
          cdPct = rawPct;
          cdAmt = r2(curTotals.taxable * (rawPct / 100));
        } else {
          cdPct = 0;
          cdAmt = rawAmt;
        }
        freight = Math.max(0, Number(frInp.value) || 0);
        otherCharges = Math.max(0, Number(otInp.value) || 0);
        manualRoundOff = autoRound ? null : (Number(rdInp.value) || 0);
        if (autoRound) oldAutoRound = false;
        // Keep what the user entered as received; only cap it if the bill got smaller.
        if (payments.length === 1 && payments[0].amount > totals().net) {
          payments[0].amount = Math.max(0, totals().net);
        }
        dirty = true;
        renderTotals();
        p.close();
        resolve(true);
      };

      box.querySelector('button[data-a="ok"]')?.addEventListener('click', applyAndClose);
      box.querySelector('button[data-a="cancel"]')?.addEventListener('click', () => { p.close(); resolve(false); });

      const inputs = [...(oldInp ? [oldInp] : []), cdPctInp, cdAmtInp, frInp, otInp, rdInp];
      let focusEl = cdPctInp;
      if (initialFocus === 'old' && oldInp) focusEl = oldInp;
      else if (initialFocus === 'freight') focusEl = frInp;
      else if (initialFocus === 'round') focusEl = rdInp;
      else if (initialFocus === 'other') focusEl = otInp;

      focusEl.focus();
      focusEl.select();

      p.onKey = (_e, k) => {
        const active = document.activeElement as HTMLInputElement;
        if (oldInp && active === oldInp && (k === '-' || k === '+')) { setOldSign(k === '-' ? -1 : 1); return true; }
        if (oldInp && k === 'Enter' && document.activeElement === oldSign) { cdPctInp.focus(); cdPctInp.select(); return true; }
        if (k === 'Enter') {
          const idx = inputs.indexOf(active);
          if (idx >= 0 && idx < inputs.length - 1) {
            inputs[idx + 1].focus();
            inputs[idx + 1].select();
            return true;
          }
          applyAndClose();
          return true;
        }
        if (k === 'End' || k === 'F10' || k === 'Ctrl+W') {
          applyAndClose();
          return true;
        }
        if (k === 'Escape') {
          p.close();
          resolve(false);
          return true;
        }
        return false;
      };
    });
  }

  /** MODE OF PAYMENT window. */
  function paymentWindow(): Promise<'saved' | 'back'> {
    return new Promise((resolve) => {
      const net = totals().net;
      const p = margPop('MODE OF PAYMENT',
        '<span><b>Enter / End / F10</b> - Save Bill</span><span><b>Del</b> - Delete</span><span><b>Esc</b> - Back</span>',
        undefined,
        true);
      const box = h('div', { class: 'marg-pay', style: 'flex:1; height:100%; min-height:0;' });
      p.body.append(box);
      let sel = 0;
      // As in MARG: nothing is pre-filled. Whatever is not received here stays
      // pending on the party's account (credit sale).
      if (!modes.length) { resolve('saved'); return; }
      const amountOf = (id: number) => payments.find((x) => x.ledger_id === id)?.amount ?? 0;
      // A saved bill opens on the mode it was paid by: Cash if it has an amount, else the first that has.
      if (editing) sel = Math.max(0, [modes.findIndex((m) => m.group_name === 'Cash-in-hand' && amountOf(m.id)), modes.findIndex((m) => amountOf(m.id))].find((x) => x >= 0) ?? 0);

      let done = false;
      let confirmingSave = false;
      const finish = (v: 'saved' | 'back') => { if (done) return; done = true; p.close(); resolve(v); };
      const trySaveBill = async () => {
        if (confirmingSave) return;
        commit();
        if (!canSavePayment()) return;
        confirmingSave = true;
        try {
          const choice = await confirmSaveBillPop();
          if (choice === 'save') finish('saved');
          else finish('back');
        } finally {
          confirmingSave = false;
        }
      };
      const isCashOnly = type === 'COUNTER_SALE' || party?.group_name === 'Cash-in-hand';
      const canSavePayment = () => {
        if (!isCashOnly || net <= 0.005) return true;
        const rec = r2(payments.reduce((s, x) => s + x.amount, 0));
        if (rec <= 0.005) {
          toast('Enter payment amount for Cash bill', true);
          const inp = box.querySelector('.amt-in') as HTMLInputElement | null;
          inp?.focus(); inp?.select();
          return false;
        }
        if (rec < net - 0.005) {
          toast(`Full payment (${f2(net)}) is required for Cash bill`, true);
          const inp = box.querySelector('.amt-in') as HTMLInputElement | null;
          inp?.focus(); inp?.select();
          return false;
        }
        return true;
      };

      const commit = () => {
        const el = box.querySelector('.amt-in') as HTMLInputElement | null;
        if (!el) return;
        const amt = r2(Number(el.value || 0));
        const m = modes[sel];
        payments = payments.filter((x) => x.ledger_id !== m.id);
        if (amt) payments.push({ ledger_id: m.id, ledger: m.name, amount: amt, remark: '', detail: '' });
      };

      const draw = () => {
        const cur = modes[sel];
        const received = r2(payments.reduce((s, x) => s + x.amount, 0));
        const pending = r2(net - received);
        const curAmt = amountOf(cur.id);
        const displayAmt = curAmt;
        const hint = Math.max(0, r2(net - (received - curAmt)));
        box.innerHTML = `
          <div class="modes">${modes.map((m, i) => `<div class="${i === sel ? 'sel' : ''}" data-i="${i}">${esc(m.name.toUpperCase())}
            <span style="float:right">${amountOf(m.id) ? f2(amountOf(m.id)) : ''}</span></div>`).join('')}</div>
          <div class="right"><div class="entry">
            <div style="color:var(--marg-lbl);font-weight:bold">${esc(cur.name.toUpperCase())}</div>
            <div style="margin-top:8px">Amount &nbsp;: <input class="amt-in marg-amt" value="${f2(displayAmt)}" style="width:160px;text-align:right" inputmode="decimal" autocomplete="off"> [${f2(hint)}]</div>
            <div style="margin-top:8px">Remark &nbsp;:</div><div style="margin-top:4px">Detail &nbsp;&nbsp;:</div>
          </div>
          <div class="totals">
            <div class="kv">Bill Amount &nbsp;&nbsp;&nbsp;: <b>${f2(net)}</b></div>
            <div class="kv">Payment Received: <b>${f2(received)}</b></div>
            <div class="kv">Service Charges : <b>0.00</b></div>
            <div class="pend">Pending &nbsp; ${f2(pending)}</div>
            <div style="margin-top:14px;display:flex;gap:8px;justify-content:flex-end">
              <button type="button" class="btn-pay-save" style="background:#15803d;color:#fff;border:none;padding:8px 22px;font-size:14px;font-weight:700;border-radius:4px;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,0.25)">
                💾 Save Bill (Enter / End / F10)
              </button>
            </div>
          </div></div>`;

        box.querySelectorAll('.modes div').forEach((d) => d.addEventListener('click', () => {
          commit();
          sel = Number((d as HTMLElement).dataset.i);
          draw();
        }));

        const saveBtn = box.querySelector('.btn-pay-save') as HTMLButtonElement | null;
        if (saveBtn) {
          saveBtn.onclick = () => { trySaveBill(); };
        }

        const el = box.querySelector('.amt-in') as HTMLInputElement | null;
        if (el) {
          el.onkeydown = (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              commit();
              const rec = r2(payments.reduce((s, x) => s + x.amount, 0));
              if (rec >= net || r2(net - rec) <= 0.001 || sel >= modes.length - 1) {
                // Fully received, or last mode reached → confirm SAVE BILL / EXIT.
                trySaveBill();
              } else {
                sel++;
                draw();
              }
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              e.stopPropagation();
              commit();
              sel = (sel + 1) % modes.length;
              draw();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              e.stopPropagation();
              commit();
              sel = (sel - 1 + modes.length) % modes.length;
              draw();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              finish('back');
            } else if (e.key === 'End' || e.key === 'F10') {
              e.preventDefault();
              e.stopPropagation();
              trySaveBill();
            }
          };
          setTimeout(() => {
            el.focus();
            el.select();
          }, 0);
        }
      };
      draw();

      p.el.querySelector('.win-foot, .marg-foot')?.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target.textContent?.includes('Save')) {
          trySaveBill();
        }
      });

      p.onKey = (_e, k) => {
        if (k === 'End' || k === 'F10' || k === 'Ctrl+W') {
          trySaveBill();
          return true;
        }
        if (k === 'Escape') { finish('back'); return true; }
        if (k === 'ArrowDown') { commit(); sel = (sel + 1) % modes.length; draw(); return true; }
        if (k === 'ArrowUp') { commit(); sel = (sel - 1 + modes.length) % modes.length; draw(); return true; }
        if (k === 'Enter') {
          commit();
          const rec = r2(payments.reduce((s, x) => s + x.amount, 0));
          if (rec >= net || r2(net - rec) <= 0.001 || sel >= modes.length - 1) {
            trySaveBill();
          } else {
            sel++;
            draw();
          }
          return true;
        }
        if (k === 'Delete') { payments = payments.filter((x) => x.ledger_id !== modes[sel].id); draw(); return true; }
        // Ensure amt-in has focus so typed digits go into the amount. Return false so
        // the browser is NOT told to preventDefault — otherwise typing is blocked.
        const el = box.querySelector('.amt-in') as HTMLInputElement | null;
        if (el && document.activeElement !== el) {
          el.focus();
        }
        return false;
      };
    });
  }

  async function finishBill() {
    if (!totals().live.length) { toast('Enter at least one product', true); return; }
    if (type === 'PURCHASE_CHALLAN') {
      // A challan moves goods only — no MODE OF PAYMENT, just "Save Changes ?".
      if (await margConfirm('Save Changes')) await save();
      return;
    }
    if (isRet) {
      // MARG: Ctrl+W → "Save In" → "Save Changes ?". A return needs BILL DETAILS (the reason) first.
      if (!retInfo) { toast('Fill BILL DETAILS (reason) first', true); await returnDetailsStep(); if (!retInfo) return; }
      const where = await saveInBox();
      if (!where) { focusCell(Math.max(0, rows.length - 1), 'name'); return; }
      if (await margConfirm('Save Changes')) await save();
      return;
    }

    await loadRatesStep();
    // Only the party changed: straight to MODE OF PAYMENT. A changed bill value asks the adjustments again.
    const adjOk = (origNet != null && Math.abs(totals().net - origNet) < 0.005) || await billAdjustmentsWindow();
    if (!adjOk) { focusCell(Math.max(0, rows.length - 1), 'name'); return; }

    const r = await paymentWindow();
    if (r === 'saved') await save();
    else focusCell(Math.max(0, rows.length - 1), 'name');
  }

  async function reset() {
    rows = [blank()];
    party = null;
    mr = null;
    payments = [];
    walkin = { name: '', gstin: '', mobile: '', address: '' };
    retInfo = null;
    oldMetal = 0;
    cdPct = 0;
    cdAmt = 0;
    freight = 0;
    otherCharges = 0;
    manualRoundOff = null;
    oldAutoRound = false;
    mr = null;
    payments = [];
    walkin = { name: '', gstin: '', mobile: '', address: '' };
    retInfo = null;
    if (pnoI) pnoI.value = '';
    if (pdtI) pdtI.value = dmy(today());
    editing = undefined;
    origPartyId = null;
    dirty = false;
    nameI.value = '';
    mrI.value = '';
    typeI.value = '';
    dateI.value = dmy(today());
    noI.value = (await api<{ no: string }>(`/bills/next-no?type=${type}`)).no;
    renderRows();
    dateI.focus();
    dateI.select();
  }

  async function switchType(t: string) {
    if (t === type) return;
    if (!allowed(`bill.new:${t}`, ENTRY_TITLE[t] ?? t)) return;
    if (dirty && !(await margConfirm('Exit W/o Save'))) return;
    w.close();
    saleEntry(t);
  }

  // ---------------------------------------------------------------- keys
  tbody.addEventListener('input', (e) => {
    if (topWin() !== w) return;
    const t = e.target as HTMLInputElement;
    const c = t.dataset.c;
    if (c === 'name') { // typing a product name opens the item window
      const i = Number(t.dataset.r);
      if (!rows[i].item_id && t.value) productStep(i, t.value);
      return;
    }
    if (!c) return;
    const r = rows[Number(t.dataset.r)];
    if (!r) return;
    if (c === 'expiry') {
      const parsed = parseExpiry(t.value);
      if (parsed) r.expiry = parsed;
      else if (!t.value.trim()) r.expiry = '';
      dirty = true;
      return;
    }
    if (c === 'batch') {
      const val = t.value.trim().toUpperCase();
      if (r.batch !== val) {
        r.batch = val;
        delete r.batch_id;
        dirty = true;
      }
      return;
    }
    (r as any)[c] = Number(t.value || 0);
    dirty = true;
    renderTotals();
  });
  tbody.addEventListener('change', (e) => {
    if (topWin() !== w) return;
    const t = e.target as HTMLInputElement;
    const c = t.dataset.c;
    if (c === 'expiry') {
      const r = rows[Number(t.dataset.r)];
      if (r) {
        const parsed = parseExpiry(t.value);
        if (parsed) {
          r.expiry = parsed;
          t.value = expShort(parsed);
        } else if (t.value.trim()) {
          toast('Invalid expiry! Enter as MM/YY or MMYY (e.g. 03/27 or 0327)', true);
          t.value = expShort(r.expiry || '');
        } else {
          r.expiry = '';
          t.value = '';
        }
        dirty = true;
      }
    }
    if ((c === 'qty' || c === 'free') && !isPurchase(type) && !isRet) {
      const r = rows[Number(t.dataset.r)];
      if (r && r.item_id && r.stock != null) {
        const totalReq = (Number(r.qty) || 0) + (Number(r.free) || 0);
        if (totalReq > r.stock) {
          toast(`⚠️ Negative Stock! Available: ${r.stock}, Entered: ${totalReq}`, true);
        }
      }
    }
  });
  tbody.addEventListener('focusin', (e) => {
    const t = e.target as HTMLElement;
    if (t.dataset.r) { curRow = Number(t.dataset.r); renderTotals(); }
  });
  screen.querySelector('.marg-tools')!.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).dataset.t;
    if (!t) return;
    if (TOOL_TYPE[t]) switchType(TOOL_TYPE[t]);
    else if (t === 'SAVE') finishBill();
    else if (t === 'CASH') finishBill();
    else if (t === 'CHG') billAdjustmentsWindow();
    else if (t === 'O/S' && party) { if (allowed('report.ledger', 'Ledger statement')) import('./reports.ts').then((m) => m.ledgerStatement(party!)).catch((e) => toast((e as Error).message, true)); }
    else if (t === 'VOU') { if (allowed('voucher.menu', 'Vouchers')) import('./vouchers.ts').then((m) => m.voucherMenu()); }
  });

  w.onKey = (e, k) => {
    if (topWin() !== w) return false;
    const t = e.target as HTMLInputElement;
    const ri = Number(t.dataset?.r ?? -1);
    const c = t.dataset?.c;

    if (k === 'F6' && ri >= 0 && rows[ri]?.item_id) {
      const r = rows[ri];
      api<Item>(`/items/${r.item_id}`).then(async (it) => {
        if (!it) return;
        let det: Record<string, any> = {};
        try { det = JSON.parse((it as any).details || '{}'); } catch {}
        const rateA = Number(it.sale_rate || 0);
        const rateB = Number(det.rate_b || rateA);
        const rateC = Number(det.rate_c || rateA);
        const mrp = Number(it.mrp || 0);
        const opts = [
          { name: `Rate-A:  ₹${f2(rateA)}`, val: rateA },
          { name: `Rate-B:  ₹${f2(rateB)}`, val: rateB },
          { name: `Rate-C:  ₹${f2(rateC)}`, val: rateC },
          { name: `M.R.P. :  ₹${f2(mrp)}`, val: mrp },
        ];
        const chosen = await popList<{ name: string; val: number }>({
          title: `Rate Selection - ${it.name}`,
          rows: opts,
          search: (x) => x.name,
          cols: [{ title: 'Rate Category', get: (x) => x.name }],
          foot: '<span><b>Enter</b>-Select</span><span><b>Esc</b>-Close</span>',
          width: '380px',
        });
        if (chosen) {
          r.rate = chosen.val;
          dirty = true;
          renderRows();
          focusCell(ri, 'rate');
        }
      });
      return true;
    }
    if (k === 'F7') { billAdjustmentsWindow('cd'); return true; }
    if (k === 'F8') { billAdjustmentsWindow('cd'); return true; }
    if (k === 'F9') { billAdjustmentsWindow('freight'); return true; }
    if (k === 'Ctrl+D' || k === 'Alt+D') { billAdjustmentsWindow('cd'); return true; }
    if (k === 'Ctrl+R') { billAdjustmentsWindow('round'); return true; }
    // End from the product grid too: "all items done → End → MODE OF PAYMENT".
    if (k === 'Ctrl+W' || (k === 'F10' && !(refEntry && t === pnoI)) || k === 'End') { finishBill(); return true; }

    // F2 or Insert: in purchase grid on a product row -> Create / Enter New Batch!
    if (k === 'F2' || k === 'Insert') {
      if (isPurchase(type) && ri >= 0 && rows[ri]?.item_id) {
        api<Item>(`/items/${rows[ri].item_id}`).then(async (it) => {
          if (!it) return;
          const nb = await promptNewBatch(it, rows[ri].batch || '', true);
          if (nb) {
            rows[ri].batch = nb.batch;
            rows[ri].expiry = nb.expiry;
            rows[ri].mrp = nb.mrp;
            rows[ri].rate = nb.rate;
            rows[ri].cost = nb.rate;
            delete rows[ri].batch_id;
            dirty = true;
            renderRows();
            focusCell(ri, 'qty');
          }
        });
        return true;
      }
      if (k === 'F2' && patI) { patI.focus(); patI.select(); return true; }
      if (ri < 0 || !rows[ri]?.item_id) {
        saleEntry(type);
        return true;
      }
    }

    if (k === 'Alt+F10' && !seeCost()) { toast(`Access denied — role ${session()?.role ?? ''} cannot see profit`, true); return true; }
    if (k === 'Alt+F10') {
      const p = totals().live.reduce((s, r) => s + calc(r).taxable - r.qty * (r.cost ?? 0), 0);
      toast(`Profit on this bill: ${money(p)}`);
      return true;
    }
    if (k === 'F11') {
      const netAmt = totals().net;
      margAsk(`Bill Amount: ₹${f2(netAmt)}\nEnter Cash Tendered:`, String(Math.max(0, Math.ceil(netAmt)))).then((tendered) => {
        if (tendered != null) {
          const rec = Number(tendered) || 0;
          const ret = r2(rec - netAmt);
          alertBox(`[ CASH RETURN CALCULATOR ]\n\nCash Tendered: ₹${f2(rec)}\nBill Amount: ₹${f2(netAmt)}\n\nRETURN CASH: ₹${f2(Math.max(0, ret))}`);
        }
      });
      return true;
    }
    if (k === 'F4') { partyStep(); return true; }
    if (k === 'Alt+S' && storeAware) { changeStore(); return true; }
    if (k === 'Ctrl+A') { switchType('COUNTER_SALE'); return true; }
    if (k === 'Ctrl+Y') { switchType('PURCHASE_CHALLAN'); return true; }
    if (k === '*') { switchType('SALE_RETURN'); return true; }

    // header fields
    if (altFlow && t === dateI && k === 'Enter') {
      if (!checkDate()) return true;
      dirty = true;
      loadRatesStep().then(() => focusCell(0, 'name'));
      return true;
    }
    if (patI && t === patI && (k === 'Enter' || k === 'ArrowDown')) { dateI.focus(); dateI.select(); return true; }
    if (patI && t === patI && k === 'ArrowUp') { nameI.focus(); return true; }
    if (altFlow && t === nameI && k === 'ArrowDown') { focusCell(0, 'name'); return true; }
    if (t === dateI && k === 'Enter') { if (!checkDate()) return true; dirty = true; party ? noI.focus() : partyStep(); return true; }
    if (t === nameI && (k === 'Enter' || k.length === 1)) { partyStep(); return true; }
    if (t === noI && (k === 'ArrowLeft' || k === 'ArrowUp')) { nameI.focus(); return true; }
    if (t === noI && k === 'Enter') {
      if (refEntry && pnoI) { if (pdtI && !pdtI.value) pdtI.value = dmy(today()); pnoI.focus(); pnoI.select(); }
      else { renderRows(); focusCell(0, 'name'); }
      return true;
    }
    if (refEntry && t === pnoI) {
      // MARG jewellery purchase: the supplier's bill no. (Party No) is required.
      if (k === 'Enter' && jewel && type === 'PURCHASE' && !pnoI.value.trim()) { toast('Invoice No: Blank Not Allowed', true); return true; }
      if (k === 'Enter') { if (pdtI && !pdtI.value) pdtI.value = dmy(today()); pdtI?.focus(); pdtI?.select(); return true; }
    }
    if (refEntry && t === pdtI && k === 'Enter') { if (isRet) returnDetailsStep(); else { renderRows(); focusCell(0, 'name'); } return true; }
    if (t === mrI && k === 'Enter') { pickMR().then((m) => { if (m) { mr = m; mrI.value = m.name; } focusCell(0, 'name'); }); return true; }

    // grid
    if (c) {
      const ci = GRID_COLS.findIndex((x) => x.key === c);
      if (c === 'name') {
        if (k === 'ArrowLeft') { noI.focus(); noI.select(); return true; }   // ← key to change Bill No.
        if (k === 'Enter' && !rows[ri].item_id) {
          if (rows.filter((r) => r.item_id).length) finishBill(); else productStep(ri, '');
          return true;
        }
        if (k === 'Enter' && rows[ri].item_id && jewel) {
          const r = rows[ri];
          api<Item>(`/items/${r.item_id}`).then(async (it) => {
            let initJw = r.jw;
            if (type === 'SALE_RETURN') {
              const used = rows.filter((x, i) => i !== ri && x.jw?.ref).map((x) => x.jw!.ref.toUpperCase());
              const ref = await askPurchaseRef(it, r.jw?.ref ?? '', used, true);
              if (!ref) { focusCell(ri, 'name'); return; }
              initJw = { ...(r.jw ?? {}), ref } as JwLine;
            }
            const jw = await jewelDetail(it, isPurchase(type) && type !== 'PURCHASE_RETURN', initJw);
            if (jw) {
              r.jw = jw; r.qty = jw.sets; r.rate = jw.rate; r.mrp = jw.mrp; r.batch = jw.ref || '';
              if (ri === rows.length - 1) rows.push(blank());
              dirty = true; renderRows();
            }
            focusCell(jw ? Math.min(ri + 1, rows.length - 1) : ri, 'name');
          }).catch((err) => toast((err as Error).message, true));
          return true;
        }
        if (k === 'Enter' && rows[ri].item_id) {
          if (isPurchase(type)) {
            if (!rows[ri].batch) focusCell(ri, 'batch');
            else if (!rows[ri].expiry) focusCell(ri, 'expiry');
            else focusCell(ri, 'qty');
          } else {
            focusCell(ri, 'qty');
          }
          return true;
        }
        if (k.length === 1 && !e.ctrlKey && !e.altKey) { productStep(ri, k); return true; }
      }
      if (k === 'Enter' || k === 'Tab') {
        if (c === 'batch') {
          const val = t.value.trim().toUpperCase();
          if (rows[ri].batch !== val) {
            rows[ri].batch = val;
            delete rows[ri].batch_id;
            dirty = true;
          }
          if (!rows[ri].expiry) {
            focusCell(ri, 'expiry');
            return true;
          }
        }
        if (c === 'expiry') {
          const parsed = parseExpiry(t.value);
          if (parsed) {
            rows[ri].expiry = parsed;
            t.value = expShort(parsed);
          }
        }
        if (ci < GRID_COLS.length - 1) {
          let nextKey = GRID_COLS[ci + 1].key as string;
          let nextEl = tbody.querySelector(`input[data-r="${ri}"][data-c="${nextKey}"]`);
          if (!nextEl) {
            for (let j = ci + 1; j < GRID_COLS.length; j++) {
              if (tbody.querySelector(`input[data-r="${ri}"][data-c="${GRID_COLS[j].key}"]`)) {
                nextKey = GRID_COLS[j].key as string;
                break;
              }
            }
          }
          focusCell(ri, nextKey);
        } else {
          if (ri === rows.length - 1) { rows.push(blank()); renderRows(); }
          focusCell(ri + 1, 'name');
        }
        return true;
      }
      if (k === 'ArrowDown') { if (ri < rows.length - 1) focusCell(ri + 1, c); return true; }
      if (k === 'ArrowUp') { if (ri > 0) focusCell(ri - 1, c); else nameI.focus(); return true; }
      if (k === 'Ctrl+Delete' || k === 'Shift+Delete') {
        rows.splice(ri, 1);
        if (!rows.length) rows.push(blank());
        dirty = true;
        renderRows();
        focusCell(Math.min(ri, rows.length - 1), 'name');
        return true;
      }
    }
    return false;
  };
  w.beforeEsc = async () => {
    const hasItems = rows.some((r) => r.item_id);
    if (!dirty && !hasItems && !party) return true;
    return margConfirm('Exit W/o Save', false);
  };
  w.setFoot('<span><b>Enter</b>-Next</span><span><b>F4</b>-Party</span><span><b>←</b>-Bill No.</span><span><b>Ctrl+W/End/F10</b>-Save</span><span><b>Ctrl+Del</b>-Delete Row</span>' +
    (altFlow ? '<span><b>F2</b>-Patient</span>' : '<span><b>F2</b>-New Bill</span>') + (storeAware ? '<span><b>Alt+S</b>-Store</span>' : '') + '<span><b>F11</b>-Return Cash</span><span><b>Alt+F10</b>-Profit</span><span><b>Esc</b>-Exit</span>');
  setBar(billId ? `${FOOT_LABEL[type] ?? type} ALTERATION` : ENTRY_TITLE[type]);

  if (billId) {
    const b = await api<any>(`/bills/${billId}`);
    dateI.value = dmy(b.date);
    noI.value = b.no;
    saleType = b.sale_type ?? 'LOCAL';
    if (storeAware && b.store_id) { setStore({ id: b.store_id, name: b.store_name || 'MAIN STORE' }); storeChosen = true; }
    else if (storeAware) storeChosen = true;
    typeI.value = saleType;
    setParty(await api<Ledger>(`/ledgers/${b.party_id}`));
    origPartyId = b.party_id;
    walkin = { name: b.walkin_name ?? '', gstin: b.walkin_gstin ?? '', mobile: b.walkin_mobile ?? '', address: b.walkin_address ?? '' };
    showPatient();
    origNet = altFlow ? Number(b.net) : null;
    if (pnoI) pnoI.value = b.ref_no ?? '';
    if (pdtI) pdtI.value = b.ref_date ? dmy(b.ref_date) : '';
    if (isRet) {
      const against = b.against_bill_id ? await api<any>(`/bills/${b.against_bill_id}`).catch(() => null) : null;
      retInfo = {
        batchSel: 'Manual', mode: 'Multiple', reason: b.reason ?? '', calc: b.calc_type || '9 All Inclusive',
        bill: against ? { id: against.id, no: against.no, date: against.date, net: against.net, type: against.type } : null,
      };
    }
    if (b.mr_id) {
      const m = (await api<Salesman[]>('/salesmen')).find((x) => x.id === b.mr_id);
      if (m) { mr = m; mrI.value = m.name; }
    }
    oldMetal = Number(b.old_metal || 0);
    cdPct = Number(b.cd_pct || 0);
    cdAmt = Number(b.cd_amt || 0);
    freight = Number(b.freight || 0);
    otherCharges = Number(b.other_charges || 0);
    // Rounded automatically when it was saved: it goes on rounding by itself. A round off typed by hand is kept.
    const base = r2(Number(b.taxable) + Number(b.tax) + oldMetal + freight + otherCharges), sub = r2(base - cdAmt);
    const savedRound = b.round_off != null ? r2(Number(b.round_off)) : null;
    manualRoundOff = savedRound === autoRoundOff(base, cdAmt) ? null : savedRound;
    oldAutoRound = manualRoundOff != null && savedRound === r2(Math.round(sub) - sub);
    payments = (b.payments ?? []).map((p: any) => ({ ledger_id: p.ledger_id, ledger: p.ledger, amount: p.amount, remark: p.remark, detail: p.detail }));
    const parseJw = (v: unknown): JwLine | undefined => {
      if (!v) return undefined;
      try { return (typeof v === 'string' ? JSON.parse(v) : v) as JwLine; } catch { return undefined; }
    };
    rows = b.lines.map((l: any) => {
      const jw = parseJw(l.jw);
      return {
        item_id: l.item_id, name: String(l.item_name).toUpperCase(), pack: (l.pack ?? '').toUpperCase(), batch_id: l.batch_id,
        batch: l.batch, expiry: l.expiry, qty: l.qty, free: l.free, rate: l.rate, disc: l.disc_pct, gst: l.gst_rate, mrp: l.mrp, unit: l.unit,
        ...(jw ? { jw } : {}),
      };
    });
    rows.push(blank());
    if (jewel && b.party_id) {
      metalBal = await partyMetal(b.party_id).catch(() => ({ gold: 0, silver: 0 }));
    }
    dirty = false;
    renderRows();
    if (altFlow) nameI.focus(); else focusCell(0, 'name');
  } else {
    dateI.value = dmy(today());
    if (pdtI) pdtI.value = dmy(today());
    noI.value = (await api<{ no: string }>(`/bills/next-no?type=${type}`)).no;
    renderRows();
    dateI.focus();
    dateI.select();
  }
}
