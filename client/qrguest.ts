// The page behind a table's QR code (public/qr.html). A guest sees the menu and, when SuperAdmin allows it, sends an
// order from the phone; an employee signs in here to take orders. Every rule and every rate is checked by the server (server/qrmenu.ts).
interface Item { id: number; name: string; grp: string; rate: number; gst: number; food: string; about: string; sold_out: number }
interface Menu { name: string; table: { code: string; name: string } | null; welcome: string; can_order: boolean; approval: boolean; can_staff: boolean; items: Item[] }
interface Line { name: string; qty: number; rate: number; amount: number }
interface Order { id: number; at: string; note: string; lines: Line[]; total: number; reason: string; kot_no: string | null; state: string }
interface Staff { name: string; table_id: number | null; tables: { id: number; code: string; name: string; kots: number; amount: number; charge_pct: number }[]; waiters: { id: number; name: string }[]; rates: Record<string, number> }

const app = document.getElementById('app')!;
const token = new URLSearchParams(location.search).get('t') ?? '';
const store = { get: (k: string) => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
const hex = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
const guest = store.get('qr_guest') || hex();
store.set('qr_guest', guest);
let staffKey = store.get(`qr_staff_${token}`);

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const r2 = (n: number) => Math.round(n * 100) / 100;
const rs = (n: number) => `₹${n.toFixed(2).replace(/\.00$/, '')}`;
const cap = (s: string) => s.toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());

let menu: Menu, staff: Staff | null = null, orders: Order[] = [], veg = false, group = '', code = hex(), sending = false;
let tableId = 0, waiterId = 0, note = '', who = store.get('qr_name'), mobile = store.get('qr_mobile');
const cart = new Map<number, number>();

async function api<T>(path = '', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/qr/${encodeURIComponent(token)}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Guest': guest, ...(staffKey ? { 'X-Staff': staffKey } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new Error('No connection — check the internet and try again'); }
  const d = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) throw new Error(res.status === 404 ? 'This QR code is not valid — please ask the staff' : d.error ?? 'Please try again');
  return d;
}
let timer = 0;
function toast(m: string) { const t = document.getElementById('toast')!; t.textContent = m; t.className = 'show'; clearTimeout(timer); timer = window.setTimeout(() => { t.className = ''; }, 3500); }
const fail = (e: unknown) => toast((e as Error).message);

// ---------------------------------------------------------------- rates and totals (the server works them out again)
const canOrder = () => (staff ? true : menu.can_order);
const table = () => staff?.tables.find((t) => t.id === tableId);
/** An employee may order for any table, and each table has its own Extra Charge %. */
const rateOf = (i: Item) => (staff && staff.rates[i.id] != null ? r2(staff.rates[i.id] * (1 + (table()?.charge_pct ?? 0) / 100)) : i.rate);
function totals() {
  let net = 0, tax = 0, qty = 0;
  for (const [id, n] of cart) { const i = menu.items.find((x) => x.id === id)!, a = r2(n * rateOf(i)); net = r2(net + a); tax = r2(tax + r2(a * i.gst / 100)); qty += n; }
  return { net, tax, qty, total: Math.round(r2(net + tax)) };
}

