// Restaurant home screen (table grid) and the switch that turns the whole module on. Nothing here
// runs, and no style is loaded, unless the open company was created as a restaurant.
import { esc, h, toast, winCount } from './ui.ts';
import { notExist } from './margui.ts';
import type { MenuEntry, MenuItem } from './menu.ts';
import { can } from './session.ts';
import { rest, fail, fieldsPop, type RTable } from './restcommon.ts';
import { csvOn, exportTop } from './restcsv.ts';

interface Co { name: string; address1?: string; gstin?: string; fy_start?: string; is_restaurant?: number }
interface GridData { qr: { new: number } | null; tables: RTable[]; needs_setup: boolean; prefix: string; touch: boolean; keyboard: boolean }
let qrNew = 0;
let co: Co | null = null, data: GridData | null = null, sel = 0, inGrid = true, timer = 0, last = '', opening = false, asked = false;
let runner: (action: string, label?: string) => void = () => undefined;

export const restaurantOn = () => !!co;
export const company = (): Co => co ?? { name: '' };

const HELP: Record<string, string> = {
  DISPATCH: "Dispatch Management option helps the user to track the status of the customer's order or the generated bill i.e. at which stage the delivery of the order has been completed along with the color indication.",
  'GOOGLE MAP': 'Analysis your Sales on Google Map', 'LIVE CREDIT LIMIT': 'Know your bed debits',
};
const ROW1: [string, string][] = [['BILL CONVERSION', 'rest:bill'], ['KOT TRANSFER', 'rest:transfer'], ['KOT PENDING', 'rest:kitchen'], ['KOT MODIFY', 'rest:modify'], ['QR ORDERS', 'rest:qr']];
const ROW2: [string, string][] = [['ORDER CRM', 'rest:kot-register'], ['DISPATCH', 'rest:dispatch'], ['ANALYSIS', 'report.mis'], ['GOOGLE MAP', 'rest:map'], ['LIVE CREDIT LIMIT', 'report.credit_limits'], ['AUDIT TRAIL', 'rest:amendments'], ['UPDATE', 'rest:update']];

