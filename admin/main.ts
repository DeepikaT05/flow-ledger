// Flow Ledger Admin Panel — a separate page (its own port) where a SuperAdmin manages
// companies, users and roles. It calls the same /api as the ERP screens, so every
// rule (SuperAdmin only, the last SuperAdmin, …) is still enforced by the server.
// Framework-free and mobile-first, so the same files can be wrapped into an
// Android APK later (e.g. with Capacitor) — set SERVER below for that build.
import { MENU_TREE, SPECIAL, GRANTABLE, type MenuNode } from '../shared/menuPerms.ts';

interface Me { token: string; id: number; name: string; role: string; is_super: boolean }
interface Company { id: number; name: string; station: string; address1: string | null; address2: string | null; gstin: string | null; state: string | null; file: string; company_code?: string; shared_ledger_company_ids?: number[]; is_restaurant?: number }
interface User {
  id: number;
  name: string;
  role_id: number | null;
  role: string | null;
  is_super: number | null;
  access_type?: 'BOTH' | 'APP' | 'WEB';
  app_perms?: Record<string, boolean>;
  company_ids?: number[];
  shared_ledger_mode?: 'DEFAULT' | 'CUSTOM';
  shared_ledger_company_ids?: number[];
}
interface Role { id: number; name: string; is_super: number; perms: string[]; users: number }
type Tab = 'companies' | 'qrmenu' | 'users' | 'roles' | 'approvals' | 'stockAdjust';

// ---------------------------------------------------------------- storage
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};

/** Where the API lives. Blank = the server this page came from. For an APK, put the PC's address here, e.g. 'http://192.168.1.10:3100'. */
const SERVER = '';
store.del('margAdmin.server');   // the old login-screen setting
let me: Me | null = (() => { try { return JSON.parse(store.get('margAdmin.me') ?? 'null') as Me | null; } catch { return null; } })();
let tab: Tab = (['companies', 'qrmenu', 'users', 'roles', 'approvals', 'stockAdjust'] as Tab[]).find((t) => t === store.get('margAdmin.tab')) ?? 'companies';

// Roles & Permissions editor state (survives a re-render of the page).
let roleSel: number | undefined;
let draft = new Set<string>();
let dirty = false;

const app = document.getElementById('app')!;

// ---------------------------------------------------------------- DOM helper
type Child = Node | string | number | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') e.className = String(v);
    else if (k in e && typeof v !== 'string') (e as unknown as Record<string, unknown>)[k] = v;   // checked, disabled, selected…
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
const svg = (paths: string) => {
  const s = document.createElement('span');
  s.className = 'ico';
  s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  return s;
};
const ICON = {
  building: '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10 21v-3h4v3"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.5 3.3-5.5 6.5-5.5s5.9 2 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.8c1.7.8 2.8 2.5 3 5.2"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.1 8.2 7.5 9.5 4.4-1.3 7.5-4.9 7.5-9.5V6z"/><path d="m9 12 2 2 4-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  download: '<path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  qr: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v.01M14 20v.01M20 20h-3"/>',
  check: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
};

function downloadCsv(filename: string, headers: string[], rows: (string | number | boolean | null | undefined)[][]) {
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [headers.map(q).join(','), ...rows.map((r) => r.map(q).join(','))];
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`CSV downloaded: ${a.download}`);
}

