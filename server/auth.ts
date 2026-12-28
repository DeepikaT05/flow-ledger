// Login sessions + role-based access control.
// Every /api request (except login and the company name on the login screen) must
// carry a session token; the user's role is re-read on each request, so a change
// SuperAdmin makes to a role applies immediately — no re-login needed.
import type { Express, Request, Response, NextFunction } from 'express';
import { randomBytes } from 'node:crypto';
import { db, sysDb, hashPassword, checkPassword, useCompany, companyRow } from './db.ts';
import {
  PERMS, PERM_KEYS, SUPER, ANY_VOUCHER, ANY_BILL,
  billCreatePerm, billModifyPerm, voucherPerm,
} from '../shared/perms.ts';
import { GRANTABLE, featurePerms } from '../shared/menuPerms.ts';

/** perms = feature permissions derived from the role's ticks; menu = the ticked menu items + special powers. */
export interface AuthCtx {
  userId: number;
  name: string;
  role: string;
  isSuper: boolean;
  accessType: 'BOTH' | 'APP' | 'WEB';
  appPerms: Record<string, boolean>;
  perms: Set<string>;
  menu: string[];
  /** Companies this user may open; null = all (SuperAdmin, or none ticked). */
  companyIds: number[] | null;
  companyId?: number;
  yearId?: number;
}

// Ensure sessions table exists in sysDb for persistence across server restarts
sysDb.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    seen INTEGER NOT NULL,
    company_id INTEGER,
    year_id INTEGER
  );
  CREATE INDEX IF NOT EXISTS ix_sessions_seen ON sessions(seen);