/** Called with the open company every time the main screen refreshes. True when the mode changed. */
export function useCompany(c: Co, run: typeof runner): boolean {
  runner = run;
  const was = !!co, on = !!c.is_restaurant, other = co?.name !== c.name;
  co = on ? c : null;
  if (!on) { if (was) stop(); return was; }
  if (!was) start();
  if (other || !was) { data = null; last = ''; qrNew = 0; sel = 0; inGrid = true; asked = false; const g = document.getElementById('rest-home'); if (g) g.querySelector('.tiles')!.innerHTML = ''; }
  load().catch(fail);
  return !was;
}
const choosing = () => [...document.querySelectorAll('.win')].some((w) => /LIST OF COMPANIES|SELECT TO EXECUTE/.test(w.textContent ?? ''));
function start() {
  if (!document.getElementById('rest-css')) document.head.append(h('link', { id: 'rest-css', rel: 'stylesheet', href: 'restaurant.css?v=6' }));
  const box = h('div', { id: 'rest-home' });
  const btn = ([l, a]: [string, string]) => `<button type="button" tabindex="-1" data-a="${a}" class="${l === 'UPDATE' ? 'upd' : ''}" ${HELP[l] ? `title="${esc(HELP[l])}"` : ''}>${l}</button>`;
  box.innerHTML = `<div class="tiles"></div><div class="r1">${ROW1.map(btn).join('')}</div><div class="r2">${ROW2.map(btn).join('')}</div>`;
  box.addEventListener('mousedown', (e) => e.preventDefault());
  box.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('[data-a],[data-i]') as HTMLElement | null;
    if (!b) return;
    if (b.dataset.a) runner(b.dataset.a, b.textContent ?? ''); else { sel = Number(b.dataset.i); inGrid = true; draw(); openTable(); }
  });
  document.getElementById('center')!.append(box);
  document.body.classList.add('rest-on');
  // While another company is being chosen the server already answers for that one, so the tables wait.
  timer = window.setInterval(() => { if (!document.hidden && !choosing()) load().catch(() => undefined); }, 3000);
  document.addEventListener('rest-changed', refresh);
  document.addEventListener('click', tapPick);
  document.addEventListener('mousedown', keepFocus);
  csvOn(true);
}
function stop() {
  clearInterval(timer);
  document.removeEventListener('rest-changed', refresh);
  document.removeEventListener('click', tapPick);
  document.removeEventListener('mousedown', keepFocus);
  document.getElementById('rest-home')?.remove();
  document.getElementById('rest-css')?.remove();
  document.body.classList.remove('rest-on', 'rest-vk', 'rest-touch');
  keyboard(false); csvOn(false); data = null;
}
const refresh = () => { load().catch(fail); };
// The key hints at the bottom of a restaurant screen ("End/F10-Save") work as buttons too, so a touch screen needs no keyboard.
const HINTS = '.win.rest, .win.marg-pop', KEY: Record<string, string> = { Enter: 'Enter', End: 'End', Del: 'Delete', Ins: 'Insert', Tab: 'Tab', S_Bar: ' ', '?': '?' };
function hintKey(span: Element): string {
  const keys = [...span.querySelectorAll('b')].map((b) => b.textContent ?? '').join('/').split('/').map((x) => x.trim());
  return keys.find((x) => /^F\d+$/.test(x)) ?? keys.map((x) => KEY[x] ?? '').find(Boolean) ?? '';
}
function keepFocus(e: MouseEvent) { const x = (e.target as HTMLElement).closest('.win-foot span'); if (x?.closest(HINTS)) e.preventDefault(); }
/** With a finger or Touch Billing on, one tap picks a row of a chooser popup (a mouse otherwise needs two clicks). */
function tapPick(e: MouseEvent) {
  const hint = (e.target as HTMLElement).closest('.win-foot span');
  if (hint) { const key = hint.closest(HINTS) && hintKey(hint); if (key) press(key, { ctrl: false, alt: false, shift: false }); return; }
  if (!data?.touch && (e as PointerEvent).pointerType !== 'touch') return;
  // The popup draws its rows again on a click, so the clicked row is read from the event's own path.
  const path = e.composedPath().filter((x): x is HTMLElement => x instanceof HTMLElement);
  const box = path.find((x) => x.matches('.marg-list > .rows'));
  if (box && path.some((x) => x.matches('tr[data-i]')) && !box.closest('.look-only')) box.querySelector('table')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
}
async function load() {
  const for_ = co;
  const d = await rest<GridData>('/grid');
  if (co !== for_ && co?.name !== for_?.name) return;   // the company was changed meanwhile
  data = d;
  document.body.classList.toggle('rest-touch', d.touch);
  keyboard(d.keyboard);
  qrButton(d.qr);
  const key = JSON.stringify(d.tables);
  if (key !== last) { last = key; draw(); }
  if (d.needs_setup && !asked && !winCount() && can('masters.ledger')) { asked = true; await setup(); }
}
/** QR ORDERS shows how many guests are waiting, and rings when one more comes. Hidden while SuperAdmin keeps the QR menu closed. */
function qrButton(qr: GridData['qr']) {
  const b = document.querySelector('#rest-home [data-a="rest:qr"]') as HTMLElement | null;
  if (!b) return;
  b.parentElement!.classList.toggle('has-qr', !!qr);
  b.textContent = qr?.new ? `QR ORDERS (${qr.new})` : 'QR ORDERS';
  b.classList.toggle('wait', !!qr?.new);
  if ((qr?.new ?? 0) > qrNew) { ring(); toast(`QR menu : ${qr!.new} waiting`); }
  qrNew = qr?.new ?? 0;
}
function ring() {
  try {
    const a = new AudioContext(), end = a.currentTime + 0.7;
    [880, 1175, 880].forEach((f, i) => { const o = a.createOscillator(), g = a.createGain(); o.frequency.value = f; g.gain.value = 0.15; o.connect(g).connect(a.destination); o.start(a.currentTime + i * 0.2); o.stop(a.currentTime + i * 0.2 + 0.15); });
    setTimeout(() => { a.close().catch(() => undefined); }, (end - a.currentTime) * 1000 + 300);
  } catch { /* the browser allows sound only after the first click */ }
}
/** DESCRIPTION: how many tables, and what they are called. Shown when the company is opened for the first time. */
async function setup() {
  const v = await fieldsPop('DESCRIPTION', [{ name: 'prefix', label: 'Name', value: data?.prefix || 'TABLE NO.', width: '260px' }, { name: 'total', label: 'Total No.', value: '0', num: true, width: '80px' }],
    { width: '420px', check: (x) => (!x.prefix ? 'Name is required' : Number(x.total) >= 1 && Number(x.total) <= 300 ? undefined : 'Total No. must be from 1 to 300') });
  if (!v) { last = ''; draw(); return; }
  await rest('/setup', 'POST', { prefix: v.prefix, total: Number(v.total) });
  toast(`${Number(v.total)} tables created`);
  await load();
}
// 24 tables → 4 columns, 36 → 6; six rows as long as they stay readable.
const colsFor = (n: number) => Math.max(4, Math.min(8, Math.ceil(n / 6)));
function draw() {
  const box = document.querySelector('#rest-home .tiles') as HTMLElement | null;
  if (!box || !data) return;
  const t = data.tables;
  sel = Math.max(0, Math.min(sel, t.length - 1));
  box.style.gridTemplateColumns = `repeat(${colsFor(t.length)}, minmax(0, 1fr))`;
  box.innerHTML = t.length ? t.map((x, i) => `<div class="tile ${x.state}${inGrid && i === sel ? ' sel' : ''}" data-i="${i}" title="${esc(x.name)}">${x.kots} | ${x.amount} | ${esc(x.code)}</div>`).join('')
    : `<div class="none">${data.needs_setup ? 'No tables yet — press Enter to create them' : 'No tables — add them from Restaurant → Table Master'}</div>`;
  box.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}
