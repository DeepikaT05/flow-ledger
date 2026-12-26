// BILL CONVERSION: a table's unbilled KOTs become a normal sale bill (SALE ENTRY look, MODE OF PAYMENT, GST INVOICE).
import { api, esc, h, toast, today } from './ui.ts';
import { margPop, margConfirm, popList } from './margui.ts';
import { ledgerForm, type Ledger } from './masters.ts';
import { canAction } from './session.ts';
import {
  rest, r2, f2, dmy, fail, machine, changed, greenAsk, fieldsPop, printingBar, packingSlip, slipHtml, entryShell, paintFoot, paintLevies, askDiscount, totalsOf,
  type Kot, type LastBill, type RTable, type Slip, type Waiter,
} from './restcommon.ts';
import { askDelivery, customerStatus, editGrid, pickWaiter, tapSave, tools } from './restkot.ts';
import { company } from './restaurant.ts';

interface Pay { ledger_id: number; amount: number; remark: string; detail: string }
interface Start { table: RTable; no: string; kots: Kot[]; last_bills: LastBill[]; settings: { terms: string; thanks: string; load_kots: string } }

export async function pickTable(title = 'LEDGERS'): Promise<RTable | null> {
  const rows = (await rest<RTable[]>('/tables')).filter((t) => t.active);
  // Tables with something to bill come first; typing a code (T10) finds its table directly.
  return popList<RTable>({
    title, rows: [...rows].sort((a, b) => Number(!!b.kots) - Number(!!a.kots)), showHeader: false, search: (t) => `${t.code} ${t.name}`, findLabel: 'Name ? >>', width: '760px',
    cols: [{ title: 'Code', get: (t) => t.code, width: '14%' }, { title: 'Name', get: (t) => t.name, width: '46%' }, { title: 'KOT', get: (t) => (t.kots ? `${t.kots} KOT` : ''), num: true, width: '16%' }, { title: 'Amount', get: (t) => (t.amount ? `${f2(t.amount)} Dr` : ''), num: true, width: '24%' }],
    foot: '<span><b>Enter</b>-Select</span><span><b>?</b>-Search</span><span><b>Esc</b>-Exit</span>',
  });
}

