import express, { type Request, type Response, type NextFunction } from 'express';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { SQLInputValue } from 'node:sqlite';
import { db, sysDb, tx, sysLedger, SYS, dataDir, companyRow, companyDb, currentFy, hashPassword, generateUniqueCompanyCode, previewNextLedgerCodes, createLedgerAtomic, migrateCompanyAndLedgerCodes, activeCompanyId, nextCompanyId, deleteCompany, restoreCompany, type Row } from './db.ts';
import { registerTagPrint } from './tagprint.ts';
import { registerRestaurantRoutes, billNeedsKot, isRestaurant } from './restaurant.ts';
import { registerQrRoutes } from './qrmenu.ts';
import { registerStoreTransfers } from './storetransfer.ts';
import { initRestaurant, hasVouchers, RESTAURANT_BUSINESS, RESTAURANT_STYLE } from './restaurantDb.ts';
import { companyZip, allCompaniesZip } from './exportzip.ts';
import type { CompanyRow } from './db.ts';
import { authMiddleware, registerAuthRoutes, maskCost, authOf, can, bindCompany, setSessionCompany, setSessionYear, canOpenCompany } from './auth.ts';
import { resolveBillType } from '../shared/gst.ts';

const app = express();
app.use('/api/print-tags', express.json({ limit: '25mb' }));   // tag bitmaps (before the 100 kb default)
app.use(express.json());
app.use(express.static(join(process.cwd(), 'public')));
app.use('/api', authMiddleware);   // login + role checks for every API call
registerTagPrint(app);             // jewellery tags straight to the label printer (no print dialog)

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
/** Entry date → YYYY-MM-DD. Accepts DD-MM-YY(YY) with - / . too; throws on anything that is not a real date
 *  (a date like '7-12-26' saved as-is never matches the year's date range, so it vanishes from ledgers). */
function isoDate(v: unknown): string {
  const s = String(v ?? '').trim();
  let y: number, mo: number, d: number;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; } else {
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
    if (!m) throw new Error(`Invalid date "${s}" — enter it as DD-MM-YYYY`);
    d = +m[1]; mo = +m[2]; y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  }
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) throw new Error(`Invalid date "${s}" — enter it as DD-MM-YYYY`);
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

type Handler = (req: Request, res: Response) => unknown;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  try {
    bindCompany(req);   // this request's company file; fn runs synchronously right after
    const out = fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(maskCost(req, out));
  } catch (e) {
    next(e);
  }
};

// ---------------------------------------------------------------- stock
const IN_TYPES = `'PURCHASE','PURCHASE_CHALLAN','SALE_RETURN'`;
const OUT_TYPES = `'SALE','SALE_CHALLAN','COUNTER_SALE','PURCHASE_RETURN'`;
/** The store (STORE MASTER) a product is kept in — items.details.store_id; MAIN STORE (id 1) when unset or gone. */
const ITEM_STORE = `COALESCE((SELECT st.id FROM stores st WHERE st.id = CAST(json_extract(i.details,'$.store_id') AS INTEGER)), 1)`;
const STOCK_SQL = `
  SELECT i.*, ${ITEM_STORE} AS store_id,
    COALESCE((SELECT st.name FROM stores st WHERE st.id = ${ITEM_STORE}), 'MAIN STORE') AS store_name,
    i.opening_stock
    + COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
                WHERE bi.item_id=i.id AND b.type IN (${IN_TYPES})),0)
    - COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
                WHERE bi.item_id=i.id AND b.type IN (${OUT_TYPES})),0) AS stock
  FROM items i`;

// ---------------------------------------------------------------- company / groups / financial years
interface YearRow { id: number; code: string; fy_start: string; fy_end: string; backup_upto: string | null; freez_upto: string | null }

