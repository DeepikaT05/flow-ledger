// "Export CSV" for every list, register, report and master screen of a restaurant company
// (button on the screen's bar and Ctrl+E). Only active while such a company is open.
import { h, toast } from './ui.ts';
import { company } from './restaurant.ts';

export interface CsvData { screen: string; headers: string[]; rows: unknown[][] }
const own = new WeakMap<HTMLElement, () => CsvData>();
/** A screen that knows its full data gives it here; the others are read from the table they show. */
export const setCsv = (win: HTMLElement | null, get: () => CsvData) => { if (win) { own.set(win, get); addButtons(); } };

const cell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s; };
const p2 = (n: number) => String(n).padStart(2, '0');
const safe = (s: string) => s.trim().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
export function saveBlob(blob: Blob, name: string) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`Downloaded : ${name}`);
}
export function csvText(d: CsvData) { return `\ufeff${[d.headers, ...d.rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`; }
export function download(d: CsvData) {
  const t = new Date();
  saveBlob(new Blob([csvText(d)], { type: 'text/csv;charset=utf-8' }), `${safe(company().name)}_${safe(d.screen)}_${t.getFullYear()}${p2(t.getMonth() + 1)}${p2(t.getDate())}_${p2(t.getHours())}${p2(t.getMinutes())}.csv`);
}

