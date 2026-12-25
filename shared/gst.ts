// Pure GST state normalisation & LOCAL (CGST+SGST) / CENTRAL (IGST) resolution.
// Used by both the web client (client/companyform.ts, client/sale.ts) and the server (server/index.ts).

export const STATE_CODES: [string, string][] = [
  ['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'], ['05', 'Uttarakhand'],
  ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'],
  ['11', 'Sikkim'], ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'], ['16', 'Tripura'],
  ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'], ['20', 'Jharkhand'], ['21', 'Orissa'], ['22', 'Chhattisgarh'],
  ['23', 'Madhya Pradesh'], ['24', 'Gujarat'], ['25', 'Daman and Diu'], ['26', 'Dadra and Nagar Haveli'], ['27', 'Maharashtra'],
  ['28', ''], ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'], ['32', 'Kerala'], ['33', 'Tamil Nadu'], ['34', 'Puducherry'],
  ['35', 'Andaman and Nicobar Islands'], ['36', 'Telangana'], ['37', 'Andhra Pradesh'], ['38', 'Ladakh'],
];

const STATE_ALIAS: Record<string, string> = {
  CG: 'CHHATTISGARH', 'C.G.': 'CHHATTISGARH', 'C.G': 'CHHATTISGARH',
  MP: 'MADHYA PRADESH', 'M.P.': 'MADHYA PRADESH', 'M.P': 'MADHYA PRADESH',
  UP: 'UTTAR PRADESH', 'U.P.': 'UTTAR PRADESH', 'U.P': 'UTTAR PRADESH',
  MH: 'MAHARASHTRA', ODISHA: 'ORISSA', DL: 'DELHI',
  'J&K': 'JAMMU AND KASHMIR', JK: 'JAMMU AND KASHMIR',
  UTTARANCHAL: 'UTTARAKHAND', PONDICHERRY: 'PUDUCHERRY',
};

const codeOfState = (name: string) =>
  STATE_CODES.find(([, n]) => n && n.toLowerCase() === name.toLowerCase())?.[0] ?? '';

const stateOfGstin = (gstin: unknown): string => {
  const m = String(gstin ?? '').trim().match(/^(\d{2})/);
  if (!m) return '';
  return STATE_CODES.find(([c, n]) => n && c === m[1])?.[1]?.toUpperCase() ?? '';
};

export const stateLabel = (name: string): string => {
  const clean = String(name ?? '').trim();
  if (!clean) return '';
  const stripped = clean.replace(/^\d{1,2}\s*[-:]\s*/, '').trim();
  const c = codeOfState(stripped) || clean.match(/^(\d{1,2})(?:\s*[-:]|$)/)?.[1]?.padStart(2, '0') || '';
  if (c) {
    const matched = STATE_CODES.find(([code, n]) => n && code === c)?.[1] ?? stripped;
    return `${c}-${matched.toUpperCase()}`;
  }
  return clean.toUpperCase();
};

/** Normalises "22-CHHATTISGARH", "Chhattisgarh", "22", "C.G." → canonical uppercase state name. */
export function normalizeState(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const codeMatch = raw.match(/^(\d{1,2})(?:\s*[-:\s]|$)/);
  if (codeMatch) {
    const hit = STATE_CODES.find(([c, n]) => n && Number(c) === Number(codeMatch[1]));
    if (hit?.[1]) return hit[1].toUpperCase();
  }
  const clean = raw.replace(/^\d{1,2}\s*[-:]\s*/, '').replace(/\s+/g, ' ').trim().toUpperCase();
  const mapped = STATE_ALIAS[clean] ?? clean;
  const hit = STATE_CODES.find(([, n]) => n && n.toUpperCase() === mapped);
  return hit?.[1] ? hit[1].toUpperCase() : mapped;
}

/** True when party state is blank or represents the same GST state as the company. */
export function isSameState(partyState: unknown, companyState: unknown): boolean {
  const p = normalizeState(partyState);
  const c = normalizeState(companyState);
  if (!p || !c) return true;
  return p === c;
}

/** Resolves LOCAL (CGST+SGST) vs CENTRAL (IGST) using ledger GST Heading and normalised state/GSTIN comparison. */
export function resolveBillType(
  party: { state?: string | null; details?: string | null; gstin?: string | null } | null | undefined,
  company: { state?: string | null; gstin?: string | null } | null | undefined,
): 'LOCAL' | 'CENTRAL' {
  let det: Record<string, unknown> = {};
  try { det = JSON.parse(String(party?.details || '{}')) || {}; } catch { /* ignore */ }
  const heading = String(det.gst_heading ?? '').trim().toLowerCase();
  if (heading === 'central' || heading === 'import' || heading === 'interstate') return 'CENTRAL';
  const pState = normalizeState(party?.state || det.state) || stateOfGstin(party?.gstin || det.gstin);
  const cState = normalizeState(company?.state) || stateOfGstin(company?.gstin);
  if (!pState || !cState) return 'LOCAL';
  return pState === cState ? 'LOCAL' : 'CENTRAL';
}