function ensureCarryForwardTables(d: typeof db) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS ledger_year_openings (
      id INTEGER PRIMARY KEY,
      year_id INTEGER NOT NULL REFERENCES company_years(id) ON DELETE CASCADE,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      opening REAL NOT NULL DEFAULT 0,
      opening_type TEXT NOT NULL DEFAULT 'Dr' CHECK (opening_type IN ('Dr','Cr')),
      source_year_id INTEGER REFERENCES company_years(id) ON DELETE SET NULL,
      carried_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      UNIQUE(year_id, ledger_id)
    );
    CREATE INDEX IF NOT EXISTS ix_lyo_year ON ledger_year_openings(year_id);
    CREATE TABLE IF NOT EXISTS carry_forward_logs (
      id INTEGER PRIMARY KEY,
      from_year_id INTEGER NOT NULL REFERENCES company_years(id) ON DELETE CASCADE,
      to_year_id INTEGER NOT NULL REFERENCES company_years(id) ON DELETE CASCADE,
      ledgers_count INTEGER NOT NULL DEFAULT 0,
      mode TEXT NOT NULL DEFAULT 'AUTO',
      performed_by_id INTEGER NOT NULL DEFAULT 0,
      performed_by_name TEXT NOT NULL DEFAULT '',
      performed_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      notes TEXT NOT NULL DEFAULT ''
    );
  `);
}

function activeYearContext(d: typeof db, yearId?: number) {
  ensureCarryForwardTables(d);
  const years = d.prepare('SELECT * FROM company_years ORDER BY fy_start ASC, id ASC').all() as unknown as YearRow[];
  const idx = years.length ? Math.max(0, yearId ? years.findIndex((x) => Number(x.id) === Number(yearId)) : years.length - 1) : -1;
  const year = idx >= 0 ? years[idx] : undefined;
  const hasCarried = year ? !!(d.prepare('SELECT 1 FROM ledger_year_openings WHERE year_id=? LIMIT 1').get(year.id)) : false;
  return {
    years,
    year,
    index: idx,
    isEarliest: idx <= 0,
    isLatest: idx === years.length - 1,
    hasPrev: idx > 0,
    hasNext: idx >= 0 && idx < years.length - 1,
    prevYear: idx > 0 ? years[idx - 1] : undefined,
    fyStart: year?.fy_start ?? '0000-01-01',
    fyEnd: year?.fy_end ?? '9999-12-31',
    hasCarried,
  };
}

function yearOpeningMap(d: typeof db, ctx: ReturnType<typeof activeYearContext>) {
  const map = new Map<number, { opening: number; opening_type: 'Dr' | 'Cr'; signed: number }>();
  if (!ctx.year || ctx.isEarliest) return map;
  const rows = d.prepare('SELECT ledger_id, opening, opening_type FROM ledger_year_openings WHERE year_id=?')
    .all(ctx.year.id) as Array<{ ledger_id: number; opening: number; opening_type: string }>;
  for (const r of rows) {
    const t = r.opening_type === 'Cr' ? 'Cr' : 'Dr';
    const v = num(r.opening);
    map.set(Number(r.ledger_id), { opening: v, opening_type: t, signed: t === 'Dr' ? v : -v });
  }
  return map;
}

function carryForwardYear(
  d: typeof db,
  fromYearId: number,
  toYearId: number,
  actor: { userId: number; name: string },
  mode: 'AUTO' | 'RECALCULATE' = 'AUTO',
  notes = '',
) {
  ensureCarryForwardTables(d);
  const fromYear = d.prepare('SELECT * FROM company_years WHERE id=?').get(fromYearId) as YearRow | undefined;
  const toYear = d.prepare('SELECT * FROM company_years WHERE id=?').get(toYearId) as YearRow | undefined;
  if (!fromYear || !toYear) throw new Error('Financial year not found for carry forward');
  if (fromYear.id === toYear.id) throw new Error('Source and target financial years must be different');
  if (fromYear.fy_end >= toYear.fy_start) throw new Error('Target financial year must start after source financial year');

  const fromCtx = activeYearContext(d, fromYear.id);
  const fromMap = yearOpeningMap(d, fromCtx);
  const ledgers = d.prepare('SELECT id, opening, opening_type FROM ledgers').all() as Array<{ id: number; opening: number; opening_type: string }>;
  const netRows = d.prepare('SELECT ledger_id, COALESCE(SUM(debit - credit), 0) AS net FROM ledger_entries WHERE date>=? AND date<=? GROUP BY ledger_id')
    .all(fromYear.fy_start, fromYear.fy_end) as Array<{ ledger_id: number; net: number }>;
  const netMap = new Map(netRows.map((x) => [Number(x.ledger_id), num(x.net)]));

  const upsert = d.prepare(`
    INSERT INTO ledger_year_openings (year_id, ledger_id, opening, opening_type, source_year_id, carried_at)
    VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(year_id, ledger_id) DO UPDATE SET
      opening = excluded.opening,
      opening_type = excluded.opening_type,
      source_year_id = excluded.source_year_id,
      carried_at = excluded.carried_at
  `);

  d.exec('BEGIN IMMEDIATE');
  try {
    for (const l of ledgers) {
      const openSigned = fromCtx.isEarliest
        ? (l.opening_type === 'Cr' ? -num(l.opening) : num(l.opening))
        : (fromMap.get(Number(l.id))?.signed ?? 0);
      const closingSigned = r2(openSigned + (netMap.get(Number(l.id)) ?? 0));
      const absOpen = Math.abs(closingSigned);
      const openType = closingSigned >= 0 ? 'Dr' : 'Cr';
      upsert.run(toYear.id, l.id, absOpen, openType, fromYear.id);
    }
    d.prepare(`INSERT INTO carry_forward_logs (from_year_id, to_year_id, ledgers_count, mode, performed_by_id, performed_by_name, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(fromYear.id, toYear.id, ledgers.length, mode, actor.userId, actor.name, notes || `Carried forward ${fromYear.code} -> ${toYear.code}`);
    d.exec('COMMIT');
    return { ledgers_count: ledgers.length, from_year: fromYear, to_year: toYear };
  } catch (e) {
    try { d.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}

// The open company, with fy_start / fy_end of the year chosen on SELECT TO EXECUTE.
app.get('/api/company', h((req) => {
  const c = db.prepare('SELECT * FROM company WHERE id=1').get() as Row;
  const ctx = activeYearContext(db, authOf(req).yearId);
  const y = ctx.year;
  // COMPANY CREATION's Working Style / Selection decide how batches are taken in bills.
  const sysCo = companyRow(authOf(req).companyId);
  const det = JSON.parse(String((sysCo as { details?: string } | undefined)?.details ?? '{}')) as Record<string, string>;
  const style = det.style_alt || 'Self-Secondary';
  return { ...c, company_id: authOf(req).companyId, company_code: sysCo?.company_code ?? '', working_style: style, business_type: det.business ?? '',
    is_restaurant: sysCo?.is_restaurant ? 1 : 0,
    ...(y ? {
      year_id: y.id, fy_start: y.fy_start, fy_end: y.fy_end, year_code: y.code,
      is_earliest_year: ctx.isEarliest, is_latest_year: ctx.isLatest, has_prev_year: ctx.hasPrev, has_next_year: ctx.hasNext,
    } : {}) };
}));
app.put('/api/company', h((req) => {
  const sysCo = companyRow(authOf(req).companyId);
  if (req.body?.company_code !== undefined && String(req.body.company_code) !== String(sysCo?.company_code ?? '')) {
    throw new Error('Company Code is permanent and cannot be modified');
  }
  const c = req.body;
  db.prepare('UPDATE company SET name=?,address1=?,address2=?,gstin=?,state=?,email=?,phone=? WHERE id=1')
    .run(c.name, c.address1 ?? '', c.address2 ?? '', c.gstin ?? '', c.state ?? '', c.email ?? '', c.phone ?? '');
  sysDb.prepare('UPDATE companies SET address1=?,address2=?,gstin=?,state=? WHERE id=?')
    .run(c.address1 ?? '', c.address2 ?? '', c.gstin ?? '', c.state ?? '', authOf(req).companyId ?? -1);
  return { ok: true };
}));

// ---------------------------------------------------------------- LIST OF COMPANIES
/** Licence holder shown on the login screen (before anyone has logged in). */
app.get('/api/licence', h(() => {
  const c = sysDb.prepare('SELECT name FROM companies ORDER BY id LIMIT 1').get() as { name: string } | undefined;
  return { user: c?.name ?? '' };
}));
// Only the companies this user may open (SuperAdmin ▸ Users ▸ Company access).
const sharedLedgerCompanyIds = (targetCompanyId: number): number[] =>
  (sysDb.prepare('SELECT source_company_id FROM company_ledger_shares WHERE target_company_id=? ORDER BY source_company_id').all(targetCompanyId) as { source_company_id: number }[])
    .map((r) => r.source_company_id);

const sharedLedgerCompanyIdsForUser = (userId: number, targetCompanyId: number): number[] => {
  const u = sysDb.prepare('SELECT shared_ledger_mode FROM users WHERE id=?').get(userId) as { shared_ledger_mode?: string } | undefined;
  if (u?.shared_ledger_mode === 'CUSTOM') {
    return (sysDb.prepare('SELECT source_company_id FROM user_ledger_shares WHERE user_id=? ORDER BY source_company_id').all(userId) as { source_company_id: number }[])
      .map((r) => r.source_company_id)
      .filter((id) => id !== targetCompanyId);
  }
  return sharedLedgerCompanyIds(targetCompanyId);
};

const isLedgerShareAllowed = (userId: number, targetCompanyId: number, sourceCompanyId: number): boolean =>
  sourceCompanyId !== targetCompanyId && sharedLedgerCompanyIdsForUser(userId, targetCompanyId).includes(sourceCompanyId);

const companyLabel = (c: { name: unknown; company_code?: unknown; station?: unknown }) => (c.company_code ? `${c.name}-${c.company_code}` : String(c.name));

/** Returns the database to read for a ledger request (supports view-only ?company_id= when shared by SuperAdmin, or any company for SuperAdmin). */
function resolveLedgerReadDb(req: express.Request) {
  const a = authOf(req);
  const curId = Number(a.companyId || 0);
  const reqId = Number(req.query.company_id || 0);
  if (!reqId || reqId === curId) return db;
  if (!a.isSuper && (!curId || !isLedgerShareAllowed(a.userId, curId, reqId))) {
    throw new Error('Access denied — this company ledger is not shared');
  }
  const c = companyRow(reqId);
  if (!c) throw new Error('Source company not found');
  return companyDb(c);
}

/** Returns the database to write for a ledger request (allows SuperAdmin to edit cross-company ledgers via ?company_id=). */
function resolveLedgerWriteDb(req: express.Request) {
  const a = authOf(req);
  const curId = Number(a.companyId || 0);
  const reqId = Number(req.query.company_id || 0);
  if (!reqId || reqId === curId) return db;
  if (!a.isSuper) throw new Error('Access denied — only SuperAdmin can modify another company\'s ledger');
  const c = companyRow(reqId);
  if (!c) throw new Error('Source company not found');
  return companyDb(c);
}

app.get('/api/companies', h((req) => (sysDb.prepare('SELECT * FROM companies ORDER BY name').all() as Row[])
  .filter((c) => canOpenCompany(authOf(req), Number(c.id))).map((c) => {
  const { pw_salt: _s, pw_hash: _h, ...det } = JSON.parse(String(c.details ?? '{}')) as Record<string, string>;
  const shared_ledger_company_ids = sharedLedgerCompanyIds(Number(c.id));
  return { ...c, business_type: det.business || '', details: JSON.stringify({ ...det, has_password: _h ? '1' : '' }), shared_ledger_company_ids };
})));

app.put('/api/companies/:id/ledger-shares', h((req) => {
  const c = companyRow(req.params.id);
  if (!c) throw new Error('Company not found');
  const raw: unknown[] = Array.isArray(req.body?.source_company_ids) ? req.body.source_company_ids : [];
  const validIds = new Set((sysDb.prepare('SELECT id FROM companies').all() as { id: number }[]).map((x) => x.id));
  const ids: number[] = [...new Set(raw.map(Number).filter((id) => Number.isInteger(id) && id > 0 && id !== Number(c.id) && validIds.has(id)))];
  sysDb.exec('BEGIN');
  try {
    sysDb.prepare('DELETE FROM company_ledger_shares WHERE target_company_id=?').run(c.id);
    const ins = sysDb.prepare('INSERT INTO company_ledger_shares (target_company_id, source_company_id) VALUES (?, ?)');
    for (const sid of ids) ins.run(c.id, sid);
    sysDb.exec('COMMIT');
  } catch (e) {
    sysDb.exec('ROLLBACK');
    throw e;
  }
  return { ok: true, source_company_ids: ids };
}));
const companyFields = (b: Record<string, unknown>) => {
  const name = String(b.name ?? '').trim().toUpperCase();
  if (!name) throw new Error('Company name is required');
  return [name, String(b.station ?? '').trim().toUpperCase(), String(b.address1 ?? ''), String(b.address2 ?? ''),
    String(b.gstin ?? ''), String(b.state ?? '')];
};
/** COMPANY CREATION's extra fields: a flat object of short strings, merged over what is stored. */
const companyDetails = (b: Record<string, unknown>, old = '{}') => {
  const out: Record<string, string> = JSON.parse(old || '{}');
  const d = b.details;
  if (d && typeof d === 'object') {
    for (const [k, v] of Object.entries(d as Record<string, unknown>).slice(0, 60)) {
      if (k.startsWith('pw_') || k === 'has_password' || !/^[a-z_0-9]{1,30}$/.test(k) || (typeof v !== 'string' && typeof v !== 'number')) continue;
      if (k === 'password') {   // kept only as a hash; blank leaves the old one
        if (String(v)) { const p = hashPassword(String(v)); out.pw_salt = p.salt; out.pw_hash = p.hash; }
        continue;
      }
      out[k] = String(v).slice(0, 200);
    }
  }
  if (b.business_type) out.business = String(b.business_type).slice(0, 100);
  if (b.business) out.business = String(b.business).slice(0, 100);
  return out;
};
/** "Restaurant Company" toggle: a restaurant always has Marg's RESTAURANT [TABLE WISE] type and style. */
const setRestaurant = (id: number, det: Record<string, string>) => {
  sysDb.prepare("UPDATE companies SET is_restaurant=1, db_type='restaurant', details=? WHERE id=?")
    .run(JSON.stringify({ ...det, business: RESTAURANT_BUSINESS, style: 'Normal (W/o Secondary)', style_alt: RESTAURANT_STYLE }), id);
};
const isDate = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(String(s)));
app.post('/api/companies', h((req) => {
  if (req.body?.company_code !== undefined && String(req.body.company_code).trim() !== '') {
    throw new Error('Company Code is auto-generated and cannot be set manually');
  }
  const f = companyFields(req.body ?? {});
  const det = companyDetails(req.body ?? {});
  let fy = currentFy();
  let fyEnd = `${Number(fy.slice(0, 4)) + 1}-03-31`;
  if (isDate(req.body?.fy_start)) {
    fy = String(req.body.fy_start);
    fyEnd = isDate(req.body?.fy_end) && String(req.body.fy_end) > fy ? String(req.body.fy_end) : `${Number(fy.slice(0, 4)) + 1}-03-31`;
  }
  const file = `companies/c${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}.db`;
  let newId = 0;
  let companyCode = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    companyCode = generateUniqueCompanyCode();
    try {
      const r = sysDb.prepare('INSERT INTO companies (id,name,station,address1,address2,gstin,state,file,details,company_code) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(nextCompanyId(), ...f, file, JSON.stringify(det), companyCode);
      newId = Number(r.lastInsertRowid);
      break;
    } catch (e) {
      if (!/UNIQUE constraint failed/i.test((e as Error).message)) throw e;
    }
  }
  if (!newId) throw new Error('Failed to generate a unique Company Code');
  if (req.body?.is_restaurant) setRestaurant(newId, det);
  const c = companyRow(newId)!;
  const d = companyDb(c);   // creates the file: groups, system ledgers, first year
  migrateCompanyAndLedgerCodes(c.id);
  d.prepare('UPDATE company SET name=?, fy_start=?, fy_end=?, email=?, phone=? WHERE id=1').run(companyLabel(c), fy, fyEnd, det.email ?? '', det.phone ?? '');
  d.prepare("UPDATE company_years SET fy_start=?, fy_end=? WHERE code='A01'").run(fy, fyEnd);
  return { id: c.id, company_code: companyCode };
}));
app.put('/api/companies/:id', h((req) => {
  const c = companyRow(req.params.id);
  if (!c) throw new Error('Company not found');
  if (req.body?.company_code !== undefined && String(req.body.company_code) !== String(c.company_code ?? '')) {
    throw new Error('Company Code is permanent and cannot be modified');
  }
  const f = companyFields(req.body ?? {});
  const det = companyDetails(req.body ?? {}, (c as { details?: string }).details);
  const wants = req.body?.is_restaurant, flips = wants !== undefined && !!wants !== !!c.is_restaurant;
  if (flips && hasVouchers(companyDb(c))) throw new Error('This company already has vouchers — its Restaurant type cannot be changed');
  if (flips && !wants) { det.business = String(req.body?.business_type || 'BILLING (GENERAL)'); delete det.style; delete det.style_alt; }
  sysDb.prepare('UPDATE companies SET name=?,station=?,address1=?,address2=?,gstin=?,state=?,details=? WHERE id=?').run(...f, JSON.stringify(det), c.id);
  if (flips && !wants) sysDb.prepare("UPDATE companies SET is_restaurant=0, db_type='standard' WHERE id=?").run(c.id);
  else if (c.is_restaurant || flips) {
    setRestaurant(c.id, det);
    initRestaurant(companyDb(c));
    migrateCompanyAndLedgerCodes(c.id);
  }
  companyDb(c).prepare('UPDATE company SET name=?,address1=?,address2=?,gstin=?,state=?,email=?,phone=? WHERE id=1')
    .run(c.company_code ? `${f[0]}-${c.company_code}` : f[0], f[2], f[3], f[4], f[5], det.email ?? '', det.phone ?? '');
  return { ok: true, company_code: c.company_code };
}));
/** SuperAdmin ▸ Companies ▸ Delete: what the company holds, and who would be left without any company. */
const superOnly = (req: Request) => { if (!authOf(req).isSuper) throw new Error('Only SuperAdmin can delete or restore a company'); };
app.get('/api/companies/:id/delete-info', h((req) => {
  superOnly(req);
  const c = companyRow(req.params.id);
  if (!c) throw new Error('Company not found');
  const d = companyDb(c), count = (t: string) => (d.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  const only_users = (sysDb.prepare('SELECT u.name FROM users u JOIN roles r ON r.id=u.role_id WHERE r.is_super=0 AND u.company_ids=? ORDER BY u.name')
    .all(String(c.id)) as { name: string }[]).map((u) => u.name);
  return { bills: count('bills'), vouchers: count('vouchers'), ledgers: count('ledgers WHERE is_system=0'), only_users };
}));
app.delete('/api/companies/:id', h((req) => {
  superOnly(req);
  const c = companyRow(req.params.id);
  if (!c) throw new Error('Company not found');
  if (String(req.body?.confirm ?? '').trim().toUpperCase() !== c.name.trim().toUpperCase()) throw new Error('Type the company name exactly to delete it');
  deleteCompany(c, authOf(req).name);
  return { ok: true };
}));
app.get('/api/companies/deleted', h((req) => {
  superOnly(req);
  return sysDb.prepare('SELECT id, name, company_code, deleted_at, deleted_by FROM deleted_companies ORDER BY deleted_at DESC, id DESC').all();
}));
app.post('/api/companies/deleted/:id/restore', h((req) => {
  superOnly(req);
  restoreCompany(Number(req.params.id));
  return { ok: true };
}));
/** C — BACKUP OF FINANCIAL YEAR: a full copy of the company file in data/backup/. */
app.post('/api/companies/:id/backup', h((req) => {
  const c = companyRow(req.params.id);
  if (!c) throw new Error('Company not found');
  const d = companyDb(c);
  mkdirSync(join(dataDir, 'backup'), { recursive: true });
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const file = `backup/${(c.company_code || c.name).replace(/[^A-Za-z0-9]+/g, '_')}-${stamp}.db`;
  d.exec(`VACUUM INTO '${join(dataDir, file).replace(/'/g, "''")}'`);
  d.prepare("UPDATE company_years SET backup_upto=date('now','localtime')").run();
  return { file: `data/${file}` };
}));
/** Data export ZIP of one company (CSV + Tally XML + Marg sheets + JSON + .db backup). */
app.get('/api/companies/:id/export-zip', (req, res) => {
  try {
    const c = companyRow(req.params.id);
    if (!c) throw new Error('Company not found');
    if (!canOpenCompany(authOf(req), Number(c.id))) { res.status(403).json({ error: 'Access denied — this company is not allowed for your user' }); return; }
    const z = companyZip(c);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${z.name}"`);
    res.send(z.data);
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
/** One ZIP with the ZIP of every company the user can open. */
app.get('/api/companies/export/all', (req, res) => {
  try {
    const a = authOf(req);
    const list = (sysDb.prepare('SELECT * FROM companies ORDER BY name').all() as unknown as CompanyRow[]).filter((c) => canOpenCompany(a, Number(c.id)));
    if (!list.length) throw new Error('No company to export');
    const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="FlowLedger_All_Companies_${stamp}.zip"`);
    res.send(allCompaniesZip(list));
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
/** E — NEW FINANCIAL YEAR: adds the year after the latest one and carries forward closing balances. */
app.post('/api/companies/:id/new-year', h((req) => {
  const c = companyRow(req.params.id);
  if (!c) throw new Error('Company not found');
  const d = companyDb(c);
  ensureCarryForwardTables(d);
  const last = d.prepare('SELECT * FROM company_years ORDER BY fy_end DESC LIMIT 1').get() as unknown as YearRow;
  const y = Number(last.fy_end.slice(0, 4));
  const n = (d.prepare('SELECT COUNT(*) AS n FROM company_years').get() as { n: number }).n;
  const code = `A${String(n + 1).padStart(2, '0')}`;
  const fyStart = `${y}-04-01`;
  const fyEnd = `${y + 1}-03-31`;
  const ins = d.prepare('INSERT INTO company_years (code,fy_start,fy_end) VALUES (?,?,?)').run(code, fyStart, fyEnd);
  const newYearId = Number(ins.lastInsertRowid);
  const cf = carryForwardYear(d, Number(last.id), newYearId, authOf(req), 'AUTO', `Automatic carry forward from ${last.code} to ${code}`);
  return { id: newYearId, code, fy_start: fyStart, fy_end: fyEnd, carried_ledgers: cf.ledgers_count };
}));
app.get('/api/years/carry-forward-info', h((req) => {
  const ctx = activeYearContext(db, authOf(req).yearId);
  const years = ctx.years.map((y, idx) => {
    const cnt = (db.prepare('SELECT COUNT(*) AS n FROM ledger_year_openings WHERE year_id=?').get(y.id) as { n: number }).n;
    return { ...y, is_earliest: idx === 0, carried_count: cnt };
  });
  const logs = db.prepare(`
    SELECT cfl.*, fy.code AS from_code, fy.fy_start AS from_start, fy.fy_end AS from_end,
           ty.code AS to_code, ty.fy_start AS to_start, ty.fy_end AS to_end
    FROM carry_forward_logs cfl
    JOIN company_years fy ON fy.id = cfl.from_year_id
    JOIN company_years ty ON ty.id = cfl.to_year_id
    ORDER BY cfl.id DESC
    LIMIT 50
  `).all();
  return { years, active_year_id: ctx.year?.id ?? null, logs };
}));
app.post('/api/years/carry-forward', h((req) => {
  const ctx = activeYearContext(db, authOf(req).yearId);
  const toId = Number(req.body?.to_year_id || ctx.year?.id || 0);
  const toIdx = ctx.years.findIndex((y) => Number(y.id) === toId);
  if (toIdx <= 0) throw new Error('Select a financial year that has a previous financial year to carry forward from');
  const fromId = Number(req.body?.from_year_id || ctx.years[toIdx - 1].id);
  const notes = String(req.body?.notes ?? '').trim();
  return carryForwardYear(db, fromId, toId, authOf(req), 'RECALCULATE', notes);
}));
/** MARG GATEWAY: open a company for this session. */
app.post('/api/session/company', h((req) => {
  const c = companyRow(req.body?.id);
  if (!c) throw new Error('Company not found');
  if (!canOpenCompany(authOf(req), Number(c.id))) throw new Error('You do not have access to this company');
  const d = companyDb(c);
  setSessionCompany(req, c.id);
  const latestYear = d.prepare('SELECT id FROM company_years ORDER BY fy_end DESC LIMIT 1').get() as { id: number } | undefined;
  if (latestYear) {
    setSessionYear(req, Number(latestYear.id));
  }
  return c;
}));
/** SELECT TO EXECUTE: the financial year to run. */
app.post('/api/session/year', h((req) => {
  if (!authOf(req).companyId) throw new Error('Select a company first');
  const y = db.prepare('SELECT * FROM company_years WHERE id=?').get(req.body?.id) as Row | undefined;
  if (!y) throw new Error('Year not found');
  setSessionYear(req, Number(y.id));
  return y;
}));
const MARG_GROUPS: [string, string][] = [
  ['Sundry Debtors', 'ASSET'],
  ['Sundry Debtors (E-Commerce)', 'ASSET'],
  ['Sundry Debtors (Field Staff)', 'ASSET'],
  ['Sundry Creditors', 'LIABILITY'],
  ['Cash-in-hand', 'ASSET'],
  ['Bank Accounts', 'ASSET'],
  ['Bank O/D Account', 'LIABILITY'],
  ['Sales Accounts', 'INCOME'],
  ['Purchase Accounts', 'EXPENSE'],
  ['Duties & Taxes', 'LIABILITY'],
  ['Tax - CGST', 'LIABILITY'],
  ['Tax - IGST', 'LIABILITY'],
  ['Tax - SGST', 'LIABILITY'],
  ['Direct Expenses', 'EXPENSE'],
  ['Indirect Expenses', 'EXPENSE'],
  ['Direct Incomes', 'INCOME'],
  ['Indirect Incomes', 'INCOME'],
  ['Capital Account', 'LIABILITY'],
  ['Loans (Liability)', 'LIABILITY'],
  ['Secured Loans', 'LIABILITY'],
  ['Unsecured Loans', 'LIABILITY'],
  ['Fixed Assets', 'ASSET'],
  ['Tangible Assets', 'ASSET'],
  ['Current Assets', 'ASSET'],
  ['Current Liabilities', 'LIABILITY'],
  ['Suspense Account (Temporary A/cs)', 'LIABILITY'],
  ['Investments', 'ASSET'],
];

app.get('/api/groups', h(() => {
  const existing = new Set((db.prepare('SELECT name FROM account_groups').all() as any[]).map((r) => String(r.name).toLowerCase()));
  const ins = db.prepare('INSERT INTO account_groups (name,nature,is_system) VALUES (?,?,1)');
  for (const [n, t] of MARG_GROUPS) {
    if (!existing.has(n.toLowerCase())) {
      ins.run(n, t);
    }
  }
  return db.prepare('SELECT * FROM account_groups ORDER BY name').all();
}));
app.post('/api/groups', h((req) => {
  const { name, nature } = req.body;
  const r = db.prepare('INSERT INTO account_groups (name,nature) VALUES (?,?)').run(name, nature);
  return { id: Number(r.lastInsertRowid) };
}));

// ---------------------------------------------------------------- ledgers
const LEDGER_BAL = `
  SELECT l.*, g.name AS group_name, g.nature,
    (CASE WHEN l.opening_type='Dr' THEN l.opening ELSE -l.opening END)
    + COALESCE((SELECT SUM(debit-credit) FROM ledger_entries e WHERE e.ledger_id=l.id),0) AS balance
  FROM ledgers l JOIN account_groups g ON g.id=l.group_id`;

app.get('/api/ledgers', h((req) => {
  const group = req.query.group as string | undefined;
  if (group) {
    const names = group.split(',');
    return db.prepare(`${LEDGER_BAL} WHERE g.name IN (${names.map(() => '?').join(',')}) ORDER BY l.name`).all(...names);
  }
  return db.prepare(`${LEDGER_BAL} ORDER BY l.name`).all();
}));
app.get('/api/ledgers/next-code', h((req) => {
  const companyId = Number(authOf(req).companyId || activeCompanyId());
  if (!companyId) throw new Error('Select a company first');
  return previewNextLedgerCodes(companyId);
}));
app.get('/api/ledgers/:id', h((req) => {
  const rdb = resolveLedgerReadDb(req);
  const r = rdb.prepare(`${LEDGER_BAL} WHERE l.id=?`).get(req.params.id) as Row | undefined;
  if (!r) return r;
  const c = companyRow(r.company_id ?? authOf(req).companyId);
  const ctx = activeYearContext(rdb, authOf(req).yearId);
  if (!ctx.isEarliest && ctx.year) {
    const o = rdb.prepare('SELECT opening, opening_type FROM ledger_year_openings WHERE year_id=? AND ledger_id=?')
      .get(ctx.year.id, req.params.id) as { opening: number; opening_type: string } | undefined;
    const openSigned = o ? (o.opening_type === 'Cr' ? -num(o.opening) : num(o.opening)) : 0;
    const net = rdb.prepare('SELECT COALESCE(SUM(debit - credit), 0) AS s FROM ledger_entries WHERE ledger_id=? AND date>=? AND date<=?')
      .get(req.params.id, ctx.fyStart, ctx.fyEnd) as { s: number };
    return {
      ...r,
      opening: o ? num(o.opening) : 0,
      opening_type: o?.opening_type ?? 'Dr',
      balance: r2(openSigned + num(net.s)),
      opening_locked: !!o,
      company_code: c?.company_code ?? '',
    };
  }
  return { ...r, opening_locked: false, company_code: c?.company_code ?? '' };
}));

function ledgerDetails(b: Row, old = '{}'): string {
  let base: Record<string, unknown> = {};
  try { base = JSON.parse(old || '{}'); } catch { /* start empty */ }
  if (b.details && typeof b.details === 'object') {
    for (const [k, v] of Object.entries(b.details as Record<string, unknown>).slice(0, 100)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') base[k] = v;
    }
  }
  return JSON.stringify(base);
}
const normSellingRate = (v: unknown) => {
  const s = String(v ?? '').trim().toUpperCase();
  return s === 'A' || s === 'B' ? s : '';
};
function ledgerArgs(b: Row): SQLInputValue[] {
  return [
    String(b.name ?? '').trim(),
    Number(b.group_id) || 1,
    String(b.address ?? ''),
    String(b.city ?? ''),
    String(b.phone ?? ''),
    String(b.gstin ?? ''),
    String(b.state ?? ''),
    num(b.opening),
    b.opening_type === 'Cr' ? 'Cr' : 'Dr',
    num(b.credit_limit),
    String(b.account_no ?? '').trim(),
    normSellingRate(b.default_selling_rate),
  ] as SQLInputValue[];
}
app.post('/api/ledgers', h((req) => {
  const name = String(req.body?.name ?? '').trim();
  if (!name) throw new Error('Ledger name is required');
  if (req.body?.ledger_code !== undefined || req.body?.unique_ledger_code !== undefined) {
    throw new Error('Ledger identifiers are auto-generated and cannot be set manually');
  }
  if (req.body?.approval_status !== undefined && req.body.approval_status !== 'Pending Approval') {
    throw new Error('New ledgers must start in Pending Approval status');
  }
  const companyId = Number(authOf(req).companyId || activeCompanyId());
  if (!companyId || !companyRow(companyId)) throw new Error('Valid company must be selected before creating a ledger');
  const args = ledgerArgs(req.body);
  const det = ledgerDetails(req.body);
  const a = authOf(req);
  const { result: id, codes } = createLedgerAtomic(companyId, db, (c) => {
    const r = db.prepare(`INSERT INTO ledgers (name,group_id,address,city,phone,gstin,state,opening,opening_type,credit_limit,account_no,default_selling_rate,details,company_id,ledger_code,unique_ledger_code,approval_status,created_by,created_by_name,created_at,approval_remarks)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'Pending Approval',?,?,datetime('now','localtime'),'')`)
      .run(...args, det, c.company_id, c.ledger_code, c.unique_ledger_code, a.userId, a.name);
    const lid = Number(r.lastInsertRowid);
    const ctx = activeYearContext(db, a.yearId);
    if (!ctx.isEarliest && ctx.year) {
      db.prepare(`INSERT OR IGNORE INTO ledger_year_openings (year_id, ledger_id, opening, opening_type) VALUES (?, ?, ?, ?)`)
        .run(ctx.year.id, lid, num(req.body?.opening), req.body?.opening_type === 'Cr' ? 'Cr' : 'Dr');
    }
    db.prepare(`INSERT INTO ledger_approval_history (ledger_id,previous_status,new_status,action_by_id,action_by_name,remarks)
      VALUES (?,'','Pending Approval',?,?,?)`).run(lid, a.userId, a.name, 'Ledger created — awaiting SuperAdmin approval');
    return lid;
  });
  return { id, ...codes, approval_status: 'Pending Approval' };
}));
app.put('/api/ledgers/:id', h((req) => {
  const targetDb = resolveLedgerWriteDb(req);
  const cur = targetDb.prepare('SELECT * FROM ledgers WHERE id=?').get(req.params.id) as Row | undefined;
  if (!cur) throw new Error('Ledger not found');
  if (
    (req.body?.ledger_code !== undefined && String(req.body.ledger_code) !== String(cur.ledger_code ?? '')) ||
    (req.body?.unique_ledger_code !== undefined && String(req.body.unique_ledger_code) !== String(cur.unique_ledger_code ?? '')) ||
    (req.body?.company_id !== undefined && Number(req.body.company_id) !== Number(cur.company_id ?? 0))
  ) {
    throw new Error('Generated Ledger identifiers are permanent and cannot be modified');
  }
  if (req.body?.approval_status !== undefined && String(req.body.approval_status) !== String(cur.approval_status ?? 'Active')) {
    throw new Error('Only SuperAdmin can change approval status via the Ledger Approvals panel');
  }
  const a = authOf(req);
  const ctx = activeYearContext(targetDb, a.yearId);
  const hasCarriedOpening = !ctx.isEarliest && ctx.year
    ? !!targetDb.prepare('SELECT 1 FROM ledger_year_openings WHERE year_id=? AND ledger_id=?').get(ctx.year.id, Number(cur.id))
    : false;
  const merged: Row = {
    name: req.body.name !== undefined ? req.body.name : cur.name,
    group_id: req.body.group_id !== undefined ? req.body.group_id : cur.group_id,
    address: req.body.address !== undefined ? req.body.address : (cur.address ?? ''),
    city: req.body.city !== undefined ? req.body.city : (cur.city ?? ''),
    phone: req.body.phone !== undefined ? req.body.phone : (cur.phone ?? ''),
    gstin: req.body.gstin !== undefined ? req.body.gstin : (cur.gstin ?? ''),
    state: req.body.state !== undefined ? req.body.state : (cur.state ?? ''),
    opening: hasCarriedOpening ? cur.opening : (req.body.opening !== undefined ? req.body.opening : (cur.opening ?? 0)),
    opening_type: hasCarriedOpening ? cur.opening_type : (req.body.opening_type !== undefined ? req.body.opening_type : (cur.opening_type ?? 'Dr')),
    credit_limit: req.body.credit_limit !== undefined ? req.body.credit_limit : (cur.credit_limit ?? 0),
    account_no: req.body.account_no !== undefined ? req.body.account_no : (cur.account_no ?? ''),
    default_selling_rate: req.body.default_selling_rate !== undefined ? req.body.default_selling_rate : (cur.default_selling_rate ?? ''),
  };
  const details = ledgerDetails(req.body, (cur.details as string) || '{}');
  const resubmit = cur.approval_status === 'Changes Requested';
  targetDb.exec('BEGIN IMMEDIATE');
  try {
    targetDb.prepare(`UPDATE ledgers SET name=?,group_id=?,address=?,city=?,phone=?,gstin=?,state=?,opening=?,opening_type=?,credit_limit=?,account_no=?,default_selling_rate=?,details=?
      ${resubmit ? ", approval_status='Pending Approval', approval_remarks='Resubmitted after requested changes'" : ''}
      WHERE id=?`).run(...ledgerArgs(merged), details, req.params.id);
    if (resubmit) {
      targetDb.prepare(`INSERT INTO ledger_approval_history (ledger_id,previous_status,new_status,action_by_id,action_by_name,remarks)
        VALUES (?,?,?,?,?,?)`).run(req.params.id, 'Changes Requested', 'Pending Approval', a.userId, a.name, 'Resubmitted by user after requested changes');
    }
    targetDb.exec('COMMIT');
  } catch (e) {
    try { targetDb.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
  return { ok: true, approval_status: resubmit ? 'Pending Approval' : cur.approval_status };
}));
app.delete('/api/ledgers/:id', h((req) => {
  const targetDb = resolveLedgerWriteDb(req);
  const l = targetDb.prepare('SELECT is_system FROM ledgers WHERE id=?').get(req.params.id) as { is_system: number } | undefined;
  if (l?.is_system) throw new Error('System ledger cannot be deleted');
  const used = targetDb.prepare('SELECT 1 FROM ledger_entries WHERE ledger_id=? UNION SELECT 1 FROM bills WHERE party_id=? LIMIT 1')
    .get(req.params.id, req.params.id);
  if (used) throw new Error('Ledger has transactions, cannot delete');
  targetDb.prepare('DELETE FROM ledgers WHERE id=?').run(req.params.id);
  return { ok: true };
}));

// ---------------------------------------------------------------- items
app.get('/api/items', h((req) => {
  const storeId = Number(req.query.store_id);
  if (Number.isInteger(storeId) && storeId > 0) return storeTf.itemsOfStore(storeId);
  return db.prepare(`${STOCK_SQL} ORDER BY i.name`).all();
}));
// STORE TRANSFER routes and the store-wise stock helpers (registered here so /api/items/store-stock comes before /api/items/:id).
const storeTf = registerStoreTransfers(app, { h, isoDate, stockSql: STOCK_SQL, batchSql: batchStockSql(), itemStore: ITEM_STORE, inTypes: IN_TYPES, outTypes: OUT_TYPES, jwRefRows: (w, ...a) => jwRefRows(w, ...a) });
// ITEM REGISTER (Current Stock → Enter): opening, every bill in the period with RECEIVE /
// ISSUE / running BALANCE, and the Opening / Sales-S/R / Purchase-P/R / Other / Balance box.
// Cost-based values sit under "value" so roles without the cost power get them masked.
// JEWELLERY: stock by weight — SET / DIAMOND_WT / STONE_WT / GROSS_WT / PURE_WT per item (in − out, from the lines' DESCRIPTION).
app.get('/api/items/jewel-stock', h(() => {
  const sum = (types: string) => `SELECT bi.item_id, SUM(bi.qty) AS sets,
      SUM(COALESCE(json_extract(bi.jw,'$.diamondWt'),0)) AS dmnd, SUM(COALESCE(json_extract(bi.jw,'$.stoneWt'),json_extract(bi.jw,'$.stone'),0)) AS stone,
      SUM(COALESCE(json_extract(bi.jw,'$.gross'),0)) AS gross, SUM(COALESCE(json_extract(bi.jw,'$.net'),0)) AS net, SUM(COALESCE(json_extract(bi.jw,'$.pure'),0)) AS pure
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id WHERE bi.jw IS NOT NULL AND b.type IN (${types}) GROUP BY bi.item_id`;
  const map = new Map<number, Record<string, number>>();

  // 1. Opening jewellery weights from items table
  const items = db.prepare('SELECT id, opening_stock, details FROM items').all() as { id: number; opening_stock: number; details: string }[];
  for (const it of items) {
    let d: Record<string, any> = {};
    try { d = JSON.parse(it.details || '{}'); } catch {}
    const gw = Number(d.jw_gw ?? d.jw_weight ?? 0);
    const nw = Number(d.jw_nw ?? 0);
    const pure = Number(d.jw_pure ?? (nw * (Number(d.jw_purity || 100) / 100)));
    const stone = Number(d.jw_less ?? 0);
    const dmnd = Number(d.jw_diamond_wt ?? 0);
    const sets = Number(it.opening_stock) || (gw > 0 ? 1 : 0);
    if (gw > 0 || sets > 0 || dmnd > 0 || stone > 0) {
      map.set(it.id, { item_id: it.id, sets, dmnd: r3(dmnd), stone: r3(stone), gross: r3(gw), net: r3(nw || Math.max(0, gw - stone)), pure: r3(pure) });
    }
  }

  // 2. Add bills in/out with 3-decimal precision (r3)
  const add = (rows: Record<string, number>[], sign: number) => {
    for (const r of rows) {
      const m = map.get(r.item_id) ?? { item_id: r.item_id, sets: 0, dmnd: 0, stone: 0, gross: 0, net: 0, pure: 0 };
      m.sets = r2(m.sets + sign * num(r.sets));
      for (const k of ['dmnd', 'stone', 'gross', 'net', 'pure']) m[k] = r3(m[k] + sign * num(r[k]));
      map.set(r.item_id, m);
    }
  };
  add(db.prepare(sum(IN_TYPES)).all() as Record<string, number>[], 1);
  add(db.prepare(sum(OUT_TYPES)).all() as Record<string, number>[], -1);
  return [...map.values()];
}));
// JEWELLERY: every piece / lot bought carries a Ref. (tag no., kept in bill_items.batch).
// Stock of each Ref = what came in on it − what went out on it.
function r3(n: number) { return Math.round(n * 1000) / 1000; }
const JW_REF_SQL = `SELECT bi.item_id, i.name AS item_name, UPPER(TRIM(bi.batch)) AS ref,
    SUM(CASE WHEN b.type IN (${IN_TYPES}) THEN 1 WHEN b.type IN (${OUT_TYPES}) THEN -1 ELSE 0 END * bi.qty) AS sets,
    SUM(CASE WHEN b.type IN (${IN_TYPES}) THEN 1 WHEN b.type IN (${OUT_TYPES}) THEN -1 ELSE 0 END * COALESCE(json_extract(bi.jw,'$.gross'),0)) AS gross,
    SUM(CASE WHEN b.type IN (${IN_TYPES}) THEN 1 WHEN b.type IN (${OUT_TYPES}) THEN -1 ELSE 0 END * COALESCE(json_extract(bi.jw,'$.net'),0)) AS net,
    SUM(CASE WHEN b.type IN (${IN_TYPES}) THEN 1 WHEN b.type IN (${OUT_TYPES}) THEN -1 ELSE 0 END * COALESCE(json_extract(bi.jw,'$.stoneWt'),json_extract(bi.jw,'$.stone'),0)) AS stone,
    SUM(CASE WHEN b.type IN (${IN_TYPES}) THEN 1 WHEN b.type IN (${OUT_TYPES}) THEN -1 ELSE 0 END * COALESCE(json_extract(bi.jw,'$.pure'),0)) AS pure,
    (SELECT x.jw FROM bill_items x JOIN bills xb ON xb.id=x.bill_id WHERE x.item_id=bi.item_id AND UPPER(TRIM(x.batch))=UPPER(TRIM(bi.batch))
       AND xb.type IN (${IN_TYPES}) AND x.jw IS NOT NULL ORDER BY xb.date DESC, x.id DESC LIMIT 1) AS jw,
    (SELECT pl.name FROM bill_items x JOIN bills xb ON xb.id=x.bill_id JOIN ledgers pl ON pl.id=xb.party_id WHERE x.item_id=bi.item_id AND UPPER(TRIM(x.batch))=UPPER(TRIM(bi.batch))
       AND xb.type IN ('PURCHASE','PURCHASE_CHALLAN') ORDER BY xb.date, x.id LIMIT 1) AS supplier,
    (SELECT COALESCE(NULLIF(xb.ref_no,''), xb.no) FROM bill_items x JOIN bills xb ON xb.id=x.bill_id WHERE x.item_id=bi.item_id AND UPPER(TRIM(x.batch))=UPPER(TRIM(bi.batch))
       AND xb.type IN ('PURCHASE','PURCHASE_CHALLAN') ORDER BY xb.date, x.id LIMIT 1) AS invoice,
    (SELECT xb.date FROM bill_items x JOIN bills xb ON xb.id=x.bill_id WHERE x.item_id=bi.item_id AND UPPER(TRIM(x.batch))=UPPER(TRIM(bi.batch))
       AND xb.type IN ('PURCHASE','PURCHASE_CHALLAN') ORDER BY xb.date, x.id LIMIT 1) AS inv_date
  FROM bill_items bi JOIN bills b ON b.id=bi.bill_id JOIN items i ON i.id=bi.item_id
  WHERE bi.jw IS NOT NULL AND COALESCE(bi.batch,'')<>''`;
const jwRefRows = (where: string, ...args: SQLInputValue[]) => (db.prepare(`${JW_REF_SQL} ${where} GROUP BY bi.item_id, UPPER(TRIM(bi.batch)) ORDER BY UPPER(TRIM(bi.batch)) DESC`).all(...args) as Row[])
  .map((r) => ({ ...r, sets: r2(num(r.sets)), gross: r3(num(r.gross)), net: r3(num(r.net)), stone: r3(num(r.stone)), pure: r3(num(r.pure)) }))
  .filter((r) => r.gross > 0.0005 || r.sets > 0);
/** AVAILABLE STOCKS of an item: its Refs still in stock. */
app.get('/api/items/:id/jewel-refs', h((req) => jwRefRows('AND bi.item_id=?', Number(req.params.id))));
/**
 * A piece entered in the item master (opening stock, not bought on a bill). Its tag carries the item's
 * barcode or code, or PA + item id when it has no barcode (tagOfItem). null = no such tag, or already sold.
 * An item without a weight in the master is not a piece: ref '' = only the item was scanned.
 */
function itemMasterRef(tag: string) {
  const code = tag.trim().toUpperCase();
  if (!code) return null;
  const f = (k: string) => `UPPER(TRIM(COALESCE(json_extract(details,'$.${k}'),'')))`;
  const it = db.prepare(`SELECT * FROM items WHERE ${f('barcode')}=:c OR ${f('code')}=:c OR (${f('barcode')}='' AND 'PA'||printf('%06d',id)=:c)
    ORDER BY ${f('barcode')}=:c DESC, ${f('code')}=:c DESC, id LIMIT 1`).get({ c: code }) as Row | undefined;
  if (!it) return null;
  const used = db.prepare(`SELECT bi.item_id, b.type, bi.qty, json_extract(bi.jw,'$.gross') AS gross, json_extract(bi.jw,'$.net') AS net, json_extract(bi.jw,'$.pure') AS pure
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id WHERE UPPER(TRIM(bi.batch))=?`).all(code) as Row[];
  // The same number on a purchase or on another item is that piece's Ref. (now sold), not this one.
  if (used.some((x) => Number(x.item_id) !== Number(it.id) || ['PURCHASE', 'PURCHASE_CHALLAN'].includes(String(x.type)))) return null;
  const d = JSON.parse(String(it.details || '{}')) as Record<string, string>;
  const gw = num(d.jw_gw) || num(d.jw_weight), less = num(d.jw_less);
  const piece = { item_id: it.id, item_name: it.name, supplier: 'ITEM MASTER', invoice: 'OPENING', inv_date: '' };
  if (gw <= 0) return { ...piece, ref: '', sets: 0, gross: 0, net: 0, pure: 0, jw: null };
  const nw = num(d.jw_nw) || Math.max(0, gw - less);
  const pure = nw * (d.jw_purity_unit === 'K' ? num(d.jw_purity) / 24 : num(d.jw_purity || 100) / 100);
  // What is left: the master's piece / lot, less sales, plus sale returns.
  const left = (k: string, own: number) => used.reduce((t, x) => t + (x.type === 'SALE_RETURN' ? 1 : -1) * num(x[k]), own);
  const sets = r2(left('qty', num(it.opening_stock) || 1)), gross = r3(left('gross', gw));
  if (sets <= 0 || gross <= 0.0005) return null;
  // Making, purity, polish and M.R.P. are not sent: the bill then takes them from the item master, as for an item picked by name.
  const jw = { gross: gw, stoneYes: less > 0 || d.jw_stone === 'Yes' ? 'Yes' : 'No', stonePcs: less > 0 ? 1 : 0, stoneUnit: 'Gm', stone: less, tray: d.jw_tray || '' };
  return { ...piece, ref: code, sets, gross, net: r3(left('net', nw)), pure: r3(left('pure', pure)), jw: JSON.stringify(jw) };
}
/** A Ref typed / scanned in a bill: the item it belongs to and what is left of it. */
app.get('/api/jewel/ref/:ref', h((req) => {
  const rawRef = String(req.params.ref).trim();
  let refCode = rawRef;
  if (refCode.startsWith('{') && refCode.endsWith('}')) {
    try { refCode = String(JSON.parse(refCode).code || refCode).trim(); } catch {}
  }
  const hit = jwRefRows('AND UPPER(TRIM(bi.batch))=UPPER(?)', refCode)[0];
  if (hit) return hit;

  return itemMasterRef(refCode);
}));
/** Next Ref for a prefix (first letters of the item, e.g. LOCKET → LO001137). */
app.get('/api/jewel/next-ref', h((req) => {
  const prefix = String(req.query.prefix ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'JW';
  const rows = db.prepare(`SELECT batch FROM bill_items WHERE jw IS NOT NULL AND UPPER(batch) LIKE ?
    UNION SELECT batch FROM batches WHERE UPPER(batch) LIKE ?`).all(`${prefix}%`, `${prefix}%`) as { batch: string }[];
  const max = rows.reduce((m, r) => Math.max(m, Number(String(r.batch).slice(prefix.length).replace(/\D/g, '')) || 0), 0);
  return { ref: `${prefix}${String(max + 1).padStart(6, '0')}` };
}));
// ---------------------------------------------------------------- jewellery: rates, making, stock valuation
// MARG ERP 9+ (Gold edition): Masters → Rate & Discount Master → Gold Rates & Makings.
// TODAY'S GOLD RATES keeps one row per date (the latest on or before a bill date is used);
// MAKING CHARGES → GENERAL keeps a Sale / Purchase making rate per item GROUP.
function ensureJewelTables(d: typeof db) {
  d.exec(`CREATE TABLE IF NOT EXISTS jw_rates (
      date TEXT PRIMARY KEY, gold_sale REAL NOT NULL DEFAULT 0, gold_purchase REAL NOT NULL DEFAULT 0,
      silver_sale REAL NOT NULL DEFAULT 0, silver_purchase REAL NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
    CREATE TABLE IF NOT EXISTS jw_group_making (
      grp TEXT PRIMARY KEY COLLATE NOCASE, sale_rate REAL NOT NULL DEFAULT 0, purchase_rate REAL NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS jw_grp_rates (
      kind TEXT NOT NULL, party_id INTEGER NOT NULL DEFAULT 0, grp TEXT NOT NULL COLLATE NOCASE,
      rate1 REAL NOT NULL DEFAULT 0, rate2 REAL NOT NULL DEFAULT 0, PRIMARY KEY (kind, party_id, grp));`);
}
/** Only a company created with Business Type JEWELLERY may use these screens. */
function requireJewel(req: Request) {
  const sysCo = companyRow(authOf(req).companyId);
  const det = JSON.parse(String((sysCo as { details?: string } | undefined)?.details ?? '{}')) as Record<string, string>;
  if (!/JEWEL/i.test(String(det.business ?? ''))) throw new Error('This option is only for Jewellery companies');
}
const itemGroupOf = (details: unknown) => {
  try { return String((JSON.parse(String(details || '{}')) as Record<string, unknown>).group ?? '').trim().toUpperCase(); } catch { return ''; }
};
const BLANK_GROUP = '-BLANK-';

/** The rates in force on a date: the latest TODAY'S GOLD RATES row on or before it. */
app.get('/api/jewel/rates', h((req) => {
  requireJewel(req);
  ensureJewelTables(db);
  const date = req.query.date ? isoDate(req.query.date) : new Date().toISOString().slice(0, 10);
  const r = db.prepare('SELECT * FROM jw_rates WHERE date<=? ORDER BY date DESC LIMIT 1').get(date) as Row | undefined;
  return { date, rate_date: r?.date ?? '', gold_sale: num(r?.gold_sale), gold_purchase: num(r?.gold_purchase),
    silver_sale: num(r?.silver_sale), silver_purchase: num(r?.silver_purchase) };
}));
app.put('/api/jewel/rates', h((req) => {
  requireJewel(req);
  ensureJewelTables(db);
  const b = req.body ?? {};
  const date = isoDate(b.date);
  const v = (k: string) => { const n = r2(num(b[k])); if (n < 0) throw new Error('Rate cannot be negative'); return n; };
  db.prepare(`INSERT INTO jw_rates (date,gold_sale,gold_purchase,silver_sale,silver_purchase) VALUES (?,?,?,?,?)
    ON CONFLICT(date) DO UPDATE SET gold_sale=excluded.gold_sale, gold_purchase=excluded.gold_purchase,
      silver_sale=excluded.silver_sale, silver_purchase=excluded.silver_purchase, updated_at=datetime('now','localtime')`)
    .run(date, v('gold_sale'), v('gold_purchase'), v('silver_sale'), v('silver_purchase'));
  return { ok: true, date };
}));

/** Item GROUPs (from the item master) with their making rates; -BLANK- = items with no group. */
function jewelGroups() {
  ensureJewelTables(db);
  const groups = new Set<string>();
  for (const r of db.prepare('SELECT details FROM items').all() as { details: string }[]) groups.add(itemGroupOf(r.details) || BLANK_GROUP);
  const rates = new Map((db.prepare('SELECT grp, sale_rate, purchase_rate FROM jw_group_making').all() as { grp: string; sale_rate: number; purchase_rate: number }[])
    .map((r) => [r.grp.toUpperCase(), r]));
  for (const g of rates.keys()) groups.add(g);
  groups.add(BLANK_GROUP);
  return [...groups]
    .sort((a, b) => (a === BLANK_GROUP ? -1 : b === BLANK_GROUP ? 1 : a.localeCompare(b, 'en', { numeric: true })))
    .map((g) => ({ group: g, sale_rate: num(rates.get(g)?.sale_rate), purchase_rate: num(rates.get(g)?.purchase_rate) }));
}
app.get('/api/jewel/groups', h((req) => { requireJewel(req); return jewelGroups(); }));
app.put('/api/jewel/group-making', h((req) => {
  requireJewel(req);
  ensureJewelTables(db);
  const grp = String(req.body?.group ?? '').trim().toUpperCase();
  if (!grp) throw new Error('Select a group');
  const sale = r2(num(req.body?.sale_rate)), pur = r2(num(req.body?.purchase_rate));
  if (sale < 0 || pur < 0) throw new Error('Rate cannot be negative');
  db.prepare(`INSERT INTO jw_group_making (grp,sale_rate,purchase_rate) VALUES (?,?,?)
    ON CONFLICT(grp) DO UPDATE SET sale_rate=excluded.sale_rate, purchase_rate=excluded.purchase_rate`).run(grp, sale, pur);
  return { ok: true };
}));

/**
 * GROUP-wise rates kept per party (party 0 = General):
 *   MK = Making Charg/Polish (rate1 Sale, rate2 Purchase) — General lives in jw_group_making;
 *   DS = Diamond/Stone Rates (rate1 Diamond per Crt, rate2 Stone per Crt).
 */
const GRP_KINDS = ['MK', 'DS'];
function groupRates(kind: string, party: number) {
  if (kind === 'MK' && !party) return jewelGroups().map((g) => ({ group: g.group, rate1: g.sale_rate, rate2: g.purchase_rate }));
  const groups = jewelGroups().map((g) => g.group);
  const rows = db.prepare('SELECT grp, rate1, rate2 FROM jw_grp_rates WHERE kind=? AND party_id=?').all(kind, party) as { grp: string; rate1: number; rate2: number }[];
  const m = new Map(rows.map((r) => [r.grp.toUpperCase(), r]));
  for (const g of m.keys()) if (!groups.includes(g)) groups.push(g);
  return groups.map((g) => ({ group: g, rate1: num(m.get(g)?.rate1), rate2: num(m.get(g)?.rate2) }));
}
app.get('/api/jewel/group-rates', h((req) => {
  requireJewel(req);
  ensureJewelTables(db);
  const kind = String(req.query.kind ?? '').toUpperCase();
  if (!GRP_KINDS.includes(kind)) throw new Error('Unknown rate list');
  return groupRates(kind, Number(req.query.party ?? 0) || 0);
}));
app.put('/api/jewel/group-rates', h((req) => {
  requireJewel(req);
  ensureJewelTables(db);
  const b = req.body ?? {};
  const kind = String(b.kind ?? '').toUpperCase();
  if (!GRP_KINDS.includes(kind)) throw new Error('Unknown rate list');
  const party = Number(b.party ?? 0) || 0;
  if (party && !db.prepare('SELECT 1 FROM ledgers WHERE id=?').get(party)) throw new Error('Party not found');
  const grp = String(b.group ?? '').trim().toUpperCase();
  if (!grp) throw new Error('Select a group');
  const r1 = r2(num(b.rate1)), r2v = r2(num(b.rate2));
  if (r1 < 0 || r2v < 0) throw new Error('Rate cannot be negative');
  if (kind === 'MK' && !party) {
    db.prepare(`INSERT INTO jw_group_making (grp,sale_rate,purchase_rate) VALUES (?,?,?)
      ON CONFLICT(grp) DO UPDATE SET sale_rate=excluded.sale_rate, purchase_rate=excluded.purchase_rate`).run(grp, r1, r2v);
  } else {
    db.prepare(`INSERT INTO jw_grp_rates (kind,party_id,grp,rate1,rate2) VALUES (?,?,?,?,?)
      ON CONFLICT(kind,party_id,grp) DO UPDATE SET rate1=excluded.rate1, rate2=excluded.rate2`).run(kind, party, grp, r1, r2v);
  }
  return { ok: true };
}));

/**
 * STOCK VALUATION (jewellery): every tag (Ref.) still in stock on the As-on date, under its
 * GROUP and item — Set, Gross / Diamond / Stone / Net / Pure weight, making, and (with Sales
 * Rate = Yes) the metal value at TODAY'S GOLD RATES. `groups` = comma list ('-BLANK-' for none).
 */
app.get('/api/reports/jewel-stock-valuation', h((req) => {
  requireJewel(req);
  ensureJewelTables(db);
  const upto = req.query.upto ? isoDate(req.query.upto) : '9999-12-31';
  const want = new Set(String(req.query.groups ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
  const sign = `CASE WHEN b.type IN (${IN_TYPES}) THEN 1 WHEN b.type IN (${OUT_TYPES}) THEN -1 ELSE 0 END`;
  const j = (k: string) => `SUM(${sign} * COALESCE(json_extract(bi.jw,'$.${k}'),0))`;
  const rows = db.prepare(`SELECT bi.item_id, i.name AS item_name, i.details AS item_details, UPPER(TRIM(bi.batch)) AS ref,
      SUM(${sign} * bi.qty) AS sets, ${j('gross')} AS gross, ${j('diamondWt')} AS dim_wt, ${j('diamondAmt')} AS dim_amt,
      ${j('stoneWt')} AS stn_wt, ${j('stoneAmt')} AS stn_amt, ${j('net')} AS net, ${j('pure')} AS pure, ${j('polishWt')} AS polish_wt,
      (SELECT x.jw FROM bill_items x JOIN bills xb ON xb.id=x.bill_id WHERE x.item_id=bi.item_id AND UPPER(TRIM(x.batch))=UPPER(TRIM(bi.batch))
         AND xb.type IN (${IN_TYPES}) AND xb.date<=? AND x.jw IS NOT NULL ORDER BY xb.date DESC, x.id DESC LIMIT 1) AS jw
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id JOIN items i ON i.id=bi.item_id
    WHERE bi.jw IS NOT NULL AND COALESCE(bi.batch,'')<>'' AND b.date<=?
    GROUP BY bi.item_id, UPPER(TRIM(bi.batch))`).all(upto, upto) as Row[];

  const out: Row[] = [];
  const seenRefs = new Set<string>();
  for (const r of rows) {
    seenRefs.add(String(r.ref));
    const sets = r2(num(r.sets)), gross = r3(num(r.gross));
    if (gross <= 0.0005 && sets <= 0) continue;   // sold out
    let jw: Record<string, unknown> = {};
    try { jw = JSON.parse(String(r.jw || '{}')); } catch { /* bad JSON */ }
    // The making a customer pays: the purchase line's SALES DESCRIPTION, else its own making.
    const sm = num(jw.sMaking);
    out.push({
      group: itemGroupOf(r.item_details) || BLANK_GROUP, item_id: r.item_id, item: r.item_name, ref: r.ref, sets, gross,
      dim_wt: r3(num(r.dim_wt)), dim_amt: r2(num(r.dim_amt)), stn_wt: r3(num(r.stn_wt)), stn_amt: r2(num(r.stn_amt)),
      net: r3(num(r.net)), pure: r3(num(r.pure)), polish_wt: r3(num(r.polish_wt)),
      purity: num(jw.sPurity ?? jw.purity), purity_unit: String(jw.sPurityUnit ?? jw.purityUnit ?? '%'),
      making: sm || num(jw.making), making_unit: String((sm ? jw.sMakingUnit : jw.makingUnit) ?? 'GM'),
      metal: String(jw.metal ?? 'SILVER').toUpperCase(),
    });
  }
  // Pieces entered in the item master (opening stock, Ref. = the item's code / barcode).
  for (const it of db.prepare('SELECT * FROM items').all() as Row[]) {   // barcode / code exist only in some company files
    let d: Record<string, unknown> = {};
    try { d = JSON.parse(String(it.details || '{}')); } catch { /* bad JSON */ }
    const gw = num(d.jw_gw ?? d.jw_weight);
    if (gw <= 0) continue;
    const ref = String(it.barcode || d.barcode || it.code || '').trim().toUpperCase();
    if (!ref || seenRefs.has(ref)) continue;
    const nw = num(d.jw_nw) || Math.max(0, gw - num(d.jw_less));
    out.push({
      group: itemGroupOf(it.details) || BLANK_GROUP, item_id: it.id, item: it.name, ref, sets: num(it.opening_stock) || 1, gross: r3(gw),
      dim_wt: r3(num(d.jw_diamond_wt)), dim_amt: 0, stn_wt: r3(num(d.jw_less)), stn_amt: 0, net: r3(nw),
      pure: r3(num(d.jw_pure) || nw * (num(d.jw_purity || 100) / 100)), polish_wt: 0,
      purity: num(d.jw_purity || 100), purity_unit: String(d.jw_purity_unit || '%'),
      making: num(d.jw_making), making_unit: String(d.jw_making_unit || '%'), metal: String(d.jw_metal || 'SILVER').toUpperCase(),
    });
  }
  const filtered = want.size ? out.filter((r) => want.has(String(r.group))) : out;
  filtered.sort((a, b) => String(a.group).localeCompare(String(b.group), 'en', { numeric: true })
    || String(a.item).localeCompare(String(b.item)) || String(a.ref).localeCompare(String(b.ref), 'en', { numeric: true }));
  const rate = db.prepare('SELECT * FROM jw_rates WHERE date<=? ORDER BY date DESC LIMIT 1').get(upto) as Row | undefined;
  const making = Object.fromEntries(jewelGroups().map((g) => [g.group, g.sale_rate]));
  return { upto, rates: { gold_sale: num(rate?.gold_sale), silver_sale: num(rate?.silver_sale), rate_date: rate?.date ?? '' }, group_making: making, rows: filtered };
}));

/**
 * PARTY HISTORY (jewellery bill): purchases / sales this year and month, balance, pending bills,
 * last payment and last bill, and the party's metal account (Gold / Silver pure weight).
 */
app.get('/api/ledgers/:id/jewel-history', h((req) => {
  const id = Number(req.params.id);
  const kind = req.query.kind === 'PURCHASE' ? 'PURCHASE' : 'SALE';
  const l = db.prepare(`${LEDGER_BAL} WHERE l.id=?`).get(id) as Row & { balance: number };
  if (!l) throw new Error('Ledger not found');
  const types = kind === 'PURCHASE' ? `'PURCHASE'` : `'SALE','COUNTER_SALE'`;
  const fy = (db.prepare('SELECT fy_start FROM company WHERE id=1').get() as { fy_start: string } | undefined)?.fy_start ?? '';
  const month = new Date().toISOString().slice(0, 7);
  const sum = (extra: string, ...a: SQLInputValue[]) => num((db.prepare(`SELECT COALESCE(SUM(net),0) AS s FROM bills WHERE party_id=? AND type IN (${types}) ${extra}`).get(id, ...a) as { s: number }).s);
  const bills = pendingBills(id, 0, kind);
  const last = db.prepare(`SELECT net, date FROM bills WHERE party_id=? AND type IN (${types}) ORDER BY date DESC, id DESC LIMIT 1`).get(id) as { net: number; date: string } | undefined;
  const [own, vtype] = kind === 'PURCHASE' ? ['debit', 'PAYMENT'] : ['credit', 'RECEIPT'];
  const pay = db.prepare(`SELECT v.date, vl.${own} AS amount FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE v.type=? AND vl.ledger_id=? AND vl.${own}>0 ORDER BY v.date DESC, v.id DESC LIMIT 1`).get(vtype, id) as { date: string; amount: number } | undefined;
  // Metal account: pure weight sold to the party (+) less pure weight bought from it (−).
  const metal = (m: string) => r3(num((db.prepare(`SELECT COALESCE(SUM(
      CASE WHEN b.type IN ('SALE','COUNTER_SALE','PURCHASE_RETURN') THEN 1 WHEN b.type IN ('PURCHASE','SALE_RETURN') THEN -1 ELSE 0 END
      * COALESCE(json_extract(bi.jw,'$.pure'),0)),0) AS s
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id WHERE b.party_id=? AND bi.jw IS NOT NULL
      AND UPPER(COALESCE(json_extract(bi.jw,'$.metal'),'GOLD'))=?`).get(id, m) as { s: number }).s));
  let det: Record<string, string> = {};
  try { det = JSON.parse(String(l.details || '{}')); } catch { /* ignore */ }
  const challans = num((db.prepare(`SELECT COUNT(*) AS n FROM bills WHERE party_id=? AND type=?`).get(id, kind === 'PURCHASE' ? 'PURCHASE_CHALLAN' : 'SALE_CHALLAN') as { n: number }).n);
  return {
    name: l.name, address: l.address ?? '', phone: l.phone ?? '', credit_limit: num(l.credit_limit), balance: r2(num(l.balance)),
    annual: r2(sum('AND date>=?', fy)), monthly: r2(sum("AND substr(date,1,7)=?", month)),
    due: r2(bills.reduce((t, b) => t + b.balance, 0)), bill_count: bills.length,
    bills: bills.map((b) => ({ ref: b.ref, date: b.date, amount: b.balance, days: b.days })),
    last_pay: pay ? { amount: r2(pay.amount), date: pay.date, days: daysSince(pay.date) } : null,
    last_bill: last ? { amount: r2(last.net), date: last.date, days: daysSince(last.date) } : null,
    gold: metal('GOLD'), silver: metal('SILVER'), challans, col_days: det.due_days || det.credit_days || 'All Days',
  };
}));
app.get('/api/items/:id/stock-register', h((req) => {
  const { from = '0000-01-01', to = '9999-12-31' } = req.query as Record<string, string>;
  const item = db.prepare(`${STOCK_SQL} WHERE i.id=?`).get(req.params.id) as Row & { opening_stock: number; purchase_rate: number };
  if (!item) throw new Error('Item not found');
  const move = (where: string, ...args: SQLInputValue[]) => (db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN b.type IN (${IN_TYPES}) THEN bi.qty+bi.free ELSE 0 END),0) -
      COALESCE(SUM(CASE WHEN b.type IN (${OUT_TYPES}) THEN bi.qty+bi.free ELSE 0 END),0) AS q
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id WHERE bi.item_id=? ${where}`).get(req.params.id, ...args) as { q: number }).q;
  // Product moved between stores (STORE T/F): its transfers are listed too, and ?stores= shows just those stores.
  const moved = storeTf.hasMoves(Number(req.params.id));
  const set = moved ? storeTf.storeSet(req.query.stores) : null;
  const home = Number(item.store_id);
  const inSet = (s: unknown) => !set || set.has(Number(s ?? home));
  const tfAll = (moved ? storeTf.registerRows(Number(req.params.id)) : []).map((t) => ({ ...t, bill_id: null, type: 'STORE_TF', walkin: '', free: 0,
    party: `STORE T/F : ${t.from_name} TO ${t.to_name}`, receive: inSet(t.to_store) ? num(t.qty) : 0, issue: inSet(t.from_store) ? num(t.qty) : 0 }) as Row)
    .filter((t) => num(t.receive) || num(t.issue));
  const openStores = (): number => num((db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN b.type IN (${IN_TYPES}) THEN bi.qty+bi.free WHEN b.type IN (${OUT_TYPES}) THEN -(bi.qty+bi.free) ELSE 0 END),0) AS q
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id WHERE bi.item_id=? AND b.date < ? AND COALESCE(bi.store_id,?) IN (${[...set!].join(',') || '0'})`).get(req.params.id, from, home) as { q: number }).q)
    + (set!.has(home) ? item.opening_stock : 0) + tfAll.filter((t) => String(t.date) < from).reduce((s, t) => s + num(t.receive) - num(t.issue), 0);
  const openQty = r2(set ? openStores() : item.opening_stock + move('AND b.date < ?', from));
  const billRows = (db.prepare(`SELECT b.id AS bill_id, b.type, b.no, b.date, COALESCE(NULLIF(b.walkin_name,''), '') AS walkin, l.name AS party,
      bi.batch, bi.expiry, bi.qty, bi.free, bi.rate, bi.disc_pct, bi.mrp, bi.amount, bi.store_id,
      CASE WHEN b.type IN (${IN_TYPES}) THEN bi.qty+bi.free ELSE 0 END AS receive,
      CASE WHEN b.type IN (${OUT_TYPES}) THEN bi.qty+bi.free ELSE 0 END AS issue
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id JOIN ledgers l ON l.id=b.party_id
    WHERE bi.item_id=? AND b.date BETWEEN ? AND ? ORDER BY b.date, b.id`).all(req.params.id, from, to) as Row[]);
  const rows = !moved ? billRows : [...billRows.filter((r) => inSet(r.store_id)), ...tfAll.filter((t) => String(t.date) >= from && String(t.date) <= to)]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  let bal = openQty;
  const out = rows.map((r: any) => ({ ...r, balance: (bal = r2(bal + r.receive - r.issue)) }));
  const sum = (types: string[], key: 'qty' | 'amount', sign: (t: string) => number) =>
    r2(rows.filter((r: any) => types.includes(r.type)).reduce((s, r: any) => s + sign(r.type) * (key === 'qty' ? r.qty + r.free : r.amount), 0));
  const saleT = ['SALE', 'COUNTER_SALE', 'SALE_RETURN'], purT = ['PURCHASE', 'PURCHASE_RETURN'], otherT = ['SALE_CHALLAN', 'PURCHASE_CHALLAN', 'STORE_TF'];
  const sgn = (t: string) => (t.endsWith('RETURN') ? -1 : 1);
  const cost = item.purchase_rate;
  return {
    item, from, to, rows: out, moved,
    summary: {
      opening: { qty: openQty, value: r2(openQty * cost) },
      sales: { qty: sum(saleT, 'qty', sgn), amount: sum(saleT, 'amount', sgn) },
      purchase: { qty: sum(purT, 'qty', sgn), amount: sum(purT, 'amount', sgn) },
      other: { qty: r2(rows.filter((r: any) => otherT.includes(r.type)).reduce((s, r: any) => s + r.receive - r.issue, 0)) },
      balance: { qty: bal, value: r2(bal * cost) },
    },
  };
}));
app.get('/api/items/:id', h((req) => db.prepare(`${STOCK_SQL} WHERE i.id=?`).get(req.params.id)));
function itemArgs(b: Row): SQLInputValue[] {
  const rateA = b.rate_a !== undefined && b.rate_a !== '' ? num(b.rate_a) : num(b.sale_rate);
  const detB = (b.details && typeof b.details === 'object') ? (b.details as Record<string, unknown>).rate_b : undefined;
  const rateB = b.rate_b !== undefined && b.rate_b !== '' ? num(b.rate_b) : num(detB);
  if (rateA < 0 || rateB < 0) throw new Error('Item Rate A and Rate B must be non-negative numbers');
  return [String(b.name ?? '').trim(), b.company ?? '', b.unit || 'PCS', String(b.pack ?? '').trim(), b.hsn ?? '', num(b.gst_rate), num(b.mrp),
    rateA, rateA, rateB, num(b.purchase_rate), num(b.opening_stock), num(b.min_stock), num(b.reorder_qty), String(b.expiry ?? ''), String(b.batch ?? '').toUpperCase()] as SQLInputValue[];
}
/** NEW PRODUCT's extra fields: short strings merged over the stored ones. */
function itemDetails(b: Row, old = '{}'): string {
  const out: Record<string, string> = JSON.parse(old || '{}');
  if (b.details && typeof b.details === 'object') {
    for (const [k, v] of Object.entries(b.details as Record<string, unknown>).slice(0, 80)) {
      if (/^[a-z_0-9]{1,30}$/.test(k) && (typeof v === 'string' || typeof v === 'number')) out[k] = String(v).slice(0, 200);
    }
  }
  return JSON.stringify(out);
}
/** Same NAME + PACKING as another product → say which one, instead of the generic duplicate message. */
function checkItemUnique(b: Row, id?: unknown) {
  const name = String(b.name ?? '').trim();
  if (!name) throw new Error('Enter the Product name');
  const pack = String(b.pack ?? '').trim();
  const dup = db.prepare('SELECT name, pack FROM items WHERE name=? COLLATE NOCASE AND pack=? COLLATE NOCASE AND id<>?').get(name, pack, Number(id ?? 0)) as Row | undefined;
  if (dup) throw new Error(`Product "${dup.name}${dup.pack ? ` ${dup.pack}` : ''}" already exists — change the Product name or Packing`);
}
app.post('/api/items', h((req) => {
  checkItemUnique(req.body ?? {});
  const r = db.prepare(`INSERT INTO items (name,company,unit,pack,hsn,gst_rate,mrp,sale_rate,rate_a,rate_b,purchase_rate,opening_stock,min_stock,reorder_qty,expiry,batch,details)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...itemArgs(req.body), itemDetails(req.body));
  const itemId = Number(r.lastInsertRowid);
  const openQty = num(req.body?.opening_stock);
  const exp = String(req.body?.expiry ?? '');
  const bat = String(req.body?.batch ?? '').toUpperCase();
  if (openQty > 0 || exp || bat) {
    db.prepare(`INSERT INTO batches (item_id,batch,expiry,mrp,rate,f_rate,purchase_rate,opening_qty,supplier)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
        itemId,
        bat || 'OPENING',
        exp,
        num(req.body?.mrp),
        num(req.body?.sale_rate),
        num(req.body?.sale_rate),
        num(req.body?.purchase_rate),
        openQty,
        'OPENING BALANCE'
      );
  }
  return { id: itemId };
}));
/** Link a scanned barcode / QR (or a generated FL… code) to an item — stored as the product form's BARCODE. */
app.put('/api/items/:id/barcode', h((req) => {
  const code = String(req.body?.barcode ?? '').trim();
  if (!code) throw new Error('Barcode is empty');
  const it = db.prepare('SELECT id, details FROM items WHERE id=?').get(req.params.id) as { id: number; details: string } | undefined;
  if (!it) throw new Error('Item not found');
  const other = db.prepare("SELECT name, pack FROM items WHERE json_extract(details,'$.barcode')=? AND id<>?").get(code, it.id) as Row | undefined;
  if (other) throw new Error(`Code ${code} already belongs to ${other.name}${other.pack ? ` ${other.pack}` : ''}`);
  db.prepare('UPDATE items SET details=? WHERE id=?').run(itemDetails({ details: { barcode: code } }, it.details), it.id);
  return { ok: true, barcode: code };
}));
app.put('/api/items/:id', h((req) => {
  const body = { ...req.body };
  checkItemUnique(body, req.params.id);
  // The form showed a masked purchase rate to this role — keep the stored one.
  if (!can(authOf(req), 'feature.view_cost')) {
    body.purchase_rate = (db.prepare('SELECT purchase_rate FROM items WHERE id=?').get(req.params.id) as { purchase_rate: number } | undefined)?.purchase_rate ?? 0;
  }
  const old = (db.prepare('SELECT details FROM items WHERE id=?').get(req.params.id) as { details: string } | undefined)?.details;
  const details = itemDetails(body, old);
  if (storeTf.hasMoves(Number(req.params.id))) {
    const s = Number((JSON.parse(details) as Record<string, unknown>).store_id);
    const next = db.prepare('SELECT 1 FROM stores WHERE id=?').get(Number.isInteger(s) ? s : 0) ? s : 1;
    if (next !== storeTf.homeOf(Number(req.params.id))) throw new Error('This product has Store Transfers — its STORE cannot be changed. Move the stock with Transactions → Stock Issue instead');
  }
  db.prepare(`UPDATE items SET name=?,company=?,unit=?,pack=?,hsn=?,gst_rate=?,mrp=?,sale_rate=?,rate_a=?,rate_b=?,purchase_rate=?,
    opening_stock=?,min_stock=?,reorder_qty=?,expiry=?,batch=?,details=? WHERE id=?`).run(...itemArgs(body), details, req.params.id);

  const itemId = Number(req.params.id);
  const exp = String(body.expiry ?? '');
  const bat = String(body.batch ?? '').toUpperCase();
  const openQty = num(body.opening_stock);
  const existingBatch = db.prepare('SELECT id, opening_qty FROM batches WHERE item_id=? ORDER BY id ASC LIMIT 1').get(itemId) as { id: number; opening_qty: number } | undefined;
  if (existingBatch) {
    if (exp || bat || openQty > 0) {
      db.prepare('UPDATE batches SET batch=COALESCE(NULLIF(?,\'\'), batch), expiry=?, mrp=?, rate=?, f_rate=?, purchase_rate=?, opening_qty=? WHERE id=?')
        .run(bat, exp, num(body.mrp), num(body.sale_rate), num(body.sale_rate), num(body.purchase_rate), openQty || existingBatch.opening_qty, existingBatch.id);
    }
  } else if (openQty > 0 || exp || bat) {
    db.prepare(`INSERT INTO batches (item_id,batch,expiry,mrp,rate,f_rate,purchase_rate,opening_qty,supplier)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
        itemId,
        bat || 'OPENING',
        exp,
        num(body.mrp),
        num(body.sale_rate),
        num(body.sale_rate),
        num(body.purchase_rate),
        openQty,
        'OPENING BALANCE'
      );
  }
  return { ok: true };
}));
// PRICE LIST (Masters → Rate & Discount Master → Price List): change only an item's rates.
// `batches` also rewrites the rates of its batches, since billing picks the batch's rate.
app.put('/api/items/:id/rates', h((req) => tx(() => {
  const b = req.body ?? {};
  const it = db.prepare('SELECT purchase_rate FROM items WHERE id=?').get(req.params.id) as { purchase_rate: number } | undefined;
  if (!it) throw new Error('Item not found');
  // A role that saw the purchase rate masked keeps the stored one.
  const pr = can(authOf(req), 'feature.view_cost') && b.purchase_rate != null ? num(b.purchase_rate) : it.purchase_rate;
  const rateA = b.rate_a !== undefined ? num(b.rate_a) : num(b.sale_rate);
  if (b.rate_b !== undefined) {
    db.prepare('UPDATE items SET mrp=?, sale_rate=?, rate_a=?, rate_b=?, purchase_rate=? WHERE id=?').run(num(b.mrp), rateA, rateA, num(b.rate_b), pr, req.params.id);
  } else {
    db.prepare('UPDATE items SET mrp=?, sale_rate=?, rate_a=?, purchase_rate=? WHERE id=?').run(num(b.mrp), rateA, rateA, pr, req.params.id);
  }
  // Billing reads the batch's rate on the same basis as the item's Rate-A, so they stay in step.
  const n = b.batches ? db.prepare('UPDATE batches SET mrp=?, rate=?, purchase_rate=? WHERE item_id=?').run(num(b.mrp), num(b.sale_rate), pr, req.params.id).changes : 0;
  return { ok: true, batches: Number(n) };
})));
app.delete('/api/items/:id', h((req) => {
  if (db.prepare('SELECT 1 FROM bill_items WHERE item_id=? LIMIT 1').get(req.params.id)) throw new Error('Item has transactions, cannot delete');
  if (storeTf.hasMoves(Number(req.params.id))) throw new Error('Item is used in Store Transfers, cannot delete');
  if (isRestaurant(authOf(req).companyId) && db.prepare('SELECT 1 FROM kot_items WHERE item_id=? LIMIT 1').get(req.params.id)) throw new Error('Item is used in KOTs, cannot delete');
  db.prepare('DELETE FROM items WHERE id=?').run(req.params.id);
  return { ok: true };
}));
app.get('/api/items/:id/register', h((req) => db.prepare(`
  SELECT b.date, b.type, b.no, l.name AS party, bi.qty, bi.free, bi.rate, bi.amount, bi.batch
  FROM bill_items bi JOIN bills b ON b.id=bi.bill_id JOIN ledgers l ON l.id=b.party_id
  WHERE bi.item_id=? ORDER BY b.date, b.id`).all(req.params.id)));

// ---------------------------------------------------------------- bills
const BILL_PREFIX: Record<string, string> = {
  SALE: 'A', PURCHASE: 'P', SALE_CHALLAN: 'SC', PURCHASE_CHALLAN: 'CP',
  SALE_RETURN: 'CN', PURCHASE_RETURN: 'PR', COUNTER_SALE: 'CS',   // sale return = credit note, CN… as in MARG
};
function nextNo(table: 'bills' | 'vouchers', type: string, prefix: string) {
  const r = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE type=?`).get(type) as { c: number };
  let n = r.c + 1;
  while (db.prepare(`SELECT 1 FROM ${table} WHERE type=? AND no=?`).get(type, `${prefix}${String(n).padStart(6, '0')}`)) n++;
  return `${prefix}${String(n).padStart(6, '0')}`;
}
app.get('/api/bills/next-no', h((req) => {
  const type = String(req.query.type);
  return { no: nextNo('bills', type, BILL_PREFIX[type] ?? 'X') };
}));
app.get('/api/bills', h((req) => {
  const { type, from, to, party } = req.query as Record<string, string | undefined>;
  const where: string[] = [];
  const args: string[] = [];
  if (type) { const t = type.split(','); where.push(`b.type IN (${t.map(() => '?').join(',')})`); args.push(...t); }
  if (from) { where.push('b.date >= ?'); args.push(from); }
  if (to) { where.push('b.date <= ?'); args.push(to); }
  if (party) { where.push('b.party_id = ?'); args.push(party); }
  return db.prepare(`SELECT b.*, l.name AS party FROM bills b JOIN ledgers l ON l.id=b.party_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY b.date DESC, b.id DESC`).all(...args);
}));
app.get('/api/bills/:id', h((req) => {
  const bill = db.prepare(`SELECT b.*, l.name AS party, s.name AS mr_name, st.name AS store_name FROM bills b JOIN ledgers l ON l.id=b.party_id
    LEFT JOIN salesmen s ON s.id=b.mr_id LEFT JOIN stores st ON st.id=b.store_id WHERE b.id=?`).get(req.params.id);
  if (!bill) throw new Error('Bill not found');
  const lines = db.prepare(`SELECT bi.*, i.name AS item_name, i.unit, i.pack, i.hsn, i.gst_rate AS item_gst FROM bill_items bi JOIN items i ON i.id=bi.item_id
    WHERE bill_id=? ORDER BY bi.id`).all(req.params.id) as any[];
  for (const l of lines) {
    if ((!l.gst_rate || Number(l.gst_rate) === 0) && l.item_gst) l.gst_rate = l.item_gst;
    if ((!l.tax || Number(l.tax) === 0) && l.gst_rate) {
      const taxable = Number(l.taxable) || (Number(l.qty) * Number(l.rate));
      l.tax = Math.round(taxable * Number(l.gst_rate) / 100 * 100) / 100;
    }
  }
  const payments = db.prepare(`SELECT bp.*, l.name AS ledger FROM bill_payments bp JOIN ledgers l ON l.id=bp.ledger_id
    WHERE bill_id=? ORDER BY bp.id`).all(req.params.id);
  // Money received against the bill so far: paid on the bill + receipts adjusted to it (BILL LEVIES).
  const adjusted = (db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM voucher_adjustments WHERE bill_id=?').get(req.params.id) as { s: number }).s;
  const returned = (db.prepare("SELECT COALESCE(SUM(net),0) AS s FROM bills WHERE type='SALE_RETURN' AND against_bill_id=?").get(req.params.id) as { s: number }).s;
  const received = r2((payments as { amount: number }[]).reduce((s, p) => s + p.amount, 0) + adjusted + returned);
  return { ...bill, lines, payments, received };
}));

interface BillLineIn { item_id: number; batch_id?: number; batch?: string; expiry?: string; qty: number; free?: number; rate: number; disc_pct?: number; gst_rate?: number; mrp?: number; jw?: unknown }
/** JEWELLERY line: the DESCRIPTION window's figures; its `amount` is the line value (metal + making + stone …). */
function jwOf(v: unknown): Record<string, unknown> | null {
  if (!v) return null;
  try { const o = typeof v === 'string' ? JSON.parse(v) : v; return o && typeof o === 'object' ? o as Record<string, unknown> : null; } catch { return null; }
}
interface PaymentIn { ledger_id: number; amount: number; remark?: string; detail?: string }
interface BillIn {
  type: string; no?: string; date: string; party_id: number; mode?: string; narration?: string; lines: BillLineIn[];
  ref_no?: string; ref_date?: string; reason?: string; against_bill_id?: number | null; calc_type?: string; store_id?: number | null;
  mr_id?: number; sale_type?: string; walkin_name?: string; walkin_gstin?: string; walkin_mobile?: string; walkin_address?: string;
  payments?: PaymentIn[];
  cd_pct?: number; cd_amt?: number; freight?: number; other_charges?: number; round_off?: number;
  /** JEWELLERY: old silver / gold, signed (− less, + add). Left out by older apps: an edited bill then keeps its own. */
  old_metal?: number;
}

function computeBill(b: BillIn) {
  const lines = b.lines.filter((l) => l.item_id && (num(l.qty) + num(l.free) > 0 || num(jwOf(l.jw)?.gross) > 0)).map((l) => {
    let gst = num(l.gst_rate);
    if (!gst) {
      const it = db.prepare('SELECT gst_rate FROM items WHERE id=?').get(l.item_id) as { gst_rate: number } | undefined;
      if (it?.gst_rate) gst = num(it.gst_rate);
    }
    const qty = num(l.qty), rate = num(l.rate), disc = num(l.disc_pct);
    const jw = jwOf(l.jw);
    const gross = jw ? r2(num(jw.amount)) : r2(qty * rate);
    const taxable = r2(gross * (1 - disc / 100));
    const tax = r2(taxable * gst / 100);
    return { ...l, jw: jw ? JSON.stringify(jw) : null, qty, free: num(l.free), rate, disc_pct: disc, gst_rate: gst, gross, taxable, tax, amount: r2(taxable + tax) };
  });
  if (!lines.length) throw new Error('Bill has no items');
  const gross = r2(lines.reduce((s, l) => s + l.gross, 0));
  const taxable = r2(lines.reduce((s, l) => s + l.taxable, 0));
  const tax = r2(lines.reduce((s, l) => s + l.tax, 0));
  const cd_pct = num(b.cd_pct);
  let cd_amt = num(b.cd_amt);
  if (cd_pct > 0 && !cd_amt) {
    cd_amt = r2(taxable * (cd_pct / 100));
  }
  const freight = num(b.freight);
  const other_charges = num(b.other_charges);
  const old_metal = r2(num(b.old_metal));
  const subtotal = r2(taxable + tax + old_metal - cd_amt + freight + other_charges);
  const round_off = b.round_off != null && b.round_off !== undefined ? r2(num(b.round_off)) : r2(Math.round(subtotal) - subtotal);
  const net = r2(subtotal + round_off);
  return { lines, gross, discount: r2(gross - taxable), taxable, tax, old_metal, cd_pct, cd_amt, freight, other_charges, round_off, net };
}

function postBill(id: number) {
  const b = db.prepare('SELECT * FROM bills WHERE id=?').get(id) as Row & {
    type: string; mode: string; party_id: number; date: string; no: string;
    taxable: number; tax: number; net: number; round_off: number; narration: string;
    old_metal?: number; cd_amt?: number; freight?: number; other_charges?: number;
  };
  db.prepare("DELETE FROM ledger_entries WHERE source='BILL' AND source_id=?").run(id);
  if (b.type.includes('CHALLAN')) return; // challans move stock only
  // Payments collected on the bill (cash / UPI / bank) are posted below; the rest
  // belongs on the party's account. Only a counter sale (or an old CASH bill saved
  // without payment rows) goes to the Cash ledger.
  const pays = db.prepare('SELECT ledger_id, amount FROM bill_payments WHERE bill_id=?').all(id) as { ledger_id: number; amount: number }[];
  const party = b.type === 'COUNTER_SALE' || !b.party_id || (b.mode === 'CASH' && !pays.length) ? sysLedger(SYS.CASH) : b.party_id;
  const halfA = r2(b.tax / 2), halfB = r2(b.tax - halfA);
  const isSale = b.type === 'SALE' || b.type === 'COUNTER_SALE' || b.type === 'SALE_RETURN';
  const isReturn = b.type.endsWith('RETURN');
  // Sale: party Dr / income Cr. Purchase: expense Dr / party Cr. Returns flip the sides.
  const partyDr = isSale !== isReturn;
  const main = isSale ? (isReturn ? SYS.SALE_RET : SYS.SALES) : (isReturn ? SYS.PUR_RET : SYS.PURCHASE);
  const isCentral = b.sale_type === 'CENTRAL';
  const ig = isSale ? SYS.IGST_OUT : SYS.IGST_IN;
  const [cg, sg] = isSale ? [SYS.CGST_OUT, SYS.SGST_OUT] : [SYS.CGST_IN, SYS.SGST_IN];
  const ins = db.prepare(`INSERT INTO ledger_entries (source,source_id,date,ledger_id,debit,credit,vtype,vno,narration)
    VALUES ('BILL',?,?,?,?,?,?,?,?)`);
  const put = (ledger: number, amt: number, dr: boolean) => {
    if (Math.abs(amt) < 0.005) return;
    if (amt < 0) { amt = -amt; dr = !dr; }
    ins.run(id, b.date, ledger, dr ? amt : 0, dr ? 0 : amt, b.type, b.no, b.narration ?? '');
  };
  // Cash / UPI / bank collected on the bill hits those ledgers; only the rest sits on the party.
  const paid = r2(pays.reduce((s, p) => s + p.amount, 0));
  for (const p of pays) put(p.ledger_id, p.amount, partyDr);
  put(party, r2(b.net - paid), partyDr);
  put(sysLedger(main), b.taxable, !partyDr);
  if (Math.abs(b.tax) >= 0.005) {
    if (isCentral) {
      put(sysLedger(ig), b.tax, !partyDr);
    } else {
      put(sysLedger(cg), halfA, !partyDr);
      put(sysLedger(sg), halfB, !partyDr);
    }
  }
  // Old silver / gold taken in place of money is metal in hand, not an expense: Current Assets.
  if (b.old_metal) {
    let omId = (db.prepare("SELECT id FROM ledgers WHERE name='Old Gold & Silver'").get() as { id: number } | undefined)?.id;
    if (!omId) {
      const gid = (db.prepare("SELECT id FROM account_groups WHERE name IN ('Current Assets','Purchase Accounts') ORDER BY name LIMIT 1").get() as { id: number } | undefined)?.id;
      if (gid) {
        omId = createLedgerAtomic(activeCompanyId(), db, (c) =>
          Number(db.prepare("INSERT INTO ledgers (name, group_id, is_system, company_id, ledger_code, unique_ledger_code) VALUES ('Old Gold & Silver', ?, 1, ?, ?, ?)").run(gid, c.company_id, c.ledger_code, c.unique_ledger_code).lastInsertRowid)
        ).result;
      }
    }
    if (omId) put(omId, b.old_metal, !partyDr);
  }
  if (b.cd_amt) {
    let cdId = (db.prepare("SELECT id FROM ledgers WHERE name LIKE 'Cash Discount%'").get() as { id: number } | undefined)?.id;
    if (!cdId) {
      const gid = (db.prepare("SELECT id FROM account_groups WHERE name='Indirect Expenses'").get() as { id: number } | undefined)?.id;
      if (gid) {
        cdId = createLedgerAtomic(activeCompanyId(), db, (c) =>
          Number(db.prepare("INSERT INTO ledgers (name, group_id, is_system, company_id, ledger_code, unique_ledger_code) VALUES ('Cash Discount', ?, 1, ?, ?, ?)").run(gid, c.company_id, c.ledger_code, c.unique_ledger_code).lastInsertRowid)
        ).result;
      }
    }
    if (cdId) put(cdId, b.cd_amt, partyDr);
  }
  if (b.freight) {
    let frId = (db.prepare("SELECT id FROM ledgers WHERE name LIKE 'Freight%'").get() as { id: number } | undefined)?.id;
    if (!frId) {
      const gid = (db.prepare("SELECT id FROM account_groups WHERE name='Direct Expenses' OR name='Indirect Incomes'").get() as { id: number } | undefined)?.id;
      if (gid) {
        frId = createLedgerAtomic(activeCompanyId(), db, (c) =>
          Number(db.prepare("INSERT INTO ledgers (name, group_id, is_system, company_id, ledger_code, unique_ledger_code) VALUES ('Freight & Transport', ?, 1, ?, ?, ?)").run(gid, c.company_id, c.ledger_code, c.unique_ledger_code).lastInsertRowid)
        ).result;
      }
    }
    if (frId) put(frId, b.freight, !partyDr);
  }
  if (b.other_charges) {
    let ocId = (db.prepare("SELECT id FROM ledgers WHERE name LIKE 'Other Charges%'").get() as { id: number } | undefined)?.id;
    if (!ocId) {
      const gid = (db.prepare("SELECT id FROM account_groups WHERE name='Indirect Incomes' OR name='Direct Incomes'").get() as { id: number } | undefined)?.id;
      if (gid) {
        ocId = createLedgerAtomic(activeCompanyId(), db, (c) =>
          Number(db.prepare("INSERT INTO ledgers (name, group_id, is_system, company_id, ledger_code, unique_ledger_code) VALUES ('Other Charges', ?, 1, ?, ?, ?)").run(gid, c.company_id, c.ledger_code, c.unique_ledger_code).lastInsertRowid)
        ).result;
      }
    }
    if (ocId) put(ocId, b.other_charges, !partyDr);
  }
  put(sysLedger(SYS.ROUND), b.round_off, !partyDr);
}

/** `after` runs inside the same transaction, once the bill is posted (restaurant bill conversion). */
function saveBill(body: BillIn & { created_by_name?: string }, id?: number, after?: (billId: number) => void) {
  if (!BILL_PREFIX[body.type]) throw new Error('Invalid bill type');
  body.date = isoDate(body.date);
  if (!body.party_id) throw new Error('Select party');
  if (body.type === 'SALE_RETURN' && !String(body.reason ?? '').trim()) throw new Error('Reason for the sale return is required');
  if (id && body.old_metal === undefined) {
    const old = db.prepare('SELECT old_metal FROM bills WHERE id=?').get(id) as { old_metal: number } | undefined;
    body = { ...body, old_metal: old?.old_metal ?? 0 };
  }
  const c = computeBill(body);
  // A bill is CASH only when the payments cover it fully; any pending amount is credit.
  if (body.payments && body.type !== 'COUNTER_SALE') {
    const paidIn = r2(body.payments.reduce((s, p) => s + num(p.amount), 0));
    body.mode = paidIn >= c.net - 0.005 && paidIn > 0 ? 'CASH' : 'CREDIT';
  }
  // Credit Control & Approval Status enforcement on credit sales
  const isCreditSale = (body.type === 'SALE' || body.type === 'SALE_CHALLAN') && (body.mode ?? 'CREDIT') !== 'CASH';
  if (isCreditSale) {
    const pRow = db.prepare(`${LEDGER_BAL} WHERE l.id=?`).get(body.party_id) as (Row & { name: string; approval_status?: string; approval_remarks?: string; credit_limit: number; balance: number }) | undefined;
    if (!pRow) throw new Error('Party ledger not found');
    const st = String(pRow.approval_status || 'Active');
    if (st !== 'Active') {
      const reason = pRow.approval_remarks ? ` (${pRow.approval_remarks})` : '';
      throw new Error(`Credit transaction blocked: Ledger "${pRow.name}" is "${st}"${reason}. Only Active ledgers can make credit transactions.`);
    }
    let pDet: Record<string, string> = {};
    try { pDet = JSON.parse(String((pRow as Row).details || '{}')); } catch { /* ignore */ }
    if (pDet.stop_billing === 'Yes') {
      throw new Error(`Credit billing stopped for "${pRow.name}" (Stop Billing = Yes in Other Detail).`);
    }
    const crLimit = num(pRow.credit_limit);
    if (crLimit > 0) {
      const paidOnBill = r2((body.payments ?? []).reduce((s, p) => s + num(p.amount), 0));
      let oldExposure = 0;
      if (id) {
        const oldB = db.prepare('SELECT party_id, net, mode FROM bills WHERE id=?').get(id) as { party_id: number; net: number; mode: string } | undefined;
        // Only subtract the old bill's balance when editing the SAME party (if party changed, the new party takes the full amount).
        if (oldB && oldB.party_id === body.party_id && oldB.mode !== 'CASH') {
          const oldPaid = (db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM bill_payments WHERE bill_id=?').get(id) as { s: number }).s;
          oldExposure = r2(oldB.net - oldPaid);
        }
      }
      const projected = r2(num(pRow.balance) - oldExposure + c.net - paidOnBill);
      if (projected > crLimit + 0.005) {
        throw new Error(`Credit Limit exceeded for "${pRow.name}": Limit ₹${crLimit.toFixed(2)}, Projected Outstanding ₹${projected.toFixed(2)}.`);
      }
    }
  }
  if (body.type === 'PURCHASE' || body.type === 'PURCHASE_CHALLAN') {
    const seen = new Set<string>();
    const used = db.prepare(`SELECT b.no FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
      WHERE bi.jw IS NOT NULL AND UPPER(bi.batch)=UPPER(?) AND b.type IN ('PURCHASE','PURCHASE_CHALLAN') AND b.id<>? LIMIT 1`);
    for (const l of c.lines) {
      if (!l.jw) continue;
      const ref = String(l.batch ?? '').trim().toUpperCase();
      if (!ref) throw new Error('Ref. (tag no.) is required on every jewellery purchase line');
      if (seen.has(ref)) throw new Error(`Ref. ${ref} is used twice in this bill`);
      seen.add(ref);
      const hit = used.get(ref, id ?? 0) as { no: string } | undefined;
      if (hit) throw new Error(`Ref. ${ref} is already used in purchase ${hit.no}`);
    }
  }
  return tx(() => {
    const no = body.no?.trim() || nextNo('bills', body.type, BILL_PREFIX[body.type]);
    const partyGst = db.prepare('SELECT state, gstin, details FROM ledgers WHERE id=?').get(body.party_id) as { state?: string; gstin?: string; details?: string } | undefined;
    const coGst = db.prepare('SELECT state, gstin FROM company WHERE id=1').get() as { state?: string; gstin?: string } | undefined;
    const resolvedSaleType = resolveBillType(partyGst, coGst);
    const args = [body.type, no, body.date, body.party_id, body.mode === 'CASH' ? 'CASH' : 'CREDIT',
      c.gross, c.discount, c.taxable, c.tax, c.old_metal, c.cd_pct, c.cd_amt, c.freight, c.other_charges, c.round_off, c.net, body.narration ?? '',
      body.mr_id ?? null, resolvedSaleType,
      body.walkin_name ?? '', body.walkin_gstin ?? '', body.walkin_mobile ?? '', body.walkin_address ?? '',
      body.ref_no ?? '', body.ref_date ?? '', body.reason ?? '', body.against_bill_id || null, body.calc_type ?? '',
      Number(body.store_id) > 0 ? Number(body.store_id) : null] as SQLInputValue[];
    let billId = id;
    if (billId) {
      db.prepare(`UPDATE bills SET type=?,no=?,date=?,party_id=?,mode=?,gross=?,discount=?,taxable=?,tax=?,old_metal=?,cd_pct=?,cd_amt=?,freight=?,other_charges=?,round_off=?,net=?,narration=?,
        mr_id=?,sale_type=?,walkin_name=?,walkin_gstin=?,walkin_mobile=?,walkin_address=?,ref_no=?,ref_date=?,reason=?,against_bill_id=?,calc_type=?,store_id=?,modify_count=COALESCE(modify_count,0)+1
        WHERE id=?`).run(...args, billId);
      db.prepare('DELETE FROM bill_items WHERE bill_id=?').run(billId);
      db.prepare('DELETE FROM bill_payments WHERE bill_id=?').run(billId);
    } else {
      billId = Number(db.prepare(`INSERT INTO bills (type,no,date,party_id,mode,gross,discount,taxable,tax,old_metal,cd_pct,cd_amt,freight,other_charges,round_off,net,narration,
        mr_id,sale_type,walkin_name,walkin_gstin,walkin_mobile,walkin_address,ref_no,ref_date,reason,against_bill_id,calc_type,store_id,created_by_name)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...args, String(body.created_by_name ?? '')).lastInsertRowid);
    }
    const insL = db.prepare(`INSERT INTO bill_items (bill_id,item_id,batch_id,batch,expiry,qty,free,rate,disc_pct,gst_rate,mrp,taxable,tax,amount,jw,store_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    // Purchase / purchase challan / sale return: a batch typed on the bill becomes a batch of the item
    // (the same batch + M.R.P. is reused), so it shows in the BATCH window at sale time.
    if (IN_TYPES.includes(`'${body.type}'`)) {
      const supplier = (db.prepare('SELECT name FROM ledgers WHERE id=?').get(body.party_id) as { name: string } | undefined)?.name ?? '';
      const findB = db.prepare('SELECT id FROM batches WHERE item_id=? AND batch=? COLLATE NOCASE AND ABS(mrp-?)<0.005');
      const findBByName = db.prepare('SELECT id FROM batches WHERE item_id=? AND batch=? COLLATE NOCASE');
      const insB = db.prepare(`INSERT INTO batches (item_id,batch,expiry,mrp,rate,f_rate,purchase_rate,opening_qty,supplier,invoice_no,invoice_date)
        VALUES (?,?,?,?,?,?,?,0,?,?,?)`);
      for (const l of c.lines) {
        const batch = String(l.batch ?? '').trim().toUpperCase();
        if (!batch) continue;

        // Verify if provided batch_id actually matches the line's batch name
        if (l.batch_id) {
          const ex = db.prepare('SELECT id, batch FROM batches WHERE id=?').get(l.batch_id) as { id: number; batch: string } | undefined;
          if (!ex || ex.batch.trim().toUpperCase() !== batch) {
            // User modified or entered a new batch name! Clear batch_id so it doesn't get assigned to old batch
            l.batch_id = undefined;
          }
        }

        if (!l.batch_id) {
          const found = (num(l.mrp) > 0 ? findB.get(l.item_id, batch, num(l.mrp)) : findBByName.get(l.item_id, batch)) as { id: number } | undefined;
          if (found) {
            l.batch_id = found.id;
          } else {
            const it = db.prepare('SELECT sale_rate, purchase_rate FROM items WHERE id=?').get(l.item_id) as { sale_rate: number; purchase_rate: number } | undefined;
            const sale = num(it?.sale_rate);
            const pRate = body.type === 'SALE_RETURN' ? 0 : (l.rate || num(it?.purchase_rate));
            l.batch_id = Number(insB.run(l.item_id, batch, l.expiry ?? '', num(l.mrp), sale, sale, pRate,
              supplier, body.type === 'SALE_RETURN' ? '' : (body.ref_no || no), body.type === 'SALE_RETURN' ? body.date : (body.ref_date || body.date)).lastInsertRowid);
          }
        }

        // Update expiry and latest purchase details
        if (l.batch_id) {
          if (l.expiry) {
            db.prepare("UPDATE batches SET expiry=? WHERE id=? AND (expiry IS NULL OR expiry='' OR expiry!=?)").run(l.expiry, l.batch_id, l.expiry);
          }
          if (body.type === 'PURCHASE') {
            db.prepare("UPDATE batches SET purchase_rate=?, invoice_no=?, invoice_date=?, supplier=? WHERE id=?").run(l.rate, body.ref_no || no, body.ref_date || body.date, supplier, l.batch_id);
          }
        }
      }
    }
    for (const l of c.lines) {
      if (l.batch) l.batch = String(l.batch).trim().toUpperCase();
      if (!l.batch_id && l.batch) {
        const bRow = db.prepare('SELECT id FROM batches WHERE item_id=? AND UPPER(batch)=UPPER(?) LIMIT 1').get(l.item_id, l.batch) as { id: number } | undefined;
        if (bRow) l.batch_id = bRow.id;
      }
      insL.run(billId, l.item_id, l.batch_id ?? null, l.batch ?? '', l.expiry ?? '', l.qty, l.free, l.rate, l.disc_pct, l.gst_rate, num(l.mrp), l.taxable, l.tax, l.amount, l.jw, storeTf.lineStore(body.store_id, l.item_id));
    }
    const insP = db.prepare('INSERT INTO bill_payments (bill_id,ledger_id,amount,remark,detail) VALUES (?,?,?,?,?)');
    for (const p of body.payments ?? []) {
      if (p.ledger_id && num(p.amount)) insP.run(billId, p.ledger_id, r2(num(p.amount)), p.remark ?? '', p.detail ?? '');
    }
    postBill(billId);
    after?.(billId);
    return { id: billId, no, net: c.net };
  });
}
/** Mobile app: the M.R. on the bill is always the user making it (a salesman of the same name). */
function withAutoMr(req: Request) {
  const b = req.body ?? {};
  if (!b.mr_auto) return b;
  const name = String(authOf(req).name).toUpperCase();
  const found = db.prepare('SELECT id FROM salesmen WHERE name=?').get(name) as { id: number } | undefined;
  const mrId = found?.id ?? Number(db.prepare('INSERT INTO salesmen (name,area) VALUES (?,?)').run(name, '').lastInsertRowid);
  return { ...b, mr_id: mrId };
}
app.post('/api/bills', h((req) => {
  const b = withAutoMr(req);
  if (billNeedsKot(authOf(req).companyId, b.type)) throw new Error('Bills are not allowed without KOT — use Bill Conversion (Control Room → KOT & Bill)');
  b.created_by_name = b.created_by_name || String(authOf(req).name || '');
  return saveBill(b);
}));
app.put('/api/bills/:id', h((req) => saveBill(withAutoMr(req), Number(req.params.id))));
app.post('/api/bills/:id/print', h((req) => {
  db.prepare('UPDATE bills SET print_count=COALESCE(print_count,0)+1 WHERE id=?').run(Number(req.params.id));
  return { ok: true };
}));
app.delete('/api/bills/:id', h((req) => tx(() => {
  db.prepare("DELETE FROM ledger_entries WHERE source='BILL' AND source_id=?").run(req.params.id);
  db.prepare('DELETE FROM bills WHERE id=?').run(req.params.id);
  return { ok: true };
})));

// ---------------------------------------------------------------- users, roles, login (see auth.ts)
registerAuthRoutes(app, h);

// ---------------------------------------------------------------- salesmen (M.R.) / batches / payment modes
app.get('/api/salesmen', h(() => db.prepare('SELECT * FROM salesmen ORDER BY name').all()));
// ---------------------------------------------------------------- STORE MASTER
const STORE_TYPES = ['STORE', 'GODOWN', 'SHOWROOM', 'COUNTER', 'WAREHOUSE'];
function storeBody(b: Record<string, unknown>) {
  const name = String(b.name ?? '').trim().toUpperCase();
  if (!name) throw new Error('Enter the Store name');
  const type = String(b.store_type ?? 'STORE').toUpperCase();
  return {
    name, short_name: String(b.short_name ?? '').trim().toUpperCase(), store_type: STORE_TYPES.includes(type) ? type : 'STORE',
    address1: String(b.address1 ?? '').trim(), address2: String(b.address2 ?? '').trim(), station: String(b.station ?? '').trim().toUpperCase(),
    phone: String(b.phone ?? '').trim(), contact_person: String(b.contact_person ?? '').trim().toUpperCase(),
    status: b.status === 'Inactive' ? 'Inactive' : 'Active',
  };
}
const storeDup = (name: string, id = 0) => {
  if (db.prepare('SELECT 1 FROM stores WHERE UPPER(name)=UPPER(?) AND id<>?').get(name, id)) throw new Error(`Store "${name}" already exists`);
};
app.get('/api/stores', h(() => db.prepare('SELECT * FROM stores ORDER BY is_system DESC, name').all()));
app.post('/api/stores', h((req) => {
  const s = storeBody(req.body ?? {});
  storeDup(s.name);
  const r = db.prepare(`INSERT INTO stores (name,short_name,store_type,address1,address2,station,phone,contact_person,status)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(s.name, s.short_name, s.store_type, s.address1, s.address2, s.station, s.phone, s.contact_person, s.status);
  return { id: Number(r.lastInsertRowid) };
}));
app.put('/api/stores/:id', h((req) => {
  const id = Number(req.params.id);
  const cur = db.prepare('SELECT * FROM stores WHERE id=?').get(id) as Row | undefined;
  if (!cur) throw new Error('Store not found');
  const s = storeBody(req.body ?? {});
  if (cur.is_system) { s.name = String(cur.name); s.status = 'Active'; }   // MAIN STORE keeps its name and stays active
  storeDup(s.name, id);
  db.prepare(`UPDATE stores SET name=?,short_name=?,store_type=?,address1=?,address2=?,station=?,phone=?,contact_person=?,status=? WHERE id=?`)
    .run(s.name, s.short_name, s.store_type, s.address1, s.address2, s.station, s.phone, s.contact_person, s.status, id);
  return { ok: true };
}));
app.delete('/api/stores/:id', h((req) => {
  const cur = db.prepare('SELECT * FROM stores WHERE id=?').get(Number(req.params.id)) as Row | undefined;
  if (!cur) throw new Error('Store not found');
  if (cur.is_system) throw new Error('MAIN STORE cannot be deleted');
  const nItems = (db.prepare("SELECT COUNT(*) AS n FROM items WHERE CAST(json_extract(details,'$.store_id') AS INTEGER)=?").get(Number(cur.id)) as { n: number }).n;
  if (nItems) throw new Error(`${nItems} product(s) are kept in ${cur.name} — move them to another store first`);
  const nBills = (db.prepare('SELECT COUNT(*) AS n FROM bills WHERE store_id=?').get(Number(cur.id)) as { n: number }).n;
  if (nBills) throw new Error(`${cur.name} is used in ${nBills} bill(s) — mark it Inactive instead`);
  const nTf = storeTf.storeUsed(Number(cur.id));
  if (nTf) throw new Error(`${cur.name} is used in ${nTf} Store Transfer(s) — mark it Inactive instead`);
  db.prepare('DELETE FROM stores WHERE id=?').run(Number(req.params.id));
  return { ok: true };
}));
app.post('/api/salesmen', h((req) => {
  const r = db.prepare('INSERT INTO salesmen (name,area) VALUES (?,?)').run(String(req.body.name).toUpperCase(), req.body.area ?? '');
  return { id: Number(r.lastInsertRowid) };
}));

