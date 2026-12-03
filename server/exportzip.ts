// DATA EXPORT / BACKUP ZIPs (LIST OF COMPANIES → Export / ZIP buttons).
//   companyZip(c)  — one company: CSV of every table + ready-made registers, Tally XML (masters +
//                    vouchers), Marg-style master import sheets, full JSON and the raw .db backup.
//   allCompaniesZip(list) — one ZIP holding each company's ZIP + Companies_List.csv.
// No zip library: a small ZIP writer (deflate via node:zlib) is enough.
import { deflateRawSync } from 'node:zlib';
import { readFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { companyDb, dataDir, type CompanyRow } from './db.ts';

type Row = Record<string, unknown>;

// ------------------------------------------------------------------ ZIP writer
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d: Date) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

export function makeZip(files: { name: string; data: Buffer | string }[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const { time, date } = dosTime(new Date());
  for (const f of files) {
    const raw = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : f.data;
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(raw);
    // Already-compressed content (inner .zip) is stored; everything else deflated.
    const store = f.name.toLowerCase().endsWith('.zip');
    const body = store ? raw : deflateRawSync(raw, { level: 6 });
    const method = store ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);          // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + body.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cenBuf, end]);
}

// ------------------------------------------------------------------ helpers
const BOM = '﻿';
function csv(headers: string[], rows: unknown[][]): string {
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return BOM + [headers.map(q).join(','), ...rows.map((r) => r.map(q).join(','))].join('\r\n');
}
function tableCsv(rows: Row[], cols?: string[]): string {
  const headers = cols ?? (rows[0] ? Object.keys(rows[0]) : []);
  return csv(headers, rows.map((r) => headers.map((h) => r[h])));
}
const xml = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const n2 = (n: unknown) => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);
const det = (s: unknown): Record<string, string> => { try { return JSON.parse(String(s || '{}')) || {}; } catch { return {}; } };
export const safeName = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'Company';
const tblExists = (d: DatabaseSync, t: string) => !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const all = (d: DatabaseSync, sql: string, ...p: (string | number)[]) => d.prepare(sql).all(...p) as Row[];

