// Tables that exist ONLY in the data file of a company created as RESTAURANT [TABLE WISE]
// (companies.is_restaurant = 1). db.ts calls initRestaurant() when such a file is opened;
// the files of all other companies never get any of this.
import type { DatabaseSync } from 'node:sqlite';

export const RESTAURANT_BUSINESS = 'RESTAURANT [TABLE WISE]';
export const RESTAURANT_STYLE = 'Normal W/o Secondary';

const RESTAURANT_SCHEMA = `
CREATE TABLE IF NOT EXISTS restaurant_tables (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  ledger_id INTEGER NOT NULL UNIQUE REFERENCES ledgers(id),
  sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS waiters (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, active INTEGER NOT NULL DEFAULT 1
);
-- Colour, KOT count and amount of a table are always computed from these rows, never stored.
CREATE TABLE IF NOT EXISTS kots (
  id INTEGER PRIMARY KEY,
  fy TEXT NOT NULL, seq INTEGER NOT NULL, kot_no TEXT NOT NULL, date TEXT NOT NULL,
  table_id INTEGER NOT NULL REFERENCES restaurant_tables(id),
  waiter_id INTEGER REFERENCES waiters(id),
  user_id INTEGER, user_name TEXT NOT NULL DEFAULT '', machine TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'LOCAL',
  home_delivery INTEGER NOT NULL DEFAULT 0,
  cust_name TEXT NOT NULL DEFAULT '', cust_mobile TEXT NOT NULL DEFAULT '', cust_address TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','cleared','billed','cancelled')),
  kitchen_remark TEXT NOT NULL DEFAULT '', cleared_at TEXT, cleared_by TEXT,
  bill_id INTEGER,
  taxable REAL NOT NULL DEFAULT 0, sgst REAL NOT NULL DEFAULT 0, cgst REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0, round_off REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  cash_received REAL NOT NULL DEFAULT 0,
  prints INTEGER NOT NULL DEFAULT 0, modified INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  delivery_status TEXT NOT NULL DEFAULT 'pending', delivery_person TEXT NOT NULL DEFAULT '', delivered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (fy, kot_no)
);
CREATE INDEX IF NOT EXISTS ix_kots_table ON kots(table_id, status);
CREATE INDEX IF NOT EXISTS ix_kots_bill ON kots(bill_id);
CREATE TABLE IF NOT EXISTS kot_items (
  id INTEGER PRIMARY KEY,
  kot_id INTEGER NOT NULL REFERENCES kots(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL, rate REAL NOT NULL, tax_pct REAL NOT NULL DEFAULT 0,
  taxable REAL NOT NULL, tax REAL NOT NULL, amount REAL NOT NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_kot_items ON kot_items(kot_id);
CREATE TABLE IF NOT EXISTS kot_amendments (
  id INTEGER PRIMARY KEY, kot_id INTEGER NOT NULL REFERENCES kots(id) ON DELETE CASCADE,
  action TEXT NOT NULL DEFAULT 'MODIFY', old_json TEXT NOT NULL, new_json TEXT NOT NULL,
  diff_amount REAL NOT NULL DEFAULT 0, user_id INTEGER, user_name TEXT NOT NULL DEFAULT '', machine TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS kot_transfers (
  id INTEGER PRIMARY KEY,
  from_table_id INTEGER NOT NULL REFERENCES restaurant_tables(id),
  to_table_id INTEGER NOT NULL REFERENCES restaurant_tables(id),
  kot_ids TEXT NOT NULL, kot_nos TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0,
  user_id INTEGER, user_name TEXT NOT NULL DEFAULT '', machine TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
-- What a sale bill made by BILL CONVERSION carries on top of the normal bill.
CREATE TABLE IF NOT EXISTS restaurant_bills (
  bill_id INTEGER PRIMARY KEY REFERENCES bills(id) ON DELETE CASCADE,
  table_id INTEGER NOT NULL REFERENCES restaurant_tables(id), waiter_id INTEGER REFERENCES waiters(id),
  bill_remark TEXT NOT NULL DEFAULT '', message TEXT NOT NULL DEFAULT '',
  tendered REAL NOT NULL DEFAULT 0, refund REAL NOT NULL DEFAULT 0,
  home_delivery INTEGER NOT NULL DEFAULT 0,
  delivery_status TEXT NOT NULL DEFAULT 'pending', delivery_person TEXT NOT NULL DEFAULT '', delivered_at TEXT,
  user_name TEXT NOT NULL DEFAULT '', machine TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS restaurant_bill_lines (
  id INTEGER PRIMARY KEY, bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  kot_id INTEGER NOT NULL REFERENCES kots(id), item_id INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_rbl_bill ON restaurant_bill_lines(bill_id);
-- QR menu: how an item shows on it (no row = shown, not sold out).
CREATE TABLE IF NOT EXISTS qr_items (
  item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  hidden INTEGER NOT NULL DEFAULT 0, sold_out INTEGER NOT NULL DEFAULT 0,
  food TEXT NOT NULL DEFAULT '' CHECK (food IN ('','VEG','EGG','NON-VEG')), about TEXT NOT NULL DEFAULT ''
);
-- What guests sent from the QR menu. An accepted order becomes a normal KOT (kot_id).
CREATE TABLE IF NOT EXISTS qr_orders (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE,   -- made by the phone, so a repeated tap never orders twice
  kind TEXT NOT NULL DEFAULT 'ORDER' CHECK (kind IN ('ORDER','WAITER','BILL')),
  table_id INTEGER NOT NULL REFERENCES restaurant_tables(id), guest TEXT NOT NULL,
  cust_name TEXT NOT NULL DEFAULT '', cust_mobile TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  lines TEXT NOT NULL DEFAULT '[]', total REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','rejected')),
  kot_id INTEGER, reason TEXT NOT NULL DEFAULT '', handled_by TEXT NOT NULL DEFAULT '', handled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS ix_qr_orders ON qr_orders(status, table_id);
CREATE TABLE IF NOT EXISTS restaurant_settings (name TEXT PRIMARY KEY, val TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS restaurant_setting_log (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, old_val TEXT NOT NULL, new_val TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '', machine TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
-- Deleting a sale bill gives its KOTs back to the table (served, not billed).
CREATE TRIGGER IF NOT EXISTS kots_unbill BEFORE DELETE ON bills BEGIN
  UPDATE kots SET status='cleared', bill_id=NULL, updated_at=datetime('now','localtime') WHERE bill_id=OLD.id;
END;
`;