function batchStockSql() { return `
  SELECT b.id, b.item_id, b.batch, b.expiry, b.mrp, b.rate, b.f_rate, b.purchase_rate,
    b.opening_qty, b.supplier, b.invoice_no, b.invoice_date,
    i.name AS item_name, i.unit, i.pack, i.gst_rate, i.company, i.hsn,
    b.opening_qty
    + COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills bl ON bl.id=bi.bill_id
                WHERE bi.batch_id=b.id AND bl.type IN (${IN_TYPES})),0)
    - COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills bl ON bl.id=bi.bill_id
                WHERE bi.batch_id=b.id AND bl.type IN (${OUT_TYPES})),0) AS stock
  FROM batches b JOIN items i ON i.id=b.item_id
  UNION ALL
  SELECT 0 AS id, i.id AS item_id, COALESCE(NULLIF(i.batch,''), 'OPENING') AS batch,
    i.expiry, i.mrp, i.sale_rate AS rate, i.sale_rate AS f_rate, i.purchase_rate,
    i.opening_stock AS opening_qty, 'OPENING BALANCE' AS supplier, '' AS invoice_no, '' AS invoice_date,
    i.name AS item_name, i.unit, i.pack, i.gst_rate, i.company, i.hsn,
    i.opening_stock
    + COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills bl ON bl.id=bi.bill_id
                WHERE bi.item_id=i.id AND (bi.batch_id IS NULL OR bi.batch_id=0) AND bl.type IN (${IN_TYPES})),0)
    - COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills bl ON bl.id=bi.bill_id
                WHERE bi.item_id=i.id AND (bi.batch_id IS NULL OR bi.batch_id=0) AND bl.type IN (${OUT_TYPES})),0) AS stock
  FROM items i
  WHERE NOT EXISTS (SELECT 1 FROM batches b WHERE b.item_id=i.id)`; }
