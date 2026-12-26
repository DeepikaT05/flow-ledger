// Shared pieces of the restaurant module: Marg's small boxes (Save Changes, PRINTING, copies,
// DELIVERY, field popups), the entry screen shell and the slip prints. Used only by restaurant*.ts.
import { api, esc, h, openWin, toast, type Win } from './ui.ts';
import { margBar, margPop, notExist } from './margui.ts';
import { inWords } from './receipt.ts';
import { printHtml } from './billing.ts';

export interface RTable { id: number; code: string; name: string; ledger_id: number; kots: number; amount: number; pending: number; state: 'free' | 'pending' | 'cleared'; active: number; charge_pct: number }
export interface Waiter { id: number; name: string; active: number; commission?: number }
export interface KotLine { id?: number; item_id: number; item_name: string; qty: number; rate: number; tax_pct: number; taxable: number; tax: number; amount: number; is_deleted: number; mrp: number; unit?: string }
export interface Kot {
  id: number; kot_no: string; date: string; table_id: number; table_code: string; table_name: string; waiter_id: number | null; waiter: string | null;
  user_name: string; machine: string; type: string; home_delivery: number; cust_name: string; cust_mobile: string; cust_address: string;
  note: string; cancel_reason: string; status: 'pending' | 'cleared' | 'billed' | 'cancelled'; kitchen_remark: string; cleared_at: string | null; cleared_by: string | null; bill_no: string | null;
  taxable: number; sgst: number; cgst: number; discount: number; round_off: number; total: number; prints: number; modified: number; rev: number;
  qty: number; lines_n: number; created_at: string; lines: KotLine[]; last_bills?: LastBill[];
}
export interface LastBill { no: string; amt: number }
export interface RItem { id: number; name: string; company: string; hsn: string; unit: string; sale_rate: number; mrp: number; gst_rate: number; stock: number; purchase_rate: number | null; details?: string }