/** Load Pending Challans = S : the KOTs of this bill are picked by hand (split bill). Null = Esc. */
async function pickKots(table: string, kots: Kot[]): Promise<Kot[] | null> {
  const on = new Set<number>(kots.map((k) => k.id));
  let taken = false;
  const picked = popList<Kot>({
    title: `PENDING KOT : ${table}`, rows: kots, search: (k) => `${k.kot_no} ${k.waiter ?? ''}`, width: '760px', cols: [
      { title: '', get: (k) => (on.has(k.id) ? '✓' : ''), width: '7%' }, { title: 'KOT', get: (k) => k.kot_no, width: '20%' }, { title: 'TIME', get: (k) => k.created_at.slice(11, 16), width: '13%' },
      { title: 'WAITER', get: (k) => k.waiter ?? '', width: '30%' }, { title: 'ITEMS', get: (k) => k.lines.length, num: true, width: '12%' }, { title: 'AMOUNT', get: (k) => f2(k.total), num: true, width: '18%' }],
    detail: (k) => (k ? `<div style="grid-column:1/-1">${esc(k.lines.map((l) => `${l.qty}-${l.item_name}`).join(', '))}</div>` : ''),
    foot: '<span><b>S_Bar</b>-Un/Select</span><span><b>*</b>-All</span><span><b>/</b>-None</span><span><b>Enter</b>-Load Selected</span><span><b>Esc</b>-Exit</span>',
    onKey: (k, cur, pop) => {
      if (k === 'Enter') { if (!on.size) { toast('Select at least one KOT', true); return true; } taken = true; return false; }
      if (!['Space', '+', '-', '*', '/'].includes(k)) return false;
      if (k === '*') kots.forEach((x) => on.add(x.id)); else if (k === '/') on.clear(); else if (cur) { if (k === '-' || (k === 'Space' && on.has(cur.id))) on.delete(cur.id); else on.add(cur.id); }
      pop.refresh(); return true;
    },
  });
  [...document.querySelectorAll('.marg-pop')].pop()?.classList.add('look-only');   // a tap shows a row, it doesn't load it
  const one = await picked;
  return !one ? null : taken ? kots.filter((k) => on.has(k.id)) : [one];   // a double click loads just that KOT
}
export async function billConversion(tableId?: number): Promise<void> {
  const s = entryShell('SALE ENTRY', 'sale', 'Bill No.');
  const closed = new Promise<void>((r) => { s.w.onClose = () => r(); });
  s.head({ date: dmy(today()), type: 'LOCAL' });
  s.w.setFoot('<span><b>Enter</b>-Next</span><span><b>Del</b>-Delete Line</span><span><b>F4</b>-Waiter</span><span><b>End/F10</b>-Save</span><span><b>Esc</b>-Exit</span>');
  let st: Start | null = null, partial = false;
  try {
    for (;;) {
      const id = tableId ?? (await pickTable())?.id;
      if (!id) { s.w.close(); return closed; }
      st = await rest<Start>(`/bill-start/${id}`);
      if (st.kots.length > 1 && st.settings.load_kots === 'S') {
        const some = await pickKots(st.table.name, st.kots);
        if (some) { partial = some.length < st.kots.length; st.kots = some; break; }
        if (tableId) { s.w.close(); return closed; }
        continue;
      }
      if (st.kots.length) break;
      toast(`${st.table.name} has no unbilled KOT`, true);
      st = null;
      if (tableId) { s.w.close(); return closed; }
    }
  } catch (e) { fail(e); s.w.close(); return closed; }
  const b: Start = st;
  const withW = [...b.kots].reverse().find((k) => k.waiter_id), homeK = b.kots.find((k) => k.home_delivery);
  let waiter: Waiter | null = withW ? { id: withW.waiter_id!, name: withW.waiter ?? '', active: 1 } : null;
  let date = today(), no = '', disc = r2(b.kots.reduce((x, k) => x + k.discount, 0)), msg = { remark: '', message: '' }, saving = false, saved = false, pays: Pay[] = [];
  let del = { on: !!homeK, name: homeK?.cust_name ?? '', mobile: homeK?.cust_mobile ?? '', address: homeK?.cust_address ?? '' };
  s.head({ name: `${b.table.code} ${b.table.name}`, no: b.no, waiter: waiter?.name });
  s.lastBills(b.last_bills);
  customerStatus(s, b.table, r2(b.kots.reduce((x, k) => x + k.total, 0)));
  const g = editGrid(s, {
    alter: false, charge: b.table.charge_pct, mark: true, hint: '← key to change Bill No.', onEnd: () => { finish().catch(fail); }, onHint: () => { header().catch(fail); },
    onPaint: (cur) => { s.value(paintFoot(s, g.rows, cur, disc).sub); },
  });
  async function header() {
    const v = await fieldsPop('SALE ENTRY', [{ name: 'no', label: 'Bill No.', value: no || b.no }, { name: 'date', label: 'Date', value: dmy(date), date: true }], { width: '360px' });
    if (v) { no = v.no.toUpperCase() === b.no ? no : v.no.toUpperCase(); date = v.date; s.head({ no: no || b.no, date: dmy(date) }); }
    g.paint();
  }
  async function askMessage() {
    const v = await fieldsPop('MESSAGE', [{ name: 'remark', label: 'Bill Remark', value: msg.remark }, { name: 'message', label: 'Todays Message', value: msg.message }],
      { width: '860px', foot: '<span>Use Bill Remark "BY HAND","URGENT" or "IMPORTANT" for BILL AUDIT preference</span><span class="touch-only"><b>Enter</b>-Next</span>' });
    if (v) msg = v as typeof msg;
    return !!v;
  }
  async function finish() {
    if (saving || saved) return;
    if (!g.rows.some((r) => r.item_id)) { toast('Enter at least one item', true); return; }
    saving = true;
    try {
      const d = await askDelivery(del);
      if (!d) return;
      del = d;
      const n = await askDiscount(s, g.rows, disc);
      if (n == null) return;
      disc = n;
      const t = paintFoot(s, g.rows, undefined, disc);
      s.value(t.total);
      for (;;) {
        const p = await payments(t.total, pays);
        if (!p) return;
        pays = p;
        paintLevies(s, { total: t.total, received: Math.min(t.total, r2(p.reduce((x, y) => x + y.amount, 0))) });
        const a = await greenAsk('Save Changes');
        if (a === 'Yes') break;
        if (a === 'No') { s.w.close(); return; }
        paintLevies(s, null);
      }
      const res = await rest<{ id: number; no: string; refund: number }>('/bills', 'POST', {
        table_id: b.table.id, waiter_id: waiter?.id || null, no, date, discount: disc, bill_remark: msg.remark, message: msg.message, home_delivery: del.on, cust_name: del.name, cust_mobile: del.mobile, cust_address: del.address,
        machine: machine(), partial, kots: b.kots.map((k) => ({ id: k.id, rev: k.rev })), lines: g.rows.filter((r) => r.item_id).map((r) => ({ item_id: r.item_id, qty: r.qty, rate: r.rate, kot_id: r.kot_id })), payments: pays,
      });
      saved = true;
      s.head({ no: res.no });
      changed();
      if (res.refund) toast(`Refund ${f2(res.refund)}`);
      await printBillBar(res.id, b.settings, b.kots);
      s.w.close();
    } catch (e) { fail(e); if (saved) s.w.close(); } finally {
      saving = false;
      if (!saved && s.w.el.isConnected) { paintLevies(s, null); g.focus(); }
    }
  }
  s.w.onKey = (e, k) => {
    if (saving) return true;
    if (k === 'F4') { pickWaiter(waiter?.id ?? null).then((w) => { if (w) { waiter = w.id ? w : null; s.head({ waiter: waiter?.name ?? '' }); } g.paint(); }).catch(fail); return true; }
    return g.key(e, k);
  };
  s.w.beforeEsc = async () => saved || margConfirm('Exit W/o Save');
  tools(s, () => tapSave(s));
  g.rows.splice(0, 0, ...b.kots.flatMap((k) => k.lines.map((l) => ({ item_id: l.item_id, name: l.item_name.toUpperCase(), qty: l.qty, rate: l.rate, gst: l.tax_pct, mrp: l.mrp, kot_id: k.id }))));
  g.focus();
  if (await askMessage()) g.focus();
  return closed;
}