const BATCH_STOCK = batchStockSql();
app.get('/api/items/:id/batches', h((req) => {
  // ?store_id= / ?stores=A|B: only what lies in those stores, once the product was moved between stores.
  const one = Number(req.query.store_id);
  const set = one > 0 ? new Set([one]) : storeTf.storeSet(req.query.stores);
  if (set && storeTf.hasMoves(Number(req.params.id))) {
    return (storeTf.batchesOfStores(Number(req.params.id), set) as Row[]).sort((a, b) => String(a.expiry ?? '').localeCompare(String(b.expiry ?? '')) || String(a.batch ?? '').localeCompare(String(b.batch ?? '')));
  }
  return db.prepare(`SELECT * FROM (${BATCH_STOCK}) bs WHERE bs.item_id=? ORDER BY bs.expiry, bs.batch`).all(req.params.id);
}));
/** Batch sticker barcode → the batch (read only). "BT000123" = batch id 123 (printed by Batch Detail →
 *  Print Sticker); otherwise an exact batch number, only when it belongs to a single batch. */
app.get('/api/batches/scan/:code', h((req) => {
  const code = String(req.params.code ?? '').trim().toUpperCase();
  const m = /^BT0*(\d+)$/.exec(code);
  if (m) return db.prepare(`SELECT * FROM (${BATCH_STOCK}) bs WHERE bs.id=? AND bs.id<>0`).get(Number(m[1])) ?? null;
  const hits = db.prepare(`SELECT * FROM (${BATCH_STOCK}) bs WHERE bs.id<>0 AND UPPER(TRIM(bs.batch))=?`).all(code);
  return hits.length === 1 ? hits[0] : null;
}));
app.post('/api/items/:id/batches', h((req) => {
  const b = req.body;
  const r = db.prepare(`INSERT INTO batches (item_id,batch,expiry,mrp,rate,f_rate,purchase_rate,opening_qty,supplier,invoice_no,invoice_date)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(req.params.id, String(b.batch ?? '').toUpperCase(), b.expiry ?? '', num(b.mrp), num(b.rate),
    num(b.f_rate) || num(b.rate), num(b.purchase_rate), num(b.opening_qty), b.supplier ?? '', b.invoice_no ?? '', b.invoice_date ?? '');
  return { id: Number(r.lastInsertRowid) };
}));
app.put('/api/batches/:id', h((req) => {
  const b = req.body;
  const cur = db.prepare('SELECT * FROM batches WHERE id=?').get(Number(req.params.id)) as Row | undefined;
  if (!cur) throw new Error('Batch not found');
  const batchNo = String(b.batch !== undefined ? b.batch : (cur.batch ?? '')).toUpperCase();
  const exp = String(b.expiry !== undefined ? b.expiry : (cur.expiry ?? ''));
  const mrp = b.mrp !== undefined ? num(b.mrp) : num(cur.mrp);
  const rate = b.rate !== undefined ? num(b.rate) : num(cur.rate);
  const fRate = b.f_rate !== undefined ? num(b.f_rate) : num(cur.f_rate ?? cur.rate);
  const pRate = b.purchase_rate !== undefined ? num(b.purchase_rate) : num(cur.purchase_rate);
  const openQty = b.opening_qty !== undefined ? num(b.opening_qty) : num(cur.opening_qty);
  db.prepare(`UPDATE batches SET batch=?, expiry=?, mrp=?, rate=?, f_rate=?, purchase_rate=?, opening_qty=? WHERE id=?`)
    .run(batchNo, exp, mrp, rate, fRate, pRate, openQty, Number(req.params.id));
  return { ok: true };
}));
app.get('/api/payment-modes', h(() => db.prepare(`SELECT * FROM (${LEDGER_BAL}) WHERE group_name IN ('Cash-in-hand','Bank Accounts') ORDER BY
  CASE WHEN name='Cash' THEN 0 ELSE 1 END, name`).all()));
app.get('/api/years', h(() => db.prepare('SELECT * FROM company_years ORDER BY code DESC').all()));

// ---------------------------------------------------------------- party pending bills / CUSTOMER STATUS (receipt entry)
function daysSince(d: string) { return Math.max(0, Math.round((Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(d)) / 864e5)); }
/**
 * Credit bills of a party still not fully settled. kind SALE = sale bills (receipt / credit note),
 * PURCHASE = purchase bills (payment / debit note). `exclude` = the voucher being modified.
 */
function pendingBills(partyId: number, exclude = 0, kind: 'SALE' | 'PURCHASE' = 'SALE') {
  const ret = kind === 'PURCHASE' ? 'PURCHASE_RETURN' : 'SALE_RETURN';
  const fy = (db.prepare('SELECT fy_start FROM company WHERE id=1').get() as { fy_start: string } | undefined)?.fy_start ?? '';
  const rows = db.prepare(`SELECT b.id, b.no, b.date, b.net,
      b.net - COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id=b.id),0)
            - COALESCE((SELECT SUM(amount) FROM voucher_adjustments WHERE bill_id=b.id AND voucher_id<>?),0)
            - COALESCE((SELECT SUM(r.net) FROM bills r WHERE r.type=? AND r.against_bill_id=b.id),0) AS balance
    FROM bills b WHERE b.party_id=? AND b.type=? AND b.mode<>'CASH' ORDER BY b.date, b.id`).all(exclude, ret, partyId, kind) as
    { id: number; no: string; date: string; net: number; balance: number }[];
  // MARG marks bills from an earlier financial year with "*".
  return rows.filter((r) => r.balance > 0.004).map((r) => ({ ...r, balance: r2(r.balance), ref: `${r.date < fy ? '*' : ''}${r.no}`, days: daysSince(r.date) }));
}
// SALE RETURN "Select From Sold": the items and batches this party has bought.
app.get('/api/ledgers/:id/sold-items', h((req) => db.prepare(`SELECT bi.item_id, i.name, i.pack, i.unit, i.gst_rate, bi.batch_id, bi.batch, bi.expiry,
    MAX(bi.mrp) AS mrp, MAX(bi.rate) AS rate, SUM(bi.qty+bi.free) AS qty, MAX(b.date) AS last_date, MAX(b.no) AS last_no
  FROM bill_items bi JOIN bills b ON b.id=bi.bill_id JOIN items i ON i.id=bi.item_id
  WHERE b.party_id=? AND b.type IN ('SALE','COUNTER_SALE') GROUP BY bi.item_id, bi.batch ORDER BY i.name`).all(req.params.id)));
const billKind = (k: unknown) => (k === 'PURCHASE' ? 'PURCHASE' : 'SALE');
app.get('/api/ledgers/:id/pending-bills', h((req) => pendingBills(Number(req.params.id), Number(req.query.exclude) || 0, billKind(req.query.kind))));
// CUSTOMER STATUS (kind SALE: last sale / receipts) or SUPPLIER STATUS (kind PURCHASE: last purchase / payments).
app.get('/api/ledgers/:id/status', h((req) => {
  const rdb = resolveLedgerReadDb(req);
  const id = Number(req.params.id);
  const l = rdb.prepare(`${LEDGER_BAL} WHERE l.id=?`).get(id) as Row & { balance: number; group_name: string };
  if (!l) throw new Error('Ledger not found');
  const isSupplier = req.query.kind ? req.query.kind === 'PURCHASE' : (l.group_name === 'Sundry Creditors');
  const kind = isSupplier ? 'PURCHASE' : 'SALE';
  const pendingOn = (d: typeof rdb) => {
    const sign = kind === 'SALE' ? 1 : -1;
    const types = kind === 'SALE' ? "('SALE')" : "('PURCHASE')";
    const retType = kind === 'SALE' ? 'SALE_RETURN' : 'PURCHASE_RETURN';
    return d.prepare(`SELECT b.id, b.no, b.date, b.net,
        b.net - COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id=b.id),0)
              - COALESCE((SELECT SUM(amount) FROM voucher_adjustments WHERE bill_id=b.id),0)
              - COALESCE((SELECT SUM(r.net) FROM bills r WHERE r.type=? AND r.against_bill_id=b.id),0) AS balance,
        CAST(julianday('now','localtime') - julianday(b.date) AS INTEGER) AS days
      FROM bills b WHERE b.party_id=? AND b.type IN ${types} AND b.mode<>'CASH'
      HAVING balance > 0.004 ORDER BY b.date, b.id`).all(retType, id)
      .map((b: any) => ({ ...b, balance: r2(b.balance * sign) })) as { id: number; no: string; date: string; net: number; balance: number; days: number }[];
  };
  const bills = rdb === db ? pendingBills(id, 0, kind) : pendingOn(rdb);
  const pur = isSupplier;
  const lastSale = rdb.prepare(`SELECT net, date FROM bills WHERE party_id=? AND type IN (${pur ? `'PURCHASE'` : `'SALE','COUNTER_SALE'`}) ORDER BY date DESC, id DESC LIMIT 1`).get(id) as { net: number; date: string } | undefined;
  const [own, other] = pur ? ['debit', 'credit'] : ['credit', 'debit'];
  const receipts = rdb.prepare(`SELECT v.date, vl.${own} AS amount,
      (SELECT l2.name FROM voucher_lines v2 JOIN ledgers l2 ON l2.id=v2.ledger_id WHERE v2.voucher_id=v.id AND v2.${other}>0 LIMIT 1) AS mode
    FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE v.type=? AND vl.ledger_id=? AND vl.${own}>0 ORDER BY v.date DESC, v.id DESC LIMIT 6`).all(pur ? 'PAYMENT' : 'RECEIPT', id) as { date: string; amount: number; mode: string }[];
  let det: Record<string, string> = {};
  try { det = JSON.parse(String(l.details || '{}')); } catch { /* ignore */ }
  const phoneStr = String(l.phone || '');
  const mob = det.mobile || (phoneStr.length === 10 ? phoneStr : '') || '';
  const crLimit = Number(l.credit_limit || 0);
  const crBills = Number(det.credit_limit_bills || 0);
  const crDays = Number(det.due_days || det.credit_days || 0);

  const stats = rdb.prepare(`SELECT COALESCE(SUM(net), 0) AS total_val, COUNT(*) AS cnt
    FROM bills WHERE party_id=? AND type IN (${pur ? `'PURCHASE'` : `'SALE','COUNTER_SALE'`})`).get(id) as { total_val: number; cnt: number };
  const totalVal = Number(stats.total_val || 0);
  const avgPM = Math.round(totalVal / 12);
  const avgPW = Math.round(totalVal / 52);
  const avgPD = Math.round(totalVal / 365);
  const turnoverRatio = l.balance ? (totalVal / Math.max(1, Math.abs(l.balance))).toFixed(2) : (totalVal > 0 ? '1.00' : '0.00');
  const avgCollDays = bills.length ? Math.round(bills.reduce((s, b) => s + b.days, 0) / bills.length) : 0;
  const maxDays = bills.length ? Math.max(...bills.map((b) => b.days)) : 0;

  return {
    name: l.name, phone: l.phone ?? '', balance: r2(l.balance),
    mobile: mob, payid: mob ? `${mob},` : '',
    type_desc: det.ledger_category ? `${det.ledger_category} - Indicate` : 'Manual-Only Indicate',
    is_supplier: isSupplier,
    credit_limit: crLimit,
    stop_billing: det.stop_billing === 'Yes',
    credit_limit_bills: crBills,
    credit_days: crDays,
    turnover_ratio: turnoverRatio,
    avg_pm: avgPM,
    avg_pw: avgPW,
    avg_pd: avgPD,
    avg_coll_days: avgCollDays,
    bills: bills.length, days: maxDays,
    last_sale: lastSale ? { ...lastSale, days: daysSince(lastSale.date) } : null,
    last_receipt: receipts[0] ? { ...receipts[0], days: daysSince(receipts[0].date) } : null,
    receipts: receipts.map((r) => ({ ...r, days: daysSince(r.date) })),
    os_bills: bills,
  };
}));

// ---------------------------------------------------------------- vouchers
const V_PREFIX: Record<string, string> = { RECEIPT: 'R', PAYMENT: 'PY', CONTRA: 'C', JOURNAL: 'J', DEBIT_NOTE: 'DN', CREDIT_NOTE: 'CN' };
app.get('/api/vouchers/next-no', h((req) => {
  const type = String(req.query.type);
  return { no: nextNo('vouchers', type, V_PREFIX[type] ?? 'V') };
}));
app.get('/api/vouchers', h((req) => {
  const { type, from, to } = req.query as Record<string, string | undefined>;
  const where: string[] = [];
  const args: string[] = [];
  if (type) { where.push('v.type=?'); args.push(type); }
  if (from) { where.push('v.date>=?'); args.push(from); }
  if (to) { where.push('v.date<=?'); args.push(to); }
  return db.prepare(`SELECT v.*, (SELECT SUM(debit) FROM voucher_lines WHERE voucher_id=v.id) AS amount,
    (SELECT GROUP_CONCAT(l.name, ', ') FROM voucher_lines vl JOIN ledgers l ON l.id=vl.ledger_id WHERE vl.voucher_id=v.id) AS ledgers
    FROM vouchers v ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY v.date DESC, v.id DESC`).all(...args);
}));
app.get('/api/vouchers/:id', h((req) => {
  const v = db.prepare('SELECT * FROM vouchers WHERE id=?').get(req.params.id);
  if (!v) throw new Error('Voucher not found');
  const lines = db.prepare(`SELECT vl.*, l.name AS ledger FROM voucher_lines vl JOIN ledgers l ON l.id=vl.ledger_id
    WHERE voucher_id=? ORDER BY vl.id`).all(req.params.id);
  const adjustments = db.prepare(`SELECT a.*, b.no AS bill_no, b.date AS bill_date, b.net AS bill_net FROM voucher_adjustments a
    LEFT JOIN bills b ON b.id=a.bill_id WHERE a.voucher_id=? ORDER BY a.id`).all(req.params.id);
  return { ...v, lines, adjustments };
}));
interface AdjIn { bill_id?: number | null; amount: number; remark?: string }
interface VoucherIn { type: string; no?: string; date: string; narration?: string; lines: { ledger_id: number; debit?: number; credit?: number }[]; adjustments?: AdjIn[] }
function saveVoucher(body: VoucherIn, id?: number) {
  if (!V_PREFIX[body.type]) throw new Error('Invalid voucher type');
  body.date = isoDate(body.date);
  const lines = body.lines.filter((l) => l.ledger_id && (num(l.debit) || num(l.credit)))
    .map((l) => ({ ledger_id: l.ledger_id, debit: r2(num(l.debit)), credit: r2(num(l.credit)) }));
  const dr = r2(lines.reduce((s, l) => s + l.debit, 0));
  const cr = r2(lines.reduce((s, l) => s + l.credit, 0));
  if (lines.length < 2) throw new Error('Voucher needs at least one debit and one credit');
  if (dr !== cr) throw new Error(`Debit (${dr}) and Credit (${cr}) do not match`);
  return tx(() => {
    const no = body.no?.trim() || nextNo('vouchers', body.type, V_PREFIX[body.type]);
    let vid = id;
    if (vid) {
      db.prepare('UPDATE vouchers SET type=?,no=?,date=?,narration=? WHERE id=?').run(body.type, no, body.date, body.narration ?? '', vid);
      db.prepare('DELETE FROM voucher_lines WHERE voucher_id=?').run(vid);
      db.prepare("DELETE FROM ledger_entries WHERE source='VOUCHER' AND source_id=?").run(vid);
    } else {
      vid = Number(db.prepare('INSERT INTO vouchers (type,no,date,narration) VALUES (?,?,?,?)')
        .run(body.type, no, body.date, body.narration ?? '').lastInsertRowid);
    }
    const insV = db.prepare('INSERT INTO voucher_lines (voucher_id,ledger_id,debit,credit) VALUES (?,?,?,?)');
    const insE = db.prepare(`INSERT INTO ledger_entries (source,source_id,date,ledger_id,debit,credit,vtype,vno,narration)
      VALUES ('VOUCHER',?,?,?,?,?,?,?,?)`);
    for (const l of lines) {
      insV.run(vid, l.ledger_id, l.debit, l.credit);
      insE.run(vid, body.date, l.ledger_id, l.debit, l.credit, body.type, no, body.narration ?? '');
    }
    // Bill adjustment (RECEIPT). Left alone when the caller doesn't send it (e.g. the plain modify screen).
    if (Array.isArray(body.adjustments)) {
      db.prepare('DELETE FROM voucher_adjustments WHERE voucher_id=?').run(vid);
      const insA = db.prepare('INSERT INTO voucher_adjustments (voucher_id,bill_id,amount,remark) VALUES (?,?,?,?)');
      for (const a of body.adjustments) if (r2(num(a.amount))) insA.run(vid, a.bill_id || null, r2(num(a.amount)), a.remark ?? '');
    }
    return { id: vid, no };
  });
}
app.post('/api/vouchers', h((req) => saveVoucher(req.body)));
app.put('/api/vouchers/:id', h((req) => saveVoucher(req.body, Number(req.params.id))));
app.delete('/api/vouchers/:id', h((req) => tx(() => {
  db.prepare("DELETE FROM ledger_entries WHERE source='VOUCHER' AND source_id=?").run(req.params.id);
  db.prepare('DELETE FROM vouchers WHERE id=?').run(req.params.id);
  return { ok: true };
})));

// ---------------------------------------------------------------- reports
// MARG DAY BOOK / SALE BOOK: one row per bill or voucher (date, party, remark, debit,
// credit, type). Day book = everything that happened; sale book = sales whose money is in.
const BOOK_TYPE: Record<string, string> = {
  SALE: 'Sale', COUNTER_SALE: 'Cntr', SALE_CHALLAN: 'S.Ch', PURCHASE: 'Purc', PURCHASE_CHALLAN: 'P.Ch',
  SALE_RETURN: 'S.Rt', PURCHASE_RETURN: 'P.Rt',
  RECEIPT: 'Rcpt', PAYMENT: 'Pymt', CONTRA: 'Ctra', JOURNAL: 'Jrnl', DEBIT_NOTE: 'D.N.', CREDIT_NOTE: 'C.N.',
};
// Which column the amount goes in: money / goods going out to the party are Debit.
const BILL_DEBIT = new Set(['SALE', 'COUNTER_SALE', 'SALE_CHALLAN', 'PURCHASE_RETURN']);
interface BookRow { source: 'BILL' | 'VOUCHER'; source_id: number; vtype: string; type: string; date: string; no: string; party: string; remark: string; narration: string; debit: number; credit: number }

function bookBills(from: string, to: string, where = '', ledger = 0): BookRow[] {
  const rows = db.prepare(`SELECT b.id, b.type, b.date, b.no, b.net, b.narration, b.walkin_name, l.name AS party, b.party_id, g.name AS grp, b.mode,
      COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id=b.id),0)
      + COALESCE((SELECT SUM(amount) FROM voucher_adjustments WHERE bill_id=b.id),0)
      + COALESCE((SELECT SUM(r.net) FROM bills r WHERE r.type='SALE_RETURN' AND r.against_bill_id=b.id),0) AS received
    FROM bills b JOIN ledgers l ON l.id=b.party_id JOIN account_groups g ON g.id=l.group_id
    WHERE b.date BETWEEN ? AND ? ${where}
      ${ledger ? `AND (b.party_id=? OR EXISTS (SELECT 1 FROM ledger_entries e WHERE e.source='BILL' AND e.source_id=b.id AND e.ledger_id=?))` : ''}
    ORDER BY b.date, b.id`).all(from, to, ...(ledger ? [ledger, ledger] : [])) as Row[];

  return rows.map((b: any) => ({
    source: 'BILL', source_id: b.id, vtype: b.type, type: BOOK_TYPE[b.type] ?? b.type, date: b.date, no: b.no,
    party: b.party, remark: b.no, narration: b.narration ?? '', received: b.received, mode: b.mode, grp: b.grp, net: b.net,
    debit: BILL_DEBIT.has(b.type) ? b.net : 0, credit: BILL_DEBIT.has(b.type) ? 0 : b.net,
  }));
}

function bookVouchers(from: string, to: string, ledger = 0): BookRow[] {
  const vs = db.prepare(`SELECT * FROM vouchers v WHERE v.date BETWEEN ? AND ?
      ${ledger ? 'AND EXISTS (SELECT 1 FROM voucher_lines x WHERE x.voucher_id=v.id AND x.ledger_id=?)' : ''}
    ORDER BY v.date, v.id`).all(from, to, ...(ledger ? [ledger] : [])) as Row[];
  const linesOf = db.prepare(`SELECT vl.debit, vl.credit, vl.ledger_id, l.name, g.name AS grp FROM voucher_lines vl JOIN ledgers l ON l.id=vl.ledger_id
    JOIN account_groups g ON g.id=l.group_id WHERE vl.voucher_id=? ORDER BY vl.id`);

  return vs.map((v: any) => {
    const ls = linesOf.all(v.id) as { debit: number; credit: number; name: string; grp: string }[];
    const amount = r2(ls.reduce((s, l) => s + l.debit, 0));
    const cashGrp = (g: string) => g === 'Cash-in-hand' || g === 'Bank Accounts';
    const pick = v.type === 'RECEIPT' || v.type === 'CREDIT_NOTE'
      ? ls.find((l) => l.credit > 0 && !cashGrp(l.grp)) ?? ls.find((l) => l.credit > 0)
      : ls.find((l) => l.debit > 0 && (v.type === 'CONTRA' || !cashGrp(l.grp))) ?? ls.find((l) => l.debit > 0);
    const credit = v.type === 'RECEIPT' || v.type === 'CREDIT_NOTE';
    return {
      source: 'VOUCHER' as const, source_id: v.id, vtype: v.type, type: BOOK_TYPE[v.type] ?? v.type, date: v.date, no: v.no,
      party: pick?.name ?? '', remark: v.narration || v.no, narration: v.narration ?? '',
      debit: credit ? 0 : amount, credit: credit ? amount : 0,
    };
  });
}
const byDate = (a: BookRow, b: BookRow) =>
  a.date.localeCompare(b.date)
  || (a.source === b.source ? a.source_id - b.source_id : a.source === 'BILL' ? -1 : 1)
  || (b.debit - a.debit);

interface TSideRow {
  particulars: string;
  type: string;
  amount: number;
}

function buildDayBookTFormat(from: string, to: string, ledger = 0) {
  const creditRows: TSideRow[] = [];
  const debitRows: TSideRow[] = [];

  const vlines = db.prepare(`SELECT vl.debit, vl.credit, vl.ledger_id, l.name, g.name AS grp
    FROM voucher_lines vl
    JOIN ledgers l ON l.id=vl.ledger_id
    JOIN account_groups g ON g.id=l.group_id
    WHERE vl.voucher_id=?
    ORDER BY vl.id`);

  const cashLedgers = new Set<string>(['CASH']);
  const bankLedgers = new Set<string>();
  const bankMap = new Map<string, { name: string; received: number; paid: number }>();
  const addBank = (name: string, kind: 'received' | 'paid', amt: number) => {
    if (amt <= 0) return;
    const key = name.toUpperCase();
    bankLedgers.add(key);
    const cur = bankMap.get(key) ?? { name: key, received: 0, paid: 0 };
    cur[kind] = r2(cur[kind] + amt);
    bankMap.set(key, cur);
  };
  const isCashGrp = (grp: string, name: string) => grp === 'Cash-in-hand' || name.toUpperCase() === 'CASH';
  const isBankGrp = (grp: string, name: string) => grp === 'Bank Accounts' || grp === 'Bank OD A/c' || /PHONE\s*PE|GPAY|GOOGLE\s*PAY|PAYTM|UPI|BANK|CARD|NEFT|RTGS|IMPS|ONLINE/i.test(name);
  const labelCash = (name: string) => (name.trim().toUpperCase() === 'CASH' ? 'CASH' : name.trim().toUpperCase());

  let cashSale = 0;
  let bankSale = 0;
  let creditSale = 0;
  let cashInTotal = 0;
  let bankInTotal = 0;
  let cashOutTotal = 0;
  let bankOutTotal = 0;
  let cashDiscountGiven = 0;
  let cashDiscountReceived = 0;
  let totalSaleNet = 0;

  // 1. Receipts (type = 'RECEIPT')
  const rcptVs = db.prepare(`SELECT v.id, v.no, v.date FROM vouchers v
    WHERE v.type='RECEIPT' AND v.date BETWEEN ? AND ?
    ${ledger ? 'AND EXISTS (SELECT 1 FROM voucher_lines x WHERE x.voucher_id=v.id AND x.ledger_id=?)' : ''}
    ORDER BY v.date, v.id`).all(from, to, ...(ledger ? [ledger] : [])) as { id: number; no: string; date: string }[];

  for (const v of rcptVs) {
    const lines = vlines.all(v.id) as { debit: number; credit: number; name: string; grp: string }[];
    for (const l of lines) {
      if (l.credit > 0) creditRows.push({ particulars: l.name, type: 'Rcpt', amount: r2(l.credit) });
      if (l.debit > 0) {
        const amt = r2(l.debit);
        if (isCashGrp(l.grp, l.name)) {
          const nm = labelCash(l.name);
          cashLedgers.add(nm);
          debitRows.push({ particulars: nm, type: 'Rcpt', amount: amt });
          cashInTotal = r2(cashInTotal + amt);
        } else if (isBankGrp(l.grp, l.name)) {
          debitRows.push({ particulars: l.name.toUpperCase(), type: 'Rcpt', amount: amt });
          bankInTotal = r2(bankInTotal + amt);
          addBank(l.name, 'received', amt);
        } else {
          debitRows.push({ particulars: l.name, type: 'Rcpt', amount: amt });
        }
      }
    }
  }

  // 2. Payments (type = 'PAYMENT')
  const pymtVs = db.prepare(`SELECT v.id, v.no, v.date FROM vouchers v
    WHERE v.type='PAYMENT' AND v.date BETWEEN ? AND ?
    ${ledger ? 'AND EXISTS (SELECT 1 FROM voucher_lines x WHERE x.voucher_id=v.id AND x.ledger_id=?)' : ''}
    ORDER BY v.date, v.id`).all(from, to, ...(ledger ? [ledger] : [])) as { id: number; no: string; date: string }[];

  for (const v of pymtVs) {
    const lines = vlines.all(v.id) as { debit: number; credit: number; name: string; grp: string }[];
    for (const l of lines) {
      if (l.debit > 0) debitRows.push({ particulars: l.name, type: 'Pymt', amount: r2(l.debit) });
      if (l.credit > 0) {
        const amt = r2(l.credit);
        if (isCashGrp(l.grp, l.name)) {
          const nm = labelCash(l.name);
          cashLedgers.add(nm);
          creditRows.push({ particulars: nm, type: 'Pymt', amount: amt });
          cashOutTotal = r2(cashOutTotal + amt);
        } else if (isBankGrp(l.grp, l.name)) {
          creditRows.push({ particulars: l.name.toUpperCase(), type: 'Pymt', amount: amt });
          bankOutTotal = r2(bankOutTotal + amt);
          addBank(l.name, 'paid', amt);
        } else {
          creditRows.push({ particulars: l.name, type: 'Pymt', amount: amt });
        }
      }
    }
  }

  // 3. Contra (type = 'CONTRA')
  const ctraVs = db.prepare(`SELECT v.id, v.no, v.date FROM vouchers v
    WHERE v.type='CONTRA' AND v.date BETWEEN ? AND ?
    ${ledger ? 'AND EXISTS (SELECT 1 FROM voucher_lines x WHERE x.voucher_id=v.id AND x.ledger_id=?)' : ''}
    ORDER BY v.date, v.id`).all(from, to, ...(ledger ? [ledger] : [])) as { id: number; no: string; date: string }[];

  for (const v of ctraVs) {
    const lines = vlines.all(v.id) as { debit: number; credit: number; name: string; grp: string }[];
    for (const l of lines) {
      if (l.credit > 0) creditRows.push({ particulars: l.name, type: 'Ctra', amount: r2(l.credit) });
      if (l.debit > 0) debitRows.push({ particulars: l.name, type: 'Ctra', amount: r2(l.debit) });
    }
  }

  // 4. Journal (type = 'JOURNAL')
  const jrnlVs = db.prepare(`SELECT v.id, v.no, v.date FROM vouchers v
    WHERE v.type='JOURNAL' AND v.date BETWEEN ? AND ?
    ${ledger ? 'AND EXISTS (SELECT 1 FROM voucher_lines x WHERE x.voucher_id=v.id AND x.ledger_id=?)' : ''}
    ORDER BY v.date, v.id`).all(from, to, ...(ledger ? [ledger] : [])) as { id: number; no: string; date: string }[];

  for (const v of jrnlVs) {
    const lines = vlines.all(v.id) as { debit: number; credit: number; name: string; grp: string }[];
    for (const l of lines) {
      if (l.credit > 0) creditRows.push({ particulars: l.name, type: 'Jrnl', amount: r2(l.credit) });
      if (l.debit > 0) debitRows.push({ particulars: l.name, type: 'Jrnl', amount: r2(l.debit) });
    }
  }

  const paysOf = db.prepare(`SELECT bp.amount, l.name, g.name AS grp
    FROM bill_payments bp
    JOIN ledgers l ON l.id=bp.ledger_id
    JOIN account_groups g ON g.id=l.group_id
    WHERE bp.bill_id=?
    ORDER BY bp.id`);

  // 5. Purchases (type = 'PURCHASE') — keep Cash, Bank/PhonePe, Party balance, CD, Freight, Other, Old Metal & Round Off exact.
  const purcBills = db.prepare(`SELECT b.id, b.date, b.no, b.net, b.mode, b.taxable, b.tax, b.cd_amt, b.freight, b.other_charges, b.old_metal, b.round_off, l.name AS party
    FROM bills b JOIN ledgers l ON l.id=b.party_id
    WHERE b.type='PURCHASE' AND b.date BETWEEN ? AND ?
    ${ledger ? `AND (b.party_id=? OR EXISTS (SELECT 1 FROM ledger_entries e WHERE e.source='BILL' AND e.source_id=b.id AND e.ledger_id=?))` : ''}
    ORDER BY b.date, b.id`).all(from, to, ...(ledger ? [ledger, ledger] : [])) as any[];

  let totalPurc = 0;
  for (const b of purcBills) {
    const baseAmt = r2(num(b.taxable) + num(b.tax));
    const cd = r2(num(b.cd_amt));
    const fr = r2(num(b.freight));
    const oc = r2(num(b.other_charges));
    const om = r2(num(b.old_metal));
    const ro = r2(num(b.round_off));
    totalPurc += baseAmt;
    if (fr > 0) debitRows.push({ particulars: 'FREIGHT', type: 'Purc', amount: fr });
    else if (fr < 0) creditRows.push({ particulars: 'FREIGHT', type: 'Purc', amount: -fr });
    if (oc > 0) debitRows.push({ particulars: 'OTHER CHARGES', type: 'Purc', amount: oc });
    else if (oc < 0) creditRows.push({ particulars: 'OTHER CHARGES', type: 'Purc', amount: -oc });
    if (om > 0) debitRows.push({ particulars: 'OLD GOLD & SILVER', type: 'Purc', amount: om });
    else if (om < 0) creditRows.push({ particulars: 'OLD GOLD & SILVER', type: 'Purc', amount: -om });
    if (cd > 0) {
      creditRows.push({ particulars: 'CASH DISCOUNT', type: 'Disc', amount: cd });
      cashDiscountReceived = r2(cashDiscountReceived + cd);
    }
    if (ro > 0) debitRows.push({ particulars: 'ROUND OFF', type: 'Purc', amount: ro });
    else if (ro < 0) creditRows.push({ particulars: 'ROUND OFF', type: 'Purc', amount: -ro });

    const pays = paysOf.all(b.id) as { amount: number; name: string; grp: string }[];
    let paid = 0;
    for (const p of pays) {
      const amt = r2(num(p.amount));
      if (amt <= 0) continue;
      paid = r2(paid + amt);
      if (isCashGrp(p.grp, p.name)) {
        const nm = labelCash(p.name);
        cashLedgers.add(nm);
        creditRows.push({ particulars: nm, type: 'Purc', amount: amt });
        cashOutTotal = r2(cashOutTotal + amt);
      } else if (isBankGrp(p.grp, p.name)) {
        creditRows.push({ particulars: p.name.toUpperCase(), type: 'Purc', amount: amt });
        bankOutTotal = r2(bankOutTotal + amt);
        addBank(p.name, 'paid', amt);
      } else {
        creditRows.push({ particulars: p.name, type: 'Purc', amount: amt });
      }
    }
    const rem = r2(num(b.net) - paid);
    if (rem > 0.005) {
      if (b.mode === 'CASH' && pays.length === 0) {
        creditRows.push({ particulars: 'CASH', type: 'Purc', amount: rem });
        cashOutTotal = r2(cashOutTotal + rem);
      } else {
        creditRows.push({ particulars: b.party, type: 'Purc', amount: rem });
      }
    }
  }
  totalPurc = r2(totalPurc);

  // 6. Purchase Returns / Debit Notes (bills type='PURCHASE_RETURN' or vouchers type='DEBIT_NOTE')
  const prBills = db.prepare(`SELECT b.id, b.date, b.no, b.net, l.name AS party FROM bills b
    JOIN ledgers l ON l.id=b.party_id
    WHERE b.type='PURCHASE_RETURN' AND b.date BETWEEN ? AND ?
    ${ledger ? `AND (b.party_id=? OR EXISTS (SELECT 1 FROM ledger_entries e WHERE e.source='BILL' AND e.source_id=b.id AND e.ledger_id=?))` : ''}
    ORDER BY b.date, b.id`).all(from, to, ...(ledger ? [ledger, ledger] : [])) as { id: number; date: string; no: string; net: number; party: string }[];

  const dnVs = db.prepare(`SELECT v.id, v.no, v.date FROM vouchers v
    WHERE v.type='DEBIT_NOTE' AND v.date BETWEEN ? AND ?
    ${ledger ? 'AND EXISTS (SELECT 1 FROM voucher_lines x WHERE x.voucher_id=v.id AND x.ledger_id=?)' : ''}
    ORDER BY v.date, v.id`).all(from, to, ...(ledger ? [ledger] : [])) as { id: number; no: string; date: string }[];

  let totalDN = 0;
  for (const b of prBills) {
    debitRows.push({ particulars: b.party, type: 'D/N', amount: r2(b.net) });
    totalDN += b.net;
  }
  for (const v of dnVs) {
    const lines = vlines.all(v.id) as { debit: number; credit: number; name: string }[];
    for (const l of lines) {
      if (l.debit > 0) {
        debitRows.push({ particulars: l.name, type: 'D/N', amount: r2(l.debit) });
        totalDN += l.debit;
      }
    }
  }
  totalDN = r2(totalDN);
  if (totalDN > 0) {
    creditRows.push({ particulars: 'DAY D/N', type: 'D/n', amount: totalDN });
  }

  // 7. Sales (type IN ('SALE', 'COUNTER_SALE')) — split strictly by ACTUAL bill_payments (Cash, PhonePe/Bank, Party Credit),
  // plus Cash Discount, Freight, Other Charges, Old Gold & Silver, and Round Off so DR === CR always matches!
  const saleBills = db.prepare(`SELECT b.id, b.date, b.no, b.net, b.mode, b.type, b.walkin_name, b.taxable, b.tax, b.cd_amt, b.freight, b.other_charges, b.old_metal, b.round_off, l.name AS party
    FROM bills b JOIN ledgers l ON l.id=b.party_id
    WHERE b.type IN ('SALE','COUNTER_SALE') AND b.date BETWEEN ? AND ?
    ${ledger ? `AND (b.party_id=? OR EXISTS (SELECT 1 FROM ledger_entries e WHERE e.source='BILL' AND e.source_id=b.id AND e.ledger_id=?))` : ''}
    ORDER BY b.date, b.id`).all(from, to, ...(ledger ? [ledger, ledger] : [])) as any[];

  let totalSale = 0;
  for (const b of saleBills) {
    const baseAmt = r2(num(b.taxable) + num(b.tax));
    const netAmt = r2(num(b.net));
    const cd = r2(num(b.cd_amt));
    const fr = r2(num(b.freight));
    const oc = r2(num(b.other_charges));
    const om = r2(num(b.old_metal));
    const ro = r2(num(b.round_off));

    totalSale += baseAmt;
    totalSaleNet = r2(totalSaleNet + netAmt);

    if (fr > 0) creditRows.push({ particulars: 'FREIGHT', type: 'Sale', amount: fr });
    else if (fr < 0) debitRows.push({ particulars: 'FREIGHT', type: 'Sale', amount: -fr });
    if (oc > 0) creditRows.push({ particulars: 'OTHER CHARGES', type: 'Sale', amount: oc });
    else if (oc < 0) debitRows.push({ particulars: 'OTHER CHARGES', type: 'Sale', amount: -oc });
    if (om > 0) creditRows.push({ particulars: 'OLD GOLD & SILVER', type: 'Sale', amount: om });
    else if (om < 0) debitRows.push({ particulars: 'OLD GOLD & SILVER', type: 'Sale', amount: -om });
    if (cd > 0) {
      debitRows.push({ particulars: 'CASH DISCOUNT', type: 'Disc', amount: cd });
      cashDiscountGiven = r2(cashDiscountGiven + cd);
    }
    if (ro > 0) creditRows.push({ particulars: 'ROUND OFF', type: 'Sale', amount: ro });
    else if (ro < 0) debitRows.push({ particulars: 'ROUND OFF', type: 'Sale', amount: -ro });

    const pays = paysOf.all(b.id) as { amount: number; name: string; grp: string }[];
    let paid = 0;
    for (const p of pays) {
      const amt = r2(num(p.amount));
      if (amt <= 0) continue;
      paid = r2(paid + amt);
      if (isCashGrp(p.grp, p.name)) {
        const nm = labelCash(p.name);
        cashLedgers.add(nm);
        debitRows.push({ particulars: nm, type: 'Sale', amount: amt });
        cashSale = r2(cashSale + amt);
        cashInTotal = r2(cashInTotal + amt);
      } else if (isBankGrp(p.grp, p.name)) {
        debitRows.push({ particulars: p.name.toUpperCase(), type: 'Sale', amount: amt });
        bankSale = r2(bankSale + amt);
        bankInTotal = r2(bankInTotal + amt);
        addBank(p.name, 'received', amt);
      } else {
        debitRows.push({ particulars: p.name, type: 'Sale', amount: amt });
      }
    }
    const rem = r2(netAmt - paid);
    if (rem > 0.005) {
      if (b.type === 'COUNTER_SALE' || (b.mode === 'CASH' && pays.length === 0)) {
        debitRows.push({ particulars: 'CASH', type: 'Sale', amount: rem });
        cashSale = r2(cashSale + rem);
        cashInTotal = r2(cashInTotal + rem);
      } else {
        const partyLabel = b.walkin_name ? `${b.walkin_name} (${b.party})` : b.party;
        debitRows.push({ particulars: partyLabel, type: 'Cr', amount: rem });
        creditSale = r2(creditSale + rem);
      }
    }
  }
  totalSale = r2(totalSale);
  if (totalSale > 0) {
    creditRows.push({ particulars: 'DAY SALE', type: 'Sale', amount: totalSale });
  }

  // 8. Sales Returns / Credit Notes (bills type='SALE_RETURN' or vouchers type='CREDIT_NOTE')
  const srBills = db.prepare(`SELECT b.id, b.date, b.no, b.net, l.name AS party FROM bills b
    JOIN ledgers l ON l.id=b.party_id
    WHERE b.type='SALE_RETURN' AND b.date BETWEEN ? AND ?
    ${ledger ? `AND (b.party_id=? OR EXISTS (SELECT 1 FROM ledger_entries e WHERE e.source='BILL' AND e.source_id=b.id AND e.ledger_id=?))` : ''}
    ORDER BY b.date, b.id`).all(from, to, ...(ledger ? [ledger, ledger] : [])) as { id: number; date: string; no: string; net: number; party: string }[];

  const cnVs = db.prepare(`SELECT v.id, v.no, v.date FROM vouchers v
    WHERE v.type='CREDIT_NOTE' AND v.date BETWEEN ? AND ?
    ${ledger ? 'AND EXISTS (SELECT 1 FROM voucher_lines x WHERE x.voucher_id=v.id AND x.ledger_id=?)' : ''}
    ORDER BY v.date, v.id`).all(from, to, ...(ledger ? [ledger] : [])) as { id: number; no: string; date: string }[];

  let totalCN = 0;
  for (const b of srBills) {
    creditRows.push({ particulars: b.party, type: 'C/N', amount: r2(b.net) });
    totalCN += b.net;
  }
  for (const v of cnVs) {
    const lines = vlines.all(v.id) as { debit: number; credit: number; name: string }[];
    for (const l of lines) {
      if (l.credit > 0) {
        creditRows.push({ particulars: l.name, type: 'C/N', amount: r2(l.credit) });
        totalCN += l.credit;
      }
    }
  }
  totalCN = r2(totalCN);
  if (totalCN > 0) {
    debitRows.push({ particulars: 'DAY C/N', type: 'C/n', amount: totalCN });
  }

  // 9. DAY PURCHASE on Debit side
  if (totalPurc > 0) {
    debitRows.push({ particulars: 'DAY PURCHASE', type: 'Purc', amount: totalPurc });
  }

  // Consolidate CASH, Bank/PhonePe/UPI, Cash Discount, Freight, Other Charges, Old Gold & Silver, and Round Off.
  const ALWAYS_GROUP = new Set(['CASH', 'CASH DISCOUNT', 'FREIGHT', 'OTHER CHARGES', 'OLD GOLD & SILVER', 'ROUND OFF']);
  const groupRows = (list: TSideRow[]) => {
    const map = new Map<string, TSideRow>();
    const res: TSideRow[] = [];
    for (const r of list) {
      const up = r.particulars.toUpperCase();
      const key = `${up}//${r.type.toUpperCase()}`;
      if ((ALWAYS_GROUP.has(up) || cashLedgers.has(up) || bankLedgers.has(up)) && map.has(key)) {
        const item = map.get(key)!;
        item.amount = r2(item.amount + r.amount);
      } else {
        const copy = { ...r };
        res.push(copy);
        map.set(key, copy);
      }
    }
    return res;
  };

  const finalCredit = groupRows(creditRows);
  const finalDebit = groupRows(debitRows);

  const totalCredit = r2(finalCredit.reduce((s, r) => s + r.amount, 0));
  const totalDebit = r2(finalDebit.reduce((s, r) => s + r.amount, 0));

  return {
    credit: finalCredit,
    debit: finalDebit,
    totalCredit,
    totalDebit,
    total: totalCredit,
    summary: {
      totalSaleNet,
      totalSaleGross: totalSale,
      cashSale,
      bankSale,
      creditSale,
      cashInTotal,
      bankInTotal,
      cashOutTotal,
      bankOutTotal,
      cashDiscountGiven,
      cashDiscountReceived,
      bankModes: [...bankMap.values()].sort((a, b) => (b.received + b.paid) - (a.received + a.paid)),
    },
  };
}