async function openTable() {
  if (opening) return;
  if (!data?.tables.length) { if (data?.needs_setup) setup().catch(fail); return; }
  opening = true;
  try { await (await import('./restkot.ts')).kotEntry(data.tables[sel].id); } catch (e) { fail(e); } finally { opening = false; load().catch(() => undefined); }
}

/** Keys for the restaurant home screen, and Ctrl+E on every screen. True when used. */
export function restKey(k: string): boolean {
  if (!co) return false;
  if (k === 'Ctrl+E') { if (!exportTop()) toast('Open a list or report to export it'); return true; }
  if (winCount()) return false;
  if (k === 'Tab') { inGrid = !inGrid; draw(); return true; }
  if (!inGrid) return false;
  const n = data?.tables.length ?? 0, c = colsFor(n), mv: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: c, ArrowUp: -c };
  if (k in mv) { const to = sel + mv[k]; if (to >= 0 && to < n) { sel = to; draw(); } return true; }
  if (k === 'Enter') { openTable(); return true; }
  return false;
}

/** Everything on the Restaurant menu and the buttons under the grid. */
export async function restRun(what = ''): Promise<unknown> {
  if (!co) return;
  const adm = () => import('./restadmin.ts');
  switch (what) {
    case 'bill': return (await import('./restbill.ts')).billConversion();
    case 'transfer': return (await import('./restkitchen.ts')).transfer();
    case 'kitchen': return (await import('./restkitchen.ts')).kitchen();
    case 'modify': return (await import('./restkitchen.ts')).kotModify();
    case 'qr': return (await import('./restqr.ts')).qrOrders();
    case 'qr-items': return (await import('./restqr.ts')).qrItems();
    case 'qr-codes': return (await import('./restqr.ts')).qrCodes();
    case 'map': return notExist('Google Map');
    case 'update': last = ''; await load(); return toast('Updated');
    case 'dispatch': return (await adm()).dispatch();
    case 'tables': return (await adm()).tableMaster();
    case 'waiters': return (await adm()).waiterMaster();
    case 'control': return (await adm()).controlRoom();
    case 'touch': return (await adm()).toggle('touch_billing');
    case 'keyboard': return (await adm()).toggle('virtual_keyboard');
    case 'backup': return (await adm()).fullBackup();
    default: return (await adm()).report(what);
  }
}
/** The "Restaurant" menu, with only what this role may open (the server checks again). */
export function restMenu(): MenuItem | null {
  if (!co) return null;
  const sale = ['sale.bill', 'sale.challan', 'sale.modify'].some(can), rep = ['reports.daily', 'books.registers'].some(can);
  const out: MenuEntry[] = [];
  const add = (ok: boolean, ...m: MenuItem[]) => { if (ok) out.push(...m); };
  const m = (label: string, hot: string, action: string): MenuItem => ({ label, hot, action: `rest:${action}` });
  add(sale, m('Bill Conversion', 'B', 'bill'), m('KOT Transfer', 'T', 'transfer'), m('KOT Pending (Kitchen)', 'K', 'kitchen'), m('KOT Modify', 'M', 'modify'), m('Dispatch', 'D', 'dispatch'));
  const qr = [...(sale ? [m('QR Orders', 'O', 'qr'), m('QR Menu Items', 'I', 'qr-items')] : can('masters.item') ? [m('QR Menu Items', 'I', 'qr-items')] : []), ...(can('masters.ledger') ? [m('Print QR Codes', 'P', 'qr-codes')] : [])];
  add(qr.length > 0, { label: 'QR Menu', hot: 'Q', children: qr });
  if (out.length) out.push('-');
  add(rep, { label: 'Restaurant Reports', hot: 'R', children: [{ label: 'Waiter Reports', hot: 'W', children: [m('Waiter Wise Sale + Commission', 'W', 'waiter-sales'), m('Waiter Collection', 'C', 'waiter-collection'), m('Bill Wise Collection', 'B', 'waiter-bills'), m('Group Wise Sale', 'G', 'waiter-category'), m('Sale Return', 'R', 'waiter-returns'), ...(can('feature.view_cost') ? [m('Gross Profit', 'P', 'waiter-profit')] : [])] }, m('Table Wise Sale', 'T', 'table-sales'), m('KOT Register', 'K', 'kot-register'), m('Kitchen Pending List', 'P', 'kitchen-pending'), m('KOT Amendments', 'A', 'amendments'), m('KOT Transfers', 'F', 'transfers'), m('Bill Audit', 'B', 'bill-audit'), m('QR Order Register', 'Q', 'qr-orders'), ...(can('feature.view_cost') ? [{ label: 'Todays Gross Profit', hot: 'G', action: 'report.gp' }] : [])] });
  add(can('masters.ledger'), m('Table Master', 'a', 'tables')); add(can('masters.salesman'), m('Waiter Master', 'W', 'waiters'));
  if (can('masters.company')) { out.push('-', m('Control Room', 'C', 'control'), { label: 'Activations', hot: 'v', children: [m('Activate Touch Billing', 'T', 'touch'), m('Virtual Keyboard', 'V', 'keyboard')] }); add(can('feature.view_cost'), m('Full Backup (CSV)', 'F', 'backup')); }
  while (out[out.length - 1] === '-') out.pop();
  return out.length ? { label: 'Restaurant', children: out } : null;
}

