#!/usr/bin/env python3
"""
Import MARG ERP 9+ Jewellery Barcode Stock Excel report into Flow Ledger company 538
(INDRAVIJAY ENTERPRISES & JEWELLERY BORI - companies/cmvuk0ibr.db), group-wise:
  - Each Jewellery item group (e.g. ANGOOTHI SILVER DIS) -> 1 row in `items`
  - Each individual piece reference (e.g. AN000200) -> 1 row in `batches` + 1 row in `bill_items` (PURCHASE)
"""
import argparse
import json
import os
import re
import sqlite3
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict


SKIP_A = {'INDRAVIAJY ENT & JWELLERY', 'BORI', 'DESCRIPTION'}


def parse_xlsx_pieces(xlsx_path: str):
    """Parse MARG ERP 9+ Excel Report sheet1 into (groups, pieces)."""
    z = zipfile.ZipFile(xlsx_path)
    ss = []
    if 'xl/sharedStrings.xml' in z.namelist():
        root_ss = ET.fromstring(z.read('xl/sharedStrings.xml'))
        for si in root_ss.findall('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}si'):
            ss.append(''.join(t.text or '' for t in si.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t')))

    root = ET.fromstring(z.read('xl/worksheets/sheet1.xml'))
    rows = root.findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}row')

    parsed_rows = []
    for r in rows:
        rn = int(r.attrib.get('r', 0))
        vals = {}
        for c in r.findall('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}c'):
            ref = c.attrib.get('r', '')
            t = c.attrib.get('t', '')
            v_el = c.find('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}v')
            is_el = c.find('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}is')
            val = ''
            if v_el is not None and v_el.text is not None:
                val = ss[int(v_el.text)] if t == 's' else v_el.text
            elif is_el is not None:
                val = ''.join(x.text or '' for x in is_el.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t'))
            if val != '':
                col = re.match(r'^([A-Z]+)', ref).group(1)
                vals[col] = val
        if vals:
            parsed_rows.append((rn, vals))

    cur_cat = ''
    cur_item = ''
    pending = []
    pieces = []

    for rn, v in parsed_rows:
        a_raw = v.get('A', '')
        a = a_raw.strip()
        if (
            not a
            or a in SKIP_A
            or a.startswith('Upgrade Your Shop')
            or a.startswith('BARCODE STOCK')
            or a.startswith('STOCK AS ON')
            or a == 'Total'
        ):
            continue

        if list(v.keys()) == ['A']:
            pending.append(a)
            continue

        if a_raw.startswith('    ') and 'B' in v and not a.endswith('Total') and ' ' not in a:
            if len(pending) >= 2:
                cur_cat = pending[0]
                cur_item = pending[-1]
            elif len(pending) == 1:
                cur_item = pending[0]
            pending = []

            # Parse MAKING EX.CHG: e.g. "70.00G   0.00", "50.00P   0.00", "18.00%   0.00"
            mkg_raw = str(v.get('I', '')).strip()
            mkg_val, mkg_unit, extra_val = 0.0, '%', 0.0
            m_mkg = re.match(r'^([\d.]+)\s*([A-Z%]*)\s*([\d.]*)$', mkg_raw)
            if m_mkg:
                mkg_val = float(m_mkg.group(1) or 0)
                u = (m_mkg.group(2) or '%').upper()
                mkg_unit = {'G': 'GM', 'GM': 'GM', 'P': 'PCS', 'PCS': 'PCS', '%': '%', 'F': 'FIX', 'FIX': 'FIX'}.get(u, '%')
                extra_val = float(m_mkg.group(3) or 0)

            # Parse AVG RATE SUPPLIER: e.g. "  50.00 SUSPENCE A/C"
            sup_raw = str(v.get('K', '')).strip()
            avg_rate, supplier = 0.0, ''
            m_sup = re.match(r'^([\d.]+)\s*(.*)$', sup_raw)
            if m_sup:
                avg_rate = float(m_sup.group(1) or 0)
                supplier = m_sup.group(2).strip()
            else:
                supplier = sup_raw

            # Parse BILL DATE (col N or M) DD/MM/YYYY -> YYYY-MM-DD
            raw_date = str(v.get('N', '') or v.get('M', '')).strip()
            iso_date = ''
            m_dt = re.match(r'^(\d{2})/(\d{2})/(\d{4})$', raw_date)
            if m_dt:
                iso_date = f'{m_dt.group(3)}-{m_dt.group(2)}-{m_dt.group(1)}'

            pieces.append({
                'row': rn,
                'category': cur_cat,
                'item_name': cur_item,
                'ref': a.upper(),
                'sets': float(v.get('B', 1) or 1),
                'gross': round(float(v.get('C', 0) or 0), 3),
                'dim_wt': round(float(v.get('D', 0) or 0), 3),
                'dim_amt': round(float(v.get('E', 0) or 0), 2),
                'stn_wt': round(float(v.get('F', 0) or 0), 3),
                'stn_amt': round(float(v.get('G', 0) or 0), 2),
                'net': round(float(v.get('H', 0) or 0), 3),
                'making': mkg_val,
                'making_unit': mkg_unit,
                'extra': extra_val,
                'cost': round(float(v.get('J', 0) or 0), 2),
                'avg_rate': round(avg_rate, 2),
                'supplier': supplier or 'STOCK PURCHASE',
                'bill_no': str(v.get('L', '')).strip(),
                'bill_date': iso_date or '2026-04-01',
                'has_explicit_date': bool(iso_date),
                'item_desc': str(v.get('O', '')).strip(),
            })
        else:
            pending = []

    return pieces


def detect_metal(category: str, item_name: str) -> str:
    c = category.upper()
    n = item_name.upper()
    if re.match(r'^G\d*[- ]', c) or 'GOLD' in c or 'GOLD' in n:
        return 'GOLD'
    return 'SILVER'


def make_item_details(category: str, item_name: str, metal: str, prefix: str) -> str:
    return json.dumps({
        'status': 'CONTINUE',
        'type': 'NORMAL',
        'hide': 'NO',
        'barcode': '',
        'code': '',
        'decimal': 'Yes',
        'fast_search': '',
        'color_type': 'NORMAL',
        'item_type': '1 NORMAL',
        'company_on': 'Yes',
        'rack': '',
        'salt_on': 'Yes',
        'salt': '',
        'group': category,
        'hsn_on': 'Yes',
        'item_mid': '',
        'local': 'Taxable',
        'central': 'Taxable',
        'csr': '0.00',
        'conv_box': '0.000',
        'vol_disc': '0.000',
        'item_disc': '0.00',
        'max_disc': '0.00',
        'min_margin': '0.00',
        'narcotic': 'No',
        'rate_b': '0.00',
        'def_sale_qty': '0.000',
        'max_qty': '0',
        'on_qty': '0.0',
        'special_disc': '0.00',
        'purc_disc': '0.00',
        'disc_less': '0.00',
        'schedule_h': 'No',
        'cess': '0.00',
        'cess_amt': '0.000',
        'cost': '0.00000',
        'rate_c': '0.00',
        'negative': 'No',
        'reorder_days': '0',
        'discount': 'Applicable',
        'on_quantity': '0',
        'f6_rate': 'YES',
        'manufacturer': '',
        'schedule_h1': 'No',
        'schedule_h1_type': 'Normal',
        'jw_gw': '0.000',
        'jw_less': '0.000',
        'jw_nw': '0.000',
        'jw_mkg': '5.00 %',
        'jw_metal': metal,
        'jw_purity_unit': '%',
        'jw_purity': '100.000',
        'jw_making_unit': '%',
        'jw_making': '5.00',
        'jw_tray': '',
        'jw_prefix': prefix,
        'jw_diamond': 'No',
        'jw_stone': 'No',
    }, separators=(',', ':'))


def make_jw_json(p: dict, metal: str) -> str:
    return json.dumps({
        'sets': p['sets'],
        'rate': p['avg_rate'],
        'gross': p['gross'],
        'purityUnit': '%',
        'purity': 100,
        'testing': 0,
        'diamond': 'Yes' if p['dim_wt'] > 0 else 'No',
        'diamondPcs': 1 if p['dim_wt'] > 0 else 0,
        'diamondWt': p['dim_wt'],
        'diamondAmt': p['dim_amt'],
        'lessWeight': 'Both',
        'stoneYes': 'Yes' if p['stn_wt'] > 0 else 'No',
        'stonePcs': 1 if p['stn_wt'] > 0 else 0,
        'stoneUnit': 'Gm',
        'stone': p['stn_wt'],
        'stoneAmt': p['stn_amt'],
        'stones': [],
        'makingUnit': p['making_unit'],
        'making': p['making'],
        'polishUnit': '%',
        'polish': 0,
        'extra': p['extra'],
        'discUnit': 'All',
        'disc': 0,
        'lessBy': 0,
        'description': p['item_desc'] or p['item_name'],
        'narration': '',
        'orderNo': '',
        'advance': 0,
        'metalAdvance': 0,
        'oRate': 0,
        'tray': '',
        'sMakingUnit': p['making_unit'],
        'sMaking': p['making'],
        'sPurityUnit': '%',
        'sPurity': 100,
        'sPolishUnit': '%',
        'sPolish': 0,
        'sExtra': p['extra'],
        'mrp': 0,
        'sDiamondAmt': p['dim_amt'],
        'stoneRate': 0,
        'photo': 'No',
        'stoneWt': p['stn_wt'],
        'net': p['net'],
        'pure': p['net'],
        'polishWt': 0,
        'metalAmt': p['cost'],
        'makingAmt': 0,
        'amount': p['cost'],
        'sAmount': 0,
        'ref': p['ref'],
        'metal': metal,
    }, separators=(',', ':'))


def run_import(xlsx_path: str, db_path: str, dry_run: bool):
    pieces = parse_xlsx_pieces(xlsx_path)
    groups = defaultdict(list)
    for p in pieces:
        groups[(p['category'], p['item_name'])].append(p)

    print(f'Parsed {len(pieces)} pieces across {len(groups)} item groups.')
    ang = [p for p in pieces if p['item_name'] == 'ANGOOTHI SILVER DIS']
    print(f'ANGOOTHI SILVER DIS: {len(ang)} pieces, total sets={sum(x["sets"] for x in ang)}, total gross={round(sum(x["gross"] for x in ang), 3)}')

    if dry_run:
        return

    conn = sqlite3.connect(db_path, timeout=30)
    conn.execute('PRAGMA busy_timeout = 30000')
    cur = conn.cursor()

    # Map existing items (case-insensitive)
    existing_items = {
        r[1].strip().upper(): r[0]
        for r in cur.execute('SELECT id, name FROM items').fetchall()
    }
    # Map existing batches (item_id, UPPER(batch))
    existing_batches = {
        (r[0], str(r[1]).strip().upper())
        for r in cur.execute('SELECT item_id, batch FROM batches').fetchall()
    }
    # Map existing suppliers in ledgers (Sundry Creditors group_id=2)
    existing_ledgers = {
        r[1].strip().upper(): r[0]
        for r in cur.execute('SELECT id, name FROM ledgers').fetchall()
    }

    def get_or_create_supplier(name: str) -> int:
        key = name.strip().upper()
        if key in existing_ledgers:
            return existing_ledgers[key]
        cur.execute(
            "INSERT INTO ledgers (name, group_id, opening, opening_type) VALUES (?, 2, 0.0, 'Cr')",
            (name.strip(),),
        )
        lid = cur.lastrowid
        existing_ledgers[key] = lid
        return lid

    # 1. Ensure all 110 item groups exist in `items`
    item_id_map = {}
    items_created = 0
    for (category, item_name), plist in groups.items():
        key = item_name.strip().upper()
        if key in existing_items:
            item_id_map[key] = existing_items[key]
        else:
            metal = detect_metal(category, item_name)
            first_ref = plist[0]['ref']
            m_pref = re.match(r'^([A-Z]+)', first_ref)
            prefix = m_pref.group(1) if m_pref else re.sub(r'[^A-Z]', '', key)[:2] or 'JW'
            details = make_item_details(category, item_name, metal, prefix)
            cur.execute(
                """INSERT INTO items (name, company, unit, pack, hsn, gst_rate, mrp, sale_rate, purchase_rate, opening_stock, details)
                   VALUES (?, '', 'GRM', '', '', 0.0, 0.0, 0.0, 0.0, 0.0, ?)""",
                (item_name.strip(), details),
            )
            iid = cur.lastrowid
            existing_items[key] = iid
            item_id_map[key] = iid
            items_created += 1

    # 2. Group pieces by (supplier, bill_no, bill_date) to create PURCHASE bills
    bill_groups = defaultdict(list)
    for p in pieces:
        iid = item_id_map[p['item_name'].strip().upper()]
        if (iid, p['ref']) in existing_batches:
            continue
        bill_groups[(p['supplier'], p['bill_no'], p['bill_date'])].append((iid, p))

    # Find next IMP bill number
    existing_imp = cur.execute("SELECT no FROM bills WHERE type='PURCHASE' AND no LIKE 'IMP%'").fetchall()
    max_imp = 0
    for (no,) in existing_imp:
        m = re.match(r'^IMP(\d+)$', str(no))
        if m:
            max_imp = max(max_imp, int(m.group(1)))

    bills_created = 0
    batches_created = 0
    for (supplier, bill_no, bill_date), entries in bill_groups.items():
        max_imp += 1
        imp_no = f'IMP{max_imp:04d}'
        party_id = get_or_create_supplier(supplier)
        cur.execute(
            """INSERT INTO bills (type, no, date, party_id, mode, gross, discount, taxable, tax, net, narration, ref_no, ref_date)
               VALUES ('PURCHASE', ?, ?, ?, 'CREDIT', 0.0, 0.0, 0.0, 0.0, 0.0, 'Excel Stock Import', ?, ?)""",
            (imp_no, bill_date, party_id, bill_no, bill_date if bill_no else ''),
        )
        bill_id = cur.lastrowid
        bills_created += 1

        for iid, p in entries:
            metal = detect_metal(p['category'], p['item_name'])
            cur.execute(
                """INSERT INTO batches (item_id, batch, expiry, mrp, rate, f_rate, purchase_rate, opening_qty, supplier, invoice_no, invoice_date)
                   VALUES (?, ?, '', 0.0, ?, ?, ?, 0.0, ?, ?, ?)""",
                (iid, p['ref'], p['avg_rate'], p['avg_rate'], p['avg_rate'], supplier, bill_no, bill_date if p['has_explicit_date'] else ''),
            )
            batch_id = cur.lastrowid
            existing_batches.add((iid, p['ref']))
            jw_json = make_jw_json(p, metal)
            cur.execute(
                """INSERT INTO bill_items (bill_id, item_id, batch, expiry, qty, free, rate, disc_pct, gst_rate, taxable, tax, amount, batch_id, mrp, jw)
                   VALUES (?, ?, ?, '', ?, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, ?, 0.0, ?)""",
                (bill_id, iid, p['ref'], p['sets'], batch_id, jw_json),
            )
            batches_created += 1

    conn.commit()
    conn.close()
    print(f'Done: items_created={items_created}, bills_created={bills_created}, batches_created={batches_created}')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--xlsx', required=True)
    ap.add_argument('--db', default='')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    run_import(args.xlsx, args.db, args.dry_run)