app.get('/api/reports/day-book', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  const ledger = Number(req.query.ledger) || 0;
  return [...bookBills(from, to, '', ledger), ...bookVouchers(from, to, ledger)].sort(byDate);
}));
app.get('/api/reports/day-book-tformat', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  const ledger = Number(req.query.ledger) || 0;
  return buildDayBookTFormat(from, to, ledger);
}));
// Sale Book: MARG "SALE AS ON" screen across all companies.
// Supports Bill Type (ALL / CASH / CREDIT / COUNTER_SALE / SALE_CHALLAN / SALE_RETURN),
// Bill No., Selected Ledger, and optional Min/Max Amount filters.
app.get('/api/reports/sale-book', h((req) => {
  const { from, to, billType = 'ALL', billNo = '', minAmt = '', maxAmt = '' } = req.query as Record<string, string>;
  const ledger = Number(req.query.ledger) || 0;
  const bt = String(billType || 'ALL').toUpperCase();
  const typeClause =
    bt === 'COUNTER_SALE' ? "AND b.type='COUNTER_SALE'"
      : bt === 'SALE_CHALLAN' ? "AND b.type='SALE_CHALLAN'"
        : bt === 'SALE_RETURN' ? "AND b.type='SALE_RETURN'"
          : "AND b.type IN ('SALE','COUNTER_SALE')";
  const rows = db.prepare(`SELECT b.id, b.type, b.date, b.no, b.net, b.mode, b.narration,
      b.walkin_name, b.walkin_mobile, b.walkin_address, b.created_at,
      b.created_by_name, COALESCE(b.print_count,0) AS print_count, COALESCE(b.modify_count,0) AS modify_count,
      b.party_id, l.name AS party, l.phone AS party_phone, l.address AS party_address, l.details AS party_details,
      g.name AS grp,
      COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id=b.id),0) AS bill_paid,
      COALESCE((SELECT SUM(amount) FROM voucher_adjustments WHERE bill_id=b.id),0) AS vch_paid,
      COALESCE((SELECT SUM(r.net) FROM bills r WHERE r.type='SALE_RETURN' AND r.against_bill_id=b.id),0) AS ret_amt
    FROM bills b
    JOIN ledgers l ON l.id=b.party_id
    JOIN account_groups g ON g.id=l.group_id
    WHERE b.date BETWEEN ? AND ? ${typeClause}
      ${ledger ? 'AND b.party_id=?' : ''}
    ORDER BY b.date, b.id`).all(from, to, ...(ledger ? [ledger] : [])) as any[];

  const paysOf = db.prepare(`SELECT bp.amount, bp.remark, l.name AS ledger, g.name AS grp
    FROM bill_payments bp JOIN ledgers l ON l.id=bp.ledger_id JOIN account_groups g ON g.id=l.group_id
    WHERE bp.bill_id=? ORDER BY bp.id`);
  const adjsOf = db.prepare(`SELECT va.amount, v.no, v.date, v.type
    FROM voucher_adjustments va JOIN vouchers v ON v.id=va.voucher_id
    WHERE va.bill_id=? ORDER BY v.date, v.id`);
  const itemsOf = db.prepare(`SELECT i.name, bi.qty, bi.free
    FROM bill_items bi JOIN items i ON i.id=bi.item_id
    WHERE bi.bill_id=? ORDER BY bi.id`);

  const qNo = String(billNo || '').trim().toUpperCase();
  const minN = minAmt !== '' ? Number(minAmt) : null;
  const maxN = maxAmt !== '' ? Number(maxAmt) : null;

  const out = rows.map((b) => {
    let det: Record<string, any> = {};
    try { det = JSON.parse(String(b.party_details || '{}')); } catch { /* ignore */ }
    const pays = paysOf.all(b.id) as { amount: number; remark: string; ledger: string; grp: string }[];
    const adjs = adjsOf.all(b.id) as { amount: number; no: string; date: string; type: string }[];
    const items = itemsOf.all(b.id) as { name: string; qty: number; free: number }[];
    const net = r2(num(b.net));
    const isCashMode = b.mode === 'CASH' || b.type === 'COUNTER_SALE' || b.grp === 'Cash-in-hand';
    const paidFromRows = r2(pays.reduce((s, p) => s + num(p.amount), 0));
    const cashPayAmt = r2(pays.filter((p) => p.grp === 'Cash-in-hand').reduce((s, p) => s + num(p.amount), 0));
    const bankPayAmt = r2(pays.filter((p) => p.grp !== 'Cash-in-hand').reduce((s, p) => s + num(p.amount), 0));
    const received = r2(num(b.bill_paid) + num(b.vch_paid) + num(b.ret_amt));
    const effectiveCash = pays.length ? cashPayAmt : (isCashMode ? net : 0);
    const effectiveCredit = r2(Math.max(0, net - paidFromRows - num(b.vch_paid) - num(b.ret_amt)));
    const creditSplit = pays.length ? r2(bankPayAmt + effectiveCredit) : (isCashMode ? 0 : net);
    const displayType = (isCashMode && creditSplit <= 0.005) ? 'CASH' : 'CREDIT';

    const adjRows: { label: string; date: string; amount: number }[] = [];
    if (pays.length) {
      for (const p of pays) {
        adjRows.push({ label: `${p.ledger.toUpperCase()} (${b.no})`, date: b.date, amount: r2(num(p.amount)) });
      }
    }
    for (const a of adjs) {
      adjRows.push({ label: `${a.type} ${a.no}`, date: a.date, amount: r2(num(a.amount)) });
    }
    if (!adjRows.length) {
      adjRows.push({ label: `New ${b.no}`, date: b.date, amount: net });
    }

    return {
      source: 'BILL' as const,
      source_id: b.id,
      vtype: b.type,
      type: BOOK_TYPE[b.type] ?? b.type,
      date: b.date,
      no: b.no,
      party_id: b.party_id,
      party: b.party,
      walkin_name: b.walkin_name || '',
      walkin_mobile: b.walkin_mobile || '',
      walkin_address: b.walkin_address || '',
      party_phone: b.party_phone || '',
      party_address: b.party_address || '',
      dl_no: String(det.dl_no || det.dl || ''),
      st_no: String(det.gstin || det.st_no || det.vat_no || ''),
      remark: b.no,
      narration: b.narration || '',
      mode: displayType,
      grp: b.grp,
      net,
      received,
      cash_amt: effectiveCash,
      credit_amt: creditSplit,
      print_count: Number(b.print_count || 0),
      modify_count: Number(b.modify_count || 0),
      created_at: b.created_at || '',
      created_by_name: b.created_by_name || '',
      item_count: items.length,
      items: items.map((x) => ({ name: String(x.name || '').toUpperCase(), qty: num(x.qty), free: num(x.free) })),
      adjustments: adjRows,
      debit: BILL_DEBIT.has(b.type) ? net : 0,
      credit: BILL_DEBIT.has(b.type) ? 0 : net,
    };
  });

  return out.filter((r) => {
    if (qNo && !String(r.no || '').toUpperCase().includes(qNo)) return false;
    if (bt === 'CASH' && r.mode !== 'CASH' && r.cash_amt <= 0.005) return false;
    if (bt === 'CREDIT' && r.mode !== 'CREDIT' && r.credit_amt <= 0.005) return false;
    if (minN !== null && !Number.isNaN(minN) && r.net < minN) return false;
    if (maxN !== null && !Number.isNaN(maxN) && r.net > maxN) return false;
    return true;
  });
}));
// ---------------------------------------------------------------- SuperAdmin Ledger Approvals
const APPROVAL_ORDER: Record<string, number> = {
  'Pending Approval': 0,
  'Changes Requested': 1,
  Inactive: 2,
  Blocked: 3,
  Rejected: 4,
  Active: 5,
};

