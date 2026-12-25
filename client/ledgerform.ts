// CREATE LEDGER / MODIFY LEDGER — Authentic MARG ERP Ledger Master screen, UNDER GROUP & Post-Save Menu
import { api, esc, h, toast, confirmBox, today, fmtDate, openWin } from './ui.ts';
import { margBar, margConfirm } from './margui.ts';
import { stateLabel } from './companyform.ts';
import type { Ledger } from './masters.ts';
import { creditStatus, creditBadge } from './creditlimit.ts';

async function defaultCompanyState(): Promise<string> {
  try {
    const c = await api<{ state?: string }>('/company');
    return stateLabel(c?.state || 'Chhattisgarh') || '22-CHHATTISGARH';
  } catch {
    return '22-CHHATTISGARH';
  }
}

interface Group { id: number; name: string; nature: string }
const coQuery = (l?: unknown) => {
  const cid = (l as { _crossCoId?: number } | undefined)?._crossCoId;
  return cid ? `?company_id=${cid}` : '';
};
const withCrossCo = <T extends object>(l: T, src?: unknown): T => {
  const cid = (src as { _crossCoId?: number } | undefined)?._crossCoId;
  if (cid) (l as { _crossCoId?: number })._crossCoId = cid;
  return l;
};

// Drop-down lists exactly as in MARG ERP 9+ Ledger Master.
// (MARG really lists both "Allow All" and "Alow All" in the Narco/Sch-H list.)
const NARCO_OPTS = ['Allow All', 'Ban Both', 'Ban Narco', 'Ban Sch-H1', 'Ban Sch-H', 'Alow All'];
const GST_HEAD_OPTS = ['Local', 'Central', 'Ask Local', 'Ask Central'];
const CATEGORY_OPTS = ['RETAILERS', 'STOCKIST', 'DISTRIBUTORS', 'OTHERS'];
const LEDGER_TYPE_OPTS = ['REGISTERED', 'COMPOSITION', 'UNREGISTERED', 'SEZ', 'RCM COMPULSORY', 'GST REVERSAL', 'RELATED', 'UIN HOLDER', 'PROHIBITED'];
const normNarco = (x?: string) => (x && NARCO_OPTS.includes(x) ? x : x === 'Prohibited' ? 'Ban Both' : 'Alow All');
const normCategory = (x?: string) => {
  const u = (x || '').toUpperCase();
  if (CATEGORY_OPTS.includes(u)) return u;
  if (u === 'RETAILER') return 'RETAILERS';
  if (u === 'DISTRIBUTOR') return 'DISTRIBUTORS';
  return 'OTHERS';
};

/** UNDER GROUP popup: floating window to pick account group, identical to screenshot */
export function pickUnderGroup(groups: Group[], currentId?: number): Promise<Group | null> {
  return new Promise((resolve) => {
    const sorted = [...groups].sort((a, b) => a.name.localeCompare(b.name));
    let filter = '';
    const filtered = () => filter.trim()
      ? sorted.filter((g) => g.name.toLowerCase().includes(filter.toLowerCase().trim()))
      : sorted;

    let selIdx = 0;
    if (currentId) {
      const idx = sorted.findIndex((g) => g.id === currentId);
      if (idx >= 0) selIdx = idx;
    } else {
      const idx = sorted.findIndex((g) => g.name.toLowerCase() === 'sundry debtors');
      if (idx >= 0) selIdx = idx;
    }

    const p = openWin('UNDER GROUP', 'mid', '');
    p.el.classList.add('marg', 'marg-undergroup');
    p.setFoot('<span class="help-badge">HELP</span><span><b>F7</b>-All Groups</span><span><b>?</b>-Search</span><span><b>Tab</b>-Multiple Select</span>');

    const container = h('div', { class: 'ug-container' });
    p.body.innerHTML = '';
    p.body.append(margBar('UNDER GROUP'));
    p.body.append(container);

    const draw = () => {
      const list = filtered();
      if (selIdx >= list.length) selIdx = Math.max(0, list.length - 1);
      container.innerHTML = `
        <div class="ug-list">
          ${list.map((g, i) => `
            <div class="ug-item${i === selIdx ? ' sel' : ''}" data-idx="${i}" data-id="${g.id}">
              ${esc(g.name.toUpperCase())}
            </div>
          `).join('')}
        </div>
        <div class="ug-find-row">
          <span class="ug-find-lbl">Find ?</span>
          <span class="ug-bracket">[</span>
          <input class="ug-find-input" value="${esc(filter)}" autocomplete="off" spellcheck="false">
          <span class="ug-bracket">]</span>
        </div>
      `;

      const selEl = container.querySelector('.ug-item.sel') as HTMLElement | null;
      selEl?.scrollIntoView({ block: 'nearest' });

      const inp = container.querySelector('.ug-find-input') as HTMLInputElement | null;
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
        inp.addEventListener('input', () => {
          filter = inp.value;
          selIdx = 0;
          draw();
        });
      }

      container.querySelectorAll<HTMLElement>('.ug-item').forEach((el) => {
        el.addEventListener('click', () => {
          selIdx = Number(el.dataset.idx);
          draw();
        });
        el.addEventListener('dblclick', () => {
          selIdx = Number(el.dataset.idx);
          choose();
        });
      });
    };

    let done = false;
    const choose = () => {
      if (done) return;
      done = true;
      const list = filtered();
      const chosen = list[selIdx] || null;
      p.close();
      resolve(chosen);
    };

    const cancel = () => {
      if (done) return;
      done = true;
      p.close();
      resolve(null);
    };

    p.onKey = (_e, k) => {
      const list = filtered();
      if (k === 'Escape') { cancel(); return true; }
      if (k === 'Enter') { choose(); return true; }
      if (k === 'ArrowDown') {
        if (selIdx < list.length - 1) { selIdx++; draw(); }
        return true;
      }
      if (k === 'ArrowUp') {
        if (selIdx > 0) { selIdx--; draw(); }
        return true;
      }
      if (k === 'PageDown') {
        selIdx = Math.min(list.length - 1, selIdx + 8);
        draw();
        return true;
      }
      if (k === 'PageUp') {
        selIdx = Math.max(0, selIdx - 8);
        draw();
        return true;
      }
      if (k === 'Home') { selIdx = 0; draw(); return true; }
      if (k === 'End') { selIdx = Math.max(0, list.length - 1); draw(); return true; }
      return false;
    };

    draw();
  });
}

export interface Salesman { id: number; name: string; area?: string }

/** UNDER M.R. popup: floating window to pick Salesman / M.R. */
export function pickSalesmanPopup(currentId?: number | string, currentName?: string, initialFilter = ''): Promise<Salesman | null> {
  return new Promise(async (resolve) => {
    let list: Salesman[] = [];
    try { list = await api<Salesman[]>('/salesmen'); } catch { list = []; }
    let sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
    let filter = initialFilter;
    const filtered = () => filter.trim()
      ? sorted.filter((s) => s.name.toLowerCase().includes(filter.toLowerCase().trim()) || (s.area && s.area.toLowerCase().includes(filter.toLowerCase().trim())))
      : sorted;

    let selIdx = 0;
    if (currentId) {
      const idx = sorted.findIndex((s) => String(s.id) === String(currentId));
      if (idx >= 0) selIdx = idx;
    } else if (currentName) {
      const idx = sorted.findIndex((s) => s.name.toLowerCase() === currentName.toLowerCase());
      if (idx >= 0) selIdx = idx;
    }

    const p = openWin('UNDER M.R.', 'mid', '');
    p.el.classList.add('marg', 'marg-undergroup');
    p.setFoot('<span class="help-badge">HELP</span><span><b>F2</b>-New M.R.</span><span><b>Enter</b>-Select</span><span><b>?</b>-Search</span><span><b>Esc</b>-Exit</span>');

    const container = h('div', { class: 'ug-container' });
    p.body.innerHTML = '';
    p.body.append(margBar('UNDER M.R.'));
    p.body.append(container);

    const createNewMR = async () => {
      const name = prompt('Enter New M.R. (Salesman) Name:');
      if (!name || !name.trim()) return;
      try {
        const area = prompt('Enter Area (optional):') || '';
        const res = await api<{ id: number }>('/salesmen', {
          method: 'POST',
          body: { name: name.trim().toUpperCase(), area: area.trim().toUpperCase() }
        });
        const newMR: Salesman = { id: res.id, name: name.trim().toUpperCase(), area: area.trim().toUpperCase() };
        list.push(newMR);
        sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
        const newIdx = sorted.findIndex((s) => s.id === newMR.id);
        if (newIdx >= 0) selIdx = newIdx;
        draw();
      } catch (err) {
        toast((err as Error).message, true);
      }
    };

    let done = false;
    const choose = () => {
      if (done) return;
      done = true;
      const rows = filtered();
      const chosen = rows[selIdx] || null;
      p.close();
      resolve(chosen);
    };

    const cancel = () => {
      if (done) return;
      done = true;
      p.close();
      resolve(null);
    };

    const draw = () => {
      const rows = filtered();
      if (selIdx >= rows.length) selIdx = Math.max(0, rows.length - 1);
      container.innerHTML = `
        <div class="ug-list">
          ${rows.length === 0 ? '<div style="padding:16px;color:#888;text-align:center">No M.R. Found. Press <b>F2</b> to Add New.</div>' : rows.map((s, i) => `
            <div class="ug-item${i === selIdx ? ' sel' : ''}" data-idx="${i}" data-id="${s.id}" style="display:flex;justify-content:space-between">
              <span>${esc(s.name.toUpperCase())}</span>
              <span style="font-size:14px;color:${i === selIdx ? '#fff' : '#666'}">${esc(s.area ? s.area.toUpperCase() : '')}</span>
            </div>
          `).join('')}
        </div>
        <div class="ug-find-row" style="justify-content:space-between">
          <div style="display:flex;align-items:center;gap:8px">
            <span class="ug-find-lbl">Find ?</span>
            <span class="ug-bracket">[</span>
            <input class="ug-find-input" value="${esc(filter)}" autocomplete="off" spellcheck="false">
            <span class="ug-bracket">]</span>
          </div>
          <button type="button" class="ug-new-btn" style="background:#1e4a2c;color:#fff;border:1px solid #fff;padding:2px 10px;cursor:pointer;font-family:inherit;font-weight:bold;font-size:14px">+ F2 New</button>
        </div>
      `;

      const selEl = container.querySelector('.ug-item.sel') as HTMLElement | null;
      selEl?.scrollIntoView({ block: 'nearest' });

      const inp = container.querySelector('.ug-find-input') as HTMLInputElement | null;
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
        inp.addEventListener('input', () => {
          filter = inp.value;
          selIdx = 0;
          draw();
        });
      }

      container.querySelector('.ug-new-btn')?.addEventListener('click', () => {
        createNewMR();
      });

      container.querySelectorAll<HTMLElement>('.ug-item').forEach((el) => {
        el.addEventListener('click', () => {
          selIdx = Number(el.dataset.idx);
          draw();
        });
        el.addEventListener('dblclick', () => {
          selIdx = Number(el.dataset.idx);
          choose();
        });
      });
    };

    p.onKey = (_e, k) => {
      const rows = filtered();
      if (k === 'Escape') { cancel(); return true; }
      if (k === 'Enter') { choose(); return true; }
      if (k === 'F2') { createNewMR(); return true; }
      if (k === 'ArrowDown') {
        if (selIdx < rows.length - 1) { selIdx++; draw(); }
        return true;
      }
      if (k === 'ArrowUp') {
        if (selIdx > 0) { selIdx--; draw(); }
        return true;
      }
      if (k === 'PageDown') {
        selIdx = Math.min(rows.length - 1, selIdx + 8);
        draw();
        return true;
      }
      if (k === 'PageUp') {
        selIdx = Math.max(0, selIdx - 8);
        draw();
        return true;
      }
      if (k === 'Home') { selIdx = 0; draw(); return true; }
      if (k === 'End') { selIdx = Math.max(0, rows.length - 1); draw(); return true; }
      return false;
    };

    draw();
  });
}

/** SELECT STATION popup (same look as UNDER M.R.): stations = distinct cities used by ledgers,
 *  F2 / typing a new name + Enter adds a new station. Resolves '' if cancelled with nothing chosen. */