/** 1,23,456.00 → 123456.00 and 15-05-2021 → 2021-05-15; everything else as shown. */
export function rawValue(s: string): string {
  const v = s.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  if (v === '-') return '';   // the screens' sign for nothing
  let m = v.match(/^(\d{2})[-/.](\d{2})[-/.](\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = v.match(/^(?:₹|Rs\.?)?\s*(-?\d[\d,]*(?:\.\d+)?)(\s*(?:Dr|Cr)\.?)?$/i);
  if (m && (v.includes(',') || /^(₹|Rs)/i.test(v))) return m[1].replace(/,/g, '') + (m[2] ?? '');
  return v;
}
function text(td: Element): string {
  const inp = td.querySelector('input,select') as HTMLInputElement | null;
  if (inp && inp.type !== 'checkbox' && !td.textContent?.trim()) return inp.value;
  const c = td.cloneNode(true) as HTMLElement;
  c.querySelectorAll('button,script,style').forEach((x) => x.remove());
  c.querySelectorAll('br').forEach((x) => x.replaceWith(' '));
  return c.textContent ?? '';
}
const span = (el: Element) => Math.max(1, Number(el.getAttribute('colspan')) || 1);
const wide = (tr: Element) => [...tr.children].flatMap((c) => [rawValue(text(c)), ...Array(span(c) - 1).fill('')]);
const shown = (el: HTMLElement) => el.getClientRects().length > 0;
/** The biggest table on the screen, except the item grids of entry screens and printed pages. */
function mainTable(win: HTMLElement): HTMLTableElement | null {
  const ts = [...win.querySelectorAll('table')].filter((t) => shown(t) && !t.matches('.marg-grid,.rest-grid') && !t.closest('.rslip,.print-preview-wrap,.paper') && t.rows.length > 0) as HTMLTableElement[];
  return ts.sort((a, b) => b.rows.length - a.rows.length)[0] ?? null;
}
/** Many ERP screens draw their list as lines (.la-rows > .r) under a line of headings (.la-cols), not as a table. */
function lineList(win: HTMLElement): HTMLElement | null {
  const count = (b: HTMLElement) => b.querySelectorAll(':scope > .r').length;
  return ([...win.querySelectorAll<HTMLElement>('[class*="-rows"]')].filter((b) => shown(b) && count(b) > 0)).sort((a, b) => count(b) - count(a))[0] ?? null;
}
const cards = (win: HTMLElement) => [...win.querySelectorAll<HTMLElement>('.mis-card')].filter(shown);
function readLines(win: HTMLElement): CsvData | null {
  const screen = titleOf(win), mis = cards(win);
  if (mis.length) {
    return { screen, headers: ['SECTION', 'PARTICULARS', 'AMOUNT'], rows: mis.flatMap((c) => [...c.querySelectorAll('.mis-row')].map((r) => [rawValue(text(c.querySelector('.mis-card-head span') ?? c)), ...[...r.children].map((x) => rawValue(text(x)))])) };
  }
  const box = lineList(win);
  if (!box) return null;
  const rows = [...box.querySelectorAll(':scope > .r')].map((r) => [...r.children].map((c) => rawValue(text(c)))), n = Math.max(...rows.map((r) => r.length));
  const top = box.previousElementSibling, named = top?.matches('[class*="-cols"]') ? [...top.children].map((c) => rawValue(text(c))) : [];
  const headers = box.matches('.la-rows') && n === 4 ? ['NAME', 'STATION', 'DEBIT', 'CREDIT'] : named;
  while (headers.length < n) headers.push('');
  return { screen, headers, rows };
}
/** Dates shown short (31-05 or 31/05/26) get their year back: every entry lies in the open financial year. */
function fullDates(d: CsvData): CsvData {
  const fy = company().fy_start ?? '';
  d.headers.forEach((name, i) => {
    if (!/\bdate\b/i.test(name)) return;
    for (const r of d.rows) {
      const m = String(r[i] ?? '').match(/^(\d{2})[-/](\d{2})(?:[-/](\d{2}))?$/);
      if (!m || (!m[3] && !fy)) continue;
      r[i] = `${m[3] ? `20${m[3]}` : Number(fy.slice(0, 4)) + (m[2] < fy.slice(5, 7) ? 1 : 0)}-${m[2]}-${m[1]}`;
    }
  });
  return d;
}
export const titleOf = (win: HTMLElement) => {
  const t = (win.querySelector('.marg-bar-title') ?? win.querySelector('.win-title-text'))?.textContent?.trim() || 'LIST';
  return t.startsWith('[') ? 'ITEM REGISTER' : t;   // that screen shows only its period as the title
};
/** Chooser popups that, like Marg's, show no headings. */
const HEADS: Record<string, string[]> = { WAITER: ['WAITER'], LEDGERS: ['CODE', 'TABLE', 'KOT', 'AMOUNT'], 'TABLE TRANSFER FROM': ['CODE', 'TABLE', 'AMOUNT/KOT'], 'TABLE TRANSFER TO': ['CODE', 'TABLE', 'AMOUNT/KOT'], 'CONTROL ROOM': ['NO.', 'SETTING'] };
export function readTable(win: HTMLElement): CsvData | null {
  const t = mainTable(win);
  if (!t) return null;
  const trs = [...t.rows], hi = trs.map((r) => !!r.cells.length && [...r.cells].every((c) => c.tagName === 'TH')).lastIndexOf(true, 3);
  let headers = hi >= 0 ? wide(trs[hi]) : [];
  const body = trs.slice(hi + 1).filter((r) => r.cells.length && !r.querySelector('td.muted[colspan]')).map(wide).filter((r) => r.some(Boolean));
  // Some of the ERP's lists keep their headings in a separate row above the table.
  const n = Math.max(headers.length, ...body.map((r) => r.length), 0);
  const screen = titleOf(win), known = HEADS[screen];
  if (!headers.length) headers = known?.length === n ? known : Array.from({ length: n }, (_x, i) => `COLUMN ${i + 1}`);
  return { screen, headers: [...headers, ...Array(Math.max(0, n - headers.length)).fill('')], rows: body };
}

function read(win: HTMLElement): CsvData | null {
  const table = mainTable(win), list = lineList(win);
  const d = cards(win).length || (list && (!table || list.childElementCount > table.rows.length)) ? readLines(win) : readTable(win);
  return d && fullDates(d);
}
/** The financial-year chooser belongs to the company being opened, not to this one. */
const skip = (win: HTMLElement) => titleOf(win) === 'SELECT TO EXECUTE';
const topEl = () => [...document.querySelectorAll<HTMLElement>('#windows > .win-backdrop > .win')].pop() ?? null;
export function exportTop(win = topEl()): boolean {
  if (!win) return false;
  const ready = own.has(win) ? null : win.querySelector<HTMLElement>('.btn-export-excel');
  if (ready) { ready.click(); return true; }   // the screen has its own Export CSV
  const d = skip(win) ? null : own.get(win)?.() ?? read(win);
  if (!d) { toast('Nothing to export on this screen', true); return true; }
  download(d);
  return true;
}

let watch: MutationObserver | null = null, due = 0;
function addButtons() {
  for (const win of document.querySelectorAll<HTMLElement>('#windows > .win-backdrop > .win')) {
    const place = win.querySelector('.marg-bar-right') ?? win.querySelector('.win-title');
    if (!place || skip(win) || win.querySelector('.rest-csv,.btn-export-excel') || !(own.has(win) || mainTable(win) || lineList(win) || cards(win).length)) continue;
    const b = h('button', { type: 'button', class: 'rest-csv', title: 'Export CSV (Ctrl+E)', tabindex: '-1' }, 'Export CSV');
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => { e.stopPropagation(); exportTop(win); });
    if (place.classList.contains('win-title')) place.insertBefore(b, place.querySelector('.win-close-btn')); else place.prepend(b);
  }
}
export function csvOn(on: boolean) {
  watch?.disconnect(); watch = null;
  if (!on) { document.querySelectorAll('.rest-csv').forEach((b) => b.remove()); return; }
  watch = new MutationObserver(() => { if (!due) due = window.setTimeout(() => { due = 0; if (watch) addButtons(); }, 60); });
  watch.observe(document.getElementById('windows')!, { childList: true, subtree: true });
}