app.get('/api/admin/ledger-approvals', h((req) => {
  const statusFilter = String(req.query.status || 'ALL');
  const companies = sysDb.prepare('SELECT * FROM companies ORDER BY id').all() as unknown as import('./db.ts').CompanyRow[];
  const out: any[] = [];
  for (const co of companies) {
    const d = companyDb(co);
    const rows = d.prepare(`
      SELECT l.id, l.name, l.phone, l.opening, l.opening_type, l.credit_limit, l.account_no,
             l.ledger_code, l.unique_ledger_code, l.approval_status, l.created_by_name, l.created_at, l.approval_remarks,
             g.name AS group_name,
             (CASE WHEN l.opening_type='Dr' THEN l.opening ELSE -l.opening END)
               + COALESCE((SELECT SUM(debit-credit) FROM ledger_entries e WHERE e.ledger_id=l.id),0) AS balance
      FROM ledgers l JOIN account_groups g ON g.id=l.group_id
      WHERE l.is_system = 0
      ORDER BY l.id DESC
    `).all() as any[];
    for (const r of rows) {
      const st = r.approval_status || 'Active';
      if (statusFilter !== 'ALL' && st !== statusFilter) continue;
      out.push({
        ...r,
        approval_status: st,
        company_id: co.id,
        company_name: companyLabel(co),
        company_code: co.company_code ?? '',
        outstanding: r2(num(r.balance)),
      });
    }
  }
  out.sort((a, b) => (APPROVAL_ORDER[a.approval_status] ?? 9) - (APPROVAL_ORDER[b.approval_status] ?? 9) || b.id - a.id);
  return out;
}));

