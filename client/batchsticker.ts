// BATCH STICKER PRINTING — Main Store → item → F4 → 1 BATCH DETAIL → P (Print Sticker).
// Lists every batch of the item (read from the database, nothing is created or changed), lets the
// user tick batches and give each its own sticker quantity, choose what goes on the sticker and the
// label layout, see a live preview, then opens a print preview with every sticker laid out on
// pages of the chosen size (works with thermal roll printers through the browser print dialog).
import { esc, openWin, toast, api } from './ui.ts';
import { margBar } from './margui.ts';
import { barcode128Svg } from './jeweltag.ts';
import { agroQrSvg, encodeAgroQr } from './agrotag.ts';
import { isJewellery } from './jewellery.ts';
import type { Item } from './masters.ts';

export interface StickerBatch {
  id: number; item_id: number; batch: string; expiry?: string; mrp?: number; rate?: number; f_rate?: number;
  purchase_rate?: number; stock?: number; pack?: string; supplier?: string; invoice_no?: string; invoice_date?: string; mfg?: string;
}

type FieldKey = 'company' | 'name' | 'code' | 'batch' | 'unique' | 'mrp' | 'sale' | 'mfg' | 'exp' | 'pack' | 'custom' | 'barcode'
  | 'netWt' | 'grossWt' | 'purity' | 'metal' | 'making' | 'stone';
const AGRO_FIELDS: { k: FieldKey; label: string }[] = [
  { k: 'company', label: 'Company Name' }, { k: 'name', label: 'Item Name' }, { k: 'pack', label: 'Packing' },
  { k: 'code', label: 'Item Code' }, { k: 'batch', label: 'Batch No.' }, { k: 'unique', label: 'Unique Batch No.' },
  { k: 'mrp', label: 'M.R.P.' }, { k: 'sale', label: 'Sale Price' }, { k: 'mfg', label: 'Mfg. Date' },
  { k: 'exp', label: 'Expiry Date' }, { k: 'custom', label: 'Custom Text' }, { k: 'barcode', label: 'QR / Barcode' },
];
const JEWEL_FIELDS: { k: FieldKey; label: string }[] = [
  { k: 'company', label: 'Company Name' }, { k: 'name', label: 'Item Name' }, { k: 'code', label: 'Item Code' },
  { k: 'batch', label: 'Batch No.' }, { k: 'unique', label: 'Unique Batch No.' }, { k: 'mrp', label: 'M.R.P.' },
  { k: 'netWt', label: 'Net Weight' }, { k: 'grossWt', label: 'Gross Weight' }, { k: 'purity', label: 'Purity' },
  { k: 'metal', label: 'Metal Type' }, { k: 'making', label: 'Making Charges' }, { k: 'stone', label: 'Stone Details' },
  { k: 'custom', label: 'Custom Text' }, { k: 'barcode', label: 'QR & Barcode' },
];

interface Layout {
  fields: Record<FieldKey, boolean>;
  customText: string; companyText: string;
  width: number; height: number;            // mm, one sticker
  font: number;                             // pt
  align: 'left' | 'center' | 'right';
  codeType: 'qr' | 'barcode' | 'both';
  bcHeight: number;                         // mm
  bcWidth: number;                          // % of sticker width
  bcPos: 'bottom' | 'top' | 'right';
  margin: number;                           // mm inside each sticker
  pageMargin: number;                       // mm around the page
  gap: number;                              // mm between stickers
  perRow: number; rowsPerPage: number;
}
const DEFAULT_AGRO: Layout = {
  fields: {
    company: true, name: true, pack: true, code: false, batch: true, unique: true, mrp: true, sale: true,
    mfg: false, exp: true, custom: false, barcode: true,
    netWt: false, grossWt: false, purity: false, metal: false, making: false, stone: false,
  },
  customText: '', companyText: '',
  width: 50, height: 25, font: 7, align: 'left', codeType: 'qr', bcHeight: 13, bcWidth: 90, bcPos: 'right',
  margin: 1.2, pageMargin: 0, gap: 2, perRow: 2, rowsPerPage: 1,
};
const DEFAULT_JEWEL: Layout = {
  fields: {
    company: true, name: true, pack: false, code: true, batch: true, unique: true, mrp: true, sale: false,
    mfg: false, exp: false, custom: false, barcode: true,
    netWt: true, grossWt: true, purity: true, metal: true, making: true, stone: true,
  },
  customText: '', companyText: '',
  width: 50, height: 25, font: 6.5, align: 'left', codeType: 'both', bcHeight: 11, bcWidth: 90, bcPos: 'right',
  margin: 1.0, pageMargin: 0, gap: 2, perRow: 2, rowsPerPage: 1,
};
function loadLayout(jewel: boolean): Layout {
  const key = jewel ? 'fl.jewelStickerLayout.v1' : 'fl.stickerLayout.v2';
  const def = jewel ? DEFAULT_JEWEL : DEFAULT_AGRO;
  try {
    const x = JSON.parse(localStorage.getItem(key) || 'null');
    if (x) return { ...def, ...x, fields: { ...def.fields, ...(x.fields || {}) } };
  } catch { /* ignore */ }
  return { ...def, fields: { ...def.fields } };
}
const saveLayout = (l: Layout, jewel: boolean) => {
  const key = jewel ? 'fl.jewelStickerLayout.v1' : 'fl.stickerLayout.v2';
  try { localStorage.setItem(key, JSON.stringify(l)); } catch { /* ignore */ }
};

