/**
 * German Finanzamt-compatible CSV utilities.
 * - Semicolon separator
 * - Comma decimal separator for EUR amounts
 * - UTF-8 with BOM for Excel compatibility
 */

import { saveFileBytes } from "$lib/platform";
import { encodeCp1252 } from "./datev-csv";

const BOM = "\uFEFF";

export function formatDeCurrency(n: number): string {
  return n.toFixed(2).replace(".", ",");
}

export function buildCsvString(
  headers: string[],
  rows: string[][],
  metaRows?: string[][],
): string {
  const lines: string[] = [];
  if (metaRows) {
    for (const row of metaRows) {
      lines.push(row.join(";"));
    }
    lines.push("");
  }
  lines.push(headers.join(";"));
  for (const row of rows) {
    lines.push(row.join(";"));
  }
  return BOM + lines.join("\r\n") + "\r\n";
}

export async function saveCsvFile(
  csvString: string,
  defaultFileName: string,
): Promise<boolean> {
  const saved = await saveFileBytes(
    defaultFileName,
    new TextEncoder().encode(csvString),
    {
      title: "CSV exportieren",
      mimeType: "text/csv;charset=utf-8",
      filters: [{ name: "CSV", extensions: ["csv"] }],
    },
  );
  return saved !== null;
}

export async function savePdfFile(
  pdfBytes: Uint8Array,
  defaultFileName: string,
): Promise<boolean> {
  const saved = await saveFileBytes(defaultFileName, pdfBytes, {
    title: "PDF exportieren",
    mimeType: "application/pdf",
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  return saved !== null;
}

/** DATEV-Format requires ANSI (Windows-1252) without BOM — not UTF-8. */
export async function saveDatevFile(
  csvString: string,
  defaultFileName: string,
): Promise<boolean> {
  const saved = await saveFileBytes(defaultFileName, encodeCp1252(csvString), {
    title: "DATEV-Export speichern",
    mimeType: "text/csv;charset=windows-1252",
    filters: [{ name: "CSV", extensions: ["csv"] }],
  });
  return saved !== null;
}

/** Save the DATEV ZIP archive (EXTF CSV + Steuerberater companion PDF). */
export async function saveDatevZipFile(
  zipBytes: Uint8Array,
  defaultFileName: string,
): Promise<boolean> {
  const saved = await saveFileBytes(defaultFileName, zipBytes, {
    title: "DATEV-Export speichern",
    mimeType: "application/zip",
    filters: [{ name: "ZIP", extensions: ["zip"] }],
  });
  return saved !== null;
}
