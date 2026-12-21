// NEW PRODUCT / MODIFY PRODUCT — the MARG product master screen: the header block
// (Status, Type, Hide, Product, Packing … Item MID) over three columns of tax, rate and
// discount fields. Enter / ↓ moves to the next field; Enter on the last one asks "Save ?".
// Fields the item table has no column for are kept in items.details (JSON).
import { api, esc, h, toast, confirmBox, openWin } from './ui.ts';
import { margPop, margConfirm } from './margui.ts';
import { seeCost } from './session.ts';
import type { Item } from './masters.ts';
import { isJewellery } from './jewellery.ts';
import { printJewelTagWeb, jewelTagSvg, qrSvg, barcode128Svg } from './jeweltag.ts';

type Kind = 'text' | 'num' | 'sel';
interface Fld { k: string; label: string; kind: Kind; opts?: string[]; vals?: string[]; dec?: number; w?: string; upper?: boolean; small?: boolean; ro?: boolean; after?: Fld[]; sep?: string }

const T = (k: string, label: string, o: Partial<Fld> = {}): Fld => ({ k, label, kind: 'text', upper: true, ...o });
const N = (k: string, label: string, dec = 2, o: Partial<Fld> = {}): Fld => ({ k, label, kind: 'num', dec, ...o });
const S = (k: string, label: string, opts: string[], w = '58px', o: Partial<Fld> = {}): Fld => ({ k, label, kind: 'sel', opts, w, ...o });
const YN = ['Yes', 'No'];
const NOYES = ['No', 'Yes'];

/** STORE (STORE MASTER) the product is kept in — saved as details.store_id; options filled when the form opens. */
const STORE_FLD: Fld = { k: 'store_id', label: 'STORE', kind: 'sel', opts: ['MAIN STORE'], vals: ['1'], w: '200px' };
// Header block: [left, middle, right] per row.
const TOP: (Fld | null)[][] = [
  [S('status', 'STATUS', ['CONTINUE', 'CLOSE'], '118px'), S('type', 'TYPE', ['NORMAL', 'PROHIBITED'], '88px'), S('hide', 'HIDE', ['YES', 'NO'], '58px')],
  [T('name', 'PRODUCT', { w: '380px' }), null, T('pack', 'PACKING', { w: '200px' })],
  [T('barcode', 'BARCODE', { w: '260px' }), null, T('code', 'CODE', { w: '160px' })],
  [T('unit', 'UNIT', { w: '120px' }), null, S('decimal', 'DECIMAL', NOYES)],
  [T('fast_search', 'FAST SEARCH', { w: '260px' }), null, STORE_FLD],
  [S('color_type', 'COLOR TYPE', ['NORMAL', 'RED', 'BLUE', 'GREEN', 'PURPLE'], '125px'), null, S('item_type', 'ITEM TYPE', ['1 NORMAL', '2 COSTLY ITEMS', '3 8° STORAGE', '4 24° STORAGE'], '148px', { small: true })],
  [S('company_on', 'COMPANY', YN, '58px', { after: [T('company', '', { w: '230px' })] }), null, T('rack', 'RACK NO.', { w: '160px' })],
  [S('salt_on', 'SALT', YN, '58px', { after: [T('salt', '', { w: '230px' })] }), null, T('group', 'GROUP', { w: '200px' })],
  [S('hsn_on', 'HSN/SAC', YN, '58px', { after: [T('hsn', '', { w: '120px' })] }), null, T('expiry', 'EXPIRY (MM/YY)', { w: '110px' })],
  [T('item_mid', 'ITEM MID', { w: '200px' }), null, T('batch', 'BATCH NO.', { w: '110px' })],
];

// Three columns below, 12 rows each (null = empty line).
const COLS: (Fld | null)[][] = [
  [S('local', 'LOCAL', ['Taxable', 'Tax Paid', 'Exempted'], '88px'), S('central', 'CENTRAL', ['Taxable', 'Exempted'], '88px'), N('csr', 'C.S.R.'),
   N('mrp', 'M.R.P.'), N('sale_rate', 'Rate-A'), N('conv_box', 'CONV.BOX', 3), N('min_stock', 'MINIMUM QTY.', 0, { small: true }),
   N('vol_disc', 'VOLUME DISCOUNT', 3, { small: true }), N('item_disc', 'ITEM DISCOUNT', 2, { small: true }), N('max_disc', 'MAXIMUM DISCOUNT', 2, { small: true, sep: '%' }),
   N('min_margin', 'MINIMUM MARGIN %', 2, { small: true }), S('narcotic', 'NARCOTIC', NOYES)],
  [N('sgst', 'SGST %'), N('igst', 'IGST %'), N('opening_stock', 'OPENING QTY', 0, { small: true }), N('purchase_rate', 'P.RATE'), N('rate_b', 'Rate-B'),
   N('def_sale_qty', 'DEF.SALE QTY', 3, { small: true }), N('max_qty', 'MAXIMUM QTY.', 0, { small: true }), N('on_qty', 'On Qty.', 1),
   N('special_disc', 'SPECIAL DISC.', 2, { small: true }), N('purc_disc', 'PURC.Disc.', 2, { small: true }), N('disc_less', 'DISC. LESS', 2, { small: true })],
  [N('cgst', 'CGST %', 2, { ro: true }), N('cess', 'CESS%', 2, { sep: 'A:', after: [N('cess_amt', '+', 3)] }), null, N('cost', 'COST/', 5),
   N('rate_c', 'Rate-C'), S('negative', 'NEGATIVE', NOYES), N('reorder_qty', 'REORDER QTY.', 0, { small: true, after: [N('reorder_days', 'DAYS', 0)] }),
   S('discount', 'DISCOUNT', ['No Discount', 'No Scheme', 'No Sch+Disc', 'Applicable'], '118px', { small: true }),
   N('on_quantity', 'ON QUANTITY', 0, { small: true }), S('f6_rate', 'F6/RATE±', ['YES', 'NO'], '58px', { small: true }),
   T('manufacturer', 'Manufactur F3', { small: true, w: '200px' }),
   S('schedule_h1', 'SCHEDULE H1', NOYES, '58px', { small: true, after: [S('schedule_h1_type', '', ['Normal', 'Schedule', 'TB', 'Tramadol'], '88px')] })],
];
// SCHEDULE H sits in the middle column's last line.
COLS[1].push(S('schedule_h', 'SCHEDULE H', NOYES, '58px', { small: true }));

