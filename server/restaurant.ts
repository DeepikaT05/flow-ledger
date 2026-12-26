// Restaurant (table wise) module: tables, waiters, KOTs, kitchen, transfer, bill conversion,
// touch settings and reports. Every route lives under /api/restaurant and answers only while
// a company created as a restaurant is open.
import type { Express, Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { db, tx, companyRow, companyDb, activeCompanyId, migrateCompanyAndLedgerCodes, type Row } from './db.ts';
import { authOf, can, type AuthCtx } from './auth.ts';
import { DEFAULT_SETTINGS } from './restaurantDb.ts';
import { qrAccess } from './qrmenu.ts';
import { backupZip, safeName, stamp } from './csvBackup.ts';

type Handler = (req: Request, res: Response) => unknown;
interface LineIn { item_id: number; qty: number; rate: number; gst_rate?: number; kot_id?: number; is_deleted?: boolean | number }
interface PayIn { ledger_id: number; amount: number; remark?: string; detail?: string }
interface Deps {
  h: (fn: Handler) => (req: Request, res: Response, next: NextFunction) => void;
  /** The ERP's own sale bill code, so a converted bill is a normal sale bill in every report. */
  saveBill: (body: any, id?: number, after?: (billId: number) => void) => { id: number; no: string; net: number };
  computeBill: (body: any) => { net: number };
  nextBillNo: () => string;
  stockSql: string;
}

const r2 = (n: number) => Math.round(n * 100) / 100;   // same rounding as the sale bill
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
const localIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString();
const today = () => localIso().slice(0, 10);
const nowSql = () => localIso().slice(0, 19).replace('T', ' ');
const fyOf = (date: string) => { const y = Number(date.slice(0, 4)); return Number(date.slice(5, 7)) < 4 ? `${y - 1}-${y}` : `${y}-${y + 1}`; };
const isDate = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(String(s)));
const kotNo = (n: number) => `CA${String(n).padStart(6, '0')}`;

export const KOT_NEW = ['sale.challan', 'sale.bill'];
export const KOT_VIEW = ['sale.challan', 'sale.bill', 'sale.modify', 'books.registers'];
const REPORTS = ['reports.daily', 'books.registers'];

/** Who saves a KOT: a logged-in user, or (from the QR menu) somebody SuperAdmin allowed to order there. */
export type Actor = Pick<AuthCtx, 'name' | 'role' | 'isSuper' | 'perms'> & { userId: number | null };
export function need(a: Actor, ...anyOf: string[]) {
  if (!anyOf.some((k) => can(a as AuthCtx, k))) throw new Error(`Access denied — role ${a.role} is not allowed to do this. Ask SuperAdmin.`);
}
function vetDate(a: Actor, date: unknown, existing?: string): string {
  const d = isDate(date) ? String(date) : today();
  if (!can(a as AuthCtx, 'feature.backdate') && d !== today() && d !== existing) throw new Error(`Date change not allowed for role ${a.role} — use today's date`);
  return d;
}
/** Is the open company a restaurant? Everything here refuses to run otherwise. */
export const isRestaurant = (companyId: unknown) => !!companyRow(companyId)?.is_restaurant;

export function settingsOf(d: DatabaseSync = db): Record<string, string> {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of d.prepare('SELECT name, val FROM restaurant_settings').all() as { name: string; val: string }[]) out[r.name] = r.val;
  return out;
}
/** Control Room → "Bills Not Allowed Without Challan/Kot": a sale bill may then come only from Bill Conversion. */
export const billNeedsKot = (companyId: unknown, type: unknown) => (type === 'SALE' || type === 'COUNTER_SALE') && isRestaurant(companyId) && settingsOf().kot_required === 'Y';
export const setSetting = (k: string, v: string) => db.prepare('INSERT INTO restaurant_settings (name,val) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET val=excluded.val').run(k, v);

// ---------------------------------------------------------------- tables
const TABLE_SQL = `SELECT t.id, t.code, t.name, t.ledger_id, t.sort_order, t.active, t.charge_pct,
    COALESCE(SUM(k.id IS NOT NULL),0) AS kots, COALESCE(SUM(k.total),0) AS amount,
    COALESCE(SUM(k.status='pending'),0) AS pending, MIN(k.created_at) AS since
  FROM restaurant_tables t LEFT JOIN kots k ON k.table_id=t.id AND k.status IN ('pending','cleared')`;
export const tableRows = (where = 't.active=1') => (db.prepare(`${TABLE_SQL} WHERE ${where} GROUP BY t.id ORDER BY t.sort_order, t.id`).all() as Row[])
  .map((t) => ({ ...t, amount: r2(num(t.amount)), state: !num(t.kots) ? 'free' : num(t.pending) ? 'pending' : 'cleared' }));
export const tableOf = (id: unknown) => {
  const t = db.prepare('SELECT * FROM restaurant_tables WHERE id=?').get(num(id)) as { id: number; code: string; name: string; ledger_id: number; active: number; charge_pct: number } | undefined;
  if (!t) throw new Error('Table not found');
  return t;
};
/** Adds tables in one transaction, then gives their ledgers the company's ledger codes. The ledgers start Active: a table is not a party to approve. */
function withCodes<T>(fn: () => T): T {
  const r = tx(fn);
  migrateCompanyAndLedgerCodes(activeCompanyId());
  return r;
}
function addTable(name: string, code?: string) {
  const g = db.prepare("SELECT id FROM account_groups WHERE name='Sundry Debtors'").get() as { id: number };
  const st = (db.prepare('SELECT state FROM company WHERE id=1').get() as { state: string }).state ?? '';
  let n = (db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(code,2) AS INTEGER)),0) AS n FROM restaurant_tables WHERE code LIKE 'T%'").get() as { n: number }).n + 1;
  const c = (code || `T${String(n).padStart(2, '0')}`).toUpperCase();
  const m = c.match(/^T(\d+)$/);
  if (m) n = Number(m[1]);
  const label = (name.includes('{n}') ? name.replace('{n}', String(n).padStart(3, '0')) : name).toUpperCase();
  const l = db.prepare('INSERT INTO ledgers (name,group_id,state,details) VALUES (?,?,?,?)').run(label, g.id, st, JSON.stringify({ code: c, restaurant_table: '1' }));
  const sort = (db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 AS s FROM restaurant_tables').get() as { s: number }).s;
  db.prepare('INSERT INTO restaurant_tables (code,name,ledger_id,sort_order) VALUES (?,?,?,?)').run(c, label, Number(l.lastInsertRowid), sort);
}

