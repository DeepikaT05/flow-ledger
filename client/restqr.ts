// QR menu inside the ERP: what guests sent (QR ORDERS), how items show on the menu, and the QR codes to print.
import qrcode from 'qrcode-generator';
import { esc, h, openWin, toast } from './ui.ts';
import { margBar, margConfirm, popList } from './margui.ts';
import { can } from './session.ts';
import { printHtml } from './billing.ts';
import { rest, f2, dmy, hm, fail, changed, titleAsk, fieldsPop, type Kot } from './restcommon.ts';
import { kotView, pickWaiter } from './restkot.ts';
import { company } from './restaurant.ts';

interface Access { menu_on: number; guest_order: number; guest_approval: number; staff_order: number }
interface QOrder {
  id: number; kind: 'ORDER' | 'WAITER' | 'BILL'; table_id: number; table_code: string; table_name: string; cust_name: string; cust_mobile: string; note: string; lines: { name: string; qty: number; rate: number; amount: number }[];
  total: number; status: 'new' | 'accepted' | 'rejected'; reason: string; handled_by: string; handled_at: string | null; created_at: string; kot_id: number | null; kot_no: string | null;
}
const KIND = { ORDER: 'ORDER', WAITER: 'CALL WAITER', BILL: 'ASK FOR BILL' };
const CLOSED = 'The QR menu is closed. SuperAdmin opens it in the admin panel → QR Menu';