`);

interface SessionRecord {
  userId: number;
  seen: number;
  companyId?: number;
  yearId?: number;
}

const SESSION_TTL = 7 * 24 * 3600 * 1000; // 7 days (prevents premature session expiration)
/** Memory cache of active sessions — synced with sysDb so server restarts never lose sessions. */
const sessions = new Map<string, SessionRecord>();

function loadSessionsFromDb() {
  try {
    const cutoff = Date.now() - SESSION_TTL;
    sysDb.prepare('DELETE FROM sessions WHERE seen < ?').run(cutoff);
    const rows = sysDb.prepare('SELECT * FROM sessions WHERE seen >= ?').all() as any[];
    for (const r of rows) {
      sessions.set(r.token, {
        userId: r.user_id,
        seen: r.seen,
        companyId: r.company_id ?? undefined,
        yearId: r.year_id ?? undefined,
      });
    }
  } catch (e) {
    console.error('Failed to load sessions from db:', e);
  }
}
loadSessionsFromDb();

function saveSessionToDb(token: string, s: SessionRecord) {
  try {
    sysDb.prepare(`
      INSERT INTO sessions (token, user_id, seen, company_id, year_id)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET
        user_id=excluded.user_id,
        seen=excluded.seen,
        company_id=excluded.company_id,
        year_id=excluded.year_id
    `).run(token, s.userId, s.seen, s.companyId ?? null, s.yearId ?? null);
  } catch (e) {
    console.error('Failed to save session to db:', e);
  }
}

function deleteSessionFromDb(token: string) {
  try {
    sysDb.prepare('DELETE FROM sessions WHERE token=?').run(token);
  } catch (e) {
    console.error('Failed to delete session from db:', e);
  }
}

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

function loadUser(userId: number): AuthCtx | null {
  const u = sysDb.prepare(`SELECT u.id, u.name, u.access_type, u.app_perms, u.company_ids, r.name AS role, r.is_super, r.perms
    FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?`).get(userId) as
    { id: number; name: string; access_type?: string; app_perms?: string; company_ids?: string; role: string; is_super: number; perms: string } | undefined;
  if (!u) return null;
  const menu = JSON.parse(u.perms) as string[];
  let appPerms: Record<string, boolean> = {
    sale: true,
    purchase: true,
    receipt: true,
    payment: true,
    contra: true,
    ledger: true,
    edit: true,
    delete: false,
  };
  try {
    if (u.app_perms && u.app_perms !== '{}') {
      appPerms = { ...appPerms, ...JSON.parse(u.app_perms) };
    }
  } catch {}
  const accessType = (u.access_type === 'APP' || u.access_type === 'WEB' || u.access_type === 'BOTH') ? u.access_type : 'BOTH';
  const ids = parseCompanyIds(u.company_ids);
  return {
    userId: u.id,
    name: u.name,
    role: u.role,
    isSuper: !!u.is_super,
    accessType,
    appPerms,
    perms: new Set(featurePerms(menu)),
    menu,
    companyIds: u.is_super || !ids.length ? null : ids,
  };
}

export const parseCompanyIds = (s: unknown) => String(s ?? '').split(',').map(Number).filter((n) => n > 0);
/** May this user open company `id`? */
export const canOpenCompany = (a: AuthCtx | undefined, id: number) => !!a && (!a.companyIds || a.companyIds.includes(Number(id)));

export const authOf = (req: Request) => (req as unknown as { auth: AuthCtx }).auth;
export const can = (a: AuthCtx | undefined, key: string) => !!a && (a.isSuper || (key !== SUPER && a.perms.has(key)));

const permLabel = (k: string) => (k === SUPER ? 'SuperAdmin only' : PERMS.find((p) => p.key === k)?.label ?? k);

/** Required permissions: every inner list must have at least one key granted. */
type Need = string[][];

function billTypeOf(id: string) {
  return (db.prepare('SELECT type, date FROM bills WHERE id=?').get(Number(id)) as { type: string; date: string } | undefined);
}
function voucherTypeOf(id: string) {
  return (db.prepare('SELECT type, date FROM vouchers WHERE id=?').get(Number(id)) as { type: string; date: string } | undefined);
}

/** What a request needs. null = any logged-in user. `backdate` = the entry date to vet. */
/** Purchase / purchase challan may be entered on an earlier date by every role (never a future one). */
const PAST_DATE_OK = new Set(['PURCHASE', 'PURCHASE_CHALLAN']);
function needsFor(req: Request, a: AuthCtx): { need: Need | null; backdate?: { date?: string; existing?: string; pastOk?: boolean } } {
  const m = req.method, p = req.path, b = req.body ?? {};
  const id = p.split('/')[2];

  if (/^\/roles/.test(p)) return { need: [[SUPER]] };
  if (/^\/admin(\/|$)/.test(p)) return { need: [[SUPER]] };
  if (/^\/users\/\d+\/password$/.test(p) && m === 'PUT') return { need: Number(id) === a.userId ? null : [[SUPER]] };
  if (/^\/users/.test(p)) return { need: [[SUPER]] };
  // Creating / editing companies, backups and new years: SuperAdmin.
  if (/^\/companies/.test(p) && m !== 'GET') return { need: [[SUPER]] };

  if (p === '/company' && m === 'PUT') return { need: [['masters.company']] };
  if (p === '/groups' && m === 'POST') return { need: [['masters.group']] };
  if (p === '/salesmen' && m === 'POST') return { need: [['masters.salesman']] };
  if (/^\/stores/.test(p)) {
    if (m === 'POST' || m === 'PUT') return { need: [['masters.item']] };
    if (m === 'DELETE') return { need: [['masters.item'], ['feature.delete']] };
  }

  if (/^\/ledgers/.test(p)) {
    if (m === 'POST' || m === 'PUT') return { need: [['masters.ledger']] };
    if (m === 'DELETE') return { need: [['masters.ledger'], ['feature.delete']] };
  }
  // STORE TRANSFER (Transactions → Stock Issue): new, alteration, delete.
  if (/^\/store-transfers/.test(p)) {
    const any = ['stock.transfer', 'stock.transfer_modify'];
    if (/^\/store-transfers\/series/.test(p) && m !== 'GET') return { need: m === 'DELETE' ? [['stock.transfer'], ['feature.delete']] : [['stock.transfer']] };
    if (m === 'GET') return { need: [/^\/store-transfers\/\d+$/.test(p) ? [...any, 'reports.stock'] : any] };
    if (m === 'POST') return { need: [['stock.transfer']], backdate: { date: b.date } };
    const cur = db.prepare('SELECT date FROM store_transfers WHERE id=?').get(Number(id)) as { date: string } | undefined;
    if (m === 'PUT') return { need: [['stock.transfer_modify']], backdate: { date: b.date, existing: cur?.date } };
    return { need: [['stock.transfer_modify'], ['feature.delete']] };
  }
  if (/^\/stock-adjustments/.test(p)) return { need: [['masters.item', 'reports.stock']] };
  if (/^\/items/.test(p)) {
    if (/\/(stock-)?register$/.test(p)) return { need: [['reports.stock', 'masters.item']] };
    // Scanning a product's code while billing links it to the item.
    if (/\/barcode$/.test(p) && m === 'PUT') return { need: [['masters.item', 'purchase.bill', 'purchase.challan', 'sale.bill', 'sale.counter']] };
    if (/\/batches$/.test(p) && m === 'POST') return { need: [['masters.item', 'purchase.bill', 'purchase.challan']] };
    if (m === 'POST' || m === 'PUT') return { need: [['masters.item']] };
    if (m === 'DELETE') return { need: [['masters.item'], ['feature.delete']] };
  }

  if (/^\/bills/.test(p)) {
    if (p === '/bills/next-no') return { need: [[billCreatePerm(String(req.query.type))]] };
    if (/^\/bills\/\d+\/print$/.test(p) && m === 'POST') return { need: [[...ANY_BILL, 'books.registers', 'books.daybook', 'books.ledger']] };
    if (m === 'GET') return { need: [[...ANY_BILL, 'books.registers', 'books.ledger']] };
    if (m === 'POST') return { need: [[billCreatePerm(b.type)]], backdate: { date: b.date, pastOk: PAST_DATE_OK.has(b.type) } };
    const cur = billTypeOf(id);
    if (!cur) return { need: null };                          // route answers "not found"
    if (m === 'PUT') return { need: [[billModifyPerm(cur.type)], [billModifyPerm(b.type ?? cur.type)]], backdate: { date: b.date, existing: cur.date, pastOk: PAST_DATE_OK.has(b.type ?? cur.type) } };
    if (m === 'DELETE') return { need: [[billModifyPerm(cur.type)], ['feature.delete']] };
  }

  if (/^\/vouchers/.test(p)) {
    if (p === '/vouchers/next-no') return { need: [[voucherPerm(String(req.query.type))]] };
    if (m === 'GET') return { need: [[...ANY_VOUCHER, 'voucher.modify', 'books.daybook', 'books.registers']] };
    if (m === 'POST') return { need: [[voucherPerm(b.type)]], backdate: { date: b.date } };
    const cur = voucherTypeOf(id);
    if (!cur) return { need: null };
    if (m === 'PUT') return { need: [['voucher.modify'], [voucherPerm(b.type ?? cur.type)]], backdate: { date: b.date, existing: cur.date } };
    if (m === 'DELETE') return { need: [['voucher.modify'], ['feature.delete']] };
  }

  // Jewellery Gold Rates & Makings: changing them is an item-master job; reading is open (bills use them).
  if (/^\/jewel\/(rates|group-making|group-rates)$/.test(p) && m !== 'GET') return { need: [['masters.item']] };
  const r = p.match(/^\/reports\/([a-z0-9-]+)/)?.[1];
  if (r) {
    const map: Record<string, string[]> = {
      ledger: ['books.ledger', 'reports.outstanding'], 'ledger-accounts': ['books.ledger', 'reports.outstanding', 'ledger.list'],
      'trial-balance': ['reports.final'], 'stock-value': ['reports.final'],
      outstanding: ['reports.outstanding'],
      stock: ['reports.stock'], 'store-stock': ['reports.stock'], 'store-transfers': ['reports.stock'], reorder: ['reports.stock'], 'batch-stock': ['reports.stock'],
      'jewel-stock-valuation': ['reports.stock'],
      daybook: ['books.daybook'], 'day-book': ['books.daybook'], 'day-book-tformat': ['books.daybook'], 'sale-book': [...ANY_BILL, 'books.registers', 'books.daybook', 'books.ledger'],
      'gross-profit': ['reports.profit'],
      mis: ['reports.daily'], 'mode-of-payment': ['reports.daily'], 'item-sale': ['reports.daily'],
      'item-sale-detail': ['reports.daily', 'books.registers'], 'party-sale-detail': ['reports.daily', 'books.registers'],
      'mr-sale': ['reports.daily', 'books.registers'],
      gstr3b: ['reports.gst'],
      summary: ['reports.daily', 'books.registers', 'reports.profit'], ageing: ['reports.outstanding'],
    };
    return { need: [map[r] ?? [SUPER]] };
  }
  return { need: null };
}

const PUBLIC = new Set(['POST /login', 'GET /login/users', 'GET /licence']);
/** The guests' QR menu has no login: qrmenu.ts checks the QR code itself and what SuperAdmin allows for it. */
const QR_PUBLIC = /^\/qr\/\d+-[0-9a-f]+(\/[a-z]+)?$/;
/** Calls that work before a company is open. Everything else reads the company's file. */
const NO_COMPANY = /^\/(me|logout|perms|roles|users|companies|session|admin)(\/|$)/;

const sessionOf = (req: Request) => sessions.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));

/** Re-point `db` at this request's company. Handlers call it right before running (see `h`). */
export function bindCompany(req: Request) {
  const a = (req as unknown as { auth?: AuthCtx }).auth;
  // The open company was deleted: company list, log out and admin calls must still work. Calls that
  // read or write books were already refused (409) — they must never fall through to another company.
  if (a?.companyId && !companyRow(a.companyId) && NO_COMPANY.test(req.path.replace(/^\/api/, ''))) {
    a.companyId = a.yearId = undefined;
    return;
  }
  if (a?.companyId) useCompany(a.companyId);
}

/** LIST OF COMPANIES → company chosen. Clears the year until SELECT TO EXECUTE. */
export function setSessionCompany(req: Request, companyId: number) {
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  const s = sessionOf(req);
  if (s) {
    s.companyId = companyId;
    s.yearId = undefined;
    saveSessionToDb(token, s);
  }
}
export function setSessionYear(req: Request, yearId: number) {
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  const s = sessionOf(req);
  if (s) {
    s.yearId = yearId;
    saveSessionToDb(token, s);
  }
}

/**
 * Express also answers /USERS, /users/ and /%75sers as /users, but needsFor() compares the path as written —
 * so any other spelling would skip the role check. Every route is plain lower case; only a scanned code may differ.
 */
const SCAN_PATH = /^\/(jewel\/ref|batches\/scan)\/[^/]+$/;
const isPlainPath = (p: string) => SCAN_PATH.test(p) || !/[A-Z%]|\/\/|.\/$/.test(p);

export function authMiddleware(req: Request, res: Response, next: NextFunction) {
  if (!isPlainPath(req.path)) { res.status(404).json({ error: 'Not found' }); return; }
  if (PUBLIC.has(`${req.method} ${req.path}`)) return next();
  if (QR_PUBLIC.test(req.path)) return next();
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  let s = sessions.get(token);
  if (!s && token) {
    const row = sysDb.prepare('SELECT * FROM sessions WHERE token=?').get(token) as any;
    if (row && Date.now() - row.seen <= SESSION_TTL) {
      s = {
        userId: row.user_id,
        seen: row.seen,
        companyId: row.company_id ?? undefined,
        yearId: row.year_id ?? undefined,
      };
      sessions.set(token, s);
    }
  }
  if (!s || Date.now() - s.seen > SESSION_TTL) {
    if (token) {
      sessions.delete(token);
      deleteSessionFromDb(token);
    }
    res.status(401).json({ error: 'Session expired — please log in again' });
    return;
  }
  const a = loadUser(s.userId);
  if (!a) {
    sessions.delete(token);
    deleteSessionFromDb(token);
    res.status(401).json({ error: 'User no longer exists' });
    return;
  }
  // Refresh seen timestamp in DB if more than 60s has passed since last update
  if (Date.now() - s.seen > 60000) {
    s.seen = Date.now();
    saveSessionToDb(token, s);
  }
  a.companyId = s.companyId;
  a.yearId = s.yearId;
  (req as unknown as { auth: AuthCtx }).auth = a;
  if (!NO_COMPANY.test(req.path)) {
    if (!s.companyId) {
      const first = (sysDb.prepare('SELECT id FROM companies ORDER BY id').all() as { id: number }[]).find((c) => canOpenCompany(a, c.id));
      if (first) {
        s.companyId = first.id;
        a.companyId = first.id;
        saveSessionToDb(token, s);
      } else {
        res.status(409).json({ error: 'No company open — select one from the LIST OF COMPANIES (F1)' });
        return;
      }
    }
    try { useCompany(s.companyId); } catch (e) { res.status(409).json({ error: (e as Error).message }); return; }
  }

  const { need, backdate } = needsFor(req, a);
  const missing = (need ?? []).find((anyOf) => !anyOf.some((k) => can(a, k)));
  if (missing) {
    res.status(403).json({ error: `Access denied — role ${a.role} needs: ${permLabel(missing[0])}` });
    return;
  }
  if (backdate?.date && !can(a, 'feature.backdate') && backdate.date !== today() && backdate.date !== backdate.existing
    && !(backdate.pastOk && backdate.date < today())) {
    res.status(403).json({ error: `Date change not allowed for role ${a.role} — use today's date` });
    return;
  }
  next();
}

