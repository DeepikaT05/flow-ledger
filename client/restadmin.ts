// Restaurant masters (tables, waiters), Control Room settings, reports, dispatch and the full CSV backup.
import { esc, h, openWin, toast, today, fyStart } from './ui.ts';
import { margBar, margConfirm, popList } from './margui.ts';
import { can, token } from './session.ts';
import { rest, r2, f2, dmy, hm, fail, machine, changed, fieldsPop, titleAsk, type RTable, type Waiter } from './restcommon.ts';
import { kotView, newWaiter } from './restkot.ts';
import { saveBlob, setCsv } from './restcsv.ts';

// ------------------------------------------------------------------ table master
export async function addTables(): Promise<void> {
  const v = await fieldsPop('ADD TABLE', [{ name: 'count', label: 'No. of Tables', value: '1', num: true, width: '80px' }, { name: 'name', label: 'Name (blank=next no.)', width: '280px' }], { width: '620px' });
  if (!v) return;
  await rest('/tables', 'POST', v.name ? { name: v.name } : { count: Number(v.count) || 1 });
  changed();
}
export async function tableMaster(): Promise<void> {
  const load = () => rest<RTable[]>('/tables');
  await popList<RTable>({
    title: 'TABLE MASTER', rows: await load(), search: (t) => `${t.code} ${t.name}`, width: '940px',
    cols: [{ title: 'CODE', get: (t) => t.code, width: '14%' }, { title: 'NAME', get: (t) => t.name, width: '32%' }, { title: 'EXTRA %', get: (t) => t.charge_pct || '-', num: true, width: '12%' }, { title: 'KOT', get: (t) => t.kots || '-', num: true, width: '10%' }, { title: 'AMOUNT', get: (t) => f2(t.amount), num: true, width: '16%' }, { title: 'STATUS', get: (t) => (t.active ? 'OPEN' : 'REMOVED'), width: '16%' }],
    rowCls: (t) => (t.active ? '' : 'due'),
    foot: '<span><b>F2</b>-New</span><span><b>F3</b>-Modify</span><span><b>Del</b>-Remove</span><span><b>F6</b>-Bring Back</span><span><b>Esc</b>-Exit</span>',
    onKey: (k, t, pop) => {
      const again = async () => { pop.setRows(await load()); changed(); };
      if (k === 'F2') { addTables().then(again).catch(fail); return true; }
      if ((k === 'F3' || k === 'Enter') && t) {
        fieldsPop('MODIFY TABLE', [{ name: 'code', label: 'Code', value: t.code, width: '90px' }, { name: 'name', label: 'Name', value: t.name, width: '300px' }, { name: 'charge_pct', label: 'Extra Charge %', value: String(t.charge_pct || 0), num: true, signed: true, width: '90px' }],
          { width: '520px', foot: '<span>Extra Charge : + adds on every rate of this table, - gives less</span><span><b>Enter</b>-Next</span>' })
          .then(async (v) => { if (v) { await rest(`/tables/${t.id}`, 'PUT', v); await again(); } }).catch(fail);
        return true;
      }
      if (k === 'Delete' && t) {
        margConfirm(`Remove ${t.name} ?`, false).then(async (y) => { if (y) { const r = await rest<{ hidden?: boolean }>(`/tables/${t.id}`, 'DELETE'); toast(r.hidden ? `${t.name} removed from the screen; its old bills stay` : `${t.name} removed`); await again(); } }).catch(fail);
        return true;
      }
      if (k === 'F6' && t) { rest(`/tables/${t.id}`, 'PUT', { active: true }).then(again).catch(fail); return true; }
      return false;
    },
  });
}
export async function waiterMaster(): Promise<void> {
  const load = () => rest<Waiter[]>('/waiters');
  await popList<Waiter>({
    title: 'WAITER MASTER', rows: await load(), search: (w) => w.name, width: '560px', cols: [{ title: 'NAME', get: (w) => w.name, width: '70%' }, { title: 'COMMISSION %', get: (w) => (w.commission ? f2(w.commission) : '-'), num: true, width: '30%' }],
    foot: '<span><b>F2</b>-New</span><span><b>F3</b>-Modify</span><span><b>F6</b>-Merge</span><span><b>Del</b>-Delete</span><span><b>Esc</b>-Exit</span>',
    onKey: (k, w, pop) => {
      const again = async () => pop.setRows(await load());
      if (k === 'F2') { newWaiter().then(again).catch(fail); return true; }
      if ((k === 'F3' || k === 'Enter') && w) { newWaiter(w).then(again).catch(fail); return true; }
      if (k === 'F6' && w) { mergeWaiter(w).then(again).catch(fail); return true; }
      if (k === 'Delete' && w) { margConfirm(`Delete ${w.name} ?`, false).then(async (y) => { if (y) { await rest(`/waiters/${w.id}`, 'DELETE'); await again(); } }).catch(fail); return true; }
      return false;
    },
  });
}