// ---------------------------------------------------------------- API
async function api<T = unknown>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${SERVER}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(me ? { Authorization: `Bearer ${me.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(`Cannot reach the server${SERVER ? ` at ${SERVER}` : ''} — is it running?`);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && me) {
    signOut();
    throw new Error('Session expired');
  }
  if (!res.ok) throw new Error(data.error ?? `Server error ${res.status}`);
  return data;
}

let toastTimer = 0;
function toast(msg: string, kind: 'ok' | 'err' = 'ok') {
  const t = document.getElementById('toast')!;
  t.textContent = msg;
  t.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { t.className = ''; }, 3500);
}
const fail = (e: unknown) => {
  const msg = (e as Error)?.message || '';
  if (msg.toLowerCase().includes('session expired')) return;
  toast(msg, 'err');
};

// ---------------------------------------------------------------- modals
function openModal(title: string, body: Node, foot: Node[], onClose?: () => void) {
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => close() }, '✕')),
    h('div', { class: 'modal-body' }, body),
    h('div', { class: 'modal-foot' }, foot));
  const overlay = h('div', { class: 'overlay', onmousedown: (e: Event) => { if (e.target === overlay) close(); } }, box);
  document.body.append(overlay);
  document.addEventListener('keydown', onKey);
  (box.querySelector('.modal-body input, .modal-body select, .modal-foot .primary, .modal-foot .danger') as HTMLElement | null)?.focus();
  return { close };
}

interface Field {
  name: string; label: string; type?: 'text' | 'password' | 'select' | 'toggle';   // toggle: value 'Y' or ''
  value?: string; options?: { value: string; label: string }[];
  required?: boolean; placeholder?: string; hint?: string; upper?: boolean; maxlength?: number; disabled?: boolean;
}

function formModal(title: string, fields: Field[], submit: string, onSubmit: (v: Record<string, string>) => Promise<unknown>, opts: { intro?: Node; danger?: boolean } = {}) {
  const err = h('div', { class: 'form-err', role: 'alert' });
  const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();
  const form = h('form', { class: 'form', novalidate: true },
    opts.intro ?? null,
    fields.map((f) => {
      const id = `f-${f.name}`;
      if (f.type === 'toggle') {
        const box = h('input', { id, name: f.name, type: 'checkbox', style: 'width:20px;height:20px;margin:0', checked: f.value === 'Y', disabled: f.disabled });
        inputs.set(f.name, box);
        return h('label', { class: 'field', for: id }, h('span', { style: 'display:flex;align-items:center;gap:10px' }, box, h('span', { class: 'field-label' }, f.label)), f.hint ? h('small', {}, f.hint) : null);
      }
      const input = f.type === 'select'
        ? h('select', { id, name: f.name }, (f.options ?? []).map((o) => h('option', { value: o.value, selected: o.value === f.value }, o.label)))
        : h('input', {
          id, name: f.name, type: f.type ?? 'text', value: f.value ?? '', placeholder: f.placeholder, maxlength: f.maxlength,
          autocomplete: f.type === 'password' ? 'new-password' : 'off', class: f.upper ? 'upper' : undefined,
        });
      inputs.set(f.name, input);
      return h('label', { class: 'field', for: id },
        h('span', { class: 'field-label' }, f.label, f.required ? h('b', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
        input,
        f.hint ? h('small', {}, f.hint) : null);
    }),
    err,
    h('button', { type: 'submit', hidden: true, tabindex: '-1' }));
  const btn = h('button', { class: `btn ${opts.danger ? 'danger' : 'primary'}`, type: 'button', onclick: () => go() }, submit);
  const m = openModal(title, form, [h('button', { class: 'btn', type: 'button', onclick: () => m.close() }, 'Cancel'), btn]);
  form.addEventListener('submit', (e) => { e.preventDefault(); go(); });

  async function go() {
    const v: Record<string, string> = {};
    for (const f of fields) {
      const raw = f.type === 'toggle' ? ((inputs.get(f.name) as HTMLInputElement).checked ? 'Y' : '') : inputs.get(f.name)!.value;
      v[f.name] = f.type === 'password' ? raw : raw.trim();
    }
    const miss = fields.find((f) => f.required && !v[f.name]);
    if (miss) { err.textContent = `${miss.label} is required`; inputs.get(miss.name)!.focus(); return; }
    btn.disabled = true;
    err.textContent = '';
    try { await onSubmit(v); m.close(); } catch (e) { err.textContent = (e as Error).message; } finally { btn.disabled = false; }
  }
}

function confirmModal(title: string, text: string, okLabel: string, danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => { if (!done) { done = true; resolve(v); } m.close(); };
    const m = openModal(title, h('p', { class: 'confirm-text' }, text), [
      h('button', { class: 'btn', type: 'button', onclick: () => finish(false) }, 'Cancel'),
      h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, type: 'button', onclick: () => finish(true) }, okLabel),
    ], () => { if (!done) { done = true; resolve(false); } });
  });
}

const passwordFields = (label = 'New password'): Field[] => [
  { name: 'password', label, type: 'password', required: true },
  { name: 'confirm', label: 'Confirm password', type: 'password', required: true },
];
const checkPasswords = (v: Record<string, string>) => {
  if (v.password.length < 4) throw new Error('Use at least 4 characters for the password');
  if (v.password !== v.confirm) throw new Error('The two passwords do not match');
};

// ---------------------------------------------------------------- session
function signOut() {
  me = null;
  dirty = false;
  store.del('margAdmin.me');
  const t = document.getElementById('toast');
  if (t) { t.className = ''; t.textContent = ''; }
  render();
}
async function logout() {
  await api('/logout', 'POST').catch(() => undefined);
  signOut();
}
function changeMyPassword() {
  formModal('Change my password', passwordFields(), 'Change password', async (v) => {
    checkPasswords(v);
    await api(`/users/${me!.id}/password`, 'PUT', { password: v.password });
    toast('Your password has been changed');
  });
}

// ---------------------------------------------------------------- views
function render() {
  if (!me) app.replaceChildren(loginView());
  else app.replaceChildren(shellView());
}

function loginView() {
  const err = h('div', { class: 'form-err', role: 'alert' });
  const user = h('input', { id: 'l-user', autocomplete: 'username', class: 'upper', placeholder: 'User Id', autocapitalize: 'characters' });
  const pass = h('input', { id: 'l-pass', type: 'password', autocomplete: 'current-password', placeholder: 'Password' });
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Sign in');

  const submit = async (e: Event) => {
    e.preventDefault();
    err.textContent = '';
    if (!user.value.trim() || !pass.value) { err.textContent = 'Enter your User Id and password'; return; }
    btn.disabled = true;
    try {
      const r = await api<Me>('/login', 'POST', { name: user.value.trim(), password: pass.value });
      if (!r.is_super) {
        // Don't leave a session behind for someone who can't use this panel.
        fetch(`${SERVER}/api/logout`, { method: 'POST', headers: { Authorization: `Bearer ${r.token}` } }).catch(() => undefined);
        throw new Error(`${r.name} is ${r.role}. Only a SUPERADMIN can use the admin panel.`);
      }
      me = { token: r.token, id: r.id, name: r.name, role: r.role, is_super: r.is_super };
      store.set('margAdmin.me', JSON.stringify(me));
      render();
    } catch (e2) {
      err.textContent = (e2 as Error).message;
      btn.disabled = false;
    }
  };

  return h('div', { class: 'login-wrap' },
    h('form', { class: 'login-card', onsubmit: submit },
      h('div', { class: 'brand-mark' }, h('img', { src: 'logo.png', alt: '' })),
      h('h1', {}, 'Flow Ledger SuperAdmin Panel'),
      h('p', { class: 'muted' }, 'Companies, users and access. SuperAdmin only.'),
      h('label', { class: 'field', for: 'l-user' }, h('span', { class: 'field-label' }, 'User Id'), user),
      h('label', { class: 'field', for: 'l-pass' }, h('span', { class: 'field-label' }, 'Password'), pass),
      err,
      btn));
}

function shellView() {
  const tabs: [Tab, string, string][] = [
    ['companies', 'Companies', ICON.building],
    ['approvals', 'Ledger Approvals', ICON.check],
    ['stockAdjust', 'Stock Adjustment Approval', ICON.check],
    ['users', 'Users', ICON.users],
    ['roles', 'Roles & Permissions', ICON.shield],
    ['qrmenu', 'QR Menu', ICON.qr],
  ];
  const content = h('main', { class: 'content', id: 'content' });

  const switchTab = async (k: Tab) => {
    if (k === tab) return;
    if (dirty && !(await confirmModal('Unsaved changes', 'You have unsaved permission changes. Discard them?', 'Discard'))) return;
    dirty = false;
    tab = k;
    store.set('margAdmin.tab', k);
    render();
  };

  const menu = h('details', { class: 'user-menu' },
    h('summary', { 'aria-label': 'Account menu' },
      h('span', { class: 'avatar' }, me!.name.slice(0, 2)),
      h('span', { class: 'user-name' }, me!.name)),
    h('div', { class: 'menu-pop' },
      h('div', { class: 'menu-who' }, h('strong', {}, me!.name), h('small', {}, me!.role)),
      h('button', { type: 'button', onclick: () => { menu.open = false; changeMyPassword(); } }, 'Change my password'),
      h('button', { type: 'button', class: 'danger-text', onclick: () => logout() }, 'Sign out')));
  const shell = h('div', { class: 'shell' },
    h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark small' }, h('img', { src: 'logo.png', alt: '' })), h('span', {}, 'Flow Ledger ', h('b', {}, 'SuperAdmin'))),
      menu),
    h('nav', { class: 'nav', 'aria-label': 'Sections' },
      tabs.map(([k, label, icon]) => h('button', {
        class: `nav-btn${tab === k ? ' active' : ''}`, type: 'button',
        'aria-current': tab === k ? 'page' : undefined, onclick: () => switchTab(k),
      }, svg(icon), h('span', {}, label)))),
    content);

  const view = tab === 'companies' ? companiesView : tab === 'qrmenu' ? qrMenuView : tab === 'approvals' ? approvalsView : tab === 'stockAdjust' ? stockAdjustView : tab === 'users' ? usersView : rolesView;
  view(content).catch((e) => content.replaceChildren(h('div', { class: 'empty err' }, (e as Error).message)));
  return shell;
}

const pageHead = (title: string, sub: string, action?: Node) =>
  h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, title), h('p', { class: 'muted' }, sub)), action ?? null);
const loading = () => h('div', { class: 'empty' }, 'Loading…');
const addBtn = (label: string, onclick: () => void) => h('button', { class: 'btn primary', type: 'button', onclick }, svg(ICON.plus), h('span', {}, label));
const csvBtn = (onclick: () => void) => h('button', { class: 'btn', type: 'button', onclick }, svg(ICON.download), h('span', {}, 'Export CSV'));
const headActions = (...btns: Node[]) => h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' }, ...btns);

// ---------------------------------------------------------------- companies
const STATES = ['Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand',
  'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha',
  'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];

const fyStartYear = () => { const d = new Date(); return d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1; };

function companyForm(c?: Company, locked = false) {
  const cur = fyStartYear();
  const fields: Field[] = [
    { name: 'name', label: 'Company name', required: true, upper: true, value: c?.name },
    {
      name: 'business_type', label: 'Business Type', type: 'select',
      value: (c as any)?.business_type || (c as any)?.details?.business || 'BILLING (GENERAL)',
      options: [
        { value: 'BILLING (GENERAL)', label: 'Billing (General)' },
        { value: 'JEWELLERY', label: 'Jewellery (Gold / Silver / Ornaments)' },
        { value: 'PHARMACY SHOP (CHEMIST)', label: 'Pharmacy Shop (Chemist)' },
        { value: 'PHARMA DISTRIBUTION', label: 'Pharma Distribution' },
        { value: 'FMCG DISTRIBUTION', label: 'FMCG Distribution' },
        { value: 'SUPERMARKET / MART', label: 'Supermarket / Mart' },
        { value: 'GROCERY / KIRANA', label: 'Grocery / Kirana' },
        { value: 'AGRO (SEEDS / FERTILIZER)', label: 'Agro (Seeds / Fertilizer)' },
        { value: 'GARMENTS', label: 'Garments / Apparel' },
        { value: 'ELECTRONICS', label: 'Electronics & Mobile' },
        { value: 'AUTOMOBILE', label: 'Automobile / Spare Parts' },
      ],
      hint: 'Jewellery enables weight-based billing, GW/LESS/NW tags, and purity calculations'
    },
    { name: 'address1', label: 'Address line 1', value: c?.address1 ?? '' },
    { name: 'address2', label: 'Address line 2', value: c?.address2 ?? '' },
    { name: 'gstin', label: 'GSTIN', upper: true, maxlength: 15, value: c?.gstin ?? '' },
    { name: 'state', label: 'State', type: 'select', value: c?.state || 'Chhattisgarh', options: STATES.map((s) => ({ value: s, label: s })) },
  ];
  // A restaurant's Business Type is fixed by this switch (the server sets it).
  if (c?.is_restaurant) fields.splice(fields.findIndex((f) => f.name === 'business_type'), 1);
  fields.push({
    name: 'is_restaurant', label: 'Restaurant Company', type: 'toggle', value: c?.is_restaurant ? 'Y' : '', disabled: locked,
    hint: locked ? 'This company already has vouchers, so its type cannot be changed' : 'Tables, KOT, kitchen and bill conversion (Marg RESTAURANT [TABLE WISE]). Leave off for every other business',
  });
  if (!c) {
    fields.push({
      name: 'fy_start', label: 'First financial year', type: 'select', value: `${cur}-04-01`,
      options: [cur + 1, cur, cur - 1, cur - 2, cur - 3].map((y) => ({ value: `${y}-04-01`, label: `${y}–${String(y + 1).slice(2)} (1 Apr ${y} – 31 Mar ${y + 1})` })),
    });
  }
  formModal(c ? `Edit ${c.name}` : 'New company', fields, c ? 'Save changes' : 'Create company', async (v) => {
    const body = { ...v, is_restaurant: v.is_restaurant === 'Y', name: v.name.toUpperCase(), station: '', gstin: v.gstin.toUpperCase() };
    if (c) await api(`/companies/${c.id}`, 'PUT', body);
    else await api('/companies', 'POST', body);
    toast(c ? 'Company updated' : `${body.name} created`);
    render();
  });
}

/** Delete: takes the company off every list. The server keeps its data, so it can be restored. */
async function deleteCompanyModal(c: Company) {
  const i = await api<{ bills: number; vouchers: number; ledgers: number; only_users: string[] }>(`/companies/${c.id}/delete-info`);
  const label = c.company_code ? `${c.name} (Code: ${c.company_code})` : c.name;
  formModal('Delete company', [
    { name: 'confirm', label: 'Type the company name to confirm', placeholder: c.name, required: true, upper: true },
  ], 'Delete company', async (v) => {
    await api(`/companies/${c.id}`, 'DELETE', { confirm: v.confirm });
    toast(`${c.name} deleted`);
    render();
  }, {
    danger: true,
    intro: h('div', { style: 'margin-bottom:14px;line-height:1.55;' },
      h('p', {}, h('strong', {}, label), ' will be removed for all users, on Web and APK.'),
      h('p', { class: 'muted' }, `It has ${i.bills} bills, ${i.vouchers} vouchers and ${i.ledgers} ledgers. You can bring it back later from "Deleted companies".`),
      i.only_users.length ? h('div', { class: 'notice' }, `These users have access only to this company and will not be able to open any: ${i.only_users.join(', ')}`) : null),
  });
}

interface DeletedCompanyRow { id: number; name: string; company_code: string | null; deleted_at: string; deleted_by: string }
function deletedCompaniesModal(rows: DeletedCompanyRow[]) {
  const m = openModal('Deleted companies', h('ul', { class: 'user-list' }, rows.map((r) => h('li', { class: 'user-row' },
    h('div', { class: 'user-info' },
      h('strong', {}, r.company_code ? `${r.name} (Code: ${r.company_code})` : r.name),
      h('small', { class: 'muted', style: 'display:block;' }, `Deleted on ${r.deleted_at.slice(0, 16)} by ${r.deleted_by}`)),
    h('div', { class: 'row-actions' }, h('button', {
      class: 'btn small', type: 'button', onclick: async (e: Event) => {
        const b = e.currentTarget as HTMLButtonElement;
        b.disabled = true;
        try {
          await api(`/companies/deleted/${r.id}/restore`, 'POST');
          m.close();
          toast(`${r.name} restored`);
          render();
        } catch (er) { fail(er); b.disabled = false; }
      },
    }, 'Restore'))))), [h('button', { class: 'btn', type: 'button', onclick: () => m.close() }, 'Close')]);
}

/** ZIP with one CSV per table (restaurant companies). */
async function csvBackup(c: Company) {
  const res = await fetch(`${SERVER}/api/companies/${c.id}/csv-backup`, { headers: { Authorization: `Bearer ${me?.token ?? ''}` } });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Backup failed');
  const a = h('a', { href: URL.createObjectURL(await res.blob()), download: decodeURIComponent(res.headers.get('X-File-Name') ?? 'backup.zip') });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`Downloaded: ${a.download}`);
}

// Temporarily hide restaurant companies from the UI until the module is completed.
const HIDE_RESTAURANT_COMPANIES = true;

async function companiesView(root: HTMLElement) {
  root.replaceChildren(pageHead('Companies', 'Each company keeps its own ledgers, items and bills.', addBtn('New company', () => companyForm())), loading());
  const [rawList, deleted] = await Promise.all([api<Company[]>('/companies'), api<DeletedCompanyRow[]>('/companies/deleted')]);
  const list = HIDE_RESTAURANT_COMPANIES ? rawList.filter((c) => !c.is_restaurant) : rawList;

  const search = h('input', { type: 'search', class: 'search', placeholder: 'Search by name, company code, state or GSTIN', 'aria-label': 'Search companies' });
  const grid = h('div', { class: 'cards' });
  const meta = (k: string, v: string) => [h('dt', {}, k), h('dd', {}, v || '—')];

  const shareLedgersModal = (c: Company) => {
    const others = list.filter((x) => x.id !== c.id);
    if (!others.length) {
      toast('Create at least 2 companies first to share ledgers', 'err');
      return;
    }
    const selected = new Set<number>(c.shared_ledger_company_ids ?? []);
    const checkboxes: { id: number; box: HTMLInputElement }[] = [];
    const listWrap = h('div', { style: 'display:flex;flex-direction:column;gap:8px;max-height:52vh;overflow:auto;margin-top:8px;' },
      others.map((o) => {
        const box = h('input', {
          type: 'checkbox',
          checked: selected.has(o.id),
          onchange: () => { if (box.checked) selected.add(o.id); else selected.delete(o.id); },
        }) as HTMLInputElement;
        checkboxes.push({ id: o.id, box });
        const label = o.company_code ? `${o.name} (${o.company_code})` : o.name;
        return h('label', {
          style: 'display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;cursor:pointer;background:var(--surface);',
        }, box, h('div', {}, h('strong', { style: 'display:block;font-size:.92rem;' }, label), o.gstin ? h('small', { class: 'muted' }, `GSTIN: ${o.gstin}`) : null));
      }),
    );
    const err = h('div', { class: 'form-err', role: 'alert' });
    const body = h('div', {},
      h('p', { class: 'muted', style: 'margin-bottom:10px;' }, `Select which companies' ledgers should be visible (View-Only on Ctrl+L) inside ${c.name}:`),
      h('div', { style: 'display:flex;gap:8px;margin-bottom:6px;' },
        h('button', { class: 'btn small', type: 'button', onclick: () => checkboxes.forEach((x) => { x.box.checked = true; selected.add(x.id); }) }, 'Select All'),
        h('button', { class: 'btn small', type: 'button', onclick: () => checkboxes.forEach((x) => { x.box.checked = false; selected.delete(x.id); }) }, 'Clear All'),
      ),
      listWrap,
      err,
    );
    let modal: { close: () => void };
    const saveBtn = h('button', {
      class: 'btn primary',
      type: 'button',
      onclick: async () => {
        saveBtn.disabled = true;
        err.textContent = '';
        try {
          await api(`/companies/${c.id}/ledger-shares`, 'PUT', { source_company_ids: [...selected] });
          modal.close();
          toast(`Shared ledgers updated for ${c.name}`);
          render();
        } catch (e) {
          err.textContent = (e as Error).message;
          saveBtn.disabled = false;
        }
      },
    }, 'Save') as HTMLButtonElement;
    const cancelBtn = h('button', { class: 'btn', type: 'button', onclick: () => modal.close() }, 'Cancel');
    modal = openModal(`Shared Ledgers (View-Only) — ${c.name}`, body, [cancelBtn, saveBtn]);
  };

  const sharedLabel = (c: Company) => {
    const ids = c.shared_ledger_company_ids ?? [];
    if (!ids.length) return 'None';
    return ids.map((id) => {
      const co = list.find((x) => x.id === id);
      return co ? (co.company_code || co.name) : String(id);
    }).join(', ');
  };

  const card = (c: Company) => h('article', { class: 'card' },
    h('div', { class: 'card-top' }, h('h3', {}, c.name), h('div', { style: 'display:flex;gap:6px;align-items:center;' }, c.company_code ? h('span', { class: 'badge gold' }, `Code: ${c.company_code}`) : null, c.is_restaurant ? h('span', { class: 'badge gold' }, 'Restaurant') : null)),
    h('dl', { class: 'meta' },
      meta('Company Code', c.company_code ?? '—'),
      meta('Address', [c.address1, c.address2].filter(Boolean).join(', ')),
      meta('GSTIN', c.gstin ?? ''),
      meta('State', c.state ?? ''),
      meta('Shared Ledgers', sharedLabel(c))),
    h('div', { class: 'card-actions' },
      h('button', { class: 'btn small', type: 'button', onclick: () => { api<{ locked: boolean }>(`/companies/${c.id}/type`).then((t) => companyForm(c, t.locked)).catch(fail); } }, 'Edit'),
      h('button', { class: 'btn small', type: 'button', onclick: () => shareLedgersModal(c) }, 'Shared Ledgers'),
      h('button', {
        class: 'btn small', type: 'button', onclick: async (e: Event) => {
          const b = e.currentTarget as HTMLButtonElement;
          b.disabled = true;
          try { const r = await api<{ file: string }>(`/companies/${c.id}/backup`, 'POST'); toast(`Backup saved: ${r.file}`); } catch (er) { fail(er); }
          b.disabled = false;
        },
      }, 'Backup'),
      c.is_restaurant ? h('button', {
        class: 'btn small', type: 'button', onclick: async (e: Event) => {
          const b = e.currentTarget as HTMLButtonElement;
          b.disabled = true;
          try { await csvBackup(c); } catch (er) { fail(er); }
          b.disabled = false;
        },
      }, 'Full Backup (CSV)') : null,
      h('button', {
        class: 'btn small', type: 'button', onclick: async () => {
          if (!(await confirmModal('New financial year', `Add the next financial year to ${c.name}?`, 'Add year', false))) return;
          try { const r = await api<{ code: string; fy_start: string; fy_end: string }>(`/companies/${c.id}/new-year`, 'POST'); toast(`Year ${r.code} added (${r.fy_start} to ${r.fy_end})`); } catch (er) { fail(er); }
        },
      }, 'New year'),
      h('button', {
        class: 'btn small danger-ghost', type: 'button', disabled: c.file === 'marg.db',
        title: c.file === 'marg.db' ? 'Kept in the main system file, so it cannot be deleted' : undefined,
        onclick: () => { deleteCompanyModal(c).catch(fail); },
      }, 'Delete')));

  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const rows = list.filter((c) => !q || `${c.name} ${c.company_code ?? ''} ${c.state ?? ''} ${c.gstin ?? ''}`.toLowerCase().includes(q));
    grid.replaceChildren(...(rows.length ? rows.map(card) : [h('div', { class: 'empty' }, q ? 'No company matches your search' : 'No companies yet. Create the first one.')]));
  };
  search.addEventListener('input', draw);
  draw();
  root.replaceChildren(
    pageHead('Companies', `${list.length} compan${list.length === 1 ? 'y' : 'ies'}. Each keeps its own ledgers, items and bills.`, headActions(
      csvBtn(() => downloadCsv('Companies.csv', ['ID', 'Company Code', 'Name', 'Address 1', 'Address 2', 'GSTIN', 'State', 'DB File'],
        list.map((c) => [c.id, c.company_code ?? '', c.name, c.address1 ?? '', c.address2 ?? '', c.gstin ?? '', c.state ?? '', c.file]))),
      ...(deleted.length ? [h('button', { class: 'btn', type: 'button', onclick: () => deletedCompaniesModal(deleted) }, `Deleted companies (${deleted.length})`)] : []),
      addBtn('New company', () => companyForm()),
    )),
    h('div', { class: 'toolbar' }, search),
    grid);
}

