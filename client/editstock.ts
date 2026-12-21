// EDIT STOCK (Stocks → Edit Stock) — native MARG-styled stock adjustment workflow.
// Normal users submit positive (+1, +5) or negative (-2, -10) stock adjustments with remarks.
// Actual available stock NEVER changes until a SuperAdmin approves the request in the
// SuperAdmin Portal → Stock Adjustment Approval.
import { api, esc, h, toast, openWin, today, topWin } from './ui.ts';
import { margBar, margPop } from './margui.ts';
import { addExportToMargBar, downloadCsv } from './export.ts';
import type { Item } from './masters.ts';

interface StockAdjRow {
  id: number;
  request_code: string;
  item_id: number;
  item_name: string;
  item_code: string;
  unit?: string;
  pack?: string;
  old_stock: number;
  adj_qty: number;
  adj_type: 'Increase' | 'Decrease';
  requested_final_stock: number;
  current_stock: number;
  applied_before_stock: number | null;
  applied_final_stock: number | null;
  remarks: string;
  mr_id?: number | null;
  mr_name?: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  requested_by_name: string;
  requested_at: string;
  action_by_name: string;
  action_at: string | null;
  action_remarks: string;
}

const f2 = (n: unknown) => Number(n ?? 0).toFixed(2);
const qty = (n: unknown) => {
  const v = Math.round(Number(n ?? 0) * 1000) / 1000;
  return String(v);
};
const signedQty = (n: number) => (n > 0 ? `+${qty(n)}` : qty(n));
const itemCodeOf = (it: Item & { details?: string }) => {
  try {
    const d = JSON.parse(String(it.details || '{}'));
    return String(d.code || d.barcode || '').trim();
  } catch { return ''; }
};
const allowsNeg = (it: Item & { details?: string }) => {
  try {
    const d = JSON.parse(String(it.details || '{}'));
    return String(d.negative || '').toUpperCase() === 'YES';
  } catch { return false; }
};

function statusBadge(st: string): string {
  if (st === 'Approved') return '<span style="background:#dcfce7;color:#166534;border:1px solid #86efac;padding:1px 5px;border-radius:3px;font-size:10px;font-weight:bold;white-space:nowrap;">Approved</span>';
  if (st === 'Rejected') return '<span style="background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;padding:1px 5px;border-radius:3px;font-size:10px;font-weight:bold;white-space:nowrap;">Rejected</span>';
  return '<span style="background:#fef9c3;color:#854d0e;border:1px solid #fde047;padding:1px 4px;border-radius:3px;font-size:10px;font-weight:bold;white-space:nowrap;">Pending Approval</span>';
}