export const rest = <T = any>(path: string, method = 'GET', body?: unknown) => api<T>(`/restaurant${path}`, { method, body });
export const r2 = (n: number) => Math.round(n * 100) / 100;
export const f2 = (n: unknown) => Number(n ?? 0).toFixed(2);
/** 15/05/2021, as the restaurant screens show dates. */
export const dmy = (iso: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
export const isoOf = (s: string): string | null => {
  const m = s.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
};
export const hm = (at: string) => (at ?? '').slice(11, 16);
export const fail = (e: unknown) => toast((e as Error).message, true);
/** A lasting name for this terminal, kept in the browser: it goes on every KOT, change and transfer. */
export function machine(): string {
  try {
    let m = localStorage.getItem('rest_machine');
    if (!m) { m = `PC-${Math.random().toString(36).slice(2, 6).toUpperCase()}`; localStorage.setItem('rest_machine', m); }
    return m;
  } catch { return 'PC'; }
}
/** Other restaurant screens (home grid, kitchen) redraw at once after this terminal saved something. */
export const changed = () => document.dispatchEvent(new Event('rest-changed'));

// ------------------------------------------------------------------ small boxes
function bare(cls: string, body: string): Win {
  const w = openWin('', 'small');
  w.el.className = `win marg rest ${cls}`;
  w.el.querySelector('.win-title')?.remove();
  w.setFoot('');
  w.body.innerHTML = body;
  return w;
}
const hot = (s: string) => `<u>${esc(s[0])}</u>${esc(s.slice(1))}`;
/** A row of buttons: ← → Tab move, Enter takes, the first letter picks. Resolves the label, or null on Esc. */
function buttons(w: Win, labels: string[], sel = 0): Promise<string | null> {
  return new Promise((resolve) => {
    const bs = [...w.body.querySelectorAll<HTMLButtonElement>('button[data-b]')];
    let done = false;
    const finish = (v: string | null) => { if (done) return; done = true; w.close(); resolve(v); };
    bs.forEach((b) => b.addEventListener('click', () => finish(b.dataset.b!)));
    bs[sel]?.focus();
    w.onKey = (_e, k) => {
      const i = Math.max(0, bs.indexOf(document.activeElement as HTMLButtonElement));
      if (k === 'Escape') finish(null);
      else if (k === 'Enter' || k === 'Space') finish(labels[i]);
      else if (k === 'ArrowRight' || k === 'Tab' || k === 'ArrowDown') bs[(i + 1) % bs.length].focus();
      else if (k === 'ArrowLeft' || k === 'Shift+Tab' || k === 'ArrowUp') bs[(i - 1 + bs.length) % bs.length].focus();
      else { const n = labels.findIndex((l) => l[0].toUpperCase() === k); if (n >= 0) finish(labels[n]); }
      return true;
    };
    w.onClose = () => finish(null);
  });
}
const btnHtml = (labels: string[]) => labels.map((l) => `<button type="button" data-b="${esc(l)}">${hot(l)}</button>`).join('');

/** The green "Save Changes" box. */
export const greenAsk = (msg: string, labels = ['Yes', 'No'], sel = 0) =>
  buttons(bare('rest-green', `<div class="msg">${esc(msg)}</div><div class="btns">${btnHtml(labels)}</div>`), labels, sel);
/** A titled box with buttons (CHALLAN CA000007 : Pending / Clear / Open KOT). */
export const titleAsk = (title: string, labels: string[], sel = 0) =>
  buttons(bare('rest-box', `<div class="cap">${esc(title)}</div><div class="btns">${btnHtml(labels)}</div>`), labels, sel);
/** The Windows-style alert on a table that already has KOTs. No is focused, as in Marg. */
export async function pendingAlert(count: number, amount: number): Promise<boolean> {
  const w = bare('rest-alert', `<div class="wt">Marg</div><div class="wm"><i>?</i><div>Pending KOT ${count}<br>Value ${f2(amount)}</div></div><div class="btns">${btnHtml(['Yes', 'No'])}</div>`);
  w.body.querySelector('.wt')!.textContent = 'Flow Ledger';
  return (await buttons(w, ['Yes', 'No'], 1)) === 'Yes';
}

export interface PF { name: string; label: string; value?: string; options?: string[]; date?: boolean; num?: boolean; signed?: boolean; area?: boolean; password?: boolean; hint?: string; width?: string }
/** A Marg box of "Label : value" lines. Enter goes to the next line and closes after the last; Esc returns null. */
export function fieldsPop(title: string, fields: PF[], opts: { width?: string; foot?: string; cls?: string; check?: (v: Record<string, string>) => string | void } = {}): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const w = bare(`rest-box rest-fields ${opts.cls ?? ''}`, `<div class="cap">${esc(title)}</div><div class="ff">${fields.map((f) => `<label>${esc(f.label)}</label><i>:</i>${
      f.options ? `<select data-n="${f.name}">${f.options.map((o) => `<option${o === f.value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`
        : f.area ? `<textarea data-n="${f.name}" rows="4">${esc(f.value ?? '')}</textarea>`
          : `<input data-n="${f.name}" value="${esc(f.value ?? '')}" autocomplete="off" ${f.num ? 'inputmode="decimal" class="num"' : ''} ${f.width ? `style="width:${f.width}"` : ''}>`}`).join('')}</div>`);
    if (opts.width) w.el.style.width = opts.width;
    w.setFoot(opts.foot ?? '<span><b>Enter</b>-Next</span><span><b>Esc</b>-Back</span>');
    const els = [...w.body.querySelectorAll<HTMLInputElement>('[data-n]')];
    let done = false;
    const finish = (v: Record<string, string> | null) => { if (done) return; done = true; w.close(); resolve(v); };
    const go = (i: number) => { els[i].focus(); if (els[i].tagName === 'INPUT') els[i].select(); };
    const submit = () => {
      const out: Record<string, string> = {};
      for (const [i, f] of fields.entries()) {
        let v = els[i].value.trim();
        if (f.date) { const d = isoOf(v); if (!d) { toast('Enter the date as DD/MM/YYYY', true); go(i); return; } v = d; }
        if (f.num && !(Number.isFinite(Number(v || 0)) && (f.signed || Number(v || 0) >= 0))) { toast(`${f.label.trim()}: enter a number`, true); go(i); return; }
        out[f.name] = v;
      }
      const bad = opts.check?.(out);
      if (bad) { toast(bad, true); go(0); return; }
      finish(out);
    };
    go(0);
    w.onKey = (e, k) => {
      const i = els.indexOf(e.target as HTMLInputElement), area = fields[i]?.area, sel = fields[i]?.options;
      if (k === 'Escape') { finish(null); return true; }
      if (k === 'F10' || k === 'Ctrl+W' || k === 'End' && !area) { submit(); return true; }
      if (k === 'Enter' || k === 'Tab') { if (i < 0) go(0); else if (i === els.length - 1) submit(); else go(i + 1); return true; }
      if (k === 'ArrowDown' && !area && !sel && i < els.length - 1) { go(i + 1); return true; }
      if (k === 'ArrowUp' && !area && !sel && i > 0) { go(i - 1); return true; }
      return false;
    };
    w.onClose = () => finish(null);
  });
}

// ------------------------------------------------------------------ printing
/** The PRINTING bar. Comes back after each print until Esc, as in Marg. */
export async function printingBar(first: 'Challan' | 'Invoice', make: (what: string) => string | null, printed?: (copies: number) => void) {
  const labels = [first, 'Estm.', 'Bank Letter', 'Packing Slip', 'Cover Note', 'Label', 'Barcode'];
  let sel = 0;
  for (;;) {
    const w = bare('rest-printbar', `<div class="cap">PRINTING<button type="button" class="px esc-clickable" tabindex="-1" title="Close (Esc)">&#10006;</button></div><div class="btns">${btnHtml(labels)}</div>`);
    const what = await buttons(w, labels, sel);
    if (!what) return;
    sel = labels.indexOf(what);
    const html = make(what);
    if (html == null) { await notExist(what); continue; }
    const n = await askCopies();
    if (!n) continue;
    await preview(html, n, printed);
  }
}
/** PRINT-GUI-TH / C O P I E S. F, E, P and O give one copy to save as PDF / file from the print window. */
function askCopies(): Promise<number | null> {
  return new Promise((resolve) => {
    const w = bare('rest-copies', '<div>PRINT-GUI-TH</div><div class="sp">COPIES</div><div class="nums">1,2,3,+,E,P,F</div><small>F2-Format F3-Port</small>');
    w.setFoot('<span><b>1,2,3..</b>-No. of Print</span><span><b>F</b>-File</span><span><b>O</b>-Pdf/Excel/Format</span><span><b>Esc</b>-Back</span>');
    let done = false;
    const finish = (n: number | null) => { if (done) return; done = true; w.close(); resolve(n); };
    w.body.addEventListener('click', () => finish(1));
    w.onKey = (_e, k) => {
      if (k === 'Escape') finish(null);
      else if (/^[1-9]$/.test(k)) finish(Number(k));
      else if (['Enter', 'E', 'P', 'F', 'O'].includes(k)) finish(1);
      return true;
    };
    w.onClose = () => finish(null);
  });
}
export function preview(html: string, copies = 1, printed?: (copies: number) => void): Promise<void> {
  return new Promise((resolve) => {
    const w = openWin('PRINT PREVIEW', 'wide', `<span><b>Enter / Ctrl+P</b> - Print${copies > 1 ? ` (${copies} copies)` : ''}</span><span><b>Esc</b> - Close</span>`);
    w.el.classList.add('marg', 'rest', 'rest-preview');
    w.body.innerHTML = `<div class="paper">${html}</div>`;
    const go = () => { printHtml(html, copies); printed?.(copies); w.close(); };
    w.onKey = (_e, k) => { if (k === 'Enter' || k === 'Ctrl+P') { go(); return true; } if (k === 'Escape') { w.close(); return true; } return false; };
    w.onClose = () => resolve();
  });
}