// ---------------------------------------------------------------- QR menu (restaurant companies)
interface QrAccess { id: number; name: string; company_code: string | null; menu_on: number; guest_order: number; guest_approval: number; staff_order: number; users: { id: number; name: string; role: string; allowed: boolean }[] }
async function qrMenuView(root: HTMLElement) {
  root.replaceChildren(pageHead('QR Menu', 'Who may order from the QR menu of each restaurant.'), loading());
  const list = await api<QrAccess[]>('/admin/qr-access');
  const card = (c: QrAccess) => {
    const tick = (label: string, hint: string, on: boolean, change: () => void) => {
      const box = h('input', { type: 'checkbox', checked: on, onchange: change }) as HTMLInputElement;
      const row = h('label', { class: 'qr-row' }, box, h('span', {}, h('strong', {}, label), h('small', { class: 'muted' }, hint)));
      return { box, row };
    };
    const menu = tick('QR menu open', 'Guests who scan a table\'s QR code see the menu. Off = the page says the menu is closed.', !!c.menu_on, () => sync());
    const guest = tick('Guests can order', 'Off = guests can only look at the menu.', !!c.guest_order, () => sync());
    const direct = tick('Accept guest orders at the counter first', 'On = an order becomes a KOT after somebody accepts it in QR ORDERS. Off = it goes straight to the kitchen.', !!c.guest_approval, () => sync());
    const staff = tick('Employees can order', 'Employees sign in on the QR page with their own user name and take orders for any table.', !!c.staff_order, () => sync());
    const people = c.users.map((u) => ({ id: u.id, box: h('input', { type: 'checkbox', checked: u.allowed, onchange: () => sync() }) as HTMLInputElement, u }));
    const who = h('div', { class: 'qr-people' }, h('div', { class: 'muted' }, people.length ? 'Allowed employees (SuperAdmin users always may):' : 'No other user can open this company yet. Add one under Users.'),
      people.map((p) => h('label', { class: 'check-inline' }, p.box, h('span', {}, `${p.u.name} `, h('small', { class: 'muted' }, p.u.role)))));
    const save = h('button', { class: 'btn primary', type: 'button', disabled: true }, 'Save') as HTMLButtonElement;
    const value = () => ({ menu_on: menu.box.checked, guest_order: guest.box.checked, guest_approval: direct.box.checked, staff_order: staff.box.checked, users: people.filter((p) => p.box.checked).map((p) => p.id) });
    let saved = JSON.stringify(value());
    const sync = () => {
      for (const x of [guest, staff]) x.box.disabled = !menu.box.checked;
      direct.box.disabled = !menu.box.checked || !guest.box.checked;
      people.forEach((p) => { p.box.disabled = !menu.box.checked || !staff.box.checked; });
      dirtyQr[JSON.stringify(value()) === saved ? 'delete' : 'add'](c.id);
      dirty = dirtyQr.size > 0;
      save.disabled = !dirtyQr.has(c.id);
    };
    save.addEventListener('click', async () => {
      const v = value();
      save.disabled = true;
      try { await api(`/admin/qr-access/${c.id}`, 'PUT', v); saved = JSON.stringify(v); toast(`QR menu of ${c.name} saved`); } catch (e) { fail(e); }
      sync();
    });
    sync();
    return h('article', { class: 'card' }, h('div', { class: 'card-top' }, h('h3', {}, c.name), c.company_code ? h('span', { class: 'badge gold' }, `Code: ${c.company_code}`) : null),
      menu.row, guest.row, direct.row, staff.row, who, h('div', { class: 'card-actions' }, save));
  };
  const dirtyQr = new Set<number>();
  root.replaceChildren(pageHead('QR Menu', 'Who may order from the QR menu of each restaurant. A change works at once. QR codes are printed in the ERP: Restaurant → QR Menu → Print QR Codes.'),
    list.length ? h('div', { class: 'cards' }, list.map(card)) : h('div', { class: 'empty' }, 'No restaurant company yet. Create one under Companies with the RESTAURANT type.'));
}

