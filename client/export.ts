// Central export utilities for Excel (CSV formatted with UTF-8 BOM) and PDF/Print
import { h, toast, type Win, type Col } from './ui.ts';
import { token } from './session.ts';

/**
 * Download tabular data as an Excel-compatible CSV file with UTF-8 BOM.
 * Excel, Google Sheets, LibreOffice, and mobile apps open this seamlessly.
 */
export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]): void {
  const sanitize = (v: unknown) => {
    if (v == null) return '""';
    const s = String(v).replace(/"/g, '""');
    return `"${s}"`;
  };

  const lines = [
    headers.map(sanitize).join(','),
    ...rows.map((row) => row.map(sanitize).join(',')),
  ];

  // Prepend UTF-8 BOM so Excel opens Hindi, special characters, and numbers without encoding problems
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

export interface ExportBtnOpts {
  onExcel?: () => void;
  onCsv?: () => void;
  onPdf?: () => void;
}

/**
 * Creates Export CSV (and optional PDF) action icon buttons.
 */
export function createExportButtons(opts: ExportBtnOpts): HTMLElement {
  const container = h('div', { class: 'export-btn-group' });
  const csvHandler = opts.onCsv ?? opts.onExcel;

  // SVG Icons
  const csvSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="vertical-align:-1px;margin-right:3px"><path d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>`;
  const pdfSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="vertical-align:-1px;margin-right:3px"><path d="M20 2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-8.5 7.5c0 .83-.67 1.5-1.5 1.5H9v2H7.5V7H10c.83 0 1.5.67 1.5 1.5v1zm5 2c0 .83-.67 1.5-1.5 1.5h-2.5V7H15c.83 0 1.5.67 1.5 1.5v3zm4-3H19v1h1.5V11H19v2h-1.5V7h3v1.5zM9 9.5h1v-1H9v1zm4.5 1.5h1v-2.5h-1V11zM4 6H2v14c0 1.1.9 2 2 2h14v-2H4V6z"/></svg>`;

  container.innerHTML = `
    ${csvHandler ? `<button type="button" class="btn-export-excel" title="Export CSV [Alt+X]" tabindex="-1">${csvSvg}<span>Export CSV</span></button>` : ''}
    ${opts.onPdf ? `<button type="button" class="btn-export-pdf" title="Save as PDF / Print [Alt+P]" tabindex="-1">${pdfSvg}<span>PDF</span></button>` : ''}
  `;

  if (csvHandler) {
    container.querySelector('.btn-export-excel')?.addEventListener('click', (e) => {
      e.stopPropagation();
      csvHandler();
    });
  }

  if (opts.onPdf) {
    container.querySelector('.btn-export-pdf')?.addEventListener('click', (e) => {
      e.stopPropagation();
      opts.onPdf!();
    });
  }

  return container;
}

/**
 * Injects Export CSV and optional PDF buttons into the right side of a Marg header bar (.marg-bar).
 */
export function addExportToMargBar(bar: HTMLElement, opts: ExportBtnOpts): void {
  const right = bar.querySelector('.marg-bar-right');
  if (!right) return;
  const btns = createExportButtons(opts);
  // Insert before the clock so it looks balanced and prominent
  const clockEl = right.querySelector('.clock');
  if (clockEl) {
    right.insertBefore(btns, clockEl);
  } else {
    right.prepend(btns);
  }
}

/**
 * Injects Export CSV (and optional PDF) buttons into an openWin() title bar (.win-title).
 */
export function addExportToWin(w: Win, opts: ExportBtnOpts): void {
  const titleEl = w.el.querySelector('.win-title');
  if (!titleEl) return;
  titleEl.querySelector('.export-btn-group')?.remove();
  const btns = createExportButtons(opts);
  const closeBtn = titleEl.querySelector('.win-close-btn');
  if (closeBtn) titleEl.insertBefore(btns, closeBtn);
  else titleEl.append(btns);
}

/**
 * Exports any GridList's visible rows using its column definitions.
 */
export function exportGridCsv<T>(
  filename: string,
  cols: Col<T>[],
  rows: T[],
  extraRow?: (string | number | null | undefined)[],
): void {
  const headers = cols.map((c) => c.title);
  const data: (string | number | null | undefined)[][] = rows.map((r) =>
    cols.map((c) => {
      const val = c.get(r);
      return val == null ? '' : String(val);
    }),
  );
  if (extraRow) data.push(extraRow);
  downloadCsv(filename, headers, data);
}

/** Downloads a file produced by the server (e.g. the company data ZIP), sending the login token. */
export async function downloadFromServer(path: string, fallbackName: string): Promise<void> {
  toast('Preparing download… please wait');
  const res = await fetch(`/api${path}`, { headers: token() ? { Authorization: `Bearer ${token()}` } : {} });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    toast(err.error ?? `Download failed (${res.status})`, true);
    return;
  }
  const cd = res.headers.get('Content-Disposition') ?? '';
  const name = /filename="?([^"]+)"?/.exec(cd)?.[1] ?? fallbackName;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`Downloaded: ${name}`);
}