// JEWELLERY business: the item's own jewellery detail (GW, LESS, NW, MKG, purity, making, polish …)
/** Three columns for Jewellery detail */
const JW_COLS: Fld[][] = [
  [
    N('jw_gw', 'GW (GROSS WT)', 3, { small: true }),
    N('jw_less', 'LESS (WT)', 3, { small: true }),
    N('jw_nw', 'NW (NET WT)', 3, { small: true, ro: true }),
    T('jw_mkg', 'MKG (MAKING)', { w: '90px', small: true }),
  ],
  [
    S('jw_metal', 'METAL', ['SILVER', 'GOLD', 'OTHER'], '88px'),
    S('jw_purity_unit', 'PURITY ON', ['%', 'K']),
    N('jw_purity', 'PURITY', 3),
    S('jw_making_unit', 'MAKING ON', ['GM', '%', 'PCS', 'FIX'], '68px'),
    N('jw_making', 'MAKING VAL', 2),
  ],
  [
    T('jw_tray', 'TRAY NAME', { w: '120px' }),
    T('jw_prefix', 'TAG PREFIX', { w: '60px', small: true }),
    S('jw_diamond', 'DIAMOND', NOYES),
    S('jw_stone', 'STONE', NOYES),
  ],
];
const JW_DEFAULTS: Record<string, string> = {
  jw_gw: '0.000', jw_less: '0.000', jw_nw: '0.000', jw_mkg: '5.00 %',
  jw_purity_unit: '%', jw_purity: '100', jw_making_unit: '%', jw_making: '5', jw_polish_unit: 'GM', jw_polish: '0',
  jw_weight: '0', jw_diamond: 'No', jw_stone: 'No', jw_tray: '', jw_metal: 'SILVER', jw_prefix: 'PA',
  group_on: 'Yes', jw_diamond_stone: 'Yes', jw_orn_type: 'Ornaments-Silver', jw_rate_type: 'Cur.Rates',
  jw_rate_of: '1', jw_extra_goods: '0', jw_extra_name: '', jw_pcs_set: '1', jw_ref_wise: 'YES',
  jw_job_hsn_on: 'Yes', jw_job_hsn: '', jw_job_local: 'Taxable', jw_job_sgst: '0', jw_job_cgst: '0', jw_job_igst: '0',
  jw_photo: 'No',
};

const DEFAULTS: Record<string, string> = {
  status: 'CONTINUE', type: 'NORMAL', hide: 'NO', unit: 'PCS', decimal: 'No', color_type: 'NORMAL', item_type: '1 NORMAL',
  company_on: 'Yes', salt_on: 'Yes', hsn_on: 'Yes', local: 'Taxable', central: 'Taxable', narcotic: 'No', negative: 'No',
  discount: 'Applicable', f6_rate: 'YES', schedule_h: 'No', schedule_h1: 'No', schedule_h1_type: 'Normal',
};
const ITEM_COLS = ['name', 'company', 'unit', 'pack', 'hsn', 'mrp', 'sale_rate', 'rate_a', 'rate_b', 'purchase_rate', 'min_stock', 'reorder_qty', 'expiry', 'batch', 'opening_stock'];

const fmt = (v: unknown, dec: number) => (Number(v) || 0).toFixed(dec);

