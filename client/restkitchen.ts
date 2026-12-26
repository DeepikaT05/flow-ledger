// KITCHEN PENDINGS, KOT TRANSFER and KOT MODIFY (the list of KOTs).
import { api, esc, h, openWin, toast, today } from './ui.ts';
import { margBar, margConfirm, popList } from './margui.ts';
import type { Ledger } from './masters.ts';
import { rest, r2, f2, dmy, hm, fail, machine, changed, titleAsk, fieldsPop, type Kot, type RTable } from './restcommon.ts';
import { kotView } from './restkot.ts';
import { setCsv } from './restcsv.ts';

const KOT_CSV = {
  head: ['KOT', 'DATE', 'TABLE CODE', 'TABLE', 'USER', 'WAITER', 'STATUS', 'QTY', 'TAXABLE', 'SGST', 'CGST', 'DISCOUNT', 'ROUND OFF', 'VALUE', 'TIME', 'NOTE', 'KITCHEN REMARK', 'BILL NO'],
  row: (k: Kot) => [k.kot_no, k.date, k.table_code, k.table_name, k.user_name, k.waiter, k.status, k.qty, k.taxable, k.sgst, k.cgst, k.discount, k.round_off, k.total, hm(k.created_at), k.note, k.kitchen_remark, k.bill_no],
};