app.get('/api/admin/ledger-approvals/:companyId/:id/history', h((req) => {
  const co = companyRow(req.params.companyId);
  if (!co) throw new Error('Company not found');
  const d = companyDb(co);
  return d.prepare('SELECT * FROM ledger_approval_history WHERE ledger_id=? ORDER BY id DESC').all(req.params.id);
}));

app.post('/api/admin/ledger-approvals/:companyId/:id', h((req) => {
  const co = companyRow(req.params.companyId);
  if (!co) throw new Error('Company not found');
  const action = String(req.body?.action || '');
  const remarks = String(req.body?.remarks ?? '').trim();
  const ACTION_STATUS: Record<string, string> = {
    approve: 'Active',
    reject: 'Rejected',
    inactive: 'Inactive',
    block: 'Blocked',
    unblock: 'Active',
    request_changes: 'Changes Requested',
  };
  const newStatus = ACTION_STATUS[action];
  if (!newStatus) throw new Error('Invalid approval action');
  if ((action === 'reject' || action === 'request_changes') && !remarks) {
    throw new Error(action === 'reject' ? 'Rejection reason is required' : 'Change request remarks are required');
  }
  const d = companyDb(co);
  const a = authOf(req);
  d.exec('BEGIN IMMEDIATE');
  try {
    const cur = d.prepare('SELECT id, approval_status FROM ledgers WHERE id=?').get(req.params.id) as { id: number; approval_status: string } | undefined;
    if (!cur) throw new Error('Ledger not found');
    const prev = cur.approval_status || 'Active';
    d.prepare('UPDATE ledgers SET approval_status=?, approval_remarks=? WHERE id=?').run(newStatus, remarks, cur.id);
    d.prepare(`INSERT INTO ledger_approval_history (ledger_id,previous_status,new_status,action_by_id,action_by_name,remarks)
      VALUES (?,?,?,?,?,?)`).run(cur.id, prev, newStatus, a.userId, a.name, remarks || `Marked ${newStatus} by SuperAdmin`);
    d.exec('COMMIT');
    return { ok: true, previous_status: prev, approval_status: newStatus };
  } catch (e) {
    try { d.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}));

// ---------------------------------------------------------------- stock adjustments (Edit Stock + SuperAdmin approval)
function ensureStockAdjTable(d: typeof db) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS stock_adjustments (
      id INTEGER PRIMARY KEY,
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      item_name TEXT NOT NULL DEFAULT '',
      item_code TEXT NOT NULL DEFAULT '',
      old_stock REAL NOT NULL DEFAULT 0,
      adj_qty REAL NOT NULL,
      adj_type TEXT NOT NULL CHECK (adj_type IN ('Increase','Decrease')),
      requested_final_stock REAL NOT NULL DEFAULT 0,
      applied_before_stock REAL,
      applied_final_stock REAL,
      remarks TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Rejected')),
      requested_by_id INTEGER,
      requested_by_name TEXT NOT NULL DEFAULT '',
      requested_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      action_by_id INTEGER,
      action_by_name TEXT NOT NULL DEFAULT '',
      action_at TEXT,
      action_remarks TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS ix_sa_status ON stock_adjustments(status, id DESC);
    CREATE INDEX IF NOT EXISTS ix_sa_item ON stock_adjustments(item_id, id DESC);
  `);
  // EDIT STOCK: the M.R. the adjustment is for (optional).
  for (const sql of ['ALTER TABLE stock_adjustments ADD COLUMN mr_id INTEGER', "ALTER TABLE stock_adjustments ADD COLUMN mr_name TEXT NOT NULL DEFAULT ''"]) {
    try { d.exec(sql); } catch { /* column already there */ }
  }
}

function itemLiveStockOn(d: typeof db, itemId: number): { id: number; name: string; unit: string; pack: string; details: string; opening_stock: number; stock: number } | undefined {
  return d.prepare(`
    SELECT i.id, i.name, i.unit, i.pack, i.details, i.opening_stock,
      i.opening_stock
      + COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
                  WHERE bi.item_id=i.id AND b.type IN (${IN_TYPES})),0)
      - COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
                  WHERE bi.item_id=i.id AND b.type IN (${OUT_TYPES})),0) AS stock
    FROM items i WHERE i.id=?
  `).get(itemId) as { id: number; name: string; unit: string; pack: string; details: string; opening_stock: number; stock: number } | undefined;
}

const SA_ORDER: Record<string, number> = { Pending: 0, Approved: 1, Rejected: 2 };

app.get('/api/stock-adjustments', h((req) => {
  ensureStockAdjTable(db);
  const a = authOf(req);
  const statusFilter = String(req.query.status || 'ALL');
  const co = companyRow(a.companyId ?? 0);
  const coCode = String(co?.company_code || a.companyId || '');
  const canSeeAll = a.isSuper || String(a.role || '').toUpperCase() === 'ADMIN';
  const rows = db.prepare(`
    SELECT sa.*, i.unit, i.pack,
      i.opening_stock
      + COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
                  WHERE bi.item_id=i.id AND b.type IN (${IN_TYPES})),0)
      - COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
                  WHERE bi.item_id=i.id AND b.type IN (${OUT_TYPES})),0) AS current_stock
    FROM stock_adjustments sa
    LEFT JOIN items i ON i.id=sa.item_id
    ${canSeeAll ? '' : 'WHERE sa.requested_by_id=?'}
    ORDER BY sa.id DESC
  `).all(...(canSeeAll ? [] : [a.userId])) as Row[];
  return rows
    .filter((r) => statusFilter === 'ALL' || r.status === statusFilter)
    .map((r) => ({
      ...r,
      request_code: `ADJ-${coCode}-${String(r.id).padStart(4, '0')}`,
      old_stock: r3(num(r.old_stock)),
      adj_qty: r3(num(r.adj_qty)),
      requested_final_stock: r3(num(r.requested_final_stock)),
      current_stock: r3(num(r.current_stock)),
      applied_before_stock: r.applied_before_stock == null ? null : r3(num(r.applied_before_stock)),
      applied_final_stock: r.applied_final_stock == null ? null : r3(num(r.applied_final_stock)),
    }));
}));

app.post('/api/stock-adjustments', h((req) => {
  ensureStockAdjTable(db);
  const a = authOf(req);
  const itemId = Number(req.body?.item_id);
  if (!Number.isInteger(itemId) || itemId <= 0) throw new Error('Select a valid product');
  const rawAdj = Number(req.body?.adj_qty);
  if (!Number.isFinite(rawAdj)) throw new Error('Enter a valid adjustment quantity');
  const adjQty = r3(rawAdj);
  if (Math.abs(adjQty) < 0.0005) throw new Error('Adjustment quantity cannot be 0');
  const remarks = String(req.body?.remarks ?? '').trim();
  if (!remarks) throw new Error('Remarks / reason is required for stock adjustment');

  const it = itemLiveStockOn(db, itemId);
  if (!it) throw new Error('Product not found');
  let det: Record<string, any> = {};
  try { det = JSON.parse(String(it.details || '{}')); } catch { /* ignore */ }
  const allowNegative = String(det.negative || '').toUpperCase() === 'YES';
  const oldStock = r3(num(it.stock));
  const requestedFinal = r3(oldStock + adjQty);
  if (requestedFinal < -0.0005 && !allowNegative) {
    throw new Error(`Cannot reduce stock below 0 (current stock: ${oldStock}, adjustment: ${adjQty})`);
  }
  const adjType = adjQty > 0 ? 'Increase' : 'Decrease';
  const itemCode = String(det.code || det.barcode || '').trim();
  let mrId: number | null = null, mrName = '';
  if (req.body?.mr_id != null && req.body.mr_id !== '') {
    const m = db.prepare('SELECT id, name FROM salesmen WHERE id=?').get(Number(req.body.mr_id)) as { id: number; name: string } | undefined;
    if (!m) throw new Error('Selected M.R. not found');
    mrId = m.id; mrName = m.name;
  }
  const r = db.prepare(`
    INSERT INTO stock_adjustments
      (item_id, item_name, item_code, old_stock, adj_qty, adj_type, requested_final_stock, remarks, status, requested_by_id, requested_by_name, mr_id, mr_name)
    VALUES (?,?,?,?,?,?,?,?,'Pending',?,?,?,?)
  `).run(it.id, it.name, itemCode, oldStock, adjQty, adjType, requestedFinal, remarks, a.userId, a.name, mrId, mrName);
  const co = companyRow(a.companyId ?? 0);
  const coCode = String(co?.company_code || a.companyId || '');
  const id = Number(r.lastInsertRowid);
  return {
    id,
    request_code: `ADJ-${coCode}-${String(id).padStart(4, '0')}`,
    status: 'Pending',
    item_id: it.id,
    item_name: it.name,
    item_code: itemCode,
    old_stock: oldStock,
    adj_qty: adjQty,
    adj_type: adjType,
    requested_final_stock: requestedFinal,
  };
}));

app.get('/api/admin/stock-adjustments', h((req) => {
  const statusFilter = String(req.query.status || 'ALL');
  const companies = sysDb.prepare('SELECT * FROM companies ORDER BY id').all() as unknown as import('./db.ts').CompanyRow[];
  const out: any[] = [];
  for (const co of companies) {
    const d = companyDb(co);
    ensureStockAdjTable(d);
    const coCode = String(co.company_code ?? co.id);
    const rows = d.prepare(`
      SELECT sa.*, i.unit, i.pack,
        i.opening_stock
        + COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
                    WHERE bi.item_id=i.id AND b.type IN (${IN_TYPES})),0)
        - COALESCE((SELECT SUM(bi.qty+bi.free) FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
                    WHERE bi.item_id=i.id AND b.type IN (${OUT_TYPES})),0) AS current_stock
      FROM stock_adjustments sa
      LEFT JOIN items i ON i.id=sa.item_id
      ORDER BY sa.id DESC
    `).all() as Row[];
    for (const r of rows) {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) continue;
      out.push({
        ...r,
        request_code: `ADJ-${coCode}-${String(r.id).padStart(4, '0')}`,
        company_id: co.id,
        company_name: companyLabel(co),
        company_code: co.company_code ?? '',
        old_stock: r3(num(r.old_stock)),
        adj_qty: r3(num(r.adj_qty)),
        requested_final_stock: r3(num(r.requested_final_stock)),
        current_stock: r3(num(r.current_stock)),
        applied_before_stock: r.applied_before_stock == null ? null : r3(num(r.applied_before_stock)),
        applied_final_stock: r.applied_final_stock == null ? null : r3(num(r.applied_final_stock)),
      });
    }
  }
  out.sort((a, b) => (SA_ORDER[a.status] ?? 9) - (SA_ORDER[b.status] ?? 9) || String(b.requested_at || '').localeCompare(String(a.requested_at || '')) || b.id - a.id);
  return out;
}));

app.post('/api/admin/stock-adjustments/:companyId/:id', h((req) => {
  const co = companyRow(req.params.companyId);
  if (!co) throw new Error('Company not found');
  const action = String(req.body?.action || '').toLowerCase();
  if (action !== 'approve' && action !== 'reject') throw new Error('Invalid action — must be approve or reject');
  const remarks = String(req.body?.remarks ?? '').trim();
  if (action === 'reject' && !remarks) throw new Error('Rejection reason is required');

  const d = companyDb(co);
  ensureStockAdjTable(d);
  const a = authOf(req);
  d.exec('BEGIN IMMEDIATE');
  try {
    const sa = d.prepare('SELECT * FROM stock_adjustments WHERE id=?').get(req.params.id) as Row | undefined;
    if (!sa) throw new Error('Stock adjustment request not found');
    if (sa.status !== 'Pending') throw new Error(`Request has already been ${sa.status} and cannot be processed again`);

    if (action === 'reject') {
      d.prepare(`
        UPDATE stock_adjustments
        SET status='Rejected', action_by_id=?, action_by_name=?, action_at=datetime('now','localtime'), action_remarks=?
        WHERE id=? AND status='Pending'
      `).run(a.userId, a.name, remarks, Number(sa.id));
      d.exec('COMMIT');
      return { ok: true, status: 'Rejected' };
    }

    // Approve: compute LIVE stock inside BEGIN IMMEDIATE so concurrent sales/purchases are never overwritten
    const it = itemLiveStockOn(d, Number(sa.item_id));
    if (!it) throw new Error('Product no longer exists');
    let det: Record<string, any> = {};
    try { det = JSON.parse(String(it.details || '{}')); } catch { /* ignore */ }
    const allowNegative = String(det.negative || '').toUpperCase() === 'YES';
    const liveStock = r3(num(it.stock));
    const adjQty = r3(num(sa.adj_qty));
    const finalStock = r3(liveStock + adjQty);
    if (finalStock < -0.0005 && !allowNegative) {
      throw new Error(`Insufficient current stock (${liveStock}) — applying ${adjQty} would make stock negative (${finalStock})`);
    }
    const upd = d.prepare(`
      UPDATE stock_adjustments
      SET status='Approved', applied_before_stock=?, applied_final_stock=?,
          action_by_id=?, action_by_name=?, action_at=datetime('now','localtime'), action_remarks=?
      WHERE id=? AND status='Pending'
    `).run(liveStock, finalStock, a.userId, a.name, remarks || 'Approved by SuperAdmin', Number(sa.id));
    if (!upd.changes) throw new Error('Request was already processed concurrently');

    d.prepare('UPDATE items SET opening_stock = ROUND(opening_stock + ?, 3) WHERE id=?').run(adjQty, it.id);
    d.exec('COMMIT');
    return { ok: true, status: 'Approved', applied_before_stock: liveStock, applied_final_stock: finalStock };
  } catch (e) {
    try { d.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}));

app.get('/api/reports/ledger/:id', h((req) => {
  const rdb = resolveLedgerReadDb(req);
  const { from = '0000-01-01', to = '9999-12-31' } = req.query as Record<string, string>;
  const l = rdb.prepare(`${LEDGER_BAL} WHERE l.id=?`).get(req.params.id) as Row & { opening: number; opening_type: string };
  if (!l) throw new Error('Ledger not found');
  const ctx = activeYearContext(rdb, authOf(req).yearId);
  const effFrom = from > ctx.fyStart ? from : ctx.fyStart;
  const effTo = to < ctx.fyEnd ? to : ctx.fyEnd;
  let base = l.opening_type === 'Dr' ? l.opening : -l.opening;
  if (!ctx.isEarliest && ctx.year) {
    const o = rdb.prepare('SELECT opening, opening_type FROM ledger_year_openings WHERE year_id=? AND ledger_id=?')
      .get(ctx.year.id, req.params.id) as { opening: number; opening_type: string } | undefined;
    base = o ? (o.opening_type === 'Cr' ? -num(o.opening) : num(o.opening)) : 0;
  }
  const prior = rdb.prepare('SELECT COALESCE(SUM(debit-credit),0) AS s FROM ledger_entries WHERE ledger_id=? AND date>=? AND date<?')
    .get(req.params.id, ctx.fyStart, effFrom) as { s: number };
  const rows = rdb.prepare(`SELECT e.*, (SELECT GROUP_CONCAT(l2.name, ', ') FROM ledger_entries e2 JOIN ledgers l2 ON l2.id=e2.ledger_id
      WHERE e2.source=e.source AND e2.source_id=e.source_id AND e2.ledger_id<>e.ledger_id) AS against
    FROM ledger_entries e WHERE ledger_id=? AND date BETWEEN ? AND ? ORDER BY date, id`).all(req.params.id, effFrom, effTo);
  return { ledger: { ...l, opening: Math.abs(base), opening_type: base >= 0 ? 'Dr' : 'Cr' }, opening: r2(base + prior.s), rows };
}));

// LEDGER ACCOUNTS (All Ledgers, Alt+L): every ledger with its opening, debit, credit and
// balance up to a date within the active financial year, plus whether it has unpaid credit sale bills.
const LEDGER_ACCOUNTS_SQL = `SELECT l.id, l.name, l.city, l.address, l.phone, l.gstin, l.state, l.details, l.credit_limit,
    l.company_id, l.ledger_code, l.unique_ledger_code, l.account_no, l.approval_status, l.approval_remarks, g.name AS group_name,
    (CASE WHEN l.opening_type='Dr' THEN l.opening ELSE -l.opening END) AS opening,
    COALESCE((SELECT SUM(debit) FROM ledger_entries e WHERE e.ledger_id=l.id AND e.date>=? AND e.date<=?),0) AS debit,
    COALESCE((SELECT SUM(credit) FROM ledger_entries e WHERE e.ledger_id=l.id AND e.date>=? AND e.date<=?),0) AS credit,
    EXISTS (SELECT 1 FROM bills b WHERE b.party_id=l.id AND b.type='SALE' AND b.mode<>'CASH' AND b.date<=?
      AND b.net - COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id=b.id),0)
                - COALESCE((SELECT SUM(amount) FROM voucher_adjustments WHERE bill_id=b.id),0)
                - COALESCE((SELECT SUM(r.net) FROM bills r WHERE r.type='SALE_RETURN' AND r.against_bill_id=b.id),0) > 0.004) AS has_due
  FROM ledgers l JOIN account_groups g ON g.id=l.group_id
  ORDER BY CASE WHEN g.name IN ('Cash-in-hand','Bank Accounts') THEN 0 ELSE 1 END, l.name`;

app.get('/api/reports/ledger-accounts', h((req) => {
  const reqUpto = String(req.query.upto || '9999-12-31');
  const curId = Number(authOf(req).companyId || 0);
  const curCo = curId ? companyRow(curId) : undefined;
  const curLabel = curCo ? companyLabel(curCo) : '';
  const curShort = curCo ? String(curCo.company_code || curCo.name) : '';
  const curCode = curCo ? String(curCo.company_code || '') : '';

  const mapRows = (targetDb: typeof db, company_id: number, company_name: string, company_short: string, company_code: string, is_readonly: boolean) => {
    const ctx = activeYearContext(targetDb, authOf(req).yearId);
    const oMap = yearOpeningMap(targetDb, ctx);
    const effUpto = reqUpto < ctx.fyEnd ? reqUpto : ctx.fyEnd;
    return (targetDb.prepare(LEDGER_ACCOUNTS_SQL).all(ctx.fyStart, effUpto, ctx.fyStart, effUpto, effUpto) as any[]).map((r) => {
      const opening = ctx.isEarliest ? num(r.opening) : (oMap.get(Number(r.id))?.signed ?? 0);
      const debit = num(r.debit);
      const credit = num(r.credit);
      const balance = r2(opening + debit - credit);
      const show_closing = ctx.hasNext || !ctx.hasPrev || Math.abs(debit) > 0.004 || Math.abs(credit) > 0.004;
      return {
        ...r,
        opening,
        debit,
        credit,
        credit_limit: Number(r.credit_limit || 0),
        balance,
        show_closing,
        has_prev_year: ctx.hasPrev,
        has_next_year: ctx.hasNext,
        has_due: !!r.has_due,
        company_id,
        company_name,
        company_short,
        company_code,
        ledger_code: r.ledger_code ?? '',
        unique_ledger_code: r.unique_ledger_code ?? '',
        is_readonly,
      };
    });
  };

  const ownRows = mapRows(db, curId, curLabel, curShort, curCode, false);
  const includeShared = req.query.include_shared === '1';
  if (!includeShared || !curId) return ownRows;

  const sharedRows: any[] = [];
  for (const srcId of sharedLedgerCompanyIdsForUser(authOf(req).userId, curId)) {
    const srcCo = companyRow(srcId);
    if (!srcCo) continue;
    const srcDb = companyDb(srcCo);
    sharedRows.push(...mapRows(srcDb, Number(srcCo.id), companyLabel(srcCo), String(srcCo.company_code || srcCo.name), String(srcCo.company_code || ''), true));
  }

  return [...ownRows, ...sharedRows].sort((a, b) => {
    const ac = (a.group_name === 'Cash-in-hand' || a.group_name === 'Bank Accounts') ? 0 : 1;
    const bc = (b.group_name === 'Cash-in-hand' || b.group_name === 'Bank Accounts') ? 0 : 1;
    if (ac !== bc) return ac - bc;
    const n = String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });
    if (n !== 0) return n;
    return Number(a.is_readonly) - Number(b.is_readonly);
  });
}));

app.get('/api/reports/cross-company-ledger', h((req) => {
  const name = String(req.query.name ?? '').trim();
  const upto = String(req.query.upto || '9999-12-31');
  if (!name) return { matches: [] };
  const curId = Number(authOf(req).companyId || 0);
  const others = sysDb.prepare('SELECT * FROM companies WHERE id != ? ORDER BY name').all(curId) as unknown as import('./db.ts').CompanyRow[];
  const matches: Array<{
    company_id: number;
    company_name: string;
    company_code: string;
    ledger_name: string;
    approval_status: string;
    outstanding: number;
    unique_ledger_code: string;
  }> = [];
  for (const co of others) {
    const d = companyDb(co);
    const rows = d.prepare(`
      SELECT l.name, l.approval_status, l.unique_ledger_code,
             (CASE WHEN l.opening_type='Dr' THEN l.opening ELSE -l.opening END)
               + COALESCE((SELECT SUM(debit - credit) FROM ledger_entries e WHERE e.ledger_id=l.id AND e.date<=?), 0) AS balance
      FROM ledgers l
      WHERE UPPER(TRIM(l.name)) = UPPER(TRIM(?))
      ORDER BY l.id
      LIMIT 5
    `).all(upto, name) as Array<{ name: string; approval_status?: string; unique_ledger_code?: string; balance: number }>;
    for (const r of rows) {
      matches.push({
        company_id: Number(co.id),
        company_name: companyLabel(co),
        company_code: String(co.company_code || ''),
        ledger_name: String(r.name),
        approval_status: String(r.approval_status || 'Active'),
        outstanding: r2(num(r.balance)),
        unique_ledger_code: String(r.unique_ledger_code || ''),
      });
    }
  }
  return { matches };
}));

app.get('/api/reports/trial-balance', h((req) => {
  const ctx = activeYearContext(db, authOf(req).yearId);
  const oMap = yearOpeningMap(db, ctx);
  const rows = db.prepare(`SELECT l.*, g.name AS group_name,
      (CASE WHEN l.opening_type='Dr' THEN l.opening ELSE -l.opening END) AS base_opening,
      COALESCE((SELECT SUM(debit - credit) FROM ledger_entries e WHERE e.ledger_id=l.id AND e.date>=? AND e.date<=?),0) AS net
    FROM ledgers l JOIN account_groups g ON g.id=l.group_id ORDER BY g.name, l.name`).all(ctx.fyStart, ctx.fyEnd) as any[];
  return rows.map((r) => {
    const op = ctx.isEarliest ? num(r.base_opening) : (oMap.get(Number(r.id))?.signed ?? 0);
    return { ...r, balance: r2(op + num(r.net)) };
  }).filter((r) => Math.abs(r.balance) > 0.004);
}));

app.get('/api/reports/outstanding', h((req) => {
  const group = req.query.kind === 'payable' ? 'Sundry Creditors' : 'Sundry Debtors';
  return db.prepare(`SELECT * FROM (${LEDGER_BAL}) WHERE group_name=? AND ABS(balance) > 0.004 ORDER BY name`).all(group);
}));

app.get('/api/reports/stock', h(() => db.prepare(`SELECT *, stock*purchase_rate AS value FROM (${STOCK_SQL}) ORDER BY name`).all()));
app.get('/api/reports/reorder', h(() => db.prepare(`SELECT * FROM (${STOCK_SQL}) WHERE stock <= min_stock ORDER BY name`).all()));

app.get('/api/reports/daybook', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  return db.prepare(`SELECT e.date, e.vtype, e.vno, l.name AS ledger, e.debit, e.credit, e.narration
    FROM ledger_entries e JOIN ledgers l ON l.id=e.ledger_id WHERE e.date BETWEEN ? AND ? ORDER BY e.date, e.source, e.source_id, e.id`).all(from, to);
}));

app.get('/api/reports/gross-profit', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  return db.prepare(`SELECT b.id, b.date, b.no, l.name AS party, SUM(bi.taxable) AS sale, SUM(bi.qty*i.purchase_rate) AS cost,
      SUM(bi.taxable) - SUM(bi.qty*i.purchase_rate) AS profit
    FROM bills b JOIN bill_items bi ON bi.bill_id=b.id JOIN items i ON i.id=bi.item_id JOIN ledgers l ON l.id=b.party_id
    WHERE b.type IN ('SALE','COUNTER_SALE') AND b.date BETWEEN ? AND ? GROUP BY b.id ORDER BY b.date, b.id`).all(from, to);
}));

app.get('/api/reports/mis', h((req) => {
  const todayStr = new Date().toISOString().slice(0, 10);
  const { from = todayStr, to = todayStr } = req.query as Record<string, string>;
  const sum = (types: string) => (db.prepare(`SELECT COALESCE(SUM(net),0) AS s, COUNT(*) AS c FROM bills WHERE type IN (${types}) AND date BETWEEN ? AND ?`).get(from, to)) as { s: number; c: number };
  const vsum = (type: string) => (db.prepare(`SELECT COALESCE(SUM(vl.debit),0) AS s, COUNT(DISTINCT v.id) AS c FROM vouchers v JOIN voucher_lines vl ON vl.voucher_id=v.id
    WHERE v.type=? AND v.date BETWEEN ? AND ?`).get(type, from, to)) as { s: number; c: number };
  const cash = db.prepare(`${LEDGER_BAL} WHERE l.name=?`).get(SYS.CASH) as { balance: number } | undefined;
  const bank = db.prepare(`SELECT COALESCE(SUM(balance),0) AS s FROM (${LEDGER_BAL}) WHERE group_name='Bank Accounts'`).get() as { s: number };
  const recv = db.prepare(`SELECT COALESCE(SUM(balance),0) AS s FROM (${LEDGER_BAL}) WHERE group_name='Sundry Debtors'`).get() as { s: number };
  const pay = db.prepare(`SELECT COALESCE(SUM(balance),0) AS s FROM (${LEDGER_BAL}) WHERE group_name='Sundry Creditors'`).get() as { s: number };
  const gp = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.taxable ELSE bi.taxable END), 0) AS saleTaxable,
      COALESCE(SUM(CASE WHEN b.type='SALE_RETURN' THEN -(bi.qty * i.purchase_rate) ELSE bi.qty * i.purchase_rate END), 0) AS saleCost
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id JOIN items i ON i.id=bi.item_id
    WHERE b.type IN ('SALE','COUNTER_SALE','SALE_RETURN') AND b.date BETWEEN ? AND ?`).get(from, to) as { saleTaxable: number; saleCost: number };
  return {
    from, to,
    sales: sum(`'SALE','COUNTER_SALE'`), purchase: sum(`'PURCHASE'`),
    saleReturn: sum(`'SALE_RETURN'`), purchaseReturn: sum(`'PURCHASE_RETURN'`),
    receipt: vsum('RECEIPT'), payment: vsum('PAYMENT'),
    cash: cash ? cash.balance : 0, bank: bank ? bank.s : 0,
    receivable: recv ? recv.s : 0, payable: pay ? -pay.s : 0,
    profit: {
      sales: r2(gp.saleTaxable),
      cost: r2(gp.saleCost),
      gp: r2(gp.saleTaxable - gp.saleCost),
      margin: gp.saleTaxable > 0 ? r2(((gp.saleTaxable - gp.saleCost) / gp.saleTaxable) * 100) : 0,
    },
  };
}));

