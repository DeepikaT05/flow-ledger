// DAY BOOK and SALE BOOK — modelled on the MARG ERP 9+ screens: the FROM / TO period box,
// one line per bill or voucher (DATE, PARTY NAME, REMARK, DEBIT, CREDIT, TYPE), the
// REMARK / VOUCHER TOTAL footer, the Voucher Detail panel and the "0994 PRINTING" box.
// Day book shows everything that happened (sales cash or credit, receipts, contra …);
// sale book shows only the sales whose money has been received.
import { api, esc, toast, h, today, money, drcr, openWin, confirmBox, fyStart, reloadOnClose } from './ui.ts';
import { margBar, margPop } from './margui.ts';
import { pleaseRelax } from './jewelrates.ts';
import { pickParty } from './sale.ts';
import { canAction, canDelete, NO_DELETE } from './session.ts';
import { type Ledger } from './masters.ts';
import { addExportToMargBar } from './export.ts';

interface Row {
  source: 'BILL' | 'VOUCHER'; source_id: number; vtype: string; type: string; date: string; no: string;
  party: string; remark: string; narration: string; debit: number; credit: number;
  // Extended Sale Book ("SALE AS ON") fields:
  party_id?: number; walkin_name?: string; walkin_mobile?: string; walkin_address?: string;
  party_phone?: string; party_address?: string; dl_no?: string; st_no?: string;
  mode?: string; net?: number; received?: number; cash_amt?: number; credit_amt?: number;
  print_count?: number; modify_count?: number; created_at?: string; created_by_name?: string;
  item_count?: number;
  items?: { name: string; qty: number; free: number }[];
  adjustments?: { label: string; date: string; amount: number }[];
}
type Kind = 'DAY' | 'SALE';

interface TSideRow {
  particulars: string;
  type: string;
  amount: number;
}
interface TFormatSummary {
  totalSaleNet: number;
  totalSaleGross: number;
  cashSale: number;
  bankSale: number;
  creditSale: number;
  cashInTotal: number;
  bankInTotal: number;
  cashOutTotal: number;
  bankOutTotal: number;
  cashDiscountGiven: number;
  cashDiscountReceived: number;
  bankModes: { name: string; received: number; paid: number }[];
}
interface TFormatData {
  credit: TSideRow[];
  debit: TSideRow[];
  totalCredit: number;
  totalDebit: number;
  total: number;
  summary?: TFormatSummary;
}