// ---------------------------------------------------------------- the menu
function frame() {
  document.title = `${menu.name} — Menu`;
  app.innerHTML = `<header class="top"><h1>${esc(menu.name)}</h1><p>${esc(menu.welcome)}</p><div class="row">${menu.table ? `<span class="tag">${esc(cap(menu.table.name))}</span>` : ''}
      ${menu.can_order && !staff ? '<button type="button" data-a="waiter">Call waiter</button><button type="button" data-a="bill">Ask for bill</button>' : ''}</div></header>
    <div id="staff"></div>
    <div class="tools"><div class="find"><input type="search" id="q" placeholder="Search the menu" aria-label="Search the menu"><label class="veg"${menu.items.some((i) => i.food) ? '' : ' hidden'}><input type="checkbox" id="veg">Veg only</label></div><div class="chips" id="chips"></div></div>
    <main id="list"></main>
    <p class="empty">${!staff && !menu.can_order ? 'To order, please tell the staff.<br>' : ''}${menu.can_staff && !staff ? '<button type="button" class="link" data-a="login">Staff sign in</button>' : ''}</p><div id="foot"></div>`;
  const q = document.getElementById('q') as HTMLInputElement, v = document.getElementById('veg') as HTMLInputElement;
  v.checked = veg;
  q.addEventListener('input', list);
  v.addEventListener('change', () => { veg = v.checked; list(); });
  staffBar(); list(); foot();
}
const FOOD: Record<string, [string, string]> = { VEG: ['', 'Veg'], EGG: ['egg', 'Egg'], 'NON-VEG': ['nv', 'Non-veg'] };
const foodMark = (f: string) => (FOOD[f] ? `<span class="food ${FOOD[f][0]}" role="img" aria-label="${FOOD[f][1]}"></span>` : '');
const stepper = (i: { id: number; name: string }, n: number) => `<span class="step"><button type="button" data-a="less" data-id="${i.id}" aria-label="One less ${esc(i.name)}">−</button><span aria-live="polite">${n}</span><button type="button" data-a="more" data-id="${i.id}" aria-label="One more ${esc(i.name)}">+</button></span>`;
function action(i: Item) {
  if (i.sold_out) return '<span class="sold">Sold out</span>';
  if (!canOrder()) return '';
  const n = cart.get(i.id) ?? 0;
  return n ? stepper(i, n) : `<button type="button" class="add" data-a="more" data-id="${i.id}" aria-label="Add ${esc(i.name)}">Add</button>`;
}
function list() {
  const q = (document.getElementById('q') as HTMLInputElement).value.trim().toLowerCase();
  const seen = menu.items.filter((i) => (!veg || i.food === 'VEG') && (!q || `${i.name} ${i.grp} ${i.about}`.toLowerCase().includes(q)));
  const groups = [...new Set(seen.map((i) => i.grp))];
  if (group && !groups.includes(group)) group = '';
  document.getElementById('chips')!.innerHTML = groups.length < 2 && !group ? '' : ['', ...groups].map((g) => `<button type="button" data-a="group" data-g="${esc(g)}" aria-pressed="${g === group}">${esc(g ? cap(g) : 'All')}</button>`).join('');
  document.getElementById('list')!.innerHTML = groups.filter((g) => !group || g === group).map((g) => `<section class="grp"><h2>${esc(cap(g))}</h2>${seen.filter((i) => i.grp === g)
    .map((i) => `<article class="item${i.sold_out ? ' off' : ''}"><div><h3>${foodMark(i.food)}${esc(cap(i.name))}</h3>${i.about ? `<p>${esc(i.about)}</p>` : ''}<div class="rate">${rs(rateOf(i))}</div></div><div data-act="${i.id}">${action(i)}</div></article>`).join('')}</section>`).join('')
    || `<p class="empty">${menu.items.length ? 'Nothing found. Try another word.' : 'The menu is being prepared.'}</p>`;
}
function foot() {
  const t = totals(), f = document.getElementById('foot')!, mine = !staff && menu.can_order && orders.length;
  f.innerHTML = !canOrder() || (!t.qty && !mine) ? '' : `<div class="foot"><div>${mine ? `<button type="button" class="plain" data-a="orders">My orders (${orders.length})</button>` : ''}${t.qty ? `<button type="button" class="main spread" data-a="cart"><span>${t.qty} item${t.qty > 1 ? 's' : ''}</span><span>View order · ${rs(t.total)}</span></button>` : ''}</div></div>`;
}
function change(id: number, by: number) {
  const n = Math.max(0, Math.min(50, (cart.get(id) ?? 0) + by));
  if (n) cart.set(id, n); else cart.delete(id);
  code = hex();   // a changed order is a new order
  const at = document.querySelector(`[data-act="${id}"]`), i = menu.items.find((x) => x.id === id)!;
  if (at) at.innerHTML = action(i);
  foot();
}