export function pickStationPopup(current = ''): Promise<string | null> {
  return new Promise(async (resolve) => {
    let stations: string[] = [];
    try {
      const all = await api<{ city?: string }[]>('/ledgers');
      stations = [...new Set(all.map((l) => (l.city || '').trim().toUpperCase()).filter(Boolean))];
    } catch { stations = []; }
    stations.sort((a, b) => a.localeCompare(b));
    let filter = '';
    const filtered = () => filter.trim() ? stations.filter((s) => s.includes(filter.trim().toUpperCase())) : stations;
    let selIdx = Math.max(0, stations.indexOf(current.trim().toUpperCase()));

    const p = openWin('SELECT STATION', 'mid', '');
    p.el.classList.add('marg', 'marg-undergroup');
    p.setFoot('<span class="help-badge">HELP</span><span><b>F2</b>-New Station</span><span><b>Enter</b>-Select</span><span><b>?</b>-Search</span><span><b>Esc</b>-Exit</span>');
    const container = h('div', { class: 'ug-container' });
    p.body.innerHTML = '';
    p.body.append(margBar('SELECT STATION'));
    p.body.append(container);

    let done = false;
    const finish = (val: string | null) => { if (done) return; done = true; p.close(); resolve(val); };
    const addNew = (preset = '') => {
      const name = (preset || prompt('Enter New Station Name:') || '').trim().toUpperCase();
      if (!name) return;
      finish(name);
    };
    const choose = () => {
      const rows = filtered();
      if (rows[selIdx]) finish(rows[selIdx]);
      else if (filter.trim()) addNew(filter);
    };

    const draw = () => {
      const rows = filtered();
      if (selIdx >= rows.length) selIdx = Math.max(0, rows.length - 1);
      container.innerHTML = `
        <div class="ug-list">
          ${rows.length === 0 ? `<div style="padding:16px;color:#888;text-align:center">No Station Found. Press <b>Enter</b> to add "${esc(filter.toUpperCase())}" or <b>F2</b> for New.</div>` : rows.map((s, i) => `
            <div class="ug-item${i === selIdx ? ' sel' : ''}" data-idx="${i}">${esc(s)}</div>`).join('')}
        </div>
        <div class="ug-find-row" style="justify-content:space-between">
          <div style="display:flex;align-items:center;gap:8px">
            <span class="ug-find-lbl">Find ?</span>
            <span class="ug-bracket">[</span>
            <input class="ug-find-input" value="${esc(filter)}" autocomplete="off" spellcheck="false">
            <span class="ug-bracket">]</span>
          </div>
          <button type="button" class="ug-new-btn" style="background:#1e4a2c;color:#fff;border:1px solid #fff;padding:2px 10px;cursor:pointer;font-family:inherit;font-weight:bold;font-size:14px">+ F2 New</button>
        </div>`;
      container.querySelector('.ug-item.sel')?.scrollIntoView({ block: 'nearest' });
      const inp = container.querySelector('.ug-find-input') as HTMLInputElement | null;
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
        inp.addEventListener('input', () => { filter = inp.value; selIdx = 0; draw(); });
      }
      container.querySelector('.ug-new-btn')?.addEventListener('click', () => addNew());
      container.querySelectorAll<HTMLElement>('.ug-item').forEach((el) => {
        el.addEventListener('click', () => { selIdx = Number(el.dataset.idx); draw(); });
        el.addEventListener('dblclick', () => { selIdx = Number(el.dataset.idx); choose(); });
      });
    };

    p.onKey = (_e, k) => {
      const rows = filtered();
      if (k === 'Escape') { finish(null); return true; }
      if (k === 'Enter') { choose(); return true; }
      if (k === 'F2') { addNew(); return true; }
      if (k === 'ArrowDown') { if (selIdx < rows.length - 1) { selIdx++; draw(); } return true; }
      if (k === 'ArrowUp') { if (selIdx > 0) { selIdx--; draw(); } return true; }
      if (k === 'PageDown') { selIdx = Math.min(rows.length - 1, selIdx + 8); draw(); return true; }
      if (k === 'PageUp') { selIdx = Math.max(0, selIdx - 8); draw(); return true; }
      if (k === 'Home') { selIdx = 0; draw(); return true; }
      if (k === 'End') { selIdx = Math.max(0, rows.length - 1); draw(); return true; }
      return false;
    };
    draw();
  });
}

/** Options shown right after saving a ledger (Screenshot 1) */
const POST_SAVE_OPTIONS = [
  { key: 'A', label: 'A  LEDGER DETAIL' },
  { key: 'B', label: 'B  OTHER  DETAIL' },
  { key: 'C', label: 'C  SMS,EMAIL & GEO' },
  { key: 'D', label: 'D  BANK DETAIL' },
  { key: 'E', label: 'E  UPI ID' },
  { key: 'F', label: 'F  COMPANY DISCOUNT' },
  { key: 'G', label: 'G  SPECIAL RATES' },
  { key: 'H', label: 'H  COPY DEALINGS' },
  { key: 'I', label: 'I  EXCISE DETAIL' },
  { key: 'J', label: 'J  BIODATA' },
  { key: 'K', label: 'K  ACTIVE ONLINE PURCHASE' },
  { key: 'L', label: 'L  AUTO CREDIT LIMIT' },
  { key: 'M', label: 'M  JOIN FOR LAST DEALS' },
  { key: 'N', label: 'N  NOTES' },
  { key: 'O', label: 'O  ATTACH DOCUMENTS' },
];

/** Post-Save Menu (Screenshot 1) */
export function postSaveMenu(l: Ledger, isUnregistered = false): Promise<Ledger> {
  return new Promise((resolve) => {
    let cur = l;
    let selIdx = 0;

    const w = openWin(cur.name.toUpperCase(), 'mid', '');
    w.el.classList.add('marg', 'marg-ledger-opts');
    w.setFoot('<span class="help-badge">HELP</span><span><b>Enter</b> Select</span><span><b>Esc</b> Close</span>');

    const badge = isUnregistered
      ? `<div class="lf-unreg-badge">Ledger Shifted to Un-Registered !</div>`
      : '';

    const draw = () => {
      w.body.innerHTML = `
        ${margBar(cur.name.toUpperCase()).outerHTML}
        ${badge}
        <div class="lo-list">
          ${POST_SAVE_OPTIONS.map((o, i) => `
            <div class="lo-item${i === selIdx ? ' sel' : ''}" data-idx="${i}" data-k="${o.key}">
              ${esc(o.label)}
            </div>
          `).join('')}
        </div>
      `;

      w.body.querySelectorAll<HTMLElement>('.lo-item').forEach((el) => {
        el.addEventListener('click', () => {
          selIdx = Number(el.dataset.idx);
          draw();
        });
        el.addEventListener('dblclick', () => {
          selIdx = Number(el.dataset.idx);
          execute();
        });
      });
    };

    const execute = async () => {
      const opt = POST_SAVE_OPTIONS[selIdx];
      if (!opt) return;

      if (opt.key === 'A') {
        // Screenshot 2: MODIFY LEDGER Review Screen
        w.el.style.display = 'none';
        const updated = await modifyLedgerScreen(cur);
        if (updated) cur = updated;
        w.el.style.display = '';
        draw();
        return;
      }

      if (opt.key === 'D') {
        const updated = await bankDetailDialog(cur);
        if (updated) cur = updated;
        draw();
        return;
      }

      if (opt.key === 'E') {
        const updated = await upiDetailDialog(cur);
        if (updated) cur = updated;
        draw();
        return;
      }

      if (opt.key === 'B') {
        const updated = await otherDetailDialog(cur);
        if (updated) cur = updated;
        draw();
        return;
      }

      if (opt.key === 'N') {
        const updated = await notesDialog(cur);
        if (updated) cur = updated;
        draw();
        return;
      }

      if (opt.key === 'O') {
        await attachDocsDialog(cur);
        draw();
        return;
      }

      // Other informational / sub-options
      toast(`${opt.label} opened`);
    };

    w.onKey = (_e, k) => {
      if (k === 'Escape') {
        w.close();
        resolve(cur);
        return true;
      }
      if (k === 'Enter') {
        execute();
        return true;
      }
      if (k === 'ArrowDown') {
        selIdx = (selIdx + 1) % POST_SAVE_OPTIONS.length;
        draw();
        return true;
      }
      if (k === 'ArrowUp') {
        selIdx = (selIdx - 1 + POST_SAVE_OPTIONS.length) % POST_SAVE_OPTIONS.length;
        draw();
        return true;
      }
      const hit = POST_SAVE_OPTIONS.findIndex((o) => o.key.toUpperCase() === k.toUpperCase());
      if (hit >= 0) {
        selIdx = hit;
        draw();
        execute();
        return true;
      }
      return false;
    };

    draw();
  });
}