// ---------------------------------------------------------------- ledger approvals
interface ApprovalLedger {
  id: number; name: string; phone: string; opening: number; opening_type: string; credit_limit: number;
  account_no: string; ledger_code: string; unique_ledger_code: string; approval_status: string;
  created_by_name: string; created_at: string; approval_remarks: string; group_name: string;
  company_id: number; company_name: string; company_code: string; outstanding: number;
}
interface ApprovalHistoryRow {
  id: number; ledger_id: number; previous_status: string; new_status: string;
  action_by_name: string; action_at: string; remarks: string;
}

let approvalFilter = 'Pending Approval';

async function approvalsView(root: HTMLElement) {
  root.replaceChildren(pageHead('Ledger Approvals', 'Review, approve, deactivate, reject, or request changes on ledgers across all companies.'), loading());
  const all = await api<ApprovalLedger[]>('/admin/ledger-approvals?status=ALL');

  const STATUSES = ['ALL', 'Pending Approval', 'Changes Requested', 'Active', 'Inactive', 'Blocked', 'Rejected'] as const;
  const badgeStyle = (st: string) => {
    if (st === 'Active') return 'background:#dcfce7;color:#166534;border:1px solid #86efac;';
    if (st === 'Inactive') return 'background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;';
    if (st === 'Blocked') return 'background:#fecaca;color:#7f1d1d;border:1px solid #f87171;';
    if (st === 'Pending Approval') return 'background:#fef9c3;color:#854d0e;border:1px solid #fde047;';
    if (st === 'Rejected') return 'background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;';
    return 'background:#ffedd5;color:#9a3412;border:1px solid #fdba74;';
  };

  const search = h('input', { type: 'search', class: 'search', placeholder: 'Search ledger name, unique code, company, phone, creator...' }) as HTMLInputElement;
  const listWrap = h('div', { class: 'cards', style: 'grid-template-columns:1fr;' });

  const act = async (r: ApprovalLedger, action: 'approve' | 'reject' | 'inactive' | 'request_changes' | 'block' | 'unblock') => {
    if (action === 'reject' || action === 'request_changes' || action === 'block') {
      const title = action === 'reject' ? `Reject Ledger — ${r.name}` : action === 'block' ? `Block Ledger — ${r.name}` : `Request Changes — ${r.name}`;
      const label = action === 'reject' ? 'Rejection Reason' : action === 'block' ? 'Block Reason (optional)' : 'Modification Remarks';
      const btnText = action === 'reject' ? 'Reject Ledger' : action === 'block' ? 'Block Ledger' : 'Send Back for Changes';
      await formModal(title, [{ name: 'remarks', label, required: action !== 'block', placeholder: 'Enter clear reason / remarks...' }],
        btnText,
        async (v) => {
          await api(`/admin/ledger-approvals/${r.company_id}/${r.id}`, 'POST', { action, remarks: v.remarks });
          toast(`Ledger "${r.name}" updated`);
          render();
        });
      return;
    }
    const title = action === 'unblock' ? 'Unblock Ledger' : action === 'approve' ? 'Approve & Activate' : 'Set Inactive';
    const msg = action === 'unblock'
      ? `Unblock and activate "${r.name}" (${r.unique_ledger_code}) for credit transactions?`
      : action === 'approve'
        ? `Approve and activate "${r.name}" (${r.unique_ledger_code}) for credit transactions?`
        : `Set "${r.name}" (${r.unique_ledger_code}) as Inactive? Credit sales will be blocked.`;
    const ok = await confirmModal(
      title,
      msg,
      title,
      action === 'inactive',
    );
    if (!ok) return;
    try {
      await api(`/admin/ledger-approvals/${r.company_id}/${r.id}`, 'POST', { action, remarks: '' });
      toast(`Ledger "${r.name}" ${action === 'inactive' ? 'marked Inactive' : action === 'unblock' ? 'unblocked & activated' : 'activated'}`);
      render();
    } catch (e) { fail(e); }
  };

  const showHistory = async (r: ApprovalLedger) => {
    const hist = await api<ApprovalHistoryRow[]>(`/admin/ledger-approvals/${r.company_id}/${r.id}/history`);
    const body = h('div', { style: 'max-height:55vh;overflow:auto;' },
      hist.length
        ? h('div', { style: 'display:flex;flex-direction:column;gap:8px;' }, hist.map((x) =>
            h('div', { style: 'padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);' },
              h('div', { style: 'display:flex;justify-content:space-between;gap:8px;font-weight:600;font-size:.9rem;' },
                h('span', {}, `${x.previous_status || 'New'} → ${x.new_status}`),
                h('small', { class: 'muted' }, x.action_at)),
              h('div', { style: 'font-size:.85rem;margin-top:3px;' }, `By: ${x.action_by_name || 'System'}${x.remarks ? ` · ${x.remarks}` : ''}`))))
        : h('div', { class: 'empty' }, 'No approval history recorded yet.'));
    const closeBtn = h('button', { class: 'btn', type: 'button', onclick: () => m.close() }, 'Close');
    const m = openModal(`Approval History — ${r.name} (${r.unique_ledger_code})`, body, [closeBtn]);
  };

  const countOf = (st: string) => (st === 'ALL' ? all.length : all.filter((x) => x.approval_status === st).length);

  const filterBar = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;' },
    STATUSES.map((st) => h('button', {
      type: 'button',
      class: `btn small${approvalFilter === st ? ' primary' : ''}`,
      onclick: () => { approvalFilter = st; draw(); },
    }, `${st} (${countOf(st)})`)),
  );

  const moneyFmt = (n: number) => Number(n || 0).toFixed(2);
  const draw = () => {
    [...filterBar.children].forEach((b, idx) => {
      const st = STATUSES[idx];
      b.className = `btn small${approvalFilter === st ? ' primary' : ''}`;
    });
    const q = search.value.trim().toLowerCase();
    const rows = all.filter((r) => {
      if (approvalFilter !== 'ALL' && r.approval_status !== approvalFilter) return false;
      if (!q) return true;
      return `${r.name} ${r.unique_ledger_code} ${r.ledger_code} ${r.company_name} ${r.company_code} ${r.phone} ${r.created_by_name} ${r.account_no}`
        .toLowerCase().includes(q);
    });

    if (!rows.length) {
      listWrap.replaceChildren(h('div', { class: 'empty' }, 'No ledgers match this filter.'));
      return;
    }

    listWrap.replaceChildren(...rows.map((r) => h('article', { class: 'card' },
      h('div', { class: 'card-top', style: 'flex-wrap:wrap;gap:8px;' },
        h('div', {},
          h('h3', {}, r.name),
          h('small', { class: 'muted' }, `${r.company_name} (Code: ${r.company_code}) · ${r.group_name}`)),
        h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;' },
          r.unique_ledger_code ? h('span', { class: 'badge' }, `ID: ${r.unique_ledger_code}`) : null,
          h('span', { class: 'badge', style: badgeStyle(r.approval_status) }, r.approval_status))),
      h('dl', { class: 'meta', style: 'grid-template-columns:repeat(auto-fit,minmax(170px,1fr));' },
        [h('dt', {}, 'Account No.'), h('dd', {}, r.account_no || '—')],
        [h('dt', {}, 'Contact No.'), h('dd', {}, r.phone || '—')],
        [h('dt', {}, 'Opening Balance'), h('dd', {}, `${moneyFmt(r.opening)} ${r.opening_type}`)],
        [h('dt', {}, 'Credit Limit'), h('dd', {}, `₹${moneyFmt(r.credit_limit)}`)],
        [h('dt', {}, 'Outstanding'), h('dd', {}, `${moneyFmt(Math.abs(r.outstanding))} ${r.outstanding >= 0 ? 'Dr' : 'Cr'}`)],
        [h('dt', {}, 'Created By'), h('dd', {}, `${r.created_by_name || 'Legacy'}${r.created_at ? ` · ${r.created_at}` : ''}`)],
        ...(r.approval_remarks ? [[h('dt', {}, 'Remarks'), h('dd', {}, r.approval_remarks)]] : []),
      ),
      h('div', { class: 'card-actions', style: 'flex-wrap:wrap;' },
        r.approval_status !== 'Active' && r.approval_status !== 'Blocked'
          ? h('button', { class: 'btn small primary', type: 'button', onclick: () => act(r, 'approve') },
              r.approval_status === 'Pending Approval' || r.approval_status === 'Changes Requested' ? 'Approve & Activate' : 'Set Active')
          : null,
        r.approval_status !== 'Inactive' ? h('button', { class: 'btn small', type: 'button', onclick: () => act(r, 'inactive') }, 'Set Inactive') : null,
        r.approval_status === 'Blocked'
          ? h('button', { class: 'btn small primary', type: 'button', onclick: () => act(r, 'unblock') }, 'Unblock')
          : h('button', { class: 'btn small danger-ghost', type: 'button', onclick: () => act(r, 'block') }, 'Block'),
        r.approval_status !== 'Changes Requested' ? h('button', { class: 'btn small', type: 'button', onclick: () => act(r, 'request_changes') }, 'Request Changes') : null,
        r.approval_status !== 'Rejected' ? h('button', { class: 'btn small danger-ghost', type: 'button', onclick: () => act(r, 'reject') }, 'Reject') : null,
        h('button', { class: 'btn small', type: 'button', onclick: () => showHistory(r) }, 'History'),
      ),
    )));
  };

  search.addEventListener('input', draw);
  draw();
  const pendingCount = countOf('Pending Approval');
  root.replaceChildren(
    pageHead('Ledger Approvals', `${pendingCount} pending approval · ${all.length} total non-system ledgers across all companies.`,
      csvBtn(() => downloadCsv('Ledger_Approvals.csv',
        ['Unique ID', 'Ledger Name', 'Account No', 'Company', 'Company Code', 'Phone', 'Opening', 'Dr/Cr', 'Credit Limit', 'Outstanding', 'Created By', 'Created At', 'Status', 'Remarks'],
        all.map((r) => [r.unique_ledger_code, r.name, r.account_no, r.company_name, r.company_code, r.phone, r.opening, r.opening_type, r.credit_limit, r.outstanding, r.created_by_name, r.created_at, r.approval_status, r.approval_remarks])))),
    filterBar,
    h('div', { class: 'toolbar' }, search),
    listWrap,
  );
}