// ---------------------------------------------------------------- sheets
let sheet: HTMLDialogElement | null = null;
function open(title: string, body: string) {
  sheet?.remove();
  sheet = document.createElement('dialog');
  sheet.setAttribute('aria-label', title);
  sheet.innerHTML = `<div class="sheet"><header><h2>${esc(title)}</h2><button type="button" class="x" data-a="close" aria-label="Close">✕</button></header>${body}</div>`;
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet!.close(); });
  const mine = sheet;
  sheet.addEventListener('close', () => { mine.remove(); if (sheet === mine) sheet = null; });
  document.body.append(sheet);
  sheet.showModal();
}
const keep = () => { const v = (n: string) => sheet?.querySelector<HTMLInputElement>(`[name=${n}]`)?.value.trim(); note = v('note') ?? note; who = v('who') ?? who; mobile = v('mobile') ?? mobile; };
function cartSheet() {
  keep();
  if (!cart.size) { sheet?.close(); return; }
  const t = totals();
  const rows = [...cart].map(([id, n]) => { const i = menu.items.find((x) => x.id === id)!; return `<div class="line"><b>${esc(cap(i.name))}</b>${stepper(i, n)}<span class="n">${rs(r2(n * rateOf(i)))}</span></div>`; }).join('');
  const place = staff ? `Send KOT${table() ? ` · ${esc(table()!.code)}` : ''}` : 'Place order';
  open(staff ? 'KOT' : 'Your order', `${rows}<div class="sum"><span>Items</span><span>${rs(t.net)}</span><span>GST</span><span>${rs(t.tax)}</span><span class="t">Total</span><span class="t">${rs(t.total)}</span></div>
    <label class="fld">Note for the kitchen (optional)<textarea name="note" rows="2" maxlength="200" placeholder="Less spicy, no onion…">${esc(note)}</textarea></label>
    ${staff ? '' : `<label class="fld">Your name (optional)<input name="who" maxlength="60" autocomplete="name" value="${esc(who)}"></label><label class="fld">Mobile number (optional)<input name="mobile" type="tel" inputmode="tel" maxlength="15" autocomplete="tel" value="${esc(mobile)}"></label>
    <p class="hint">${menu.approval ? 'The restaurant accepts your order first, then cooking starts.' : 'Your order goes straight to the kitchen.'} You pay the restaurant with your bill.</p>`}
    <p class="err" role="alert"></p><button type="button" class="main" style="width:100%" data-a="send">${place}</button>`);
}
const STATE: Record<string, string> = { new: 'Sent — waiting for the restaurant', cooking: 'Accepted — being prepared', ready: 'Ready / served', billed: 'Billed', rejected: 'Not accepted', cancelled: 'Cancelled' };
function ordersSheet() {
  open('My orders', orders.map((o) => `<div class="ord"><div class="h"><span class="st ${esc(o.state)}">${esc(STATE[o.state] ?? o.state)}</span><span>${rs(o.total)}</span></div>${o.reason ? `<p>${esc(o.reason)}</p>` : ''}<ul>${o.lines.map((l) => `<li>${l.qty} × ${esc(cap(l.name))}</li>`).join('')}</ul><p class="hint">${esc(o.at.slice(11, 16))}${o.kot_no ? ` · ${esc(o.kot_no)}` : ''}${o.note ? ` · ${esc(o.note)}` : ''}</p></div>`).join('')
    + '<p class="hint">Orders sent from this phone. The total with every order of the table is on the bill.</p>');
}
async function send() {
  if (sending) return;
  keep();
  const err = sheet!.querySelector('.err')!, btn = sheet!.querySelector<HTMLButtonElement>('[data-a=send]')!;
  if (staff && !tableId) { err.textContent = 'Choose the table first (at the top of the page)'; return; }
  sending = true; btn.disabled = true; err.textContent = '';
  const lines = [...cart].map(([id, qty]) => ({ id, qty }));
  try {
    // The same code is sent again after a lost connection, so one order is never made twice.
    if (staff) {
      const o = await api<Order>('/kot', { code, table_id: tableId, waiter_id: waiterId || null, note, lines });
      toast(`${o.kot_no} sent to the kitchen`);
      loadStaff().catch(() => undefined);
    } else {
      const o = await api<Order>('/order', { code, guest, name: who, mobile, note, lines });
      store.set('qr_name', who); store.set('qr_mobile', mobile);
      toast(o.state === 'new' ? 'Order sent to the restaurant' : 'Order sent to the kitchen');
      await poll();
    }
    cart.clear(); note = ''; code = hex();
    sheet?.close(); list(); foot();
    if (!staff) ordersSheet();
  } catch (e) { if (err.isConnected) err.textContent = (e as Error).message; else fail(e); btn.disabled = false; refresh().catch(() => undefined); } finally { sending = false; }
}
/** The menu changed at the counter (sold out, new rate): show it as it is now. */
async function refresh() {
  menu = await api<Menu>();
  for (const id of cart.keys()) { const i = menu.items.find((x) => x.id === id); if (!i || i.sold_out) cart.delete(id); }
  list(); foot();
}
async function poll() {
  if (staff || !menu.can_order) return;
  const was = JSON.stringify(orders);
  orders = await api<Order[]>('/orders');
  if (JSON.stringify(orders) === was) return;
  foot();
  if (sheet?.getAttribute('aria-label') === 'My orders') ordersSheet();
}