// ------------------------------------------------------------------ MODE OF PAYMENT
const isCash = (m: Ledger) => m.group_name === 'Cash-in-hand';
const RANK = ['CREDIT CARD 2', 'CREDIT CARD', 'MARGPAY [UN-REGISTER]'];
const rank = (m: Ledger) => (isCash(m) ? -1 : RANK.includes(m.name.toUpperCase()) ? RANK.indexOf(m.name.toUpperCase()) : 9);
function payments(bill: number, was: Pay[]): Promise<Pay[] | null> {
  return new Promise((resolve, reject) => {
    (async () => {
      const load = async () => (await api<Ledger[]>('/payment-modes')).sort((a, b) => rank(a) - rank(b));
      let modes = await load(), sel = 0, edit = false;
      const pays = new Map<number, Pay>(was.map((p) => [p.ledger_id, { ...p }]));
      const w = margPop('MODE OF PAYMENT', '<span><b>F2</b>-New</span><span><b>Enter</b>-Modify</span><span><b>End/F10</b>-Save</span><span><b>Del</b>-Clear</span><span><b>?</b>-Search</span><span><b>Tab</b>-Multiple Select</span><span><b>Esc</b>-Back</span>', '960px');
      w.el.classList.add('rest', 'rest-pay');
      const box = h('div', { class: 'pay' });
      w.body.append(box);
      const get = (id: number) => pays.get(id) ?? { ledger_id: id, amount: 0, remark: '', detail: '' };
      const sum = () => r2([...pays.values()].reduce((x, p) => x + p.amount, 0));
      const nm = (m: Ledger) => m.name.toUpperCase();
      let done = false;
      const finish = (v: Pay[] | null) => { if (done) return; done = true; w.close(); resolve(v); };
      const draw = () => {
        const m = modes[sel], p = get(m.id), got = sum(), left = r2(bill - got);
        const f = (n: keyof Pay, v: string, tail = '') => (edit ? `<input data-f="${n}" value="${esc(v)}" autocomplete="off" ${n === 'amount' ? 'inputmode="decimal"' : ''}>${tail}` : `<b>${esc(v)}</b>`);
        box.innerHTML = `<div class="modes">${modes.map((x, i) => `<div data-i="${i}" class="${i === sel ? 'sel' : ''}"><span>${esc(nm(x))}</span><b>${get(x.id).amount ? f2(get(x.id).amount) : ''}</b></div>`).join('')}</div>
          <div class="right"><div class="ent"><div>${esc(nm(m))}</div><label>Amount :</label><div>${f('amount', edit || p.amount ? f2(p.amount || Math.max(0, left)) : '', ` <em>[${f2(Math.max(0, r2(left + p.amount)))}]</em>`)}</div><label>Remark :</label><div>${f('remark', p.remark)}</div><label>Detail :</label><div>${f('detail', p.detail)}</div></div>
          <div class="tot"><div><span>Bill Amount :</span><b>${f2(bill)}</b></div><div><span>Payment Received:</span><b>${f2(got)}</b></div><div><span>Service Charges :</span><b>0.00</b></div>
          <div class="${left < 0 ? 'refund' : 'pend'}"><span>${left < 0 ? 'Refund' : 'Pending'}</span><b>${f2(Math.abs(left))}</b></div><button type="button" data-save>Save (End)</button></div></div>`;
        const a = box.querySelector('input'); a?.focus(); a?.select();
      };
      const take = () => {
        const g = (n: string) => (box.querySelector(`[data-f=${n}]`) as HTMLInputElement).value.trim(), n = r2(Number(g('amount') || 0));
        if (!(n >= 0)) { toast('Enter the amount', true); return false; }
        const id = modes[sel].id;
        if (n) pays.set(id, { ledger_id: id, amount: n, remark: g('remark'), detail: g('detail') }); else pays.delete(id);
        edit = false;
        return true;
      };
      const save = async () => {
        if (edit && !take()) return;
        draw();
        const cash = r2(modes.filter(isCash).reduce((x, m) => x + get(m.id).amount, 0)), over = r2(sum() - bill);
        if (over > cash) { toast('Card / online payment is more than the bill — only cash can be refunded', true); return; }
        const left = r2(bill - sum());
        if (left > 0 && !(await margConfirm(`Pending ${f2(left)} — save as credit ?`, false))) return;
        finish([...pays.values()]);
      };
      box.addEventListener('click', (e) => {
        const t = e.target as HTMLElement, d = t.closest('[data-i]') as HTMLElement | null;
        if (t.closest('[data-save]')) { save().catch(fail); return; }
        if (d) { if (edit && !take()) return; sel = Number(d.dataset.i); edit = true; draw(); }
      });
      w.onClose = () => finish(null);
      w.onKey = (e, k) => {
        if (k === 'End' || k === 'F10' || k === 'Ctrl+W') { save().catch(fail); return true; }
        if (edit) {
          const f = (e.target as HTMLElement).dataset?.f, next = { amount: 'remark', remark: 'detail' }[f ?? ''];
          if (k === 'Enter' || k === 'Tab' || k === 'ArrowDown') { if (next) { const i = box.querySelector(`[data-f=${next}]`) as HTMLInputElement; i.focus(); i.select(); } else if (take()) draw(); return true; }
          if (k === 'Escape') { edit = false; draw(); return true; }
          return false;
        }
        if (k === 'ArrowDown' || k === 'ArrowUp') { sel = (sel + (k === 'ArrowDown' ? 1 : -1) + modes.length) % modes.length; draw(); return true; }
        if (k === 'Enter') { edit = true; draw(); return true; }
        if (k === 'Delete') { pays.delete(modes[sel].id); draw(); return true; }
        if (k === 'F2') { if (canAction('ledger.add')) ledgerForm().then(async (l) => { if (l) { modes = await load(); draw(); } }).catch(fail); else toast('Access denied for your role', true); return true; }
        if (k === 'Escape') { finish(null); return true; }
        if (/^\d$/.test(k)) { edit = true; draw(); return false; }   // typing a digit starts the amount
        if (k.length === 1) { const i = modes.findIndex((m, x) => x !== sel && nm(m).startsWith(k)); if (i >= 0) { sel = i; draw(); } return true; }
        return false;
      };
      draw();
    })().catch(reject);
  });
}