// ------------------------------------------------------------------ KITCHEN PENDINGS
export async function kitchen(): Promise<void> {
  const w = openWin('KITCHEN PENDINGS', 'full', '');
  w.el.classList.add('marg', 'rest', 'rest-kitchen');
  const scr = h('div', { class: 'marg-screen rest-entry' });
  scr.innerHTML = `<div class="rest-main"><div class="kp-rows"><table><thead><tr><th></th><th>KOT</th><th>DATE</th><th>TABLE</th><th>USER</th><th>Waiter</th><th class="n">VALUE</th><th class="n">TIME</th></tr></thead><tbody></tbody></table></div>
    <div class="kp-foot"><div class="kp-l"><div class="tn"></div><div class="ph">Ph. :</div><div class="fb">Find Bill ? &gt;&gt;&nbsp;[<input autocomplete="off">]</div></div><div class="kp-r"></div></div>
    <div class="kp-pend">Pending &nbsp; : <b></b></div></div><aside class="rest-side"></aside>`;
  scr.prepend(margBar('KITCHEN PENDINGS'));
  w.body.append(scr);
  w.setFoot('<span><b>+-*/S_Bar</b>-Un/Select</span><span><b>Enter</b>-Clear KOT</span><span><b>F2</b>-Detail</span><span><b>F5</b>-Index</span><span><b>F10</b>-Filter</span><span><b>F9</b>-Audit</span><span><b>Esc</b>-Exit</span>');
  const $ = (q: string) => scr.querySelector(q) as HTMLElement, find = $('input') as HTMLInputElement;
  let all: Kot[] = [], view: Kot[] = [], cur = 0, by: 'id' | 'table' = 'id', last = '', busy = false;
  const marked = new Set<number>();
  const draw = () => {
    const q = find.value.trim().toLowerCase(), keep = view[cur]?.id;
    view = all.filter((k) => !q || `${k.kot_no} ${k.table_code} ${k.table_name} ${k.waiter ?? ''} ${k.user_name}`.toLowerCase().includes(q));
    if (by === 'table') view = [...view].sort((a, b) => a.table_code.localeCompare(b.table_code, 'en', { numeric: true }) || a.id - b.id);
    const at = view.findIndex((k) => k.id === keep);
    cur = at >= 0 ? at : Math.max(0, Math.min(cur, view.length - 1));
    $('tbody').innerHTML = view.map((k, i) => `<tr data-i="${i}" class="${i === cur ? 'sel' : ''}"><td>${marked.has(k.id) ? '✓' : ''}</td><td>${esc(k.kot_no)}</td><td>${dmy(k.date)}</td><td>${esc(k.table_name)}</td><td>${esc(k.user_name)}</td>
      <td>${esc(k.waiter ?? '')}</td><td class="n">${f2(k.total)}</td><td class="n">${hm(k.created_at)}</td></tr>`).join('');
    $('tr.sel')?.scrollIntoView({ block: 'nearest' });
    const k = view[cur];
    $('.tn').textContent = k?.table_name ?? '';
    $('.ph').textContent = `Ph. : ${k?.cust_mobile ?? ''}`;
    $('.kp-pend b').textContent = f2(all.reduce((s, x) => s + x.total, 0));
    const days = k ? Math.max(0, Math.round((Date.parse(today()) - Date.parse(k.date)) / 864e5)) : 0;
    $('.kp-r').innerHTML = !k ? '' : `<span>Taxable:</span><b>${f2(k.taxable)}</b><span>Tax :</span><b>${f2(k.sgst + k.cgst)}</b><span>TaxPaid:</span><b>0.00</b><span>Other± :</span><b>${f2(k.round_off)}</b><span>TaxFree:</span><b>0.00</b><span>Cash :</span><b>0.00</b>
      <span>Qty. : ${k.qty}/${k.lines_n}</span><b>Day's ${days}</b><span>Credit :</span><b>${f2(k.total)}</b><span>BILL :</span><b>${f2(k.total)}</b><span>Disc. :</span><b>${f2(k.discount)}</b>`;
    $('.rest-side').innerHTML = `<div class="cap u4"><span>USER</span><span>DATE</span><span>TIME</span><span>MACHINE</span></div>${!k ? '' : `<div class="sb"><div class="bl">CREATED BY</div><div>${esc(k.user_name)} ${dmy(k.date)} ${esc(k.created_at.slice(11, 19))} ${esc(k.machine)}</div>
      <div class="cap">BILL DETAIL</div><div>Amount:${k.taxable}</div><div>SGST &nbsp;:${k.sgst}</div><div>CGST &nbsp;:${k.cgst}</div><div>Waiter:${esc(k.waiter ?? '')}</div>
      ${k.note ? `<div class="cap">NOTE</div><div class="kp-note">${esc(k.note)}</div>` : ''}<div class="cap">ITEM DETAIL</div>${k.lines.filter((l) => !l.is_deleted).map((l) => `<div>${l.qty}-${esc(l.item_name)}</div>`).join('')}</div>`}`;
  };
  const load = async () => {
    const r = await rest<Kot[]>('/kots?status=pending&lines=1'), key = JSON.stringify(r);
    if (key === last) return;
    last = key; all = r;
    for (const id of [...marked]) if (!r.some((k) => k.id === id)) marked.delete(id);
    draw();
  };
  const refresh = () => { load().catch(() => undefined); };
  const clear = async (list: Kot[]) => {
    const v = await fieldsPop('REMARK', [{ name: 'remark', label: list.length > 1 ? `${list.length} KOT` : list[0].kot_no, area: true }], { width: '520px', foot: '<span><b>Ctrl+W</b>/<b>F10</b>-Save</span><span><b>Enter</b>-Save</span><span><b>Esc</b>-Back</span>' });
    if (!v) return;
    for (const k of list) await rest(`/kots/${k.id}/clear`, 'POST', { remark: v.remark });
    marked.clear(); changed();
    toast(`${list.map((k) => k.kot_no).join(', ')} cleared`);
  };
  const enter = async () => {
    const k = view[cur];
    if (!k || busy) return;
    busy = true;
    try {
      const sel = all.filter((x) => marked.has(x.id));
      if (sel.length > 1) { if (await margConfirm(`Clear ${sel.length} selected KOTs ?`)) await clear(sel); } else {
        const a = await titleAsk(`CHALLAN ${k.kot_no}`, ['Pending', 'Clear', 'Open KOT']);
        if (a === 'Clear') await clear([k]);
        if (a === 'Open KOT') await kotView(view.map((x) => x.id), cur);
      }
      await load();
    } catch (e) { fail(e); refresh(); } finally { busy = false; }
  };
  const timer = window.setInterval(refresh, 3000);
  document.addEventListener('rest-changed', refresh);
  w.onClose = () => { clearInterval(timer); document.removeEventListener('rest-changed', refresh); };
  $('tbody').addEventListener('click', (e) => { const tr = (e.target as HTMLElement).closest('tr[data-i]') as HTMLElement | null; if (tr) { const same = cur === Number(tr.dataset.i); cur = Number(tr.dataset.i); draw(); if (same) enter(); } });
  find.addEventListener('input', () => { cur = 0; draw(); });
  setCsv(w.el, () => ({ screen: 'KITCHEN PENDINGS', headers: KOT_CSV.head, rows: view.map(KOT_CSV.row) }));
  w.beforeEsc = async () => (await titleAsk('Sure to Exit ?', ['No', 'Yes'], 1)) === 'Yes';
  w.onKey = (_e, k) => {
    const move: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
    if (k in move) { cur = Math.max(0, Math.min(view.length - 1, cur + move[k])); draw(); return true; }
    if (k === 'Enter') { enter(); return true; }
    if (!find.value && ['+', '-', '*', '/', 'Space'].includes(k)) {   // + select, - unselect, * all, / none
      const id = view[cur]?.id;
      if (k === '*') view.forEach((x) => marked.add(x.id)); else if (k === '/') marked.clear(); else if (id) { if (k === '-' || (k === 'Space' && marked.has(id))) marked.delete(id); else marked.add(id); if (cur < view.length - 1) cur++; }
      draw(); return true;
    }
    if (k === 'F2') { if (view[cur]) kotView(view.map((x) => x.id), cur).then(refresh).catch(fail); return true; }
    if (k === 'F5') { by = by === 'id' ? 'table' : 'id'; draw(); toast(by === 'id' ? 'Index : KOT No.' : 'Index : Table'); return true; }
    if (k === 'F10') { find.focus(); find.select(); return true; }
    if (k === 'F9') { import('./restadmin.ts').then((m) => m.report('amendments')).catch(fail); return true; }
    return false;
  };
  await load();
  draw();
  find.focus();
}