export async function editStock() {
  const w = openWin('EDIT STOCK (ADJUSTMENT REQUEST)', 'full', '');
  w.el.classList.add('marg');
  w.setFoot('<span><b>Enter</b>-Adjust</span><span><b>↑↓/PgUp/PgDn/Home/End</b>-Move</span><span><b>F5</b>-Products/Requests</span><span><b>F10</b>-Filter</span><span><b>Tab/?</b>-Search</span><span><b>Ctrl+R</b>-Refresh</span><span><b>Alt+X</b>-Excel</span><span><b>Alt+P</b>-Print</span><span><b>Esc</b>-Exit</span>');

  let activeTab: 'products' | 'history' = 'products';
  let statusFilter: 'ALL' | 'Pending' | 'Approved' | 'Rejected' = 'ALL';
  let items: (Item & { details?: string; stock: number })[] = [];
  let view: (Item & { details?: string; stock: number })[] = [];
  let requests: StockAdjRow[] = [];
  let sel = 0;
  let histSel = 0;
  /** M.R. list for the adjustment box (loaded once); adjOpen stops a second box opening. */
  let salesmen: { id: number; name: string; area?: string }[] | null = null;
  let adjOpen = false;

  const screen = h('div', { style: 'display:flex;flex-direction:column;height:100%;background:var(--marg-bg);font-family:"Courier New",Consolas,monospace;' });
  const bar = margBar('EDIT STOCK — STOCK ADJUSTMENT REQUEST');
  addExportToMargBar(bar, { onCsv: exportCsv });

  const tabBar = h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;border-bottom:1px solid #8ca2b5;background:#dce7f2;' });
  const tabBtns = h('div', { style: 'display:flex;gap:6px;align-items:center;' });
  const btnProducts = h('button', { type: 'button', style: 'padding:4px 12px;font:bold 13px Tahoma,Arial,sans-serif;border:1px solid #556b7d;cursor:pointer;' }, '1. Edit Stock (Products)');
  const btnHistory = h('button', { type: 'button', style: 'padding:4px 12px;font:bold 13px Tahoma,Arial,sans-serif;border:1px solid #556b7d;cursor:pointer;' }, '2. My Requests & Status');
  tabBtns.append(btnProducts, btnHistory);
  const tabNote = h('div', { style: 'font:12px Tahoma,Arial,sans-serif;color:#1d3557;font-weight:bold;' }, 'Note: Stock changes only after SuperAdmin approval.');
  tabBar.append(tabBtns, tabNote);

  const productsPane = h('div', { style: 'display:flex;flex-direction:column;flex:1;min-height:0;' });
  productsPane.innerHTML = `
    <div style="display:grid;grid-template-columns:minmax(0,1fr) 150px 140px 130px 90px 120px;gap:10px;padding:6px 16px;background:#d8e7f3;border-bottom:1px solid #99a;color:var(--marg-lbl);font:bold 14px Tahoma,Arial,sans-serif;">
      <span>PRODUCT DESCRIPTION</span><span>CODE / SKU</span><span>PACKING</span><span style="text-align:right;">CURRENT STOCK</span><span>UNIT</span><span style="text-align:right;">M.R.P.</span>
    </div>
    <div class="es-rows" style="flex:1;overflow:auto;background:#fff;scroll-padding-top:34px;"></div>
    <div class="marg-find" style="padding:6px 14px;border-top:1px solid #99a;background:var(--marg-bg);display:flex;align-items:center;gap:6px;">
      <span>Find ? &gt;&gt;</span><span class="brk">[</span>
      <input class="es-find" placeholder="Search product name, code, pack..." autocomplete="off" spellcheck="false" style="flex:1;max-width:420px;">
      <span class="brk">]</span>
      <span class="es-count" style="margin-left:auto;font:bold 12px Tahoma,Arial,sans-serif;color:#333;"></span>
      <button type="button" class="es-open-btn" style="padding:3px 12px;font:bold 12px Tahoma,Arial,sans-serif;background:var(--marg-bar);color:#fff;border:1px solid #163a2f;cursor:pointer;">Adjust Stock (Enter)</button>
    </div>`;

  const historyPane = h('div', { style: 'display:none;flex-direction:column;flex:1;min-height:0;' });
  historyPane.innerHTML = `
    <div class="es-filters" style="display:flex;gap:6px;align-items:center;padding:6px 12px;background:#eef3f8;border-bottom:1px solid #b5c4d2;font-family:Tahoma,Arial,sans-serif;"></div>
    <div style="flex:1;overflow:auto;background:#fff;">
      <table class="marg-grid es-hist-tbl">
        <thead>
          <tr>
            <th style="width:9.5%;">REQ ID</th>
            <th style="width:12.5%;">PRODUCT</th>
            <th style="width:7.5%;">CODE</th>
            <th class="n" style="width:4.5%;">OLD</th>
            <th style="width:6.5%;">TYPE</th>
            <th class="n" style="width:5%;">ADJ</th>
            <th class="n" style="width:6%;">PROPOSED</th>
            <th class="n" style="width:5.5%;">APPLIED</th>
            <th style="width:10.5%;">REMARKS</th>
            <th style="width:6.5%;">REQ. BY</th>
            <th style="width:8.5%;">DATE &amp; TIME</th>
            <th class="c" style="width:8%;">STATUS</th>
            <th style="width:9.5%;">ADMIN REMARKS</th>
          </tr>
        </thead>
        <tbody class="es-hist-body"></tbody>
      </table>
    </div>`;

  screen.append(bar, tabBar, productsPane, historyPane);
  w.body.append(screen);

  const rowsBox = productsPane.querySelector('.es-rows') as HTMLElement;
  const findInput = productsPane.querySelector('.es-find') as HTMLInputElement;
  const countEl = productsPane.querySelector('.es-count') as HTMLElement;
  const openBtn = productsPane.querySelector('.es-open-btn') as HTMLButtonElement;
  const filterBar = historyPane.querySelector('.es-filters') as HTMLElement;
  const histBody = historyPane.querySelector('.es-hist-body') as HTMLElement;

  const paintTabs = () => {
    const on = 'background:var(--marg-bar);color:#fff;border-color:var(--marg-bar);';
    const off = 'background:#f4f7fa;color:#111;border-color:#7d93a6;';
    btnProducts.style.cssText = `padding:4px 12px;font:bold 13px Tahoma,Arial,sans-serif;border:1px solid;cursor:pointer;${activeTab === 'products' ? on : off}`;
    btnHistory.style.cssText = `padding:4px 12px;font:bold 13px Tahoma,Arial,sans-serif;border:1px solid;cursor:pointer;${activeTab === 'history' ? on : off}`;
    productsPane.style.display = activeTab === 'products' ? 'flex' : 'none';
    historyPane.style.display = activeTab === 'history' ? 'flex' : 'none';
    const pendingCount = requests.filter((r) => r.status === 'Pending').length;
    btnHistory.textContent = `2. My Requests & Status (${pendingCount} Pending)`;
    if (activeTab === 'products') setTimeout(() => findInput.focus(), 0);
  };

  const applyFilter = () => {
    const q = findInput.value.trim().toLowerCase();
    view = !q ? items : items.filter((it) => {
      const code = itemCodeOf(it).toLowerCase();
      return it.name.toLowerCase().includes(q)
        || code.includes(q)
        || String(it.pack || '').toLowerCase().includes(q);
    });
    sel = Math.min(sel, Math.max(0, view.length - 1));
    countEl.textContent = `${view.length} products`;
    drawProducts();
  };

  const drawProducts = () => {
    if (!view.length) {
      rowsBox.innerHTML = '<div style="padding:20px;color:#666;font:14px Tahoma,Arial,sans-serif;">No matching products found.</div>';
      return;
    }
    rowsBox.innerHTML = view.map((it, i) => {
      const isSel = i === sel;
      const code = itemCodeOf(it);
      return `<div data-i="${i}" style="display:grid;grid-template-columns:minmax(0,1fr) 150px 140px 130px 90px 120px;gap:10px;padding:4px 16px;border-bottom:1px solid #e5ebf0;cursor:pointer;font-size:15px;font-weight:bold;${isSel ? 'background:var(--marg-sel);color:#fff;' : 'color:#10203f;'}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.name.toUpperCase())}</span>
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;">${esc(code || '-')}</span>
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;">${esc((it.pack || '').toUpperCase())}</span>
        <span style="text-align:right;">${esc(qty(it.stock))}</span>
        <span style="font-size:13px;">${esc(it.unit || 'PCS')}</span>
        <span style="text-align:right;">${f2(it.mrp)}</span>
      </div>`;
    }).join('');
    rowsBox.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  const drawHistory = () => {
    const STATUSES: ('ALL' | 'Pending' | 'Approved' | 'Rejected')[] = ['ALL', 'Pending', 'Approved', 'Rejected'];
    filterBar.innerHTML = STATUSES.map((st, idx) => {
      const cnt = st === 'ALL' ? requests.length : requests.filter((r) => r.status === st).length;
      const active = statusFilter === st;
      return `<button type="button" data-st="${st}" style="padding:3px 10px;font:bold 12px Tahoma,Arial,sans-serif;border:1px solid ${active ? 'var(--marg-bar)' : '#94a3b8'};background:${active ? 'var(--marg-bar)' : '#fff'};color:${active ? '#fff' : '#1e293b'};cursor:pointer;border-radius:2px;">[${idx + 1}] ${st} (${cnt})</button>`;
    }).join('') + '<button type="button" class="es-refresh" style="margin-left:auto;padding:3px 10px;font:bold 12px Tahoma,Arial,sans-serif;border:1px solid #64748b;background:#fff;cursor:pointer;border-radius:2px;">Refresh (Ctrl+R)</button>';

    filterBar.querySelectorAll<HTMLButtonElement>('button[data-st]').forEach((btn) => {
      btn.onclick = () => { statusFilter = btn.dataset.st as any; histSel = 0; drawHistory(); };
    });
    const refBtn = filterBar.querySelector('.es-refresh') as HTMLButtonElement | null;
    if (refBtn) refBtn.onclick = () => loadData();

    const rows = requests.filter((r) => statusFilter === 'ALL' || r.status === statusFilter);
    histSel = Math.min(histSel, Math.max(0, rows.length - 1));
    if (!rows.length) {
      histBody.innerHTML = '<tr><td colspan="13" style="padding:20px;text-align:center;color:#666;">No stock adjustment requests found.</td></tr>';
      return;
    }
    histBody.innerHTML = rows.map((r, i) => {
      const isSel = i === histSel;
      return `
      <tr data-hi="${i}" style="cursor:pointer;${isSel ? 'background:#dbeafe;outline:1px solid #2563eb;' : ''}">
        <td style="font-weight:bold;color:#0f172a;">${esc(r.request_code)}</td>
        <td style="font-weight:bold;">${esc(r.item_name.toUpperCase())}</td>
        <td>${esc(r.item_code || '-')}</td>
        <td class="n">${esc(qty(r.old_stock))}</td>
        <td style="font-weight:bold;color:${r.adj_type === 'Increase' ? '#15803d' : '#b91c1c'};">${esc(r.adj_type)}</td>
        <td class="n" style="font-weight:bold;color:${r.adj_qty >= 0 ? '#15803d' : '#b91c1c'};">${esc(signedQty(r.adj_qty))}</td>
        <td class="n" style="font-weight:bold;">${esc(qty(r.requested_final_stock))}</td>
        <td class="n">${r.applied_final_stock == null ? '-' : `<b>${esc(qty(r.applied_final_stock))}</b>`}</td>
        <td style="white-space:normal;word-break:break-word;">${esc(r.remarks)}${r.mr_name ? `<div style="font-size:10.5px;color:#1d4ed8;font-weight:bold;">M.R.: ${esc(r.mr_name)}</div>` : ''}</td>
        <td>${esc(r.requested_by_name || '-')}</td>
        <td style="font-size:11.5px;">${esc(r.requested_at || '')}</td>
        <td>${statusBadge(r.status)}</td>
        <td style="white-space:normal;word-break:break-word;">${esc(r.action_remarks || (r.status === 'Pending' ? 'Awaiting SuperAdmin' : '-'))}${r.action_by_name ? `<div style="font-size:10.5px;color:#475569;">By ${esc(r.action_by_name)}${r.action_at ? ` · ${esc(r.action_at)}` : ''}</div>` : ''}</td>
      </tr>`;
    }).join('');
    histBody.querySelectorAll<HTMLTableRowElement>('tr[data-hi]').forEach((tr) => {
      tr.onclick = () => { histSel = Number(tr.dataset.hi); drawHistory(); };
    });
    histBody.querySelector(`tr[data-hi="${histSel}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  async function loadData() {
    const [itList, reqList] = await Promise.all([
      api<(Item & { details?: string; stock: number })[]>('/items'),
      api<StockAdjRow[]>('/stock-adjustments?status=ALL'),
    ]);
    items = itList;
    requests = reqList;
    applyFilter();
    drawHistory();
    paintTabs();
  }

  function exportCsv() {
    if (activeTab === 'products') {
      downloadCsv(`Edit_Stock_Products_${today()}.csv`,
        ['Product', 'Code/SKU', 'Packing', 'Current Stock', 'Unit', 'MRP'],
        view.map((it) => [it.name, itemCodeOf(it), it.pack || '', qty(it.stock), it.unit || '', f2(it.mrp)]));
    } else {
      downloadCsv(`Stock_Adjustment_Requests_${today()}.csv`,
        ['Request ID', 'Product', 'Code', 'Old Stock', 'Type', 'Adjustment Qty', 'Proposed Final', 'Applied Final', 'Remarks', 'M.R.', 'Requested By', 'Requested At', 'Status', 'Action By', 'Action At', 'Admin Remarks'],
        requests.map((r) => [r.request_code, r.item_name, r.item_code, qty(r.old_stock), r.adj_type, signedQty(r.adj_qty), qty(r.requested_final_stock), r.applied_final_stock ?? '', r.remarks, r.mr_name || '', r.requested_by_name, r.requested_at, r.status, r.action_by_name, r.action_at || '', r.action_remarks]));
    }
  }

  async function printList() {
    let coName = '';
    try { const co = await api<any>('/company'); coName = co.name; } catch { /* ignore */ }
    if (activeTab === 'products') {
      const html = `<h2>${esc(coName)}</h2><h3 style="text-align:center">EDIT STOCK — PRODUCT LIST (${today()})</h3>
        <table class="grid"><tr><th>Product</th><th>Code/SKU</th><th>Packing</th><th class="n">Stock</th><th>Unit</th><th class="n">MRP</th></tr>
        ${view.map((it) => `<tr><td>${esc(it.name)}</td><td>${esc(itemCodeOf(it) || '-')}</td><td>${esc(it.pack || '')}</td><td class="n">${esc(qty(it.stock))}</td><td>${esc(it.unit || '')}</td><td class="n">${f2(it.mrp)}</td></tr>`).join('')}</table>`;
      import('./billing.ts').then((m) => m.printHtml(html, 1));
    } else {
      const rows = requests.filter((r) => statusFilter === 'ALL' || r.status === statusFilter);
      const html = `<h2>${esc(coName)}</h2><h3 style="text-align:center">STOCK ADJUSTMENT REQUESTS (${esc(statusFilter)})</h3>
        <table class="grid"><tr><th>Req ID</th><th>Product</th><th>Type</th><th class="n">Old</th><th class="n">Adj</th><th class="n">Proposed</th><th class="n">Applied</th><th>Status</th><th>Remarks</th><th>By</th><th>Date</th></tr>
        ${rows.map((r) => `<tr><td>${esc(r.request_code)}</td><td>${esc(r.item_name)}</td><td>${esc(r.adj_type)}</td><td class="n">${esc(qty(r.old_stock))}</td><td class="n">${esc(signedQty(r.adj_qty))}</td><td class="n">${esc(qty(r.requested_final_stock))}</td><td class="n">${r.applied_final_stock == null ? '-' : esc(qty(r.applied_final_stock))}</td><td>${esc(r.status)}</td><td>${esc(r.remarks)}${r.mr_name ? ` (M.R.: ${esc(r.mr_name)})` : ''}</td><td>${esc(r.requested_by_name)}</td><td>${esc(r.requested_at)}</td></tr>`).join('')}</table>`;
      import('./billing.ts').then((m) => m.printHtml(html, 1));
    }
  }

  async function openAdjustDialog(it: Item & { details?: string; stock: number }, initialMode: 'inc' | 'dec' = 'inc') {
    const curStock = Math.round(Number(it.stock || 0) * 1000) / 1000;
    const code = itemCodeOf(it);
    const negAllowed = allowsNeg(it);
    if (adjOpen) return;            // a second Enter while the box is opening
    adjOpen = true;
    try {
    if (!salesmen) salesmen = await api<{ id: number; name: string; area?: string }[]>('/salesmen').catch(() => []);
    const mrs = salesmen;

    await new Promise<void>((resolve) => {
      const p = margPop(`REQUEST STOCK ADJUSTMENT`, '<span><b>Enter</b>-Next/Submit</span><span><b>↑↓/Tab</b>-Move</span><span><b>+/-</b>-Inc/Dec</span><span><b>End/PgDn/F10/Ctrl+W</b>-Submit</span><span><b>Esc</b>-Cancel</span>', '540px');
      const box = h('div', { style: 'padding:14px 18px;background:var(--marg-bg);font-family:Tahoma,Arial,sans-serif;font-size:13.5px;' });
      box.innerHTML = `
        <div style="background:#fff;border:1px solid #94a3b8;padding:10px 12px;margin-bottom:12px;">
          <div style="font-size:15px;font-weight:bold;color:var(--marg-lbl);">${esc(it.name.toUpperCase())}${it.pack ? ` <span style="font-weight:normal;color:#475569;">(${esc(it.pack)})</span>` : ''}</div>
          <div style="font-size:12px;color:#334155;margin-top:4px;display:flex;gap:18px;flex-wrap:wrap;">
            <span>Code/SKU: <b>${esc(code || '-')}</b></span>
            <span>Unit: <b>${esc(it.unit || 'PCS')}</b></span>
            <span>Current Available Stock: <b style="color:#0f172a;font-size:14px;">${esc(qty(curStock))}</b></span>
          </div>
        </div>

        <div style="display:flex;gap:8px;margin-bottom:10px;align-items:center;">
          <label style="width:140px;font-weight:bold;color:var(--marg-lbl);">Adjustment Type :</label>
          <button type="button" data-mode="inc" style="flex:1;padding:5px 10px;font-weight:bold;border:1px solid #15803d;background:#15803d;color:#fff;cursor:pointer;">+ Increase Stock</button>
          <button type="button" data-mode="dec" style="flex:1;padding:5px 10px;font-weight:bold;border:1px solid #b91c1c;background:#fff;color:#b91c1c;cursor:pointer;">- Decrease Stock</button>
        </div>

        <div style="display:flex;gap:8px;margin-bottom:10px;align-items:center;">
          <label style="width:140px;font-weight:bold;color:var(--marg-lbl);">Adjustment Qty :</label>
          <input class="sa-qty" type="text" inputmode="decimal" placeholder="e.g. +5 or -2" autocomplete="off"
            style="flex:1;padding:5px 8px;font:bold 15px 'Courier New',monospace;border:1px solid #64748b;background:#fff;">
        </div>

        <div style="display:flex;gap:8px;margin-bottom:10px;align-items:center;">
          <label style="width:140px;font-weight:bold;color:var(--marg-lbl);">M.R. :</label>
          <select class="sa-mr" style="flex:1;padding:5px 8px;font:bold 13.5px Tahoma,Arial,sans-serif;border:1px solid #64748b;background:#fff;color:#0f172a;-webkit-text-fill-color:#0f172a;">
            <option value="">-- No M.R. --</option>
            ${mrs.map((m) => `<option value="${m.id}">${esc(m.name.toUpperCase())}${m.area ? ` (${esc(m.area)})` : ''}</option>`).join('')}
          </select>
        </div>

        <div class="sa-preview" style="background:#f8fafc;border:1px solid #cbd5e1;padding:9px 12px;margin-bottom:10px;display:grid;grid-template-columns:1fr 1fr 1fr;text-align:center;gap:6px;">
          <div><div style="font-size:11px;color:#475569;">CURRENT STOCK</div><b style="font-size:16px;">${esc(qty(curStock))}</b></div>
          <div><div style="font-size:11px;color:#475569;">ADJUSTMENT</div><b class="sa-p-adj" style="font-size:16px;">0</b></div>
          <div><div style="font-size:11px;color:#475569;">PROPOSED FINAL</div><b class="sa-p-final" style="font-size:16px;">${esc(qty(curStock))}</b></div>
        </div>
        <div class="sa-warn" style="color:#b91c1c;font-size:12px;font-weight:bold;margin-bottom:8px;display:none;"></div>

        <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:12px;">
          <label style="font-weight:bold;color:var(--marg-lbl);">Remarks / Reason * :</label>
          <textarea class="sa-rem" rows="2" placeholder="Specify why this stock adjustment is required (e.g. Physical count mismatch, Damaged goods...)"
            style="width:100%;padding:6px 8px;font:13px Tahoma,Arial,sans-serif;border:1px solid #64748b;resize:vertical;box-sizing:border-box;"></textarea>
        </div>

        <div style="font-size:11.5px;color:#854d0e;background:#fef9c3;border:1px solid #fde047;padding:6px 9px;margin-bottom:12px;">
          Actual stock will <b>NOT</b> change immediately. This request will be sent to the <b>SuperAdmin Portal</b> for approval.
        </div>

        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="sa-cancel" style="padding:6px 14px;font:bold 13px Tahoma,Arial,sans-serif;border:1px solid #64748b;background:#fff;cursor:pointer;">Cancel (Esc)</button>
          <button type="button" class="sa-submit" style="padding:6px 16px;font:bold 13px Tahoma,Arial,sans-serif;border:1px solid var(--marg-bar);background:var(--marg-bar);color:#fff;cursor:pointer;">Submit for Approval</button>
        </div>`;
      p.body.append(box);

      const incBtn = box.querySelector('button[data-mode="inc"]') as HTMLButtonElement;
      const decBtn = box.querySelector('button[data-mode="dec"]') as HTMLButtonElement;
      const qtyInp = box.querySelector('.sa-qty') as HTMLInputElement;
      const remInp = box.querySelector('.sa-rem') as HTMLTextAreaElement;
      const mrSel = box.querySelector('.sa-mr') as HTMLSelectElement;
      const pAdj = box.querySelector('.sa-p-adj') as HTMLElement;
      const pFinal = box.querySelector('.sa-p-final') as HTMLElement;
      const warn = box.querySelector('.sa-warn') as HTMLElement;
      const cancelBtn = box.querySelector('.sa-cancel') as HTMLButtonElement;
      const submitBtn = box.querySelector('.sa-submit') as HTMLButtonElement;

      let mode: 'inc' | 'dec' = initialMode;
      const paintMode = () => {
        incBtn.style.background = mode === 'inc' ? '#15803d' : '#fff';
        incBtn.style.color = mode === 'inc' ? '#fff' : '#15803d';
        decBtn.style.background = mode === 'dec' ? '#b91c1c' : '#fff';
        decBtn.style.color = mode === 'dec' ? '#fff' : '#b91c1c';
      };
      paintMode();

      const parsedAdj = (): number => {
        const raw = qtyInp.value.trim();
        if (!raw) return 0;
        const n = Number(raw);
        if (!Number.isFinite(n)) return NaN;
        if (raw.startsWith('-') || raw.startsWith('+')) return Math.round(n * 1000) / 1000;
        return Math.round((mode === 'dec' ? -Math.abs(n) : Math.abs(n)) * 1000) / 1000;
      };

      const updatePreview = () => {
        const raw = qtyInp.value.trim();
        if (raw.startsWith('-')) { mode = 'dec'; paintMode(); }
        else if (raw.startsWith('+')) { mode = 'inc'; paintMode(); }
        const adj = parsedAdj();
        if (!Number.isFinite(adj)) {
          pAdj.textContent = '?';
          pFinal.textContent = '?';
          warn.style.display = 'block';
          warn.textContent = 'Enter a valid numeric adjustment quantity.';
          return;
        }
        const final = Math.round((curStock + adj) * 1000) / 1000;
        pAdj.textContent = adj === 0 ? '0' : signedQty(adj);
        pAdj.style.color = adj > 0 ? '#15803d' : adj < 0 ? '#b91c1c' : '#0f172a';
        pFinal.textContent = qty(final);
        pFinal.style.color = final < 0 ? '#b91c1c' : '#0f172a';
        if (final < -0.0005 && !negAllowed) {
          warn.style.display = 'block';
          warn.textContent = `Invalid adjustment: stock cannot go below 0 (current stock: ${qty(curStock)}).`;
        } else {
          warn.style.display = 'none';
        }
      };

      incBtn.onclick = () => {
        mode = 'inc';
        if (qtyInp.value.trim().startsWith('-')) qtyInp.value = qtyInp.value.trim().slice(1);
        paintMode(); updatePreview(); qtyInp.focus();
      };
      decBtn.onclick = () => {
        mode = 'dec';
        if (qtyInp.value.trim().startsWith('+')) qtyInp.value = qtyInp.value.trim().slice(1);
        paintMode(); updatePreview(); qtyInp.focus();
      };
      qtyInp.addEventListener('input', updatePreview);

      let closed = false;
      const done = () => { if (closed) return; closed = true; p.close(); resolve(); };
      cancelBtn.onclick = done;

      let submitting = false;
      const submit = async () => {
        if (submitting) return;
        const adj = parsedAdj();
        if (!Number.isFinite(adj) || Math.abs(adj) < 0.0005) {
          toast('Enter a non-zero adjustment quantity (e.g. +5 or -2)', true);
          qtyInp.focus(); return;
        }
        const final = Math.round((curStock + adj) * 1000) / 1000;
        if (final < -0.0005 && !negAllowed) {
          toast(`Cannot reduce stock below 0 (current stock: ${qty(curStock)})`, true);
          qtyInp.focus(); return;
        }
        const remarks = remInp.value.trim();
        if (!remarks) {
          toast('Please enter Remarks / Reason for this adjustment', true);
          remInp.focus(); return;
        }
        submitting = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting...';
        try {
          const res = await api<{ request_code: string }>('/stock-adjustments', {
            method: 'POST',
            body: { item_id: it.id, adj_qty: adj, remarks, mr_id: mrSel.value ? Number(mrSel.value) : null },
          });
          toast(`Request ${res.request_code} submitted — Pending SuperAdmin Approval`);
          done();
          await loadData();
          activeTab = 'history';
          paintTabs();
        } catch (e) {
          toast((e as Error).message, true);
          submitting = false;
          submitBtn.disabled = false;
          submitBtn.textContent = 'Submit for Approval';
        }
      };
      submitBtn.onclick = submit;

      const focusOrder: HTMLElement[] = [incBtn, decBtn, qtyInp, mrSel, remInp, cancelBtn, submitBtn];
      p.onKey = (e, k) => {
        const tgt = e.target as HTMLElement;
        if (k === 'Escape') { done(); return true; }
        if (k === 'Ctrl+Enter' || k === 'Ctrl+W' || k === 'Ctrl+S' || k === 'F10' || k === 'End' || k === 'PageDown') {
          if (tgt !== remInp || k !== 'End') { submit(); return true; }
        }
        if (tgt === mrSel && (k === 'ArrowDown' || k === 'ArrowUp')) return false;   // ↑↓ choose the M.R.
        if (k === '+' && tgt !== remInp) { mode = 'inc'; paintMode(); updatePreview(); return true; }
        if (k === '-' && tgt !== remInp && tgt !== qtyInp) { mode = 'dec'; paintMode(); updatePreview(); return true; }
        if (k === 'Enter') {
          if (tgt === incBtn) { incBtn.click(); return true; }
          if (tgt === decBtn) { decBtn.click(); return true; }
          if (tgt === qtyInp) { mrSel.focus(); return true; }
          if (tgt === mrSel) { remInp.focus(); return true; }
          if (tgt === remInp && !e.shiftKey) { submit(); return true; }
          if (tgt === cancelBtn) { done(); return true; }
          if (tgt === submitBtn) { submit(); return true; }
        }
        if (k === 'ArrowDown') {
          if (tgt === qtyInp) { mrSel.focus(); return true; }
          if (tgt === incBtn || tgt === decBtn) { qtyInp.focus(); qtyInp.select(); return true; }
          if (tgt === remInp) { submitBtn.focus(); return true; }
          return true;
        }
        if (k === 'ArrowUp') {
          if (tgt === remInp) { mrSel.focus(); return true; }
          if (tgt === submitBtn || tgt === cancelBtn) { remInp.focus(); return true; }
          if (tgt === qtyInp) { (mode === 'inc' ? incBtn : decBtn).focus(); return true; }
          return true;
        }
        if (k === 'Tab' || k === 'Shift+Tab') {
          const idx = focusOrder.indexOf(tgt);
          const dir = k === 'Shift+Tab' ? -1 : 1;
          const next = focusOrder[(idx + dir + focusOrder.length) % focusOrder.length];
          next.focus();
          if (next instanceof HTMLInputElement) next.select();
          return true;
        }
        return false;
      };
      setTimeout(() => qtyInp.focus(), 0);
    });
    } finally { adjOpen = false; }
  }

  btnProducts.onclick = () => { activeTab = 'products'; paintTabs(); };
  btnHistory.onclick = () => { activeTab = 'history'; paintTabs(); loadData(); };
  findInput.addEventListener('input', applyFilter);
  openBtn.onclick = () => { if (view[sel]) openAdjustDialog(view[sel]); };

  rowsBox.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null;
    if (el) { sel = Number(el.dataset.i); drawProducts(); }
  });
  rowsBox.addEventListener('dblclick', () => { if (view[sel]) openAdjustDialog(view[sel]); });

  w.onKey = (e, k) => {
    if (topWin() !== w) return false;
    const STATUSES: ('ALL' | 'Pending' | 'Approved' | 'Rejected')[] = ['ALL', 'Pending', 'Approved', 'Rejected'];
    if (k === 'F5') { activeTab = activeTab === 'products' ? 'history' : 'products'; paintTabs(); if (activeTab === 'history') loadData(); return true; }
    if (k === 'Ctrl+R') { loadData(); return true; }
    if (k === 'Alt+X') { exportCsv(); return true; }
    if (k === 'Alt+P' || k === 'Ctrl+P') { printList(); return true; }
    if (k === 'Escape') {
      if (activeTab === 'products' && findInput.value) { findInput.value = ''; applyFilter(); return true; }
      if (activeTab === 'history') { activeTab = 'products'; paintTabs(); return true; }
      return false;
    }
    if (activeTab === 'products') {
      const page = Math.max(1, Math.floor(rowsBox.clientHeight / 26) - 1);
      const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
      if (k in step && view.length) { sel = Math.min(view.length - 1, Math.max(0, sel + step[k])); drawProducts(); return true; }
      if ((k === 'Home' || k === 'Ctrl+Home') && view.length) {
        if (k === 'Home' && e.target === findInput && findInput.value) return false;
        sel = 0; drawProducts(); return true;
      }
      if ((k === 'End' || k === 'Ctrl+End') && view.length) {
        if (k === 'End' && e.target === findInput && findInput.value) return false;
        sel = Math.max(0, view.length - 1); drawProducts(); return true;
      }
      if (k === 'Enter' && view[sel]) { openAdjustDialog(view[sel]); return true; }
      if ((k === '+' || k === 'Alt++') && e.target !== findInput && view[sel]) { openAdjustDialog(view[sel], 'inc'); return true; }
      if ((k === '-' || k === 'Alt+-') && e.target !== findInput && view[sel]) { openAdjustDialog(view[sel], 'dec'); return true; }
      if (k === 'Tab' || k === '?') { findInput.focus(); findInput.select(); return true; }
      if (k === 'F10') { activeTab = 'history'; paintTabs(); loadData(); return true; }
    } else {
      const hRows = requests.filter((r) => statusFilter === 'ALL' || r.status === statusFilter);
      const hWrap = historyPane.querySelector('table')?.parentElement;
      const page = Math.max(1, Math.floor((hWrap?.clientHeight || 300) / 28) - 1);
      const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
      if (k in step && hRows.length) { histSel = Math.min(hRows.length - 1, Math.max(0, histSel + step[k])); drawHistory(); return true; }
      if ((k === 'Home' || k === 'Ctrl+Home') && hRows.length) { histSel = 0; drawHistory(); return true; }
      if ((k === 'End' || k === 'Ctrl+End') && hRows.length) { histSel = Math.max(0, hRows.length - 1); drawHistory(); return true; }
      if (k === 'F10') {
        statusFilter = STATUSES[(STATUSES.indexOf(statusFilter) + 1) % STATUSES.length];
        histSel = 0; drawHistory(); return true;
      }
      if (['1', '2', '3', '4'].includes(k)) {
        statusFilter = STATUSES[Number(k) - 1];
        histSel = 0; drawHistory(); return true;
      }
      if (k === 'Enter' && hRows[histSel]) {
        const r = hRows[histSel];
        toast(`${r.request_code}: ${r.item_name} (${signedQty(r.adj_qty)}) — ${r.status}${r.action_remarks ? ` (${r.action_remarks})` : ''}`);
        return true;
      }
    }
    return false;
  };

  await loadData();
}