// ---------------------------------------------------------------- KOTs
const KOT_SQL = `SELECT k.*, t.code AS table_code, t.name AS table_name, w.name AS waiter, b.no AS bill_no,
    (SELECT COALESCE(SUM(qty),0) FROM kot_items i WHERE i.kot_id=k.id AND i.is_deleted=0) AS qty,
    (SELECT COUNT(*) FROM kot_items i WHERE i.kot_id=k.id AND i.is_deleted=0) AS lines_n
  FROM kots k JOIN restaurant_tables t ON t.id=k.table_id LEFT JOIN waiters w ON w.id=k.waiter_id LEFT JOIN bills b ON b.id=k.bill_id`;
const kotLines = (id: number) => db.prepare(`SELECT i.*, it.name AS item_name, it.unit, it.mrp, it.hsn FROM kot_items i JOIN items it ON it.id=i.item_id
  WHERE i.kot_id=? ORDER BY i.id`).all(id) as Row[];
type Kot = Row & { id: number; seq: number; kot_no: string; date: string; table_id: number; table_name: string; waiter: string | null; status: string; total: number; rev: number; deleted: number; bill_no: string | null; discount: number; note: string };
function kotFull(id: unknown) {
  const k = db.prepare(`${KOT_SQL} WHERE k.id=?`).get(num(id)) as Kot | undefined;
  if (!k) throw new Error('KOT not found');
  return { ...k, lines: kotLines(k.id) };
}
const lastBills = () => (db.prepare(`SELECT * FROM (
    SELECT b.no, b.net AS amt, b.created_at AS at, b.id*2+1 AS o FROM bills b JOIN restaurant_bills r ON r.bill_id=b.id
    UNION ALL SELECT kot_no, total, created_at, id*2 FROM kots WHERE status<>'cancelled') ORDER BY at DESC, o DESC LIMIT 3`).all() as { no: string; amt: number }[])
  .map((b) => ({ no: b.no, amt: b.amt }));