// ---------------------------------------------------------------- stock / daily / GST reports
app.get('/api/reports/stock-value', h(() => {
  const opening = db.prepare('SELECT COALESCE(SUM(opening_stock*purchase_rate),0) AS v FROM items').get() as { v: number };
  const closing = db.prepare(`SELECT COALESCE(SUM(MAX(stock,0)*purchase_rate),0) AS v FROM (${STOCK_SQL})`).get() as { v: number };
  return { opening: r2(opening.v), closing: r2(closing.v) };
}));
app.get('/api/reports/batch-stock', h(() => db.prepare(`SELECT * FROM (${BATCH_STOCK}) bs ORDER BY bs.item_name COLLATE NOCASE, bs.expiry, bs.batch`).all()));

app.get('/api/reports/mode-of-payment', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  const modes = db.prepare(`SELECT l.name AS mode, COUNT(DISTINCT b.id) AS bills, SUM(bp.amount) AS amount
    FROM bill_payments bp JOIN bills b ON b.id=bp.bill_id JOIN ledgers l ON l.id=bp.ledger_id
    WHERE b.date BETWEEN ? AND ? GROUP BY l.id ORDER BY l.name`).all(from, to) as { mode: string; bills: number; amount: number }[];
  // Whatever wasn't collected on the bill stays on the party's account.
  const credit = db.prepare(`SELECT COUNT(*) AS bills, COALESCE(SUM(b.net - COALESCE(p.paid,0)),0) AS amount
    FROM bills b LEFT JOIN (SELECT bill_id, SUM(amount) AS paid FROM bill_payments GROUP BY bill_id) p ON p.bill_id=b.id
    WHERE b.type IN ('SALE','COUNTER_SALE') AND b.date BETWEEN ? AND ? AND b.net - COALESCE(p.paid,0) > 0.004`).get(from, to) as { bills: number; amount: number };
  return credit.amount ? [...modes, { mode: 'CREDIT (Pending on party)', bills: credit.bills, amount: r2(credit.amount) }] : modes;
}));

app.get('/api/reports/item-sale', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  const itemId = Number(req.query.item_id) || 0;
  const company = req.query.company ? String(req.query.company).trim() : '';
  const partyId = Number(req.query.party_id) || 0;

  const conds: string[] = [];
  const args: SQLInputValue[] = [from, to];
  if (itemId) { conds.push('i.id = ?'); args.push(itemId); }
  if (company) { conds.push('UPPER(i.company) = UPPER(?)'); args.push(company); }
  if (partyId) { conds.push('b.party_id = ?'); args.push(partyId); }
  const extraWhere = conds.length ? 'AND ' + conds.join(' AND ') : '';

  return db.prepare(`SELECT i.id AS item_id, i.name, i.pack, i.company,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -(bi.qty+bi.free) ELSE bi.qty+bi.free END) AS qty,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.taxable ELSE bi.taxable END) AS taxable,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.tax ELSE bi.tax END) AS tax,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.qty ELSE bi.qty END * i.purchase_rate) AS cost
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id JOIN items i ON i.id=bi.item_id
    WHERE b.type IN ('SALE','COUNTER_SALE','SALE_RETURN') AND b.date BETWEEN ? AND ?
    ${extraWhere}
    GROUP BY i.id ORDER BY taxable DESC`).all(...args)
    .map((r: any) => ({ ...r, qty: r2(r.qty), taxable: r2(r.taxable), tax: r2(r.tax), cost: r.cost != null ? r2(r.cost) : null }));
}));

app.get('/api/reports/item-sale-detail', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  const itemId = Number(req.query.item_id) || 0;
  const itemName = req.query.name ? String(req.query.name).trim() : '';
  const company = req.query.company ? String(req.query.company).trim() : '';
  const partyId = Number(req.query.party_id) || 0;

  const conds: string[] = [];
  const args: SQLInputValue[] = [from, to];
  if (itemId) { conds.push('i.id = ?'); args.push(itemId); }
  else if (itemName) { conds.push('UPPER(i.name) = UPPER(?)'); args.push(itemName); }
  if (company) { conds.push('UPPER(i.company) = UPPER(?)'); args.push(company); }
  if (partyId) { conds.push('b.party_id = ?'); args.push(partyId); }
  const extraWhere = conds.length ? 'AND ' + conds.join(' AND ') : '';

  const item = itemId ? db.prepare('SELECT id, name, pack, company, hsn, purchase_rate, mrp, sale_rate FROM items WHERE id = ?').get(itemId)
             : itemName ? db.prepare('SELECT id, name, pack, company, hsn, purchase_rate, mrp, sale_rate FROM items WHERE UPPER(name) = UPPER(?) LIMIT 1').get(itemName)
             : null;

  const rows = db.prepare(`SELECT b.id AS bill_id, b.date, b.type, b.no, b.party_id,
      CASE WHEN b.walkin_name IS NOT NULL AND TRIM(b.walkin_name) <> '' THEN b.walkin_name ELSE l.name END AS party,
      i.id AS item_id, i.name AS item_name, i.pack, i.company,
      COALESCE(bi.batch, '') AS batch, COALESCE(bi.expiry, '') AS expiry,
      CASE WHEN b.type='SALE_RETURN' THEN -(bi.qty) ELSE bi.qty END AS qty,
      CASE WHEN b.type='SALE_RETURN' THEN -(bi.free) ELSE bi.free END AS free,
      bi.rate, bi.disc_pct,
      CASE WHEN b.type='SALE_RETURN' THEN -bi.taxable ELSE bi.taxable END AS taxable,
      CASE WHEN b.type='SALE_RETURN' THEN -bi.tax ELSE bi.tax END AS tax,
      CASE WHEN b.type='SALE_RETURN' THEN -bi.amount ELSE bi.amount END AS amount
    FROM bill_items bi
    JOIN bills b ON b.id = bi.bill_id
    JOIN items i ON i.id = bi.item_id
    JOIN ledgers l ON l.id = b.party_id
    WHERE b.type IN ('SALE','COUNTER_SALE','SALE_RETURN') AND b.date BETWEEN ? AND ?
    ${extraWhere}
    ORDER BY b.date DESC, b.id DESC`).all(...args)
    .map((r: any) => ({ ...r, qty: r2(r.qty), free: r2(r.free), rate: r2(r.rate), taxable: r2(r.taxable), tax: r2(r.tax), amount: r2(r.amount) }));

  return { item, rows };
}));

app.get('/api/reports/party-sale-detail', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  const partyId = Number(req.query.party_id) || 0;
  if (!partyId) throw new Error('Party ID is required');

  const party = db.prepare(`${LEDGER_BAL} WHERE l.id = ?`).get(partyId);
  const bills = db.prepare(`SELECT b.id AS bill_id, b.date, b.type, b.no, b.mode, b.gross, b.discount, b.taxable, b.tax, b.round_off, b.net,
      (SELECT GROUP_CONCAT(i.name || ' (' || bi.qty || ')', ', ')
       FROM bill_items bi JOIN items i ON i.id=bi.item_id WHERE bi.bill_id=b.id) AS items_summary
    FROM bills b
    WHERE b.type IN ('SALE','COUNTER_SALE','SALE_RETURN') AND b.party_id = ? AND b.date BETWEEN ? AND ?
    ORDER BY b.date DESC, b.id DESC`).all(partyId, from, to)
    .map((r: any) => ({
      ...r,
      gross: r2(r.gross),
      discount: r2(r.discount),
      taxable: r2(r.taxable),
      tax: r2(r.tax),
      round_off: r2(r.round_off),
      net: r2(r.net)
    }));
  return { party, bills };
}));

app.get('/api/companies-list', h(() => {
  return db.prepare(`SELECT DISTINCT TRIM(company) AS company FROM items WHERE company IS NOT NULL AND TRIM(company) <> '' ORDER BY company COLLATE NOCASE`).all();
}));

// Sale / purchase summaries grouped by party, company, item, M.R., HSN, GST %, day or month
// (Marg's Party / Company / M.R. / Day / Month Wise Summary and G.P. summaries). Returns
// net of returns; `pivot=month` adds the month so the client can lay months out as columns.
const SUMMARY_KEYS: Record<string, string> = {
  party: 'l.name', company: "COALESCE(NULLIF(i.company,''),'(No Company)')", item: "i.name || CASE WHEN i.pack<>'' THEN ' ' || i.pack ELSE '' END",
  mr: "COALESCE(s.name,'(No M.R.)')", hsn: "COALESCE(NULLIF(i.hsn,''),'(No HSN)')", gst: "printf('GST %g%%', bi.gst_rate)",
  day: 'b.date', month: 'substr(b.date,1,7)',
};
app.get('/api/reports/summary', h((req) => {
  const { from, to, side, by, pivot } = req.query as Record<string, string>;
  const key = SUMMARY_KEYS[by];
  if (!key) throw new Error('Unknown summary');
  const [types, ret] = side === 'PURCHASE' ? [`'PURCHASE'`, 'PURCHASE_RETURN'] : [`'SALE','COUNTER_SALE'`, 'SALE_RETURN'];
  const sg = `(CASE WHEN b.type='${ret}' THEN -1 ELSE 1 END)`;
  const pivotCol = pivot === 'month' ? 'substr(b.date,1,7)'
                 : pivot === 'week' ? "strftime('%Y-W%W', b.date)"
                 : pivot === 'day' ? 'b.date'
                 : "''";

  const conds: string[] = [];
  const args: SQLInputValue[] = [from, to];
  if (req.query.company) {
    conds.push('UPPER(i.company) = UPPER(?)');
    args.push(String(req.query.company).trim());
  }
  if (req.query.party_id) {
    conds.push('b.party_id = ?');
    args.push(Number(req.query.party_id));
  }
  const extraWhere = conds.length ? 'AND ' + conds.join(' AND ') : '';
  const idSelect = by === 'party' ? 'l.id AS id, l.city,' : by === 'mr' ? 'COALESCE(s.id, 0) AS id,' : by === 'item' ? 'i.id AS id, i.pack, i.company,' : '';

  return db.prepare(`SELECT ${idSelect} ${key} AS name, ${pivotCol} AS month, ${pivotCol} AS period_key,
      COUNT(DISTINCT CASE WHEN b.type<>'${ret}' THEN b.id END) AS bills,
      COUNT(DISTINCT CASE WHEN b.type='${ret}' THEN b.id END) AS returns,
      SUM(${sg}*(bi.qty+bi.free)) AS qty, SUM(${sg}*bi.taxable) AS taxable, SUM(${sg}*bi.tax) AS tax,
      SUM(${sg}*bi.amount) AS amount, SUM(${sg}*bi.qty*i.purchase_rate) AS cost
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id JOIN items i ON i.id=bi.item_id JOIN ledgers l ON l.id=b.party_id
    LEFT JOIN salesmen s ON s.id=b.mr_id
    WHERE b.type IN (${types},'${ret}') AND b.date BETWEEN ? AND ?
    ${extraWhere}
    GROUP BY 1, 2 ORDER BY ${by === 'day' || by === 'month' || pivot === 'day' || pivot === 'week' || pivot === 'month' ? '2, 1' : 'amount DESC'}`).all(...args)
    .map((r: any) => ({ ...r, qty: r2(r.qty), taxable: r2(r.taxable), tax: r2(r.tax), amount: r2(r.amount), cost: r2(r.cost) }));
}));

// M.R. Wise Sale Analysis: Summary (by Salesman) and Detailed (M.R. + All Items)
app.get('/api/reports/mr-sale', h((req) => {
  const todayStr = new Date().toISOString().slice(0, 10);
  const from = String(req.query.from || todayStr);
  const to = String(req.query.to || todayStr);
  const mode = String(req.query.mode || 'summary');
  const mrId = req.query.mr_id != null && req.query.mr_id !== '' && req.query.mr_id !== 'all' ? Number(req.query.mr_id) : null;

  const mrCond = mrId != null
    ? mrId === 0
      ? ` AND (COALESCE(b.mr_id, s.id, CAST(json_extract(l.details, '$.mr_id') AS INTEGER)) IS NULL OR COALESCE(b.mr_id, s.id, CAST(json_extract(l.details, '$.mr_id') AS INTEGER)) = 0)`
      : ` AND (COALESCE(b.mr_id, s.id, CAST(json_extract(l.details, '$.mr_id') AS INTEGER)) = ${mrId})`
    : '';

  if (mode === 'items') {
    const sql = `
      SELECT
        COALESCE(s.id, 0) AS mr_id,
        COALESCE(s.name, NULLIF(json_extract(l.details, '$.mr_name'), ''), '(No M.R. / Direct)') AS mr_name,
        COALESCE(s.area, '') AS mr_area,
        i.id AS item_id,
        i.name AS item_name,
        COALESCE(i.pack, '') AS pack,
        COALESCE(i.company, '') AS company,
        COALESCE(bi.batch, '') AS batch,
        COALESCE(bi.expiry, '') AS expiry,
        COUNT(DISTINCT b.id) AS bills_count,
        SUM(CASE WHEN b.type='SALE_RETURN' THEN -(bi.qty) ELSE bi.qty END) AS qty,
        SUM(CASE WHEN b.type='SALE_RETURN' THEN -(bi.free) ELSE bi.free END) AS free_qty,
        AVG(bi.rate) AS rate,
        SUM(CASE WHEN b.type='SALE_RETURN' THEN -(bi.qty * bi.rate) ELSE bi.qty * bi.rate END) AS gross_amt,
        SUM(CASE WHEN b.type='SALE_RETURN' THEN -((bi.qty * bi.rate) - bi.taxable) ELSE ((bi.qty * bi.rate) - bi.taxable) END) AS disc_amt,
        SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.taxable ELSE bi.taxable END) AS taxable,
        SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.tax ELSE bi.tax END) AS tax,
        SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.amount ELSE bi.amount END) AS net_amt
      FROM bill_items bi
      JOIN bills b ON b.id = bi.bill_id
      JOIN items i ON i.id = bi.item_id
      JOIN ledgers l ON l.id = b.party_id
      LEFT JOIN salesmen s ON s.id = COALESCE(b.mr_id, CAST(json_extract(l.details, '$.mr_id') AS INTEGER))
      WHERE b.type IN ('SALE','COUNTER_SALE','SALE_RETURN')
        AND b.date BETWEEN ? AND ?
        ${mrCond}
      GROUP BY 1, 2, 3, i.id, bi.batch
      ORDER BY mr_name ASC, i.name ASC, bi.batch ASC
    `;
    return db.prepare(sql).all(from, to).map((r: any) => ({
      ...r,
      qty: r2(r.qty),
      free_qty: r2(r.free_qty),
      rate: r2(r.rate),
      gross_amt: r2(r.gross_amt),
      disc_amt: r2(r.disc_amt),
      taxable: r2(r.taxable),
      tax: r2(r.tax),
      net_amt: r2(r.net_amt),
    }));
  }

  const sql = `
    SELECT
      COALESCE(s.id, 0) AS mr_id,
      COALESCE(s.name, NULLIF(json_extract(l.details, '$.mr_name'), ''), '(No M.R. / Direct)') AS mr_name,
      COALESCE(s.area, '') AS mr_area,
      COUNT(DISTINCT CASE WHEN b.type IN ('SALE','COUNTER_SALE') THEN b.id END) AS sale_bills,
      COUNT(DISTINCT CASE WHEN b.type = 'SALE_RETURN' THEN b.id END) AS return_bills,
      COUNT(DISTINCT b.id) AS total_bills,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -(bi.qty) ELSE bi.qty END) AS qty,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -(bi.free) ELSE bi.free END) AS free_qty,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -(bi.qty * bi.rate) ELSE bi.qty * bi.rate END) AS gross_amt,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -((bi.qty * bi.rate) - bi.taxable) ELSE ((bi.qty * bi.rate) - bi.taxable) END) AS disc_amt,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.taxable ELSE bi.taxable END) AS taxable,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.tax ELSE bi.tax END) AS tax,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN 0 ELSE bi.amount END) AS sale_amt,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN bi.amount ELSE 0 END) AS return_amt,
      SUM(CASE WHEN b.type='SALE_RETURN' THEN -bi.amount ELSE bi.amount END) AS net_amt
    FROM bill_items bi
    JOIN bills b ON b.id = bi.bill_id
    JOIN ledgers l ON l.id = b.party_id
    LEFT JOIN salesmen s ON s.id = COALESCE(b.mr_id, CAST(json_extract(l.details, '$.mr_id') AS INTEGER))
    WHERE b.type IN ('SALE','COUNTER_SALE','SALE_RETURN')
      AND b.date BETWEEN ? AND ?
      ${mrCond}
    GROUP BY 1, 2, 3
    ORDER BY net_amt DESC, mr_name ASC
  `;
  return db.prepare(sql).all(from, to).map((r: any) => ({
    ...r,
    qty: r2(r.qty),
    free_qty: r2(r.free_qty),
    gross_amt: r2(r.gross_amt),
    disc_amt: r2(r.disc_amt),
    taxable: r2(r.taxable),
    tax: r2(r.tax),
    sale_amt: r2(r.sale_amt),
    return_amt: r2(r.return_amt),
    net_amt: r2(r.net_amt),
  }));
}));


// Outstanding ageing: each party's unpaid credit sale bills split into age slabs (days since bill date).
app.get('/api/reports/ageing', h((req) => {
  const upto = String(req.query.upto || new Date().toISOString().slice(0, 10));
  const due = db.prepare(`SELECT l.id, l.name, l.city, l.phone, b.date,
      b.net - COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id=b.id),0)
            - COALESCE((SELECT SUM(amount) FROM voucher_adjustments WHERE bill_id=b.id),0)
            - COALESCE((SELECT SUM(r.net) FROM bills r WHERE r.type='SALE_RETURN' AND r.against_bill_id=b.id),0) AS due
    FROM bills b JOIN ledgers l ON l.id=b.party_id
    WHERE b.type='SALE' AND b.mode<>'CASH' AND b.date<=?`).all(upto) as { id: number; name: string; city: string; phone: string; date: string; due: number }[];
  const SLABS = [30, 60, 90, 180];
  const by = new Map<number, Row>();
  for (const d of due) {
    if (d.due <= 0.004) continue;
    const days = Math.round((Date.parse(upto) - Date.parse(d.date)) / 864e5);
    const slab = SLABS.findIndex((s) => days <= s);
    const p = by.get(d.id) ?? { id: d.id, name: d.name, city: d.city, phone: d.phone, bills: 0, s0: 0, s1: 0, s2: 0, s3: 0, s4: 0, total: 0 };
    p[`s${slab < 0 ? 4 : slab}`] = r2(Number(p[`s${slab < 0 ? 4 : slab}`]) + d.due);
    p.total = r2(Number(p.total) + d.due);
    p.bills = Number(p.bills) + 1;
    by.set(d.id, p);
  }
  return [...by.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
}));

app.get('/api/reports/gstr3b', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  const querySummary = (types: string) => {
    const r = db.prepare(`SELECT
      COALESCE(SUM(taxable),0) AS taxable,
      COALESCE(SUM(tax),0) AS tax,
      COALESCE(SUM(CASE WHEN sale_type='CENTRAL' THEN tax ELSE 0 END),0) AS igst,
      COALESCE(SUM(CASE WHEN sale_type!='CENTRAL' THEN tax/2.0 ELSE 0 END),0) AS cgst,
      COALESCE(SUM(CASE WHEN sale_type!='CENTRAL' THEN tax/2.0 ELSE 0 END),0) AS sgst,
      COUNT(*) AS bills
      FROM bills WHERE type IN (${types}) AND date BETWEEN ? AND ?`).get(from, to) as any;
    return {
      taxable: r2(r.taxable), tax: r2(r.tax), igst: r2(r.igst),
      cgst: r2(r.cgst), sgst: r2(r.sgst), bills: Number(r.bills || 0)
    };
  };
  const sales = querySummary(`'SALE','COUNTER_SALE'`), saleRet = querySummary(`'SALE_RETURN'`);
  const purch = querySummary(`'PURCHASE'`), purRet = querySummary(`'PURCHASE_RETURN'`);
  const outward = {
    taxable: r2(sales.taxable - saleRet.taxable),
    tax: r2(sales.tax - saleRet.tax),
    igst: r2(sales.igst - saleRet.igst),
    cgst: r2(sales.cgst - saleRet.cgst),
    sgst: r2(sales.sgst - saleRet.sgst),
    bills: sales.bills,
    returns: saleRet.bills
  };
  const inward = {
    taxable: r2(purch.taxable - purRet.taxable),
    tax: r2(purch.tax - purRet.tax),
    igst: r2(purch.igst - purRet.igst),
    cgst: r2(purch.cgst - purRet.cgst),
    sgst: r2(purch.sgst - purRet.sgst),
    bills: purch.bills,
    returns: purRet.bills
  };
  return {
    outward,
    inward,
    payable: r2(outward.tax - inward.tax),
    igstPayable: r2(outward.igst - inward.igst),
    cgstPayable: r2(outward.cgst - inward.cgst),
    sgstPayable: r2(outward.sgst - inward.sgst),
  };
}));

app.get('/api/reports/gstr1', h((req) => {
  const { from, to } = req.query as Record<string, string>;
  const b2b = db.prepare(`SELECT b.id, b.no, b.date, l.name AS party, COALESCE(NULLIF(b.walkin_gstin,''), l.gstin) AS gstin,
    b.sale_type, b.taxable, b.tax, b.net,
    (CASE WHEN b.sale_type='CENTRAL' THEN b.tax ELSE 0 END) AS igst,
    (CASE WHEN b.sale_type!='CENTRAL' THEN b.tax/2.0 ELSE 0 END) AS cgst,
    (CASE WHEN b.sale_type!='CENTRAL' THEN b.tax/2.0 ELSE 0 END) AS sgst
    FROM bills b JOIN ledgers l ON l.id=b.party_id
    WHERE b.type IN ('SALE','COUNTER_SALE') AND b.date BETWEEN ? AND ?
    AND (l.gstin <> '' OR b.walkin_gstin <> '')
    ORDER BY b.date, b.no`).all(from, to) as any[];

  const b2c = db.prepare(`SELECT b.id, b.no, b.date, COALESCE(NULLIF(b.walkin_name,''), l.name) AS party,
    b.sale_type, b.taxable, b.tax, b.net,
    (CASE WHEN b.sale_type='CENTRAL' THEN b.tax ELSE 0 END) AS igst,
    (CASE WHEN b.sale_type!='CENTRAL' THEN b.tax/2.0 ELSE 0 END) AS cgst,
    (CASE WHEN b.sale_type!='CENTRAL' THEN b.tax/2.0 ELSE 0 END) AS sgst
    FROM bills b JOIN ledgers l ON l.id=b.party_id
    WHERE b.type IN ('SALE','COUNTER_SALE') AND b.date BETWEEN ? AND ?
    AND (l.gstin IS NULL OR l.gstin = '') AND (b.walkin_gstin IS NULL OR b.walkin_gstin = '')
    ORDER BY b.date, b.no`).all(from, to) as any[];

  const cdnr = db.prepare(`SELECT b.id, b.no, b.date, l.name AS party, COALESCE(NULLIF(b.walkin_gstin,''), l.gstin) AS gstin,
    b.sale_type, b.taxable, b.tax, b.net,
    (CASE WHEN b.sale_type='CENTRAL' THEN b.tax ELSE 0 END) AS igst,
    (CASE WHEN b.sale_type!='CENTRAL' THEN b.tax/2.0 ELSE 0 END) AS cgst,
    (CASE WHEN b.sale_type!='CENTRAL' THEN b.tax/2.0 ELSE 0 END) AS sgst
    FROM bills b JOIN ledgers l ON l.id=b.party_id
    WHERE b.type='SALE_RETURN' AND b.date BETWEEN ? AND ?
    ORDER BY b.date, b.no`).all(from, to) as any[];

  const hsn = db.prepare(`SELECT COALESCE(NULLIF(i.hsn,''), '(BLANK)') AS hsn, i.unit,
    SUM(bi.qty) AS qty, SUM(bi.taxable) AS taxable, SUM(bi.tax) AS tax,
    SUM(CASE WHEN b.sale_type='CENTRAL' THEN bi.tax ELSE 0 END) AS igst,
    SUM(CASE WHEN b.sale_type!='CENTRAL' THEN bi.tax/2.0 ELSE 0 END) AS cgst,
    SUM(CASE WHEN b.sale_type!='CENTRAL' THEN bi.tax/2.0 ELSE 0 END) AS sgst
    FROM bill_items bi JOIN bills b ON b.id=bi.bill_id JOIN items i ON i.id=bi.item_id
    WHERE b.type IN ('SALE','COUNTER_SALE') AND b.date BETWEEN ? AND ?
    GROUP BY i.hsn, i.unit ORDER BY i.hsn`).all(from, to) as any[];

  return { b2b, b2c, cdnr, hsn };
}));

// ---------------------------------------------------------------- restaurant companies only (see restaurant.ts)
registerRestaurantRoutes(app, { h, saveBill, computeBill, nextBillNo: () => nextNo('bills', 'SALE', BILL_PREFIX.SALE), stockSql: STOCK_SQL });
registerQrRoutes(app, h);
app.get('/api/companies/:id/type', h((req) => {
  const c = companyRow(req.params.id);
  if (!c || !authOf(req).isSuper) throw new Error('Company not found');
  return { is_restaurant: !!c.is_restaurant, locked: hasVouchers(companyDb(c)) };
}));

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  const msg = err.message.includes('UNIQUE') ? 'Duplicate entry — name / number already exists' : err.message;
  res.status(400).json({ error: msg });
});

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => console.log(`Flow Ledger ERP running at http://localhost:${PORT}`));

// ---------------------------------------------------------------- admin panel
// A separate page on its own port for companies, users and roles. It serves only
// admin-public/ and hands /api/* to the same app, so data, sessions and every
// permission check are shared with the ERP. CORS is open so a mobile app (APK)
// can call it; that is safe because auth is a Bearer token, not a cookie.
const ADMIN_PORT = Number(process.env.ADMIN_PORT) || 3100;
const admin = express();
admin.use('/api', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  next();
});
admin.use(express.static(join(process.cwd(), 'admin-public')));
admin.use((req, res, next) => (req.path.startsWith('/api/') ? app(req, res, next) : next()));
admin.listen(ADMIN_PORT, () => console.log(`Flow Ledger SuperAdmin running at http://localhost:${ADMIN_PORT}`));