// ---------------------------------------------------------------- stock adjustment approval
interface AdminStockAdj {
  id: number;
  request_code: string;
  company_id: number;
  company_name: string;
  company_code: string;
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
  status: 'Pending' | 'Approved' | 'Rejected';
  requested_by_name: string;
  mr_name?: string;
  requested_at: string;
  action_by_name: string;
  action_at: string | null;
  action_remarks: string;
}

let stockAdjFilter = 'Pending';

async function stockAdjustView(root: HTMLElement) {
  root.replaceChildren(pageHead('Stock Adjustment Approval', 'Review, approve, or reject stock modification requests submitted by users across all companies.'), loading());
  const all = await api<AdminStockAdj[]>('/admin/stock-adjustments?status=ALL');

  const STATUSES = ['ALL', 'Pending', 'Approved', 'Rejected'] as const;
  const qtyFmt = (n: number | null | undefined) => (n == null ? '—' : String(Math.round(Number(n) * 1000) / 1000));
  const signedFmt = (n: number) => (n > 0 ? `+${qtyFmt(n)}` : qtyFmt(n));
  const badgeStyle = (st: string) => {
    if (st === 'Approved') return 'background:#dcfce7;color:#166534;border:1px solid #86efac;';
    if (st === 'Rejected') return 'background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;';
    return 'background:#fef9c3;color:#854d0e;border:1px solid #fde047;';
  };

  const search = h('input', { type: 'search', class: 'search', placeholder: 'Search request ID, product name, SKU, company, requested by, remarks...' }) as HTMLInputElement;
  const listWrap = h('div', { class: 'cards', style: 'grid-template-columns:1fr;' });

  const act = async (r: AdminStockAdj, action: 'approve' | 'reject') => {
    if (action === 'reject') {
      await formModal(
        `Reject Stock Request — ${r.request_code}`,
        [{ name: 'remarks', label: 'Rejection Reason', required: true, placeholder: 'Enter clear rejection reason (visible to requesting user)...' }],
        'Reject Request',
        async (v) => {
          await api(`/admin/stock-adjustments/${r.company_id}/${r.id}`, 'POST', { action: 'reject', remarks: v.remarks });
          toast(`Request ${r.request_code} rejected — stock unchanged`);
          render();
        },
      );
      return;
    }
    const projected = Math.round((Number(r.current_stock) + Number(r.adj_qty)) * 1000) / 1000;
    const msg = `Apply ${signedFmt(r.adj_qty)} ${r.unit || 'PCS'} to "${r.item_name}" (${r.company_name})?\nLive Stock: ${qtyFmt(r.current_stock)} → New Stock: ${qtyFmt(projected)}`;
    const ok = await confirmModal(`Approve ${r.request_code}`, msg, 'Approve & Update Stock', false);
    if (!ok) return;
    try {
      const res = await api<{ applied_final_stock: number }>(`/admin/stock-adjustments/${r.company_id}/${r.id}`, 'POST', { action: 'approve', remarks: '' });
      toast(`Approved ${r.request_code} — stock updated to ${qtyFmt(res.applied_final_stock)}`);
      render();
    } catch (e) { fail(e); }
  };

  const countOf = (st: string) => (st === 'ALL' ? all.length : all.filter((x) => x.status === st).length);
  const filterBar = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;' },
    STATUSES.map((st) => h('button', {
      type: 'button',
      class: `btn small${stockAdjFilter === st ? ' primary' : ''}`,
      onclick: () => { stockAdjFilter = st; draw(); },
    }, `${st} (${countOf(st)})`)),
  );

  const draw = () => {
    [...filterBar.children].forEach((b, idx) => {
      const st = STATUSES[idx];
      b.className = `btn small${stockAdjFilter === st ? ' primary' : ''}`;
    });
    const q = search.value.trim().toLowerCase();
    const rows = all.filter((r) => {
      if (stockAdjFilter !== 'ALL' && r.status !== stockAdjFilter) return false;
      if (!q) return true;
      return `${r.request_code} ${r.item_name} ${r.item_code} ${r.company_name} ${r.company_code} ${r.requested_by_name} ${r.mr_name ?? ''} ${r.remarks} ${r.action_remarks}`
        .toLowerCase().includes(q);
    });

    if (!rows.length) {
      listWrap.replaceChildren(h('div', { class: 'empty' }, 'No stock adjustment requests match this filter.'));
      return;
    }

    listWrap.replaceChildren(...rows.map((r) => {
      const liveFinal = Math.round((Number(r.current_stock) + Number(r.adj_qty)) * 1000) / 1000;
      return h('article', { class: 'card' },
        h('div', { class: 'card-top', style: 'flex-wrap:wrap;gap:8px;' },
          h('div', {},
            h('h3', {}, `${r.item_name}${r.pack ? ` (${r.pack})` : ''}`),
            h('small', { class: 'muted' }, `${r.company_name} (Code: ${r.company_code}) · SKU/Code: ${r.item_code || '—'}`)),
          h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;' },
            h('span', { class: 'badge' }, r.request_code),
            h('span', { class: 'badge', style: r.adj_type === 'Increase' ? 'background:#dcfce7;color:#166534;border:1px solid #86efac;' : 'background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;' }, `${r.adj_type} ${signedFmt(r.adj_qty)}`),
            h('span', { class: 'badge', style: badgeStyle(r.status) }, r.status))),
        h('dl', { class: 'meta', style: 'grid-template-columns:repeat(auto-fit,minmax(170px,1fr));' },
          [h('dt', {}, 'Request ID'), h('dd', {}, r.request_code)],
          [h('dt', {}, 'Product Code / SKU'), h('dd', {}, r.item_code || '—')],
          [h('dt', {}, 'Current Available Stock'), h('dd', {}, `${qtyFmt(r.current_stock)} ${r.unit || ''}`)],
          [h('dt', {}, 'Adjustment Type'), h('dd', {}, r.adj_type)],
          [h('dt', {}, 'Adjustment Quantity'), h('dd', { style: `font-weight:700;color:${r.adj_qty >= 0 ? '#166534' : '#991b1b'};` }, signedFmt(r.adj_qty))],
          [h('dt', {}, 'Proposed Final Stock'), h('dd', {}, `${qtyFmt(r.requested_final_stock)}${r.status === 'Pending' && liveFinal !== r.requested_final_stock ? ` (Live: ${qtyFmt(liveFinal)})` : ''}`)],
          [h('dt', {}, 'Stock at Request'), h('dd', {}, qtyFmt(r.old_stock))],
          ...(r.status === 'Approved' ? [[h('dt', {}, 'Applied Final Stock'), h('dd', { style: 'font-weight:700;' }, `${qtyFmt(r.applied_before_stock)} → ${qtyFmt(r.applied_final_stock)}`)]] : []),
          [h('dt', {}, 'Requested By'), h('dd', {}, r.requested_by_name || '—')],
          [h('dt', {}, 'M.R.'), h('dd', {}, r.mr_name || '—')],
          [h('dt', {}, 'Request Date & Time'), h('dd', {}, r.requested_at || '—')],
          [h('dt', {}, 'Remarks / Reason'), h('dd', {}, r.remarks || '—')],
          ...(r.action_by_name ? [[h('dt', {}, r.status === 'Rejected' ? 'Rejected By / Reason' : 'Approved By'), h('dd', {}, `${r.action_by_name}${r.action_at ? ` · ${r.action_at}` : ''}${r.action_remarks ? ` — ${r.action_remarks}` : ''}`)]] : []),
        ),
        r.status === 'Pending'
          ? h('div', { class: 'card-actions', style: 'flex-wrap:wrap;' },
              h('button', { class: 'btn small primary', type: 'button', onclick: () => act(r, 'approve') }, 'Approve'),
              h('button', { class: 'btn small danger-ghost', type: 'button', onclick: () => act(r, 'reject') }, 'Reject'))
          : null,
      );
    }));
  };

  search.addEventListener('input', draw);
  draw();
  const pendingCount = countOf('Pending');
  root.replaceChildren(
    pageHead('Stock Adjustment Approval', `${pendingCount} pending approval · ${all.length} total stock adjustment requests across all companies.`,
      csvBtn(() => downloadCsv('Stock_Adjustment_Approvals.csv',
        ['Request ID', 'Company', 'Company Code', 'Product', 'Code/SKU', 'Current Stock', 'Old Stock', 'Type', 'Adjustment Qty', 'Proposed Final', 'Applied Final', 'Requested By', 'M.R.', 'Requested At', 'Remarks', 'Status', 'Action By', 'Action At', 'Action Remarks'],
        all.map((r) => [r.request_code, r.company_name, r.company_code, r.item_name, r.item_code, qtyFmt(r.current_stock), qtyFmt(r.old_stock), r.adj_type, signedFmt(r.adj_qty), qtyFmt(r.requested_final_stock), qtyFmt(r.applied_final_stock), r.requested_by_name, r.mr_name || '', r.requested_at, r.remarks, r.status, r.action_by_name, r.action_at || '', r.action_remarks])))),
    filterBar,
    h('div', { class: 'toolbar' }, search),
    listWrap,
  );
}