/** Merge Accounts Masters → Waiter: all KOTs and bills of one waiter go to another. */
async function mergeWaiter(w: Waiter): Promise<void> {
  const to = await popList<Waiter>({ title: `MERGE ${w.name} WITH`, rows: (await rest<Waiter[]>('/waiters')).filter((x) => x.id !== w.id), search: (x) => x.name, width: '480px', cols: [{ title: 'NAME', get: (x) => x.name }], foot: '<span><b>Enter</b>-Select</span><span><b>Esc</b>-Exit</span>' });
  if (!to || !(await margConfirm(`Move all KOTs and bills of ${w.name} to ${to.name} and remove ${w.name} ?`, false))) return;
  const r = await rest<{ kots: number; bills: number }>(`/waiters/${w.id}/merge`, 'POST', { to: to.id });
  toast(`${r.kots} KOTs and ${r.bills} bills moved to ${to.name}`);
}

// ------------------------------------------------------------------ Control Room
interface Log { id: number; name: string; old_val: string; new_val: string; user_name: string; machine: string; at: string }
type Settings = Record<string, string>;
const SETS: { name: string; label: string; opts?: string[]; group: string }[] = [
  { group: 'TOUCH BILLING', name: 'touch_billing', label: 'Touch/Mouse Click item billing, Show screen Y-Item', opts: ['N', 'Y'] },
  { group: 'TOUCH BILLING', name: 'touch_items', label: 'No. of Items in Screen 1-40 ( 5*8) 2-18 (3*6)', opts: ['1', '2'] },
  { group: 'TOUCH BILLING', name: 'virtual_keyboard', label: 'Touch : Virtual Keyboard on screen', opts: ['N', 'Y'] },
  { group: 'KOT & BILL', name: 'ask_waiter', label: 'Ask Waiter in KOT', opts: ['Y', 'N'] },
  { group: 'KOT & BILL', name: 'load_kots', label: 'Load Pending Challans in Bill  A-Automatic  S-Selection', opts: ['A', 'S'] },
  { group: 'KOT & BILL', name: 'kot_required', label: 'Bills Not Allowed Without Challan/Kot', opts: ['N', 'Y'] },
  { group: 'QR MENU', name: 'qr_welcome', label: 'Welcome line on the QR menu' },
  { group: 'BILL & KOT FORMAT', name: 'terms', label: 'Invoice Terms & Conditions' },
  { group: 'BILL & KOT FORMAT', name: 'thanks', label: 'Last line of bill (Thanks)' },
  { group: 'TABLES', name: 'table_prefix', label: 'Name for new tables' },
];
const CHANGE = ['A NO CHANGE', 'B ALL UNFEEDED', 'C ALL RE-GENERATE', 'D TOP 25 ITEMS', 'E TOP 25 ITEMS GROUP', 'F ALL ITEMS & GROUP'];
export async function controlRoom(): Promise<void> {
  const rows = [
    { k: 'A', t: 'TOUCH BILLING', d: 'Touch/Mouse Click item billing, items in screen, Change Touch, Virtual Keyboard' },
    { k: 'B', t: 'BILL & KOT FORMAT', d: 'Invoice Terms & Conditions, last line of bill' },
    { k: 'C', t: 'GENERAL & A/C', d: 'Company name, address, GSTIN and accounts' },
    { k: 'D', t: 'TABLES', d: 'Table Master, name for new tables' },
    { k: 'E', t: 'WAITERS', d: 'Waiter Master' },
    { k: 'F', t: 'CHANGE TOUCH', d: 'Arrange the touch item buttons again' },
    { k: 'G', t: 'FULL BACKUP (CSV)', d: 'One ZIP with a CSV of every table' },
    { k: 'H', t: 'KOT & BILL', d: 'Ask Waiter, Load Pending Challans (Automatic / Selection), Bills Not Allowed Without Kot' },
    { k: 'I', t: 'QR MENU', d: 'Welcome line. Who may order from the QR menu is set by SuperAdmin' },
  ];
  for (;;) {
    const r = await popList({ title: 'CONTROL ROOM', rows, search: (x) => `${x.t} ${x.d}`, findLabel: 'Search ? >>', width: '760px', showHeader: false, cols: [{ title: '', get: (x) => x.k, width: '8%' }, { title: '', get: (x) => x.t, width: '92%' }], detail: (x) => (x ? `<div style="grid-column:1/-1"><b>${esc(x.d)}</b></div>` : ''), foot: '<span><b>Enter</b>-Open</span><span><b>?</b>-Search (TOUCH)</span><span><b>Esc</b>-Exit</span>' });
    if (!r) return;
    try {
      if (['A', 'B', 'H', 'I'].includes(r.k)) await settingsScreen(r.t);
      if (r.k === 'C') await (await import('./masters.ts')).companyForm();
      if (r.k === 'D') await tableMaster();
      if (r.k === 'E') await waiterMaster();
      if (r.k === 'F') await changeTouch();
      if (r.k === 'G') await fullBackup();
    } catch (e) { fail(e); }
  }
}
export async function changeTouch(): Promise<void> {
  const v = await fieldsPop('CHANGE TOUCH', [{ name: 'm', label: 'Change Touch', options: CHANGE, value: CHANGE[0] }], { width: '520px' });
  if (!v || v.m[0] === 'A') return;
  await rest('/settings', 'PUT', { change_touch: v.m[0], machine: machine() });
  toast('Touch screen items changed');
}
async function settingsScreen(group: string): Promise<void> {
  let { settings, log } = await rest<{ settings: Settings; log: Log[] }>('/settings');
  const list = SETS.filter((s) => s.group === group || (group === 'BILL & KOT FORMAT' && s.group === 'TABLES'));
  const w = openWin(group, 'full', '<span><b>Enter</b>-Next</span><span><b>Y/N</b>-Change</span><span><b>End/F10</b>-Save</span><span><b>Esc</b>-Exit</span>');
  w.el.classList.add('marg', 'rest', 'rest-cr');
  const scr = h('div', { class: 'marg-screen' });
  const closed = new Promise<void>((r) => { w.onClose = () => r(); });
  scr.append(margBar(group));
  scr.append(h('div', { class: 'cr-rows' }, `<div class="ex">EXACT MATCH---------------------------------&gt;</div>${list.map((s, i) => `<div class="cr"><span>${i + 1}</span><label>${esc(s.label)}</label><i></i>${
    s.opts ? `<select data-n="${s.name}">${s.opts.map((o) => `<option${o === settings[s.name] ? ' selected' : ''}>${o}</option>`).join('')}</select>` : s.name === 'terms' ? `<textarea data-n="${s.name}" rows="3">${esc(settings[s.name])}</textarea>` : `<input data-n="${s.name}" value="${esc(settings[s.name])}">`}</div>`).join('')}<div class="cr-btn"><button type="button">Save (End)</button></div>`));
  const logBox = h('div', { class: 'cr-log' });
  scr.append(logBox);
  w.body.append(scr);
  const els = [...scr.querySelectorAll<HTMLInputElement>('[data-n]')];
  let cur = els[0].dataset.n!;
  const label = (n: string) => SETS.find((s) => s.name === n)?.label ?? (({ touch_layout: 'Change Touch', touch_group: 'Touch : Group buttons first' } as Record<string, string>)[n] ?? n);
  const shown = () => log.filter((l) => l.name === cur || (group === 'TOUCH BILLING' && (l.name === 'touch_layout' || l.name === 'touch_group')));
  const drawLog = () => {
    logBox.innerHTML = `<table><thead><tr><th>CHANGE ON DATE</th><th>DAYS</th><th>OLD VALUE TO NEW VALUE</th><th>SETTING</th><th>USER</th><th>COMPUTER NAME</th></tr></thead><tbody>${shown().map((l) => `<tr><td>${dmy(l.at)} ${esc(l.at.slice(11))}</td><td>${Math.max(0, Math.round((Date.parse(today()) - Date.parse(l.at.slice(0, 10))) / 864e5))}</td>
      <td>${esc(l.old_val.slice(0, 40))} to ${esc(l.new_val.slice(0, 40))}</td><td>${esc(label(l.name).slice(0, 34))}</td><td>${esc(l.user_name)}</td><td>${esc(l.machine)}</td></tr>`).join('')}</tbody></table>`;
  };
  const val = () => Object.fromEntries(els.map((e) => [e.dataset.n!, e.value.trim()]));
  const dirty = () => Object.entries(val()).some(([k, v]) => v !== (settings[k] ?? '').trim());
  let busy = false;
  const save = async () => {
    if (busy) return;
    busy = true;
    try {
      const turnedOn = val().touch_billing === 'Y' && settings.touch_billing !== 'Y';
      await rest('/settings', 'PUT', { settings: val(), machine: machine() });
      ({ settings, log } = await rest('/settings'));
      drawLog(); changed(); toast('Settings saved');
      if (turnedOn) { await changeTouch(); ({ log } = await rest('/settings')); drawLog(); }
      els[0].focus();
    } catch (e) { fail(e); } finally { busy = false; }
  };
  els.forEach((e) => e.addEventListener('focus', () => { cur = e.dataset.n!; drawLog(); }));
  scr.querySelector('.cr-btn button')!.addEventListener('click', save);
  setCsv(w.el, () => ({ screen: `${group} CHANGE LOG`, headers: ['CHANGE ON DATE', 'TIME', 'SETTING', 'OLD VALUE', 'NEW VALUE', 'USER', 'COMPUTER NAME'], rows: shown().map((l) => [l.at.slice(0, 10), l.at.slice(11), label(l.name), l.old_val, l.new_val, l.user_name, l.machine]) }));
  w.beforeEsc = async () => !dirty() || margConfirm('Exit W/o Save');
  w.onKey = (e, k) => {
    const i = els.indexOf(e.target as HTMLInputElement);
    if (k === 'F10' || k === 'Ctrl+W' || (k === 'End' && els[i]?.tagName !== 'TEXTAREA')) { save(); return true; }
    if ((k === 'Enter' && els[i]?.tagName !== 'TEXTAREA') || k === 'Tab') { if (i === els.length - 1 && k === 'Enter') save(); else els[(i + 1) % els.length].focus(); return true; }
    return false;
  };
  drawLog();
  els[0].focus();
  return closed;
}
/** Activations → Activate Touch Billing / Virtual Keyboard: one tap turns it on or off. */
export async function toggle(name: 'touch_billing' | 'virtual_keyboard'): Promise<void> {
  const { settings } = await rest<{ settings: Settings }>('/settings'), next = settings[name] === 'Y' ? 'N' : 'Y';
  await rest('/settings', 'PUT', { settings: { [name]: next }, machine: machine() });
  toast(`${name === 'touch_billing' ? 'Touch Billing' : 'Virtual Keyboard'} ${next === 'Y' ? 'activated' : 'closed'}`);
  changed();
}
export async function fullBackup(): Promise<void> {
  if (!can('masters.company')) { toast('Full Backup is for the company admin', true); return; }
  const res = await fetch('/api/restaurant/backup', { headers: { Authorization: `Bearer ${token()}` } });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Backup failed');
  saveBlob(await res.blob(), decodeURIComponent(res.headers.get('X-File-Name') ?? 'backup.zip'));
}