// ------------------------------------------------------------------ KOT TRANSFER
type TfRow = { id: string; code: string; name: string; table?: RTable };
export async function transfer(fromId?: number): Promise<void> {
  const [tables, ledgers] = await Promise.all([rest<RTable[]>('/tables'), api<Ledger[]>('/ledgers?group=Bank%20Accounts,Sundry%20Debtors')]);
  const live = tables.filter((t) => t.active), own = new Set(tables.map((t) => t.ledger_id));
  // Marg lists the ledgers and then the tables; only a table can hold KOTs.
  const rows: TfRow[] = [...ledgers.filter((l) => !own.has(l.id)).map((l) => ({ id: `l${l.id}`, code: '', name: l.name.toUpperCase() })), ...live.map((t) => ({ id: `t${t.id}`, code: t.code, name: t.name, table: t }))];
  const box = openWin('KOT T/F', 'small', '<span><b>Esc</b>-Exit</span>');
  box.el.className = 'win marg rest rest-box rest-tf';
  box.el.querySelector('.win-title')?.remove();
  let from: RTable | undefined = live.find((t) => t.id === fromId), to: RTable | undefined;
  const line = (t?: RTable, hint = '') => (t ? `<b>${esc(t.name)}</b><em>${t.amount}/${t.kots}</em>` : `<b class="hint">${hint}</b><em></em>`);
  const draw = (ask = false) => {
    box.body.innerHTML = `<div class="cap">KOT T/F</div><div class="tf"><span>Transfer From :</span>${line(from, '…Press any key…')}<span>To :</span>${line(to)}<span>Transfer ?</span>${ask ? '<select><option>No</option><option>Yes</option></select>' : '<b></b>'}<em></em></div>`;
  };
  draw();
  const choose = async (title: string, list: TfRow[]): Promise<RTable | null> => {
    for (;;) {
      const r = await popList<TfRow>({
        title, rows: list, showHeader: false, search: (x) => `${x.code} ${x.name}`, findLabel: 'Find ? >>', width: '620px', foot: '<span><b>F2</b>-New</span><span><b>?</b>-Search</span><span><b>Tab</b>-Multiple Select</span>',
        cols: [{ title: 'Code', get: (x) => x.code, width: '18%' }, { title: 'Name', get: (x) => x.name, width: '52%' }, { title: 'KOT', get: (x) => (x.table?.kots ? `${x.table.amount}/${x.table.kots}` : ''), num: true, width: '30%' }],
        onKey: (k, _c, pop) => { if (k === 'F2') { import('./restadmin.ts').then((m) => m.addTables()).then(() => pop.close(null)).catch(fail); return true; } return false; },
      });
      if (!r) return null;
      if (r.table) return r.table;
      toast(`${r.name} is not a table — select a table`, true);
    }
  };
  const done = await (async () => {
    if (!from) { const f = await choose('TABLE TRANSFER FROM', rows); if (!f) return false; from = f; draw(); }
    if (!from.kots) { toast(`${from.name} has no unbilled KOT`, true); return false; }
    const t = await choose('TABLE TRANSFER TO', rows.filter((x) => x.table?.id !== from!.id));
    if (!t) return false;
    to = t; draw(true);
    box.setFoot('<span><b>Enter</b>-Next</span><span><b>Esc</b>-Exit</span>');
    const sel = box.body.querySelector('select')!;
    sel.focus();
    const yes = await new Promise<boolean>((resolve) => {
      box.onKey = (_e, k) => {
        if (k === 'Enter') { resolve(sel.value === 'Yes'); return true; }
        if (k === 'Y' || k === 'N') { sel.value = k === 'Y' ? 'Yes' : 'No'; return true; }
        if (k === 'Escape') { resolve(false); return true; }
        return false;
      };
      box.onClose = () => resolve(false);
    });
    if (!yes) return false;
    await rest('/transfer', 'POST', { from: from.id, to: to.id, machine: machine() });
    toast(`${from.name} → ${to.name} : ${from.kots} KOT transferred`);
    changed();
    return true;
  })().finally(() => { box.onClose = undefined; box.close(); });
  void done;
}

