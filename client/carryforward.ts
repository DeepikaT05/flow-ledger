// CARRY FORWARD BALANCES — Financial Year Opening/Closing & Carry Forward Management
import { api, esc, h, toast, confirmBox, openWin } from './ui.ts';
import { margBar } from './margui.ts';
import { isSuper } from './session.ts';

interface YearInfo {
  id: number; code: string; fy_start: string; fy_end: string;
  backup_upto: string | null; freez_upto: string | null;
  is_earliest: boolean; carried_count: number;
}
interface CarryLog {
  id: number; from_year_id: number; to_year_id: number;
  from_code: string; from_start: string; from_end: string;
  to_code: string; to_start: string; to_end: string;
  ledgers_count: number; mode: string;
  performed_by_name: string; performed_at: string; notes: string;
}
interface CarryInfo { years: YearInfo[]; active_year_id: number | null; logs: CarryLog[] }

const dmy = (d?: string | null) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : '');

export async function carryForwardScreen() {
  const w = openWin('CARRY FORWARD BALANCES', 'full', '');
  w.el.classList.add('marg');
  w.setFoot('<span><b>Esc</b> Close</span>');
  const box = h('div', { style: 'display:flex;flex-direction:column;height:100%;background:#f2f7ee;font-family:Tahoma,Arial,sans-serif;' });
  box.append(margBar('FINANCIAL YEAR & CARRY FORWARD BALANCES'));
  const body = h('div', { style: 'padding:14px 20px;overflow:auto;flex:1;display:flex;flex-direction:column;gap:14px;' });
  box.append(body);
  w.body.append(box);

  const load = async () => {
    const info = await api<CarryInfo>('/years/carry-forward-info');
    const years = info.years;
    const canEdit = isSuper();

    body.innerHTML = `
      <div style="background:#fff;border:1px solid #cbd5e1;border-radius:4px;padding:12px 14px;">
        <div style="font-weight:800;color:#0f172a;margin-bottom:8px;font-size:13px;">FINANCIAL YEARS</div>
        <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
          <thead>
            <tr style="background:#e2e8f0;color:#0f172a;text-align:left;">
              <th style="padding:6px 8px;">Code</th>
              <th style="padding:6px 8px;">Period</th>
              <th style="padding:6px 8px;">Opening Source</th>
              <th style="padding:6px 8px;">Carried Ledgers</th>
              <th style="padding:6px 8px;text-align:right;">Action</th>
            </tr>
          </thead>
          <tbody>
            ${years.map((y, idx) => {
              const prev = idx > 0 ? years[idx - 1] : null;
              const isAct = y.id === info.active_year_id;
              return `<tr style="border-bottom:1px solid #e2e8f0;${isAct ? 'background:#f0fdf4;font-weight:700;' : ''}">
                <td style="padding:6px 8px;">${esc(y.code)} ${isAct ? '<span style="background:#166534;color:#fff;font-size:10px;padding:1px 5px;border-radius:3px;">ACTIVE</span>' : ''}</td>
                <td style="padding:6px 8px;">${dmy(y.fy_start)} to ${dmy(y.fy_end)}</td>
                <td style="padding:6px 8px;">${y.is_earliest ? 'Initial Ledger Opening' : `Carried from ${esc(prev?.code || '')} (${prev ? `${prev.fy_start.slice(0, 4)}-${prev.fy_end.slice(0, 4)}` : ''})`}</td>
                <td style="padding:6px 8px;">${y.is_earliest ? '—' : y.carried_count}</td>
                <td style="padding:6px 8px;text-align:right;">
                  ${prev && canEdit ? `<button type="button" class="btn sm cf-run" data-from="${prev.id}" data-to="${y.id}" data-label="${esc(prev.code)} → ${esc(y.code)}" style="background:#0f766e;color:#fff;border:none;padding:4px 10px;border-radius:3px;cursor:pointer;font-weight:700;">Recalculate / Carry Forward</button>` : '<span style="color:#64748b;font-size:11px;">—</span>'}
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
      <div style="background:#fff;border:1px solid #cbd5e1;border-radius:4px;padding:12px 14px;">
        <div style="font-weight:800;color:#0f172a;margin-bottom:8px;font-size:13px;">CARRY FORWARD HISTORY</div>
        ${info.logs.length ? `
          <table style="width:100%;border-collapse:collapse;font-size:12px;">
            <thead>
              <tr style="background:#e2e8f0;color:#0f172a;text-align:left;">
                <th style="padding:5px 8px;">Date &amp; Time</th>
                <th style="padding:5px 8px;">From → To</th>
                <th style="padding:5px 8px;">Mode</th>
                <th style="padding:5px 8px;">Ledgers</th>
                <th style="padding:5px 8px;">By</th>
                <th style="padding:5px 8px;">Notes</th>
              </tr>
            </thead>
            <tbody>
              ${info.logs.map((l) => `<tr style="border-bottom:1px solid #f1f5f9;">
                <td style="padding:5px 8px;">${esc(l.performed_at)}</td>
                <td style="padding:5px 8px;"><b>${esc(l.from_code)}</b> (${l.from_start.slice(0, 4)}-${l.from_end.slice(0, 4)}) → <b>${esc(l.to_code)}</b> (${l.to_start.slice(0, 4)}-${l.to_end.slice(0, 4)})</td>
                <td style="padding:5px 8px;">${esc(l.mode)}</td>
                <td style="padding:5px 8px;">${l.ledgers_count}</td>
                <td style="padding:5px 8px;">${esc(l.performed_by_name)}</td>
                <td style="padding:5px 8px;">${esc(l.notes)}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        ` : '<div style="color:#64748b;font-size:12px;">No carry forward operations recorded yet. Create a new financial year (E) to carry forward automatically.</div>'}
      </div>`;

    body.querySelectorAll<HTMLButtonElement>('.cf-run').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const fromId = Number(btn.dataset.from);
        const toId = Number(btn.dataset.to);
        const lbl = btn.dataset.label || '';
        if (!(await confirmBox(`Recalculate and carry forward closing balances (${lbl})? Existing new-year transactions will not be modified.`, false))) return;
        try {
          const r = await api<{ ledgers_count: number }>('/years/carry-forward', {
            method: 'POST',
            body: { from_year_id: fromId, to_year_id: toId, notes: `Manual recalculation (${lbl})` },
          });
          toast(`Carried forward opening balances for ${r.ledgers_count} ledgers`);
          load();
        } catch (e) { toast((e as Error).message, true); }
      });
    });
  };

  w.onKey = (_e, k) => { if (k === 'Escape') { w.close(); return true; } return false; };
  await load();
}