/** Columns added after the first version: [table, column, definition]. */
const ADDED: [string, string, string][] = [
  ['kots', 'note', "TEXT NOT NULL DEFAULT ''"],                    // the guest's words to the kitchen
  ['kots', 'cancel_reason', "TEXT NOT NULL DEFAULT ''"],
  ['waiters', 'commission', 'REAL NOT NULL DEFAULT 0'],            // % of the taxable sale
  ['restaurant_tables', 'charge_pct', 'REAL NOT NULL DEFAULT 0'],  // extra on every rate of this table; minus = less
  ['restaurant_tables', 'qr_token', 'TEXT'],
];

export const DEFAULT_SETTINGS: Record<string, string> = {
  table_prefix: 'TABLE NO.',
  setup_done: 'N',
  touch_billing: 'N',
  touch_items: '1',
  touch_layout: '',
  touch_group: 'N',
  virtual_keyboard: 'N',
  ask_waiter: 'Y',
  load_kots: 'A',
  kot_required: 'N',
  qr_welcome: 'Welcome! Choose what you like from the menu.',
  terms: '1.Goods once sold not be taken back & no cash Refund.\n2.Goods may be exchanged with in week only on the presentation of Cash Memo (timing :13pm to 4pm).\n3.no Gurantee for Colours & Pillings.',
  thanks: '!!! Thanks !!! Visit Again !!!',
};

const SEED_LEDGERS: [string, string][] = [
  // CASH is the company's own "Cash" ledger (ledger names ignore case).
  ['CREDIT CARD', 'Bank Accounts'], ['CREDIT CARD 2', 'Bank Accounts'], ['MARGPAY [UN-REGISTER]', 'Bank Accounts'],
  ['GENERAL LEDGER', 'Sundry Debtors'],
];

/** Restaurant tables, payment-mode ledgers and settings. Safe to run on every open. */
export function initRestaurant(d: DatabaseSync) {
  d.exec(RESTAURANT_SCHEMA);
  for (const [table, col, def] of ADDED) {
    if (!(d.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
  const ins = d.prepare('INSERT OR IGNORE INTO restaurant_settings (name,val) VALUES (?,?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, v);
  if (d.prepare("SELECT 1 FROM restaurant_settings WHERE name='seeded'").get()) return;
  const st = (d.prepare('SELECT state FROM company WHERE id=1').get() as { state: string } | undefined)?.state ?? '';
  for (const [name, group] of SEED_LEDGERS) {
    const g = d.prepare('SELECT id FROM account_groups WHERE name=?').get(group) as { id: number } | undefined;
    if (g && !d.prepare('SELECT 1 FROM ledgers WHERE name=?').get(name)) d.prepare('INSERT INTO ledgers (name,group_id,state) VALUES (?,?,?)').run(name, g.id, st);
  }
  ins.run('seeded', 'Y');
}

/** Has anything been entered in this company yet? Then its type can no longer change. */
export function hasVouchers(d: DatabaseSync): boolean {
  if (d.prepare('SELECT 1 FROM bills UNION ALL SELECT 1 FROM vouchers LIMIT 1').get()) return true;
  if (!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kots'").get()) return false;
  return !!d.prepare('SELECT 1 FROM kots LIMIT 1').get();
}