// ---------------------------------------------------------------- employees
function staffBar() {
  const at = document.getElementById('staff')!;
  if (!staff) { at.innerHTML = ''; return; }
  at.innerHTML = `<div class="staffbar"><div class="who"><b>${esc(staff.name)}</b><button type="button" data-a="logout">Sign out</button></div>
    <label>Table<select id="tb"><option value="0">Choose table</option>${staff.tables.map((t) => `<option value="${t.id}"${t.id === tableId ? ' selected' : ''}>${esc(t.code)}${t.kots ? ` — ${t.kots} KOT ${rs(t.amount)}` : ''}</option>`).join('')}</select></label>
    <label>Waiter<select id="wt"><option value="0">No waiter</option>${staff.waiters.map((w) => `<option value="${w.id}"${w.id === waiterId ? ' selected' : ''}>${esc(w.name)}</option>`).join('')}</select></label></div>`;
  document.getElementById('tb')!.addEventListener('change', (e) => { tableId = Number((e.target as HTMLSelectElement).value); code = hex(); list(); foot(); });
  document.getElementById('wt')!.addEventListener('change', (e) => { waiterId = Number((e.target as HTMLSelectElement).value); code = hex(); });
}
async function loadStaff() {
  const s = await api<Staff>('/staff');
  if (!staff) { tableId = s.table_id ?? 0; waiterId = s.waiters.find((w) => w.name.toUpperCase() === s.name.toUpperCase())?.id ?? 0; }
  staff = s;
  staffBar();
}
function signedOut() { staffKey = ''; store.set(`qr_staff_${token}`, ''); staff = null; cart.clear(); }
function loginSheet() {
  open('Staff sign in', `<form id="login"><label class="fld">User name<input name="user" autocomplete="username" required></label><label class="fld">Password<input name="pass" type="password" autocomplete="current-password" required></label><p class="err" role="alert"></p><button class="main" style="width:100%">Sign in</button></form>`);
  document.getElementById('login')!.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target as HTMLFormElement, err = f.querySelector('.err')!, val = (n: string) => f.querySelector<HTMLInputElement>(`[name=${n}]`)!.value;
    try {
      staffKey = (await api<{ token: string }>('/login', { name: val('user').trim(), password: val('pass') })).token;
      store.set(`qr_staff_${token}`, staffKey);
      await loadStaff();
      cart.clear(); sheet?.close(); frame();
    } catch (x) { err.textContent = (x as Error).message; }
  });
}

// ---------------------------------------------------------------- start
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('[data-a]') as HTMLElement | null, a = b?.dataset.a, id = Number(b?.dataset.id);
  if (!b || sending) return;
  if (a === 'more' || a === 'less') { change(id, a === 'more' ? 1 : -1); if (b.closest('dialog')) cartSheet(); }
  else if (a === 'group') { group = b.dataset.g!; list(); scrollTo({ top: Math.min(scrollY, (document.querySelector('.tools') as HTMLElement).offsetTop) }); }
  else if (a === 'cart') cartSheet();
  else if (a === 'orders') ordersSheet();
  else if (a === 'send') send();
  else if (a === 'close') { keep(); sheet?.close(); }
  else if (a === 'waiter' || a === 'bill') { (b as HTMLButtonElement).disabled = true; api('/call', { kind: a === 'bill' ? 'BILL' : 'WAITER', guest, code: hex() }).then(() => toast(a === 'bill' ? 'The restaurant was told to bring your bill' : 'The waiter was called')).catch(fail).finally(() => setTimeout(() => { (b as HTMLButtonElement).disabled = false; }, 5000)); }
  else if (a === 'login') loginSheet();
  else if (a === 'logout') api('/logout', {}).catch(() => undefined).finally(() => { signedOut(); frame(); });
});
async function start() {
  menu = await api<Menu>();
  if (staffKey) { try { await loadStaff(); } catch { signedOut(); } }
  await poll().catch(() => undefined);
  frame();
  setInterval(() => { if (!document.hidden) (staff ? loadStaffQuiet() : poll()).catch(() => undefined); }, 6000);
}
/** Refreshes the tables, except while one is being chosen. */
async function loadStaffQuiet() { if (!(document.activeElement instanceof HTMLSelectElement) && !sheet) await loadStaff().catch((e: Error) => { if (/sign in again|not allowed/.test(e.message)) { signedOut(); frame(); toast(e.message); } }); }
start().catch((e) => { app.innerHTML = `<p class="empty">${esc((e as Error).message)}</p>`; });