// ---------------------------------------------------------------- users
async function usersView(root: HTMLElement) {
  root.replaceChildren(pageHead('Users', 'Who can sign in, platform access (Web / APK) and permissions.'), loading());
  const [users, roles, companies] = await Promise.all([api<User[]>('/users'), api<Role[]>('/roles'), api<Company[]>('/companies')]);
  const roleOptions = roles.map((r) => ({ value: String(r.id), label: r.is_super ? `${r.name} (full access)` : r.name }));
  const defaultRole = String((roles.find((r) => r.name === 'ADMIN') ?? roles.find((r) => !r.is_super) ?? roles[0])?.id ?? '');

  const coName = (id: number) => companies.find((c) => c.id === id)?.name ?? 'Deleted company';

  function userModal(userToEdit?: User) {
    const isEdit = !!userToEdit;
    const title = isEdit ? `Edit Permissions & Role: ${userToEdit.name}` : 'New User';
    const err = h('div', { class: 'form-err', role: 'alert' });

    const nameInput = h('input', {
      id: 'u-name',
      name: 'name',
      type: 'text',
      value: userToEdit ? userToEdit.name : '',
      placeholder: 'e.g. RAHUL or OPERATOR1',
      class: 'upper',
      disabled: isEdit,
    });

    const passInput = h('input', {
      id: 'u-pass',
      name: 'password',
      type: 'password',
      placeholder: 'Password (min 4 characters)',
      autocomplete: 'new-password',
    });

    const confirmInput = h('input', {
      id: 'u-confirm',
      name: 'confirm',
      type: 'password',
      placeholder: 'Confirm password',
      autocomplete: 'new-password',
    });

    const roleSelect = h('select', { id: 'u-role', name: 'role_id' },
      roleOptions.map((o) => h('option', { value: o.value, selected: String(userToEdit?.role_id ?? defaultRole) === o.value }, o.label))
    );

    const curAccess = userToEdit?.access_type || 'BOTH';
    const accessSelect = h('select', { id: 'u-access', name: 'access_type' },
      [
        { value: 'BOTH', label: 'Both Web & Mobile App (APK)' },
        { value: 'APP', label: 'Mobile App (APK) Only' },
        { value: 'WEB', label: 'Web ERP Only' },
      ].map((o) => h('option', { value: o.value, selected: curAccess === o.value }, o.label))
    );

    // App Permissions checkboxes
    const existingApp = userToEdit?.app_perms || {
      sale: true,
      purchase: true,
      receipt: true,
      payment: true,
      contra: true,
      ledger: true,
      edit: true,
      delete: false,
    };

    const checks: Record<string, HTMLInputElement> = {
      sale: h('input', { type: 'checkbox', checked: existingApp.sale !== false }),
      purchase: h('input', { type: 'checkbox', checked: existingApp.purchase !== false }),
      receipt: h('input', { type: 'checkbox', checked: existingApp.receipt !== false }),
      payment: h('input', { type: 'checkbox', checked: existingApp.payment !== false }),
      contra: h('input', { type: 'checkbox', checked: existingApp.contra !== false }),
      ledger: h('input', { type: 'checkbox', checked: existingApp.ledger !== false }),
      edit: h('input', { type: 'checkbox', checked: existingApp.edit !== false }),
      delete: h('input', { type: 'checkbox', checked: !!existingApp.delete }),
    };

    const apkBox = h('div', { class: 'apk-box' },
      h('div', { class: 'apk-title' },
        h('span', {}, 'Mobile App (APK) Permissions'),
        h('small', { class: 'muted' }, 'Tick allowed menus in APK')
      ),
      h('div', { class: 'apk-grid' },
        h('label', { class: 'apk-check' }, checks.sale, h('span', {}, 'Sale')),
        h('label', { class: 'apk-check' }, checks.purchase, h('span', {}, 'Purchase')),
        h('label', { class: 'apk-check' }, checks.receipt, h('span', {}, 'Receipt')),
        h('label', { class: 'apk-check' }, checks.payment, h('span', {}, 'Payment')),
        h('label', { class: 'apk-check' }, checks.contra, h('span', {}, 'Contra')),
        h('label', { class: 'apk-check' }, checks.ledger, h('span', {}, 'Ledger')),
        h('label', { class: 'apk-check', style: 'color: #0284c7; font-weight: 600;' }, checks.edit, h('span', {}, 'Allow Edit in APK')),
        h('label', { class: 'apk-check', style: 'color: #dc2626; font-weight: 600;' }, checks.delete, h('span', {}, 'Allow Delete in APK'))
      )
    );

    // Company Access: ALL | SINGLE | MULTI
    const initialCoMode: 'ALL' | 'SINGLE' | 'MULTI' =
      !userToEdit?.company_ids || userToEdit.company_ids.length === 0
        ? 'ALL'
        : userToEdit.company_ids.length === 1
        ? 'SINGLE'
        : 'MULTI';

    const coModeSelect = h('select', { id: 'u-co-mode' },
      h('option', { value: 'ALL', selected: initialCoMode === 'ALL' }, 'All Companies (Full Access)'),
      h('option', { value: 'SINGLE', selected: initialCoMode === 'SINGLE' }, 'Single Company Only (Locked to 1 company)'),
      h('option', { value: 'MULTI', selected: initialCoMode === 'MULTI' }, 'Multiple Companies (Can switch between selected)')
    ) as HTMLSelectElement;

    // Single Company dropdown
    const singleCoSelect = h('select', { id: 'u-single-co' },
      h('option', { value: '' }, '-- Select Company --'),
      companies.map((c) => h('option', {
        value: String(c.id),
        selected: userToEdit?.company_ids?.length === 1 && userToEdit.company_ids[0] === c.id
      }, c.name))
    ) as HTMLSelectElement;

    const singleBox = h('div', { style: 'margin-top: 8px;' },
      h('label', { class: 'field', for: 'u-single-co', style: 'margin: 0;' },
        h('span', { class: 'field-label' }, 'Allowed Company', h('b', { class: 'req' }, ' *')),
        singleCoSelect,
        h('small', {}, 'User is locked to this company only on Web and APK (cannot switch).')
      )
    );

    // Multiple Companies checkboxes
    const allowed = new Set(userToEdit?.company_ids ?? []);
    const coChecks = companies.map((c) => ({
      id: c.id,
      el: h('input', { type: 'checkbox', checked: allowed.has(c.id) }) as HTMLInputElement,
      name: c.name
    }));

    const selectAllBtn = h('button', { type: 'button', class: 'btn sm', style: 'padding: 2px 8px; font-size: 11px;' }, 'Select All');
    selectAllBtn.onclick = () => { coChecks.forEach((c) => { c.el.checked = true; }); };
    const clearAllBtn = h('button', { type: 'button', class: 'btn sm', style: 'padding: 2px 8px; font-size: 11px;' }, 'Clear All');
    clearAllBtn.onclick = () => { coChecks.forEach((c) => { c.el.checked = false; }); };

    const multiBox = h('div', { style: 'margin-top: 8px;' },
      h('div', { style: 'display: flex; gap: 8px; margin-bottom: 6px;' }, selectAllBtn, clearAllBtn),
      h('div', { class: 'apk-grid' }, coChecks.map((c) => h('label', { class: 'apk-check' }, c.el, h('span', {}, c.name)))),
      h('small', { class: 'muted', style: 'display: block; margin-top: 4px;' }, 'User can switch between these selected companies on Web (F1) and APK.')
    );

    const allNotice = h('div', { style: 'margin-top: 8px; color: #059669; font-size: 13px; font-weight: 500; padding: 4px 0;' },
      'User can open and switch between all current and future companies.'
    );

    const coContainer = h('div', {});

    const updateCoMode = () => {
      coContainer.replaceChildren();
      if (coModeSelect.value === 'ALL') {
        coContainer.append(allNotice);
      } else if (coModeSelect.value === 'SINGLE') {
        coContainer.append(singleBox);
      } else {
        coContainer.append(multiBox);
      }
    };
    coModeSelect.addEventListener('change', updateCoMode);
    updateCoMode();

    const coBox = h('div', { class: 'apk-box' },
      h('div', { class: 'apk-title' },
        h('span', {}, 'Company Permission & Access'),
        h('small', { class: 'muted' }, 'Web & Mobile APK')
      ),
      h('label', { class: 'field', for: 'u-co-mode', style: 'margin: 0;' },
        h('span', { class: 'field-label' }, 'Permission Mode'),
        coModeSelect
      ),
      coContainer
    );

    const sharedModeSelect = h('select', { id: 'u-shared-mode' },
      h('option', { value: 'DEFAULT', selected: userToEdit?.shared_ledger_mode !== 'CUSTOM' }, 'Use Company Default (Shared Ledgers)'),
      h('option', { value: 'CUSTOM', selected: userToEdit?.shared_ledger_mode === 'CUSTOM' }, 'Custom for this User (Select Companies)'),
    ) as HTMLSelectElement;
    const sharedSet = new Set(userToEdit?.shared_ledger_company_ids ?? []);
    const sharedChecks = companies.map((c) => ({
      id: c.id,
      el: h('input', { type: 'checkbox', checked: sharedSet.has(c.id) }) as HTMLInputElement,
      name: c.company_code ? `${c.name} (${c.company_code})` : c.name,
    }));
    const sharedCustomBox = h('div', { style: 'margin-top:8px;' },
      h('div', { class: 'apk-grid' }, sharedChecks.map((c) => h('label', { class: 'apk-check' }, c.el, h('span', {}, c.name)))),
      h('small', { class: 'muted', style: 'display:block;margin-top:4px;' }, 'This user will see View-Only ledgers from selected companies in Ctrl+L (plus their open company).'),
    );
    const updateSharedMode = () => {
      sharedCustomBox.hidden = sharedModeSelect.value !== 'CUSTOM';
    };
    sharedModeSelect.addEventListener('change', updateSharedMode);
    updateSharedMode();
    const sharedBox = h('div', { class: 'apk-box' },
      h('div', { class: 'apk-title' },
        h('span', {}, 'Cross-Company View-Only Ledgers (Ctrl+L)'),
        h('small', { class: 'muted' }, 'All Companies')
      ),
      h('label', { class: 'field', for: 'u-shared-mode', style: 'margin:0;' },
        h('span', { class: 'field-label' }, 'Ledger Visibility'),
        sharedModeSelect
      ),
      sharedCustomBox
    );

    const updateApkVis = () => {
      apkBox.hidden = accessSelect.value === 'WEB';
    };
    accessSelect.addEventListener('change', updateApkVis);
    updateApkVis();

    const formKids: (Node | null)[] = [
      h('label', { class: 'field', for: 'u-name' },
        h('span', { class: 'field-label' }, 'User Id', h('b', { class: 'req' }, ' *')),
        nameInput,
        isEdit ? null : h('small', {}, 'Username used to sign in, e.g. RAHUL')
      ),
    ];

    if (!isEdit) {
      formKids.push(
        h('label', { class: 'field', for: 'u-pass' },
          h('span', { class: 'field-label' }, 'Password', h('b', { class: 'req' }, ' *')),
          passInput
        ),
        h('label', { class: 'field', for: 'u-confirm' },
          h('span', { class: 'field-label' }, 'Confirm Password', h('b', { class: 'req' }, ' *')),
          confirmInput
        )
      );
    }

    formKids.push(
      h('label', { class: 'field', for: 'u-access' },
        h('span', { class: 'field-label' }, 'Platform Access', h('b', { class: 'req' }, ' *')),
        accessSelect,
        h('small', {}, 'Select whether this user can sign in to Web, Mobile App (APK), or Both')
      ),
      h('label', { class: 'field', for: 'u-role' },
        h('span', { class: 'field-label' }, 'Web Role'),
        roleSelect,
        h('small', {}, 'Role used for Web ERP menu permissions')
      ),
      apkBox,
      coBox,
      sharedBox,
      err
    );

    const form = h('form', { class: 'form', novalidate: true }, formKids.filter(Boolean) as Node[]);
    const saveBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => save() }, isEdit ? 'Save Changes' : 'Create User');
    const m = openModal(title, form, [
      h('button', { class: 'btn', type: 'button', onclick: () => m.close() }, 'Cancel'),
      saveBtn,
    ]);

    async function save() {
      err.textContent = '';
      const name = nameInput.value.trim().toUpperCase();
      if (!name) { err.textContent = 'User Id is required'; nameInput.focus(); return; }

      let pass = '';
      if (!isEdit) {
        pass = passInput.value;
        if (!pass || pass.length < 4) { err.textContent = 'Password must be at least 4 characters'; passInput.focus(); return; }
        if (pass !== confirmInput.value) { err.textContent = 'Passwords do not match'; confirmInput.focus(); return; }
      }

      const appPermsData = {
        sale: checks.sale.checked,
        purchase: checks.purchase.checked,
        receipt: checks.receipt.checked,
        payment: checks.payment.checked,
        contra: checks.contra.checked,
        ledger: checks.ledger.checked,
        edit: checks.edit.checked,
        delete: checks.delete.checked,
      };

      let finalCompanyIds: number[] = [];
      if (coModeSelect.value === 'SINGLE') {
        const selId = Number(singleCoSelect.value);
        if (!selId) {
          err.textContent = 'Please select 1 company for Single Company mode';
          singleCoSelect.focus();
          return;
        }
        finalCompanyIds = [selId];
      } else if (coModeSelect.value === 'MULTI') {
        finalCompanyIds = coChecks.filter((c) => c.el.checked).map((c) => c.id);
        if (finalCompanyIds.length === 0) {
          err.textContent = 'Please select at least 1 company for Multiple Companies mode';
          return;
        }
      } else {
        // ALL companies
        finalCompanyIds = [];
      }

      const sharedMode = sharedModeSelect.value === 'CUSTOM' ? 'CUSTOM' : 'DEFAULT';
      const sharedCoIds = sharedMode === 'CUSTOM' ? sharedChecks.filter((c) => c.el.checked).map((c) => c.id) : [];

      saveBtn.disabled = true;
      try {
        if (isEdit) {
          await api(`/users/${userToEdit!.id}`, 'PUT', {
            role_id: Number(roleSelect.value),
            access_type: accessSelect.value,
            app_perms: appPermsData,
            company_ids: finalCompanyIds,
            shared_ledger_mode: sharedMode,
            shared_ledger_company_ids: sharedCoIds,
          });
          toast(`Permissions updated for ${userToEdit!.name}`);
        } else {
          await api('/users', 'POST', {
            name,
            password: pass,
            role_id: Number(roleSelect.value),
            access_type: accessSelect.value,
            app_perms: appPermsData,
            company_ids: finalCompanyIds,
            shared_ledger_mode: sharedMode,
            shared_ledger_company_ids: sharedCoIds,
          });
          toast(`User ${name} created successfully`);
        }
        m.close();
        render();
      } catch (e) {
        err.textContent = (e as Error).message;
      } finally {
        saveBtn.disabled = false;
      }
    }
  }

  const resetPassword = (u: User) => formModal(`Reset password: ${u.name}`, passwordFields(), 'Reset password', async (v) => {
    checkPasswords(v);
    await api(`/users/${u.id}/password`, 'PUT', { password: v.password });
    toast(`Password for ${u.name} reset`);
  });

  const remove = async (u: User) => {
    if (!(await confirmModal('Delete user', `Delete user ${u.name}? They will no longer be able to sign in.`, 'Delete'))) return;
    try { await api(`/users/${u.id}`, 'DELETE'); toast(`${u.name} deleted`); render(); } catch (e) { fail(e); }
  };

  const supers = users.filter((u) => u.is_super).length;
  const rows = users.map((u) => {
    const self = u.id === me!.id;
    const accessType = u.access_type || 'BOTH';

    let accessBadge = h('span', { class: 'badge both' }, 'Web & App');
    if (accessType === 'APP') accessBadge = h('span', { class: 'badge app' }, 'App Only');
    else if (accessType === 'WEB') accessBadge = h('span', { class: 'badge web' }, 'Web Only');

    const pills: Node[] = [];
    if (accessType !== 'WEB') {
      const ap = u.app_perms || { sale: true, purchase: true, receipt: true, payment: true, contra: true, ledger: true, delete: false };
      if (ap.sale !== false) pills.push(h('span', { class: 'pill' }, 'Sale'));
      if (ap.purchase !== false) pills.push(h('span', { class: 'pill' }, 'Purc'));
      if (ap.receipt !== false) pills.push(h('span', { class: 'pill' }, 'Rcpt'));
      if (ap.payment !== false) pills.push(h('span', { class: 'pill' }, 'Pay'));
      if (ap.contra !== false) pills.push(h('span', { class: 'pill' }, 'Contra'));
      if (ap.ledger !== false) pills.push(h('span', { class: 'pill' }, 'Ledger'));
      if (ap.edit !== false) pills.push(h('span', { class: 'pill edit-on' }, 'Edit Allowed'));
      else pills.push(h('span', { class: 'pill edit-off' }, 'No Edit'));
      if (ap.delete) pills.push(h('span', { class: 'pill del-on' }, 'Del Allowed'));
      else pills.push(h('span', { class: 'pill del-off' }, 'No Delete'));
    }
    if (!u.is_super) {
      if (u.company_ids?.length === 1) {
        const cName = coName(u.company_ids[0]);
        pills.push(h('span', { class: 'pill co-single' }, `Single Co: ${cName}`));
      } else if (u.company_ids && u.company_ids.length > 1) {
        const cNames = u.company_ids.map(coName).join(', ');
        pills.push(h('span', { class: 'pill co-multi' }, `Multi Co (${u.company_ids.length}): ${cNames}`));
      } else {
        pills.push(h('span', { class: 'pill co-all' }, 'All Companies'));
      }
    }

    return h('li', { class: 'user-row' },
      h('span', { class: `avatar${u.is_super ? ' gold' : ''}` }, u.name.slice(0, 2)),
      h('div', { class: 'user-info' },
        h('div', { style: 'display: flex; align-items: center; gap: 8px;' },
          h('strong', {}, u.name, self ? h('span', { class: 'you' }, 'you') : null),
          accessBadge,
          h('span', { class: `badge${u.is_super ? ' gold' : ''}` }, u.role ?? 'NO ROLE')
        ),
        pills.length ? h('div', { class: 'pill-list' }, pills) : null
      ),
      h('div', { class: 'row-actions' },
        h('button', { class: 'btn small primary-ghost', type: 'button', onclick: () => userModal(u) }, 'Permissions & Access'),
        h('button', { class: 'btn small', type: 'button', onclick: () => resetPassword(u) }, 'Password'),
        h('button', { class: 'btn small danger-ghost', type: 'button', disabled: self, title: self ? 'You cannot delete yourself' : undefined, onclick: () => remove(u) }, 'Delete')
      )
    );
  });

  root.replaceChildren(
    pageHead('Users', `${users.length} user${users.length === 1 ? '' : 's'} · ${supers} SuperAdmin${supers === 1 ? '' : 's'}`, headActions(
      csvBtn(() => downloadCsv('Users.csv', ['ID', 'User Name', 'Role', 'SuperAdmin', 'Access Type', 'Companies'],
        users.map((u) => [
          u.id, u.name, u.role ?? '', u.is_super ? 'Yes' : 'No', u.access_type || 'BOTH',
          u.is_super || !u.company_ids?.length ? 'All Companies' : u.company_ids.map(coName).join('; '),
        ]))),
      addBtn('New user', () => userModal()),
    )),
    h('ul', { class: 'user-list' }, rows));
}

