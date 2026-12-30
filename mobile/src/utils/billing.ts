import { Item } from '../types';
import { r2 } from './format';

/**
 * Automatic round off to the whole rupee; base = bill value before the Cash Discount. It never swallows
 * the discount: where rounding would bring the bill back to its old amount, the discount comes off in full.
 * Same rule as the desktop's Sale window.
 */
export function autoRoundOff(base: number, cd: number): number {
  const sub = r2(base - cd), whole = Math.round(base);
  if (cd > 0 && Math.round(sub) >= whole) return r2(whole - base);
  return r2(Math.round(sub) - sub);
}

/** Rate for a party billed at Rate A / B; without one, the rate given (batch or item sale rate). */
export function partyRate(it: Item, type: string, fallback: number): number {
  if (type !== 'A' && type !== 'B') return fallback;
  let det: { rate_b?: number } = {};
  try { det = JSON.parse(it.details || '{}'); } catch { /* no details */ }
  const a = Number(it.rate_a || it.sale_rate || 0), b = Number(it.rate_b || det.rate_b || 0);
  return type === 'B' && b > 0 ? b : a;
}
