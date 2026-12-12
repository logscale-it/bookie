import { join } from "@tauri-apps/api/path";
import { api } from "./cloud";
import { createZipArchive, type ZipEntryInput } from "./csv/datev-zip";
import { downloadReceipt } from "./db/incoming-invoices";
import { writeBinaryFile } from "./fs";
import { saveFileBytes } from "./platform";

type Row = Record<string, unknown>;
type Export = Row & {
  incoming_invoices: (Row & {
    id: number;
    file_name: string | null;
    receipt_url?: string;
  })[];
};

const safeReceiptName = (id: number, fileName: string | null) => {
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) {
    throw new Error("Ungültige Beleg-ID im Export");
  }
  const base = String(fileName || "beleg")
    .replace(/[\\/:*?"<>|\0]/g, "_")
    .replace(/\.\.+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120) || "beleg";
  return `beleg-${id}-${base}`;
};

/**
 * Saves the active cloud company's data (GET /api/export, JSON) and every
 * receipt into `dir`; returns the number of receipts. Works without an active
 * subscription: a cancelled company is deleted after 90 days
 * (clankbook-server src/purge.ts) and this is how its data leaves.
 */
export async function saveCloudExport(dir: string): Promise<number> {
  const data = await api<Export>("/api/export");
  const incoming = [];
  for (const { receipt_url, ...r } of data.incoming_invoices) {
    if (!receipt_url) {
      incoming.push(r);
      continue;
    }
    const res = await fetch(receipt_url);
    if (!res.ok) throw new Error(`Beleg ${r.id}: HTTP ${res.status}`);
    const file = safeReceiptName(r.id, r.file_name);
    await writeBinaryFile(
      await join(dir, file),
      new Uint8Array(await res.arrayBuffer()),
    );
    incoming.push({ ...r, receipt_file: file }); // the link expires, the file name stays
  }
  await writeBinaryFile(
    await join(dir, "clankbook-export.json"),
    new TextEncoder().encode(
      JSON.stringify({ ...data, incoming_invoices: incoming }, null, 2),
    ),
  );
  return incoming.filter((r) => "receipt_file" in r).length;
}

/**
 * Web Mode equivalent: downloads the full cloud export (JSON + all receipt
 * attachments) as a single PKZIP archive via the browser download API.
 */
export async function saveCloudExportWeb(): Promise<number> {
  const data = await api<Export>("/api/export");
  const incoming = [];
  const entries: ZipEntryInput[] = [];
  for (const { receipt_url, ...r } of data.incoming_invoices) {
    if (!receipt_url && !r.s3_key) {
      incoming.push(r);
      continue;
    }
    const bytes = await downloadReceipt(r.id);
    const file = safeReceiptName(r.id, r.file_name);
    entries.push({ name: file, data: bytes });
    incoming.push({ ...r, receipt_file: file });
  }
  entries.unshift({
    name: "clankbook-export.json",
    data: new TextEncoder().encode(
      JSON.stringify({ ...data, incoming_invoices: incoming }, null, 2),
    ),
  });
  const stamp = new Date().toISOString().slice(0, 10);
  const zipBytes = createZipArchive(entries);
  await saveFileBytes(`clankbook-export-${stamp}.zip`, zipBytes, {
    mimeType: "application/zip",
    filters: [{ name: "ZIP", extensions: ["zip"] }],
  });
  return incoming.filter((r) => "receipt_file" in r).length;
}