// ------------------------------------------------------------------ QR ORDERS
export async function qrOrders(): Promise<void> {
  const w = openWin('QR ORDERS', 'full', '<span><b>Enter</b>-Accept/Reject</span><span><b>F2</b>-Open KOT</span><span><b>F5</b>-Refresh</span><span><b>Esc</b>-Exit</span>');
  w.el.classList.add('marg', 'rest', 'rest-qr');
  const scr = h('div', { class: 'marg-screen' });
  scr.innerHTML = '<div class="qo-top"></div><div class="qo-rows"><table><thead><tr><th>TIME</th><th>TABLE</th><th>TYPE</th><th>ORDER</th><th>CUSTOMER</th><th class="n">AMOUNT</th><th>STATUS</th></tr></thead><tbody></tbody></table></div>';
  scr.prepend(margBar('QR ORDERS'));
  w.body.append(scr);
  const $ = (q: string) => scr.querySelector(q) as HTMLElement;
  let list: QOrder[] = [], cur = 0, last = '', busy = false;
  const state = (o: QOrder) => (o.status === 'new' ? 'WAITING' : o.status === 'rejected' ? `REJECTED : ${o.reason}` : `${o.kot_no ?? 'DONE'} BY ${o.handled_by}`);
  const draw = () => {
    $('tbody').innerHTML = list.map((o, i) => `<tr data-i="${i}" class="${o.status}${i === cur ? ' sel' : ''}"><td>${hm(o.created_at)}</td><td><b>${esc(o.table_code)}</b> ${esc(o.table_name)}</td><td>${KIND[o.kind]}</td>
      <td class="it">${o.lines.map((l) => `${l.qty} x ${esc(l.name)}`).join('<br>')}${o.note ? `<em>NOTE : ${esc(o.note)}</em>` : ''}</td><td>${esc([o.cust_name, o.cust_mobile].filter(Boolean).join(' '))}</td><td class="n">${o.total ? f2(o.total) : ''}</td><td>${esc(state(o))}</td></tr>`).join('')
      || '<tr><td colspan="7" class="none">No order has come from the QR menu yet</td></tr>';
    $('tr.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const load = async () => {
    const r = await rest<{ access: Access; orders: QOrder[] }>('/qr/orders'), key = JSON.stringify(r);
    if (key === last) return;
    const id = list[cur]?.id;
    last = key; list = r.orders;
    cur = Math.max(0, list.findIndex((o) => o.id === id));
    const a = r.access;
    $('.qo-top').textContent = !a.menu_on ? CLOSED : `GUEST ORDER : ${!a.guest_order ? 'NOT ALLOWED (menu only)' : a.guest_approval ? 'ACCEPTED HERE FIRST' : 'DIRECT TO KITCHEN'}   |   EMPLOYEE ORDER : ${a.staff_order ? 'ALLOWED' : 'NOT ALLOWED'}`;
    draw();
  };
  const refresh = () => { if (!busy) load().catch(() => undefined); };
  const open = async () => { const o = list[cur]; if (o?.kot_id) await kotView([o.kot_id], 0); };
  const enter = async () => {
    const o = list[cur];
    if (!o || busy) return;
    if (o.status !== 'new') { await open(); return; }
    busy = true;
    try {
      const title = `${o.table_name} : ${KIND[o.kind]}${o.total ? ` ${f2(o.total)}` : ''}`;
      if (o.kind !== 'ORDER') { if (await titleAsk(title, ['Done', 'Back']) === 'Done') await rest(`/qr/orders/${o.id}/accept`, 'POST', {}); } else {
        const a = await titleAsk(title, ['Accept', 'Reject', 'Back']);
        if (a === 'Accept') {
          const wt = await pickWaiter(null);
          if (!wt) return;
          const r = await rest<{ kot: Kot }>(`/qr/orders/${o.id}/accept`, 'POST', { waiter_id: wt.id || null });
          toast(`${r.kot.kot_no} sent to the kitchen`);
        }
        if (a === 'Reject') {
          const v = await fieldsPop('REJECT ORDER', [{ name: 'reason', label: 'Remark', width: '340px' }], { width: '520px', foot: '<span>The guest sees this remark</span><span><b>Enter</b>-Next</span>', check: (x) => (x.reason ? undefined : 'Remark is required') });
          if (v) await rest(`/qr/orders/${o.id}/reject`, 'POST', v);
        }
      }
      changed();
    } catch (e) { fail(e); } finally { busy = false; last = ''; await load().catch(fail); }
  };
  const timer = window.setInterval(refresh, 3000);
  const closed = new Promise<void>((r) => { w.onClose = () => { clearInterval(timer); r(); }; });
  $('tbody').addEventListener('click', (e) => { const tr = (e.target as HTMLElement).closest('tr[data-i]') as HTMLElement | null; if (!tr || busy) return; cur = Number(tr.dataset.i); draw(); enter().catch(fail); });
  w.onKey = (_e, k) => {
    const mv: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
    if (k in mv) { cur = Math.max(0, Math.min(list.length - 1, cur + mv[k])); draw(); return true; }
    if (k === 'Enter') { enter().catch(fail); return true; }
    if (k === 'F2') { open().catch(fail); return true; }
    if (k === 'F5') { last = ''; load().catch(fail); return true; }
    return false;
  };
  await load();
  return closed;
}

// ------------------------------------------------------------------ QR MENU ITEMS
interface QItem { id: number; name: string; grp: string; sale_rate: number; hidden: number; sold_out: number; food: string; about: string }
const FOODS = ['', 'VEG', 'EGG', 'NON-VEG'];
export async function qrItems(): Promise<void> {
  const load = () => rest<QItem[]>('/qr/items'), master = can('masters.item');
  await popList<QItem>({
    title: 'QR MENU ITEMS', rows: await load(), search: (i) => `${i.name} ${i.grp}`, width: '980px', height: '80vh',
    cols: [{ title: 'NAME', get: (i) => i.name.toUpperCase(), width: '40%' }, { title: 'GROUP', get: (i) => i.grp || '-', width: '20%' }, { title: 'RATE', get: (i) => f2(i.sale_rate), num: true, width: '12%' }, { title: 'FOOD', get: (i) => i.food || '-', width: '12%' },
      { title: 'ON MENU', get: (i) => (i.hidden || !i.sale_rate ? 'NO' : i.sold_out ? 'SOLD OUT' : 'YES'), width: '16%' }],
    rowCls: (i) => (i.hidden || i.sold_out || !i.sale_rate ? 'due' : ''),
    detail: (i) => (i ? `<div style="grid-column:1/-1">${i.sale_rate ? esc(i.about || 'No description') : 'Not shown : enter a sale rate in the item master'}</div>` : ''),
    foot: `<span><b>F4</b>-Sold Out Y/N</span>${master ? '<span><b>F6</b>-Show/Hide</span><span><b>F7</b>-Veg/Non-Veg</span><span><b>F3</b>-Description</span>' : ''}<span><b>Esc</b>-Exit</span>`,
    onKey: (k, i, pop) => {
      if (!['F3', 'F4', 'F6', 'F7', 'Enter'].includes(k)) return false;
      if (!i || (k !== 'F4' && !master)) return true;
      const set = async (b: Partial<QItem>) => { await rest(`/qr/items/${i.id}`, 'PUT', b); Object.assign(i, b); pop.refresh(); };
      if (k === 'F4') set({ sold_out: i.sold_out ? 0 : 1 }).catch(fail);
      else if (k === 'F6') set({ hidden: i.hidden ? 0 : 1 }).catch(fail);
      else if (k === 'F7') set({ food: FOODS[(FOODS.indexOf(i.food) + 1) % FOODS.length] }).catch(fail);
      else fieldsPop(i.name.toUpperCase(), [{ name: 'food', label: 'Food', options: FOODS, value: i.food }, { name: 'about', label: 'Description', value: i.about, width: '420px' }], { width: '620px' }).then((v) => (v ? set(v) : undefined)).catch(fail);
      return true;
    },
  });
}

// ------------------------------------------------------------------ Print QR Codes
interface Code { id: number; code: string; name: string; token: string }
const qrSvg = (text: string) => { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 1, margin: 0, scalable: true }); };
export async function qrCodes(): Promise<void> {
  let r = await rest<{ access: Access; menu: string; tables: Code[] }>('/qr/codes', 'POST', {});
  if (!r.access.menu_on) toast(CLOSED, true);
  let base = location.origin;
  if (/^(localhost|127\.|\[::1\])/.test(location.hostname)) {
    const v = await fieldsPop('ADDRESS OF THIS SERVER', [{ name: 'u', label: 'Address', value: '', width: '340px' }], {
      width: '560px', foot: '<span>A guest\'s phone cannot open "localhost" : type the address phones use, like https://erp.example.com</span>', check: (x) => (/^https?:\/\/[^\s/]+$/.test(x.u.replace(/\/+$/, '')) ? undefined : 'Type the address with http:// or https://') });
    if (!v) return;
    base = v.u.replace(/\/+$/, '');
  }
  const rows = (): Code[] => [{ id: 0, code: 'MENU', name: 'MENU ONLY (NO TABLE)', token: r.menu }, ...r.tables];
  const url = (c: Code) => `${base}/qr.html?t=${c.token}`;
  const card = (c: Code) => `<div class="qrcard"><b>${esc(company().name.replace(/-\d{3}$/, ''))}</b><div class="q">${qrSvg(url(c))}</div><strong>${c.id ? esc(c.name) : 'OUR MENU'}</strong><span>${c.id && r.access.guest_order ? 'Scan to see the menu and order' : 'Scan to see the menu'}</span></div>`;
  // six cards on an A4 page
  const print = (list: Code[]) => printHtml(Array.from({ length: Math.ceil(list.length / 6) }, (_x, i) => `<div class="qrcards">${list.slice(i * 6, i * 6 + 6).map(card).join('')}</div>`).join(''), 1);
  await popList<Code>({
    title: 'QR CODES', rows: rows(), search: (c) => `${c.code} ${c.name}`, width: '760px', cols: [{ title: 'CODE', get: (c) => c.code, width: '20%' }, { title: 'TABLE', get: (c) => c.name, width: '80%' }],
    detail: (c) => (c ? `<div class="qrshow">${qrSvg(url(c))}<div>${esc(url(c))}</div></div>` : ''), detailCols: 3,
    foot: '<span><b>Enter</b>-Print This</span><span><b>F10</b>-Print All Tables</span><span><b>F6</b>-New Code (old one stops)</span><span><b>Esc</b>-Exit</span>',
    onKey: (k, c, pop) => {
      if (k === 'Enter' && c) { print([c]); return true; }
      if (k === 'F10') { print(r.tables); return true; }
      if (k === 'F6' && c?.id) {
        margConfirm(`New QR code for ${c.name} ? The printed one stops working`, false).then(async (y) => { if (y) { r = await rest('/qr/codes', 'POST', { renew: c.id }); pop.setRows(rows()); toast(`Print the new QR code of ${c.name}`); } }).catch(fail);
        return true;
      }
      return false;
    },
  });
}