// ---------------------------------------------------------------- roles & permissions
async function rolesView(root: HTMLElement) {
  root.replaceChildren(pageHead('Roles & Permissions', 'Tick exactly which pages and features each role gets.'), loading());
  const roles = await api<Role[]>('/roles');
  if (!roles.some((r) => r.id === roleSel)) { roleSel = (roles.find((r) => !r.is_super) ?? roles[0])?.id; dirty = false; }
  if (!dirty) draft = new Set(roles.find((r) => r.id === roleSel)?.perms ?? []);

  const listEl = h('div', { class: 'role-list', role: 'tablist', 'aria-label': 'Roles' });
  const editor = h('section', { class: 'role-editor' });

  const select = async (id: number) => {
    if (id === roleSel) return;
    if (dirty && !(await confirmModal('Unsaved changes', 'You have unsaved permission changes. Discard them?', 'Discard'))) return;
    roleSel = id;
    dirty = false;
    draft = new Set(roles.find((r) => r.id === id)?.perms ?? []);
    drawList();
    drawEditor();
  };

  const drawList = () => listEl.replaceChildren(...roles.map((r) => h('button', {
    class: `role-item${r.id === roleSel ? ' active' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(r.id === roleSel), onclick: () => select(r.id),
  },
    h('strong', {}, r.name, r.is_super ? h('span', { class: 'badge gold' }, 'FULL') : null),
    h('small', {}, r.is_super ? 'Every permission · locked' : `${r.perms.filter((k) => GRANTABLE.has(k)).length} of ${GRANTABLE.size} permissions`, ` · ${r.users} user${r.users === 1 ? '' : 's'}`))));

  const save = async (name?: string) => {
    const r = roles.find((x) => x.id === roleSel)!;
    await api(`/roles/${r.id}`, 'PUT', { name: name ?? r.name, perms: [...draft] });
    dirty = false;
    toast(`Role ${name ?? r.name} saved`);
    render();
  };

  const newRole = (copyOf?: Role) => formModal(copyOf ? `Copy ${copyOf.name}` : 'New role', [
    { name: 'name', label: 'Role name', required: true, upper: true, placeholder: 'e.g. ACCOUNTANT', value: copyOf ? `${copyOf.name} COPY` : '' },
    ...(copyOf ? [] : [{
      name: 'from', label: 'Start with permissions of', type: 'select' as const, value: '',
      options: [
        { value: '', label: 'Nothing ticked' }, { value: 'all', label: 'Everything ticked' },
        ...roles.filter((r) => !r.is_super).map((r) => ({ value: String(r.id), label: r.name })),
      ],
    }]),
  ], copyOf ? 'Create copy' : 'Create role', async (v) => {
    const perms = copyOf ? [...draft] : v.from === 'all' ? [...GRANTABLE] : roles.find((r) => r.id === Number(v.from))?.perms ?? [];
    const r = await api<{ id: number }>('/roles', 'POST', { name: v.name.toUpperCase(), perms });
    roleSel = r.id;
    dirty = false;
    toast(`Role ${v.name.toUpperCase()} created`);
    render();
  });

  const drawEditor = () => {
    const r = roles.find((x) => x.id === roleSel);
    if (!r) { editor.replaceChildren(h('div', { class: 'empty' }, 'No roles yet')); return; }
    const locked = !!r.is_super;
    const has = (k: string) => locked || draft.has(k);

    const saveBtn = h('button', { class: 'btn primary', type: 'button', disabled: !dirty || locked, onclick: () => save().catch(fail) }, 'Save changes');
    const count = h('span', { class: 'muted' });
    const setPerm = (k: string, on: boolean) => { if (on) draft.add(k); else draft.delete(k); dirty = true; };

    // One checkbox per menu item / special power, and a tri-state box per (sub)menu.
    const boxes = new Map<string, HTMLInputElement>();     // item key → its checkbox
    const rowEl = new Map<string, HTMLElement>();          // item key → its row
    const groupEl = new Map<string, HTMLDetailsElement>(); // (sub)menu key → its section
    const groups: { box: HTMLInputElement; countEl: HTMLElement; keys: string[] }[] = [];
    const visible = (keys: string[]) => keys.filter((k) => !rowEl.get(k)!.hidden);
    const setMany = (keys: string[], on: boolean) => {
      for (const k of keys) { setPerm(k, on); boxes.get(k)!.checked = on; }
      sync();
    };

    const itemRow = (key: string, label: string, built: boolean, title?: string) => {
      const box = h('input', {
        type: 'checkbox', checked: has(key), disabled: locked,
        onchange: (e: Event) => { setPerm(key, (e.target as HTMLInputElement).checked); sync(); },
      });
      boxes.set(key, box);
      const row = h('label', { class: 'perm', title }, box, h('span', {}, label), built ? null : h('span', { class: 'tag' }, 'not built yet'));
      rowEl.set(key, row);
      return row;
    };
    const section = (key: string, label: string, keys: string[], kids: Node[], cls: string, open = false) => {
      const box = h('input', {
        type: 'checkbox', disabled: locked, 'aria-label': `All of ${label}`,
        onchange: (e: Event) => setMany(visible(keys), (e.target as HTMLInputElement).checked),
      });
      const countEl = h('span', { class: 'count' });
      groups.push({ box, countEl, keys });
      const el = h('details', { class: cls, open },
        h('summary', {}, box, h('span', { class: 'menu-label' }, label), countEl),
        h('div', { class: 'menu-kids' }, kids));
      groupEl.set(key, el);
      return el;
    };
    const keysUnder = (n: MenuNode): string[] => (n.children ? n.children.flatMap(keysUnder) : [n.key]);
    const nodeEl = (n: MenuNode, depth: number): HTMLElement => n.children
      ? section(n.key, n.label, keysUnder(n), n.children.map((c) => nodeEl(c, depth + 1)), depth ? 'menu-sub' : 'menu-group')
      : itemRow(n.key, n.label, n.built, n.path.join(' › '));

    const specialEl = section('special', 'Special Powers', SPECIAL.map((p) => p.key),
      SPECIAL.map((p) => itemRow(p.key, p.label, true)), 'menu-group special', true);
    const tree = MENU_TREE.map((n) => nodeEl(n, 0));

    const total = GRANTABLE.size;
    const sync = () => {
      saveBtn.disabled = !dirty || locked;
      const n = [...draft].filter((k) => GRANTABLE.has(k)).length;
      count.textContent = locked ? `All ${total} permissions` : `${n} of ${total} ticked${dirty ? ' · unsaved' : ''}`;
      for (const g of groups) {
        const on = g.keys.filter(has).length;
        g.box.checked = on === g.keys.length;
        g.box.indeterminate = on > 0 && on < g.keys.length;
        g.countEl.textContent = `${on}/${g.keys.length}`;
      }
    };

    // Search + "only working screens": hide rows that don't match, and menus left empty.
    const search = h('input', { type: 'search', class: 'search', placeholder: 'Search menu items, e.g. sale bill', 'aria-label': 'Search menu items' });
    const onlyBuilt = h('input', { type: 'checkbox', id: 'only-built' });
    const noMatch = h('div', { class: 'empty', hidden: true }, 'No menu item matches your search');
    const applyFilter = () => {
      const q = search.value.trim().toLowerCase();
      const builtOnly = onlyBuilt.checked;
      const walk = (n: MenuNode): boolean => {
        if (!n.children) {
          const ok = (!builtOnly || n.built) && (!q || n.path.join(' ').toLowerCase().includes(q));
          rowEl.get(n.key)!.hidden = !ok;
          return ok;
        }
        const any = n.children.map(walk).some(Boolean);   // map first so every child is updated
        const el = groupEl.get(n.key)!;
        el.hidden = !any;
        if (q) el.open = any;
        return any;
      };
      const shown = MENU_TREE.map(walk).filter(Boolean).length;
      for (const p of SPECIAL) rowEl.get(p.key)!.hidden = !!q && !p.label.toLowerCase().includes(q);
      specialEl.hidden = visible(SPECIAL.map((p) => p.key)).length === 0;
      noMatch.hidden = shown > 0 || !specialEl.hidden;
    };
    search.addEventListener('input', applyFilter);
    onlyBuilt.addEventListener('change', applyFilter);
    const allDetails = () => [specialEl, ...groupEl.values()];
    const toolbar = h('div', { class: 'perm-toolbar' },
      search,
      h('label', { class: 'check-inline', for: 'only-built' }, onlyBuilt, h('span', {}, 'Only working screens')),
      h('div', { class: 'perm-tools' },
        h('button', { class: 'btn small', type: 'button', onclick: () => allDetails().forEach((d) => { d.open = true; }) }, 'Expand all'),
        h('button', { class: 'btn small', type: 'button', onclick: () => allDetails().forEach((d) => { d.open = d === specialEl; }) }, 'Collapse all'),
        h('button', { class: 'btn small', type: 'button', disabled: locked, onclick: () => setMany(visible([...boxes.keys()]), true) }, 'Tick all'),
        h('button', { class: 'btn small', type: 'button', disabled: locked, onclick: () => setMany(visible([...boxes.keys()]), false) }, 'Untick all')));

    editor.replaceChildren(
      h('div', { class: 'editor-head' },
        h('div', {}, h('h2', {}, r.name), count),
        h('div', { class: 'editor-actions' },
          h('button', {
            class: 'btn small', type: 'button', disabled: locked, onclick: () => formModal(`Rename ${r.name}`, [
              { name: 'name', label: 'Role name', required: true, upper: true, value: r.name },
            ], 'Rename', (v) => save(v.name.toUpperCase())),
          }, 'Rename'),
          h('button', { class: 'btn small', type: 'button', disabled: locked, onclick: () => newRole(r) }, 'Copy'),
          h('button', {
            class: 'btn small danger-ghost', type: 'button', disabled: locked, onclick: async () => {
              if (!(await confirmModal('Delete role', `Delete role ${r.name}?${r.users ? ` ${r.users} user(s) still have it, so move them to another role first.` : ''}`, 'Delete'))) return;
              try { await api(`/roles/${r.id}`, 'DELETE'); dirty = false; roleSel = undefined; toast(`Role ${r.name} deleted`); render(); } catch (e) { fail(e); }
            },
          }, 'Delete'),
          saveBtn)),
      ...(locked ? [h('div', { class: 'notice' }, 'SUPERADMIN always has every page and feature, and is the only role that can manage companies, users and roles. It cannot be changed or deleted.')] : []),
      h('p', { class: 'muted perm-hint' }, 'Each item is one menu entry in Flow Ledger. Unticked items are hidden from that role\'s menus, and the server blocks them too. Items marked "not built yet" can be set now and will apply once those screens exist.'),
      toolbar,
      h('div', { class: 'perm-tree' }, specialEl, tree, noMatch));
    sync();
  };

  drawList();
  drawEditor();
  root.replaceChildren(
    pageHead('Roles & Permissions', 'Tick exactly which pages and features each role gets.', headActions(
      csvBtn(() => {
        const flatPerms: { group: string; label: string; key: string }[] = [
          ...SPECIAL.map((p) => ({ group: 'Special Powers', label: p.label, key: p.key })),
        ];
        const walk = (n: MenuNode) => {
          if (n.children) n.children.forEach(walk);
          else flatPerms.push({ group: n.path[0] || 'Menu', label: n.path.join(' › '), key: n.key });
        };
        MENU_TREE.forEach(walk);
        const csvRows: (string | number)[][] = [];
        for (const r of roles) {
          const set = new Set(r.perms ?? []);
          for (const p of flatPerms) {
            csvRows.push([r.name, r.users, r.is_super ? 'Yes' : 'No', p.group, p.label, p.key, r.is_super || set.has(p.key) ? 'Allowed' : 'Denied']);
          }
        }
        downloadCsv('Roles_Permissions.csv', ['Role', 'Users', 'SuperAdmin', 'Group', 'Permission', 'Key', 'Access'], csvRows);
      }),
      addBtn('New role', () => newRole()),
    )),
    h('div', { class: 'roles-layout' }, listEl, editor));
}

// ---------------------------------------------------------------- start
window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });
// Close the account menu on any click outside it.
document.addEventListener('click', (e) => {
  const menu = document.querySelector<HTMLDetailsElement>('.user-menu');
  if (menu && !menu.contains(e.target as Node)) menu.open = false;
});
render();
// A saved sign-in may belong to a server that restarted (sessions live in memory).
if (me) api<Me>('/me').then((r) => { if (!r.is_super) { toast(`${r.name} is no longer a SUPERADMIN`, 'err'); signOut(); } }).catch(() => undefined);
