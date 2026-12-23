// STORE MASTER — Masters → Master → Store Master. One company can have many stores / godowns.
// List: ↑↓ move, F2 New, F3 / Enter Modify, Del Delete, Alt+X Export CSV, Esc Exit (MARG style).
import { api, esc, toast, openWin, confirmBox } from './ui.ts';
import { margBar } from './margui.ts';
import { downloadCsv, addExportToMargBar } from './export.ts';
import { canAction } from './session.ts';

export interface Store {
  id: number; name: string; short_name: string; store_type: string; address1: string; address2: string;
  station: string; phone: string; contact_person: string; status: string; is_system: number;
}
const TYPES = ['STORE', 'GODOWN', 'SHOWROOM', 'COUNTER', 'WAREHOUSE'];

/** Active store names for SELECT STORE (MAIN STORE first). */
export async function storeNames(): Promise<string[]> {
  try {
    const list = await api<Store[]>('/stores');
    const names = list.filter((s) => s.status !== 'Inactive').map((s) => s.name);
    return names.length ? names : ['MAIN STORE'];
  } catch { return ['MAIN STORE']; }
}

/** NEW STORE / MODIFY STORE box. Resolves saved store name (uppercase) or null if cancelled. */
export function storeForm(existing?: Store): Promise<string | null> {
  return new Promise((resolve) => {
    const isNew = !existing;
    const sys = !!existing?.is_system;
    const title = isNew ? 'NEW STORE' : 'MODIFY STORE';
    const v: Record<string, string> = {
      name: existing?.name ?? '', short_name: existing?.short_name ?? '', store_type: existing?.store_type ?? 'STORE',
      address1: existing?.address1 ?? '', address2: existing?.address2 ?? '', station: existing?.station ?? '',
      phone: existing?.phone ?? '', contact_person: existing?.contact_person ?? '', status: existing?.status ?? 'Active',
    };
    const w = openWin(title, 'mid', '');
    w.el.classList.add('marg', 'marg-subbox');
    w.el.style.width = '640px';
    w.setFoot('<span class="help-badge">HELP</span><span><b>Enter</b> Next</span><span><b>Ctrl+W</b> Save</span><span><b>Esc</b> Exit</span>');
    const txt = (k: string, label: string, width = '360px', up = true, ro = false) =>
      `<div class="sb-row"><span class="sb-l">${label}</span><span class="sb-c">:</span><input data-k="${k}" value="${esc(v[k])}" style="width:${width}"${up ? ' data-up="1"' : ''}${ro ? ' readonly tabindex="-1"' : ''} autocomplete="off" spellcheck="false"></div>`;
    const sel = (k: string, label: string, opts: string[], dis = false) =>
      `<div class="sb-row"><span class="sb-l">${label}</span><span class="sb-c">:</span><select data-k="${k}"${dis ? ' disabled' : ''}>${opts.map((o) => `<option${o === v[k] ? ' selected' : ''}>${o}</option>`).join('')}</select></div>`;
    w.body.innerHTML = `${margBar(title).outerHTML}
      <div class="sb-wrap">
        ${txt('name', 'Store Name', '360px', true, sys)}
        ${txt('short_name', 'Short Name', '140px')}
        ${sel('store_type', 'Store Type', TYPES)}
        ${txt('address1', 'Address', '420px', false)}
        ${txt('address2', '', '420px', false)}
        ${txt('station', 'Station', '240px')}
        ${txt('phone', 'Phone / Mobile', '240px', false)}
        ${txt('contact_person', 'Contact Person', '300px')}
        ${sel('status', 'Status', ['Active', 'Inactive'], sys)}
        ${sys ? '<div class="sb-row" style="color:#555;font-size:12px">MAIN STORE is the default store — its name cannot be changed.</div>' : ''}
      </div>`;
    const inputs = [...w.body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-k]:not([readonly]):not([disabled])')];
    w.body.querySelectorAll<HTMLInputElement>('input[data-up]').forEach((el) => el.addEventListener('input', () => {
      const p = el.selectionStart; el.value = el.value.toUpperCase(); el.setSelectionRange(p, p);
    }));
    setTimeout(() => { inputs[0]?.focus(); (inputs[0] as HTMLInputElement | undefined)?.select?.(); }, 0);

    let done = false;
    const finish = (name: string | null) => { if (done) return; done = true; w.close(); resolve(name); };
    const save = async () => {
      const body: Record<string, string> = { ...v };
      w.body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-k]').forEach((el) => { body[el.dataset.k!] = el.value.trim(); });
      if (!body.name) { toast('Enter the Store name', true); (w.body.querySelector('[data-k="name"]') as HTMLInputElement)?.focus(); return; }
      if (!(await confirmBox('Save Store ?'))) { inputs[inputs.length - 1]?.focus(); return; }
      try {
        if (isNew) await api('/stores', { method: 'POST', body });
        else await api(`/stores/${existing!.id}`, { method: 'PUT', body });
        const savedName = body.name.toUpperCase();
        toast(isNew ? `Store ${savedName} created` : 'Store updated');
        finish(savedName);
      } catch (e) { toast((e as Error).message, true); }
    };
    w.onKey = (e, k) => {
      if (k === 'Escape') { finish(null); return true; }
      if (k === 'Ctrl+W' || k === 'Ctrl+S' || (e.ctrlKey && /^[wWsS]$/.test(e.key))) { save(); return true; }
      if (k === 'Enter') {
        const i = inputs.indexOf(document.activeElement as HTMLInputElement);
        if (i >= 0 && i < inputs.length - 1) { inputs[i + 1].focus(); (inputs[i + 1] as HTMLInputElement).select?.(); }
        else save();
        return true;
      }
      if (k === 'ArrowUp' && (document.activeElement as HTMLElement)?.tagName === 'INPUT') {
        const i = inputs.indexOf(document.activeElement as HTMLInputElement);
        if (i > 0) inputs[i - 1].focus();
        return true;
      }
      return false;
    };
  });
}