const f2 = (n: unknown) => Number(n ?? 0).toFixed(2);
const dmy = (iso: string) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');
const dm = (iso: string) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}` : '');
const isoOf = (d: string) => { const m = d.match(/^(\d{2})-(\d{2})-(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const r2 = (n: number) => Math.round(n * 100) / 100;

// ------------------------------------------------------------------ FROM / TO box
/** DAY BOOK: FROM [date] TO [date], Selected Ledger : No / Yes (Yes → LEDGERS list). */
function periodBox(title: string, from: string, to: string, withLedger: boolean): Promise<{ from: string; to: string; ledger: Ledger | null } | null> {
  return new Promise((resolve) => {
    const p = margPop(title, '<span><b>Enter</b>-Next</span><span><b>Space/Y/N</b>-Selected Ledger</span><span><b>Esc</b>-Exit</span>', '460px');
    const box = h('div', { class: 'db-period' });
    box.innerHTML = `<div><span>FROM</span><input data-f="from" value="${dmy(from)}"><span>TO</span><input data-f="to" value="${dmy(to)}"></div>
      ${withLedger ? '<div><span>Selected Ledger :</span><span class="pick" tabindex="0" data-f="led">No</span></div>' : ''}`;
    p.body.append(box);
    const fields = [...box.querySelectorAll('[data-f]')] as HTMLElement[];
    const fromI = box.querySelector('[data-f=from]') as HTMLInputElement, toI = box.querySelector('[data-f=to]') as HTMLInputElement;
    const led = box.querySelector('[data-f=led]') as HTMLElement | null;
    let done = false;
    const finish = (v: { from: string; to: string; ledger: Ledger | null } | null) => { if (done) return; done = true; p.close(); resolve(v); };
    const go = async () => {
      const f = isoOf(fromI.value), t = isoOf(toI.value);
      if (!f || !t) { toast('Enter dates as DD-MM-YYYY', true); fromI.focus(); return; }
      if (f > t) { toast('FROM date is after TO date', true); fromI.focus(); return; }
      let ledger: Ledger | null = null;
      if (led?.textContent === 'Yes') { ledger = await pickParty(); if (!ledger) { led.focus(); return; } }
      finish({ from: f, to: t, ledger });
    };
    fromI.focus(); fromI.select();
    p.onKey = (_e, k) => {
      const el = document.activeElement as HTMLElement;
      const i = fields.indexOf(el);
      if (el === led && (k === 'Space' || k === 'Y' || k === 'N' || k === 'ArrowLeft' || k === 'ArrowRight')) {
        led.textContent = k === 'Y' ? 'Yes' : k === 'N' ? 'No' : led.textContent === 'Yes' ? 'No' : 'Yes';
        return true;
      }
      if (k === 'Enter') { if (i < fields.length - 1) { fields[i + 1].focus(); (fields[i + 1] as HTMLInputElement).select?.(); } else go(); return true; }
      if (k === 'ArrowUp' && i > 0) { fields[i - 1].focus(); return true; }
      if (k === 'Escape') { finish(null); return true; }
      return false;
    };
  });
}

// ------------------------------------------------------------------ 0994 PRINTING
interface PrintOpts { fmt: 'D' | 'S' | 'T'; total: boolean; range: boolean; page: boolean; vno: boolean; narr: boolean }
type PrintAct = 'view' | 'print' | 'excel' | 'cancel';
let lastOpts: PrintOpts = { fmt: 'T', total: true, range: true, page: true, vno: false, narr: true };

function printingBox(): Promise<{ act: PrintAct; opts: PrintOpts }> {
  return new Promise((resolve) => {
    const p = margPop('0994 PRINTING', '<span><b>Enter</b>-Next</span><span><b>Space</b>-Change</span><span><b>D/S/T</b>-Format</span><span><b>Esc</b>-Cancel</span>', '520px');
    const o: PrintOpts = { ...lastOpts };
    const yn = (b: boolean) => (b ? 'Y' : 'N');
    const box = h('div', { class: 'db-print' });
    box.innerHTML = `
      <label>Detail,Simple,T-Format</label><span class="pick" tabindex="0" data-f="fmt">${o.fmt}</span>
      <label class="sub">If Detail/Simple Format</label><span></span>
      <label class="in">Entry Total Y/N</label><span class="pick" tabindex="0" data-f="total">${yn(o.total)}</span>
      <label class="in">Date Range</label><span class="pick" tabindex="0" data-f="range">${yn(o.range)}</span>
      <label class="in">Page No.</label><span class="pick" tabindex="0" data-f="page">${yn(o.page)}</span>
      <label>Voucher No.</label><span class="pick" tabindex="0" data-f="vno">${yn(o.vno)}</span>
      <label>Narration</label><span class="pick" tabindex="0" data-f="narr">${yn(o.narr)}</span>
      <div class="btns"><button data-v="view"><u>V</u>iew</button><button data-v="print"><u>P</u>rint</button><button data-v="excel"><u>E</u>xcel</button><button data-v="cancel"><u>C</u>ancel</button></div>`;
    p.body.append(box);
    const fields = [...box.querySelectorAll('.pick, button')] as HTMLElement[];
    let done = false;
    const finish = (act: PrintAct) => { if (done) return; done = true; lastOpts = { ...o }; p.close(); resolve({ act, opts: { ...o } }); };
    box.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest('button'); if (b) finish(b.dataset.v as PrintAct); });
    const change = (el: HTMLElement, k: string) => {
      const f = el.dataset.f as keyof PrintOpts;
      if (f === 'fmt') {
        o.fmt = (['D', 'S', 'T'] as const).includes(k as any) ? (k as 'D' | 'S' | 'T') : ({ D: 'S', S: 'T', T: 'D' } as const)[o.fmt];
        el.textContent = o.fmt;
      } else {
        (o as any)[f] = k === 'Y' ? true : k === 'N' ? false : !(o as any)[f];
        el.textContent = yn((o as any)[f]);
      }
    };
    fields[0].focus();
    p.onKey = (_e, k) => {
      const el = document.activeElement as HTMLElement;
      const i = fields.indexOf(el);
      if (el instanceof HTMLButtonElement) {
        if (k === 'ArrowRight' || k === 'Tab') { fields[Math.min(fields.length - 1, i + 1)].focus(); return true; }
        if (k === 'ArrowLeft') { fields[Math.max(0, i - 1)].focus(); return true; }
        if (k === 'Enter') { finish(el.dataset.v as PrintAct); return true; }
        const hit = ({ V: 'view', P: 'print', E: 'excel', C: 'cancel' } as Record<string, PrintAct>)[k];
        if (hit) { finish(hit); return true; }
      } else if (i >= 0) {
        if (k === 'Enter' || k === 'ArrowDown' || k === 'Tab') { fields[i + 1].focus(); return true; }
        if (k === 'ArrowUp') { fields[Math.max(0, i - 1)].focus(); return true; }
        const fmtKey = el.dataset.f === 'fmt' && ['D', 'S', 'T'].includes(k);
        if (k === 'Space' || k === 'ArrowLeft' || k === 'ArrowRight' || fmtKey || (el.dataset.f !== 'fmt' && (k === 'Y' || k === 'N'))) { change(el, k); return true; }
      }
      if (k === 'Escape') { finish('cancel'); return true; }
      return true;
    };
  });
}

/** Authentic MARG ERP 9+ T-Format Day Book (CREDIT on left, DEBIT on right, CR = DR balanced). */
function tformatHtml(title: string, company: any, from: string, to: string, data: TFormatData, _o: PrintOpts) {
  const credits = data.credit ?? [];
  const debits = data.debit ?? [];
  const maxLen = Math.max(credits.length, debits.length);
  const rowsHtml: string[] = [];
  for (let i = 0; i < maxLen; i++) {
    const c = credits[i];
    const d = debits[i];
    rowsHtml.push(`<tr>
      <td style="padding:2px 4px; overflow:hidden; text-overflow:ellipsis;">${c ? esc(c.particulars) : ''}</td>
      <td style="padding:2px 4px; text-align:center;">${c ? esc(c.type) : ''}</td>
      <td style="padding:2px 4px; text-align:right;">${c ? f2(c.amount) : ''}</td>
      <td style="border-left:1px dashed #666; padding:0 3px;"></td>
      <td style="padding:2px 4px; overflow:hidden; text-overflow:ellipsis;">${d ? esc(d.particulars) : ''}</td>
      <td style="padding:2px 4px; text-align:center;">${d ? esc(d.type) : ''}</td>
      <td style="padding:2px 4px; text-align:right;">${d ? f2(d.amount) : ''}</td>
    </tr>`);
  }

  const dateStr = from === to ? dmy(from) : `${dmy(from)} to ${dmy(to)}`;
  const addr = [company.address1, company.address2].filter(Boolean).join(' ');

  return `<div style="font-family:'Courier New', Consolas, monospace; font-size:12.5px; line-height:1.45; color:#000; background:#fff; padding:12px;">
    <div style="text-align:center; font-weight:bold; font-size:16px;">${esc(company.name.toUpperCase())}</div>
    ${addr ? `<div style="text-align:center; font-size:12px;">${esc(addr)}${company.phone ? ` ${esc(company.phone)}` : ''}</div>` : ''}
    ${company.phone ? `<div style="text-align:center; font-size:12px;">Phone : ${esc(company.phone)}</div>` : ''}
    ${company.gstin ? `<div style="text-align:center; font-size:12px;">GSTIN : ${esc(company.gstin)}</div>` : ''}
    <div style="text-align:center; font-weight:bold; font-size:14px; margin-top:8px;">${esc(title)}</div>
    <div style="display:flex; justify-content:space-between; align-items:center; margin:4px 0 6px;">
      <span style="visibility:hidden">Page No.....1</span>
      <span style="font-weight:bold;">${dateStr}</span>
      <span>Page No.....1</span>
    </div>
    <table style="width:100%; border-collapse:collapse; font-size:12px; table-layout:fixed;">
      <colgroup>
        <col style="width:31%;">
        <col style="width:7%;">
        <col style="width:11%;">
        <col style="width:2%;">
        <col style="width:31%;">
        <col style="width:7%;">
        <col style="width:11%;">
      </colgroup>
      <thead>
        <tr style="border-top:1px dashed #333; border-bottom:1px dashed #333; font-weight:bold;">
          <th style="text-align:left; padding:4px;">PARTICULARS</th>
          <th style="text-align:center; padding:4px;">TYPE</th>
          <th style="text-align:right; padding:4px;">CREDIT</th>
          <th style="border-left:1px dashed #666; padding:0 3px;"></th>
          <th style="text-align:left; padding:4px;">PARTICULARS</th>
          <th style="text-align:center; padding:4px;">TYPE</th>
          <th style="text-align:right; padding:4px;">DEBIT</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml.join('')}
        <tr style="border-top:1px dashed #333; border-bottom:1px dashed #333; font-weight:bold;">
          <td colspan="2" style="text-align:right; padding:5px 4px;">Total</td>
          <td style="text-align:right; padding:5px 4px;">${f2(data.totalCredit)}</td>
          <td style="border-left:1px dashed #666; padding:0 3px;"></td>
          <td colspan="2" style="text-align:right; padding:5px 4px;">Total</td>
          <td style="text-align:right; padding:5px 4px;">${f2(data.totalDebit)}</td>
        </tr>
      </tbody>
    </table>
    ${data.summary ? (() => {
      const s = data.summary;
      const sumRow = (label: string, val: string, bold = false) =>
        `<tr style="${bold ? 'font-weight:bold;border-top:1px dashed #333;' : ''}"><td style="padding:2px 6px;">${label}</td><td style="padding:2px 6px;text-align:right;">${val}</td></tr>`;
      return `<div style="margin-top:14px; border:1px dashed #333; padding:6px 10px;">
        <div style="font-weight:bold; font-size:12px; border-bottom:1px dashed #666; padding-bottom:3px; margin-bottom:4px;">DAY END SUMMARY (PAYMENT MODE &amp; DISCOUNT BREAKUP)</div>
        <div style="display:flex; gap:24px; flex-wrap:wrap; font-size:12px;">
          <table style="border-collapse:collapse; flex:1; min-width:240px;">
            ${sumRow('Total Sale (Net)', f2(s.totalSaleNet), true)}
            ${sumRow('Cash Received (Sales)', f2(s.cashSale))}
            ${sumRow('Bank / PhonePe / UPI (Sales)', f2(s.bankSale))}
            ${sumRow('Credit Sales (Party)', f2(s.creditSale))}
            ${sumRow('Cash Discount Given', f2(s.cashDiscountGiven))}
            ${s.cashDiscountReceived > 0 ? sumRow('Cash Discount Received', f2(s.cashDiscountReceived)) : ''}
          </table>
          <table style="border-collapse:collapse; flex:1; min-width:240px;">
            ${sumRow('Total Cash Received (In)', f2(s.cashInTotal), true)}
            ${sumRow('Total Bank / Online Received (In)', f2(s.bankInTotal))}
            ${s.bankModes.map((m) => sumRow(`&nbsp;&nbsp;&bull; ${esc(m.name)}`, `In: ${f2(m.received)}${m.paid > 0 ? ` | Out: ${f2(m.paid)}` : ''}`)).join('')}
            ${(s.cashOutTotal > 0 || s.bankOutTotal > 0) ? sumRow('Total Cash Paid (Out)', f2(s.cashOutTotal)) : ''}
            ${s.bankOutTotal > 0 ? sumRow('Total Bank Paid (Out)', f2(s.bankOutTotal)) : ''}
          </table>
        </div>
      </div>`;
    })() : ''}
    <div style="text-align:center; margin-top:16px; font-weight:bold; font-size:12px;">*** End of Report ***</div>
  </div>`;
}

function downloadTFormatCsv(name: string, data: TFormatData) {
  const credits = data.credit ?? [];
  const debits = data.debit ?? [];
  const maxLen = Math.max(credits.length, debits.length);
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines: string[][] = [
    ['PARTICULARS', 'TYPE', 'CREDIT', 'PARTICULARS', 'TYPE', 'DEBIT'],
  ];
  for (let i = 0; i < maxLen; i++) {
    const c = credits[i];
    const d = debits[i];
    lines.push([
      c ? c.particulars : '',
      c ? c.type : '',
      c ? f2(c.amount) : '',
      d ? d.particulars : '',
      d ? d.type : '',
      d ? f2(d.amount) : '',
    ]);
  }
  lines.push(['Total', '', f2(data.totalCredit), 'Total', '', f2(data.totalDebit)]);
  if (data.summary) {
    const s = data.summary;
    lines.push(['']);
    lines.push(['DAY END SUMMARY', 'AMOUNT']);
    lines.push(['Total Sale (Net)', f2(s.totalSaleNet)]);
    lines.push(['Cash Received (Sales)', f2(s.cashSale)]);
    lines.push(['Bank / PhonePe / UPI (Sales)', f2(s.bankSale)]);
    lines.push(['Credit Sales (Party)', f2(s.creditSale)]);
    lines.push(['Cash Discount Given', f2(s.cashDiscountGiven)]);
    if (s.cashDiscountReceived > 0) lines.push(['Cash Discount Received', f2(s.cashDiscountReceived)]);
    lines.push(['Total Cash Received (In)', f2(s.cashInTotal)]);
    lines.push(['Total Bank / Online Received (In)', f2(s.bankInTotal)]);
    for (const m of s.bankModes) {
      lines.push([`Bank: ${m.name} (In)`, f2(m.received)]);
      if (m.paid > 0) lines.push([`Bank: ${m.name} (Out)`, f2(m.paid)]);
    }
    if (s.cashOutTotal > 0) lines.push(['Total Cash Paid (Out)', f2(s.cashOutTotal)]);
    if (s.bankOutTotal > 0) lines.push(['Total Bank Paid (Out)', f2(s.bankOutTotal)]);
  }
  const csvContent = lines.map((r) => r.map(q).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csvContent], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** The printed / viewed book in Simple or Detail format. */
function bookHtml(title: string, company: any, from: string, to: string, rows: Row[], o: PrintOpts) {
  const dr = r2(rows.reduce((s, r) => s + r.debit, 0)), cr = r2(rows.reduce((s, r) => s + r.credit, 0));
  const head = `<h2>${esc(company.name)}</h2><div style="text-align:center">${esc(`${company.address1 ?? ''} ${company.address2 ?? ''}`)}</div>
    <h3 style="text-align:center;margin:6px 0">${esc(title)}${o.range ? ` &nbsp; ${dmy(from)} to ${dmy(to)}` : ''}</h3>
    ${o.page ? '<style>@page { @bottom-right { content: "Page " counter(page); font: 11px monospace; } }</style>' : ''}`;
  const remark = (r: Row) => esc([o.vno ? r.no : '', o.narr ? (r.narration || (r.source === 'BILL' ? r.remark : '')) : (r.source === 'BILL' ? r.remark : '')].filter(Boolean).join(' '));
  const simple = o.fmt === 'S';
  return `${head}<table class="grid"><tr><th>Date</th><th>Party Name</th>${simple ? '' : '<th>Remark</th>'}<th class="n">Debit</th><th class="n">Credit</th><th>Type</th></tr>
    ${rows.map((r) => `<tr><td>${dm(r.date)}</td><td>${esc(r.party)}</td>${simple ? '' : `<td>${remark(r)}</td>`}
      <td class="n">${r.debit ? money(r.debit) : ''}</td><td class="n">${r.credit ? money(r.credit) : ''}</td><td>${esc(r.type)}</td></tr>`).join('')}
    ${o.total ? `<tr class="total"><td colspan="${simple ? 2 : 3}"><b>Total (${rows.length} entries)</b></td><td class="n"><b>${money(dr)} Dr</b></td><td class="n"><b>${money(cr)} Cr</b></td><td></td></tr>
    <tr class="total" style="background:#f0f4f8"><td colspan="${simple ? 2 : 3}"><b>Net Closing Balance</b></td><td colspan="2" class="n"><b>${drcr(dr - cr)}</b></td><td></td></tr>` : ''}</table>`;
}

function downloadCsv(name: string, rows: Row[]) {
  const dr = r2(rows.reduce((s, r) => s + r.debit, 0)), cr = r2(rows.reduce((s, r) => s + r.credit, 0));
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    ['Date', 'Party Name', 'Remark', 'Voucher No', 'Debit', 'Credit', 'Type'].map(q).join(','),
    ...rows.map((r) => [dmy(r.date), r.party, r.narration || r.remark, r.no, r.debit ? f2(r.debit) : '', r.credit ? f2(r.credit) : '', r.type].map(q).join(',')),
    ['Total', '', '', '', `${f2(dr)} Dr`, `${f2(cr)} Cr`, ''].map(q).join(','),
    ['Net Closing Balance', '', '', '', drcr(dr - cr), '', ''].map(q).join(','),
  ];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

type SaleBillType = 'ALL' | 'CASH' | 'CREDIT' | 'COUNTER_SALE' | 'SALE_CHALLAN' | 'SALE_RETURN';
interface SaleModifyFilter {
  billNo: string; modeFor: 'Edit' | 'View' | 'Delete'; from: string; to: string;
  ledger: Ledger | null; billType: SaleBillType; more: boolean; minAmt: string; maxAmt: string;
}

/** SALE BOOK → MODIFY dialog (Screenshot 1): No. ?, For, Period, From..To, Filter, Bill Type, More. "All Time" = the open financial year. */
function saleModifyBox(from: string, to: string, fy: string): Promise<SaleModifyFilter | null> {
  return new Promise((resolve) => {
    const p = margPop('MODIFY', '<span><b>Enter</b>-Next</span><span><b>Esc</b>-Exit</span>', '470px');
    const box = h('div', { class: 'sb-modify' });
    box.innerHTML = `
      <div class="sb-mod-grid">
        <span>No. ?</span><span>:</span><input data-f="no" placeholder="All Bills" class="sb-mod-no">
        <span>For</span><span>:</span><select data-f="for"><option>Edit</option><option>View</option><option>Delete</option></select>
        <select data-f="preset"><option value="custom">Custom</option><option value="today">Today</option><option value="month">This Month</option><option value="year">This Year</option><option value="all">All Time</option></select><span>:</span><input data-f="from" value="${dmy(from)}" class="sb-mod-dt">
        <span class="r">To</span><span>:</span><input data-f="to" value="${dmy(to)}" class="sb-mod-dt">
        <span>Filter</span><span>:</span><select data-f="filter"><option value="ALL">All Ledger</option><option value="ONE">Selected Ledger</option></select>
        <span>Bill Type</span><span>:</span><select data-f="btype"><option value="ALL">All</option><option value="CASH">Cash</option><option value="CREDIT">Credit</option><option value="COUNTER_SALE">Counter Sale</option><option value="SALE_CHALLAN">Sale Challan</option><option value="SALE_RETURN">Sale Return</option></select>
        <span>More</span><span>:</span><select data-f="more" style="width:72px;"><option value="No">No</option><option value="Yes">Yes</option></select>
      </div>
      <div class="sb-mod-more" style="display:none">
        <span>Min Amt</span><span>:</span><input data-f="min" type="number" step="0.01" placeholder="0.00">
        <span>Max Amt</span><span>:</span><input data-f="max" type="number" step="0.01" placeholder="Any">
      </div>`;
    p.body.append(box);
    const noI = box.querySelector('[data-f=no]') as HTMLInputElement;
    const forS = box.querySelector('[data-f=for]') as HTMLSelectElement;
    const preS = box.querySelector('[data-f=preset]') as HTMLSelectElement;
    const fromI = box.querySelector('[data-f=from]') as HTMLInputElement;
    const toI = box.querySelector('[data-f=to]') as HTMLInputElement;
    const filtS = box.querySelector('[data-f=filter]') as HTMLSelectElement;
    const btypeS = box.querySelector('[data-f=btype]') as HTMLSelectElement;
    const moreS = box.querySelector('[data-f=more]') as HTMLSelectElement;
    const moreBox = box.querySelector('.sb-mod-more') as HTMLElement;
    const minI = box.querySelector('[data-f=min]') as HTMLInputElement;
    const maxI = box.querySelector('[data-f=max]') as HTMLInputElement;

    const getFields = () => (moreS.value === 'Yes'
      ? [noI, forS, preS, fromI, toI, filtS, btypeS, moreS, minI, maxI]
      : [noI, forS, preS, fromI, toI, filtS, btypeS, moreS]) as HTMLElement[];

    preS.addEventListener('change', () => {
      const t = today();
      if (preS.value === 'today') { fromI.value = dmy(t); toI.value = dmy(t); }
      else if (preS.value === 'month') { fromI.value = dmy(`${t.slice(0, 7)}-01`); toI.value = dmy(t); }
      else if (preS.value === 'year') {
        const y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7));
        fromI.value = dmy(`${m < 4 ? y - 1 : y}-04-01`);
        toI.value = dmy(t);
      } else if (preS.value === 'all') {
        fromI.value = dmy(fy);
        toI.value = `31-03-${Number(fy.slice(0, 4)) + 1}`;
      }
    });
    moreS.addEventListener('change', () => {
      moreBox.style.display = moreS.value === 'Yes' ? 'grid' : 'none';
    });

    let done = false;
    const finish = (v: SaleModifyFilter | null) => { if (done) return; done = true; p.close(); resolve(v); };
    const go = async () => {
      const f = isoOf(fromI.value), t = isoOf(toI.value);
      if (!f || !t) { toast('Enter dates as DD-MM-YYYY', true); fromI.focus(); return; }
      if (f > t) { toast('FROM date is after TO date', true); fromI.focus(); return; }
      let ledger: Ledger | null = null;
      if (filtS.value === 'ONE') { ledger = await pickParty(); if (!ledger) { filtS.focus(); return; } }
      finish({
        billNo: noI.value.trim().toUpperCase(),
        modeFor: forS.value as 'Edit' | 'View' | 'Delete',
        from: f, to: t, ledger,
        billType: btypeS.value as SaleBillType,
        more: moreS.value === 'Yes',
        minAmt: minI.value.trim(),
        maxAmt: maxI.value.trim(),
      });
    };
    noI.focus();
    p.onKey = (_e, k) => {
      const fields = getFields();
      const el = document.activeElement as HTMLElement;
      const i = fields.indexOf(el);
      if (k === 'Enter') {
        // A ready-made period has filled both dates already: go on to Filter.
        if (el === preS && preS.value !== 'custom') { filtS.focus(); return true; }
        if (i >= 0 && i < fields.length - 1) {
          fields[i + 1].focus();
          (fields[i + 1] as HTMLInputElement).select?.();
        } else go();
        return true;
      }
      if (k === 'ArrowUp' && el.tagName !== 'SELECT' && i > 0) { fields[i - 1].focus(); return true; }
      if (k === 'Escape') { finish(null); return true; }
      return false;
    };
  });
}

// ------------------------------------------------------------------ SALE AS ON (MARG Sale Book)
async function saleBookScreen(saleFilter: SaleModifyFilter) {
  let from = saleFilter.from;
  let to = saleFilter.to;
  const ledger = saleFilter.ledger;
  const billNoFilter = saleFilter.billNo;
  const billType = saleFilter.billType;
  const modeFor = saleFilter.modeFor;
  const minAmt = saleFilter.more ? saleFilter.minAmt : '';
  const maxAmt = saleFilter.more ? saleFilter.maxAmt : '';
  const relaxed = pleaseRelax();
  const company = await api<any>('/company').catch((e) => { relaxed(); throw e; });

  const w = openWin(`SALE AS ON ${dmy(to)}`, 'full', '');
  w.el.classList.add('marg');
  w.setFoot('<span><b>F2/Tab</b>-Detail</span><span><b>F3</b>-Sale</span><span><b>F4</b>-Date</span><span><b>F5</b>-Index</span><span><b>F6</b>-Status</span><span><b>Ins/F8</b>-Edit</span><span><b>F10</b>-Print</span><span><b>Del</b>-Delete</span><span><b>Alt+X</b>-CSV</span><span><b>Esc</b>-Exit</span>');

  const screen = h('div', { class: 'sb-screen' });
  const bar = margBar(`SALE AS ON ${dmy(to)}`);
  const setBarTitle = (t: string) => { const sp = bar.querySelector('.marg-bar-title'); if (sp) sp.textContent = t; };
  let allRows: Row[] = [];
  let rows: Row[] = [];
  let sel = 0;
  let showDetail = true;
  let sortMode: 'DATE' | 'PARTY' | 'AMOUNT' | 'NO' = 'DATE';

  const exportCsvNow = () => {
    downloadCsv(`SALE_BOOK_${from}_${to}.csv`, rows);
    toast('CSV file downloaded');
  };
  addExportToMargBar(bar, { onCsv: exportCsvNow, onPdf: () => printFlow() });

  screen.innerHTML = `
    <div class="sb-main">
      <div class="sb-cols">
        <span>NO.</span><span>DATE</span><span>MOBILE</span><span>PATIENT</span><span>TYPE</span>
        <span class="n">AMOUNT</span>
        <span class="sb-prn-h"><b>PRINTS</b><small>Total Modify Curr.</small></span>
        <span class="sb-upl-h">Upload<br>Server</span>
      </div>
      <div class="sb-rows"></div>
      <div class="sb-find"><span>Find ? &gt;&gt;</span><span class="brk">[</span><input class="sb-find-in" autocomplete="off" spellcheck="false"><span class="brk">]</span><span class="sb-cnt"></span></div>
      <div class="sb-foot">
        <div class="sb-fl">
          <div class="sb-party-nm"></div>
          <div class="sb-kv"><span>Ph. :</span><b class="sb-ph"></b></div>
          <div class="sb-kv-row"><span>DL.No: <b class="sb-dl"></b></span><span>ST.No.: <b class="sb-st"></b></span></div>
        </div>
        <div class="sb-fr">
          <div class="sb-kv"><span>Dr.Detail</span><span>:</span><b></b></div>
          <div class="sb-kv"><span>Patient</span><span>:</span><b class="sb-pat"></b></div>
          <div class="sb-kv"><span>Address</span><span>:</span><b class="sb-addr"></b></div>
          <div class="sb-kv"><span>User ID</span><span>:</span><b class="sb-uid"></b></div>
          <div class="sb-kv sb-split"><span>Credit</span><span>:</span><b class="sb-cr"></b><span class="lbl-cash">Cash</span><span>:</span><b class="sb-ca"></b></div>
        </div>
      </div>
    </div>
    <aside class="sb-detail" style="display:none">
      <div class="sb-det-head"><span>USER</span><span>DATE</span><span>TIME</span></div>
      <div class="sb-det-body"></div>
    </aside>`;
  screen.prepend(bar);
  w.body.append(screen);

  const rowsBox = screen.querySelector('.sb-rows') as HTMLElement;
  const findIn = screen.querySelector('.sb-find-in') as HTMLInputElement;
  const detAside = screen.querySelector('.sb-detail') as HTMLElement;
  const detBody = screen.querySelector('.sb-det-body') as HTMLElement;

  const shortParty = (r: Row) => {
    const nm = (r.party || '').trim().toUpperCase();
    return nm.length > 6 ? nm.slice(0, 6) : nm;
  };
  const timeOf = (ts?: string) => (ts && ts.length >= 16 ? ts.slice(11, 16) : '');

  function renderDetail() {
    screen.classList.toggle('with-detail', showDetail);
    detAside.style.display = showDetail ? 'flex' : 'none';
    if (!showDetail) return;
    const r = rows[sel];
    if (!r) { detBody.innerHTML = ''; return; }
    const userLabel = (r.created_by_name || 'USER').toUpperCase();
    const tStr = timeOf(r.created_at);
    const adjs = r.adjustments ?? [];
    const items = r.items ?? [];
    detBody.innerHTML = `
      <div class="sb-det-sub">CREATED BY</div>
      <div class="sb-det-row3"><span>${esc(userLabel)}</span><span>${dmy(r.date)}</span><span>${esc(tStr)}</span></div>
      <div class="sb-det-bar">BILL DETAIL</div>
      <div class="sb-det-line">Amount:${f2(r.net ?? r.debit)}</div>
      <div class="sb-det-line">Email : No Sms/wp : No</div>
      <div class="sb-det-bar">OUTSTANDING ADJUSTMENT</div>
      ${adjs.map((a) => `<div class="sb-det-adj"><span>${esc(a.label)}</span><span>${dmy(a.date)}</span><span class="n">${f2(a.amount)}</span></div>`).join('')}
      <div class="sb-det-bar">ITEM DETAIL</div>
      ${items.map((it) => `<div class="sb-det-line">${it.qty}${it.free ? `+${it.free}` : ''}-${esc(it.name)}</div>`).join('')}`;
  }

  function renderFooter() {
    const r = rows[sel];
    (screen.querySelector('.sb-party-nm') as HTMLElement).textContent = r ? r.party.toUpperCase() : '';
    (screen.querySelector('.sb-ph') as HTMLElement).textContent = r ? (r.walkin_mobile || r.party_phone || '') : '';
    (screen.querySelector('.sb-dl') as HTMLElement).textContent = r?.dl_no ?? '';
    (screen.querySelector('.sb-st') as HTMLElement).textContent = r?.st_no ?? '';
    (screen.querySelector('.sb-pat') as HTMLElement).textContent = r?.walkin_name ?? '';
    (screen.querySelector('.sb-addr') as HTMLElement).textContent = r ? (r.walkin_address || r.party_address || '') : '';
    const uidEl = screen.querySelector('.sb-uid') as HTMLElement;
    uidEl.textContent = r ? `${(r.created_by_name || 'USER').toUpperCase()}${timeOf(r.created_at) ? ` At ${timeOf(r.created_at)}` : ''} Item ${r.item_count ?? 0}` : '';
    (screen.querySelector('.sb-cr') as HTMLElement).textContent = r ? f2(r.credit_amt ?? 0) : '';
    (screen.querySelector('.sb-ca') as HTMLElement).textContent = r ? f2(r.cash_amt ?? 0) : '';
    (screen.querySelector('.sb-cnt') as HTMLElement).textContent = `Bills: ${rows.length} | Total: ${f2(rows.reduce((s, x) => s + Number(x.net ?? x.debit), 0))}`;
  }

  function draw() {
    // MARG shows the date of the last bill in the list, not the end of the period asked for.
    const asOn = allRows.reduce((d, r) => (r.date > d ? r.date : d), '') || to;
    setBarTitle(`SALE AS ON ${dmy(asOn)}${ledger ? ` - ${ledger.name.toUpperCase()}` : ''}${billType !== 'ALL' ? ` [${billType}]` : ''}`);
    rowsBox.innerHTML = rows.length ? rows.map((r, i) => {
      const mobileCol = r.walkin_mobile || (r.party.toUpperCase() === 'CASH' ? 'CASH' : r.party.toUpperCase());
      const patientCol = r.walkin_name || (r.walkin_mobile ? r.party.toUpperCase() : '');
      const prnTotal = r.print_count ? String(r.print_count) : '-';
      const prnMod = r.modify_count ? String(r.modify_count) : '';
      return `<div class="sb-r${i === sel ? ' sel' : ''}" data-i="${i}">
        <span>${esc(r.no)}</span>
        <span>${dm(r.date)}</span>
        <span>${esc(mobileCol)}</span>
        <span>${esc(patientCol)}</span>
        <span class="sb-type"><span>${esc(shortParty(r))}</span><b>${esc(r.mode || 'CREDIT')}</b></span>
        <span class="n">${f2(r.net ?? r.debit)}</span>
        <span class="sb-prn"><span>${prnTotal}</span><span>${prnMod}</span><span></span></span>
        <span class="sb-upl">[x]</span>
      </div>`;
    }).join('') : '<div class="empty">No sale bills in this period</div>';
    rowsBox.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    renderFooter();
    renderDetail();
  }

  function applyFind() {
    const q = findIn.value.trim().toLowerCase();
    let list = !q ? [...allRows] : allRows.filter((r) =>
      `${r.no} ${r.party} ${r.walkin_name ?? ''} ${r.walkin_mobile ?? ''} ${r.party_phone ?? ''} ${r.net ?? r.debit} ${r.mode ?? ''}`
        .toLowerCase().includes(q));
    if (sortMode === 'PARTY') list.sort((a, b) => a.party.localeCompare(b.party) || a.date.localeCompare(b.date));
    else if (sortMode === 'AMOUNT') list.sort((a, b) => Number(b.net ?? b.debit) - Number(a.net ?? a.debit));
    else if (sortMode === 'NO') list.sort((a, b) => a.no.localeCompare(b.no));
    rows = list;
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    draw();
  }

  let loaded = false;
  /** Reload the list. The cursor starts on the last bill and afterwards stays on the bill it was on. */
  async function load() {
    const keep = rows[sel]?.source_id;
    const qs = new URLSearchParams({ from, to, billType });
    if (ledger) qs.set('ledger', String(ledger.id));
    if (billNoFilter) qs.set('billNo', billNoFilter);
    if (minAmt) qs.set('minAmt', minAmt);
    if (maxAmt) qs.set('maxAmt', maxAmt);
    try {
      allRows = await api<Row[]>(`/reports/sale-book?${qs.toString()}`);
      if (!loaded) sel = Math.max(0, allRows.length - 1);
      loaded = true;
      applyFind();
      const at = rows.findIndex((r) => r.source_id === keep);
      if (at >= 0 && at !== sel) { sel = at; draw(); }
    } catch (e) {
      toast((e as Error).message || 'Could not load Sale Book', true);
      allRows = [];
      applyFind();
    }
  }

  async function printFlow() {
    const { act, opts } = await printingBox();
    if (act === 'cancel') return;
    if (opts.fmt === 'T') {
      const tdata = await api<TFormatData>(`/reports/day-book-tformat?from=${from}&to=${to}${ledger ? `&ledger=${ledger.id}` : ''}`);
      if (act === 'excel') { downloadTFormatCsv(`SALE_BOOK_TFormat_${from}_${to}.csv`, tdata); toast('CSV file downloaded'); return; }
      const html = tformatHtml('SALE BOOK', company, from, to, tdata, opts);
      if (act === 'view') {
        const pv = openWin('View - SALE BOOK', 'wide', '<span><b>Ctrl+P</b> Print</span><span><b>Esc</b> Close</span>');
        pv.body.append(h('div', { class: 'print-area' }, html));
        pv.onKey = (_e, k) => { if (k === 'Ctrl+P') { import('./billing.ts').then((m) => m.printHtml(html, 1)); return true; } return false; };
        return;
      }
      (await import('./billing.ts')).printHtml(html, 1);
      return;
    }
    if (act === 'excel') { downloadCsv(`SALE_BOOK_${from}_${to}.csv`, rows); toast('CSV file downloaded'); return; }
    const html = bookHtml('SALE BOOK', company, from, to, rows, opts);
    if (act === 'view') {
      const pv = openWin('View - SALE BOOK', 'wide', '<span><b>Ctrl+P</b> Print</span><span><b>Esc</b> Close</span>');
      pv.body.append(h('div', { class: 'print-area' }, html));
      pv.onKey = (_e, k) => { if (k === 'Ctrl+P') { import('./billing.ts').then((m) => m.printHtml(html, 1)); return true; } return false; };
      return;
    }
    (await import('./billing.ts')).printHtml(html, 1);
  }

  function openBill(r: Row, directEdit = false) {
    if (modeFor === 'Delete' && !directEdit) { remove(r); return; }
    if (directEdit) {
      if (!canAction(`bill.list:${r.vtype}`)) { toast('Access denied — your role cannot modify bills', true); return; }
      import('./sale.ts').then((m) => m.saleEntry(r.vtype, r.source_id, () => load()));
      return;
    }
    const bills = [...new Map(rows.map((x) => [x.source_id, { id: x.source_id, type: x.vtype }])).values()];
    const at = bills.findIndex((x) => x.id === r.source_id);
    import('./billview.ts').then((m) => m.billAlteration(bills, at, () => load()));
  }

  async function remove(r: Row) {
    if (!canDelete()) { toast(NO_DELETE, true); return; }
    const what = `Bill ${r.no ?? ''}${r.party ? ` (${r.party})` : ''}`;
    if (!(await confirmBox(`Delete ${what} ?`, false))) return;
    try {
      await api(`/bills/${r.source_id}`, { method: 'DELETE' });
      toast(`${what} deleted`);
      load();
    } catch (err) { toast((err as Error).message, true); }
  }

  const toggleDetail = () => { showDetail = !showDetail; renderDetail(); };
  const cycleSort = () => {
    const order: ('DATE' | 'PARTY' | 'AMOUNT' | 'NO')[] = ['DATE', 'PARTY', 'AMOUNT', 'NO'];
    sortMode = order[(order.indexOf(sortMode) + 1) % order.length];
    toast(`Sorted by ${sortMode}`);
    applyFind();
  };

  findIn.addEventListener('input', applyFind);
  rowsBox.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null;
    if (el) { sel = Number(el.dataset.i); draw(); }
  });
  rowsBox.addEventListener('dblclick', (e) => {
    const el = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null;
    if (el) { sel = Number(el.dataset.i); draw(); if (rows[sel]) openBill(rows[sel]); }
  });
  w.el.querySelector('.win-foot')?.addEventListener('click', (e) => {
    const txt = (e.target as HTMLElement).closest('span')?.textContent || '';
    if (txt.includes('Detail')) toggleDetail();
    else if (txt.includes('Sale')) import('./sale.ts').then((m) => m.saleEntry('SALE', undefined, () => load()));
    else if (txt.includes('Date')) periodBox('SALE BOOK', from, to, false).then((p) => { if (p) { from = p.from; to = p.to; load(); } });
    else if (txt.includes('Index')) cycleSort();
    else if (txt.includes('Edit') && rows[sel]) openBill(rows[sel], true);
    else if (txt.includes('Print')) printFlow();
    else if (txt.includes('Delete') && rows[sel]) remove(rows[sel]);
    else if (txt.includes('CSV')) exportCsvNow();
    else if (txt.includes('Exit')) w.close();
  });

  w.onKey = (_e, k) => {
    const page = Math.max(1, Math.floor(rowsBox.clientHeight / 24) - 1);
    const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
    if (k in step && rows.length) { sel = Math.min(rows.length - 1, Math.max(0, sel + step[k])); draw(); return true; }
    if (k === 'Home' || k === 'Ctrl+Home') { sel = 0; draw(); return true; }
    if (k === 'End' || k === 'Ctrl+End') { sel = Math.max(0, rows.length - 1); draw(); return true; }
    if (k === 'F2' || k === 'Tab') { toggleDetail(); return true; }
    if (k === 'F3') { import('./sale.ts').then((m) => m.saleEntry('SALE', undefined, () => load())); return true; }
    if (k === 'F4') { periodBox('SALE BOOK', from, to, false).then((p) => { if (p) { from = p.from; to = p.to; load(); } }); return true; }
    if (k === 'F5') { cycleSort(); return true; }
    if (k === 'F6' && rows[sel]) { toast(`${rows[sel].no} · ${rows[sel].mode} · Print: ${rows[sel].print_count ?? 0} · Mod: ${rows[sel].modify_count ?? 0}`); return true; }
    if ((k === 'Insert' || k === 'F8') && rows[sel]) { openBill(rows[sel], true); return true; }
    if (k === 'F10' || k === 'Ctrl+P') { printFlow(); return true; }
    if (k === 'Alt+X') { exportCsvNow(); return true; }
    if (k === 'Enter' && rows[sel]) { openBill(rows[sel], false); return true; }
    if (k === 'Delete' && rows[sel]) { remove(rows[sel]); return true; }
    if (k.length === 1 && !_e.ctrlKey && !_e.altKey && document.activeElement !== findIn) {
      findIn.focus();
      return false;
    }
    return false;
  };

  await load().finally(relaxed);
}

// ------------------------------------------------------------------ the screen
export async function bookScreen(kind: Kind) {
  const title = kind === 'DAY' ? 'DAY BOOK' : 'SALE BOOK';
  const t = today();
  if (kind === 'SALE') {
    const co = await api<any>('/company').catch(() => null);
    const saleFilter = await saleModifyBox(t, t, /^\d{4}-/.test(co?.fy_start ?? '') ? co.fy_start : fyStart());
    if (!saleFilter) return;
    return saleBookScreen(saleFilter);
  }
  const per = await periodBox(title, t, t, true);
  if (!per) return;
  let from = per.from;
  let to = per.to;
  const ledger = per.ledger;
  const company = await api<any>('/company');

  const w = openWin(title, 'full', '');
  w.el.classList.add('marg');
  w.setFoot('<span><b>F2</b>-Dt</span><span><b>F4</b>-Nar</span><span><b>F7</b>-T-Format</span><span><b>Enter</b>-Bill / Voucher</span><span><b>Del</b>-Delete</span><span><b>Alt+X</b>-Export CSV</span><span><b>F10/Ctrl+P</b>-Print</span><span><b>Esc</b>-Exit</span>');
  const screen = h('div', { class: 'db-screen' });
  screen.innerHTML = `
    <div class="db-main">
      <div class="db-top"><span class="co">${esc(company.name)}${ledger ? ` : ${esc(ledger.name.toUpperCase())}` : ''}</span><span class="per"></span></div>
      <div class="db-cols"><span>DATE</span><span>PARTY NAME</span><span>REMARK</span><span class="n">DEBIT</span><span class="n">CREDIT</span><span class="n">TYPE</span></div>
      <div class="db-rows"></div>
      <div class="db-foot">
        <div><span class="k">REMARK :</span><div class="rm"></div></div>
        <div class="tot">
          <div class="tot-row"><span class="k">VOUCHER TOTAL :</span><b class="dr"></b><b class="cr"></b></div>
          <div class="tot-row"><span class="k">NET CLOSING :</span><b class="net"></b></div>
        </div>
      </div>
    </div>
    <div class="db-detail"></div>`;
  const exportCsvNow = () => {
    downloadCsv(`${title.replace(/\s+/g, '_')}_${from}_${to}.csv`, rows);
    toast('CSV file downloaded');
  };
  const bar = margBar(title);
  addExportToMargBar(bar, { onCsv: exportCsvNow, onPdf: () => printFlow() });
  screen.prepend(bar);
  w.body.append(screen);
  const rowsBox = screen.querySelector('.db-rows') as HTMLElement;
  let rows: Row[] = [];
  let sel = 0;
  let showNarr = true;

  const remarkOf = (r: Row) => (showNarr && r.source === 'VOUCHER' ? r.remark : r.source === 'BILL' ? r.no : r.no);
  function draw() {
    (screen.querySelector('.per') as HTMLElement).textContent = `Period : ${dmy(from)} - ${dmy(to)}`;
    rowsBox.innerHTML = rows.length ? rows.map((r, i) => `<div class="r${i === sel ? ' sel' : ''}" data-i="${i}"><span>${dm(r.date)}</span><span>${esc(r.party.toUpperCase())}</span>
        <span>${esc(remarkOf(r))}</span><span class="n">${r.debit ? f2(r.debit) : ''}</span><span class="n">${r.credit ? f2(r.credit) : ''}</span><span class="n">${esc(r.type)}</span></div>`).join('')
      : '<div class="empty">No entries in this period</div>';
    rowsBox.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    const dr = r2(rows.reduce((s, r) => s + r.debit, 0)), cr = r2(rows.reduce((s, r) => s + r.credit, 0));
    (screen.querySelector('.tot .dr') as HTMLElement).textContent = `${f2(dr)} Dr`;
    (screen.querySelector('.tot .cr') as HTMLElement).textContent = `${f2(cr)} Cr`;
    const netEl = screen.querySelector('.tot .net') as HTMLElement | null;
    if (netEl) netEl.textContent = drcr(dr - cr);
    const cur = rows[sel];
    (screen.querySelector('.rm') as HTMLElement).textContent = cur ? (cur.narration || cur.remark) : '';
    detail();
  }

  let detailSeq = 0;
  async function detail() {
    const box = screen.querySelector('.db-detail') as HTMLElement;
    const cur = rows[sel];
    const seq = ++detailSeq;
    if (!cur) { box.innerHTML = '<div class="bar">Voucher Detail</div>'; return; }
    try {
      if (cur.source === 'BILL') {
        const b = await api<any>(`/bills/${cur.source_id}`);
        if (seq !== detailSeq) return;
        const byRate = new Map<number, { hsn: string; taxable: number; tax: number }>();
        for (const l of b.lines) {
          const g = byRate.get(l.gst_rate) ?? { hsn: l.hsn ?? '', taxable: 0, tax: 0 };
          g.taxable += l.taxable; g.tax += l.tax;
          byRate.set(l.gst_rate, g);
        }
        const tot = [...byRate.values()].reduce((s, g) => ({ taxable: s.taxable + g.taxable, tax: s.tax + g.tax }), { taxable: 0, tax: 0 });
        box.innerHTML = `<div class="bar">Voucher Detail</div>
          <div class="g h"><span>HSN/SAC</span><span>SGST%<br>AMT</span><span>CGST%<br>AMT</span><span>CESS%<br>AMT</span><span>AMOUNT<br>TAXABLE</span></div>
          <div>GSTIN No.: ${esc(b.walkin_gstin || '')}</div><div>State : -${esc(b.sale_type ?? '')}</div>
          ${[...byRate.entries()].map(([rate, g]) => `<div class="g"><span>${esc(g.hsn)}</span><span>${f2(rate / 2)}<br>${f2(g.tax / 2)}</span><span>${f2(rate / 2)}<br>${f2(g.tax / 2)}</span><span>0.00<br>0</span><span>${f2(g.taxable)}<br>${f2(g.taxable)}</span></div>`).join('')}
          <div class="g total"><span>TOTAL</span><span>${f2(tot.tax / 2)}</span><span>${f2(tot.tax / 2)}</span><span>0</span><span>${f2(tot.taxable)}</span></div>
          <div class="bar">BILL</div><div>${esc(b.no)} &nbsp; ${dmy(b.date)}</div><div>Net Amount : <b>${f2(b.net)}</b></div><div>Mode : ${esc(b.mode)}</div>`;
      } else {
        const v = await api<any>(`/vouchers/${cur.source_id}`);
        if (seq !== detailSeq) return;
        box.innerHTML = `<div class="bar">Voucher Detail</div><div>${esc(v.no)} &nbsp; ${dmy(v.date)}</div>
          ${v.lines.map((l: any) => `<div class="g2"><span>${l.debit ? 'Dr' : 'Cr'} ${esc(l.ledger)}</span><span>${f2(l.debit || l.credit)}</span></div>`).join('')}
          ${(v.adjustments ?? []).length ? `<div class="bar">BILL ADJUSTMENT</div>${v.adjustments.map((a: any) => `<div class="g2"><span>${esc(a.bill_no ?? 'On Account')}</span><span>${f2(a.amount)}</span></div>`).join('')}` : ''}
          ${v.narration ? `<div class="bar">NARRATION</div><div>${esc(v.narration)}</div>` : ''}`;
      }
    } catch { if (seq === detailSeq) box.innerHTML = '<div class="bar">Voucher Detail</div>'; }
  }

  async function load() {
    rows = await api<Row[]>(`/reports/day-book?from=${from}&to=${to}${ledger ? `&ledger=${ledger.id}` : ''}`);
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    draw();
  }

  async function printFlow() {
    const { act, opts } = await printingBox();
    if (act === 'cancel') return;
    if (opts.fmt === 'T') {
      const tdata = await api<TFormatData>(`/reports/day-book-tformat?from=${from}&to=${to}${ledger ? `&ledger=${ledger.id}` : ''}`);
      if (act === 'excel') { downloadTFormatCsv(`${title.replace(' ', '_')}_TFormat_${from}_${to}.csv`, tdata); toast('CSV file downloaded'); return; }
      const html = tformatHtml(title, company, from, to, tdata, opts);
      if (act === 'view') {
        const pv = openWin(`View - ${title}`, 'wide', '<span><b>Ctrl+P</b> Print</span><span><b>Esc</b> Close</span>');
        pv.body.append(h('div', { class: 'print-area' }, html));
        pv.onKey = (_e, k) => { if (k === 'Ctrl+P') { import('./billing.ts').then((m) => m.printHtml(html, 1)); return true; } return false; };
        return;
      }
      (await import('./billing.ts')).printHtml(html, 1);
      return;
    }
    if (act === 'excel') { downloadCsv(`${title.replace(' ', '_')}_${from}_${to}.csv`, rows); toast('CSV file downloaded'); return; }
    const html = bookHtml(title, company, from, to, rows, opts);
    if (act === 'view') {
      const pv = openWin(`View - ${title}`, 'wide', '<span><b>Ctrl+P</b> Print</span><span><b>Esc</b> Close</span>');
      pv.body.append(h('div', { class: 'print-area' }, html));
      pv.onKey = (_e, k) => { if (k === 'Ctrl+P') { import('./billing.ts').then((m) => m.printHtml(html, 1)); return true; } return false; };
      return;
    }
    (await import('./billing.ts')).printHtml(html, 1);
  }

  async function showTFormat() {
    try {
      const tdata = await api<TFormatData>(`/reports/day-book-tformat?from=${from}&to=${to}${ledger ? `&ledger=${ledger.id}` : ''}`);
      const html = tformatHtml(title, company, from, to, tdata, lastOpts);
      const pv = openWin(`View - ${title}`, 'wide', '<span><b>Ctrl+P</b> Print</span><span><b>Esc</b> Close</span>');
      pv.body.append(h('div', { class: 'print-area' }, html));
      pv.onKey = (_e, k) => { if (k === 'Ctrl+P') { import('./billing.ts').then((m) => m.printHtml(html, 1)); return true; } return false; };
    } catch (e: any) {
      toast(e.message || 'Error loading T-Format Day Book', true);
    }
  }

  function open(r: Row) {
    if (r.source === 'BILL') {
      // SALE ALTERATION: the saved bill with Next / Previous walking the bills of this book.
      const bills = [...new Map(rows.filter((x) => x.source === 'BILL').map((x) => [x.source_id, { id: x.source_id, type: x.vtype }])).values()];
      const at = bills.findIndex((x) => x.id === r.source_id);
      import('./billview.ts').then((m) => m.billAlteration(bills, at, () => load()));
    } else {
      if (!canAction(`voucher.list:${r.vtype}`)) { toast('Access denied — your role cannot modify vouchers', true); return; }
      import('./vouchers.ts').then((m) => m.voucherEntry(r.vtype, r.source_id)).then(() => reloadOnClose(() => load()));
    }
  }

  const footEl = w.el.querySelector('.win-foot') as HTMLElement | null;
  footEl?.addEventListener('click', (e) => {
    const txt = (e.target as HTMLElement).closest('span')?.textContent || '';
    if (txt.includes('F7') || txt.includes('T-Format')) showTFormat();
    else if (txt.includes('F2') || txt.includes('Dt')) { periodBox(title, from, to, false).then((p) => { if (p) { from = p.from; to = p.to; load(); } }); }
    else if (txt.includes('F4') || txt.includes('Nar')) { showNarr = !showNarr; draw(); }
    else if (txt.includes('F10') || txt.includes('Print')) { printFlow(); }
  });

  rowsBox.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null;
    if (el) { sel = Number(el.dataset.i); draw(); }
  });
  rowsBox.addEventListener('dblclick', (e) => {
    const el = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null;
    if (el) { sel = Number(el.dataset.i); draw(); if (rows[sel]) open(rows[sel]); }
  });
  w.onKey = (_e, k) => {
    const page = Math.max(1, Math.floor(rowsBox.clientHeight / 26) - 1);
    const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
    if (k in step && rows.length) { sel = Math.min(rows.length - 1, Math.max(0, sel + step[k])); draw(); return true; }
    if (k === 'Home' || k === 'Ctrl+Home') { sel = 0; draw(); return true; }
    if (k === 'End' || k === 'Ctrl+End') { sel = Math.max(0, rows.length - 1); draw(); return true; }
    if (k === 'F2') {
      periodBox(title, from, to, false).then((p) => { if (p) { from = p.from; to = p.to; load(); } });
      return true;
    }
    if (k === 'F4') { showNarr = !showNarr; draw(); return true; }
    if (k === 'F7') { showTFormat(); return true; }
    if (k === 'Alt+X') { exportCsvNow(); return true; }
    if (k === 'F10' || k === 'Ctrl+P') { printFlow(); return true; }
    if (k === 'Enter' && rows[sel]) { open(rows[sel]); return true; }
    if (k === 'Delete' && rows[sel]) { remove(rows[sel]); return true; }
    return false;
  };
  w.onClose = () => { detailSeq++; };

  /** Del: delete the highlighted bill or voucher (Receipt, Payment …) after Yes. */
  async function remove(r: Row) {
    const isBill = r.source === 'BILL';
    if (!canDelete()) { toast(NO_DELETE, true); return; }
    if (!isBill && !canAction(`voucher.list:${r.vtype}`)) { toast('Access denied — your role cannot delete vouchers', true); return; }
    const what = `${isBill ? 'Bill' : 'Voucher'} ${r.no ?? ''}${r.party ? ` (${r.party})` : ''}`;
    if (!(await confirmBox(`Delete ${what} ?`, false))) return;
    try {
      await api(`/${isBill ? 'bills' : 'vouchers'}/${r.source_id}`, { method: 'DELETE' });
      toast(`${what} deleted`);
      load();
    } catch (err) { toast((err as Error).message, true); }
  }
  await load();
}