const f2 = (n: unknown) => (Number(n) || 0).toFixed(2);
const expMY = (d?: string) => {
  const s = String(d || '').trim();
  if (/^\d{4}-\d{2}/.test(s)) return `${s.slice(5, 7)}/${s.slice(2, 4)}`;
  return s;
};
const itemDet = (it: Item): Record<string, string> => { try { return JSON.parse((it as any).details || '{}') || {}; } catch { return {}; } };
export const itemCodeOf = (it: Item) => String((it as any).code || itemDet(it).code || `IT${String(it.id).padStart(5, '0')}`);

/** The batch's unique identification printed on the sticker and encoded in the barcode.
 *  Real batches: BT + batch id (the id already in the database — never a new number).
 *  The item's opening stock line (no batch record) uses the item's own barcode / code. */
export function batchUniqueCode(b: StickerBatch, it: Item): string {
  if (b.id) return `BT${String(b.id).padStart(6, '0')}`;
  return String((it as any).barcode || itemDet(it).barcode || itemCodeOf(it)).toUpperCase();
}

interface StickerData {
  company: string; name: string; pack: string; code: string; batch: string; unique: string;
  mrp: string; sale: string; mfg: string; exp: string; custom: string;
  netWt: string; grossWt: string; purity: string; metal: string; making: string; stone: string;
}
function dataOf(it: Item, b: StickerBatch, L: Layout, company: string): StickerData {
  const det = itemDet(it);
  return {
    company: (L.companyText || company).toUpperCase(),
    name: String(it.name || '').toUpperCase(),
    pack: String(b.pack || it.pack || '').toUpperCase(),
    code: itemCodeOf(it),
    batch: String(b.batch || '').toUpperCase(),
    unique: batchUniqueCode(b, it),
    mrp: f2(b.mrp ?? it.mrp),
    sale: f2(b.rate ?? it.sale_rate),
    mfg: String(b.mfg || ''),
    exp: expMY(b.expiry),
    custom: L.customText,
    netWt: String(det.jw_net_wt || det.net_wt || ''),
    grossWt: String(det.jw_gross_wt || det.gross_wt || ''),
    purity: det.jw_purity ? `${det.jw_purity}${det.jw_purity_unit || '%'}` : '',
    metal: String(det.jw_metal || det.metal_type || '').toUpperCase(),
    making: String(det.jw_making || det.making_charges || ''),
    stone: String(det.jw_stone || det.stone_details || ''),
  };
}

