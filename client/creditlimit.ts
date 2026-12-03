// Credit-limit status, shared by every screen that shows a party (ledger list,
// sale/receipt party popups, Modify Ledger customer status).
//   used < 50% of limit        → GREEN  (safe)
//   50% – 100% of limit        → YELLOW (warning)
//   above 100% / Stop Billing  → RED    (blocked: no more credit)
// The limit is set in Ledger → F3 (Modify) → Other Detail.

export type CreditLevel = 'none' | 'green' | 'yellow' | 'red';

export interface CreditStatus { level: CreditLevel; pct: number; limit: number; used: number; stop: boolean }

type PartyLike = { credit_limit?: number | null; balance?: number | null; details?: string | null };

function parseDet(d?: string | null): Record<string, string> {
  if (!d) return {};
  try { return JSON.parse(d) || {}; } catch { return {}; }
}

/** extra = amount about to be added to the party's Dr balance (e.g. the bill being entered). */
export function creditStatus(p: PartyLike | null | undefined, extra = 0): CreditStatus {
  const limit = Number(p?.credit_limit) || 0;
  const used = Math.max(0, (Number(p?.balance) || 0) + extra);
  const stop = parseDet(p?.details).stop_billing === 'Yes';
  if (stop) return { level: 'red', pct: limit > 0 ? (used / limit) * 100 : 0, limit, used, stop };
  if (limit <= 0) return { level: 'none', pct: 0, limit, used, stop };
  const pct = (used / limit) * 100;
  const level: CreditLevel = pct < 50 ? 'green' : pct <= 100 ? 'yellow' : 'red';
  return { level, pct, limit, used, stop };
}

/** Small coloured dot for list rows ('' when no limit is set). */
export function creditDot(s: CreditStatus): string {
  if (s.level === 'none') return '';
  const t = s.stop ? 'Stop Billing' : `Credit used ${s.pct.toFixed(0)}% of limit`;
  return `<span class="cl-dot cl-${s.level}" title="${t}"></span>`;
}

/** Coloured badge with % used, for detail panels. */
export function creditBadge(s: CreditStatus): string {
  if (s.level === 'none') return '';
  const txt = s.stop ? 'STOP BILLING' : `${s.pct.toFixed(0)}%${s.level === 'red' ? ' BLOCKED' : ''}`;
  return `<span class="cl-badge cl-${s.level}">${txt}</span>`;
}
