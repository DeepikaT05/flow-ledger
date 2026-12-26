// QR menu of a restaurant company: guests open it by scanning a table's QR code (no login), employees sign in on
// the same page to take orders. What each may do is decided by SuperAdmin (admin panel → QR Menu) and checked here on every call.
import type { Express, Request, Response, NextFunction } from 'express';
import { randomBytes } from 'node:crypto';
import { db, sysDb, tx, companyRow, useCompany, activeCompanyId, checkPassword, type Row } from './db.ts';
import { authOf, parseCompanyIds } from './auth.ts';
import { KOT_NEW, KOT_VIEW, computeKot, isRestaurant, need, saveKot, setSetting, settingsOf, tableOf, tableRows, type Actor } from './restaurant.ts';

type Handler = (req: Request, res: Response) => unknown;
type Wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => void;
interface Access { menu_on: number; guest_order: number; guest_approval: number; staff_order: number }
interface Line { item_id: number; name: string; qty: number; rate: number; amount: number }
interface Order extends Row { id: number; kind: string; table_id: number; status: string; cust_name: string; cust_mobile: string; note: string; lines: string; total: number }

const CLOSED: Access = { menu_on: 0, guest_order: 0, guest_approval: 1, staff_order: 0 };
export const qrAccess = (companyId: unknown): Access => ({
  ...CLOSED, ...(sysDb.prepare('SELECT menu_on, guest_order, guest_approval, staff_order FROM qr_access WHERE company_id=?').get(Number(companyId) || 0) as Access | undefined),
});
const staffIds = (companyId: number) => (sysDb.prepare('SELECT user_id FROM qr_order_users WHERE company_id=?').all(companyId) as { user_id: number }[]).map((r) => r.user_id);

const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const r2 = (n: number) => Math.round(n * 100) / 100;
const now = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ');
const secret = () => randomBytes(10).toString('hex');
const key = (v: unknown, what: string) => {
  const s = String(v ?? '');
  if (!/^[0-9a-f]{16,64}$/.test(s)) throw new Error(`${what} is missing — open the menu again`);
  return s;
};
/** A table's own rate: the item's sale rate with the table's Extra Charge %. */
const tableRate = (rate: number, pct: number) => r2(rate * (1 + pct / 100));

// ---------------------------------------------------------------- which QR code was scanned
interface Scan { companyId: number; name: string; access: Access; table: ReturnType<typeof tableOf> | null }
/** "12-ab34…" = company 12 and the code of one of its tables (or of the menu without a table). Opens that company. */
function scan(token: unknown): Scan {
  const [, id, code] = String(token).match(/^(\d{1,9})-([0-9a-f]{20})$/) ?? [];
  const bad = () => new Error('This QR code is not valid any more — please ask the staff');
  const c = id ? companyRow(id) : undefined;
  if (!c || !c.is_restaurant) throw bad();
  useCompany(c.id);
  const t = db.prepare('SELECT id FROM restaurant_tables WHERE qr_token=? AND active=1').get(code) as { id: number } | undefined;
  if (!t && settingsOf().qr_token !== code) throw bad();
  const access = qrAccess(c.id);
  if (!access.menu_on) throw new Error('The QR menu is closed at present — please ask the staff');
  return { companyId: c.id, name: c.name, access, table: t ? tableOf(t.id) : null };
}

// ---------------------------------------------------------------- the menu
interface MenuItem { id: number; name: string; grp: string; rate: number; gst: number; unit: string; food: string; about: string; sold_out: number }
const menuItems = (pct: number): MenuItem[] => (db.prepare(`SELECT i.id, i.name, UPPER(COALESCE(NULLIF(TRIM(i.company),''),'MENU')) AS grp, i.sale_rate AS rate, i.gst_rate AS gst, i.unit,
    COALESCE(q.food,'') AS food, COALESCE(q.about,'') AS about, COALESCE(q.sold_out,0) AS sold_out
  FROM items i LEFT JOIN qr_items q ON q.item_id=i.id WHERE COALESCE(q.hidden,0)=0 AND i.sale_rate>0 ORDER BY grp, i.name`).all() as unknown as MenuItem[])
  .map((i) => ({ ...i, rate: tableRate(i.rate, pct) }));