/** MODIFY LEDGER screen with [Exit] [Modify] [GSTN Verification] [ATTACH DOCUMENTS] (Screenshot 2) */
export function modifyLedgerScreen(existing: Ledger): Promise<Ledger | null> {
  return new Promise(async (resolve) => {
    let cur = existing;
    let groups: Group[] = [];
    let nextCodes = { company_code: '', next_ledger_code: '1001', next_unique_ledger_code: '' };
    try {
      [groups, nextCodes] = await Promise.all([
        api<Group[]>('/groups'),
        api<{ company_code: string; next_ledger_code: string; next_unique_ledger_code: string }>('/ledgers/next-code').catch(() => nextCodes),
      ]);
    } catch { /* ignore */ }

    let det: Record<string, string> = {};
    try { det = JSON.parse(cur.details || '{}'); } catch { /* ignore */ }
    const defState = await defaultCompanyState();

    const defDate = fmtDate(today()).replace(/-/g, '/');

    const v: Record<string, string> = {
      name: cur.name ?? '',
      account_no: cur.account_no ?? det.account_no ?? '',
      station_on: det.station_on ?? 'Yes',
      city: cur.city ?? '',
      group_id: String(cur.group_id ?? 1),
      group_prompt: det.group_prompt ?? 'Yes',
      balancing_method: det.balancing_method ?? 'Bill by Bill',
      opening: cur.opening != null ? Number(cur.opening).toFixed(2) : '0.00',
      opening_type: cur.opening_type ?? 'Dr',
      default_selling_rate: (cur.default_selling_rate === 'A' || cur.default_selling_rate === 'B') ? cur.default_selling_rate : '',
      credit_limit: cur.credit_limit != null ? String(cur.credit_limit) : '0',
      credit_limit_bills: det.credit_limit_bills ?? '0',
      due_days: det.due_days ?? '0',
      mail_to: det.mail_to ?? cur.name ?? '',
      address1: det.address1 ?? cur.address?.split('\n')[0] ?? '',
      address2: det.address2 ?? cur.address?.split('\n')[1] ?? '',
      address3: det.address3 ?? cur.address?.split('\n')[2] ?? '',
      pin_code: det.pin_code ?? '',
      email: det.email ?? '',
      website: det.website ?? '',
      contact_person: det.contact_person ?? '',
      designation: det.designation ?? '',
      phone_off1: det.phone_off1 ?? cur.phone ?? '',
      phone_off2: det.phone_off2 ?? '',
      mobile: det.mobile ?? (cur.phone && !det.phone_off1 ? cur.phone : ''),
      phone_res: det.phone_res ?? '',
      fax: det.fax ?? '',
      freez_upto: det.freez_upto ?? '',
      narco_billing: normNarco(det.narco_billing),
      dl_no: det.dl_no ?? '',
      dl_exp: det.dl_exp ?? '',
      gst_heading: GST_HEAD_OPTS.includes(det.gst_heading) ? det.gst_heading : 'Local',
      gstin: cur.gstin ?? det.gstin ?? '',
      gst_dt: det.gst_dt ?? '',
      vat_heading: det.vat_heading ?? '',
      vat_no: det.vat_no ?? '',
      vat_exp: det.vat_exp ?? '',
      st_heading: det.st_heading ?? '',
      st_no: det.st_no ?? '',
      st_exp: det.st_exp ?? '',
      food_heading: det.food_heading ?? '',
      food_lic_no: det.food_lic_no ?? '',
      food_exp: det.food_exp ?? '',
      extra_heading: det.extra_heading ?? '',
      extra_no: det.extra_no ?? '',
      extra_exp: det.extra_exp ?? '',
      pan_no: det.pan_no ?? '',
      ledger_date: det.ledger_date ?? defDate,
      bill_export: det.bill_export ?? 'GSTN',
      bill_export_pas: det.bill_export_pas ?? '',
      retailio_id: det.retailio_id ?? '',
      mr_on: det.mr_on ?? 'Yes',
      mr_name: det.mr_name ?? '',
      mr_id: det.mr_id ?? '',
      del_man_on: det.del_man_on ?? 'Yes',
      area_on: det.area_on ?? 'Yes',
      route_on: det.route_on ?? 'Yes',
      ledger_category: normCategory(det.ledger_category),
      color: det.color ?? 'NORMAL',
      state_on: det.state_on ?? 'Yes',
      state: cur.state || det.state || defState,
      country_on: det.country_on ?? 'Yes',
      country: det.country ?? 'INDIA',
      ledger_type: cur.gstin ? (det.ledger_type ?? 'REGISTERED') : (det.ledger_type && det.ledger_type !== 'REGISTERED' ? det.ledger_type : 'UNREGISTERED'),
      hide: det.hide ?? 'No',
    };

    const w = openWin('MODIFY LEDGER', 'full', '');
    w.el.classList.add('marg', 'marg-ledger-screen');
    w.setFoot('<span class="help-badge">HELP</span><span><b>Enter</b> Select</span><span><b>M</b> Modify</span><span><b>Esc</b> Exit</span>');

    const getGroupName = (idStr: string) => {
      const g = groups.find((gr) => String(gr.id) === String(idStr));
      return g ? g.name.toUpperCase() : 'SUNDRY DEBTORS';
    };

    let editMode = false;
    let focusedBtn = 0; // 0: Exit, 1: Modify, 2: GSTN Verification, 3: ATTACH DOCUMENTS

    const render = () => {
      const ro = !editMode ? ' readonly' : '';
      const dis = !editMode ? ' disabled' : '';

      const sel = (k: string, opts: string[], width = 'auto') =>
        `<select data-k="${k}" style="width:${width}"${dis}>${opts.map((o) => `<option${o === v[k] ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;

      const txt = (k: string, width = '200px', up = false, extra = '') =>
        `<input data-k="${k}" class="lf-txt${up ? ' up' : ''}" value="${esc(v[k] ?? '')}" autocomplete="off" spellcheck="false" style="width:${width}" ${extra}${ro}>`;

      w.body.innerHTML = `
        <div class="marg-bar">
          <span class="bar-title">MODIFY LEDGER</span>
          <div class="marg-bar-right">
            <span class="clock"></span>
            <button type="button" class="marg-close-btn" title="Close / Back (Esc)" aria-label="Close" tabindex="-1">&#10006; Esc</button>
          </div>
        </div>
        <div class="lf-screen">
          <div class="lf-main">
            <div class="lf-row">
              <span class="lf-l">Ledger Code</span><span class="lf-c">:</span>
              <span class="lf-v" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <input class="lf-txt" value="${esc(cur.company_code || '—')}" readonly tabindex="-1" style="width:72px;font-weight:bold;background:#f1f5f9;color:#0f766e;" title="Company Code (3-digit)">
                <span class="lf-sub">Ledger ID:</span>
                <input class="lf-txt" value="${esc(cur.ledger_code || '—')}" readonly tabindex="-1" style="width:82px;font-weight:bold;background:#f1f5f9;color:#1e3a8a;" title="Ledger ID (4-digit)">
                <span class="lf-sub">Unique Code:</span>
                <input class="lf-txt" value="${esc(cur.unique_ledger_code || '—')}" readonly tabindex="-1" style="width:120px;font-weight:bold;background:#ecfdf5;color:#166534;border-color:#86efac;" title="Combined Unique Ledger Code (7-digit)">
                <span class="lf-sub">Status:</span>
                <span style="padding:2px 8px;border-radius:3px;font-size:12px;font-weight:bold;background:${cur.approval_status === 'Active' ? '#dcfce7;color:#166534' : cur.approval_status === 'Pending Approval' ? '#fef9c3;color:#854d0e' : (cur.approval_status === 'Inactive' || cur.approval_status === 'Blocked') ? '#fee2e2;color:#991b1b' : '#ffedd5;color:#9a3412'};">${esc(cur.approval_status || 'Active')}</span>
              </span>
            </div>
            ${cur.approval_remarks ? `<div class="lf-row"><span class="lf-l">Remarks</span><span class="lf-c">:</span><span class="lf-v" style="color:#9a3412;font-weight:bold;">${esc(cur.approval_remarks)}${cur.approval_status === 'Changes Requested' ? ' (Saving will resubmit for approval)' : ''}</span></div>` : ''}
            <div class="lf-row">
              <span class="lf-l">Ledger Name</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('name', '560px', true)}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Account No.</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('account_no', '260px', true)}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Station</span><span class="lf-c">:</span>
              <span class="lf-v">${sel('station_on', ['Yes', 'No'], '65px')}<button type="button" class="lf-st-btn" data-k="city" tabindex="0"${dis} style="${v.station_on === 'No' ? 'display:none;' : ''}">${esc(v.city || (editMode ? '<Select Station>' : ''))}</button></span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Account Group</span><span class="lf-c">:</span>
              <span class="lf-v">
                ${sel('group_prompt', ['Yes', 'No'], '65px')}
                <button type="button" class="lf-grp-btn" data-k="group_id" tabindex="${editMode ? '0' : '-1'}">${esc(getGroupName(v.group_id))}</button>
              </span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Balancing method</span><span class="lf-c">:</span>
              <span class="lf-v">
                ${sel('balancing_method', ['Bill by Bill', 'On Account', 'FIFO'], '125px')}
                <span class="lf-sub">Opening:</span>
                <input data-k="opening" class="lf-num" value="${esc(v.opening)}" autocomplete="off" style="width:110px;text-align:right"${ro || (cur as any).opening_locked ? ' readonly' : ''}>
                ${(cur as any).opening_locked ? `<select data-k="opening_type" style="width:56px" disabled><option value="${esc(v.opening_type)}" selected>${esc(v.opening_type)}</option></select><span style="font-size:11px;color:#0f766e;margin-left:4px;">(Carried forward)</span>` : sel('opening_type', ['Dr', 'Cr'], '56px')}
              </span>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Credit Limit (Rs.)</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('credit_limit', '140px')}</span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Limit (Bills):</span>
                ${txt('credit_limit_bills', '60px')}
                <span class="lf-sub" style="margin-left:12px">Due Days:</span>
                ${txt('due_days', '60px')}
              </div>
            </div>
            <div class="lf-row">
              <span class="lf-l">Default Selling Rate</span><span class="lf-c">:</span>
              <span class="lf-v"><select data-k="default_selling_rate" style="width:150px"${ro ? ' disabled' : ''}><option value=""${!v.default_selling_rate ? ' selected' : ''}>Default (Item Rate)</option><option value="A"${v.default_selling_rate === 'A' ? ' selected' : ''}>Rate A</option><option value="B"${v.default_selling_rate === 'B' ? ' selected' : ''}>Rate B</option></select></span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Mail to</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('mail_to', '560px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Address</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('address1', '560px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l"></span><span class="lf-c">:</span>
              <span class="lf-v">${txt('address2', '560px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l"></span><span class="lf-c">:</span>
              <span class="lf-v">${txt('address3', '560px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Pin Code</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('pin_code', '160px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">E-Mail</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('email', '460px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Web Site</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('website', '460px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Contact Person</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('contact_person', '460px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Designation</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('designation', '460px')}</span>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Phone No. (Off.)</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('phone_off1', '140px')} ,</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Mobile :</span>
                ${txt('mobile', '160px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l" style="padding-left:72px">(Res.)</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('phone_res', '140px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Fax No.:</span>
                ${txt('fax', '160px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Freez Upto</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('freez_upto', '140px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Narco/Sch-H Item Billing</span>
                ${sel('narco_billing', NARCO_OPTS, '130px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">D.L.No.</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('dl_no', '260px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('dl_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">GST  Heading ${sel('gst_heading', GST_HEAD_OPTS, '100px')}</span><span class="lf-c">:</span>
                <span class="lf-blue">GSTIN &nbsp;&nbsp;&nbsp;&nbsp; No.:</span>
                <span class="lf-v">${txt('gstin', '170px', true)}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Dt.:</span>
                ${txt('gst_dt', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">VAT  Heading</span><span class="lf-c">:</span>
                <span class="lf-sub-r">No.:</span>
                <span class="lf-v">${txt('vat_no', '170px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('vat_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">S.T. Heading</span><span class="lf-c">:</span>
                <span class="lf-sub-r">No.:</span>
                <span class="lf-v">${txt('st_no', '170px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('st_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Food Heading</span><span class="lf-c">:</span>
                <span class="lf-blue">Food Licence No.:</span>
                <span class="lf-v">${txt('food_lic_no', '170px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('food_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Extra Heading</span><span class="lf-c">:</span>
                <span class="lf-sub-r">No.:</span>
                <span class="lf-v">${txt('extra_no', '170px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('extra_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">I.T.PAN No.</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('pan_no', '180px', true)}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Ledger Date:</span>
                ${txt('ledger_date', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Bill Export ${sel('bill_export', ['GSTN', 'Excel', 'CSV'], '68px')}</span><span class="lf-c">:</span>
                <span class="lf-v"><span class="lf-sub-r" style="min-width:auto;margin-right:6px">Pas:</span> ${txt('bill_export_pas', '100px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-reddot">•</span> <span class="lf-sub" style="margin-left:0">Retailio ID:</span>
                ${txt('retailio_id', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">M.R.</span><span class="lf-c">:</span>
                <span class="lf-v">
                  ${sel('mr_on', ['Yes', 'No'], '60px')}
                  <button type="button" class="lf-mr-btn" data-k="mr_name" tabindex="0"${dis} style="${v.mr_on === 'No' ? 'display:none;' : ''}">${esc(v.mr_name || (editMode ? '<Select M.R.>' : ''))}</button>
                </span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Del.Man &nbsp;:</span>
                ${sel('del_man_on', ['Yes', 'No'], '60px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Area</span><span class="lf-c">:</span>
                <span class="lf-v">${sel('area_on', ['Yes', 'No'], '60px')}</span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Route &nbsp;&nbsp;&nbsp;:</span>
                ${sel('route_on', ['Yes', 'No'], '60px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Ledger Category</span><span class="lf-c">:</span>
                <span class="lf-v">${sel('ledger_category', CATEGORY_OPTS, '140px')}</span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Color &nbsp;&nbsp;&nbsp;:</span>
                ${sel('color', ['NORMAL', 'RED', 'BLUE', 'GREEN', 'PURPLE'], '100px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">State</span><span class="lf-c">:</span>
                <span class="lf-v">${sel('state_on', ['Yes', 'No'], '60px')} ${txt('state', '190px')}</span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Country &nbsp;:</span>
                ${sel('country_on', ['Yes', 'No'], '60px')} ${txt('country', '120px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Ledger Type</span><span class="lf-c">:</span>
                <span class="lf-v">${sel('ledger_type', LEDGER_TYPE_OPTS, '165px')}</span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Hide &nbsp;&nbsp;&nbsp;&nbsp;:</span>
                ${sel('hide', ['No', 'Yes'], '60px')}
              </div>
            </div>
            <div class="ml-bottom-actions">
              <button type="button" class="ml-btn act-exit${!editMode && focusedBtn === 0 ? ' sel' : ''}" data-act="exit" tabindex="${editMode ? '-1' : '0'}">Exit</button>
              <button type="button" class="ml-btn act-modify${!editMode && focusedBtn === 1 ? ' sel' : ''}" data-act="modify" tabindex="${editMode ? '-1' : '0'}">Modify</button>
              <button type="button" class="ml-btn act-other${!editMode && focusedBtn === 2 ? ' sel' : ''}" data-act="other" tabindex="${editMode ? '-1' : '0'}">Other Detail</button>
              <button type="button" class="ml-btn act-gstn${!editMode && focusedBtn === 3 ? ' sel' : ''}" data-act="gstn" tabindex="${editMode ? '-1' : '0'}">GSTN Verification</button>
              <button type="button" class="ml-btn act-attach${!editMode && focusedBtn === 4 ? ' sel' : ''}" data-act="attach" tabindex="${editMode ? '-1' : '0'}">ATTACH DOCUMENTS</button>
            </div>
          </div>
          <div class="lf-status">
            <div class="cs-head">
              <div class="cs-bar">&#10004; CUSTOMER STATUS${creditBadge(creditStatus(cur))}</div>
              <div class="cs-name">${esc(v.name.toUpperCase() || 'SUSPENSE A/C')}</div>
              <div class="cs-row"><span>Phone &nbsp;:</span> <span class="cs-phone">${esc(v.phone_off1 || '')}</span></div>
              <div class="cs-row"><span>Mobile :</span> <span class="cs-mobile">${esc(v.mobile || '')}</span></div>
              <div class="cs-row"><span>Type &nbsp;&nbsp;:</span> <span>Manual-Only Indicate</span></div>
            </div>
            <div class="cs-table">
              <div class="cs-tr cs-th">
                <span>DESC.</span><span class="n">LIMIT</span><span class="n">PRIMARY</span><span class="n">BALANCE</span>
              </div>
              <div class="cs-tr">
                <span>Amount :</span><span class="n cs-lim-amt cl-${creditStatus(cur).level}">${esc(String(v.credit_limit || cur.credit_limit || 0))}</span><span class="n">0</span><span class="n">${esc(String(cur.balance || 0))}</span>
              </div>
              <div class="cs-tr">
                <span>Bills &nbsp;:</span><span class="n cs-lim-bills">${esc(v.credit_limit_bills || det.credit_limit_bills || '0')}</span><span class="n">0</span><span class="n">0</span>
              </div>
              <div class="cs-tr">
                <span>Days &nbsp;&nbsp;:</span><span class="n cs-lim-days">${esc(v.due_days || det.due_days || '0')}</span><span class="n">0</span><span class="n">0</span>
              </div>
            </div>
            <div class="cs-ratio">
              <div>Turnover Ratio :</div>
              <div>Avg.Sale PM : &nbsp;&nbsp; PW: &nbsp;&nbsp; PD:</div>
              <div>Avg.Coll.Day:</div>
              <div>Last Sale &nbsp;: 0 &nbsp; Dt: &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Days:0</div>
              <div>Last Receipt: 0 &nbsp; Dt: &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Days:0</div>
            </div>
          </div>
        </div>
      `;

      // Wire bottom actions
      const btns = [...w.body.querySelectorAll<HTMLButtonElement>('.ml-btn')];
      const btnExit = w.body.querySelector('.act-exit') as HTMLButtonElement | null;
      const btnMod = w.body.querySelector('.act-modify') as HTMLButtonElement | null;
      const btnOther = w.body.querySelector('.act-other') as HTMLButtonElement | null;
      const btnGstn = w.body.querySelector('.act-gstn') as HTMLButtonElement | null;
      const btnAttach = w.body.querySelector('.act-attach') as HTMLButtonElement | null;

      btnExit?.addEventListener('click', () => { w.close(); resolve(cur); });
      btnMod?.addEventListener('click', () => { editMode = true; render(); });
      btnOther?.addEventListener('click', async () => {
        const updated = await otherDetailDialog(cur);
        if (updated) {
          cur = updated;
          try { det = JSON.parse(cur.details || '{}'); } catch { /* ignore */ }
          render();
        }
      });
      btnGstn?.addEventListener('click', () => { gstnVerifyDialog(cur); });
      btnAttach?.addEventListener('click', () => { attachDocsDialog(cur); });

      btns.forEach((b, i) => {
        b.addEventListener('focus', () => {
          focusedBtn = i;
          btns.forEach((btn, idx) => btn.classList.toggle('sel', idx === focusedBtn));
        });
      });

      if (!editMode) {
        if (btns[focusedBtn]) {
          btns.forEach((b, i) => b.classList.toggle('sel', i === focusedBtn));
          btns[focusedBtn].focus({ preventScroll: true });
        }
        const main = w.body.querySelector('.lf-main') as HTMLElement | null;
        if (main) main.scrollTop = 0;
      } else {
        const inpName = w.body.querySelector('[data-k="name"]') as HTMLInputElement | null;
        inpName?.focus();
        inpName?.select();

        const grpBtn = w.body.querySelector('.lf-grp-btn') as HTMLElement | null;
        const mrBtn = w.body.querySelector('.lf-mr-btn') as HTMLButtonElement | null;
        const mrSelect = w.body.querySelector('[data-k="mr_on"]') as HTMLSelectElement | null;

        const pickMRModAction = async () => {
          if (!editMode) return;
          const chosen = await pickSalesmanPopup(v.mr_id, v.mr_name);
          if (chosen) {
            v.mr_id = String(chosen.id);
            v.mr_name = chosen.name;
            v.mr_on = 'Yes';
            if (mrSelect) mrSelect.value = 'Yes';
            if (mrBtn) {
              mrBtn.textContent = chosen.name;
              mrBtn.style.display = '';
            }
          }
        };

        const pickGrpModAction = async () => {
          if (!editMode) return;
          const g = await pickUnderGroup(groups, Number(v.group_id));
          if (g) {
            v.group_id = String(g.id);
            if (grpBtn) grpBtn.textContent = g.name.toUpperCase();
          }
        };

        grpBtn?.addEventListener('click', () => { pickGrpModAction(); });
        mrBtn?.addEventListener('click', () => { pickMRModAction(); });
        const stBtn = w.body.querySelector('.lf-st-btn') as HTMLButtonElement | null;
        const stSelect = w.body.querySelector('[data-k="station_on"]') as HTMLSelectElement | null;
        stBtn?.addEventListener('click', async () => {
          const st = await pickStationPopup(v.city);
          if (st) { v.city = st; stBtn.textContent = st; }
        });
        stSelect?.addEventListener('change', () => {
          v.station_on = stSelect.value;
          if (stBtn) stBtn.style.display = stSelect.value === 'No' ? 'none' : '';
        });
        mrSelect?.addEventListener('change', () => {
          if (mrSelect.value === 'No') {
            v.mr_on = 'No';
            if (mrBtn) mrBtn.style.display = 'none';
          } else {
            v.mr_on = 'Yes';
            if (mrBtn) mrBtn.style.display = '';
            if (!v.mr_name) pickMRModAction();
          }
        });
      }
    };

    const saveChanges = async () => {
      const nameInp = w.body.querySelector('[data-k="name"]') as HTMLInputElement;
      const name = nameInp.value.trim();
      if (!name) { toast('Enter the Ledger name', true); nameInp.focus(); return; }
      if (!(await confirmBox('Save Changes ?'))) return;

      const out: Record<string, string> = {};
      for (const el of w.body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-k]:not(.lf-grp-btn):not(.lf-mr-btn):not(.lf-st-btn)')) {
        out[el.dataset.k!] = el.value.trim();
      }
      out.group_id = v.group_id;
      out.city = v.city || '';
      out.mr_on = v.mr_on;
      out.mr_name = v.mr_name || '';
      out.mr_id = v.mr_id || '';

      const fullAddress = [out.address1, out.address2, out.address3].filter(Boolean).join('\n');
      const phone = out.mobile || out.phone_off1 || out.phone_off2 || out.phone_res || '';

      const body: Record<string, unknown> = {
        name,
        group_id: Number(v.group_id) || 1,
        address: fullAddress,
        city: out.city,
        phone,
        gstin: out.gstin,
        state: out.state,
        opening: Number(out.opening) || 0,
        opening_type: out.opening_type === 'Cr' ? 'Cr' : 'Dr',
        credit_limit: Number(out.credit_limit !== undefined ? out.credit_limit : cur.credit_limit) || 0,
        account_no: out.account_no ?? '',
        default_selling_rate: out.default_selling_rate ?? '',
      };

      const details: Record<string, string> = {
        ...det,
        ...out,
        credit_limit_bills: out.credit_limit_bills || '0',
        due_days: out.due_days || '0',
        mr_on: v.mr_on,
        mr_name: v.mr_name || '',
        mr_id: v.mr_id || ''
      };
      body.details = details;

      try {
        const q = coQuery(cur);
        await api(`/ledgers/${cur.id}${q}`, { method: 'PUT', body });
        toast('Ledger updated');
        cur = withCrossCo(await api<Ledger>(`/ledgers/${cur.id}${q}`), cur);
        editMode = false;
        focusedBtn = 0;
        render();
      } catch (e) {
        toast((e as Error).message, true);
      }
    };

    w.onKey = (e, k) => {
      const t = document.activeElement as HTMLElement;
      if (!editMode) {
        if (k === 'Escape' || k === 'X' || k === 'x') { w.close(); resolve(cur); return true; }
        if (k === 'M' || k === 'm') { editMode = true; render(); return true; }
        if (k === 'O' || k === 'o' || k === 'B' || k === 'b') {
          otherDetailDialog(cur).then((updated) => {
            if (updated) {
              cur = updated;
              try { det = JSON.parse(cur.details || '{}'); } catch { /* ignore */ }
              render();
            }
          });
          return true;
        }
        if (k === 'G' || k === 'g') { gstnVerifyDialog(cur); return true; }
        if (k === 'A' || k === 'a') { attachDocsDialog(cur); return true; }
        const btns = [...w.body.querySelectorAll<HTMLButtonElement>('.ml-btn')];
        if (k === 'ArrowRight' || k === 'Tab') {
          focusedBtn = (focusedBtn + 1) % btns.length;
          btns.forEach((b, i) => b.classList.toggle('sel', i === focusedBtn));
          btns[focusedBtn]?.focus();
          return true;
        }
        if (k === 'ArrowLeft' || k === 'Shift+Tab') {
          focusedBtn = (focusedBtn - 1 + btns.length) % btns.length;
          btns.forEach((b, i) => b.classList.toggle('sel', i === focusedBtn));
          btns[focusedBtn]?.focus();
          return true;
        }
        if (k === 'Enter') {
          btns[focusedBtn]?.click();
          return true;
        }
        return false;
      }

      if (k === 'Ctrl+W' || k === 'Ctrl+S' || (e.ctrlKey && (e.key === 's' || e.key === 'S' || e.key === 'w' || e.key === 'W'))) {
        saveChanges();
        return true;
      }
      if (k === 'Escape') {
        confirmBox('Exit Modify ?', false).then((y) => {
          if (y) { editMode = false; render(); }
          else t?.focus();
        });
        return true;
      }

      const grpBtn = w.body.querySelector('.lf-grp-btn') as HTMLElement | null;
      const mrBtn = w.body.querySelector('.lf-mr-btn') as HTMLButtonElement | null;
      const mrSelect = w.body.querySelector('[data-k="mr_on"]') as HTMLSelectElement | null;
      const visibleInputs = [...w.body.querySelectorAll('input:not([readonly]):not([disabled]), select:not([disabled]), .lf-grp-btn, .lf-mr-btn, .lf-st-btn')]
        .filter((el) => {
          const hEl = el as HTMLElement;
          return hEl.style.display !== 'none' && hEl.offsetParent !== null;
        }) as HTMLElement[];

      const focusNextAfter = (el: HTMLElement | null) => {
        const idx = el ? visibleInputs.indexOf(el) : -1;
        if (idx >= 0 && idx < visibleInputs.length - 1) {
          const n = visibleInputs[idx + 1];
          n.focus();
          if (n instanceof HTMLInputElement) n.select();
        } else if (el) {
          el.focus();
        }
      };

      const pickMRModAction = async () => {
        const chosen = await pickSalesmanPopup(v.mr_id, v.mr_name);
        if (chosen) {
          v.mr_id = String(chosen.id);
          v.mr_name = chosen.name;
          v.mr_on = 'Yes';
          if (mrSelect) mrSelect.value = 'Yes';
          if (mrBtn) {
            mrBtn.textContent = chosen.name;
            mrBtn.style.display = '';
          }
          focusNextAfter(mrBtn || mrSelect);
        } else {
          (mrBtn && mrBtn.style.display !== 'none' ? mrBtn : mrSelect)?.focus();
        }
      };

      if (t === mrBtn && (k === 'Enter' || k === 'Space')) {
        pickMRModAction();
        return true;
      }
      const stBtnK = w.body.querySelector('.lf-st-btn') as HTMLButtonElement | null;
      if (t === stBtnK && (k === 'Enter' || k === 'Space')) {
        pickStationPopup(v.city).then((st) => {
          if (st) { v.city = st; stBtnK.textContent = st; focusNextAfter(stBtnK); }
          else stBtnK.focus();
        });
        return true;
      }
      if (t === grpBtn && (k === 'Enter' || k === 'Space')) {
        pickUnderGroup(groups, Number(v.group_id)).then((g) => {
          if (g) {
            v.group_id = String(g.id);
            if (grpBtn) grpBtn.textContent = g.name.toUpperCase();
            focusNextAfter(grpBtn);
          } else {
            grpBtn?.focus();
          }
        });
        return true;
      }
      if (t === mrSelect && k === 'Enter' && mrSelect?.value === 'Yes' && !v.mr_name) {
        pickMRModAction();
        return true;
      }

      if (t?.classList?.contains('ml-btn') && (k === 'Enter' || k === 'Space')) {
        t.click();
        return true;
      }

      const i = visibleInputs.indexOf(t);
      if (i >= 0) {
        const isSel = t.tagName === 'SELECT';
        if (k === 'Enter' || k === 'Tab' || (k === 'ArrowDown' && !isSel)) {
          if (i === visibleInputs.length - 1) {
            saveChanges();
          } else {
            const n = visibleInputs[i + 1];
            n.focus();
            if (n instanceof HTMLInputElement) n.select();
          }
          return true;
        }
        if (k === 'ArrowUp' && !isSel && i > 0) {
          const n = visibleInputs[i - 1];
          n.focus();
          if (n instanceof HTMLInputElement) n.select();
          return true;
        }
      } else if (k === 'Enter' && visibleInputs.length) {
        // If focus landed on a readonly input or body while in editMode, jump to first editable input
        const first = visibleInputs[0];
        first.focus();
        if (first instanceof HTMLInputElement) first.select();
        return true;
      }
      return false;
    };

    render();
  });
}