// ------------------------------------------------------------------ GST INVOICE
interface Inv {
  no: string; date: string; created_at: string; party: string; walkin_name: string; table_name: string | null; taxable: number; tax: number; cd_amt: number; round_off: number; net: number; user_name: string | null; waiter: string | null;
  walkin_mobile: string; walkin_address: string; message: string | null; groups: { kot_no: string; date: string; lines: { item_name: string; qty: number; rate: number; taxable: number }[] }[];
}
export async function printBillBar(id: number, set: { terms: string; thanks: string }, kots: Kot[] = []) {
  const v = await rest<Inv>(`/bills/${id}`), cgst = r2(v.tax / 2);
  const slip: Slip = {
    title: 'GST INVOICE', shop: company().name, address: company().address1, gstin: company().gstin, table: v.table_name ?? v.party, no: v.no, cust: v.walkin_name, date: dmy(v.date), time: v.created_at.slice(11, 16),
    groups: v.groups.map((x) => ({ head: x.kot_no ? `${x.kot_no}    ${dmy(x.date)}` : '', lines: x.lines.map((l) => ({ name: l.item_name, qty: l.qty, rate: l.rate, amt: l.taxable })) })),
    taxable: v.taxable, sgst: r2(v.tax - cgst), cgst, discount: v.cd_amt, round: v.round_off, total: v.net, terms: set.terms, thanks: v.message || set.thanks,
  };
  const lines = v.groups.flatMap((x) => x.lines).map((l) => ({ item_name: l.item_name, qty: l.qty, is_deleted: 0 }));
  await printingBar('Invoice', (what) => (what === 'Invoice' ? slipHtml(slip) : what === 'Estm.' ? slipHtml({ ...slip, title: 'ESTIMATE' }) : what === 'Packing Slip'
    ? packingSlip(company().name, { ...(kots[0] ?? {}), kot_no: [...new Set(v.groups.map((x) => x.kot_no).filter(Boolean))].join(', '), table_name: slip.table, date: v.date, created_at: v.created_at, waiter: v.waiter, lines } as unknown as Kot) : null));
}
/** Reprint from the bill audit list. */
export async function reprintBill(id: number) {
  await printBillBar(id, (await rest<{ settings: { terms: string; thanks: string } }>('/settings')).settings);
}
export { totalsOf };
