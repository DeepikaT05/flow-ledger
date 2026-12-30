import { api, openWin, GridList, confirmBox, toast, money, fmtDate, pick, reloadOnClose } from './ui.ts';
import { addExportToWin, exportGridCsv } from './export.ts';
import { canAction, canDelete, NO_DELETE } from './session.ts';

export const V_TITLE: Record<string, string> = {
  RECEIPT: 'Receipt', PAYMENT: 'Payment', CONTRA: 'Contra', JOURNAL: 'Journal', DEBIT_NOTE: 'Debit Note', CREDIT_NOTE: 'Credit Note',
};
// Marg: inside voucher entry F2..F7 switch voucher type.
const SWITCH: Record<string, string> = { F2: 'PAYMENT', F3: 'RECEIPT', F4: 'JOURNAL', F5: 'DEBIT_NOTE', F6: 'CREDIT_NOTE', F7: 'CONTRA' };

/** Alt+V: choose voucher type. */
export async function voucherMenu() {
  const rows = Object.entries(V_TITLE).map(([id, name]) => ({ id, name, key: Object.entries(SWITCH).find(([, v]) => v === id)![0] }))
    .filter((r) => canAction(`voucher.new:${r.id}`));   // only the voucher types this role may enter
  const r = await pick({ title: 'Voucher Entry (Alt+V)', rows, key: (x) => x.name, cols: [{ title: 'Voucher', get: (x) => x.name }, { title: 'Key', get: (x) => x.key }] });
  if (r) (await import('./receipt.ts')).receiptEntry(r.id as any);
}

/** Modify a saved voucher: MARG's VOUCHER MODIFICATION, the same screen it was entered on. */
export async function voucherEntry(type: string, voucherId: number) {
  await (await import('./receipt.ts')).receiptEntry(type as any, voucherId);
}

export async function voucherList(type: string) {
  const w = openWin(`${V_TITLE[type]} Book / Modify`, 'full', '<span><b>Enter / F3</b> Modify</span><span><b>F2</b> New</span><span><b>Alt+X</b> Export CSV</span><span><b>Del</b> Delete</span><span><b>Esc</b> Close</span>');
  w.body.style.height = '100%';
  const g = new GridList<any>(w.body, [
    { title: 'Date', get: (r) => fmtDate(r.date) }, { title: 'No.', get: (r) => r.no },
    { title: 'Ledgers', get: (r) => r.ledgers }, { title: 'Narration', get: (r) => r.narration },
    { title: 'Amount', get: (r) => r.amount, money: true },
  ], (r) => `${r.no} ${r.ledgers} ${r.narration}`);
  g.footerRow = (rows) => `<tr class="total"><td colspan="4">Total (${rows.length})</td><td class="n">${money(rows.reduce((s, r) => s + r.amount, 0))}</td></tr>`;
  const exportCsv = () => exportGridCsv(
    `${(V_TITLE[type] ?? type).replace(/[^a-zA-Z0-9_-]/g, '_')}_Book.csv`,
    g.cols,
    g.view,
    ['Total', `${g.view.length}`, '', '', g.view.reduce((s, r) => s + Number(r.amount || 0), 0).toFixed(2)],
  );
  addExportToWin(w, { onCsv: exportCsv });
  const load = async () => g.setRows(await api(`/vouchers?type=${type}`), true);
  await load();
  g.focus();
  w.onKey = (_e, k) => {
    if (g.nav(k)) return true;
    if (k === 'Alt+X') { exportCsv(); return true; }
    const cur = g.current;
    if ((k === 'Enter' || k === 'F3') && cur) { voucherEntry(cur.type, cur.id).then(() => reloadOnClose(load)); return true; }
    if (k === 'F2') { import('./receipt.ts').then((m) => m.receiptEntry(type as any)).then(() => reloadOnClose(load)); return true; }
    if (k === 'Delete' && cur) {
      if (!canDelete()) { toast(NO_DELETE, true); return true; }
      confirmBox(`Delete ${V_TITLE[cur.type] ?? V_TITLE[type]} ${cur.no} ?`, false).then(async (y) => {
        if (!y) return;
        try { await api(`/vouchers/${cur.id}`, { method: 'DELETE' }); toast('Deleted'); load(); } catch (err) { toast((err as Error).message, true); }
      });
      return true;
    }
    return false;
  };
}