// ------------------------------------------------------------------ KOT MODIFY
export async function kotModify(): Promise<void> {
  const v = await fieldsPop('MODIFY', [
    { name: 'no', label: 'No. ?', width: '160px' }, { name: 'st', label: 'Challans', options: ['W/o Billed', 'Billed', 'All'], value: 'W/o Billed' }, { name: 'for', label: 'For', options: ['Edit', 'View'], value: 'Edit' },
    { name: 'period', label: 'Period', options: ['All Time', 'Dates'], value: 'All Time' }, { name: 'from', label: 'From', value: dmy(today()), date: true }, { name: 'to', label: 'To', value: dmy(today()), date: true }, { name: 'filter', label: 'Filter (Table)', value: '', width: '200px' },
  ], { width: '520px', foot: '<span><b>Enter</b>-Next</span><span><b>End</b>-Show List</span><span><b>Esc</b>-Exit</span>' });
  if (!v) return;
  const q = new URLSearchParams({ lines: '1' });
  if (v.st !== 'All') q.set('status', v.st === 'Billed' ? 'billed' : 'unbilled');
  if (v.no) q.set('no', v.no.toUpperCase());
  if (v.period === 'Dates') { q.set('from', v.from); q.set('to', v.to); }
  const f = v.filter.toUpperCase();
  await kotList(`SALE KOT AS ON ${dmy(today())}`, async () => (await rest<Kot[]>(`/kots?${q}`)).filter((k) => !f || `${k.table_code} ${k.table_name}`.toUpperCase().includes(f)));
}
export async function kotList(title: string, load: () => Promise<Kot[]>): Promise<void> {
  let rows = await load();
  let openId = rows.length ? rows[rows.length - 1].id : 0, by: 'no' | 'table' = 'no';
  for (;;) {
    const sorted = by === 'no' ? rows : [...rows].sort((a, b) => a.table_code.localeCompare(b.table_code, 'en', { numeric: true }) || a.id - b.id);
    const list = [...sorted].sort((a, b) => Number(b.id === openId) - Number(a.id === openId));
    let act = '';
    const pop = popList<Kot>({
      title, rows: list, width: '1120px', findLabel: 'Find ? >>', search: (k) => `${k.kot_no} ${k.table_code} ${k.table_name} ${k.waiter ?? ''}`, extra: `Total : ${rows.length} / ${f2(r2(rows.reduce((s, k) => s + (k.status === 'cancelled' ? 0 : k.total), 0)))}`,
      cols: [{ title: 'NO.', get: (k) => k.kot_no, width: '13%' }, { title: 'DATE', get: (k) => dmy(k.date), width: '13%' }, { title: 'PARTY', get: (k) => `(${k.table_code}) ${k.table_name}`, width: '26%' }, { title: 'AMOUNT', get: (k) => f2(k.total), num: true, width: '13%' },
        { title: 'Total', get: (k) => k.prints || '', num: true, width: '8%' }, { title: 'Modify', get: (k) => k.modified || '', num: true, width: '8%' }, { title: 'STATUS', get: (k) => (k.bill_no ? `BILL ${k.bill_no}` : k.status.toUpperCase()), width: '19%' }],
      rowCls: (k) => (k.status === 'cancelled' ? 'due' : ''),
      detail: (k) => (!k ? '' : `<div>Waiter : <b>${esc(k.waiter ?? '')}</b></div><div>User : <b>${esc(k.user_name)}</b> ${hm(k.created_at)} ${esc(k.machine)}</div><div>${k.lines.map((l) => `${l.is_deleted ? '- Deleted - ' : `${l.qty}-`}${esc(l.item_name)}`).join(', ')}</div>
        <div>Taxable : <b>${f2(k.taxable)}</b> Tax : <b>${f2(k.sgst + k.cgst)}</b> Disc. : <b>${f2(k.discount)}</b></div>`),
      foot: '<span><b>F2/Tab</b>-Detail</span><span><b>F5</b>-Index</span><span><b>F6</b>-Status</span><span><b>Ins/F8</b>-Edit</span><span><b>F7</b>-Convert</span><span><b>F10</b>-Print</span><span><b>Esc</b>-Exit</span>',
      onKey: (k, cur, p) => {
        if (['F2', 'Tab', 'F6', 'F8', 'Insert', 'F10', 'F7', 'F5'].includes(k)) { act = k; if (k === 'F5' || cur) p.close(cur ?? null); return true; }
        return false;
      },
    });
    setCsv(document.querySelector('#windows > .win-backdrop:last-child .win') as HTMLElement, () => ({ screen: title, headers: KOT_CSV.head, rows: visible(list).map(KOT_CSV.row) }));
    const k = await pop;
    if (act === 'F5') { by = by === 'no' ? 'table' : 'no'; openId = 0; continue; }
    if (!k) return;
    openId = k.id;
    if (act === 'F7') { if (k.status === 'pending' || k.status === 'cleared') await (await import('./restbill.ts')).billConversion(k.table_id); else toast(`KOT ${k.kot_no} is ${k.status}`, true); } else await kotView(sorted.map((x) => x.id), sorted.findIndex((x) => x.id === k.id));
    rows = await load();
  }
}
/** The rows the find box leaves on screen (popList filters the same list by the same text). */
function visible(list: Kot[]): Kot[] {
  const nos = new Set([...document.querySelectorAll('#windows > .win-backdrop:last-child .marg-list tbody tr td:first-child')].map((t) => t.textContent));
  return list.filter((k) => nos.has(k.kot_no));
}