/** The lines of an order. Only item and quantity come from the phone; names and rates are read here. */
function orderLines(raw: unknown, pct: number): Line[] {
  const want = new Map<number, number>();
  for (const l of Array.isArray(raw) ? raw as { id: unknown; qty: unknown }[] : []) {
    const id = Number(l?.id), qty = Number(l?.qty);
    if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1) throw new Error('Enter the quantity again');
    want.set(id, (want.get(id) ?? 0) + qty);
  }
  if (!want.size) throw new Error('Choose at least one item');
  if (want.size > 60) throw new Error('Too many items in one order');
  const menu = new Map(menuItems(pct).map((i) => [i.id, i]));
  return [...want].map(([id, qty]) => {
    const i = menu.get(id);
    if (!i) throw new Error('An item is not on the menu any more — open the menu again');
    if (i.sold_out) throw new Error(`${i.name} is sold out`);
    if (qty > 50) throw new Error(`${i.name}: up to 50 in one order`);
    return { item_id: id, name: i.name, qty, rate: i.rate, amount: r2(qty * i.rate) };
  });
}

// ---------------------------------------------------------------- orders
const ORDER_SQL = `SELECT q.*, t.code AS table_code, t.name AS table_name, k.kot_no, k.status AS kot_status
  FROM qr_orders q JOIN restaurant_tables t ON t.id=q.table_id LEFT JOIN kots k ON k.id=q.kot_id`;