const TALLY_RESERVED = new Set([
  'branch / divisions', 'capital account', 'current assets', 'current liabilities', 'direct expenses', 'direct incomes',
  'fixed assets', 'indirect expenses', 'indirect incomes', 'investments', 'loans (liability)', 'misc. expenses (asset)',
  'purchase accounts', 'sales accounts', 'suspense a/c', 'bank accounts', 'bank od a/c', 'cash-in-hand', 'deposits (asset)',
  'duties & taxes', 'loans & advances (asset)', 'provisions', 'reserves & surplus', 'secured loans', 'stock-in-hand',
  'sundry creditors', 'sundry debtors', 'unsecured loans',
]);
const TALLY_PARENT: Record<string, string> = { ASSET: 'Current Assets', LIABILITY: 'Current Liabilities', INCOME: 'Indirect Incomes', EXPENSE: 'Indirect Expenses' };
const tallyGroup = (name: string) => {
  const l = name.toLowerCase();
  if (l === 'cash-in-hand') return 'Cash-in-Hand';
  return TALLY_RESERVED.has(l) ? name.replace(/\b\w/g, (c) => c.toUpperCase()).replace('Cash-In-Hand', 'Cash-in-Hand') : name;
};
const TALLY_VTYPE: Record<string, string> = {
  SALE: 'Sales', COUNTER_SALE: 'Sales', PURCHASE: 'Purchase', SALE_RETURN: 'Credit Note', PURCHASE_RETURN: 'Debit Note',
  SALE_CHALLAN: 'Delivery Note', PURCHASE_CHALLAN: 'Receipt Note', RECEIPT: 'Receipt', PAYMENT: 'Payment',
  CONTRA: 'Contra', JOURNAL: 'Journal', DEBIT_NOTE: 'Debit Note', CREDIT_NOTE: 'Credit Note',
};
const envelope = (company: string, report: string, body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
 <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
 <BODY>
  <IMPORTDATA>
   <REQUESTDESC><REPORTNAME>${report}</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xml(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>
   <REQUESTDATA>
${body}
   </REQUESTDATA>
  </IMPORTDATA>
 </BODY>
</ENVELOPE>
`;

// ------------------------------------------------------------------ one company
export function companyZip(c: CompanyRow): { name: string; data: Buffer } {
  const d = companyDb(c);
  const label = c.company_code ? `${c.name}-${c.company_code}` : c.name;
  const base = safeName(label);
  const files: { name: string; data: Buffer | string }[] = [];

  const ledgers = all(d, `SELECT l.*, g.name AS group_name, g.nature,
      (CASE WHEN l.opening_type='Dr' THEN l.opening ELSE -l.opening END)
      + COALESCE((SELECT SUM(debit-credit) FROM ledger_entries e WHERE e.ledger_id=l.id),0) AS balance,
      COALESCE((SELECT SUM(debit) FROM ledger_entries e WHERE e.ledger_id=l.id),0) AS total_debit,
      COALESCE((SELECT SUM(credit) FROM ledger_entries e WHERE e.ledger_id=l.id),0) AS total_credit
    FROM ledgers l JOIN account_groups g ON g.id=l.group_id ORDER BY g.name, l.name`);
  const groups = all(d, 'SELECT * FROM account_groups ORDER BY name');
  const items = all(d, 'SELECT * FROM items ORDER BY name');
  const stock = all(d, `SELECT i.id,
      i.opening_stock + COALESCE((SELECT SUM(opening_qty) FROM batches b WHERE b.item_id=i.id),0)
      + COALESCE((SELECT SUM(CASE WHEN bl.type IN ('PURCHASE','PURCHASE_CHALLAN','SALE_RETURN') THEN bi.qty+bi.free
                                  WHEN bl.type IN ('SALE','SALE_CHALLAN','COUNTER_SALE','PURCHASE_RETURN') THEN -(bi.qty+bi.free) ELSE 0 END)
                  FROM bill_items bi JOIN bills bl ON bl.id=bi.bill_id WHERE bi.item_id=i.id),0) AS closing
    FROM items i`);
  const closing = new Map(stock.map((s) => [Number(s.id), Number(s.closing) || 0]));

  // 1) CSV/ — every table as-is (complete data, for any platform / restore scripts)
  const tables = (all(d, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).map((r) => String(r.name));
  for (const t of tables) files.push({ name: `${base}/CSV/Tables/${t}.csv`, data: tableCsv(all(d, `SELECT * FROM "${t}"`)) });

  // 2) CSV/ — ready-made registers (easy to read in Excel)
  files.push({ name: `${base}/CSV/Ledger_Master.csv`, data: csv(
    ['Unique Code', 'Ledger Name', 'Group', 'Station', 'Address', 'Pin Code', 'Phone', 'Mobile', 'E-Mail', 'GSTIN', 'PAN', 'State', 'Ledger Type', 'Category', 'M.R.', 'Opening', 'Dr/Cr', 'Credit Limit', 'Total Debit', 'Total Credit', 'Closing Balance', 'Dr/Cr', 'Status'],
    ledgers.map((l) => { const x = det(l.details); const bal = Number(l.balance) || 0; return [
      l.unique_ledger_code, l.name, l.group_name, l.city, String(l.address ?? '').replace(/\n/g, ', '), x.pin_code, l.phone, x.mobile, x.email, l.gstin, x.pan_no, l.state,
      x.ledger_type, x.ledger_category, x.mr_name, n2(l.opening), l.opening_type, n2(l.credit_limit), n2(l.total_debit), n2(l.total_credit), n2(Math.abs(bal)), bal >= 0 ? 'Dr' : 'Cr', l.approval_status]; })) });
  files.push({ name: `${base}/CSV/Trial_Balance.csv`, data: csv(['Ledger', 'Group', 'Debit', 'Credit'], [
    ...ledgers.filter((l) => Math.abs(Number(l.balance)) > 0.004).map((l) => [l.name, l.group_name, Number(l.balance) > 0 ? n2(l.balance) : '', Number(l.balance) < 0 ? n2(-Number(l.balance)) : '']),
    ['TOTAL', '', n2(ledgers.reduce((s, l) => s + Math.max(0, Number(l.balance)), 0)), n2(ledgers.reduce((s, l) => s + Math.max(0, -Number(l.balance)), 0))],
  ]) });
  files.push({ name: `${base}/CSV/Item_Master.csv`, data: csv(
    ['Item Name', 'Pack', 'Company', 'Unit', 'HSN', 'GST %', 'MRP', 'Sale Rate', 'Purchase Rate', 'Opening Stock', 'Closing Stock', 'Min Stock', 'Reorder Qty'],
    items.map((i) => [i.name, i.pack, i.company, i.unit, i.hsn, i.gst_rate, n2(i.mrp), n2(i.sale_rate), n2(i.purchase_rate), i.opening_stock, closing.get(Number(i.id)) ?? 0, i.min_stock, i.reorder_qty])) });
  const billRows = all(d, `SELECT b.*, l.name AS party, l.gstin AS party_gstin, l.state AS party_state FROM bills b JOIN ledgers l ON l.id=b.party_id ORDER BY b.date, b.id`);
  const regCols = ['Date', 'Type', 'Bill No', 'Party', 'Party GSTIN', 'State', 'Mode', 'Gross', 'Discount', 'Taxable', 'GST', 'CD', 'Freight', 'Other', 'Round Off', 'Net Amount', 'Narration'];
  const regRow = (b: Row) => [b.date, b.type, b.no, b.party, b.party_gstin, b.party_state, b.mode, n2(b.gross), n2(b.discount), n2(b.taxable), n2(b.tax), n2(b.cd_amt), n2(b.freight), n2(b.other_charges), n2(b.round_off), n2(b.net), b.narration];
  files.push({ name: `${base}/CSV/Sales_Register.csv`, data: csv(regCols, billRows.filter((b) => ['SALE', 'COUNTER_SALE', 'SALE_CHALLAN', 'SALE_RETURN'].includes(String(b.type))).map(regRow)) });
  files.push({ name: `${base}/CSV/Purchase_Register.csv`, data: csv(regCols, billRows.filter((b) => ['PURCHASE', 'PURCHASE_CHALLAN', 'PURCHASE_RETURN'].includes(String(b.type))).map(regRow)) });
  files.push({ name: `${base}/CSV/Bill_Items.csv`, data: csv(
    ['Date', 'Type', 'Bill No', 'Party', 'Item', 'Pack', 'HSN', 'Batch', 'Expiry', 'Qty', 'Free', 'Rate', 'Disc %', 'GST %', 'Taxable', 'GST', 'Amount'],
    all(d, `SELECT b.date, b.type, b.no, l.name AS party, i.name AS item, i.pack, i.hsn, bi.* FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
      JOIN ledgers l ON l.id=b.party_id JOIN items i ON i.id=bi.item_id ORDER BY b.date, b.id, bi.id`)
      .map((r) => [r.date, r.type, r.no, r.party, r.item, r.pack, r.hsn, r.batch, r.expiry, r.qty, r.free, n2(r.rate), r.disc_pct, r.gst_rate, n2(r.taxable), n2(r.tax), n2(r.amount)])) });
  const entries = all(d, `SELECT e.*, l.name AS ledger FROM ledger_entries e JOIN ledgers l ON l.id=e.ledger_id ORDER BY e.date, e.source, e.source_id, e.id`);
  files.push({ name: `${base}/CSV/Day_Book.csv`, data: csv(['Date', 'Voucher Type', 'Voucher No', 'Ledger', 'Debit', 'Credit', 'Narration'],
    entries.map((e) => [e.date, e.vtype, e.vno, e.ledger, Number(e.debit) ? n2(e.debit) : '', Number(e.credit) ? n2(e.credit) : '', e.narration])) });

  // 3) Tally/ — XML for Tally ERP 9 / Tally Prime (Gateway → Import → Masters, then Transactions)
  const msgs: string[] = [];
  for (const g of groups) {
    if (TALLY_RESERVED.has(String(g.name).toLowerCase())) continue;
    msgs.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF"><GROUP NAME="${xml(g.name)}" ACTION="Create"><NAME.LIST><NAME>${xml(g.name)}</NAME></NAME.LIST><PARENT>${xml(TALLY_PARENT[String(g.nature)] ?? 'Current Assets')}</PARENT></GROUP></TALLYMESSAGE>`);
  }
  for (const u of [...new Set(items.map((i) => String(i.unit || 'PCS').toUpperCase()))]) {
    msgs.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF"><UNIT NAME="${xml(u)}" ACTION="Create"><NAME>${xml(u)}</NAME><ISSIMPLEUNIT>Yes</ISSIMPLEUNIT></UNIT></TALLYMESSAGE>`);
  }
  for (const l of ledgers) {
    const x = det(l.details);
    const opening = (Number(l.opening) || 0) * (l.opening_type === 'Dr' ? -1 : 1);   // Tally: Dr is negative
    const addr = String(l.address ?? '').split('\n').filter(Boolean).map((a) => `<ADDRESS>${xml(a)}</ADDRESS>`).join('');
    const state = String(l.state ?? '').replace(/^\d+-/, '');
    msgs.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${xml(l.name)}" ACTION="Create"><NAME.LIST><NAME>${xml(l.name)}</NAME></NAME.LIST>`
      + `<PARENT>${xml(tallyGroup(String(l.group_name)))}</PARENT><OPENINGBALANCE>${n2(opening)}</OPENINGBALANCE>`
      + (addr ? `<ADDRESS.LIST TYPE="String">${addr}</ADDRESS.LIST>` : '')
      + (state ? `<LEDSTATENAME>${xml(state)}</LEDSTATENAME><COUNTRYNAME>India</COUNTRYNAME>` : '')
      + (x.pin_code ? `<PINCODE>${xml(x.pin_code)}</PINCODE>` : '')
      + (l.gstin ? `<PARTYGSTIN>${xml(l.gstin)}</PARTYGSTIN><GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE>` : '')
      + (x.pan_no ? `<INCOMETAXNUMBER>${xml(x.pan_no)}</INCOMETAXNUMBER>` : '')
      + (Number(l.credit_limit) ? `<CREDITLIMIT>${n2(l.credit_limit)}</CREDITLIMIT>` : '')
      + (x.email ? `<EMAIL>${xml(x.email)}</EMAIL>` : '')
      + ((x.mobile || l.phone) ? `<LEDGERMOBILE>${xml(x.mobile || l.phone)}</LEDGERMOBILE>` : '')
      + `<ISBILLWISEON>${['Sundry Debtors', 'Sundry Creditors'].includes(String(l.group_name)) ? 'Yes' : 'No'}</ISBILLWISEON>`
      + `</LEDGER></TALLYMESSAGE>`);
  }
  for (const i of items) {
    const op = Number(i.opening_stock) || 0;
    msgs.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF"><STOCKITEM NAME="${xml(i.name)}${i.pack ? ` ${xml(i.pack)}` : ''}" ACTION="Create"><NAME.LIST><NAME>${xml(i.name)}${i.pack ? ` ${xml(i.pack)}` : ''}</NAME></NAME.LIST>`
      + `<PARENT/><BASEUNITS>${xml(String(i.unit || 'PCS').toUpperCase())}</BASEUNITS><GSTAPPLICABLE>Applicable</GSTAPPLICABLE>`
      + (i.hsn ? `<GSTDETAILS.LIST><APPLICABLEFROM>20170701</APPLICABLEFROM><HSNCODE>${xml(i.hsn)}</HSNCODE><TAXABILITY>Taxable</TAXABILITY>`
        + `<STATEWISEDETAILS.LIST><RATEDETAILS.LIST><GSTRATEDUTYHEAD>Integrated Tax</GSTRATEDUTYHEAD><GSTRATE>${Number(i.gst_rate) || 0}</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST>` : '')
      + (op ? `<OPENINGBALANCE>${op} ${xml(String(i.unit || 'PCS').toUpperCase())}</OPENINGBALANCE><OPENINGRATE>${n2(i.purchase_rate)}/${xml(String(i.unit || 'PCS').toUpperCase())}</OPENINGRATE><OPENINGVALUE>-${n2(op * (Number(i.purchase_rate) || 0))}</OPENINGVALUE>` : '')
      + `</STOCKITEM></TALLYMESSAGE>`);
  }
  files.push({ name: `${base}/Tally/1_Masters.xml`, data: envelope(label, 'All Masters', msgs.join('\n')) });

  const vouchers = new Map<string, Row[]>();
  for (const e of entries) {
    const k = `${e.source}:${e.source_id}`;
    if (!vouchers.has(k)) vouchers.set(k, []);
    vouchers.get(k)!.push(e);
  }
  const vmsgs: string[] = [];
  for (const lines of vouchers.values()) {
    const f = lines[0];
    const vt = TALLY_VTYPE[String(f.vtype)] ?? 'Journal';
    const dt = String(f.date).replace(/-/g, '');
    const party = lines.find((l) => !['Sales', 'Purchase'].includes(String(l.ledger)))?.ledger ?? f.ledger;
    const le = lines.map((l) => {
      const dr = Number(l.debit) > 0;
      const amt = dr ? -Number(l.debit) : Number(l.credit);   // Tally: Dr negative
      return `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xml(l.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${dr ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${n2(amt)}</AMOUNT></ALLLEDGERENTRIES.LIST>`;
    }).join('');
    vmsgs.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${vt}" ACTION="Create" OBJVIEW="Accounting Voucher View"><DATE>${dt}</DATE><EFFECTIVEDATE>${dt}</EFFECTIVEDATE>`
      + `<VOUCHERTYPENAME>${vt}</VOUCHERTYPENAME><VOUCHERNUMBER>${xml(f.vno)}</VOUCHERNUMBER><PARTYLEDGERNAME>${xml(party)}</PARTYLEDGERNAME>`
      + `<NARRATION>${xml(f.narration)}</NARRATION><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>${le}</VOUCHER></TALLYMESSAGE>`);
  }
  files.push({ name: `${base}/Tally/2_Vouchers.xml`, data: envelope(label, 'Vouchers', vmsgs.join('\n')) });

  // 4) Marg/ — sheets laid out like MARG's Excel master import (Masters → Import from Excel)
  files.push({ name: `${base}/Marg/Ledger_Import.csv`, data: csv(
    ['NAME', 'GROUP', 'ADDRESS1', 'ADDRESS2', 'ADDRESS3', 'STATION', 'PINCODE', 'PHONE', 'MOBILE', 'EMAIL', 'CONTACT PERSON', 'GSTIN', 'PAN NO', 'DL NO', 'STATE', 'LEDGER TYPE', 'CATEGORY', 'OPENING', 'DR/CR', 'CREDIT LIMIT', 'DUE DAYS'],
    ledgers.filter((l) => !l.is_system).map((l) => { const x = det(l.details); const a = String(l.address ?? '').split('\n'); return [
      String(l.name).toUpperCase(), String(l.group_name).toUpperCase(), x.address1 ?? a[0] ?? '', x.address2 ?? a[1] ?? '', x.address3 ?? a[2] ?? '', String(l.city ?? '').toUpperCase(), x.pin_code,
      x.phone_off1 || l.phone, x.mobile, x.email, x.contact_person, l.gstin, x.pan_no, x.dl_no, l.state, x.ledger_type || (l.gstin ? 'REGISTERED' : 'UNREGISTERED'), x.ledger_category || 'OTHERS',
      n2(l.opening), l.opening_type, n2(l.credit_limit), x.due_days || '0']; })) });
  files.push({ name: `${base}/Marg/Item_Import.csv`, data: csv(
    ['PRODUCT NAME', 'PACKING', 'COMPANY', 'UNIT', 'HSN CODE', 'GST %', 'M.R.P.', 'SALE RATE', 'PURCHASE RATE', 'OPENING STOCK', 'MIN QTY', 'MAX/REORDER QTY'],
    items.map((i) => [String(i.name).toUpperCase(), i.pack, String(i.company ?? '').toUpperCase(), i.unit, i.hsn, i.gst_rate, n2(i.mrp), n2(i.sale_rate), n2(i.purchase_rate), closing.get(Number(i.id)) ?? i.opening_stock, i.min_stock, i.reorder_qty])) });
  if (tblExists(d, 'batches')) {
    files.push({ name: `${base}/Marg/Batch_Stock_Import.csv`, data: csv(['PRODUCT NAME', 'PACKING', 'BATCH', 'EXPIRY', 'M.R.P.', 'SALE RATE', 'PURCHASE RATE', 'OPENING QTY', 'SUPPLIER'],
      all(d, 'SELECT i.name, i.pack, b.* FROM batches b JOIN items i ON i.id=b.item_id ORDER BY i.name, b.batch')
        .map((b) => [String(b.name).toUpperCase(), b.pack, b.batch, b.expiry, n2(b.mrp), n2(b.rate), n2(b.purchase_rate), b.opening_qty, b.supplier])) });
  }

  // 5) JSON/ — everything in one file for other software / developers
  const json: Record<string, Row[]> = {};
  for (const t of tables) json[t] = all(d, `SELECT * FROM "${t}"`);
  files.push({ name: `${base}/JSON/${base}.json`, data: JSON.stringify({ company: label, exported_at: new Date().toISOString(), tables: json }, null, 1) });

  // 6) Backup/ — the company database itself (restore into Flow Ledger)
  try {
    mkdirSync(join(dataDir, 'backup'), { recursive: true });
    const tmp = join(dataDir, 'backup', `export-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    d.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    files.push({ name: `${base}/Backup/${base}.db`, data: readFileSync(tmp) });
    rmSync(tmp, { force: true });
  } catch { /* backup copy is optional */ }

  files.push({ name: `${base}/README.txt`, data: [
    `${label} — Flow Ledger data export (${new Date().toLocaleString('en-IN')})`,
    '',
    'CSV/          Excel-ready registers: Ledger Master, Trial Balance, Item Master, Sales / Purchase Register, Bill Items, Day Book.',
    'CSV/Tables/   Every table exactly as stored (complete data).',
    'Tally/        Tally ERP 9 / Tally Prime XML. Import 1_Masters.xml first (Gateway > Import > Masters),',
    '              then 2_Vouchers.xml (Import > Transactions). Create the company in Tally before importing.',
    'Marg/         Ledger / Item / Batch sheets in MARG master-import layout (open in Excel, save as .xls if needed).',
    'JSON/         All tables in one JSON file, for other software.',
    'Backup/       The company database (.db) — a full backup that Flow Ledger can restore.',
  ].join('\r\n') });

  return { name: `${base}.zip`, data: makeZip(files) };
}

/** One ZIP holding every company's ZIP + a list of the companies. */
export function allCompaniesZip(list: CompanyRow[]): Buffer {
  const files: { name: string; data: Buffer | string }[] = [];
  for (const c of list) {
    try {
      const z = companyZip(c);
      files.push({ name: `Companies/${z.name}`, data: z.data });
    } catch (e) {
      files.push({ name: `Companies/${safeName(c.name)}_ERROR.txt`, data: `Export failed: ${(e as Error).message}` });
    }
  }
  files.push({ name: 'Companies_List.csv', data: csv(['Company Code', 'Company Name', 'Station', 'Address 1', 'Address 2', 'GSTIN', 'State', 'ZIP File'],
    list.map((c) => [c.company_code, c.name, c.station, c.address1, c.address2, c.gstin, c.state, `Companies/${safeName(c.company_code ? `${c.name}-${c.company_code}` : c.name)}.zip`])) });
  return makeZip(files);
}