// ------------------------------------------------------------------ virtual keyboard
/** Presses `key` as the real keyboard would: first the ERP's own keys, then the normal typing. */
function press(key: string, mod: { ctrl: boolean; alt: boolean; shift: boolean }) {
  const el = (document.activeElement ?? document.body) as HTMLInputElement;
  const go = el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey: mod.ctrl, altKey: mod.alt, shiftKey: mod.shift }));
  if (!go || mod.ctrl || mod.alt) return;
  if (el.tagName === 'SELECT') {
    const s = el as unknown as HTMLSelectElement, i = s.selectedIndex, n = s.options.length;
    const hit = key.length === 1 ? [...s.options].findIndex((o, x) => x !== i && o.text.toUpperCase().startsWith(key.toUpperCase())) : -1;
    const to = key === 'ArrowDown' ? Math.min(n - 1, i + 1) : key === 'ArrowUp' ? Math.max(0, i - 1) : hit >= 0 ? hit : i;
    if (to !== i) { s.selectedIndex = to; s.dispatchEvent(new Event('change', { bubbles: true })); }
    return;
  }
  if (el.tagName === 'BUTTON') { if (key === 'Enter' || key === ' ') el.click(); return; }
  if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') return;
  // execCommand types like a person does (one undo step, input event, the selection replaced).
  if (key.length === 1) document.execCommand('insertText', false, key);
  else if (key === 'Enter' && el.tagName === 'TEXTAREA') document.execCommand('insertText', false, '\n');
  else if (key === 'Backspace') document.execCommand('delete');
  else if (key === 'Delete') document.execCommand('forwardDelete');
  else {
    try {
      const a = el.selectionStart ?? 0, len = el.value.length;
      const to = { ArrowLeft: Math.max(0, a - 1), ArrowRight: Math.min(len, a + 1), Home: 0, End: len }[key];
      if (to != null) el.setSelectionRange(to, to);
    } catch { /* number fields have no cursor position */ }
  }
}
function keyboard(on: boolean) {
  const old = document.getElementById('rest-kb');
  document.body.classList.toggle('rest-vk', on);
  if (!on) { old?.remove(); return; }
  if (old) return;
  const k = (l: string, key = l, c = '') => `<button type="button" tabindex="-1" data-k="${esc(key)}" class="${c}">${esc(l)}</button>`;
  const letters = (s: string) => [...s].map((c) => k(c, c, 'ab')).join('');
  const kb = h('div', { id: 'rest-kb' });
  kb.innerHTML = `<div class="kl"><div class="kr">${k('Esc', 'Escape')}${k('Ctrl', '#ctrl')}${letters('ABCDEFGHIJKLM')}${k('Bksp', 'Backspace')}${k('Enter', 'Enter', 'w')}${k('↑', 'ArrowUp')}${k('↓', 'ArrowDown')}${k('Ins', 'Insert')}${k('Home')}${k('PgUp', 'PageUp')}</div>
    <div class="kr">${k('Tab')}${k('Alt', '#alt')}${letters('NOPQRSTUVWXYZ')}${k('Space', ' ', 'w')}${k('Caps', '#caps')}${k('Shift', '#shift')}${k('←', 'ArrowLeft')}${k('→', 'ArrowRight')}${k('Del', 'Delete')}${k('End')}${k('PgDn', 'PageDown')}</div></div>
    <div class="kn">${['7', '8', '9', '/', '4', '5', '6', '*', '1', '2', '3', '-', '0', '.'].map((x) => k(x, x, 'nm')).join('')}${k('+', '+', 'nm')}${k('Enter', 'Enter', 'nm')}</div>`;
  const mod = { ctrl: false, alt: false, shift: false };
  let caps = true;
  const show = () => kb.querySelectorAll<HTMLElement>('[data-k^="#"]').forEach((b) => { const m = b.dataset.k!.slice(1); b.classList.toggle('on', m === 'caps' ? caps : mod[m as keyof typeof mod]); });
  kb.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });   // the field keeps the cursor
  kb.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button'), key = b?.dataset.k;
    if (!key) return;
    if (key === '#caps') caps = !caps; else if (key.startsWith('#')) { const m = key.slice(1) as keyof typeof mod; mod[m] = !mod[m]; } else {
      press(/^[A-Z]$/.test(key) && caps === mod.shift ? key.toLowerCase() : key, { ...mod });
      mod.ctrl = mod.alt = mod.shift = false;
    }
    show();
  });
  document.body.append(kb);
  show();
}