/** Hide cost / margin figures from roles without "See purchase rate, cost, margin & profit". */
const COST_KEYS = new Set(['purchase_rate', 'cost', 'profit', 'value']);
export function maskCost(req: Request, data: unknown): unknown {
  if (req.method !== 'GET' || can(authOf(req), 'feature.view_cost')) return data;
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, COST_KEYS.has(k) ? null : strip(x)]));
    }
    return v;
  };
  return strip(data);
}

// ---------------------------------------------------------------- routes
type H = (req: Request, res: Response) => unknown;

export function registerAuthRoutes(app: Express, h: (fn: H) => (req: Request, res: Response, next: NextFunction) => void) {
  const session = (a: AuthCtx, token?: string) => ({
    id: a.userId,
    name: a.name,
    role: a.role,
    is_super: a.isSuper,
    access_type: a.accessType,
    app_perms: a.appPerms,
    perms: a.isSuper ? PERM_KEYS : [...a.perms],
    menu: a.isSuper ? [...GRANTABLE] : a.menu,
    company_id: a.companyId,
    company_ids: a.companyIds,
    year_id: a.yearId,
    ...(token ? { token } : {}),
  });

  app.get('/api/login/users', h(() => sysDb.prepare('SELECT name FROM users ORDER BY name').all()));
  app.post('/api/login', h((req, res) => {
    const { name, password, platform } = req.body ?? {};
    const u = sysDb.prepare('SELECT * FROM users WHERE name=?').get(String(name ?? '')) as
      { id: number; salt: string; hash: string; access_type?: string } | undefined;
    if (!u || !checkPassword(String(password ?? ''), u.salt, u.hash)) {
      res.status(401).json({ error: 'Invalid User Name or Password' });
      return;
    }
    const accessType = u.access_type || 'BOTH';
    if (platform === 'app' && accessType === 'WEB') {
      res.status(403).json({ error: 'This user account is configured for Web only. APK / Mobile App access is disabled.' });
      return;
    }
    if (platform !== 'app' && accessType === 'APP') {
      res.status(403).json({ error: 'This user account is configured for Mobile App (APK) only. Web access is disabled.' });
      return;
    }
    const a = loadUser(u.id);
    if (!a) { res.status(401).json({ error: 'User has no role' }); return; }
    const token = randomBytes(32).toString('hex');
    // Ctrl+U (change user) keeps the company and year that are open.
    const wanted = companyRow(req.body?.company_id)?.id;
    const companyId = wanted && canOpenCompany(a, wanted) ? wanted : undefined;
    const sess: SessionRecord = {
      userId: u.id,
      seen: Date.now(),
      companyId,
      yearId: companyId ? Number(req.body?.year_id) || undefined : undefined,
    };
    sessions.set(token, sess);
    saveSessionToDb(token, sess);
    return { token, ...session(a, token) };
  }));
  app.post('/api/logout', h((req) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    sessions.delete(token);
    deleteSessionFromDb(token);
    return { ok: true };
  }));
  app.get('/api/me', h((req) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    return session(authOf(req), token);
  }));
  app.get('/api/perms', h(() => PERMS));

  // ---- roles (SuperAdmin only — enforced in needsFor)
  const cleanPerms = (p: unknown) => (Array.isArray(p) ? [...new Set(p.filter((k) => GRANTABLE.has(k)))] : []);
  app.get('/api/roles', h(() => (sysDb.prepare(`SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id=r.id) AS users
    FROM roles r ORDER BY r.is_super DESC, r.name`).all() as { perms: string }[]).map((r) => ({ ...r, perms: JSON.parse(r.perms) }))));
  app.post('/api/roles', h((req) => {
    const name = String(req.body?.name ?? '').trim().toUpperCase();
    if (!name) throw new Error('Role name is required');
    const r = sysDb.prepare('INSERT INTO roles (name,is_super,perms,menu_perms) VALUES (?,0,?,1)').run(name, JSON.stringify(cleanPerms(req.body?.perms)));
    return { id: Number(r.lastInsertRowid) };
  }));
  app.put('/api/roles/:id', h((req) => {
    const role = sysDb.prepare('SELECT * FROM roles WHERE id=?').get(req.params.id) as { is_super: number; name: string } | undefined;
    if (!role) throw new Error('Role not found');
    if (role.is_super) throw new Error('SUPERADMIN always has every feature and cannot be changed');
    const name = req.body?.name ? String(req.body.name).trim().toUpperCase() : role.name;
    sysDb.prepare('UPDATE roles SET name=?, perms=? WHERE id=?').run(name, JSON.stringify(cleanPerms(req.body?.perms)), req.params.id);
    return { ok: true };
  }));
  app.delete('/api/roles/:id', h((req) => {
    const role = sysDb.prepare('SELECT is_super FROM roles WHERE id=?').get(req.params.id) as { is_super: number } | undefined;
    if (!role) throw new Error('Role not found');
    if (role.is_super) throw new Error('SUPERADMIN role cannot be deleted');
    if (sysDb.prepare('SELECT 1 FROM users WHERE role_id=?').get(req.params.id)) throw new Error('Move the users in this role to another role first');
    sysDb.prepare('DELETE FROM roles WHERE id=?').run(req.params.id);
    return { ok: true };
  }));

  // ---- users (SuperAdmin only, except changing your own password)
  /** company_ids from the admin form ([1,3]) → "1,3"; undefined when not sent. */
  const companyIdsOf = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter((n) => n > 0).join(',') : undefined);
  const superCount = () => (sysDb.prepare('SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id=u.role_id WHERE r.is_super=1').get() as { c: number }).c;
  const isSuperUser = (id: string | number) => !!(sysDb.prepare('SELECT r.is_super FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?').get(id) as { is_super: number } | undefined)?.is_super;

  const saveUserLedgerShares = (userId: number | string, modeRaw: unknown, idsRaw: unknown) => {
    const mode = modeRaw === 'CUSTOM' ? 'CUSTOM' : 'DEFAULT';
    sysDb.prepare('UPDATE users SET shared_ledger_mode=? WHERE id=?').run(mode, userId);
    if (Array.isArray(idsRaw)) {
      const validIds = new Set((sysDb.prepare('SELECT id FROM companies').all() as { id: number }[]).map((x) => x.id));
      const ids = [...new Set(idsRaw.map(Number).filter((n) => Number.isInteger(n) && n > 0 && validIds.has(n)))];
      sysDb.prepare('DELETE FROM user_ledger_shares WHERE user_id=?').run(userId);
      const ins = sysDb.prepare('INSERT INTO user_ledger_shares (user_id, source_company_id) VALUES (?, ?)');
      for (const sid of ids) ins.run(userId, sid);
    }
  };

  app.get('/api/users', h(() => (sysDb.prepare(`SELECT u.id, u.name, u.role_id, u.access_type, u.app_perms, u.company_ids, u.shared_ledger_mode, r.name AS role, r.is_super
    FROM users u LEFT JOIN roles r ON r.id=u.role_id ORDER BY r.is_super DESC, u.name`).all() as any[]).map((u) => {
      let parsedAppPerms: Record<string, boolean> = {
        sale: true,
        purchase: true,
        receipt: true,
        payment: true,
        contra: true,
        ledger: true,
        edit: true,
        delete: false,
      };
      try {
        if (u.app_perms && u.app_perms !== '{}') {
          parsedAppPerms = { ...parsedAppPerms, ...JSON.parse(u.app_perms) };
        }
      } catch {}
      const sharedIds = (sysDb.prepare('SELECT source_company_id FROM user_ledger_shares WHERE user_id=? ORDER BY source_company_id').all(u.id) as { source_company_id: number }[])
        .map((x) => x.source_company_id);
      return {
        ...u,
        access_type: u.access_type || 'BOTH',
        app_perms: parsedAppPerms,
        company_ids: parseCompanyIds(u.company_ids),
        shared_ledger_mode: u.shared_ledger_mode === 'CUSTOM' ? 'CUSTOM' : 'DEFAULT',
        shared_ledger_company_ids: sharedIds,
      };
    })));
  app.post('/api/users', h((req) => {
    const { name, password, role_id, access_type, app_perms, shared_ledger_mode, shared_ledger_company_ids } = req.body ?? {};
    if (!name || !password) throw new Error('User name and password are required');
    if (!sysDb.prepare('SELECT 1 FROM roles WHERE id=?').get(role_id)) throw new Error('Select a role');
    const validAccess = ['BOTH', 'APP', 'WEB'].includes(access_type) ? access_type : 'BOTH';
    const permsJson = typeof app_perms === 'object' ? JSON.stringify(app_perms) : (typeof app_perms === 'string' ? app_perms : '{}');
    const { salt, hash } = hashPassword(String(password));
    const r = sysDb.prepare('INSERT INTO users (name,salt,hash,role_id,access_type,app_perms,company_ids) VALUES (?,?,?,?,?,?,?)')
      .run(String(name).trim().toUpperCase(), salt, hash, role_id, validAccess, permsJson, companyIdsOf(req.body?.company_ids) ?? '');
    if (shared_ledger_mode !== undefined || shared_ledger_company_ids !== undefined) {
      saveUserLedgerShares(Number(r.lastInsertRowid), shared_ledger_mode, shared_ledger_company_ids);
    }
    return { id: Number(r.lastInsertRowid) };
  }));
  app.put('/api/users/:id', h((req) => {
    const { role_id, access_type, app_perms, shared_ledger_mode, shared_ledger_company_ids } = req.body ?? {};
    const role = sysDb.prepare('SELECT is_super FROM roles WHERE id=?').get(role_id) as { is_super: number } | undefined;
    if (!role) throw new Error('Select a role');
    if (isSuperUser(req.params.id) && !role.is_super && superCount() <= 1) throw new Error('This is the last SuperAdmin — create another SuperAdmin first');
    const validAccess = ['BOTH', 'APP', 'WEB'].includes(access_type) ? access_type : undefined;
    const permsJson = app_perms !== undefined ? (typeof app_perms === 'object' ? JSON.stringify(app_perms) : String(app_perms)) : undefined;

    if (validAccess !== undefined && permsJson !== undefined) {
      sysDb.prepare('UPDATE users SET role_id=?, access_type=?, app_perms=? WHERE id=?').run(role_id, validAccess, permsJson, req.params.id);
    } else if (validAccess !== undefined) {
      sysDb.prepare('UPDATE users SET role_id=?, access_type=? WHERE id=?').run(role_id, validAccess, req.params.id);
    } else {
      sysDb.prepare('UPDATE users SET role_id=? WHERE id=?').run(role_id, req.params.id);
    }
    const cos = companyIdsOf(req.body?.company_ids);
    if (cos !== undefined) sysDb.prepare('UPDATE users SET company_ids=? WHERE id=?').run(cos, req.params.id);
    if (shared_ledger_mode !== undefined || shared_ledger_company_ids !== undefined) {
      saveUserLedgerShares(req.params.id, shared_ledger_mode, shared_ledger_company_ids);
    }
    return { ok: true };
  }));
  app.put('/api/users/:id/access', h((req) => {
    const u = sysDb.prepare('SELECT id FROM users WHERE id=?').get(req.params.id);
    if (!u) throw new Error('User not found');
    const cos = companyIdsOf(req.body?.company_ids);
    if (cos !== undefined) sysDb.prepare('UPDATE users SET company_ids=? WHERE id=?').run(cos, req.params.id);
    if (req.body?.shared_ledger_mode !== undefined || req.body?.shared_ledger_company_ids !== undefined) {
      saveUserLedgerShares(req.params.id, req.body?.shared_ledger_mode, req.body?.shared_ledger_company_ids);
    }
    return { ok: true };
  }));
  app.put('/api/users/:id/password', h((req) => {
    const a = authOf(req);
    const { old_password, password } = req.body ?? {};
    const u = sysDb.prepare('SELECT * FROM users WHERE id=?').get(req.params.id) as { salt: string; hash: string } | undefined;
    if (!u) throw new Error('User not found');
    if (!password) throw new Error('New password is required');
    // SuperAdmin can reset anyone's password; others must prove the old one.
    if (!a.isSuper && !checkPassword(String(old_password ?? ''), u.salt, u.hash)) throw new Error('Old password is wrong');
    const { salt, hash } = hashPassword(String(password));
    sysDb.prepare('UPDATE users SET salt=?, hash=? WHERE id=?').run(salt, hash, req.params.id);
    return { ok: true };
  }));
  app.delete('/api/users/:id', h((req) => {
    if (Number(req.params.id) === authOf(req).userId) throw new Error('You cannot delete yourself');
    if (isSuperUser(req.params.id) && superCount() <= 1) throw new Error('This is the last SuperAdmin');
    sysDb.prepare('DELETE FROM users WHERE id=?').run(req.params.id);
    return { ok: true };
  }));
}