/** Opens NEW PRODUCT (no id) or MODIFY PRODUCT; resolves the saved item, or null on Esc. */
export async function productScreen(existing?: Partial<Item> & { details?: string }): Promise<Item | null> {
  const company = await api<{ business_type?: string }>('/company').catch(() => ({} as { business_type?: string }));
  const jewel = isJewellery(company.business_type);
  const storeList = await api<{ id: number; name: string; status: string }[]>('/stores').catch(() => []);
  const activeStores = storeList.filter((st) => st.status !== 'Inactive' || String(st.id) === String(JSON.parse(existing?.details || '{}').store_id ?? ''));
  STORE_FLD.opts = activeStores.length ? activeStores.map((st) => st.name) : ['MAIN STORE'];
  STORE_FLD.vals = activeStores.length ? activeStores.map((st) => String(st.id)) : ['1'];
  return new Promise((resolve) => {
    const isNew = !existing?.id;
    let det: Record<string, string> = {};
    try { det = JSON.parse(existing?.details || '{}'); } catch { /* bad JSON: start empty */ }
    const v: Record<string, string> = { ...DEFAULTS, store_id: '1', ...(jewel ? JW_DEFAULTS : {}), ...det };
    if (!STORE_FLD.vals!.includes(String(v.store_id))) v.store_id = STORE_FLD.vals![0];
    if (jewel && !det.jw_orn_type) {
      v.jw_orn_type = String(v.jw_metal || '').toUpperCase() === 'GOLD' ? 'Ornaments-Gold' : 'Ornaments-Silver';
    }
    if (jewel && !det.jw_diamond_stone && (det.jw_diamond === 'No' && det.jw_stone === 'No')) {
      v.jw_diamond_stone = 'No';
    }
    for (const k of ITEM_COLS) if (existing && (existing as Record<string, unknown>)[k] != null) v[k] = String((existing as Record<string, unknown>)[k]);
    const gst = Number(existing?.gst_rate ?? 0);
    v.igst = String(gst); v.sgst = String(gst / 2); v.cgst = String(gst / 2);
    if (jewel) {
      v.jw_top_making = v.jw_making ?? '0';
      v.jw_top_making_unit = v.jw_making_unit ?? '%';
      v.jw_top_purity = v.jw_purity ?? '0';
    }
    const cost = seeCost();

    const expShort = (e?: string) => {
      if (!e) return '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(e)) return `${e.slice(5, 7)}/${e.slice(2, 4)}`;
      return e;
    };
    if (v.expiry) v.expiry = expShort(v.expiry);

    const title = isNew ? 'NEW PRODUCT' : 'MODIFY PRODUCT';
    const p = margPop(title, '', '1000px');
    p.el.classList.add('marg-prod');

    const field = (f: Fld): string => {
      const hidden = !cost && (f.k === 'purchase_rate' || f.k === 'cost');
      let el: string;
      if (f.kind === 'sel' && f.vals) {
        el = `<select data-k="${f.k}" style="width:${f.w}">${f.opts!.map((o, i) => `<option value="${esc(f.vals![i])}"${f.vals![i] === String(v[f.k]) ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      } else if (f.kind === 'sel') {
        el = `<select data-k="${f.k}" style="width:${f.w}">${f.opts!.map((o) => `<option${o === v[f.k] ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      } else if (f.kind === 'num') {
        el = `<input data-k="${f.k}" class="pf-num" data-dec="${f.dec}" value="${hidden ? '' : fmt(v[f.k], f.dec!)}" autocomplete="off"${f.ro || hidden ? ' readonly tabindex="-1"' : ''}>`;
      } else {
        el = `<input data-k="${f.k}" class="pf-txt${f.upper ? ' up' : ''}" value="${esc(v[f.k] ?? '')}" autocomplete="off" spellcheck="false" style="width:${f.w ?? '200px'}">`;
      }
      const more = (f.after ?? []).map((a) => `${a.label ? `<span class="pf-l in${a.small ? ' sm' : ''}">${esc(a.label)}${a.label === '+' ? '' : ' :'}</span>` : ''}${field({ ...a, after: [] })}`).join('');
      return el + more;
    };
    const cell = (f: Fld | null, cls = '') => !f ? `<div class="pf-cell ${cls}"></div>` :
      `<div class="pf-cell ${cls}"><span class="pf-l${f.small ? ' sm' : ''}">${esc(f.label)}</span><span class="pf-c">${f.sep ?? ':'}</span><span class="pf-v">${field(f)}</span></div>`;

    if (jewel) {
      p.el.classList.add('marg-prod-jw');
      const jwTop = h('div', { class: 'pf-jw-main' });
      const sel = (k: string, opts: string[], w = '78px') =>
        `<select data-k="${k}" style="width:${w}">${opts.map((o) => `<option${o === v[k] ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      const txt = (k: string, w = '260px', upper = true) =>
        `<input data-k="${k}" class="pf-txt${upper ? ' up' : ''}" value="${esc(v[k] ?? '')}" autocomplete="off" spellcheck="false" style="width:${w}">`;
      const numIn = (k: string, dec = 2, w = '100px', ro = false) =>
        `<input data-k="${k}" class="pf-num" data-dec="${dec}" value="${fmt(v[k], dec)}" autocomplete="off" style="width:${w}"${ro ? ' readonly tabindex="-1"' : ''}>`;
      const row1 = (lbl: string, valHtml: string) =>
        `<div class="pf-jw-row"><span class="pf-jw-l">${esc(lbl)}</span><span class="pf-jw-c">:</span><span class="pf-jw-v">${valHtml}</span></div>`;
      const row2 = (l1: string, v1: string, l2: string, v2: string) =>
        `<div class="pf-jw-row two"><span class="pf-jw-l">${esc(l1)}</span><span class="pf-jw-c">:</span><span class="pf-jw-v">${v1}</span><span class="pf-jw-l2">${esc(l2)}</span><span class="pf-jw-c2">:</span><span class="pf-jw-v2">${v2}</span></div>`;

      jwTop.innerHTML = [
        row1('GROUP', `${sel('group_on', YN, '64px')}&nbsp;&nbsp;${txt('group', '280px')}`),
        row1('SALT', `${sel('salt_on', YN, '64px')}&nbsp;&nbsp;${txt('salt', '280px')}`),
        row1('CODE', txt('code', '220px')),
        row1('Product', txt('name', '360px')),
        row1('Barcode', txt('barcode', '260px')),
        row1('HSN/SAC', `${sel('hsn_on', YN, '64px')}&nbsp;&nbsp;${txt('hsn', '180px')}`),
        row1('SGST', `${sel('local', ['Taxable', 'Tax Paid', 'Exempted'], '96px')}&nbsp;<span class="pf-jw-inline">%</span>${numIn('sgst', 2, '72px')}<span class="pf-jw-inline">CGST %:</span>${numIn('cgst', 2, '72px', true)}<span class="pf-jw-inline">IGST %:</span>${numIn('igst', 2, '72px')}`),
        row2('Unit', txt('unit', '120px'), 'Diamond/Stone', sel('jw_diamond_stone', YN, '64px')),
        row2('Type', sel('jw_orn_type', ['Ornaments-Silver', 'Ornaments-Gold', 'Diamond', 'Other'], '160px'), 'Rate', sel('jw_rate_type', ['Cur.Rates', 'Fix Rate', 'MRP'], '104px')),
        row2('Margin %', `<input data-k="min_margin" class="pf-num" data-dec="2" value="${Number(v.min_margin) ? fmt(v.min_margin, 2) : ''}" autocomplete="off" style="width:100px">`, 'Rate of', `${numIn('jw_rate_of', 0, '56px')}<span class="pf-jw-unit">/Unit</span>`),
        row2('Making', numIn('jw_top_making', 2, '100px'), 'Charge on', sel('jw_top_making_unit', ['%', 'GM', 'PCS', 'FIX'], '64px')),
        row2('Polish', numIn('jw_polish', 3, '100px'), 'Charge on', sel('jw_polish_unit', ['GM', 'GWt', '%', 'PCS', 'FIX'], '64px')),
        row2('Extra Goods', numIn('jw_extra_goods', 2, '100px'), 'Name', txt('jw_extra_name', '180px')),
        row2('Weight', numIn('jw_weight', 3, '100px'), 'PCS/SET', numIn('jw_pcs_set', 0, '60px')),
        row2('Type', txt('type', '120px'), 'Hide', txt('hide', '70px')),
        row1('Purity %', numIn('jw_top_purity', 3, '100px')),
        row1('REF. WISE STOCK', sel('jw_ref_wise', ['YES', 'NO'], '124px')),
        row1('Discount', sel('discount', ['Applicable', 'No Discount', 'No Scheme', 'No Sch+Disc'], '124px')),
        row1('JOB HSN/SA', `${sel('jw_job_hsn_on', YN, '64px')}&nbsp;&nbsp;${txt('jw_job_hsn', '180px')}`),
        row1('JOB SGST', `${sel('jw_job_local', ['Taxable', 'Tax Paid', 'Exempted'], '96px')}&nbsp;<span class="pf-jw-inline">%</span>${numIn('jw_job_sgst', 2, '72px')}<span class="pf-jw-inline">CGST %:</span>${numIn('jw_job_cgst', 2, '72px', true)}<span class="pf-jw-inline">IGST %:</span>${numIn('jw_job_igst', 2, '72px')}`),
        row1('PHOTO', sel('jw_photo', ['No', 'Yes'], '64px')),
        row1('STORE', `<select data-k="store_id" style="width:200px">${STORE_FLD.opts!.map((o, i) => `<option value="${esc(STORE_FLD.vals![i])}"${STORE_FLD.vals![i] === String(v.store_id) ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`),
      ].join('');
      p.body.append(jwTop);
    } else {
      const top = h('div', { class: 'pf-top' });
      top.innerHTML = TOP.map((r) => r[1] || r[0]?.k === 'status'
        ? `${cell(r[0])}${cell(r[1], 'mid')}${cell(r[2], 'right')}`
        : `${cell(r[0], 'wide')}${cell(r[2], 'right')}`).join('');
      const bottom = h('div', { class: 'pf-bottom' });
      bottom.innerHTML = COLS.map((c) => `<div class="pf-col">${c.map((f) => cell(f)).join('')}</div>`).join('');
      p.body.append(top, bottom);
    }

    const byKey = (k: string) => p.body.querySelector(`[data-k="${k}"]`) as HTMLInputElement | HTMLSelectElement;

    const printCurrentTag = (mode: 'dual' | 'sticker' | '2up' | '1up' = jewel ? 'dual' : '2up') => {
      const rawName = (byKey('name') as HTMLInputElement)?.value.trim();
      const pName = (rawName && rawName !== '0') ? rawName : 'PRODUCT';
      if (jewel) {
        const bCode = (byKey('barcode') as HTMLInputElement)?.value.trim() || (byKey('code') as HTMLInputElement)?.value.trim() || (existing?.id ? `PA${String(existing.id).padStart(6, '0')}` : 'PA000001');
        const gw = Number((byKey('jw_gw') as HTMLInputElement)?.value) || 0;
        const less = Number((byKey('jw_less') as HTMLInputElement)?.value) || 0;
        const nw = Number((byKey('jw_nw') as HTMLInputElement)?.value) || Math.max(0, gw - less);
        const mkg = (byKey('jw_mkg') as HTMLInputElement)?.value.trim() || '5.00 %';
        const metal = (byKey('jw_metal') as HTMLSelectElement)?.value || 'SILVER';
        printJewelTagWeb({ code: bCode, name: pName, gw, less, nw, mkg, metal }, mode as 'dual' | 'sticker');
      } else {
        const bCode = (byKey('barcode') as HTMLInputElement)?.value.trim() || (byKey('code') as HTMLInputElement)?.value.trim() || (existing?.id ? `ZC${String(existing.id).padStart(6, '0')}` : 'ZC000003');
        const pack = (byKey('pack') as HTMLInputElement)?.value.trim() || '';
        const batch = (byKey('batch') as HTMLInputElement)?.value.trim() || '8/2';
        const exp = (byKey('expiry') as HTMLInputElement)?.value.trim() || '11/2028';
        const rate = (byKey('sale_rate') as HTMLInputElement)?.value.trim() || (byKey('mrp') as HTMLInputElement)?.value.trim() || '99';
        const compName = (company as any)?.name || 'TAMRAKAR AGROTECH';
        const code = (company as any)?.company_code || '';
        const companyStr = code && !compName.includes(code) ? `${compName} ${code}` : compName;
        import('./agrotag.ts').then((m) => m.printAgroStickerWeb({
          company: companyStr,
          name: pack && !pName.toLowerCase().includes(pack.toLowerCase()) ? `${pName} ${pack}` : pName,
          batch,
          exp,
          rate,
          code: bCode,
        }, mode === '1up' ? '1up' : '2up'));
      }
    };

    let qrBox: HTMLElement | null = null;
    if (jewel) {
      const jw = h('div', { class: 'pf-jw' });
      const tagBtn = h('button', {
        type: 'button',
        class: 'btn sm',
        style: 'float: right; margin-top: -3px; background: #0284c7; color: #fff; font-weight: 700; font-size: 11px; padding: 3px 12px; cursor: pointer; border: none; border-radius: 3px;'
      }, '🖨️ Print Jewellery Tag (Alt+P)');
      tagBtn.onclick = () => printCurrentTag('dual');

      const jwHead = h('div', { class: 'pf-jw-h' }, 'JEWELLERY DETAIL (GW · LESS · NW · MKG · SCANNABLE QR)');
      jwHead.append(tagBtn);

      const jwWrap = h('div', { style: 'display: flex; gap: 12px; padding: 6px 14px; background: #f8fafc; align-items: flex-start;' });
      const jwCols = h('div', { class: 'pf-bottom', style: 'flex: 1; border-top: none;' });
      jwCols.innerHTML = JW_COLS.map((c) => `<div class="pf-col" style="padding-top: 2px;">${c.map((f) => cell(f)).join('')}</div>`).join('');

      qrBox = h('div', {
        class: 'pf-qr-preview',
        style: 'width: 220px; background: #fff; border: 1.5px solid #0f172a; border-radius: 6px; padding: 8px; display: flex; flex-direction: column; align-items: center; justify-content: center; box-shadow: 0 1px 4px rgba(0,0,0,0.15); flex-shrink: 0;'
      });
      jwWrap.append(jwCols, qrBox);
      jw.append(jwHead, jwWrap);
      p.body.append(jw);
    } else {
      const tagBtn = h('button', {
        type: 'button',
        class: 'btn sm',
        style: 'float: right; margin-top: -3px; background: #0f766e; color: #fff; font-weight: 700; font-size: 11px; padding: 3px 12px; cursor: pointer; border: none; border-radius: 3px;'
      }, '📦 Print Product Sticker (Alt+P)');
      tagBtn.onclick = () => printCurrentTag('2up');

      const stHead = h('div', { class: 'pf-jw-h' }, 'PRODUCT STICKER & QR (COMPANY · NAME · BATCH/EXP · RATE · QR DETAILS)');
      stHead.append(tagBtn);

      const stWrap = h('div', { style: 'display: flex; gap: 14px; padding: 6px 14px; background: #f8fafc; align-items: center; justify-content: space-between;' });
      const stNotice = h('div', { style: 'font-size: 11.5px; color: #475569; flex: 1;' }, 'Product barcode sticker with scannable QR details for TSC TE244 printer. Press Alt+P or click button to print.');
      qrBox = h('div', {
        class: 'pf-qr-preview',
        style: 'width: 260px; background: #fff; border: 1.5px solid #0f172a; border-radius: 6px; padding: 6px; display: flex; flex-direction: column; align-items: center; justify-content: center; box-shadow: 0 1px 4px rgba(0,0,0,0.15); flex-shrink: 0;'
      });
      stWrap.append(stNotice, qrBox);
      const stBox = h('div', { class: 'pf-jw' });
      stBox.append(stHead, stWrap);
      p.body.append(stBox);

      const updateSticker = () => {
        if (!qrBox) return;
        const rawName = (byKey('name') as HTMLInputElement)?.value.trim();
        const pName = (rawName && rawName !== '0') ? rawName : 'PRODUCT';
        const bCode = (byKey('barcode') as HTMLInputElement)?.value.trim() || (byKey('code') as HTMLInputElement)?.value.trim() || (existing?.id ? `ZC${String(existing.id).padStart(6, '0')}` : 'ZC000003');
        const pack = (byKey('pack') as HTMLInputElement)?.value.trim() || '';
        const batch = (byKey('batch') as HTMLInputElement)?.value.trim() || '8/2';
        const exp = (byKey('expiry') as HTMLInputElement)?.value.trim() || '11/2028';
        const rate = (byKey('sale_rate') as HTMLInputElement)?.value.trim() || (byKey('mrp') as HTMLInputElement)?.value.trim() || '99';
        const compName = (company as any)?.name || 'TAMRAKAR AGROTECH';
        const code = (company as any)?.company_code || '';
        const companyStr = code && !compName.includes(code) ? `${compName} ${code}` : compName;
        import('./agrotag.ts').then((m) => {
          qrBox!.innerHTML = `
            <div style="font-size: 8.5px; font-weight: 800; color: #0f766e; text-transform: uppercase; margin-bottom: 2px;">📦 AGROTECH STICKER (QR WITH DETAILS)</div>
            <div style="width: 250px; height: 125px; border: 1px solid #cbd5e1; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); background: #fff;">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 25" width="100%" height="100%" shape-rendering="crispEdges">
                ${m.agroStickerSingleSvg({ company: companyStr, name: pack && !pName.toLowerCase().includes(pack.toLowerCase()) ? `${pName} ${pack}` : pName, batch, exp, rate, code: bCode }, 0, 0)}
              </svg>
            </div>
          `;
        });
      };
      (byKey('name') as HTMLInputElement | null)?.addEventListener('input', updateSticker);
      (byKey('barcode') as HTMLInputElement | null)?.addEventListener('input', updateSticker);
      (byKey('pack') as HTMLInputElement | null)?.addEventListener('input', updateSticker);
      (byKey('batch') as HTMLInputElement | null)?.addEventListener('input', updateSticker);
      (byKey('expiry') as HTMLInputElement | null)?.addEventListener('input', updateSticker);
      (byKey('sale_rate') as HTMLInputElement | null)?.addEventListener('input', updateSticker);
      setTimeout(updateSticker, 0);
    }

    const inputs = [...p.body.querySelectorAll('input:not([readonly]), select')] as (HTMLInputElement | HTMLSelectElement)[];

    if (jewel) {
      const gwEl = byKey('jw_gw') as HTMLInputElement | null;
      const lessEl = byKey('jw_less') as HTMLInputElement | null;
      const nwEl = byKey('jw_nw') as HTMLInputElement | null;
      const wtEl = byKey('jw_weight') as HTMLInputElement | null;
      const mkgEl = byKey('jw_mkg') as HTMLInputElement | null;
      const mkValEl = byKey('jw_making') as HTMLInputElement | null;
      const mkUnitEl = byKey('jw_making_unit') as HTMLSelectElement | null;
      const metalEl = byKey('jw_metal') as HTMLSelectElement | null;

      const updateJewelQr = () => {
        if (!qrBox) return;
        const rawName = (byKey('name') as HTMLInputElement)?.value.trim();
        const pName = (rawName && rawName !== '0') ? rawName : 'PRODUCT';
        const bCode = (byKey('barcode') as HTMLInputElement)?.value.trim() || (byKey('code') as HTMLInputElement)?.value.trim() || (existing?.id ? `PA${String(existing.id).padStart(6, '0')}` : 'PA000001');
        const gw = Number(gwEl?.value) || 0;
        const less = Number(lessEl?.value) || 0;
        const nw = Number(nwEl?.value) || Math.max(0, gw - less);
        const mkg = mkgEl?.value.trim() || '5.00 %';
        const metal = metalEl?.value || 'SILVER';
        const svg = jewelTagSvg({ code: bCode, name: pName, gw, less, nw, mkg, metal });
        const bSvg = barcode128Svg(bCode, 24, 1.1);
        qrBox.innerHTML = `
          <!-- SECTION 1: PHYSICAL BARCODE STICKER (Screenshot 2: Serial No + 1D Barcode + Product Name) -->
          <div style="width: 100%; background: #ffffff; border: 1.5px solid #0f172a; border-radius: 4px; padding: 4px 6px; box-sizing: border-box; text-align: center; margin-bottom: 6px;">
            <div style="font-size: 8.5px; font-weight: 800; color: #475569; text-transform: uppercase; margin-bottom: 1px;">📦 PHYSICAL STICKER (1D)</div>
            <div style="font-family: monospace; font-size: 13px; font-weight: 900; color: #000; letter-spacing: 0.8px;">${esc(bCode)}</div>
            <div style="width: 100%; height: 24px; margin: 2px 0;">${bSvg}</div>
            <div style="font-size: 11px; font-weight: 800; text-transform: uppercase; color: #000; max-width: 195px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${esc(pName)}</div>
          </div>

          <!-- SECTION 2: 2D QR CODE + WEIGHTS -->
          <div style="width: 100%; background: #f8fafc; border: 1px dashed #94a3b8; border-radius: 4px; padding: 4px; box-sizing: border-box; text-align: center;">
            <div style="font-size: 8.5px; font-weight: 800; color: #0369a1; text-transform: uppercase; margin-bottom: 2px;">▣ 2D QR CODE + WEIGHTS</div>
            <div style="width: 64px; height: 64px; margin: 0 auto 3px;">${svg}</div>
            <div style="font-family: monospace; font-size: 9.5px; width: 100%; border-top: 1px dashed #cbd5e1; padding-top: 3px; color: #000; text-align: left;">
              <div style="display:flex; justify-content:space-between;"><span>GW:</span><b>${gw.toFixed(3)}</b></div>
              <div style="display:flex; justify-content:space-between;"><span>LESS:</span><b>${less.toFixed(3)}</b></div>
              <div style="display:flex; justify-content:space-between; color:#15803d; font-weight:bold;"><span>NW:</span><b>${nw.toFixed(3)}</b></div>
              <div style="display:flex; justify-content:space-between;"><span>MKG:</span><b>${esc(mkg)}</b></div>
            </div>
          </div>

          <!-- ACTIONS: Dual Tag Print & Barcode Sticker Print -->
          <div style="display: flex; gap: 4px; width: 100%; margin-top: 6px;">
            <button type="button" class="btn-qr-dual" title="Print Dual Tag with Barcode & QR" style="flex: 1; background: #0284c7; color: #fff; font-size: 10px; font-weight: 700; padding: 5px 2px; border: none; border-radius: 3px; cursor: pointer;">
              🏷️ Dual Tag
            </button>
            <button type="button" class="btn-qr-sticker" title="Print 1D Barcode Sticker (Screenshot Style)" style="flex: 1; background: #0f766e; color: #fff; font-size: 10px; font-weight: 700; padding: 5px 2px; border: none; border-radius: 3px; cursor: pointer;">
              📦 Barcode
            </button>
          </div>
        `;
        const dualBtn = qrBox.querySelector('.btn-qr-dual') as HTMLButtonElement | null;
        if (dualBtn) dualBtn.onclick = () => printCurrentTag('dual');
        const stickerBtn = qrBox.querySelector('.btn-qr-sticker') as HTMLButtonElement | null;
        if (stickerBtn) stickerBtn.onclick = () => printCurrentTag('sticker');
      };

      const calcNw = () => {
        if (!gwEl || !lessEl || !nwEl) return;
        const g = Number(gwEl.value) || 0;
        const l = Number(lessEl.value) || 0;
        const net = Math.max(0, g - l);
        nwEl.value = fmt(net, 3);
        if (wtEl) wtEl.value = fmt(net, 3);
        updateJewelQr();
      };
      gwEl?.addEventListener('input', calcNw);
      lessEl?.addEventListener('input', calcNw);
      gwEl?.addEventListener('blur', calcNw);
      lessEl?.addEventListener('blur', calcNw);

      mkValEl?.addEventListener('input', () => {
        if (mkgEl && mkValEl) mkgEl.value = `${mkValEl.value} ${mkUnitEl?.value || '%'}`;
        updateJewelQr();
      });
      mkUnitEl?.addEventListener('change', () => {
        if (mkgEl && mkValEl) mkgEl.value = `${mkValEl.value} ${mkUnitEl.value || '%'}`;
        updateJewelQr();
      });
      (byKey('name') as HTMLInputElement | null)?.addEventListener('input', updateJewelQr);
      (byKey('barcode') as HTMLInputElement | null)?.addEventListener('input', updateJewelQr);

      // Sync top Jewellery form fields with JEWELLERY DETAIL section
      const topMkVal = byKey('jw_top_making') as HTMLInputElement | null;
      const topMkUnit = byKey('jw_top_making_unit') as HTMLSelectElement | null;
      const topPur = byKey('jw_top_purity') as HTMLInputElement | null;
      const botPur = byKey('jw_purity') as HTMLInputElement | null;
      const ornType = byKey('jw_orn_type') as HTMLSelectElement | null;
      const jsg = byKey('jw_job_sgst') as HTMLInputElement | null;
      const jcg = byKey('jw_job_cgst') as HTMLInputElement | null;
      const jig = byKey('jw_job_igst') as HTMLInputElement | null;

      topMkVal?.addEventListener('input', () => {
        if (mkValEl) mkValEl.value = topMkVal.value;
        if (mkgEl) mkgEl.value = `${topMkVal.value} ${topMkUnit?.value || '%'}`;
        updateJewelQr();
      });
      topMkUnit?.addEventListener('change', () => {
        if (mkUnitEl) mkUnitEl.value = topMkUnit.value;
        if (mkgEl) mkgEl.value = `${topMkVal?.value || '0'} ${topMkUnit.value}`;
        updateJewelQr();
      });
      mkValEl?.addEventListener('input', () => { if (topMkVal) topMkVal.value = mkValEl.value; });
      mkUnitEl?.addEventListener('change', () => { if (topMkUnit) topMkUnit.value = mkUnitEl.value; });
      topPur?.addEventListener('input', () => { if (botPur) botPur.value = topPur.value; });
      botPur?.addEventListener('input', () => { if (topPur) topPur.value = botPur.value; });
      ornType?.addEventListener('change', () => {
        if (!metalEl) return;
        if (ornType.value.includes('Gold')) metalEl.value = 'GOLD';
        else if (ornType.value.includes('Silver')) metalEl.value = 'SILVER';
        else metalEl.value = 'OTHER';
        updateJewelQr();
      });
      jsg?.addEventListener('input', () => { const n = Number(jsg.value) || 0; if (jcg) jcg.value = fmt(n, 2); if (jig) jig.value = fmt(n * 2, 2); });
      jig?.addEventListener('input', () => { const n = Number(jig.value) || 0; if (jcg) jcg.value = fmt(n / 2, 2); if (jsg) jsg.value = fmt(n / 2, 2); });

      updateJewelQr();
    }
    p.body.querySelectorAll<HTMLInputElement>('input.up').forEach((el) => el.addEventListener('input', () => {
      const at = el.selectionStart; el.value = el.value.toUpperCase(); el.setSelectionRange(at, at);
    }));
    p.body.querySelectorAll<HTMLInputElement>('input.pf-num').forEach((el) => {
      el.addEventListener('focus', () => el.select());
      el.addEventListener('blur', () => { if (!el.readOnly) el.value = fmt(el.value, Number(el.dataset.dec)); });
    });
    // SGST = CGST = half of IGST.
    const sg = byKey('sgst') as HTMLInputElement, ig = byKey('igst') as HTMLInputElement, cg = byKey('cgst') as HTMLInputElement;
    sg.addEventListener('input', () => { const n = Number(sg.value) || 0; cg.value = fmt(n, 2); ig.value = fmt(n * 2, 2); });
    ig.addEventListener('input', () => { const n = Number(ig.value) || 0; cg.value = fmt(n / 2, 2); sg.value = fmt(n / 2, 2); });

    // Expiry MM/YY auto-format on blur
    const expEl = byKey('expiry') as HTMLInputElement | null;
    if (expEl) {
      expEl.addEventListener('blur', () => {
        const val = expEl.value.trim();
        if (!val) return;
        const m = val.match(/^(\d{1,2})[/-]?(\d{2}|\d{4})$/);
        if (m) {
          const mm = String(Number(m[1])).padStart(2, '0');
          const yy = m[2].length === 4 ? m[2].slice(2) : m[2].padStart(2, '0');
          if (Number(mm) >= 1 && Number(mm) <= 12) {
            expEl.value = `${mm}/${yy}`;
          }
        }
      });
    }

    const start = byKey('name') as HTMLInputElement;
    setTimeout(() => { start.focus(); start.select(); }, 0);
    let dirty = false;
    p.body.addEventListener('input', () => { dirty = true; });
    p.body.addEventListener('change', () => { dirty = true; });

    let done = false;
    const finish = (r: Item | null) => { if (done) return; done = true; p.close(); resolve(r); };
    const save = async () => {
      const name = start.value.trim();
      if (!name) { toast('Enter the Product name', true); start.focus(); return; }
      if (!(await confirmBox('Save ?'))) { inputs[inputs.length - 1].focus(); return; }
      const out: Record<string, string> = {};
      for (const el of p.body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-k]')) out[el.dataset.k!] = el.value.trim();
      const { sgst: _s, cgst: _c, igst, jw_top_making: _tm, jw_top_making_unit: _tmu, jw_top_purity: _tp, ...rest } = out;
      const gstVal = Number(igst) || (Number(_s) * 2) || (Number(_c) * 2) || 0;
      const body: Record<string, unknown> = { gst_rate: gstVal, opening_stock: existing?.opening_stock ?? 0 };
      const details: Record<string, string> = { ...det };
      for (const [k, val] of Object.entries(rest)) {
        if (ITEM_COLS.includes(k)) body[k] = ['mrp', 'sale_rate', 'rate_a', 'rate_b', 'purchase_rate', 'min_stock', 'reorder_qty', 'opening_stock'].includes(k) ? Number(val) || 0 : val;
        else details[k] = val;
      }
      body.rate_a = Number(body.sale_rate) || 0;
      details.rate_b = String(Number(body.rate_b) || 0);
      body.name = name;
      if (!cost) { delete body.purchase_rate; delete details.cost; if (isNew) body.purchase_rate = 0; }

      // Validate & normalize Expiry
      let cleanExp = out.expiry !== undefined ? out.expiry.trim() : (existing?.expiry ?? '');
      if (cleanExp) {
        const m = cleanExp.match(/^(\d{1,2})[/-]?(\d{2}|\d{4})$/);
        if (m) {
          const mm = Number(m[1]);
          const yy = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
          if (mm >= 1 && mm <= 12) {
            const lastDay = new Date(yy, mm, 0).getDate();
            cleanExp = `${yy}-${String(mm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
          } else {
            toast('Enter valid expiry MM/YY (month 01-12)', true);
            expEl?.focus();
            return;
          }
        } else if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanExp)) {
          toast('Enter valid expiry as MM/YY, e.g. 12/28', true);
          expEl?.focus();
          return;
        }
      }
      body.expiry = cleanExp;
      if (out.batch) body.batch = out.batch.trim().toUpperCase();
      if (out.opening_stock) body.opening_stock = Number(out.opening_stock) || 0;

      body.details = details;
      try {
        const r = isNew ? await api<{ id: number }>('/items', { method: 'POST', body }) : await api(`/items/${existing!.id}`, { method: 'PUT', body });
        const id = isNew ? (r as { id: number }).id : existing!.id;

        // If no barcode was typed, auto-generate and link one (e.g. FL000012 or PA000012)
        if (!out.barcode?.trim() && !details.barcode?.trim()) {
          const prefix = jewel ? (out.jw_prefix?.trim() || name.slice(0, 2).toUpperCase() || 'JW') : 'FL';
          const autoCode = `${prefix}${String(id).padStart(6, '0')}`;
          await api(`/items/${id}/barcode`, { method: 'PUT', body: { barcode: autoCode } }).catch(() => {});
        }

        toast(isNew ? 'Product saved (QR code created)' : 'Product updated');
        const savedItem = await api<Item>(`/items/${id}`);
        const printNow = await confirmBox(jewel ? 'Print QR Tag now ?' : 'Print Barcode Sticker now ?');
        if (printNow) {
          printCurrentTag(jewel ? 'dual' : '2up');
        }
        finish(savedItem);
      } catch (e) { toast((e as Error).message, true); }
    };

    p.beforeEsc = async () => {
      if (!dirty) { finish(null); return true; }
      const y = await margConfirm('Exit W/o Save');
      if (y) finish(null);
      return y;
    };

    p.onKey = (e, k) => {
      const allInputs = [...p.body.querySelectorAll('input:not([readonly]), select')] as (HTMLInputElement | HTMLSelectElement)[];
      const t = e.target as HTMLElement;
      const i = allInputs.indexOf(t as HTMLInputElement);
      if (k === 'Escape') {
        p.beforeEsc!();
        return true;
      }
      if (i < 0) return false;
      const isSel = t.tagName === 'SELECT';
      if (k === 'Enter' || k === 'Tab' || (k === 'ArrowDown' && !isSel)) {
        if (i === allInputs.length - 1) save(); else { const n = allInputs[i + 1]; n.focus(); if (n instanceof HTMLInputElement) n.select(); }
        return true;
      }
      if (k === 'Shift+Tab' || (k === 'ArrowUp' && !isSel)) {
        const n = allInputs[Math.max(0, i - 1)]; n.focus(); if (n instanceof HTMLInputElement) n.select();
        return true;
      }
      if (k === 'Alt+P' || k === 'Alt+p') { printCurrentTag(jewel ? 'dual' : 'sticker'); return true; }
      if (k === 'Ctrl+W' || k === 'Ctrl+S' || k === 'PageDown') { save(); return true; }   // MARG saves with Ctrl+W → "Yes"
      return false;
    };
  });
}