const withLines = (o: Row) => ({ ...o, lines: JSON.parse(String(o.lines)) as Line[] });
const orderBy = (code: string) => db.prepare(`${ORDER_SQL} WHERE q.code=?`).get(code) as Order | undefined;
/** What the guest's phone may see of an order. */
const guestView = (o: Row) => ({
  id: o.id, kind: o.kind, at: o.created_at, note: o.note, lines: JSON.parse(String(o.lines)) as Line[], total: o.total, reason: o.reason, kot_no: o.kot_no,
  state: o.status !== 'accepted' ? o.status : o.kind !== 'ORDER' ? 'done' : { pending: 'cooking', cleared: 'ready', billed: 'billed', cancelled: 'cancelled' }[String(o.kot_status)] ?? 'cooking',
});
function addOrder(o: { code: string; kind: string; table_id: number; guest: string; name?: string; mobile?: string; note?: string; lines?: Line[] }): number {
  const total = o.lines ? computeKot(o.lines, 0).total : 0;
  return Number(db.prepare('INSERT INTO qr_orders (code,kind,table_id,guest,cust_name,cust_mobile,note,lines,total,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(o.code, o.kind, o.table_id, o.guest, o.name ?? '', o.mobile ?? '', o.note ?? '', JSON.stringify(o.lines ?? []), total, now()).lastInsertRowid);
}
/** A QR order goes to the kitchen: it becomes a KOT like any other. */
function toKot(id: number, a: Actor, by: string, waiter_id?: unknown) {
  const o = db.prepare('SELECT * FROM qr_orders WHERE id=?').get(id) as unknown as Order;
  const k = saveKot(a, { table_id: o.table_id, waiter_id, machine: 'QR MENU', cust_name: o.cust_name.toUpperCase(), cust_mobile: o.cust_mobile, note: o.note, lines: JSON.parse(o.lines) });
  db.prepare("UPDATE qr_orders SET status='accepted', kot_id=?, handled_by=?, handled_at=? WHERE id=?").run(k.id, by, now(), id);
  return k;
}
const GUEST: Actor = { userId: null, name: 'QR GUEST', role: 'QR MENU', isSuper: false, perms: new Set(['sale.challan']) };
/** Stops a phone (or a photo of the QR code) from flooding the kitchen. */
function limit(tableId: number, kind: string) {
  const at = (min: number) => new Date(Date.now() - min * 60000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ');
  const n = (sql: string, ...p: (string | number)[]) => (db.prepare(`SELECT COUNT(*) AS n FROM qr_orders WHERE table_id=? AND guest NOT LIKE 'staff%' AND ${sql}`).get(tableId, ...p) as { n: number }).n;
  if (kind === 'ORDER' && (n("kind='ORDER' AND status='new'") >= 5 || n("kind='ORDER' AND created_at>=?", at(5)) >= 6)) throw new Error('Many orders were just sent from this table — please wait a little or call the staff');
}

// ---------------------------------------------------------------- employees on the QR page
/** Signed in on the QR page only: this is not an ERP session and opens nothing else. */
const staff = new Map<string, { userId: number; companyId: number; until: number }>();
const fails = new Map<string, { n: number; until: number }>();
const WAIT = 5 * 60000, SHIFT = 12 * 3600000;
const sweep = <T extends { until: number }>(m: Map<string, T>) => { for (const [k, v] of m) if (v.until < Date.now()) m.delete(k); };
function phoneOf(req: Request): string {
  const at = req.socket.remoteAddress ?? '';
  // Behind the server's own web server the real address is the last one that it added.
  return /^(::1|127\.|::ffff:127\.)/.test(at) ? String(req.headers['x-forwarded-for'] ?? at).split(',').pop()!.trim() : at;
}
/** The employee, when SuperAdmin allows them to order here; re-read on every call so a change works at once. */
function mayOrder(userId: number, s: Scan): { id: number; name: string } {
  const u = sysDb.prepare('SELECT u.id, u.name, u.company_ids, r.is_super FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?').get(userId) as { id: number; name: string; company_ids: string; is_super: number } | undefined;
  const companies = parseCompanyIds(u?.company_ids);
  if (!u || !s.access.staff_order || (!u.is_super && (!staffIds(s.companyId).includes(u.id) || (companies.length && !companies.includes(s.companyId))))) {
    throw new Error('You are not allowed to take orders from the QR menu — ask SuperAdmin');
  }
  return { id: u.id, name: u.name };
}
function staffOf(req: Request, s: Scan) {
  const t = staff.get(String(req.headers['x-staff'] ?? ''));
  if (!t || t.until < Date.now() || t.companyId !== s.companyId) throw new Error('Please sign in again');
  return mayOrder(t.userId, s);
}

export function registerQrRoutes(app: Express, h: Wrap) {
  // ================================================================ the page behind the QR code (no ERP login)
  const Q = '/api/qr/:token';
  const pub = (fn: (s: Scan, req: Request) => unknown) => h((req, res) => { res.setHeader('Cache-Control', 'no-store'); return fn(scan(req.params.token), req); });

  app.get(Q, pub((s) => ({
    name: s.name, table: s.table && { code: s.table.code, name: s.table.name }, welcome: settingsOf().qr_welcome,
    can_order: !!(s.table && s.access.guest_order), approval: !!s.access.guest_approval, can_staff: !!s.access.staff_order,
    items: menuItems(s.table?.charge_pct ?? 0),
  })));
  const guestTable = (s: Scan) => { if (!s.table) throw new Error('Scan the QR code on your table to order'); return s.table; };
  app.post(`${Q}/order`, pub((s, req) => {
    if (!s.access.guest_order) throw new Error('Ordering from the QR menu is closed — please ask the staff');
    const t = guestTable(s), b = req.body ?? {}, code = key(b.code, 'Order code'), guest = key(b.guest, 'Phone code');
    const mobile = str(b.mobile, 20).replace(/[\s-]/g, '');
    if (mobile && !/^(\+?91)?[6-9]\d{9}$/.test(mobile)) throw new Error('Enter a 10-digit mobile number');
    return tx(() => {
      const again = orderBy(code);
      if (again) { if (again.guest !== guest) throw new Error('Open the menu again'); return guestView(again); }
      limit(t.id, 'ORDER');
      const id = addOrder({ code, kind: 'ORDER', table_id: t.id, guest, name: str(b.name, 60), mobile, note: str(b.note, 200), lines: orderLines(b.lines, t.charge_pct) });
      if (!s.access.guest_approval) toKot(id, GUEST, 'AUTO');
      return guestView(orderBy(code)!);
    });
  }));
  /** Call Waiter / Ask for Bill. Asked again while the first call is open: still one call. */
  app.post(`${Q}/call`, pub((s, req) => {
    const t = guestTable(s), b = req.body ?? {}, guest = key(b.guest, 'Phone code'), kind = b.kind === 'BILL' ? 'BILL' : 'WAITER';
    if (!s.access.guest_order) throw new Error('Please ask the staff');
    return tx(() => {
      if (!db.prepare("SELECT 1 FROM qr_orders WHERE table_id=? AND kind=? AND status='new'").get(t.id, kind)) addOrder({ code: key(b.code, 'Order code'), kind, table_id: t.id, guest });
      return { ok: true };
    });
  }));
  /** The orders sent from this phone today; other guests of the table are not shown. */
  app.get(`${Q}/orders`, pub((s, req) => {
    const t = guestTable(s);
    return (db.prepare(`${ORDER_SQL} WHERE q.guest=? AND q.table_id=? AND q.kind='ORDER' AND q.created_at>=datetime('now','localtime','-12 hours') ORDER BY q.id DESC LIMIT 30`).all(key(req.headers['x-guest'], 'Phone code'), t.id) as Row[]).map(guestView);
  }));

  app.post(`${Q}/login`, pub((s, req) => {
    if (!s.access.staff_order) throw new Error('Employee ordering is closed — ask SuperAdmin');
    const name = str(req.body?.name, 80), who = `${name.toUpperCase()}|${phoneOf(req)}`;
    sweep(fails); sweep(staff);
    if ((fails.get(who)?.n ?? 0) >= 5) throw new Error('Too many wrong passwords — try again after 5 minutes');
    const u = sysDb.prepare('SELECT id, salt, hash FROM users WHERE name=?').get(name) as { id: number; salt: string; hash: string } | undefined;
    if (!u || !checkPassword(String(req.body?.password ?? ''), u.salt, u.hash)) {
      fails.set(who, { n: (fails.get(who)?.n ?? 0) + 1, until: Date.now() + WAIT });
      throw new Error('Invalid User Name or Password');
    }
    fails.delete(who);
    const me = mayOrder(u.id, s), token = randomBytes(24).toString('hex');
    staff.set(token, { userId: u.id, companyId: s.companyId, until: Date.now() + SHIFT });
    return { token, name: me.name };
  }));
  app.post(`${Q}/logout`, pub((_s, req) => { staff.delete(String(req.headers['x-staff'] ?? '')); return { ok: true }; }));
  app.get(`${Q}/staff`, pub((s, req) => {
    const me = staffOf(req, s);
    return {
      name: me.name, table_id: s.table?.id ?? null,
      tables: tableRows().map((t: Row) => ({ id: t.id, code: t.code, name: t.name, kots: t.kots, amount: t.amount, charge_pct: t.charge_pct })),
      waiters: db.prepare('SELECT id, name FROM waiters WHERE active=1 ORDER BY name').all(),
      rates: Object.fromEntries((db.prepare('SELECT id, sale_rate FROM items').all() as { id: number; sale_rate: number }[]).map((i) => [i.id, i.sale_rate])),
    };
  }));
  app.post(`${Q}/kot`, pub((s, req) => {
    const me = staffOf(req, s), b = req.body ?? {}, code = key(b.code, 'Order code'), guest = `staff:${me.id}`;
    return tx(() => {
      const again = orderBy(code);
      if (again) { if (again.guest !== guest) throw new Error('Open the menu again'); return guestView(again); }
      const t = tableOf(b.table_id);
      const id = addOrder({ code, kind: 'ORDER', table_id: t.id, guest, note: str(b.note, 200), lines: orderLines(b.lines, t.charge_pct) });
      toKot(id, { ...GUEST, userId: me.id, name: me.name }, me.name, b.waiter_id);
      return guestView(orderBy(code)!);
    });
  }));

  // ================================================================ inside the ERP
  const E = '/api/restaurant/qr';
  const erp = (fn: Handler) => h((req, res) => {
    if (!isRestaurant(authOf(req)?.companyId)) throw new Error('This is not a restaurant company');
    return fn(req, res);
  });
  app.get(`${E}/orders`, erp((req) => {
    need(authOf(req), ...KOT_VIEW);
    const list = (where: string) => (db.prepare(`${ORDER_SQL} WHERE ${where}`).all() as Row[]).map((o) => { const { guest: _g, code: _c, ...rest } = withLines(o) as Row; return rest; });
    return { access: qrAccess(activeCompanyId()), orders: [...list("q.status='new' ORDER BY q.id"), ...list("q.status<>'new' ORDER BY q.handled_at DESC, q.id DESC LIMIT 40")] };
  }));
  app.post(`${E}/orders/:id/:what`, erp((req) => {
    const a = authOf(req), what = req.params.what, id = Number(req.params.id);
    need(a, ...KOT_NEW);
    if (what !== 'accept' && what !== 'reject') throw new Error('Not found');
    const reason = str(req.body?.reason, 200);
    return tx(() => {
      const o = db.prepare('SELECT * FROM qr_orders WHERE id=?').get(id) as Order | undefined;
      if (!o) throw new Error('Order not found');
      if (o.status !== 'new') throw new Error(`This order was already ${o.status} on another terminal`);
      if (what === 'accept' && o.kind === 'ORDER') { const k = toKot(id, { ...a, name: 'QR GUEST' }, a.name, req.body?.waiter_id); return { ok: true, kot: k }; }
      if (what === 'reject' && o.kind === 'ORDER' && !reason) throw new Error('Remark is required — the guest sees it');
      db.prepare('UPDATE qr_orders SET status=?, reason=?, handled_by=?, handled_at=? WHERE id=?').run(what === 'accept' ? 'accepted' : 'rejected', reason, a.name, now(), id);
      return { ok: true };
    });
  }));

  app.get(`${E}/items`, erp((req) => {
    need(authOf(req), ...KOT_VIEW, 'masters.item');
    return db.prepare(`SELECT i.id, i.name, UPPER(COALESCE(i.company,'')) AS grp, i.sale_rate, COALESCE(q.hidden,0) AS hidden, COALESCE(q.sold_out,0) AS sold_out, COALESCE(q.food,'') AS food, COALESCE(q.about,'') AS about
      FROM items i LEFT JOIN qr_items q ON q.item_id=i.id ORDER BY grp, i.name`).all();
  }));
  app.put(`${E}/items/:id`, erp((req) => {
    const a = authOf(req), b = req.body ?? {}, id = Number(req.params.id);
    // The counter may mark an item sold out; what the menu shows is the item master's job.
    if (['hidden', 'food', 'about'].some((k) => k in b)) need(a, 'masters.item'); else need(a, 'masters.item', ...KOT_NEW);
    return tx(() => {
      if (!db.prepare('SELECT 1 FROM items WHERE id=?').get(id)) throw new Error('Item not found');
      const cur = (db.prepare('SELECT hidden, sold_out, food, about FROM qr_items WHERE item_id=?').get(id) ?? { hidden: 0, sold_out: 0, food: '', about: '' }) as { hidden: number; sold_out: number; food: string; about: string };
      const food = 'food' in b ? String(b.food ?? '') : cur.food;
      if (!['', 'VEG', 'EGG', 'NON-VEG'].includes(food)) throw new Error('Choose VEG, EGG or NON-VEG');
      db.prepare(`INSERT INTO qr_items (item_id,hidden,sold_out,food,about) VALUES (?,?,?,?,?)
        ON CONFLICT(item_id) DO UPDATE SET hidden=excluded.hidden, sold_out=excluded.sold_out, food=excluded.food, about=excluded.about`)
        .run(id, 'hidden' in b ? (b.hidden ? 1 : 0) : cur.hidden, 'sold_out' in b ? (b.sold_out ? 1 : 0) : cur.sold_out, food, 'about' in b ? str(b.about, 160) : cur.about);
      return { ok: true };
    });
  }));

  /** Every table's QR code (made on first use) and the one of the menu without a table. */
  app.post(`${E}/codes`, erp((req) => {
    need(authOf(req), 'masters.ledger');
    return tx(() => {
      const id = activeCompanyId(), again = Number(req.body?.renew);
      if (again) db.prepare('UPDATE restaurant_tables SET qr_token=? WHERE id=?').run(secret(), tableOf(again).id);   // the printed one stops working
      for (const t of db.prepare('SELECT id FROM restaurant_tables WHERE qr_token IS NULL').all() as { id: number }[]) db.prepare('UPDATE restaurant_tables SET qr_token=? WHERE id=?').run(secret(), t.id);
      if (!settingsOf().qr_token) setSetting('qr_token', secret());
      return {
        access: qrAccess(id), menu: `${id}-${settingsOf().qr_token}`,
        tables: (db.prepare('SELECT id, code, name, qr_token FROM restaurant_tables WHERE active=1 ORDER BY sort_order, id').all() as Row[]).map((t) => ({ id: t.id, code: t.code, name: t.name, token: `${id}-${t.qr_token}` })),
      };
    });
  }));

  // ================================================================ admin panel (SuperAdmin only — /api/admin in auth.ts)
  const A = '/api/admin/qr-access';
  app.get(A, h(() => {
    const users = (sysDb.prepare('SELECT u.id, u.name, u.company_ids, r.name AS role FROM users u JOIN roles r ON r.id=u.role_id WHERE r.is_super=0 ORDER BY u.name').all() as { id: number; name: string; company_ids: string; role: string }[])
      .map((u) => ({ id: u.id, name: u.name, role: u.role, companies: parseCompanyIds(u.company_ids) }));
    return (sysDb.prepare('SELECT id, name, company_code FROM companies WHERE is_restaurant=1 ORDER BY name').all() as { id: number; name: string; company_code: string | null }[]).map((c) => {
      const ticked = new Set(staffIds(c.id));
      return { ...c, ...qrAccess(c.id), users: users.filter((u) => !u.companies.length || u.companies.includes(c.id)).map((u) => ({ id: u.id, name: u.name, role: u.role, allowed: ticked.has(u.id) })) };
    });
  }));
  app.put(`${A}/:id`, h((req) => {
    const c = companyRow(req.params.id), b = req.body ?? {};
    if (!c?.is_restaurant) throw new Error('The QR menu is for restaurant companies');
    const y = (v: unknown) => (v ? 1 : 0);
    sysDb.prepare(`INSERT INTO qr_access (company_id,menu_on,guest_order,guest_approval,staff_order,updated_by,updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(company_id) DO UPDATE SET menu_on=excluded.menu_on, guest_order=excluded.guest_order, guest_approval=excluded.guest_approval, staff_order=excluded.staff_order, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .run(c.id, y(b.menu_on), y(b.guest_order), y(b.guest_approval), y(b.staff_order), authOf(req).name, now());
    if (Array.isArray(b.users)) {
      sysDb.prepare('DELETE FROM qr_order_users WHERE company_id=?').run(c.id);
      for (const id of new Set(b.users.map(Number))) sysDb.prepare('INSERT INTO qr_order_users (company_id,user_id) SELECT ?, id FROM users WHERE id=?').run(c.id, id as number);
    }
    return { ok: true };
  }));
}