// ------------------------------------------------------------------ reports
type R = Record<string, any>;
interface RCol { t: string; k: string; num?: boolean; int?: boolean; date?: boolean; time?: boolean }
const N = (t: string, k: string): RCol => ({ t, k, num: true }), I = (t: string, k: string): RCol => ({ t, k, num: true, int: true }), T = (t: string, k: string): RCol => ({ t, k }), D = (t: string, k: string): RCol => ({ t, k, date: true }), H = (t: string, k: string): RCol => ({ t, k, time: true });
const SALES = [I('BILLS', 'bills'), N('TAXABLE', 'taxable'), N('TAX', 'tax'), N('NET SALE', 'net')];
const KOT_COLS = [T('KOT', 'kot_no'), D('DATE', 'date'), H('TIME', 'created_at'), T('TABLE', 'table_name'), T('WAITER', 'waiter'), T('USER', 'user_name'), T('STATUS', 'status'), T('BILL NO', 'bill_no'), N('TAXABLE', 'taxable'), N('SGST', 'sgst'), N('CGST', 'cgst'), N('AMOUNT', 'total')];
const REPORTS: Record<string, { title: string; cols: RCol[]; open?: (r: R, rows: R[]) => Promise<void>; dates?: false }> = {
  'waiter-sales': { title: 'WAITER WISE SALE', cols: [T('WAITER', 'waiter'), ...SALES, N('COMM %', 'comm_pct'), N('COMMISSION', 'commission')] },
  'waiter-collection': { title: 'WAITER COLLECTION', cols: [T('WAITER', 'waiter'), T('MODE OF PAYMENT', 'mode'), I('BILLS', 'bills'), N('AMOUNT', 'amount')] },
  'waiter-bills': { title: 'WAITER BILL WISE COLLECTION', cols: [T('WAITER', 'waiter'), T('BILL NO', 'no'), D('DATE', 'date'), H('TIME', 'created_at'), T('TABLE', 'table_name'), N('BILL AMT', 'net'), N('RECEIVED', 'received'), N('PENDING', 'balance')], open: async (r) => (await import('./restbill.ts')).reprintBill(r.id) },
  'waiter-category': { title: 'WAITER GROUP WISE SALE', cols: [T('WAITER', 'waiter'), T('GROUP', 'category'), N('QTY', 'qty'), N('SALE', 'sale'), N('RETURN', 'ret'), N('NET SALE', 'net')] },
  'waiter-returns': { title: 'WAITER SALE RETURN', cols: [T('WAITER', 'waiter'), T('NO.', 'no'), D('DATE', 'date'), T('PARTY', 'party'), N('TAXABLE', 'taxable'), N('TAX', 'tax'), N('AMOUNT', 'net')] },
  'waiter-profit': { title: 'WAITER GROSS PROFIT', cols: [T('WAITER', 'waiter'), I('BILLS', 'bills'), N('SALE', 'sale'), N('COST', 'cost'), N('PROFIT', 'profit'), N('PROFIT %', 'pct')] },
  'qr-orders': { title: 'QR ORDER REGISTER', cols: [D('DATE', 'created_at'), H('TIME', 'created_at'), T('TYPE', 'kind'), T('TABLE', 'table_name'), T('CUSTOMER', 'cust_name'), T('MOBILE', 'cust_mobile'), T('NOTE', 'note'), T('STATUS', 'status'), T('REMARK', 'reason'), T('BY', 'handled_by'), T('KOT', 'kot_no'), N('AMOUNT', 'total')], open: async (r) => { if (r.kot_id) await kotView([r.kot_id], 0); else toast('No KOT was made from this order'); } },
  'table-sales': { title: 'TABLE WISE SALE', cols: [T('CODE', 'code'), T('TABLE', 'name'), ...SALES] },
  'kot-register': { title: 'KOT REGISTER', cols: KOT_COLS, open: (r, rows) => kotView(rows.map((x) => x.id), rows.indexOf(r)) },
  'kitchen-pending': { title: 'KITCHEN PENDING LIST', cols: [...KOT_COLS.filter((c) => c.k !== 'bill_no' && c.k !== 'status')], open: (r, rows) => kotView(rows.map((x) => x.id), rows.indexOf(r)), dates: false },
  amendments: { title: 'KOT AMENDMENTS', cols: [D('DATE', 'at'), H('TIME', 'at'), T('KOT', 'kot_no'), T('TABLE', 'table_name'), T('ACTION', 'action'), T('REMARK', 'reason'), T('USER', 'user_name'), T('COMPUTER', 'machine'), N('DIFFERENCE', 'diff_amount')], open: (r) => kotView([r.kot_id], 0) },
  transfers: { title: 'KOT TRANSFER REGISTER', cols: [D('DATE', 'at'), H('TIME', 'at'), T('FROM', 'from_table'), T('TO', 'to_table'), T('KOT NO.', 'kot_nos'), T('USER', 'user_name'), T('COMPUTER', 'machine'), N('AMOUNT', 'amount')] },
  'bill-audit': { title: 'BILL AUDIT', cols: [T('BILL NO', 'no'), D('DATE', 'date'), H('TIME', 'created_at'), T('PARTY', 'party'), T('WAITER', 'waiter'), T('REMARK', 'bill_remark'), T('USER', 'user_name'), N('TAXABLE', 'taxable'), N('TAX', 'tax'), N('BILL AMT', 'net'), N('RECEIVED', 'received'), N('BALANCE', 'balance')], open: async (r) => (await import('./restbill.ts')).reprintBill(r.id) },
};
export async function report(name: string): Promise<void> {
  const def = REPORTS[name];
  let from = ['bill-audit', 'kot-register', 'qr-orders'].includes(name) ? today() : fyStart(), to = today(), show = 'ALL';
  const ask = async () => {
    if (def.dates === false) return true;
    const v = await fieldsPop(def.title, [{ name: 'from', label: 'FROM DATE', value: dmy(from), date: true }, { name: 'to', label: 'TO DATE', value: dmy(to), date: true }, ...(name === 'bill-audit' ? [{ name: 'show', label: 'SHOW BILLS', options: ['ALL', 'URGENT', 'IMPORTANT', 'BY HAND', 'NOT PAID'], value: show }] : [])],
      { width: '420px', check: (x) => (x.from > x.to ? 'FROM DATE is after TO DATE' : undefined) });
    if (!v) return false;
    from = v.from; to = v.to; show = v.show ?? 'ALL';
    return true;
  };
  if (!(await ask())) return;
  const load = async () => {
    const r = (await rest<R[]>(`/reports/${name}${def.dates === false ? '' : `?from=${from}&to=${to}`}`)).map((x) => (name === 'bill-audit' || name === 'waiter-bills' ? { ...x, balance: r2(Math.max(0, x.net - x.received)) } : x)) as R[];
    return show === 'ALL' ? r : show === 'NOT PAID' ? r.filter((x) => x.balance > 0) : r.filter((x) => String(x.bill_remark ?? '').toUpperCase().includes(show));
  };
  await tableWin(def.title, def.cols, load, {
    sub: () => (def.dates === false ? '' : `${dmy(from)} - ${dmy(to)}${show === 'ALL' ? '' : ` : ${show}`}`), open: def.open, period: def.dates === false ? undefined : ask,
  });
}
/** A report screen: arrows, find, totals, Enter opens the document, F2 period, F10 print. */
async function tableWin(title: string, cols: RCol[], load: () => Promise<R[]>, o: { sub: () => string; open?: (r: R, rows: R[]) => Promise<void>; period?: () => Promise<boolean>; rowCls?: (r: R) => string; keys?: string; onKey?: (k: string, r: R | undefined, again: () => Promise<void>) => boolean }) {
  let all = await load(), view = all, cur = 0;
  const w = openWin(title, 'full', `${o.open ? '<span><b>Enter</b>-Open</span>' : ''}${o.period ? '<span><b>F2</b>-Period</span>' : ''}${o.keys ?? ''}<span><b>F5</b>-Refresh</span><span><b>F10</b>-Print</span><span><b>Ctrl+E</b>-Csv</span><span><b>Esc</b>-Exit</span>`);
  w.el.classList.add('marg', 'rest', 'rest-report');
  const closed = new Promise<void>((r) => { w.onClose = () => r(); });
  const scr = h('div', { class: 'marg-screen' });
  scr.innerHTML = '<div class="rp-sub"></div><div class="rp-rows"><table></table></div><div class="marg-find"><span>Find ? &gt;&gt;</span><span class="brk">[</span><input autocomplete="off"><span class="brk">]</span><span class="extra"></span></div>';
  scr.prepend(margBar(title));
  w.body.append(scr);
  const $ = (q: string) => scr.querySelector(q) as HTMLElement, find = $('input') as HTMLInputElement;
  const txt = (c: RCol, r: R) => { const v = r[c.k]; return v == null ? '' : c.date ? dmy(String(v)) : c.time ? hm(String(v)) : c.int ? String(v) : c.num ? f2(v) : String(v).toUpperCase(); };
  const raw = (c: RCol, r: R) => { const v = r[c.k]; return v == null ? '' : c.date ? String(v).slice(0, 10) : c.time ? hm(String(v)) : c.num ? (c.int ? v : r2(v)) : v; };
  const sum = (c: RCol) => (c.num ? (c.int ? String(view.reduce((s, r) => s + Number(r[c.k] ?? 0), 0)) : f2(r2(view.filter((r) => r.status !== 'cancelled').reduce((s, r) => s + Number(r[c.k] ?? 0), 0)))) : '');
  const draw = () => {
    const q = find.value.trim().toLowerCase();
    view = !q ? all : all.filter((r) => cols.some((c) => txt(c, r).toLowerCase().includes(q)));
    cur = Math.max(0, Math.min(cur, view.length - 1));
    $('.rp-sub').textContent = o.sub();
    $('table').innerHTML = `<thead><tr>${cols.map((c) => `<th class="${c.num ? 'n' : ''}">${esc(c.t)}</th>`).join('')}</tr></thead><tbody>${view.map((r, i) => `<tr data-i="${i}" class="${i === cur ? 'sel ' : ''}${r.status === 'cancelled' ? 'due ' : ''}${o.rowCls?.(r) ?? ''}">${cols.map((c) => `<td class="${c.num ? 'n' : ''}">${esc(txt(c, r))}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr>${cols.map((c, i) => `<td class="${c.num ? 'n' : ''}">${i === 0 ? `TOTAL (${view.length})` : sum(c)}</td>`).join('')}</tr></tfoot>`;
    $('tr.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const again = async () => { all = await load(); draw(); };
  const open = () => { if (o.open && view[cur]) o.open(view[cur], view).then(again).catch(fail); };
  $('table').addEventListener('click', (e) => { const tr = (e.target as HTMLElement).closest('tr[data-i]') as HTMLElement | null; if (!tr) return; const same = cur === Number(tr.dataset.i); cur = Number(tr.dataset.i); draw(); if (same) open(); });
  find.addEventListener('input', () => { cur = 0; draw(); });
  setCsv(w.el, () => ({ screen: title, headers: cols.map((c) => c.t), rows: view.map((r) => cols.map((c) => raw(c, r))) }));
  w.onKey = (_e, k) => {
    const mv: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 15, PageUp: -15 };
    if (k in mv) { cur += mv[k]; draw(); return true; }
    if (o.onKey?.(k, view[cur], again)) return true;
    if (k === 'Enter') { open(); return true; }
    if (k === 'F5') { again().catch(fail); return true; }
    if (k === 'F2' && o.period) { o.period().then((y) => (y ? again() : undefined)).catch(fail); return true; }
    if (k === 'F10' || k === 'Ctrl+P') {
      import('./billing.ts').then((m) => m.printHtml(`<h3>${esc(title)} ${esc(o.sub())}</h3><table border="1" cellspacing="0" cellpadding="3" style="border-collapse:collapse;font-size:12px;width:100%">${$('table').innerHTML}</table>`, 1)).catch(fail);
      return true;
    }
    return false;
  };
  draw();
  find.focus();
  return closed;
}

// ------------------------------------------------------------------ dispatch (home delivery)
const ST: Record<string, string> = { pending: 'PENDING', out: 'OUT FOR DELIVERY', delivered: 'DELIVERED' };
export async function dispatch(): Promise<void> {
  const set = async (r: R | undefined, again: () => Promise<void>) => {
    if (!r) return;
    const a = await titleAsk(`${r.kind} ${r.no}`, ['Pending', 'Out for Delivery', 'Delivered'], { pending: 1, out: 2, delivered: 2 }[r.delivery_status as string] ?? 1);
    if (!a) return;
    const status = a === 'Pending' ? 'pending' : a === 'Delivered' ? 'delivered' : 'out';
    let person = String(r.delivery_person ?? '');
    if (status !== 'pending') { const v = await fieldsPop('DELIVERY PERSON', [{ name: 'p', label: 'Name', value: person, width: '260px' }], { width: '420px' }); if (!v) return; person = v.p; }
    await rest('/dispatch', 'POST', { kind: r.kind, id: r.id, status, person });
    await again();
  };
  await tableWin('DISPATCH MANAGEMENT', [T('TYPE', 'kind'), T('NO.', 'no'), D('DATE', 'date'), H('TIME', 'created_at'), T('CUSTOMER', 'cust_name'), T('MOBILE', 'cust_mobile'), T('ADDRESS', 'cust_address'), N('AMOUNT', 'amount'), T('DELIVERY PERSON', 'delivery_person'), T('STATUS', 'st')],
    async () => (await rest<R[]>('/reports/dispatch')).map((r) => ({ ...r, st: ST[r.delivery_status] ?? 'PENDING' })),
    { sub: () => 'HOME DELIVERY : pink = pending, yellow = out for delivery, green = delivered', rowCls: (r) => `ds-${r.delivery_status || 'pending'}`, keys: '<span><b>Enter</b>-Change Status</span>', onKey: (k, r, again) => { if (k === 'Enter') { set(r, again).catch(fail); return true; } return false; }, open: undefined });
}