/** One sticker as HTML sized in mm. */
function stickerHtml(d: StickerData, L: Layout): string {
  const F = L.fields;
  const line = (txt: string, extra = '') => `<div class="ln" style="${extra}">${txt}</div>`;
  // Header lines (company + product name) want the FULL sticker width; the rest sit beside the QR.
  const head: string[] = [];
  if (F.company && d.company) head.push(line(esc(d.company), 'font-weight:900;'));
  if (F.name) head.push(line(`${esc(d.name)}${F.pack && d.pack ? ` ${esc(d.pack)}` : ''}`, 'font-weight:900;font-size:1.25em;'));
  else if (F.pack && d.pack) head.push(line(`PACK: ${esc(d.pack)}`));
  const rest: string[] = [];
  const pair: string[] = [];
  if (F.code) pair.push(`CODE: ${esc(d.code)}`);
  if (F.batch) pair.push(`B.NO: <b>${esc(d.batch || '-')}</b>`);
  if (pair.length) rest.push(line(pair.join(' &nbsp;')));
  if (F.unique) rest.push(line(`U.B.NO: <b>${esc(d.unique)}</b>`));
  const wt: string[] = [];
  if (F.grossWt && d.grossWt) wt.push(`GW:${esc(d.grossWt)}`);
  if (F.netWt && d.netWt) wt.push(`NW:${esc(d.netWt)}`);
  if (wt.length) rest.push(line(wt.join(' ')));
  const jmeta: string[] = [];
  if (F.metal && d.metal) jmeta.push(esc(d.metal));
  if (F.purity && d.purity) jmeta.push(esc(d.purity));
  if (F.making && d.making) jmeta.push(`MKG:${esc(d.making)}`);
  if (jmeta.length) rest.push(line(jmeta.join(' · ')));
  if (F.stone && d.stone) rest.push(line(`STN:${esc(d.stone)}`));
  const price: string[] = [];
  if (F.mrp) price.push(`MRP: <b>&#8377;${esc(d.mrp)}</b>`);
  if (F.sale) price.push(`RATE: <b>&#8377;${esc(d.sale)}</b>`);
  if (price.length) rest.push(line(price.join(' &nbsp;'), 'font-size:1.1em;'));
  const dates: string[] = [];
  if (F.mfg && d.mfg) dates.push(`MFG: ${esc(d.mfg)}`);
  if (F.exp && d.exp) dates.push(`EXP: <b>${esc(d.exp)}</b>`);
  if (dates.length) rest.push(line(dates.join(' &nbsp;')));
  if (F.custom && d.custom) rest.push(line(esc(d.custom)));
  const lines = [...head, ...rest];

  const qrBlock = (mm: number) => {
    const qrPayload = (d.netWt || d.grossWt || d.purity || d.metal)
      ? [d.company, `ITEM: ${d.name}`, `BATCH: ${d.batch || '-'}`, `CODE: ${d.unique}`, d.grossWt ? `GW: ${d.grossWt}` : '', d.netWt ? `NW: ${d.netWt}` : '', d.purity ? `PURITY: ${d.purity}` : '', d.mrp ? `MRP: Rs.${d.mrp}` : ''].filter(Boolean).join('\n')
      : encodeAgroQr({ company: d.company, name: `${d.name}${d.pack ? ` ${d.pack}` : ''}`, batch: d.batch, exp: d.exp, rate: d.sale, code: d.unique });
    return `<div class="bc" style="text-align:center">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" style="width:${mm}mm;height:${mm}mm;display:block;margin:0 auto" shape-rendering="crispEdges">${agroQrSvg(qrPayload, 0, 0, 100)}</svg>
      ${L.codeType === 'both' ? `<div class="barc" style="height:3.2mm;margin-top:0.3mm">${barcode128Svg(d.unique, 24, 1)}</div>` : ''}
      <div class="bct">${esc(d.unique)}</div></div>`;
  };
  const stkOpen = (dir: string, gap: string) => `<div class="stk" style="width:${L.width}mm;height:${L.height}mm;padding:${L.margin}mm;font-size:${L.font}pt;flex-direction:${dir};gap:${gap};">`;

  // QR on the right: company + product name span the full width on top; the other details sit on the
  // left with a smaller QR (<=11mm) dropped to the bottom-right — so long names get the whole width.
  if (F.barcode && (L.codeType === 'qr' || L.codeType === 'both') && L.bcPos === 'right') {
    const qrMm = Math.min(L.bcHeight, L.codeType === 'both' ? 9.5 : 11);
    const headHtml = head.length ? `<div class="tx" style="text-align:${L.align}">${head.join('')}</div>` : '';
    const restHtml = `<div class="tx" style="text-align:${L.align};flex:1;min-width:0">${rest.join('')}</div>`;
    return `${stkOpen('column', '0.3mm')}${headHtml}<div style="flex:1;min-height:0;display:flex;gap:1.5mm;align-items:flex-end">${restHtml}<div style="flex-shrink:0;display:flex;align-items:flex-end;margin-right:2mm">${qrBlock(qrMm)}</div></div></div>`;
  }

  let bc = '';
  if (F.barcode) {
    if (L.codeType === 'qr' || L.codeType === 'both') {
      bc = qrBlock(Math.min(L.bcHeight, Math.max(6, L.height * 0.45)));
    } else {
      bc = `<div class="bc" style="width:${L.bcPos === 'right' ? '100%' : `${L.bcWidth}%`};${L.align === 'center' ? 'margin:0 auto;' : L.align === 'right' ? 'margin-left:auto;' : ''}">
        <div class="barc" style="height:${L.bcHeight}mm">${barcode128Svg(d.unique, 40, 1)}</div>
        <div class="bct">${esc(d.unique)}</div></div>`;
    }
  }
  const text = `<div class="tx" style="text-align:${L.align};flex:1;min-width:0">${lines.join('')}</div>`;
  const dir = L.bcPos === 'right' ? 'row' : 'column';
  const body = !bc ? text : L.bcPos === 'top' ? bc + text : text + bc;
  return `${stkOpen(dir, L.bcPos === 'right' ? '1.5mm' : '0')}${
    L.bcPos === 'right' && bc ? `${text}<div style="flex-shrink:0;display:flex;align-items:center;justify-content:center">${bc}</div>` : body}</div>`;
}