export function computeKot(lines: LineIn[], discount: number) {
  const out = lines.filter((l) => num(l.item_id) && num(l.qty) > 0).map((l) => {
    const it = db.prepare('SELECT id, gst_rate FROM items WHERE id=?').get(num(l.item_id)) as { id: number; gst_rate: number } | undefined;
    if (!it) throw new Error('Item not found');
    const qty = num(l.qty), rate = num(l.rate), tax_pct = num(it.gst_rate);
    if (rate < 0) throw new Error('Rate cannot be negative');
    const taxable = r2(qty * rate), tax = r2(taxable * tax_pct / 100);
    return { item_id: it.id, qty, rate, tax_pct, taxable, tax, amount: r2(taxable + tax), is_deleted: l.is_deleted ? 1 : 0 };
  });
  const live = out.filter((l) => !l.is_deleted);
  if (!live.length) throw new Error('KOT has no items');
  const taxable = r2(live.reduce((s, l) => s + l.taxable, 0)), tax = r2(live.reduce((s, l) => s + l.tax, 0));
  const disc = r2(num(discount));
  if (disc < 0 || disc > r2(taxable + tax)) throw new Error('Discount is more than the KOT amount');
  const sub = r2(taxable + tax - disc), total = Math.round(sub);
  // Same half-tax split as the sale bill: SGST takes the odd paisa.
  const cgst = r2(tax / 2);
  return { lines: out, taxable, cgst, sgst: r2(tax - cgst), discount: disc, total, round_off: r2(total - sub) };
}
const snapshot = (id: number) => {
  const k = kotFull(id);
  return {
    kot_no: k.kot_no, date: k.date, table: k.table_name, waiter: k.waiter ?? '', status: k.status, discount: k.discount, total: k.total,
    lines: k.lines.map((l) => ({ item: l.item_name, qty: l.qty, rate: l.rate, amount: l.amount, deleted: l.is_deleted })),
  };
};
function amend(kotId: number, action: string, before: { total: number }, a: Actor, machine: string) {
  const after = snapshot(kotId);
  const now = after.status === 'cancelled' ? 0 : num(after.total);
  db.prepare('INSERT INTO kot_amendments (kot_id,action,old_json,new_json,diff_amount,user_id,user_name,machine,at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(kotId, action, JSON.stringify(before), JSON.stringify(after), r2(now - num(before.total)), a.userId, a.name, machine, nowSql());
}
/** The M.R. of the same name as a waiter, made when missing. */
const salesmanOf = (name: string) => (db.prepare('SELECT id FROM salesmen WHERE name=?').get(name) as { id: number } | undefined)?.id
  ?? Number(db.prepare("INSERT INTO salesmen (name,area) VALUES (?,'WAITER')").run(name).lastInsertRowid);
function commissionOf(v: unknown): number {
  const n = Number(v || 0);
  if (!(n >= 0 && n <= 100)) throw new Error('Commission % must be from 0 to 100');
  return n;
}
function waiterId(v: unknown): number | null {
  const id = num(v);
  if (!id) return null;
  if (!db.prepare('SELECT 1 FROM waiters WHERE id=?').get(id)) throw new Error('Waiter not found');
  return id;
}

export function saveKot(a: Actor, b: Record<string, any>, id?: number) {
  const machine = str(b.machine, 60);
  need(a, ...(id ? ['sale.modify'] : KOT_NEW));
  const c = computeKot(Array.isArray(b.lines) ? b.lines : [], num(b.discount));
  const cash = Math.max(0, r2(num(b.cash_received)));
  return tx(() => {
    const old = id ? kotFull(id) : null;
    if (old && (old.status === 'billed' || old.status === 'cancelled')) throw new Error(`KOT ${old.kot_no} is ${old.status} — it cannot be modified`);
    if (old && num(b.rev) !== old.rev) throw new Error(`KOT ${old.kot_no} was changed on another terminal — open it again`);
    const date = vetDate(a, b.date, old?.date), fy = fyOf(date);
    const t = tableOf(old ? old.table_id : b.table_id);
    if (!t.active) throw new Error('This table has been removed');
    const typed = str(b.kot_no, 20).toUpperCase();
    let seq: number, no: string;
    const taken = (n: string) => db.prepare('SELECT 1 FROM kots WHERE fy=? AND kot_no=? AND id<>?').get(fy, n, id ?? 0);
    if (old && (!typed || typed === old.kot_no) && fyOf(old.date) === fy) { seq = num(old.seq); no = old.kot_no; } else if (typed) {
      const m = typed.match(/^CA(\d{1,9})$/);
      if (!m) throw new Error('KOT No. must look like CA000001');
      seq = Number(m[1]); no = kotNo(seq);
      if (taken(no)) throw new Error(`KOT No. ${no} already exists`);
    } else {
      // Read and insert happen in this one transaction, so two terminals never share a number.
      seq = (db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS n FROM kots WHERE fy=?').get(fy) as { n: number }).n;
      no = kotNo(seq);
    }
    const wid = waiterId(b.waiter_id), hd = b.home_delivery ? 1 : 0;
    const cust = [str(b.cust_name, 80), str(b.cust_mobile, 20), str(b.cust_address)];
    const note = str(b.note ?? old?.note, 300);
    let kid = id ?? 0;
    if (old) {
      const before = snapshot(old.id);
      // Something new to cook puts a served KOT back on the kitchen's list.
      const was = new Map<number, number>();
      for (const l of old.lines) if (!l.is_deleted) was.set(num(l.item_id), num(was.get(num(l.item_id))) + num(l.qty));
      const now = new Map<number, number>();
      for (const l of c.lines) if (!l.is_deleted) now.set(l.item_id, num(now.get(l.item_id)) + l.qty);
      const more = [...now].some(([item, q]) => q > num(was.get(item)));
      db.prepare(`UPDATE kots SET fy=?,seq=?,kot_no=?,date=?,waiter_id=?,home_delivery=?,cust_name=?,cust_mobile=?,cust_address=?,note=?,status=?,
        taxable=?,sgst=?,cgst=?,discount=?,round_off=?,total=?,cash_received=?,modified=modified+1,rev=rev+1,updated_at=? WHERE id=?`)
        .run(fy, seq, no, date, wid, hd, ...cust, note, more ? 'pending' : old.status, c.taxable, c.sgst, c.cgst, c.discount, c.round_off, c.total, cash, nowSql(), old.id);
      db.prepare('DELETE FROM kot_items WHERE kot_id=?').run(old.id);
      insertLines(old.id, c.lines);
      amend(old.id, 'MODIFY', before, a, machine);
    } else {
      kid = Number(db.prepare(`INSERT INTO kots (fy,seq,kot_no,date,table_id,waiter_id,user_id,user_name,machine,home_delivery,cust_name,cust_mobile,cust_address,note,
        taxable,sgst,cgst,discount,round_off,total,cash_received,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(fy, seq, no, date, t.id, wid, a.userId, a.name, machine, hd, ...cust, note, c.taxable, c.sgst, c.cgst, c.discount, c.round_off, c.total, cash, nowSql(), nowSql()).lastInsertRowid);
      insertLines(kid, c.lines);
    }
    return kotFull(kid);
  });
}
function insertLines(kotId: number, lines: ReturnType<typeof computeKot>['lines']) {
  const ins = db.prepare('INSERT INTO kot_items (kot_id,item_id,qty,rate,tax_pct,taxable,tax,amount,is_deleted) VALUES (?,?,?,?,?,?,?,?,?)');
  for (const l of lines) ins.run(kotId, l.item_id, l.qty, l.rate, l.tax_pct, l.taxable, l.tax, l.amount, l.is_deleted);
}

// ---------------------------------------------------------------- bill conversion
const openKots = (tableId: number) => db.prepare(`${KOT_SQL} WHERE k.table_id=? AND k.status IN ('pending','cleared') ORDER BY k.id`).all(tableId) as Kot[];

function convertBill(req: Request, deps: Deps) {
  const a = authOf(req), b = req.body ?? {};
  need(a, 'sale.bill');
  const t = tableOf(b.table_id);
  const sent = new Map((Array.isArray(b.kots) ? b.kots as { id: number; rev: number }[] : []).map((k) => [num(k.id), num(k.rev)]));
  // partial = the KOTs of this bill were picked by hand; the others stay on the table.
  const kots = openKots(t.id).filter((k) => !b.partial || sent.has(k.id));
  if (!kots.length) throw new Error(b.partial && sent.size ? `KOTs of ${t.name} changed on another terminal — open the bill again` : `${t.name} has no unbilled KOT`);
  if (sent.size !== kots.length || kots.some((k) => sent.get(k.id) !== k.rev)) throw new Error(`KOTs of ${t.name} changed on another terminal — open the bill again`);
  const date = vetDate(a, b.date);
  const gstOf = new Map(kots.flatMap((k) => kotLines(k.id).map((l) => [`${k.id}:${l.item_id}`, num(l.tax_pct)] as const)));
  const lines = (Array.isArray(b.lines) ? b.lines as LineIn[] : []).filter((l) => num(l.item_id) && num(l.qty) > 0).map((l) => {
    if (num(l.rate) < 0) throw new Error('Rate cannot be negative');
    const it = db.prepare('SELECT gst_rate, mrp FROM items WHERE id=?').get(num(l.item_id)) as { gst_rate: number; mrp: number } | undefined;
    if (!it) throw new Error('Item not found');
    return { item_id: num(l.item_id), qty: num(l.qty), rate: num(l.rate), mrp: it.mrp, gst_rate: gstOf.get(`${num(l.kot_id)}:${num(l.item_id)}`) ?? it.gst_rate, kot_id: num(l.kot_id) };
  });
  const waiter = waiterId(b.waiter_id);
  const body: Record<string, unknown> = {
    type: 'SALE', no: str(b.no, 20).toUpperCase() || undefined, date, party_id: t.ledger_id, mode: 'CREDIT', sale_type: 'LOCAL', lines,
    cd_amt: Math.max(0, r2(num(b.discount))), narration: str(b.bill_remark),
    walkin_name: str(b.cust_name, 80), walkin_mobile: str(b.cust_mobile, 20), walkin_address: str(b.cust_address),
  };
  const net = deps.computeBill(body).net;
  if (net < 0) throw new Error('Discount is more than the bill amount');
  // Money handed over can be more than the bill: the books get the bill amount, the rest is the refund.
  const pays = (Array.isArray(b.payments) ? b.payments as PayIn[] : []).filter((p) => num(p.ledger_id) && num(p.amount) > 0)
    .map((p) => ({ ledger_id: num(p.ledger_id), amount: r2(num(p.amount)), remark: str(p.remark), detail: str(p.detail) }));
  const allowed = new Set((db.prepare("SELECT l.id FROM ledgers l JOIN account_groups g ON g.id=l.group_id WHERE g.name IN ('Cash-in-hand','Bank Accounts')").all() as { id: number }[]).map((l) => l.id));
  if (pays.some((p) => !allowed.has(p.ledger_id))) throw new Error('Select a mode of payment from the list');
  const cashIds = new Set((db.prepare("SELECT l.id FROM ledgers l JOIN account_groups g ON g.id=l.group_id WHERE g.name='Cash-in-hand'").all() as { id: number }[]).map((l) => l.id));
  const tendered = r2(pays.reduce((s, p) => s + p.amount, 0));
  const refund = Math.max(0, r2(tendered - net));
  let give = refund;
  for (const p of [...pays].sort((x, y) => Number(cashIds.has(y.ledger_id)) - Number(cashIds.has(x.ledger_id)))) {
    if (give <= 0) break;
    const cut = Math.min(give, p.amount);
    p.detail = `${p.detail ? `${p.detail} | ` : ''}Received ${p.amount.toFixed(2)} Refund ${cut.toFixed(2)}`;
    p.amount = r2(p.amount - cut); give = r2(give - cut);
  }
  body.payments = pays;
  const res = deps.saveBill(body, undefined, (billId) => {
    if (waiter) {   // the waiter is the bill's M.R., so the existing M.R. wise reports work too
      const name = (db.prepare('SELECT name FROM waiters WHERE id=?').get(waiter) as { name: string }).name;
      db.prepare('UPDATE bills SET mr_id=? WHERE id=?').run(salesmanOf(name), billId);
    }
    db.prepare(`INSERT INTO restaurant_bills (bill_id,table_id,waiter_id,bill_remark,message,tendered,refund,home_delivery,delivery_status,delivery_person,user_name,machine)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(billId, t.id, waiter, str(b.bill_remark), str(b.message), tendered, refund, b.home_delivery ? 1 : 0,
      String(kots.find((k) => k.home_delivery)?.delivery_status ?? 'pending'), String(kots.find((k) => k.delivery_person)?.delivery_person ?? ''), a.name, str(b.machine, 60));
    const mine = new Set(kots.map((k) => k.id));
    const insL = db.prepare('INSERT INTO restaurant_bill_lines (bill_id,kot_id,item_id) VALUES (?,?,?)');
    for (const l of lines) if (mine.has(l.kot_id)) insL.run(billId, l.kot_id, l.item_id);
    const upd = db.prepare("UPDATE kots SET status='billed', bill_id=?, rev=rev+1, updated_at=? WHERE id=? AND status IN ('pending','cleared')");
    for (const k of kots) if (!Number(upd.run(billId, nowSql(), k.id).changes)) throw new Error(`KOT ${k.kot_no} was billed on another terminal`);
  });
  return { ...res, tendered, refund };
}

/** The bill as the GST INVOICE prints it: its lines grouped under the KOT they came from. */
function invoice(id: number) {
  const bill = db.prepare(`SELECT b.*, l.name AS party, r.bill_remark, r.message, r.tendered, r.refund, w.name AS waiter, r.user_name, t.code AS table_code, t.name AS table_name
    FROM bills b JOIN ledgers l ON l.id=b.party_id LEFT JOIN restaurant_bills r ON r.bill_id=b.id LEFT JOIN waiters w ON w.id=r.waiter_id
    LEFT JOIN restaurant_tables t ON t.id=r.table_id WHERE b.id=?`).get(id) as Row | undefined;
  if (!bill) throw new Error('Bill not found');
  const lines = db.prepare('SELECT bi.*, i.name AS item_name FROM bill_items bi JOIN items i ON i.id=bi.item_id WHERE bi.bill_id=? ORDER BY bi.id').all(id) as Row[];
  const links = db.prepare('SELECT rl.kot_id, rl.item_id, k.kot_no, k.date FROM restaurant_bill_lines rl JOIN kots k ON k.id=rl.kot_id WHERE rl.bill_id=? ORDER BY rl.id').all(id) as { kot_id: number; item_id: number; kot_no: string; date: string }[];
  const groups: { kot_no: string; date: string; lines: Row[] }[] = [];
  for (const l of lines) {
    const i = links.findIndex((x) => x.item_id === l.item_id);
    const k = i >= 0 ? links.splice(i, 1)[0] : { kot_no: '', date: '' };
    let g = groups.find((x) => x.kot_no === k.kot_no);
    if (!g) groups.push(g = { kot_no: k.kot_no, date: k.date, lines: [] });
    g.lines.push(l);
  }
  return { ...bill, groups };
}

// ---------------------------------------------------------------- reports
/** A bill's waiter: from the table bill, or for a sale return its M.R. of the same name. */
const BY_WAITER = `FROM bills b LEFT JOIN restaurant_bills r ON r.bill_id=b.id LEFT JOIN salesmen s ON s.id=b.mr_id LEFT JOIN waiters w ON w.id=COALESCE(r.waiter_id, (SELECT id FROM waiters WHERE name=s.name))`;
const REPORT_SQL: Record<string, string> = {
  'waiter-sales': `SELECT COALESCE(w.name,'(NO WAITER)') AS waiter, COUNT(*) AS bills, SUM(b.taxable) AS taxable, SUM(b.tax) AS tax, SUM(b.net) AS net,
      COALESCE(w.commission,0) AS comm_pct, ROUND(SUM(b.taxable-b.cd_amt)*COALESCE(w.commission,0)/100,2) AS commission
    FROM bills b JOIN restaurant_bills r ON r.bill_id=b.id LEFT JOIN waiters w ON w.id=r.waiter_id WHERE b.date BETWEEN ? AND ? GROUP BY r.waiter_id ORDER BY net DESC`,
  'waiter-collection': `SELECT COALESCE(w.name,'(NO WAITER)') AS waiter, l.name AS mode, COUNT(DISTINCT b.id) AS bills, SUM(p.amount) AS amount
    FROM bill_payments p JOIN bills b ON b.id=p.bill_id JOIN restaurant_bills r ON r.bill_id=b.id JOIN ledgers l ON l.id=p.ledger_id LEFT JOIN waiters w ON w.id=r.waiter_id
    WHERE b.date BETWEEN ? AND ? GROUP BY r.waiter_id, l.id ORDER BY waiter, amount DESC`,
  'waiter-bills': `SELECT * FROM (SELECT b.id, b.no, b.date, b.created_at, COALESCE(w.name,'(NO WAITER)') AS waiter, t.name AS table_name, b.net,
      (SELECT COALESCE(SUM(amount),0) FROM bill_payments WHERE bill_id=b.id) AS received
    FROM bills b JOIN restaurant_bills r ON r.bill_id=b.id JOIN restaurant_tables t ON t.id=r.table_id LEFT JOIN waiters w ON w.id=r.waiter_id
    WHERE b.date BETWEEN ? AND ?) ORDER BY waiter, id`,
  'waiter-category': `SELECT COALESCE(w.name,'(NO WAITER)') AS waiter, UPPER(COALESCE(NULLIF(TRIM(i.company),''),'GENERAL')) AS category,
      SUM(CASE WHEN b.type='SALE' THEN bi.qty ELSE 0 END) AS qty, SUM(CASE WHEN b.type='SALE' THEN bi.taxable ELSE 0 END) AS sale,
      SUM(CASE WHEN b.type='SALE' THEN 0 ELSE bi.taxable END) AS ret, SUM(CASE WHEN b.type='SALE' THEN bi.taxable ELSE -bi.taxable END) AS net
    ${BY_WAITER} JOIN bill_items bi ON bi.bill_id=b.id JOIN items i ON i.id=bi.item_id
    WHERE b.date BETWEEN ? AND ? AND (r.bill_id IS NOT NULL OR b.type='SALE_RETURN') GROUP BY waiter, category ORDER BY waiter, net DESC`,
  'waiter-returns': `SELECT COALESCE(w.name,'(NO WAITER)') AS waiter, b.id, b.no, b.date, l.name AS party, b.taxable, b.tax, b.net
    ${BY_WAITER} JOIN ledgers l ON l.id=b.party_id WHERE b.date BETWEEN ? AND ? AND b.type='SALE_RETURN' ORDER BY waiter, b.id`,
  'waiter-profit': `SELECT waiter, COUNT(*) AS bills, SUM(value) AS sale, SUM(cost) AS cost, SUM(value-cost) AS profit,
      CASE WHEN SUM(value)>0 THEN SUM(value-cost)*100/SUM(value) ELSE 0 END AS pct
    FROM (SELECT COALESCE(w.name,'(NO WAITER)') AS waiter, b.taxable-b.cd_amt AS value,
        (SELECT COALESCE(SUM(bi.qty*i.purchase_rate),0) FROM bill_items bi JOIN items i ON i.id=bi.item_id WHERE bi.bill_id=b.id) AS cost
      FROM bills b JOIN restaurant_bills r ON r.bill_id=b.id LEFT JOIN waiters w ON w.id=r.waiter_id WHERE b.date BETWEEN ? AND ?)
    GROUP BY waiter ORDER BY profit DESC`,
  'qr-orders': `SELECT q.id, q.created_at, q.kind, t.name AS table_name, q.cust_name, q.cust_mobile, q.note, q.total, q.status, q.reason, q.handled_by, q.handled_at, q.kot_id, k.kot_no
    FROM qr_orders q JOIN restaurant_tables t ON t.id=q.table_id LEFT JOIN kots k ON k.id=q.kot_id WHERE substr(q.created_at,1,10) BETWEEN ? AND ? ORDER BY q.id DESC`,
  'table-sales': `SELECT t.code, t.name, COUNT(*) AS bills, SUM(b.taxable) AS taxable, SUM(b.tax) AS tax, SUM(b.net) AS net
    FROM bills b JOIN restaurant_bills r ON r.bill_id=b.id JOIN restaurant_tables t ON t.id=r.table_id WHERE b.date BETWEEN ? AND ? GROUP BY t.id ORDER BY t.sort_order`,
  'kot-register': `${KOT_SQL} WHERE k.date BETWEEN ? AND ? ORDER BY k.id`,
  'kitchen-pending': `${KOT_SQL} WHERE k.date BETWEEN ? AND ? AND k.status='pending' ORDER BY k.id`,
  amendments: `SELECT m.*, k.kot_no, CASE WHEN m.action='CANCEL' THEN k.cancel_reason ELSE '' END AS reason, t.name AS table_name FROM kot_amendments m JOIN kots k ON k.id=m.kot_id JOIN restaurant_tables t ON t.id=k.table_id
    WHERE substr(m.at,1,10) BETWEEN ? AND ? ORDER BY m.id DESC`,
  transfers: `SELECT x.*, f.name AS from_table, t.name AS to_table FROM kot_transfers x JOIN restaurant_tables f ON f.id=x.from_table_id JOIN restaurant_tables t ON t.id=x.to_table_id
    WHERE substr(x.at,1,10) BETWEEN ? AND ? ORDER BY x.id DESC`,
  'bill-audit': `SELECT b.id, b.no, b.date, b.created_at, l.name AS party, w.name AS waiter, r.bill_remark, r.user_name, b.taxable, b.tax, b.net,
      (SELECT COALESCE(SUM(amount),0) FROM bill_payments WHERE bill_id=b.id) AS received
    FROM bills b JOIN ledgers l ON l.id=b.party_id LEFT JOIN restaurant_bills r ON r.bill_id=b.id LEFT JOIN waiters w ON w.id=r.waiter_id
    WHERE b.type='SALE' AND b.date BETWEEN ? AND ?
    ORDER BY CASE WHEN UPPER(COALESCE(r.bill_remark,'')) LIKE '%URGENT%' THEN 0 WHEN UPPER(COALESCE(r.bill_remark,'')) LIKE '%IMPORTANT%' THEN 1
      WHEN UPPER(COALESCE(r.bill_remark,'')) LIKE '%BY HAND%' THEN 2 ELSE 3 END, b.id`,
  dispatch: `SELECT * FROM (
      SELECT 'KOT' AS kind, k.id, k.kot_no AS no, k.date, t.name AS table_name, k.cust_name, k.cust_mobile, k.cust_address, k.total AS amount, k.delivery_status, k.delivery_person, k.delivered_at, k.created_at
        FROM kots k JOIN restaurant_tables t ON t.id=k.table_id WHERE k.home_delivery=1 AND k.status IN ('pending','cleared')
      UNION ALL SELECT 'BILL', b.id, b.no, b.date, t.name, b.walkin_name, b.walkin_mobile, b.walkin_address, b.net, r.delivery_status, r.delivery_person, r.delivered_at, b.created_at
        FROM restaurant_bills r JOIN bills b ON b.id=r.bill_id JOIN restaurant_tables t ON t.id=r.table_id WHERE r.home_delivery=1)
    WHERE date BETWEEN ? AND ? ORDER BY created_at DESC`,
};

// ---------------------------------------------------------------- touch screen
/** The item buttons, in the order the CHANGE TOUCH options arranged them. */
function touchItems() {
  const items = db.prepare('SELECT id, name, company, sale_rate, mrp, gst_rate, unit FROM items ORDER BY name').all() as { id: number; name: string; company: string }[];
  const s = settingsOf();
  const order = s.touch_layout.split(',').map(Number).filter(Boolean);
  const byId = new Map(items.map((i) => [i.id, i]));
  return { items: order.length ? order.map((id) => byId.get(id)).filter(Boolean) : items, grouped: s.touch_group === 'Y' };
}
const TOP = `SELECT i.id FROM items i LEFT JOIN kot_items ki ON ki.item_id=i.id AND ki.is_deleted=0 GROUP BY i.id ORDER BY COALESCE(SUM(ki.qty),0) DESC, i.name LIMIT 25`;
function changeTouch(mode: string) {
  const ids = (sql: string) => (db.prepare(sql).all() as { id: number }[]).map((r) => r.id);
  const all = ids('SELECT id FROM items ORDER BY name');
  const s = settingsOf(), cur = s.touch_layout.split(',').map(Number).filter((n) => all.includes(n));
  let next = cur, group = s.touch_group;
  if (mode === 'B') { next = [...cur, ...all.filter((i) => !cur.includes(i))]; }
  if (mode === 'C') { next = all; group = 'N'; }
  if (mode === 'D') { next = ids(TOP); group = 'N'; }
  if (mode === 'E') { next = ids(TOP); group = 'Y'; }
  if (mode === 'F') { next = ids('SELECT id FROM items ORDER BY company, name'); group = 'Y'; }
  return { touch_layout: next.join(','), touch_group: group };
}
const EDITABLE = new Set(['touch_billing', 'touch_items', 'virtual_keyboard', 'terms', 'thanks', 'table_prefix', 'ask_waiter', 'load_kots', 'kot_required', 'qr_welcome']);

// ---------------------------------------------------------------- routes
export function registerRestaurantRoutes(app: Express, deps: Deps) {
  const R = '/api/restaurant';
  const h = (fn: Handler) => deps.h((req, res) => {
    if (!isRestaurant(authOf(req)?.companyId)) throw new Error('This is not a restaurant company');
    return fn(req, res);
  });

  app.get(`${R}/grid`, h(() => {
    const s = settingsOf();
    const qr = qrAccess(activeCompanyId()).menu_on ? { new: (db.prepare("SELECT COUNT(*) AS n FROM qr_orders WHERE status='new'").get() as { n: number }).n } : null;
    return { qr, tables: tableRows(), needs_setup: s.setup_done !== 'Y', prefix: s.table_prefix, touch: s.touch_billing === 'Y', keyboard: s.virtual_keyboard === 'Y' };
  }));
  app.post(`${R}/setup`, h((req) => {
    need(authOf(req), 'masters.ledger');
    const prefix = str(req.body?.prefix, 40).toUpperCase(), total = Math.floor(num(req.body?.total));
    if (!prefix) throw new Error('Name is required');
    if (total < 1 || total > 300) throw new Error('Total No. must be from 1 to 300');
    return withCodes(() => {
      if (settingsOf().setup_done === 'Y') throw new Error('Tables are already created');
      for (let i = 1; i <= total; i++) addTable(`${prefix} {n}`, `T${String(i).padStart(2, '0')}`);
      setSetting('table_prefix', prefix); setSetting('setup_done', 'Y');
      return { ok: true, total };
    });
  }));

  // ---- table master
  app.get(`${R}/tables`, h(() => tableRows('1=1')));
  app.post(`${R}/tables`, h((req) => {
    need(authOf(req), 'masters.ledger');
    return withCodes(() => {
      const n = Math.max(1, Math.min(100, Math.floor(num(req.body?.count)) || 1)), name = str(req.body?.name, 60);
      if (name) addTable(name, str(req.body?.code, 10));
      else for (let i = 0; i < n; i++) addTable(`${settingsOf().table_prefix} {n}`);
      setSetting('setup_done', 'Y');
      return { ok: true };
    });
  }));
  app.put(`${R}/tables/:id`, h((req) => {
    need(authOf(req), 'masters.ledger');
    return tx(() => {
      const t = tableOf(req.params.id), name = (str(req.body?.name, 60) || t.name).toUpperCase(), code = (str(req.body?.code, 10) || t.code).toUpperCase();
      const charge = req.body?.charge_pct === undefined ? t.charge_pct : Number(req.body.charge_pct || 0);
      if (!(charge > -100 && charge <= 500)) throw new Error('Extra Charge % must be from -99 to 500');
      db.prepare('UPDATE restaurant_tables SET name=?, code=?, active=?, charge_pct=? WHERE id=?').run(name, code, req.body?.active === undefined ? t.active : req.body.active ? 1 : 0, charge, t.id);
      db.prepare("UPDATE ledgers SET name=?, details=json_set(details,'$.code',?) WHERE id=?").run(name, code, t.ledger_id);
      return { ok: true };
    });
  }));
  app.delete(`${R}/tables/:id`, h((req) => {
    need(authOf(req), 'masters.ledger');
    return tx(() => {
      const t = tableOf(req.params.id);
      if (openKots(t.id).length) throw new Error(`${t.name} has unbilled KOTs — bill or transfer them first`);
      const used = db.prepare(`SELECT 1 FROM kots WHERE table_id=? UNION SELECT 1 FROM kot_transfers WHERE from_table_id=? OR to_table_id=? UNION SELECT 1 FROM qr_orders WHERE table_id=?
        UNION SELECT 1 FROM ledger_entries WHERE ledger_id=? UNION SELECT 1 FROM bills WHERE party_id=? LIMIT 1`).get(t.id, t.id, t.id, t.id, t.ledger_id, t.ledger_id);
      if (used) { db.prepare('UPDATE restaurant_tables SET active=0 WHERE id=?').run(t.id); return { ok: true, hidden: true }; }   // keeps its old bills readable
      db.prepare('DELETE FROM restaurant_tables WHERE id=?').run(t.id);
      db.prepare('DELETE FROM ledgers WHERE id=?').run(t.ledger_id);
      return { ok: true };
    });
  }));

  // ---- waiter master
  app.get(`${R}/waiters`, h((req) => db.prepare(`SELECT * FROM waiters ${req.query.all ? '' : 'WHERE active=1'} ORDER BY name`).all()));
  app.post(`${R}/waiters`, h((req) => {
    need(authOf(req), 'masters.salesman');
    const name = str(req.body?.name, 60).toUpperCase();
    if (!name) throw new Error('Waiter name is required');
    const old = db.prepare('SELECT id, active FROM waiters WHERE name=?').get(name) as { id: number; active: number } | undefined;
    const pct = commissionOf(req.body?.commission);
    if (old && !old.active) { db.prepare('UPDATE waiters SET active=1, commission=? WHERE id=?').run(pct, old.id); return { id: old.id }; }
    return { id: Number(db.prepare('INSERT INTO waiters (name,commission) VALUES (?,?)').run(name, pct).lastInsertRowid) };
  }));
  app.put(`${R}/waiters/:id`, h((req) => {
    need(authOf(req), 'masters.salesman');
    const name = str(req.body?.name, 60).toUpperCase();
    if (!name) throw new Error('Waiter name is required');
    const id = num(req.params.id);
    db.prepare('UPDATE waiters SET name=? WHERE id=?').run(name, id);
    if (req.body?.commission !== undefined) db.prepare('UPDATE waiters SET commission=? WHERE id=?').run(commissionOf(req.body.commission), id);
    return { ok: true };
  }));
  /** Merge Accounts Masters → Waiter: every KOT and bill of this waiter goes to another one. */
  app.post(`${R}/waiters/:id/merge`, h((req) => {
    need(authOf(req), 'masters.salesman');
    return tx(() => {
      const one = (id: unknown) => db.prepare('SELECT id, name FROM waiters WHERE id=?').get(num(id)) as { id: number; name: string } | undefined;
      const from = one(req.params.id), to = one(req.body?.to);
      if (!from || !to) throw new Error('Waiter not found');
      if (from.id === to.id) throw new Error('Select a different waiter to merge with');
      const kots = Number(db.prepare('UPDATE kots SET waiter_id=?, rev=rev+1 WHERE waiter_id=?').run(to.id, from.id).changes);
      const bills = Number(db.prepare('UPDATE restaurant_bills SET waiter_id=? WHERE waiter_id=?').run(to.id, from.id).changes);
      const mr = db.prepare('SELECT id FROM salesmen WHERE name=?').get(from.name) as { id: number } | undefined;
      if (mr) db.prepare('UPDATE bills SET mr_id=? WHERE mr_id=?').run(salesmanOf(to.name), mr.id);
      db.prepare('DELETE FROM waiters WHERE id=?').run(from.id);
      return { ok: true, kots, bills };
    });
  }));
  app.delete(`${R}/waiters/:id`, h((req) => {
    need(authOf(req), 'masters.salesman');
    const id = num(req.params.id);
    if (db.prepare('SELECT 1 FROM kots WHERE waiter_id=? UNION SELECT 1 FROM restaurant_bills WHERE waiter_id=? LIMIT 1').get(id, id)) db.prepare('UPDATE waiters SET active=0 WHERE id=?').run(id);
    else db.prepare('DELETE FROM waiters WHERE id=?').run(id);
    return { ok: true };
  }));

  // ---- KOT
  /** Items with the unbilled KOTs already taken off the stock, as Marg's item list shows it. */
  app.get(`${R}/items`, h(() => (db.prepare(`SELECT s.*, s.stock - COALESCE((SELECT SUM(ki.qty) FROM kot_items ki JOIN kots k ON k.id=ki.kot_id
      WHERE ki.item_id=s.id AND ki.is_deleted=0 AND k.status IN ('pending','cleared')),0) AS stock_now FROM (${deps.stockSql}) s ORDER BY s.name`).all() as Row[])
    .map((i) => ({ ...i, stock: i.stock_now }))));
  app.get(`${R}/kot-start/:table`, h((req) => {
    need(authOf(req), ...KOT_NEW);
    const t = tableOf(req.params.table), kots = openKots(t.id), s = settingsOf();
    const last = kots[kots.length - 1];
    const n = (db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS n FROM kots WHERE fy=?').get(fyOf(today())) as { n: number }).n;
    return {
      table: t, next_no: kotNo(n), open: kots.length, amount: r2(kots.reduce((x, k) => x + k.total, 0)), last_waiter: last?.waiter_id ?? null,
      last_bills: lastBills(), settings: { touch_billing: s.touch_billing, touch_items: s.touch_items, virtual_keyboard: s.virtual_keyboard, terms: s.terms, thanks: s.thanks, ask_waiter: s.ask_waiter },
    };
  }));
  app.get(`${R}/kots`, h((req) => {
    need(authOf(req), ...KOT_VIEW);
    const q = req.query as Record<string, string | undefined>;
    const where = ['k.deleted=0'], args: (string | number)[] = [];
    if (q.status === 'pending') where.push("k.status='pending'");
    if (q.status === 'unbilled') where.push("k.status IN ('pending','cleared')");
    if (q.status === 'billed') where.push("k.status='billed'");
    if (q.table) { where.push('k.table_id=?'); args.push(num(q.table)); }
    if (q.from) { where.push('k.date>=?'); args.push(q.from); }
    if (q.to) { where.push('k.date<=?'); args.push(q.to); }
    if (q.no) { where.push('k.kot_no LIKE ?'); args.push(`%${q.no}%`); }
    const rows = db.prepare(`${KOT_SQL} WHERE ${where.join(' AND ')} ORDER BY k.id`).all(...args) as Kot[];
    return q.lines ? rows.map((k) => ({ ...k, lines: kotLines(k.id) })) : rows;
  }));
  app.get(`${R}/kots/:id`, h((req) => { need(authOf(req), ...KOT_VIEW); return { ...kotFull(req.params.id), last_bills: lastBills() }; }));
  app.post(`${R}/kots`, h((req) => saveKot(authOf(req), req.body ?? {})));
  app.put(`${R}/kots/:id`, h((req) => saveKot(authOf(req), req.body ?? {}, num(req.params.id))));
  app.post(`${R}/kots/:id/clear`, h((req) => {
    const a = authOf(req);
    need(a, ...KOT_NEW, 'sale.modify');
    const r = db.prepare("UPDATE kots SET status='cleared', kitchen_remark=?, cleared_at=?, cleared_by=?, rev=rev+1, updated_at=? WHERE id=? AND status='pending'")
      .run(str(req.body?.remark, 500), nowSql(), a.name, nowSql(), num(req.params.id));
    if (!Number(r.changes)) throw new Error('This KOT is no longer pending');
    return { ok: true };
  }));
  const drop = (action: 'CANCEL' | 'DELETE') => h((req) => {
    const a = authOf(req);
    need(a, 'sale.modify');
    if (action === 'DELETE') need(a, 'feature.delete');
    const reason = str(req.body?.reason, 300);
    if (action === 'CANCEL' && !reason) throw new Error('Remark is required — write why this KOT is cancelled');
    return tx(() => {
      const k = kotFull(req.params.id);
      if (k.status === 'billed') throw new Error(`KOT ${k.kot_no} is billed in ${k.bill_no ?? ''} — change the bill instead`);
      if (k.status === 'cancelled') throw new Error(`KOT ${k.kot_no} is already cancelled`);
      const before = snapshot(k.id);
      // Kept as a cancelled KOT: its number is never used again and the register can account for it.
      db.prepare("UPDATE kots SET status='cancelled', deleted=?, cancel_reason=?, rev=rev+1, updated_at=? WHERE id=?").run(action === 'DELETE' ? 1 : 0, reason, nowSql(), k.id);
      amend(k.id, action, before, a, str(req.body?.machine, 60));
      return { ok: true };
    });
  });
  app.post(`${R}/kots/:id/cancel`, drop('CANCEL'));
  app.post(`${R}/kots/:id/delete`, drop('DELETE'));
  app.post(`${R}/kots/:id/printed`, h((req) => {
    need(authOf(req), ...KOT_VIEW);
    db.prepare('UPDATE kots SET prints=prints+? WHERE id=?').run(Math.max(1, Math.min(99, Math.floor(num(req.body?.copies)) || 1)), num(req.params.id));
    return { ok: true };
  }));
  app.get(`${R}/kots/:id/amendments`, h((req) => { need(authOf(req), ...KOT_VIEW); return db.prepare('SELECT * FROM kot_amendments WHERE kot_id=? ORDER BY id DESC').all(num(req.params.id)); }));

  // ---- transfer
  app.post(`${R}/transfer`, h((req) => {
    const a = authOf(req);
    need(a, 'sale.modify', 'sale.challan');
    return tx(() => {
      const from = tableOf(req.body?.from), to = tableOf(req.body?.to);
      if (from.id === to.id) throw new Error('Select a different table to transfer to');
      if (!to.active) throw new Error(`${to.name} has been removed`);
      const kots = openKots(from.id);
      if (!kots.length) throw new Error(`${from.name} has no unbilled KOT`);
      const amount = r2(kots.reduce((s, k) => s + k.total, 0));
      db.prepare("UPDATE kots SET table_id=?, rev=rev+1, updated_at=? WHERE table_id=? AND status IN ('pending','cleared')").run(to.id, nowSql(), from.id);
      db.prepare('INSERT INTO kot_transfers (from_table_id,to_table_id,kot_ids,kot_nos,amount,user_id,user_name,machine,at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(from.id, to.id, JSON.stringify(kots.map((k) => k.id)), kots.map((k) => k.kot_no).join(', '), amount, a.userId, a.name, str(req.body?.machine, 60), nowSql());
      return { ok: true, kots: kots.length, amount };
    });
  }));

  // ---- bill conversion
  app.get(`${R}/bill-start/:table`, h((req) => {
    need(authOf(req), 'sale.bill');
    const t = tableOf(req.params.table), kots = openKots(t.id), s = settingsOf();
    return { table: t, no: deps.nextBillNo(), kots: kots.map((k) => ({ ...k, lines: kotLines(k.id).filter((l) => !l.is_deleted) })), last_bills: lastBills(), settings: { terms: s.terms, thanks: s.thanks, load_kots: s.load_kots } };
  }));
  app.post(`${R}/bills`, h((req) => convertBill(req, deps)));
  app.get(`${R}/bills/:id`, h((req) => { need(authOf(req), 'sale.bill', 'sale.modify', 'books.registers'); return invoice(num(req.params.id)); }));

  // ---- dispatch
  app.post(`${R}/dispatch`, h((req) => {
    need(authOf(req), 'sale.bill', 'sale.challan', 'sale.modify');
    const b = req.body ?? {}, st = String(b.status);
    if (!['pending', 'out', 'delivered'].includes(st)) throw new Error('Unknown delivery status');
    const [table, key] = b.kind === 'BILL' ? ['restaurant_bills', 'bill_id'] : ['kots', 'id'];
    db.prepare(`UPDATE ${table} SET delivery_status=?, delivery_person=?, delivered_at=? WHERE ${key}=?`).run(st, str(b.person, 60).toUpperCase(), st === 'delivered' ? nowSql() : null, num(b.id));
    return { ok: true };
  }));

  // ---- settings (Control Room)
  app.get(`${R}/settings`, h(() => ({ settings: settingsOf(), log: db.prepare('SELECT * FROM restaurant_setting_log ORDER BY id DESC LIMIT 200').all() })));
  app.put(`${R}/settings`, h((req) => {
    const a = authOf(req);
    need(a, 'masters.company');
    return tx(() => {
      const cur = settingsOf(), b = req.body ?? {};
      const want: Record<string, string> = {};
      for (const [k, v] of Object.entries((b.settings ?? {}) as Record<string, unknown>)) if (EDITABLE.has(k)) want[k] = String(v ?? '').slice(0, 2000);
      if ('load_kots' in want && !['A', 'S'].includes(want.load_kots)) throw new Error('Enter A or S');
      for (const k of ['touch_billing', 'virtual_keyboard', 'ask_waiter', 'kot_required']) if (k in want && !['Y', 'N'].includes(want[k])) throw new Error('Enter Y or N');
      if ('touch_items' in want && !['1', '2'].includes(want.touch_items)) throw new Error('Enter 1 or 2');
      if (b.change_touch && b.change_touch !== 'A') Object.assign(want, changeTouch(String(b.change_touch)));
      const log = db.prepare('INSERT INTO restaurant_setting_log (name,old_val,new_val,user_name,machine,at) VALUES (?,?,?,?,?,?)');
      for (const [k, v] of Object.entries(want)) {
        if (cur[k] === v) continue;
        setSetting(k, v);
        log.run(k, k === 'touch_layout' ? `${cur[k] ? cur[k].split(',').length : 0} ITEMS` : cur[k] ?? '', k === 'touch_layout' ? `${v ? v.split(',').length : 0} ITEMS` : v, a.name, str(b.machine, 60), nowSql());
      }
      return { settings: settingsOf() };
    });
  }));
  app.get(`${R}/touch`, h(() => touchItems()));

  // ---- reports and backup
  app.get(`${R}/reports/:name`, h((req) => {
    const name = String(req.params.name), sql = REPORT_SQL[name];
    if (!sql) throw new Error('Report not found');
    need(authOf(req), ...REPORTS, ...(name === 'dispatch' || name === 'kitchen-pending' || name === 'qr-orders' ? KOT_VIEW : []));
    if (name === 'waiter-profit') need(authOf(req), 'feature.view_cost');
    const from = isDate(req.query.from) ? String(req.query.from) : '0000-01-01', to = isDate(req.query.to) ? String(req.query.to) : '9999-12-31';
    return db.prepare(sql).all(from, to);
  }));
  app.get(`${R}/backup`, h((req, res) => {
    const a = authOf(req);
    need(a, 'masters.company'); need(a, 'feature.view_cost');
    sendBackup(res, companyRow(a.companyId)!.name, db);
  }));
  // The admin panel works without an open company, so it names the company in the address.
  app.get('/api/companies/:id/csv-backup', deps.h((req, res) => {
    const c = companyRow(req.params.id);
    if (!authOf(req).isSuper) throw new Error('Only a SuperAdmin can take this backup');
    if (!c?.is_restaurant) throw new Error('Full Backup (CSV) is for restaurant companies');
    sendBackup(res, c.name, companyDb(c));
  }));
}
function sendBackup(res: Response, name: string, d: DatabaseSync) {
  const file = `${safeName(name)}_full_backup_${stamp()}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="backup.zip"; filename*=UTF-8''${encodeURIComponent(file)}`);
  res.setHeader('X-File-Name', encodeURIComponent(file));
  res.setHeader('Access-Control-Expose-Headers', 'X-File-Name');
  res.end(backupZip(d));
}