/** STORE MASTER list window. */
export async function storeMaster() {
  let rows: Store[] = [];
  let sel = 0;
  const w = openWin('STORE MASTER', 'full', '');
  w.el.classList.add('marg', 'marg-companies', 'marg-stores');
  w.setFoot('<span class="help-badge">HELP</span><span><b>F2</b>-New</span><span><b>F3/Enter</b>-Modify</span><span><b>Del</b>-Delete</span><span><b>Alt+X</b>-Excel</span><span><b>Esc</b>-Exit</span>');
  const bar = margBar('STORE MASTER');
  const exportCsv = () => downloadCsv('Store_Master.csv', ['Store Name', 'Short Name', 'Type', 'Address 1', 'Address 2', 'Station', 'Phone', 'Contact Person', 'Status'],
    rows.map((s) => [s.name, s.short_name, s.store_type, s.address1, s.address2, s.station, s.phone, s.contact_person, s.status]));
  addExportToMargBar(bar, { onCsv: exportCsv });
  w.body.append(bar);
  const head = document.createElement('div');
  head.className = 'st-head';
  head.innerHTML = '<span>STORE NAME</span><span>SHORT</span><span>TYPE</span><span>STATION</span><span>STATUS</span>';
  const list = document.createElement('div');
  list.className = 'co-rows st-rows';
  const findRow = document.createElement('div');
  findRow.className = 'co-find';
  findRow.innerHTML = '<span>Name ?</span><span class="brk">[</span><input autocomplete="off" spellcheck="false"><span class="brk">]</span><span class="st-cnt"></span>';
  w.body.append(head, list, findRow);
  const input = findRow.querySelector('input') as HTMLInputElement;
  const cnt = findRow.querySelector('.st-cnt') as HTMLElement;

  const draw = () => {
    list.innerHTML = rows.length ? rows.map((s, i) => `<div class="co-row st-row${i === sel ? ' sel' : ''}${s.status === 'Inactive' ? ' off' : ''}" data-i="${i}">
      <span>${esc(s.name)}${s.is_system ? ' <small class="st-def">DEFAULT</small>' : ''}</span><span>${esc(s.short_name)}</span><span>${esc(s.store_type)}</span>
      <span>${esc(s.station)}</span><span>${esc(s.status.toUpperCase())}</span></div>`).join('')
      : '<div style="padding:20px;color:#666">No store. Press F2 to create.</div>';
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    cnt.textContent = `${rows.length} Store${rows.length === 1 ? '' : 's'}`;
  };
  const load = async (focusId?: number) => {
    rows = await api<Store[]>('/stores');
    if (focusId) sel = Math.max(0, rows.findIndex((r) => r.id === focusId));
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    draw();
    input.focus();
  };
  const canEdit = () => { if (!canAction('item.list')) { toast('Access denied — your role cannot change masters', true); return false; } return true; };
  const add = async () => { if (canEdit() && await storeForm()) await load(); else input.focus(); };
  const edit = async () => { const s = rows[sel]; if (s && canEdit() && await storeForm(s)) await load(s.id); else input.focus(); };
  const del = async () => {
    const s = rows[sel];
    if (!s || !canEdit()) return;
    if (s.is_system) { toast('MAIN STORE cannot be deleted', true); return; }
    if (!(await confirmBox(`Delete store ${s.name} ?`))) { input.focus(); return; }
    try { await api(`/stores/${s.id}`, { method: 'DELETE' }); toast('Store deleted'); await load(); } catch (e) { toast((e as Error).message, true); }
  };

  input.addEventListener('input', () => {
    input.value = input.value.toUpperCase();
    const q = input.value.trim();
    if (!q) return;
    const i = rows.findIndex((r) => r.name.startsWith(q));
    const j = i >= 0 ? i : rows.findIndex((r) => r.name.includes(q) || r.short_name.startsWith(q));
    if (j >= 0) { sel = j; draw(); }
  });
  list.addEventListener('click', (e) => {
    const r = (e.target as HTMLElement).closest('.st-row') as HTMLElement | null;
    if (r) { sel = Number(r.dataset.i); draw(); input.focus(); }
  });
  list.addEventListener('dblclick', () => edit());

  w.onKey = (_e, k) => {
    if (k === 'ArrowDown' || k === 'ArrowUp') { sel = Math.max(0, Math.min(rows.length - 1, sel + (k === 'ArrowDown' ? 1 : -1))); input.value = ''; draw(); return true; }
    if (k === 'Home') { sel = 0; draw(); return true; }
    if (k === 'End') { sel = rows.length - 1; draw(); return true; }
    if (k === 'F2' || k === 'Insert') { add(); return true; }
    if (k === 'F3' || k === 'Enter') { edit(); return true; }
    if (k === 'Delete') { del(); return true; }
    if (k === 'Alt+X') { exportCsv(); return true; }
    if (k === 'Escape') { w.close(); return true; }
    return false;
  };
  await load();
}