interface SlipLine { name: string; qty: number; rate: number; amt: number }
export interface Slip {
  title: string; shop: string; address?: string; gstin?: string; table: string; no: string; cust?: string; user?: string; date: string; time: string;
  groups: { head?: string; lines: SlipLine[] }[]; taxable: number; sgst: number; cgst: number; discount?: number; round: number; total: number; terms: string; thanks: string;
}
const TAIL = 'border-top:1px solid #000;';
export function slipHtml(s: Slip): string {
  let n = 0, qty = 0;
  const body = s.groups.map((g) => (g.head ? `<tr><td colspan="5" class="kh">${esc(g.head)}</td></tr>` : '') + g.lines.map((l) => {
    n++; qty = r2(qty + l.qty);
    return `<tr><td>${n}</td><td>${esc(l.name)}</td><td class="n">${l.qty}</td><td class="n">${f2(l.rate)}</td><td class="n">${f2(l.amt)}</td></tr>`;
  }).join('')).join('');
  const tot = (k: string, v: number) => `<tr><td colspan="4" class="n">${k}</td><td class="n">${f2(v)}</td></tr>`;
  return `<div class="rslip"><div class="c">${esc(s.title)}</div><div class="c shop">${esc(s.shop)}</div>
    ${s.address ? `<div class="c sm">${esc(s.address)}</div>` : ''}${s.gstin ? `<div class="c sm">GSTIN : ${esc(s.gstin)}</div>` : ''}
    <table class="hd"><tr><td>${esc(s.table)}</td><td>Bill No. ${esc(s.no)}</td></tr><tr><td>Cus. Name : ${esc(s.cust ?? '')}</td><td>Date : ${esc(s.date)}</td></tr>
      <tr><td>${s.user ? `User : ${esc(s.user)}` : ''}</td><td>Time : ${esc(s.time)}</td></tr></table>
    <table class="it"><thead><tr><th>S.</th><th>Description</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Amt</th></tr></thead><tbody>${body}</tbody></table>
    <table class="tt"><tr><td style="${TAIL}">Item Qty: &nbsp; ${qty}</td><td colspan="3" class="n" style="${TAIL}">SUB TOTAL:</td><td class="n" style="${TAIL}">${f2(s.taxable)}</td></tr>
      ${s.discount ? tot('Discount:', -s.discount) : ''}${tot('SGST Amt:', s.sgst)}${tot('CGST Amt:', s.cgst)}${tot('VAT Amt:', 0)}${tot('Round off:', s.round)}
      <tr class="g"><td colspan="4" class="n">G.TOTAL &nbsp;:-</td><td class="n">${f2(s.total)}</td></tr></table>
    <div class="wd">Rs. ${esc(inWords(s.total))}</div>
    <div class="sm"><b>Terms &amp; Conditions :-</b><br>${esc(s.terms).replace(/\n/g, '<br>')}</div>
    <div class="eo"><span>E.&amp;.O.E</span><span>For "${esc(s.shop)}"</span></div><div class="c th">${esc(s.thanks)}</div></div>`;
}
/** The kitchen's copy: no rates, no amounts. */
export const packingSlip = (shop: string, k: Kot) => `<div class="rslip"><table class="hd nb"><tr><td>${esc(shop)}</td><td>KOT No. ${esc(k.kot_no)}</td></tr>
  <tr><td>${esc(k.table_name)}</td><td>Date : ${dmy(k.date)}</td></tr><tr><td>WAITER : ${esc(k.waiter ?? '')}</td><td>Time : ${hm(k.created_at)}</td></tr></table>
  <table class="it nb"><thead><tr><th>S.</th><th>Description</th><th class="n">Qty</th></tr></thead><tbody>${k.lines.filter((l) => !l.is_deleted)
    .map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.item_name)}</td><td class="n">${f2(l.qty)}</td></tr>`).join('')}</tbody></table>
  ${k.note ? `<div class="wd">NOTE : ${esc(k.note)}</div>` : ''}${k.home_delivery ? `<div class="wd">HOME DELIVERY ${esc([k.cust_name, k.cust_mobile, k.cust_address].filter(Boolean).join(', '))}</div>` : ''}</div>`;
export const kotSlip = (title: string, co: { name: string; address1?: string; gstin?: string }, k: Kot, set: { terms: string; thanks: string }) => slipHtml({
  title, shop: co.name, address: co.address1, gstin: co.gstin, table: k.table_name, no: k.kot_no, cust: k.cust_name, user: k.user_name, date: dmy(k.date), time: hm(k.created_at),
  groups: [{ lines: k.lines.filter((l) => !l.is_deleted).map((l) => ({ name: l.item_name, qty: l.qty, rate: l.rate, amt: l.taxable })) }],
  taxable: k.taxable, sgst: k.sgst, cgst: k.cgst, discount: k.discount, round: k.round_off, total: k.total, terms: set.terms, thanks: set.thanks,
});

// ------------------------------------------------------------------ entry screen shell (KOT ENTRY, KOT ALTERATION, SALE ENTRY)
export interface ERow { item_id?: number; name: string; qty: number; rate: number; gst: number; mrp: number; deleted?: boolean; kot_id?: number; stock?: number }
export const lineCalc = (r: ERow) => { const taxable = r2(r.qty * r.rate), tax = r2(taxable * r.gst / 100); return { taxable, tax, amount: r2(taxable + tax) }; };
export function totalsOf(rows: ERow[], discount = 0) {
  const live = rows.filter((r) => r.item_id && !r.deleted);
  const c = live.map(lineCalc);
  const taxable = r2(c.reduce((s, x) => s + x.taxable, 0)), tax = r2(c.reduce((s, x) => s + x.tax, 0)), cgst = r2(tax / 2);
  const gross = r2(taxable + tax), sub = r2(gross - discount), total = Math.round(sub);
  return { live, taxable, tax, cgst, sgst: r2(tax - cgst), gross, discount, sub, total, round: r2(total - sub),
    mrp: r2(live.reduce((s, r) => s + r.qty * (r.mrp || r.rate), 0)), qty: r2(live.reduce((s, r) => s + r.qty, 0)) };
}
const TOOLS = ['SALE', 'PURC', 'SC', 'PC', 'COPY', 'PASTE', 'SR', 'PR', 'O/S', 'BE', 'CASH', 'VOU', 'HOLD', 'PUSH', 'QRID', 'SAVE'];
export interface Shell {
  w: Win; screen: HTMLElement; side: HTMLElement; tbody: HTMLElement; $: (s: string) => HTMLElement;
  head: (v: { name?: string; no?: string; waiter?: string; date?: string; type?: string }) => void;
  value: (n: number) => void; lastBills: (b: LastBill[]) => void;
}
export function entryShell(title: string, kind: 'kot' | 'sale', noLabel: string): Shell {
  const w = openWin(title, 'full', '');
  w.el.classList.add('marg', 'rest', `rest-${kind}`);
  const screen = h('div', { class: 'marg-screen rest-entry' });
  screen.innerHTML = `<div class="rest-main">
      <div class="rest-head"><label>Name</label><b data-h="name"></b><label>Date</label><b data-h="date"></b>
        <label>${esc(noLabel)}</label><div><b data-h="no"></b><span class="wt">Waiter: <span data-h="waiter"></span></span></div><label>Type</label><b data-h="type"></b></div>
      <div class="rest-rows"><table class="rest-grid"><thead><tr><th>PRODUCT</th><th class="n">QTY</th><th class="n">RATE</th><th class="n">AMOUNT</th></tr></thead><tbody></tbody></table></div>
      <div class="rest-actions"></div>
      <div class="rest-foot"><div class="i1"></div><div class="i2"></div><div class="i3"></div><div class="rest-levies" hidden></div></div>
      <div class="rest-tools">${TOOLS.map((t) => `<span data-t="${t}" class="${t.toLowerCase()}">${t}</span>`).join('')}</div>
      <div class="rest-value"><div><small class="qt"></small><i>${kind === 'kot' ? 'KOT' : 'SALE'}</i></div><div class="amt">${kind === 'kot' ? 'Challan' : 'Invoice'} Value<b class="val">0.00</b></div></div>
      <div class="rest-last">Last Bills :</div>
    </div><aside class="rest-side"><div class="cap">LOAD CUSTOMER SALES</div><div class="sb"></div></aside>`;
  screen.prepend(margBar(title));
  w.body.append(screen);
  const $ = (s: string) => screen.querySelector(s) as HTMLElement;
  return {
    w, screen, side: $('.rest-side'), tbody: $('tbody'), $,
    head: (v) => { for (const [k, x] of Object.entries(v)) $(`[data-h=${k}]`).textContent = x ?? ''; },
    value: (n) => { $('.val').textContent = f2(n); },
    lastBills: (b) => { $('.rest-last').textContent = `Last Bills : ${b.map((x) => `TABLE NO.:${x.no}:${f2(x.amt)} |`).join(' ')}`; },
  };
}
/** The three panels under the grid. `extra` replaces the middle one's first lines while a line is being modified. */
export function paintFoot(s: Shell, rows: ERow[], cur: ERow | undefined, discount: number, opt: { balance?: number; extra?: string; discInput?: boolean } = {}) {
  const t = totalsOf(rows, discount), kv = (k: string, v: string) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`;
  s.$('.i1').innerHTML = `<div><span>Item &nbsp;:</span> <b class="gr">${esc(cur?.item_id ? cur.name : '')}</b></div><div><span>BarCod:</span></div><div><span>Chall.:</span> <span class="dt">Date :</span></div>
    <div class="cal">Cal:2,${t.live.length + 1},Qt:${t.qty}(${t.live.length})</div>`;
  s.$('.i2').innerHTML = opt.extra ?? (kv('MRP Value :', f2(t.mrp)) + kv('Amount :', f2(t.gross)) + kv('SGST :', f2(t.sgst)) + kv('CGST :', f2(t.cgst)) + kv('Balance :', String(opt.balance ?? t.total)));
  const z = '<div class="kv"><span>&nbsp;</span><b>0.00</b></div>';
  s.$('.i3').innerHTML = kv('VALUE OF GOODS :', f2(t.taxable)) + (opt.discInput
    ? `<div class="kv"><span>DISC. <input class="disc" value="${f2(discount)}" inputmode="decimal" autocomplete="off"></span><b>:</b></div>` : kv('DISCOUNT :', f2(discount))) + kv('GST% :', f2(t.tax)) + z + z + z;
  return t;
}
export function paintLevies(s: Shell, v: { total: number; received: number; old?: number } | null) {
  const el = s.$('.rest-levies');
  el.hidden = !v;
  if (!v) return;
  const diff = v.old == null ? 0 : r2(v.total - v.old), row = (k: string, n: number, c = '') => `<div class="kv ${c}"><span>${k}</span><b>${f2(n)}</b></div>`;
  el.innerHTML = `<div class="cap">BILL LEVIES</div>${v.old == null ? '' : `<div class="kv old"><span>OLD BILL AMT.:</span><b>${f2(v.old)}</b><em>(${f2(diff)})</em></div>`}
    ${row('BILL TOTAL :', v.total)}${row('CASH RECEIVED:', v.received, 'gr')}${row('BALANCE :', r2(v.total - v.received))}`;
}
/** Shows the DISC. box in the right panel; resolves the amount, or null on Esc. */
export function askDiscount(s: Shell, rows: ERow[], discount: number): Promise<number | null> {
  return new Promise((resolve) => {
    const prev = s.w.onKey, prevEsc = s.w.beforeEsc;
    paintFoot(s, rows, undefined, discount, { discInput: true });
    const inp = s.$('.disc') as HTMLInputElement;
    inp.focus(); inp.select();
    const finish = (v: number | null) => { s.w.onKey = prev; s.w.beforeEsc = prevEsc; resolve(v); };
    s.w.beforeEsc = undefined;
    s.w.onKey = (_e, k) => {
      if (k === 'Escape') { finish(null); return true; }
      if (k === 'Enter' || k === 'Tab' || k === 'End' || k === 'F10') {
        const n = r2(Number(inp.value || 0));
        if (!(n >= 0) || n > totalsOf(rows).gross) { toast('Discount must be from 0 to the bill amount', true); inp.select(); return true; }
        finish(n);
        return true;
      }
      return false;
    };
  });
}
export const askWaiterFoot = '<span><b>F2</b>-New</span><span><b>F7</b>-Clear Filter</span><span><b>?</b>-Search</span><span><b>Tab</b>-Multiple Select</span>';
export { margPop };