const STICKER_CSS = `
  .stk { box-sizing:border-box; overflow:hidden; display:flex; gap:0.6mm; background:#fff; color:#000;
         font-family: Arial, Helvetica, sans-serif; line-height:1.15; }
  .stk .tx { flex:1; min-width:0; overflow:hidden; }
  .stk .ln { white-space:nowrap; overflow:hidden; text-overflow:clip; }
  .stk .bc { flex:none; }
  .stk .bc .barc svg { width:100% !important; height:100% !important; }
  .stk .bct { font-family: monospace; font-size:0.85em; font-weight:bold; text-align:center; letter-spacing:0.3px; }`;

/** Opens the print preview window: every sticker on pages of the chosen size. */
function openPrintPreview(list: StickerData[], L: Layout, autoPrint = false) {
  const perPage = Math.max(1, L.perRow) * Math.max(1, L.rowsPerPage);
  const pageW = L.pageMargin * 2 + L.perRow * L.width + (L.perRow - 1) * L.gap;
  const pageH = L.pageMargin * 2 + L.rowsPerPage * L.height + (L.rowsPerPage - 1) * L.gap;
  const pages: string[] = [];
  for (let i = 0; i < list.length; i += perPage) {
    const chunk = list.slice(i, i + perPage);
    pages.push(`<div class="page">${chunk.map((d) => stickerHtml(d, L)).join('')}</div>`);
  }
  const w = window.open('', '_blank', 'width=960,height=760');
  if (!w) { toast('Popup blocked — allow popups for this site to print stickers', true); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Sticker Print Preview (${list.length} stickers)</title>
<style>
  @page { size: ${pageW.toFixed(2)}mm ${pageH.toFixed(2)}mm; margin: 0; }
  html, body { margin:0; padding:0; }
  body { background:#e2e8f0; font-family: Tahoma, Arial, sans-serif; }
  ${STICKER_CSS}
  .page { width:${pageW.toFixed(2)}mm; height:${pageH.toFixed(2)}mm; box-sizing:border-box; padding:${L.pageMargin}mm; background:#fff;
          display:grid; grid-template-columns:repeat(${L.perRow}, ${L.width}mm); grid-auto-rows:${L.height}mm; gap:${L.gap}mm;
          margin:10px auto; box-shadow:0 1px 4px rgba(0,0,0,.25); overflow:hidden; }
  .page .stk { outline:1px dashed #cbd5e1; }
  .bar { position:sticky; top:0; z-index:9; display:flex; gap:10px; align-items:center; padding:8px 12px; background:#1e4a2c; color:#fff; font-size:13px; }
  .bar button { font-weight:bold; padding:5px 14px; cursor:pointer; border-radius:3px; border:1px solid #fff; }
  .bar .pr { background:#15803d; color:#fff; } .bar .cl { background:#fff; color:#1e4a2c; }
  @media print {
    body { background:#fff; }
    .bar { display:none !important; }
    .page { margin:0; box-shadow:none; page-break-after:always; break-after:page; }
    .page .stk { outline:none; }
  }
</style></head><body>
<div class="bar"><b>STICKER PRINT PREVIEW</b><span>${list.length} stickers &middot; ${pages.length} page(s) &middot; Page ${pageW.toFixed(1)} &times; ${pageH.toFixed(1)} mm
  &middot; Sticker ${L.width} &times; ${L.height} mm &middot; ${L.perRow} per row</span>
  <span style="margin-left:auto;font-size:11px;opacity:.85">Print dialog: choose your label printer, Scale 100% / Actual size, Margins None</span>
  <button class="pr" onclick="window.print()">&#128424; Print (Ctrl+P)</button><button class="cl" onclick="window.close()">Close</button></div>
${pages.join('\n')}
</body></html>`);
  w.document.close();
  w.focus();
  if (autoPrint) setTimeout(() => { try { w.print(); } catch { /* ignore */ } }, 500);
}

/** BATCH STICKER PRINTING window. `preselect` = batch id(s) ticked on opening. */
export async function openBatchStickerPrinting(it: Item, batches: StickerBatch[], preselect: number[] = []) {
  if (!batches.length) { toast('No batch found for this item', true); return; }
  const co = await api<any>('/company').catch(() => ({}));
  const coName = String(co?.name || '');
  const jewel = isJewellery(co?.business_type);
  const fieldsList = jewel ? JEWEL_FIELDS : AGRO_FIELDS;
  const L = loadLayout(jewel);
  const defaultQtyFor = (b: StickerBatch) => (jewel ? 1 : Math.max(1, Math.floor(Number(b.stock) || 0)));
  const picked = new Map<number, number>();   // index in batches → quantity
  batches.forEach((b, i) => {
    if (preselect.includes(b.id)) picked.set(i, defaultQtyFor(b));
  });
  if (!picked.size) picked.set(0, defaultQtyFor(batches[0]));
  let cur = [...picked.keys()][0] ?? 0;

  const w = openWin(`${jewel ? 'JEWELLERY PIECE STICKER PRINTING' : 'BATCH QR STICKER PRINTING'} - ${it.name.toUpperCase()}`, 'full', '');
  w.el.classList.add('marg', 'marg-bstk');
  w.setFoot('<span class="help-badge">HELP</span><span><b>Space</b>-Select Batch</span><span><b>↑↓</b>-Move</span><span><b>A</b>-Select All</span>' +
    (jewel ? '' : '<span><b>F5</b>-Qty = Stock</span>') + '<span><b>F9</b>-Preview</span><span><b>F10/Ctrl+P</b>-Print</span><span><b>Esc</b>-Back</span>');

  const total = () => [...picked.values()].reduce((s, n) => s + n, 0);
  const num = (k: keyof Layout, label: string, step = '0.5', min = '0') =>
    `<label class="bk-f"><span>${label}</span><input type="number" data-l="${k}" value="${L[k] as number}" step="${step}" min="${min}"></label>`;

  w.body.innerHTML = `${margBar(`${jewel ? 'JEWELLERY PIECE STICKER PRINTING' : 'BATCH QR STICKER PRINTING'} : ${esc(it.name.toUpperCase())} ${esc((it.pack ?? '').toUpperCase())}`).outerHTML}
    <div class="bk-wrap">
      <div class="bk-left">
        <div class="bk-cap" style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <span>${jewel ? 'PIECE / BATCH DETAIL — 1 sticker per selected piece (default)' : 'BATCH DETAIL — tick batches and enter QR Qty'}</span>
          <span style="display:flex;gap:4px;">
            <button type="button" class="bk-sel-all" style="font-size:11px;padding:1px 7px;cursor:pointer;">Select All</button>
            <button type="button" class="bk-desel-all" style="font-size:11px;padding:1px 7px;cursor:pointer;">Deselect All</button>
          </span>
        </div>
        <div class="bk-tbl-wrap"><table class="bk-tbl">
          <thead><tr><th></th><th>BATCH NO.</th><th>UNIQUE NO.</th><th class="n">M.R.P.</th><th class="n">SALE</th><th class="n">PUR.</th><th>EXP.</th><th class="n">STOCK</th><th class="n">STICKERS</th></tr></thead>
          <tbody></tbody>
        </table></div>
        <div class="bk-info"></div>
      </div>
      <div class="bk-mid">
        <div class="bk-cap">STICKER INFORMATION</div>
        <div class="bk-fields">${fieldsList.map((f) => `<label class="bk-chk"><input type="checkbox" data-f="${f.k}"${L.fields[f.k] ? ' checked' : ''}> ${f.label}</label>`).join('')}</div>
        <label class="bk-f wide"><span>Company Name</span><input type="text" data-t="companyText" value="${esc(L.companyText)}" placeholder="${esc(coName.toUpperCase())}"></label>
        <label class="bk-f wide"><span>Custom Text</span><input type="text" data-t="customText" value="${esc(L.customText)}" placeholder="e.g. KEEP AWAY FROM CHILDREN"></label>
        <div class="bk-cap" style="margin-top:8px">STICKER LAYOUT</div>
        <div class="bk-grid">
          ${num('width', 'Width (mm)')}${num('height', 'Height (mm)')}
          ${num('font', 'Font Size (pt)')}
          <label class="bk-f"><span>Text Align</span><select data-s="align">${['left', 'center', 'right'].map((a) => `<option${L.align === a ? ' selected' : ''}>${a}</option>`).join('')}</select></label>
          <label class="bk-f"><span>Code Type</span><select data-s="codeType"><option value="qr"${L.codeType === 'qr' ? ' selected' : ''}>QR Code</option><option value="barcode"${L.codeType === 'barcode' ? ' selected' : ''}>Barcode</option>${jewel ? `<option value="both"${L.codeType === 'both' ? ' selected' : ''}>QR &amp; Barcode</option>` : ''}</select></label>
          ${num('bcHeight', 'QR / Barcode Size (mm)')}${num('bcWidth', 'Barcode Width (%)', '5', '20')}
          <label class="bk-f"><span>Barcode Position</span><select data-s="bcPos">${['bottom', 'top', 'right'].map((a) => `<option${L.bcPos === a ? ' selected' : ''}>${a}</option>`).join('')}</select></label>
          ${num('margin', 'Sticker Margin (mm)', '0.1')}
          ${num('perRow', 'Stickers per Row', '1', '1')}${num('rowsPerPage', 'Rows per Page', '1', '1')}
          ${num('gap', 'Gap between (mm)', '0.5')}${num('pageMargin', 'Page Margin (mm)', '0.5')}
        </div>
        <div class="bk-presets">Quick size:
          <button type="button" data-p="50x25x2">2-Up Roll 50×25</button>
          <button type="button" data-p="38x25x2">2-Up 38×25</button>
          <button type="button" data-p="100x50x1">1-Up 100×50</button>
          <button type="button" data-p="65x38x3">A4 3×7 (65×38)</button>
          <button type="button" data-p="reset">Reset</button>
        </div>
      </div>
      <div class="bk-right">
        <div class="bk-cap">PREVIEW <span class="bk-prev-lbl"></span></div>
        <div class="bk-prev"></div>
        <div class="bk-total"></div>
        <div class="bk-btns">
          <button type="button" class="bk-btn pv">F9 &nbsp;Print Preview</button>
          <button type="button" class="bk-btn pr">F10 Print</button>
          <button type="button" class="bk-btn cl">Esc Back</button>
        </div>
      </div>
    </div>
    <style>${STICKER_CSS}</style>`;

  const tbody = w.body.querySelector('.bk-tbl tbody') as HTMLElement;
  const prev = w.body.querySelector('.bk-prev') as HTMLElement;
  const prevLbl = w.body.querySelector('.bk-prev-lbl') as HTMLElement;
  const totalEl = w.body.querySelector('.bk-total') as HTMLElement;
  const info = w.body.querySelector('.bk-info') as HTMLElement;

  const drawTable = () => {
    tbody.innerHTML = batches.map((b, i) => {
      const on = picked.has(i);
      return `<tr class="${i === cur ? 'sel ' : ''}${on ? 'on' : ''}" data-i="${i}">
        <td><input type="checkbox" class="bk-pick" data-i="${i}"${on ? ' checked' : ''} tabindex="-1"></td>
        <td><b>${esc(b.batch || '-')}</b></td><td>${esc(batchUniqueCode(b, it))}</td>
        <td class="n">${f2(b.mrp)}</td><td class="n">${f2(b.rate)}</td><td class="n">${f2(b.purchase_rate)}</td>
        <td>${esc(expMY(b.expiry))}</td><td class="n">${Number(b.stock) || 0}</td>
        <td class="n"><input class="bk-qty" data-i="${i}" value="${on ? picked.get(i) : ''}" placeholder="0" inputmode="numeric"></td></tr>`;
    }).join('');
    tbody.querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' });
    tbody.querySelectorAll<HTMLInputElement>('.bk-pick').forEach((c) => c.addEventListener('change', () => toggle(Number(c.dataset.i))));
    tbody.querySelectorAll<HTMLInputElement>('.bk-qty').forEach((q) => {
      q.addEventListener('input', () => {
        q.value = q.value.replace(/[^0-9]/g, '');
        const i = Number(q.dataset.i);
        const n = Math.floor(Number(q.value) || 0);
        if (n > 0) picked.set(i, n); else picked.delete(i);
        q.closest('tr')?.classList.toggle('on', n > 0);
        (q.closest('tr')?.querySelector('.bk-pick') as HTMLInputElement | null)!.checked = n > 0;
        updateTotal();
      });
      q.addEventListener('focus', () => { cur = Number(q.dataset.i); markCur(); drawPreview(); q.select(); });
    });
    tbody.querySelectorAll<HTMLElement>('tr').forEach((tr) => tr.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('input')) return;
      cur = Number(tr.dataset.i); markCur(); drawPreview();
    }));
    updateTotal();
  };
  const markCur = () => tbody.querySelectorAll('tr').forEach((tr, i) => tr.classList.toggle('sel', i === cur));
  const toggle = (i: number) => {
    if (picked.has(i)) picked.delete(i);
    else picked.set(i, defaultQtyFor(batches[i]));
    cur = i;
    drawTable(); drawPreview();
  };
  w.body.querySelector('.bk-sel-all')?.addEventListener('click', () => {
    batches.forEach((b, i) => { if (!picked.has(i)) picked.set(i, defaultQtyFor(b)); });
    drawTable(); drawPreview();
  });
  w.body.querySelector('.bk-desel-all')?.addEventListener('click', () => {
    picked.clear();
    drawTable(); drawPreview();
  });
  const updateTotal = () => {
    const sel = [...picked.entries()].sort((a, b) => a[0] - b[0]);
    totalEl.innerHTML = sel.length
      ? `<table class="bk-sum">${sel.map(([i, n]) => `<tr><td>${esc(batches[i].batch || '-')}</td><td class="n">${n}</td></tr>`).join('')}
         ${jewel ? `<tr class="t"><td>SELECTED PIECES</td><td class="n">${sel.length}</td></tr>` : ''}
         <tr class="t"><td>TOTAL STICKERS</td><td class="n">${total()}</td></tr></table>`
      : '<div style="color:#a5121a;font-weight:bold">No batch selected — tick a batch and enter quantity.</div>';
  };
  const drawPreview = () => {
    const b = batches[cur];
    if (!b) return;
    const d = dataOf(it, b, L, coName);
    prevLbl.textContent = `— Batch ${b.batch || '-'}`;
    const scale = Math.min(3.2, 300 / (L.width * 3.78), 220 / (L.height * 3.78));
    prev.innerHTML = `<div style="transform:scale(${scale.toFixed(2)});transform-origin:top left;width:${L.width}mm;height:${L.height}mm;outline:1px solid #94a3b8">${stickerHtml(d, L)}</div>`;
    (prev as HTMLElement).style.height = `${(L.height * 3.78 * scale + 6).toFixed(0)}px`;
    info.innerHTML = `<div><span>Item Name</span>: <b>${esc(it.name.toUpperCase())}</b></div><div><span>Item Code</span>: <b>${esc(itemCodeOf(it))}</b></div>
      <div><span>Batch No.</span>: <b>${esc(b.batch || '-')}</b></div><div><span>Unique No.</span>: <b>${esc(batchUniqueCode(b, it))}</b></div>
      <div><span>M.R.P.</span>: <b>${f2(b.mrp)}</b></div><div><span>Sale Price</span>: <b>${f2(b.rate)}</b></div>
      <div><span>Pur. Price</span>: <b>${f2(b.purchase_rate)}</b></div><div><span>Packing</span>: <b>${esc(b.pack || it.pack || '')}</b></div>
      <div><span>Mfg. Date</span>: <b>${esc(b.mfg || '-')}</b></div><div><span>Expiry</span>: <b>${esc(expMY(b.expiry) || '-')}</b></div>
      <div><span>Stock</span>: <b>${Number(b.stock) || 0}</b></div><div><span>Barcode</span>: <b>${esc(batchUniqueCode(b, it))}</b></div>
      <div><span>Supplier</span>: <b>${esc(b.supplier || '')}</b></div><div><span>Invoice</span>: <b>${esc(b.invoice_no || '')}</b></div>`;
  };

  // Layout inputs
  const readLayout = () => {
    w.body.querySelectorAll<HTMLInputElement>('[data-f]').forEach((c) => { L.fields[c.dataset.f as FieldKey] = c.checked; });
    w.body.querySelectorAll<HTMLInputElement>('[data-t]').forEach((c) => { (L as any)[c.dataset.t!] = c.value; });
    w.body.querySelectorAll<HTMLSelectElement>('[data-s]').forEach((c) => { (L as any)[c.dataset.s!] = c.value; });
    w.body.querySelectorAll<HTMLInputElement>('[data-l]').forEach((c) => {
      const v = Number(c.value);
      if (Number.isFinite(v) && v >= 0) (L as any)[c.dataset.l!] = ['perRow', 'rowsPerPage'].includes(c.dataset.l!) ? Math.max(1, Math.floor(v)) : v;
    });
    if (L.width < 10) L.width = 10;
    if (L.height < 8) L.height = 8;
    saveLayout(L, jewel);
    drawPreview();
  };
  w.body.querySelectorAll('.bk-mid input, .bk-mid select').forEach((el) => {
    el.addEventListener('input', readLayout);
    el.addEventListener('change', readLayout);
  });
  const setVals = () => {
    w.body.querySelectorAll<HTMLInputElement>('[data-l]').forEach((c) => { c.value = String((L as any)[c.dataset.l!]); });
    w.body.querySelectorAll<HTMLInputElement>('[data-f]').forEach((c) => { c.checked = L.fields[c.dataset.f as FieldKey]; });
    w.body.querySelectorAll<HTMLSelectElement>('[data-s]').forEach((c) => { c.value = (L as any)[c.dataset.s!]; });
  };
  w.body.querySelectorAll<HTMLButtonElement>('.bk-presets button').forEach((b) => b.addEventListener('click', () => {
    const p = b.dataset.p!;
    const def = jewel ? DEFAULT_JEWEL : DEFAULT_AGRO;
    if (p === 'reset') Object.assign(L, { ...def, fields: { ...def.fields }, customText: L.customText, companyText: L.companyText });
    else {
      const [wd, ht, pr] = p.split('x').map(Number);
      Object.assign(L, { width: wd, height: ht, perRow: pr, rowsPerPage: pr === 3 ? 7 : 1, pageMargin: pr === 3 ? 5 : 0, gap: pr === 3 ? 2.5 : 2 });
    }
    setVals(); saveLayout(L, jewel); drawPreview();
  }));

  const buildList = (): StickerData[] | null => {
    const sel = [...picked.entries()].filter(([, n]) => n > 0).sort((a, b) => a[0] - b[0]);
    if (!sel.length) { toast('Select at least one batch and enter No. of Stickers', true); return null; }
    const out: StickerData[] = [];
    for (const [i, n] of sel) {
      const d = dataOf(it, batches[i], L, coName);
      for (let k = 0; k < n; k++) out.push(d);
    }
    if (out.length > 5000 && !confirm(`${out.length} stickers will be generated. Continue?`)) return null;
    return out;
  };
  const preview = (print = false) => { readLayout(); const l = buildList(); if (l) openPrintPreview(l, L, print); };
  w.body.querySelector('.bk-btn.pv')?.addEventListener('click', () => preview());
  w.body.querySelector('.bk-btn.pr')?.addEventListener('click', () => preview(true));
  w.body.querySelector('.bk-btn.cl')?.addEventListener('click', () => w.close());

  w.onKey = (e, k) => {
    const t = document.activeElement as HTMLElement | null;
    const inLayout = !!t?.closest('.bk-mid');
    if (k === 'Escape') { w.close(); return true; }
    if (k === 'F9') { preview(); return true; }
    if (k === 'F10' || k === 'Ctrl+P') { preview(true); return true; }
    if (inLayout) return false;
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      cur = Math.max(0, Math.min(batches.length - 1, cur + (k === 'ArrowDown' ? 1 : -1)));
      markCur(); drawPreview();
      const q = tbody.querySelector<HTMLInputElement>(`.bk-qty[data-i="${cur}"]`);
      q?.focus();
      tbody.querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' });
      return true;
    }
    if (k === 'Space' || k === ' ') { toggle(cur); tbody.querySelector<HTMLInputElement>(`.bk-qty[data-i="${cur}"]`)?.focus(); return true; }
    if ((k === 'a' || k === 'A') && !e.ctrlKey) {
      const allOn = batches.every((_, i) => picked.has(i));
      batches.forEach((b, i) => { if (allOn) picked.delete(i); else if (!picked.has(i)) picked.set(i, defaultQtyFor(b)); });
      drawTable(); drawPreview();
      return true;
    }
    if (k === 'F5') {
      for (const i of picked.keys()) picked.set(i, Math.max(1, Math.floor(Number(batches[i].stock) || 0)));
      drawTable();
      return true;
    }
    if (k === 'Enter' && t?.classList.contains('bk-qty')) {
      const i = Number(t.dataset.i);
      if (!picked.has(i)) toggle(i);
      const next = Math.min(batches.length - 1, i + 1);
      if (next !== i) { cur = next; markCur(); drawPreview(); tbody.querySelector<HTMLInputElement>(`.bk-qty[data-i="${next}"]`)?.focus(); }
      return true;
    }
    return false;
  };

  drawTable();
  drawPreview();
  setTimeout(() => tbody.querySelector<HTMLInputElement>(`.bk-qty[data-i="${cur}"]`)?.focus(), 0);
}