/** DELETE LEDGER screen with top [Exit] [Delete] buttons (Screenshot 2) */
export function deleteLedgerScreen(existing: Ledger): Promise<boolean> {
  return new Promise(async (resolve) => {
    const cur = existing;
    let groups: Group[] = [];
    let nextCodes = { company_code: '', next_ledger_code: '1001', next_unique_ledger_code: '' };
    try {
      [groups, nextCodes] = await Promise.all([
        api<Group[]>('/groups'),
        api<{ company_code: string; next_ledger_code: string; next_unique_ledger_code: string }>('/ledgers/next-code').catch(() => nextCodes),
      ]);
    } catch { /* ignore */ }

    let det: Record<string, string> = {};
    try { det = JSON.parse(cur.details || '{}'); } catch { /* ignore */ }
    const defState = await defaultCompanyState();

    const defDate = fmtDate(today()).replace(/-/g, '/');

    const v: Record<string, string> = {
      name: cur.name ?? '',
      account_no: cur.account_no ?? det.account_no ?? '',
      station_on: det.station_on ?? 'Yes',
      city: cur.city ?? '',
      group_id: String(cur.group_id ?? 1),
      group_prompt: det.group_prompt ?? 'Yes',
      balancing_method: det.balancing_method ?? 'Bill by Bill',
      opening: cur.opening != null ? Number(cur.opening).toFixed(2) : '0.00',
      opening_type: cur.opening_type ?? 'Dr',
      mail_to: det.mail_to ?? cur.name ?? '',
      address1: det.address1 ?? cur.address?.split('\n')[0] ?? '',
      address2: det.address2 ?? cur.address?.split('\n')[1] ?? '',
      address3: det.address3 ?? cur.address?.split('\n')[2] ?? '',
      pin_code: det.pin_code ?? '',
      email: det.email ?? '',
      website: det.website ?? '',
      contact_person: det.contact_person ?? '',
      designation: det.designation ?? '',
      phone_off1: det.phone_off1 ?? cur.phone ?? '',
      phone_off2: det.phone_off2 ?? '',
      mobile: det.mobile ?? (cur.phone && !det.phone_off1 ? cur.phone : ''),
      phone_res: det.phone_res ?? '',
      fax: det.fax ?? '',
      freez_upto: det.freez_upto ?? '',
      narco_billing: normNarco(det.narco_billing),
      dl_no: det.dl_no ?? '',
      dl_exp: det.dl_exp ?? '',
      gst_heading: GST_HEAD_OPTS.includes(det.gst_heading) ? det.gst_heading : 'Local',
      gstin: cur.gstin ?? det.gstin ?? '',
      gst_dt: det.gst_dt ?? '',
      vat_heading: det.vat_heading ?? '',
      vat_no: det.vat_no ?? '',
      vat_exp: det.vat_exp ?? '',
      st_heading: det.st_heading ?? '',
      st_no: det.st_no ?? '',
      st_exp: det.st_exp ?? '',
      food_heading: det.food_heading ?? '',
      food_lic_no: det.food_lic_no ?? '',
      food_exp: det.food_exp ?? '',
      extra_heading: det.extra_heading ?? '',
      extra_no: det.extra_no ?? '',
      extra_exp: det.extra_exp ?? '',
      pan_no: det.pan_no ?? '',
      ledger_date: det.ledger_date ?? defDate,
      bill_export: det.bill_export ?? 'GSTN',
      bill_export_pas: det.bill_export_pas ?? '',
      retailio_id: det.retailio_id ?? '',
      mr_on: det.mr_on ?? 'Yes',
      mr_name: det.mr_name ?? '',
      mr_id: det.mr_id ?? '',
      del_man_on: det.del_man_on ?? 'Yes',
      area_on: det.area_on ?? 'Yes',
      route_on: det.route_on ?? 'Yes',
      ledger_category: normCategory(det.ledger_category),
      color: det.color ?? 'NORMAL',
      state_on: det.state_on ?? 'Yes',
      state: cur.state || det.state || defState,
      country_on: det.country_on ?? 'Yes',
      country: det.country ?? 'INDIA',
      ledger_type: cur.gstin ? (det.ledger_type ?? 'REGISTERED') : (det.ledger_type && det.ledger_type !== 'REGISTERED' ? det.ledger_type : 'UNREGISTERED'),
      hide: det.hide ?? 'No',
    };

    const w = openWin('DELETE LEDGER', 'full', '');
    w.el.classList.add('marg', 'marg-ledger-screen');
    w.setFoot('<span class="help-badge">HELP</span><span><b>Enter</b> Select</span><span><b>D</b> Delete</span><span><b>Esc</b> Exit</span>');

    const getGroupName = (idStr: string) => {
      const g = groups.find((gr) => String(gr.id) === String(idStr));
      return g ? g.name.toUpperCase() : 'SUNDRY DEBTORS';
    };

    let focusedBtn = 0; // 0: Exit, 1: Delete

    const render = () => {
      const sel = (k: string, opts: string[], width = 'auto') =>
        `<select data-k="${k}" style="width:${width}" disabled>${opts.map((o) => `<option${o === v[k] ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;

      const txt = (k: string, width = '200px', up = false, extra = '') =>
        `<input data-k="${k}" class="lf-txt${up ? ' up' : ''}" value="${esc(v[k] ?? '')}" autocomplete="off" spellcheck="false" style="width:${width}" ${extra} readonly tabindex="-1">`;

      w.body.innerHTML = `
        <div class="marg-bar dl-bar">
          <span class="dl-title">DELETE LEDGER</span>
          <div class="dl-actions">
            <button type="button" class="dl-btn act-exit${focusedBtn === 0 ? ' sel' : ''}" data-act="exit" tabindex="0">Exit</button>
            <button type="button" class="dl-btn act-delete${focusedBtn === 1 ? ' sel' : ''}" data-act="delete" tabindex="0">Delete</button>
          </div>
          <div class="marg-bar-right" style="margin-left:auto">
            <span class="clock"></span>
            <button type="button" class="marg-close-btn" title="Close / Back (Esc)" aria-label="Close" tabindex="-1">&#10006; Esc</button>
          </div>
        </div>
        <div class="lf-screen">
          <div class="lf-main">
            <div class="lf-row">
              <span class="lf-l">Ledger Code</span><span class="lf-c">:</span>
              <span class="lf-v" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <input class="lf-txt" value="${esc(cur.company_code || '—')}" readonly tabindex="-1" style="width:72px;font-weight:bold;background:#f1f5f9;color:#0f766e;" title="Company Code (3-digit)">
                <span class="lf-sub">Ledger ID:</span>
                <input class="lf-txt" value="${esc(cur.ledger_code || '—')}" readonly tabindex="-1" style="width:82px;font-weight:bold;background:#f1f5f9;color:#1e3a8a;" title="Ledger ID (4-digit)">
                <span class="lf-sub">Unique Code:</span>
                <input class="lf-txt" value="${esc(cur.unique_ledger_code || '—')}" readonly tabindex="-1" style="width:120px;font-weight:bold;background:#ecfdf5;color:#166534;border-color:#86efac;" title="Combined Unique Ledger Code (7-digit)">
                <span class="lf-sub">Status:</span>
                <span style="padding:2px 8px;border-radius:3px;font-size:12px;font-weight:bold;background:${cur.approval_status === 'Active' ? '#dcfce7;color:#166534' : cur.approval_status === 'Pending Approval' ? '#fef9c3;color:#854d0e' : (cur.approval_status === 'Inactive' || cur.approval_status === 'Blocked') ? '#fee2e2;color:#991b1b' : '#ffedd5;color:#9a3412'};">${esc(cur.approval_status || 'Active')}</span>
              </span>
            </div>
            ${cur.approval_remarks ? `<div class="lf-row"><span class="lf-l">Remarks</span><span class="lf-c">:</span><span class="lf-v" style="color:#9a3412;font-weight:bold;">${esc(cur.approval_remarks)}${cur.approval_status === 'Changes Requested' ? ' (Saving will resubmit for approval)' : ''}</span></div>` : ''}
            <div class="lf-row">
              <span class="lf-l">Ledger Name</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('name', '560px', true)}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Account No.</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('account_no', '260px', true)}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Station</span><span class="lf-c">:</span>
              <span class="lf-v">${sel('station_on', ['Yes', 'No'], '65px')} ${txt('city', '470px', true)}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Account Group</span><span class="lf-c">:</span>
              <span class="lf-v">
                ${sel('group_prompt', ['Yes', 'No'], '65px')}
                <button type="button" class="lf-grp-btn" data-k="group_id" tabindex="-1">${esc(getGroupName(v.group_id))}</button>
              </span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Balancing method</span><span class="lf-c">:</span>
              <span class="lf-v">
                ${sel('balancing_method', ['Bill by Bill', 'On Account', 'FIFO'], '125px')}
                <span class="lf-sub">Opening:</span>
                <input data-k="opening" class="lf-num" value="${esc(v.opening)}" autocomplete="off" style="width:110px;text-align:right" readonly tabindex="-1">
                ${sel('opening_type', ['Dr', 'Cr'], '56px')}
              </span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Default Selling Rate</span><span class="lf-c">:</span>
              <span class="lf-v"><select data-k="default_selling_rate" style="width:150px"><option value=""${!v.default_selling_rate ? ' selected' : ''}>Default (Item Rate)</option><option value="A"${v.default_selling_rate === 'A' ? ' selected' : ''}>Rate A</option><option value="B"${v.default_selling_rate === 'B' ? ' selected' : ''}>Rate B</option></select></span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Mail to</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('mail_to', '560px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Address</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('address1', '560px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l"></span><span class="lf-c">:</span>
              <span class="lf-v">${txt('address2', '560px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l"></span><span class="lf-c">:</span>
              <span class="lf-v">${txt('address3', '560px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Pin Code</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('pin_code', '160px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">E-Mail</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('email', '460px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Web Site</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('website', '460px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Contact Person</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('contact_person', '460px')}</span>
            </div>
            <div class="lf-row">
              <span class="lf-l">Designation</span><span class="lf-c">:</span>
              <span class="lf-v">${txt('designation', '460px')}</span>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Phone No. (Off.)</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('phone_off1', '140px')} ,</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Mobile :</span>
                ${txt('mobile', '160px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l" style="padding-left:72px">(Res.)</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('phone_res', '140px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Fax No.:</span>
                ${txt('fax', '160px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Freez Upto</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('freez_upto', '140px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Narco/Sch-H Item Billing</span>
                ${sel('narco_billing', NARCO_OPTS, '130px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">D.L.No.</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('dl_no', '260px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('dl_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">GST  Heading ${sel('gst_heading', GST_HEAD_OPTS, '100px')}</span><span class="lf-c">:</span>
                <span class="lf-blue">GSTIN &nbsp;&nbsp;&nbsp;&nbsp; No.:</span>
                <span class="lf-v">${txt('gstin', '170px', true)}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Dt.:</span>
                ${txt('gst_dt', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">VAT  Heading</span><span class="lf-c">:</span>
                <span class="lf-sub-r">No.:</span>
                <span class="lf-v">${txt('vat_no', '170px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('vat_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">S.T. Heading</span><span class="lf-c">:</span>
                <span class="lf-sub-r">No.:</span>
                <span class="lf-v">${txt('st_no', '170px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('st_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Food Heading</span><span class="lf-c">:</span>
                <span class="lf-blue">Food Licence No.:</span>
                <span class="lf-v">${txt('food_lic_no', '170px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('food_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Extra Heading</span><span class="lf-c">:</span>
                <span class="lf-sub-r">No.:</span>
                <span class="lf-v">${txt('extra_no', '170px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Exp:</span>
                ${txt('extra_exp', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">I.T.PAN No.</span><span class="lf-c">:</span>
                <span class="lf-v">${txt('pan_no', '180px', true)}</span>
              </div>
              <div class="lf-right">
                <span class="lf-sub">Ledger Date:</span>
                ${txt('ledger_date', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Bill Export ${sel('bill_export', ['GSTN', 'Excel', 'CSV'], '68px')}</span><span class="lf-c">:</span>
                <span class="lf-v"><span class="lf-sub-r" style="min-width:auto;margin-right:6px">Pas:</span> ${txt('bill_export_pas', '100px')}</span>
              </div>
              <div class="lf-right">
                <span class="lf-reddot">•</span> <span class="lf-sub" style="margin-left:0">Retailio ID:</span>
                ${txt('retailio_id', '140px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">M.R.</span><span class="lf-c">:</span>
                <span class="lf-v">
                  ${sel('mr_on', ['Yes', 'No'], '60px')}
                  <span class="lf-mr-disp">${esc(v.mr_name || '')}</span>
                </span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Del.Man &nbsp;:</span>
                ${sel('del_man_on', ['Yes', 'No'], '60px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Area</span><span class="lf-c">:</span>
                <span class="lf-v">${sel('area_on', ['Yes', 'No'], '60px')}</span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Route &nbsp;&nbsp;&nbsp;:</span>
                ${sel('route_on', ['Yes', 'No'], '60px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Ledger Category</span><span class="lf-c">:</span>
                <span class="lf-v">${sel('ledger_category', CATEGORY_OPTS, '140px')}</span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Color &nbsp;&nbsp;&nbsp;:</span>
                ${sel('color', ['NORMAL', 'RED', 'BLUE', 'GREEN', 'PURPLE'], '100px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">State</span><span class="lf-c">:</span>
                <span class="lf-v">${sel('state_on', ['Yes', 'No'], '60px')} ${txt('state', '190px')}</span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Country &nbsp;:</span>
                ${sel('country_on', ['Yes', 'No'], '60px')} ${txt('country', '120px')}
              </div>
            </div>
            <div class="lf-row split">
              <div class="lf-left">
                <span class="lf-l">Ledger Type</span><span class="lf-c">:</span>
                <span class="lf-v">${sel('ledger_type', LEDGER_TYPE_OPTS, '165px')}</span>
              </div>
              <div class="lf-right" style="min-width:280px">
                <span class="lf-sub">Hide &nbsp;&nbsp;&nbsp;&nbsp;:</span>
                ${sel('hide', ['No', 'Yes'], '60px')}
              </div>
            </div>
          </div>
          <div class="lf-status">
            <div class="cs-head">
              <div class="cs-bar">&#10004; CUSTOMER STATUS${creditBadge(creditStatus(cur))}</div>
              <div class="cs-name">${esc(v.name.toUpperCase() || 'SUSPENSE A/C')}</div>
              <div class="cs-row"><span>Phone &nbsp;:</span> <span class="cs-phone">${esc(v.phone_off1 || '')}</span></div>
              <div class="cs-row"><span>Mobile :</span> <span class="cs-mobile">${esc(v.mobile || '')}</span></div>
              <div class="cs-row"><span>Type &nbsp;&nbsp;:</span> <span>Manual-Only Indicate</span></div>
            </div>
            <div class="cs-table">
              <div class="cs-tr cs-th">
                <span>DESC.</span><span class="n">LIMIT</span><span class="n">PRIMARY</span><span class="n">BALANCE</span>
              </div>
              <div class="cs-tr">
                <span>Amount :</span><span class="n">0</span><span class="n">0</span><span class="n">0</span>
              </div>
              <div class="cs-tr">
                <span>Bills &nbsp;:</span><span class="n">0</span><span class="n">0</span><span class="n">0</span>
              </div>
              <div class="cs-tr">
                <span>Days &nbsp;&nbsp;:</span><span class="n">0</span><span class="n">0</span><span class="n">0</span>
              </div>
            </div>
            <div class="cs-ratio">
              <div>Turnover Ratio :</div>
              <div>Avg.Sale PM : &nbsp;&nbsp; PW: &nbsp;&nbsp; PD:</div>
              <div>Avg.Coll.Day:</div>
              <div>Last Sale &nbsp;: 0 &nbsp; Dt: &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Days:0</div>
              <div>Last Receipt: 0 &nbsp; Dt: &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Days:0</div>
            </div>
          </div>
        </div>
      `;

      const btns = [...w.body.querySelectorAll<HTMLButtonElement>('.dl-btn')];
      const btnExit = w.body.querySelector('.act-exit') as HTMLButtonElement | null;
      const btnDel = w.body.querySelector('.act-delete') as HTMLButtonElement | null;

      btnExit?.addEventListener('click', () => { w.close(); resolve(false); });
      btnDel?.addEventListener('click', () => doDelete());

      btns.forEach((b, i) => {
        b.addEventListener('focus', () => {
          focusedBtn = i;
          btns.forEach((btn, idx) => btn.classList.toggle('sel', idx === focusedBtn));
        });
      });

      if (btns[focusedBtn]) {
        btns.forEach((b, i) => b.classList.toggle('sel', i === focusedBtn));
        btns[focusedBtn].focus({ preventScroll: true });
      }
      const main = w.body.querySelector('.lf-main') as HTMLElement | null;
      if (main) main.scrollTop = 0;
    };

    const doDelete = async () => {
      const { canDelete, NO_DELETE } = await import('./session.ts');
      if (!canDelete()) { toast(NO_DELETE, true); return; }
      const ok = await confirmBox(`Delete Ledger "${cur.name}" ?`, false);
      if (!ok) return;
      try {
        await api(`/ledgers/${cur.id}${coQuery(cur)}`, { method: 'DELETE' });
        toast('Ledger deleted successfully');
        w.close();
        resolve(true);
      } catch (e) {
        toast((e as Error).message, true);
      }
    };

    w.onKey = (_e, k) => {
      if (k === 'Escape' || k === 'X' || k === 'x') { w.close(); resolve(false); return true; }
      if (k === 'D' || k === 'd') { doDelete(); return true; }
      const btns = [...w.body.querySelectorAll<HTMLButtonElement>('.dl-btn')];
      if (k === 'ArrowRight' || k === 'Tab') {
        focusedBtn = (focusedBtn + 1) % btns.length;
        btns.forEach((b, i) => b.classList.toggle('sel', i === focusedBtn));
        btns[focusedBtn]?.focus();
        return true;
      }
      if (k === 'ArrowLeft' || k === 'Shift+Tab') {
        focusedBtn = (focusedBtn - 1 + btns.length) % btns.length;
        btns.forEach((b, i) => b.classList.toggle('sel', i === focusedBtn));
        btns[focusedBtn]?.focus();
        return true;
      }
      if (k === 'Enter') {
        btns[focusedBtn]?.click();
        return true;
      }
      return false;
    };

    render();
  });
}

/** Full-screen authentic MARG CREATE LEDGER / MODIFY LEDGER screen */
export function ledgerScreen(existing?: Partial<Ledger> & { details?: string }, defaultGroup?: string): Promise<Ledger | null> {
  return new Promise(async (resolve) => {
    const isNew = !existing?.id;

    // If modifying existing ledger, open the review/modify screen (Screenshot 2) directly
    if (!isNew && existing?.id) {
      const q = coQuery(existing);
      const l = withCrossCo(await api<Ledger>(`/ledgers/${existing.id}${q}`), existing);
      resolve(await modifyLedgerScreen(l));
      return;
    }

    let groups: Group[] = [];
    let nextCodes = { company_code: '', next_ledger_code: '1001', next_unique_ledger_code: '' };
    try {
      [groups, nextCodes] = await Promise.all([
        api<Group[]>('/groups'),
        api<{ company_code: string; next_ledger_code: string; next_unique_ledger_code: string }>('/ledgers/next-code').catch(() => nextCodes),
      ]);
    } catch { /* ignore */ }

    let det: Record<string, string> = {};
    try { det = JSON.parse(existing?.details || '{}'); } catch { /* start empty */ }
    const defState = await defaultCompanyState();

    const defDate = fmtDate(today()).replace(/-/g, '/');

    const initGroupId = String(existing?.group_id ?? groups.find((g) => g.name.toLowerCase() === (defaultGroup ?? 'sundry debtors').toLowerCase())?.id ?? (groups[0]?.id || '1'));

    const v: Record<string, string> = {
      name: existing?.name ?? '',
      account_no: existing?.account_no ?? det.account_no ?? '',
      station_on: det.station_on ?? 'Yes',
      city: existing?.city ?? '',
      group_id: initGroupId,
      group_prompt: det.group_prompt ?? 'Yes',
      balancing_method: det.balancing_method ?? 'Bill by Bill',
      opening: existing?.opening != null ? Number(existing.opening).toFixed(2) : '0.00',
      opening_type: existing?.opening_type ?? 'Dr',
      mail_to: det.mail_to ?? existing?.name ?? '',
      address1: det.address1 ?? existing?.address?.split('\n')[0] ?? '',
      address2: det.address2 ?? existing?.address?.split('\n')[1] ?? '',
      address3: det.address3 ?? existing?.address?.split('\n')[2] ?? '',
      pin_code: det.pin_code ?? '',
      email: det.email ?? '',
      website: det.website ?? '',
      contact_person: det.contact_person ?? '',
      designation: det.designation ?? '',
      phone_off1: det.phone_off1 ?? existing?.phone ?? '',
      phone_off2: det.phone_off2 ?? '',
      mobile: det.mobile ?? (existing?.phone && !det.phone_off1 ? existing.phone : ''),
      phone_res: det.phone_res ?? '',
      fax: det.fax ?? '',
      freez_upto: det.freez_upto ?? '',
      narco_billing: normNarco(det.narco_billing),
      dl_no: det.dl_no ?? '',
      dl_exp: det.dl_exp ?? '',
      gst_heading: GST_HEAD_OPTS.includes(det.gst_heading) ? det.gst_heading : 'Local',
      gstin: existing?.gstin ?? det.gstin ?? '',
      gst_dt: det.gst_dt ?? '',
      vat_heading: det.vat_heading ?? '',
      vat_no: det.vat_no ?? '',
      vat_exp: det.vat_exp ?? '',
      st_heading: det.st_heading ?? '',
      st_no: det.st_no ?? '',
      st_exp: det.st_exp ?? '',
      food_heading: det.food_heading ?? '',
      food_lic_no: det.food_lic_no ?? '',
      food_exp: det.food_exp ?? '',
      extra_heading: det.extra_heading ?? '',
      extra_no: det.extra_no ?? '',
      extra_exp: det.extra_exp ?? '',
      pan_no: det.pan_no ?? '',
      ledger_date: det.ledger_date ?? defDate,
      bill_export: det.bill_export ?? 'GSTN',
      bill_export_pas: det.bill_export_pas ?? '',
      retailio_id: det.retailio_id ?? '',
      mr_on: det.mr_on ?? 'Yes',
      mr_name: det.mr_name ?? '',
      mr_id: det.mr_id ?? '',
      del_man_on: det.del_man_on ?? 'Yes',
      area_on: det.area_on ?? 'Yes',
      route_on: det.route_on ?? 'Yes',
      ledger_category: normCategory(det.ledger_category),
      color: det.color ?? 'NORMAL',
      state_on: det.state_on ?? 'Yes',
      state: existing?.state || det.state || defState,
      country_on: det.country_on ?? 'Yes',
      country: det.country ?? 'INDIA',
      credit_limit: existing?.credit_limit != null ? String(existing.credit_limit) : '0',
      credit_limit_bills: det.credit_limit_bills ?? '0',
      due_days: det.due_days ?? '0',
      ledger_type: det.ledger_type ?? 'REGISTERED',
      hide: det.hide ?? 'No',
    };

    const title = 'CREATE LEDGER';
    const w = openWin(title, 'full', '');
    w.el.classList.add('marg', 'marg-ledger-screen');
    w.setFoot('<span class="help-badge">HELP</span><span><b>F7</b>-All Groups</span><span><b>?</b>-Search</span><span><b>Tab</b>-Next</span><span><b>Ctrl+W/S</b>-Save</span><span><b>Esc</b>-Cancel</span>');

    const getGroupName = (idStr: string) => {
      const g = groups.find((gr) => String(gr.id) === String(idStr));
      return g ? g.name.toUpperCase() : 'SUNDRY DEBTORS';
    };

    const sel = (k: string, opts: string[], width = 'auto') =>
      `<select data-k="${k}" style="width:${width}">${opts.map((o) => `<option${o === v[k] ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;

    const txt = (k: string, width = '200px', up = false, extra = '') =>
      `<input data-k="${k}" class="lf-txt${up ? ' up' : ''}" value="${esc(v[k] ?? '')}" autocomplete="off" spellcheck="false" style="width:${width}" ${extra}>`;

    const screen = h('div', { class: 'lf-screen' });
    screen.innerHTML = `
      <div class="lf-main">
        <div class="lf-row">
          <span class="lf-l">Ledger Code</span><span class="lf-c">:</span>
          <span class="lf-v" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <input class="lf-txt" value="${esc(nextCodes.company_code || '—')}" readonly tabindex="-1" style="width:72px;font-weight:bold;background:#f1f5f9;color:#0f766e;" title="Company Code (3-digit)">
            <span class="lf-sub">Ledger ID:</span>
            <input class="lf-txt" value="${esc(nextCodes.next_ledger_code || '1001')}" readonly tabindex="-1" style="width:82px;font-weight:bold;background:#f1f5f9;color:#1e3a8a;" title="Next Ledger ID (4-digit)">
            <span class="lf-sub">Unique Code:</span>
            <input class="lf-txt" value="${esc(nextCodes.next_unique_ledger_code || 'Auto')}" readonly tabindex="-1" style="width:120px;font-weight:bold;background:#ecfdf5;color:#166534;border-color:#86efac;" title="Combined Unique Ledger Code (7-digit)">
            <span class="lf-sub">Status:</span>
            <span style="padding:2px 8px;border-radius:3px;font-size:12px;font-weight:bold;background:#fef9c3;color:#854d0e;">Pending Approval</span>
          </span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Ledger Name</span><span class="lf-c">:</span>
          <span class="lf-v">${txt('name', '560px', true)}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Account No.</span><span class="lf-c">:</span>
          <span class="lf-v">${txt('account_no', '260px', true)}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Station</span><span class="lf-c">:</span>
          <span class="lf-v">${sel('station_on', ['Yes', 'No'], '65px')}<button type="button" class="lf-st-btn" data-k="city" tabindex="0" style="${v.station_on === 'No' ? 'display:none;' : ''}">${esc(v.city || '<Select Station>')}</button></span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Account Group</span><span class="lf-c">:</span>
          <span class="lf-v">
            ${sel('group_prompt', ['Yes', 'No'], '65px')}
            <button type="button" class="lf-grp-btn" data-k="group_id" tabindex="0">${esc(getGroupName(v.group_id))}</button>
          </span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Balancing method</span><span class="lf-c">:</span>
          <span class="lf-v">
            ${sel('balancing_method', ['Bill by Bill', 'On Account', 'FIFO'], '125px')}
            <span class="lf-sub">Opening:</span>
            <input data-k="opening" class="lf-num" value="${esc(v.opening)}" autocomplete="off" style="width:110px;text-align:right">
            ${sel('opening_type', ['Dr', 'Cr'], '56px')}
          </span>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">Credit Limit (Rs.)</span><span class="lf-c">:</span>
            <span class="lf-v">${txt('credit_limit', '140px')}</span>
          </div>
          <div class="lf-right" style="min-width:280px">
            <span class="lf-sub">Limit (Bills):</span>
            ${txt('credit_limit_bills', '60px')}
            <span class="lf-sub" style="margin-left:12px">Due Days:</span>
            ${txt('due_days', '60px')}
          </div>
        </div>
        <div class="lf-row">
          <span class="lf-l">Mail to</span><span class="lf-c">:</span>
          <span class="lf-v">${txt('mail_to', '560px')}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Address</span><span class="lf-c">:</span>
          <span class="lf-v">${txt('address1', '560px')}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l"></span><span class="lf-c">:</span>
          <span class="lf-v">${txt('address2', '560px')}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l"></span><span class="lf-c">:</span>
          <span class="lf-v">${txt('address3', '560px')}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Pin Code</span><span class="lf-c">:</span>
          <span class="lf-v">${txt('pin_code', '160px')}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l">E-Mail</span><span class="lf-c">:</span>
          <span class="lf-v">${txt('email', '460px')}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Web Site</span><span class="lf-c">:</span>
          <span class="lf-v">${txt('website', '460px')}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Contact Person</span><span class="lf-c">:</span>
          <span class="lf-v">${txt('contact_person', '460px')}</span>
        </div>
        <div class="lf-row">
          <span class="lf-l">Designation</span><span class="lf-c">:</span>
          <span class="lf-v">${txt('designation', '460px')}</span>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">Phone No. (Off.)</span><span class="lf-c">:</span>
            <span class="lf-v">${txt('phone_off1', '140px')} ,</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Mobile :</span>
            ${txt('mobile', '160px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l" style="padding-left:72px">(Res.)</span><span class="lf-c">:</span>
            <span class="lf-v">${txt('phone_res', '140px')}</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Fax No.:</span>
            ${txt('fax', '160px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">Freez Upto</span><span class="lf-c">:</span>
            <span class="lf-v">${txt('freez_upto', '140px')}</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Narco/Sch-H Item Billing</span>
            ${sel('narco_billing', NARCO_OPTS, '130px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">D.L.No.</span><span class="lf-c">:</span>
            <span class="lf-v">${txt('dl_no', '260px')}</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Exp:</span>
            ${txt('dl_exp', '140px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">GST  Heading ${sel('gst_heading', GST_HEAD_OPTS, '100px')}</span><span class="lf-c">:</span>
            <span class="lf-blue">GSTIN &nbsp;&nbsp;&nbsp;&nbsp; No.:</span>
            <span class="lf-v">${txt('gstin', '170px', true)}</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Dt.:</span>
            ${txt('gst_dt', '140px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">VAT  Heading</span><span class="lf-c">:</span>
            <span class="lf-sub-r">No.:</span>
            <span class="lf-v">${txt('vat_no', '170px')}</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Exp:</span>
            ${txt('vat_exp', '140px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">S.T. Heading</span><span class="lf-c">:</span>
            <span class="lf-sub-r">No.:</span>
            <span class="lf-v">${txt('st_no', '170px')}</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Exp:</span>
            ${txt('st_exp', '140px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">Food Heading</span><span class="lf-c">:</span>
            <span class="lf-blue">Food Licence No.:</span>
            <span class="lf-v">${txt('food_lic_no', '170px')}</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Exp:</span>
            ${txt('food_exp', '140px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">Extra Heading</span><span class="lf-c">:</span>
            <span class="lf-sub-r">No.:</span>
            <span class="lf-v">${txt('extra_no', '170px')}</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Exp:</span>
            ${txt('extra_exp', '140px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">I.T.PAN No.</span><span class="lf-c">:</span>
            <span class="lf-v">${txt('pan_no', '180px', true)}</span>
          </div>
          <div class="lf-right">
            <span class="lf-sub">Ledger Date:</span>
            ${txt('ledger_date', '140px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">Bill Export ${sel('bill_export', ['GSTN', 'Excel', 'CSV'], '68px')}</span><span class="lf-c">:</span>
            <span class="lf-v"><span class="lf-sub-r" style="min-width:auto;margin-right:6px">Pas:</span> ${txt('bill_export_pas', '100px')}</span>
          </div>
          <div class="lf-right">
            <span class="lf-reddot">•</span> <span class="lf-sub" style="margin-left:0">Retailio ID:</span>
            ${txt('retailio_id', '140px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">M.R.</span><span class="lf-c">:</span>
            <span class="lf-v">
              ${sel('mr_on', ['Yes', 'No'], '60px')}
              <button type="button" class="lf-mr-btn" data-k="mr_name" tabindex="0" style="${v.mr_on === 'No' ? 'display:none;' : ''}">${esc(v.mr_name || '<Select M.R.>')}</button>
            </span>
          </div>
          <div class="lf-right" style="min-width:280px">
            <span class="lf-sub">Del.Man &nbsp;:</span>
            ${sel('del_man_on', ['Yes', 'No'], '60px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">Area</span><span class="lf-c">:</span>
            <span class="lf-v">${sel('area_on', ['Yes', 'No'], '60px')}</span>
          </div>
          <div class="lf-right" style="min-width:280px">
            <span class="lf-sub">Route &nbsp;&nbsp;&nbsp;:</span>
            ${sel('route_on', ['Yes', 'No'], '60px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">Ledger Category</span><span class="lf-c">:</span>
            <span class="lf-v">${sel('ledger_category', CATEGORY_OPTS, '140px')}</span>
          </div>
          <div class="lf-right" style="min-width:280px">
            <span class="lf-sub">Color &nbsp;&nbsp;&nbsp;:</span>
            ${sel('color', ['NORMAL', 'RED', 'BLUE', 'GREEN', 'PURPLE'], '100px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">State</span><span class="lf-c">:</span>
            <span class="lf-v">${sel('state_on', ['Yes', 'No'], '60px')} ${txt('state', '190px')}</span>
          </div>
          <div class="lf-right" style="min-width:280px">
            <span class="lf-sub">Country &nbsp;:</span>
            ${sel('country_on', ['Yes', 'No'], '60px')} ${txt('country', '120px')}
          </div>
        </div>
        <div class="lf-row split">
          <div class="lf-left">
            <span class="lf-l">Ledger Type</span><span class="lf-c">:</span>
            <span class="lf-v">${sel('ledger_type', LEDGER_TYPE_OPTS, '165px')}</span>
          </div>
          <div class="lf-right" style="min-width:280px">
            <span class="lf-sub">Hide &nbsp;&nbsp;&nbsp;&nbsp;:</span>
            ${sel('hide', ['No', 'Yes'], '60px')}
          </div>
        </div>
        <div class="cl-bottom-actions">
          <button type="button" class="cl-btn act-save" data-act="save" tabindex="0">Save</button>
          <button type="button" class="cl-btn act-cancel" data-act="cancel" tabindex="0">Cancel</button>
        </div>
      </div>
      <div class="lf-status">
        <div class="cs-head">
          <div class="cs-bar">&#10004; CUSTOMER STATUS</div>
          <div class="cs-name">${esc(v.name.toUpperCase() || 'SUSPENSE A/C')}</div>
          <div class="cs-row"><span>Phone &nbsp;:</span> <span class="cs-phone">${esc(v.phone_off1 || '')}</span></div>
          <div class="cs-row"><span>Mobile :</span> <span class="cs-mobile">${esc(v.mobile || '')}</span></div>
          <div class="cs-row"><span>Type &nbsp;&nbsp;:</span> <span>Manual-Only Indicate</span></div>
        </div>
        <div class="cs-table">
          <div class="cs-tr cs-th">
            <span>DESC.</span><span class="n">LIMIT</span><span class="n">PRIMARY</span><span class="n">BALANCE</span>
          </div>
          <div class="cs-tr">
            <span>Amount :</span><span class="n cs-lim-amt${existing ? ` cl-${creditStatus(existing as Ledger).level}` : ''}">${esc(String(v.credit_limit || existing?.credit_limit || 0))}</span><span class="n">0</span><span class="n">${esc(String(existing?.balance || 0))}</span>
          </div>
          <div class="cs-tr">
            <span>Bills &nbsp;:</span><span class="n cs-lim-bills">${esc(v.credit_limit_bills || '0')}</span><span class="n">0</span><span class="n">0</span>
          </div>
          <div class="cs-tr">
            <span>Days &nbsp;&nbsp;:</span><span class="n cs-lim-days">${esc(v.due_days || '0')}</span><span class="n">0</span><span class="n">0</span>
          </div>
        </div>
        <div class="cs-ratio">
          <div>Turnover Ratio :</div>
          <div>Avg.Sale PM : &nbsp;&nbsp; PW: &nbsp;&nbsp; PD:</div>
          <div>Avg.Coll.Day:</div>
          <div>Last Sale &nbsp;: 0 &nbsp; Dt: &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Days:0</div>
          <div>Last Receipt: 0 &nbsp; Dt: &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Days:0</div>
        </div>
      </div>
    `;

    w.body.innerHTML = '';
    w.body.append(margBar(title));
    w.body.append(screen);

    const inputs = [...w.body.querySelectorAll('input:not([readonly]), select, .lf-grp-btn, .lf-st-btn, .lf-mr-btn, .cl-btn')] as (HTMLInputElement | HTMLSelectElement | HTMLButtonElement)[];
    const byKey = (k: string) => w.body.querySelector(`[data-k="${k}"]`) as HTMLInputElement | HTMLSelectElement | HTMLButtonElement;

    const btnSave = w.body.querySelector('.act-save') as HTMLButtonElement | null;
    const btnCancel = w.body.querySelector('.act-cancel') as HTMLButtonElement | null;

    const nameEl = byKey('name') as HTMLInputElement;
    const phoneEl = byKey('phone_off1') as HTMLInputElement;
    const mobileEl = byKey('mobile') as HTMLInputElement;

    const csName = w.body.querySelector('.cs-name') as HTMLElement;
    const csPhone = w.body.querySelector('.cs-phone') as HTMLElement;
    const csMobile = w.body.querySelector('.cs-mobile') as HTMLElement;

    nameEl?.addEventListener('input', () => {
      if (csName) csName.textContent = nameEl.value.trim().toUpperCase() || 'SUSPENSE A/C';
    });
    phoneEl?.addEventListener('input', () => {
      if (csPhone) csPhone.textContent = phoneEl.value.trim();
    });
    mobileEl?.addEventListener('input', () => {
      if (csMobile) csMobile.textContent = mobileEl.value.trim();
    });

    w.body.querySelectorAll<HTMLInputElement>('input.up').forEach((el) => el.addEventListener('input', () => {
      const at = el.selectionStart; el.value = el.value.toUpperCase(); el.setSelectionRange(at, at);
    }));

    let dirty = false;
    w.body.addEventListener('input', () => { dirty = true; });
    w.body.addEventListener('change', () => { dirty = true; });

    let done = false;
    const finish = (r: Ledger | null) => { if (done) return; done = true; w.close(); resolve(r); };

    const cancelAction = async () => {
      if (!dirty) { finish(null); return; }
      const y = await margConfirm('Exit W/o Save');
      if (y) finish(null);
      else (document.activeElement as HTMLElement)?.focus();
    };

    w.beforeEsc = async () => {
      if (!dirty) return true;
      const y = await margConfirm('Exit W/o Save');
      if (y) finish(null);
      return y;
    };

    btnSave?.addEventListener('click', () => { save(); });
    btnCancel?.addEventListener('click', () => { cancelAction(); });

    btnSave?.addEventListener('focus', () => {
      btnSave.classList.add('sel');
      btnCancel?.classList.remove('sel');
    });
    btnSave?.addEventListener('blur', () => {
      btnSave.classList.remove('sel');
    });

    btnCancel?.addEventListener('focus', () => {
      btnCancel.classList.add('sel');
      btnSave?.classList.remove('sel');
    });
    btnCancel?.addEventListener('blur', () => {
      btnCancel.classList.remove('sel');
    });

    const pickGroupAction = async () => {
      const g = await pickUnderGroup(groups, Number(v.group_id));
      if (g) {
        v.group_id = String(g.id);
        const grpBtn = w.body.querySelector('.lf-grp-btn') as HTMLElement | null;
        if (grpBtn) grpBtn.textContent = g.name.toUpperCase();
        dirty = true;
      }
      const visibleInputs = [...w.body.querySelectorAll('input:not([readonly]), select, .lf-grp-btn, .lf-st-btn, .lf-mr-btn, .cl-btn')].filter((el) => (el as HTMLElement).style.display !== 'none') as (HTMLInputElement | HTMLSelectElement | HTMLButtonElement)[];
      const idx = visibleInputs.indexOf(byKey('group_id'));
      if (idx >= 0 && idx < visibleInputs.length - 1) {
        visibleInputs[idx + 1].focus();
      }
    };

    const grpBtn = w.body.querySelector('.lf-grp-btn') as HTMLElement | null;
    grpBtn?.addEventListener('click', () => { pickGroupAction(); });

    const mrBtn = w.body.querySelector('.lf-mr-btn') as HTMLButtonElement | null;
    const mrSelect = byKey('mr_on') as HTMLSelectElement | null;

    const pickMRAction = async (initialFilter = '') => {
      const chosen = await pickSalesmanPopup(v.mr_id, v.mr_name, initialFilter);
      if (chosen) {
        v.mr_id = String(chosen.id);
        v.mr_name = chosen.name;
        v.mr_on = 'Yes';
        if (mrSelect) mrSelect.value = 'Yes';
        if (mrBtn) {
          mrBtn.textContent = chosen.name;
          mrBtn.style.display = '';
        }
        dirty = true;
      }
      const visibleInputs = [...w.body.querySelectorAll('input:not([readonly]), select, .lf-grp-btn, .lf-st-btn, .lf-mr-btn, .cl-btn')].filter((el) => (el as HTMLElement).style.display !== 'none') as (HTMLInputElement | HTMLSelectElement | HTMLButtonElement)[];
      const idx = visibleInputs.indexOf(mrBtn as any);
      if (idx >= 0 && idx < visibleInputs.length - 1) {
        visibleInputs[idx + 1].focus();
      }
    };

    mrBtn?.addEventListener('click', () => { pickMRAction(); });

    const stBtn = w.body.querySelector('.lf-st-btn') as HTMLButtonElement | null;
    const stSelect = byKey('station_on') as HTMLSelectElement | null;
    const pickStationAction = async () => {
      const st = await pickStationPopup(v.city);
      if (st && stBtn) { v.city = st; stBtn.textContent = st; dirty = true; }
      const vis = [...w.body.querySelectorAll('input:not([readonly]), select, .lf-grp-btn, .lf-st-btn, .lf-mr-btn, .cl-btn')].filter((el) => (el as HTMLElement).style.display !== 'none') as HTMLElement[];
      const idx = vis.indexOf(stBtn as HTMLElement);
      if (st && idx >= 0 && idx < vis.length - 1) vis[idx + 1].focus(); else stBtn?.focus();
    };
    stBtn?.addEventListener('click', () => { pickStationAction(); });
    stSelect?.addEventListener('change', () => {
      v.station_on = stSelect.value;
      if (stBtn) stBtn.style.display = stSelect.value === 'No' ? 'none' : '';
      dirty = true;
    });

    mrSelect?.addEventListener('change', () => {
      if (mrSelect.value === 'No') {
        v.mr_on = 'No';
        if (mrBtn) mrBtn.style.display = 'none';
      } else {
        v.mr_on = 'Yes';
        if (mrBtn) mrBtn.style.display = '';
        if (!v.mr_name) pickMRAction();
      }
      dirty = true;
    });

    const save = async () => {
      const name = (byKey('name') as HTMLInputElement).value.trim();
      if (!name) { toast('Enter the Ledger name', true); byKey('name').focus(); return; }

      const out: Record<string, string> = {};
      for (const el of w.body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-k]:not(.lf-grp-btn):not(.lf-mr-btn):not(.lf-st-btn)')) {
        out[el.dataset.k!] = el.value.trim();
      }
      out.group_id = v.group_id;
      out.city = v.city || '';
      out.mr_on = v.mr_on;
      out.mr_name = v.mr_name || '';
      out.mr_id = v.mr_id || '';

      // In Marg: if GSTIN is not entered, shift to UNREGISTERED
      const isUnreg = !out.gstin && (out.ledger_type === 'REGISTERED' || out.ledger_type === 'UNREGISTERED');
      if (isUnreg) out.ledger_type = 'UNREGISTERED';

      const fullAddress = [out.address1, out.address2, out.address3].filter(Boolean).join('\n');
      const phone = out.mobile || out.phone_off1 || out.phone_off2 || out.phone_res || '';

      const body: Record<string, unknown> = {
        name,
        group_id: Number(v.group_id) || 1,
        address: fullAddress,
        city: out.city,
        phone,
        gstin: out.gstin,
        state: out.state,
        opening: Number(out.opening) || 0,
        opening_type: out.opening_type === 'Cr' ? 'Cr' : 'Dr',
        credit_limit: Number(out.credit_limit !== undefined ? out.credit_limit : existing?.credit_limit) || 0,
        account_no: out.account_no ?? '',
        default_selling_rate: out.default_selling_rate ?? '',
      };

      const details: Record<string, string> = {
        ...det,
        ...out,
        credit_limit_bills: out.credit_limit_bills || '0',
        due_days: out.due_days || '0',
        mr_on: v.mr_on,
        mr_name: v.mr_name || '',
        mr_id: v.mr_id || ''
      };
      body.details = details;

      try {
        const r = await api<{ id: number; unique_ledger_code?: string }>('/ledgers', { method: 'POST', body });
        const id = r.id;
        toast(`Ledger saved${r.unique_ledger_code ? ` (Code: ${r.unique_ledger_code})` : ''} — Pending SuperAdmin Approval`);
        const savedLedger = await api<Ledger>(`/ledgers/${id}`);

        // Open the post-save menu (Screenshot 1) and line-by-line options
        const finalLedger = await postSaveMenu(savedLedger, isUnreg);
        finish(finalLedger);
      } catch (e) {
        toast((e as Error).message, true);
      }
    };

    w.onKey = (e, k) => {
      const t = document.activeElement as HTMLElement;
      if (k === 'Ctrl+W' || k === 'Ctrl+S' || (e.ctrlKey && (e.key === 's' || e.key === 'S' || e.key === 'w' || e.key === 'W'))) {
        save();
        return true;
      }
      if (k === 'Escape') {
        w.beforeEsc!();
        return true;
      }

      if (t === grpBtn && (k === 'Enter' || k === 'Space')) {
        pickGroupAction();
        return true;
      }

      if (t === mrBtn && (k === 'Enter' || k === 'Space')) {
        pickMRAction();
        return true;
      }

      if (t === stBtn && (k === 'Enter' || k === 'Space')) {
        pickStationAction();
        return true;
      }

      if (t === mrSelect && k === 'Enter' && mrSelect.value === 'Yes' && !v.mr_name) {
        pickMRAction();
        return true;
      }

      if (t === btnSave) {
        if (k === 'Enter' || k === 'Space') { save(); return true; }
        if (k === 'ArrowRight' || k === 'Tab') { btnCancel?.focus(); return true; }
        if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'Shift+Tab') {
          const hideEl = byKey('hide');
          hideEl?.focus();
          return true;
        }
        return false;
      }

      if (t === btnCancel) {
        if (k === 'Enter' || k === 'Space') { cancelAction(); return true; }
        if (k === 'ArrowLeft' || k === 'Shift+Tab') { btnSave?.focus(); return true; }
        if (k === 'ArrowUp') {
          const hideEl = byKey('hide');
          hideEl?.focus();
          return true;
        }
        if (k === 'Tab' || k === 'ArrowRight') {
          btnSave?.focus();
          return true;
        }
        return false;
      }

      const visibleInputs = [...w.body.querySelectorAll('input:not([readonly]), select, .lf-grp-btn, .lf-st-btn, .lf-mr-btn, .cl-btn')]
        .filter((el) => (el as HTMLElement).style.display !== 'none') as (HTMLInputElement | HTMLSelectElement | HTMLButtonElement)[];
      const i = visibleInputs.indexOf(t as any);
      if (i < 0) return false;
      const isSel = t.tagName === 'SELECT';

      if (k === 'Enter' || k === 'Tab' || (k === 'ArrowDown' && !isSel)) {
        if (i < visibleInputs.length - 1) {
          const n = visibleInputs[i + 1];
          n.focus();
          if (n instanceof HTMLInputElement) n.select();
          if (n === btnSave || n === btnCancel) {
            n.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
        }
        return true;
      }

      if (k === 'ArrowUp' && !isSel && i > 0) {
        const n = visibleInputs[i - 1];
        n.focus();
        if (n instanceof HTMLInputElement) n.select();
        return true;
      }

      return false;
    };

    // Auto pop the UNDER GROUP window over the CREATE LEDGER screen
    setTimeout(async () => {
      const picked = await pickUnderGroup(groups, Number(v.group_id));
      if (picked) {
        v.group_id = String(picked.id);
        if (grpBtn) grpBtn.textContent = picked.name.toUpperCase();
        dirty = true;
      }
      const nameInp = byKey('name') as HTMLInputElement | null;
      nameInp?.focus();
      nameInp?.select();
    }, 50);
  });
}

/** Small dialogs for the post-save options */
function bankDetailDialog(l: Ledger): Promise<Ledger | null> {
  return new Promise((resolve) => {
    let det: Record<string, string> = {};
    try { det = JSON.parse(l.details || '{}'); } catch { /* ignore */ }

    const w = openWin(`BANK DETAIL - ${l.name.toUpperCase()}`, 'mid', '');
    w.el.classList.add('marg', 'marg-subbox');
    w.setFoot('<span class="help-badge">HELP</span><span><b>Enter</b> Next/Save</span><span><b>Esc</b> Close</span>');

    w.body.innerHTML = `
      ${margBar(`BANK DETAIL - ${l.name.toUpperCase()}`).outerHTML}
      <div class="sb-wrap">
        <div class="sb-row"><span class="sb-l">Bank Name</span><span class="sb-c">:</span><input data-k="bank_name" value="${esc(det.bank_name || '')}" style="width:360px"></div>
        <div class="sb-row"><span class="sb-l">A/c No.</span><span class="sb-c">:</span><input data-k="bank_ac_no" value="${esc(det.bank_ac_no || '')}" style="width:240px"></div>
        <div class="sb-row"><span class="sb-l">Branch</span><span class="sb-c">:</span><input data-k="bank_branch" value="${esc(det.bank_branch || '')}" style="width:240px"></div>
        <div class="sb-row"><span class="sb-l">IFSC Code</span><span class="sb-c">:</span><input data-k="bank_ifsc" class="up" value="${esc(det.bank_ifsc || '')}" style="width:160px"></div>
      </div>
    `;

    const inps = [...w.body.querySelectorAll('input')] as HTMLInputElement[];
    inps[0]?.focus();

    const saveBank = async () => {
      for (const inp of inps) { det[inp.dataset.k!] = inp.value.trim(); }
      try {
        const q = coQuery(l);
        await api(`/ledgers/${l.id}${q}`, { method: 'PUT', body: { ...l, details: det } });
        toast('Bank details saved');
        w.close();
        resolve(withCrossCo(await api<Ledger>(`/ledgers/${l.id}${q}`), l));
      } catch (e) { toast((e as Error).message, true); }
    };

    w.onKey = (_e, k) => {
      const t = document.activeElement as HTMLInputElement;
      const idx = inps.indexOf(t);
      if (k === 'Escape') { w.close(); resolve(null); return true; }
      if (k === 'Enter') {
        if (idx === inps.length - 1) { saveBank(); }
        else { inps[idx + 1]?.focus(); }
        return true;
      }
      return false;
    };
  });
}

function upiDetailDialog(l: Ledger): Promise<Ledger | null> {
  return new Promise((resolve) => {
    let det: Record<string, string> = {};
    try { det = JSON.parse(l.details || '{}'); } catch { /* ignore */ }

    const w = openWin(`UPI ID - ${l.name.toUpperCase()}`, 'mid', '');
    w.el.classList.add('marg', 'marg-subbox');
    w.setFoot('<span class="help-badge">HELP</span><span><b>Enter</b> Save</span><span><b>Esc</b> Close</span>');

    w.body.innerHTML = `
      ${margBar(`UPI ID - ${l.name.toUpperCase()}`).outerHTML}
      <div class="sb-wrap">
        <div class="sb-row"><span class="sb-l">UPI ID / VPA</span><span class="sb-c">:</span><input data-k="upi_id" value="${esc(det.upi_id || '')}" placeholder="username@bank" style="width:340px"></div>
      </div>
    `;

    const inp = w.body.querySelector('input') as HTMLInputElement;
    inp?.focus();

    const saveUpi = async () => {
      det.upi_id = inp.value.trim();
      try {
        const q = coQuery(l);
        await api(`/ledgers/${l.id}${q}`, { method: 'PUT', body: { ...l, details: det } });
        toast('UPI ID saved');
        w.close();
        resolve(withCrossCo(await api<Ledger>(`/ledgers/${l.id}${q}`), l));
      } catch (e) { toast((e as Error).message, true); }
    };

    w.onKey = (_e, k) => {
      if (k === 'Escape') { w.close(); resolve(null); return true; }
      if (k === 'Enter') { saveUpi(); return true; }
      return false;
    };
  });
}

function otherDetailDialog(l: Ledger): Promise<Ledger | null> {
  return new Promise((resolve) => {
    let det: Record<string, string> = {};
    try { det = JSON.parse(l.details || '{}'); } catch { /* ignore */ }

    const w = openWin(`OTHER DETAIL - ${l.name.toUpperCase()}`, 'mid', '');
    w.el.classList.add('marg', 'marg-subbox');
    w.setFoot('<span class="help-badge">HELP</span><span><b>Enter</b> Next/Save</span><span><b>Esc</b> Close</span>');

    w.body.innerHTML = `
      ${margBar(`OTHER DETAIL - ${l.name.toUpperCase()}`).outerHTML}
      <div class="sb-wrap">
        <div class="sb-row"><span class="sb-l">Credit Limit (Rs.)</span><span class="sb-c">:</span><input data-k="credit_limit" value="${esc(String(l.credit_limit || 0))}" style="width:160px;text-align:right"></div>
        <div class="sb-row"><span class="sb-l">Limit (Bills)</span><span class="sb-c">:</span><input data-k="credit_limit_bills" value="${esc(det.credit_limit_bills || '0')}" style="width:100px;text-align:right"></div>
        <div class="sb-row"><span class="sb-l">Due Days</span><span class="sb-c">:</span><input data-k="due_days" value="${esc(det.due_days || '0')}" style="width:100px;text-align:right"></div>
        <div class="sb-row"><span class="sb-l">Discount %</span><span class="sb-c">:</span><input data-k="discount_pct" value="${esc(det.discount_pct || '0.00')}" style="width:100px;text-align:right"></div>
        <div class="sb-row"><span class="sb-l">Stop Billing</span><span class="sb-c">:</span><select data-k="stop_billing" style="width:70px">${['No', 'Yes'].map((o) => `<option${o === (det.stop_billing || 'No') ? ' selected' : ''}>${o}</option>`).join('')}</select></div>
        <div class="sb-row"><span class="sb-l">Credit Status</span><span class="sb-c">:</span><span class="od-cl">${creditBadge(creditStatus(l)) || 'No Limit'}</span></div>
        <div class="sb-row" style="font-size:12px;color:#555"><span><span class="cl-badge cl-green">&lt; 50%</span><span class="cl-badge cl-yellow">50 - 100%</span><span class="cl-badge cl-red">&gt; 100% / Stop = Blocked</span></span></div>
      </div>
    `;

    const inps = [...w.body.querySelectorAll('input, select')] as HTMLInputElement[];
    const odCl = w.body.querySelector('.od-cl') as HTMLElement | null;
    const refreshCl = () => {
      const st = creditStatus({ credit_limit: Number(inps[0].value) || 0, balance: l.balance, details: JSON.stringify({ stop_billing: inps[4].value }) });
      if (odCl) odCl.innerHTML = creditBadge(st) || 'No Limit';
    };
    inps.forEach((el) => { el.addEventListener('input', refreshCl); el.addEventListener('change', refreshCl); });
    inps[0]?.focus();

    const saveOther = async () => {
      const crLimit = Number(inps[0].value) || 0;
      det.credit_limit_bills = inps[1].value.trim();
      det.due_days = inps[2].value.trim();
      det.discount_pct = inps[3].value.trim();
      det.stop_billing = inps[4].value === 'Yes' ? 'Yes' : 'No';
      try {
        const q = coQuery(l);
        await api(`/ledgers/${l.id}${q}`, { method: 'PUT', body: { ...l, credit_limit: crLimit, details: det } });
        toast('Details saved');
        w.close();
        resolve(withCrossCo(await api<Ledger>(`/ledgers/${l.id}${q}`), l));
      } catch (e) { toast((e as Error).message, true); }
    };

    w.onKey = (_e, k) => {
      const t = document.activeElement as HTMLInputElement;
      const idx = inps.indexOf(t);
      if (k === 'Escape') { w.close(); resolve(null); return true; }
      if (k === 'Enter') {
        if (idx === inps.length - 1) { saveOther(); }
        else { inps[idx + 1]?.focus(); }
        return true;
      }
      return false;
    };
  });
}

function notesDialog(l: Ledger): Promise<Ledger | null> {
  return new Promise((resolve) => {
    let det: Record<string, string> = {};
    try { det = JSON.parse(l.details || '{}'); } catch { /* ignore */ }

    const w = openWin(`NOTES - ${l.name.toUpperCase()}`, 'mid', '');
    w.el.classList.add('marg', 'marg-subbox');
    w.setFoot('<span class="help-badge">HELP</span><span><b>Ctrl+W</b> Save</span><span><b>Esc</b> Close</span>');

    w.body.innerHTML = `
      ${margBar(`NOTES - ${l.name.toUpperCase()}`).outerHTML}
      <div class="sb-wrap" style="padding:12px">
        <textarea style="width:100%;height:160px;font-family:Courier New,monospace;font-size:15px;background:#fff;border:1px solid #777;padding:6px">${esc(det.notes || '')}</textarea>
      </div>
    `;

    const ta = w.body.querySelector('textarea') as HTMLTextAreaElement;
    ta?.focus();

    const saveNotes = async () => {
      det.notes = ta.value.trim();
      try {
        const q = coQuery(l);
        await api(`/ledgers/${l.id}${q}`, { method: 'PUT', body: { ...l, details: det } });
        toast('Notes saved');
        w.close();
        resolve(withCrossCo(await api<Ledger>(`/ledgers/${l.id}${q}`), l));
      } catch (e) { toast((e as Error).message, true); }
    };

    w.onKey = (_e, k) => {
      if (k === 'Ctrl+W') { saveNotes(); return true; }
      if (k === 'Escape') { w.close(); resolve(null); return true; }
      return false;
    };
  });
}

function gstnVerifyDialog(l: Ledger) {
  const gstin = (l.gstin || '').trim();
  const valid = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gstin);
  const w = openWin('GSTN Verification', 'small', '');
  w.el.classList.add('marg', 'marg-subbox');
  w.setFoot('<span class="help-badge">HELP</span><span><b>Enter / Esc</b> Close</span>');
  w.body.innerHTML = `
    ${margBar('GSTN VERIFICATION').outerHTML}
    <div style="padding:16px;font-family:Courier New,monospace;font-size:16px;line-height:1.6">
      <div><b>Party Name :</b> ${esc(l.name.toUpperCase())}</div>
      <div><b>GSTIN &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;:</b> ${gstin ? esc(gstin) : '<span style="color:#d32f2f">NOT ENTERED</span>'}</div>
      <div style="margin-top:10px;font-weight:bold;color:${valid ? '#1e4a2c' : '#d32f2f'}">
        Status : ${valid ? 'VALID GSTIN FORMAT' : (gstin ? 'INVALID GSTIN FORMAT' : 'UNREGISTERED DEALER')}
      </div>
    </div>
  `;
  w.onKey = (_e, k) => {
    if (k === 'Enter' || k === 'Escape') { w.close(); return true; }
    return false;
  };
}

function attachDocsDialog(l: Ledger) {
  const w = openWin(`ATTACH DOCUMENTS - ${l.name.toUpperCase()}`, 'mid', '');
  w.el.classList.add('marg', 'marg-subbox');
  w.setFoot('<span class="help-badge">HELP</span><span><b>Esc</b> Close</span>');
  w.body.innerHTML = `
    ${margBar(`ATTACH DOCUMENTS - ${l.name.toUpperCase()}`).outerHTML}
    <div style="padding:16px;font-family:Courier New,monospace;font-size:16px;line-height:1.6">
      <div style="border:2px dashed #777;padding:24px;text-align:center;background:#fff;margin-bottom:12px">
        <div>Drop files here or click to attach (PAN, GST Certificate, Drug License)</div>
        <input type="file" style="margin-top:12px">
      </div>
      <div style="color:#555">No documents attached yet for ${esc(l.name.toUpperCase())}.</div>
    </div>
  `;
  w.onKey = (_e, k) => {
    if (k === 'Escape') { w.close(); return true; }
    return false;
  };
}
