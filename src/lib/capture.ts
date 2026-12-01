// Booking a receipt as an incoming invoice: the row plus its file. Shared by the
// add form, the bulk capture and the inbox folder (inbox.svelte.ts).

import { invoke } from "@tauri-apps/api/core";
import { cloud } from "./cloud";
import { createCompany, listCompanies } from "./db/companies";
import { createCustomer } from "./db/customers";
import { createIncomingInvoice, uploadReceipt } from "./db/incoming-invoices";
import { getS3Settings } from "./db/settings";
import type { Customer } from "./db/types";
import { writeBinaryFile } from "./fs";
import { createLogger } from "./logger";
import { uploadFile } from "./s3/client";

const log = createLogger("capture");

export type InvoiceForm = {
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  netAmount: string;
  taxAmount: string;
  notes: string;
};

export const initialForm = (): InvoiceForm => ({
  supplierName: "",
  invoiceNumber: "",
  invoiceDate: new Date().toISOString().slice(0, 10),
  netAmount: "",
  taxAmount: "0",
  notes: "",
});

export async function ensureCompanyId(): Promise<number> {
  const companies = await listCompanies();
  if (companies.length > 0) return companies[0].id;

  return createCompany({
    name: "Standardfirma",
    legal_name: null,
    street: null,
    postal_code: null,
    city: null,
    country_code: "DE",
    tax_number: null,
    vat_id: null,
    bank_account_holder: null,
    bank_iban: null,
    bank_bic: null,
    bank_name: null,
  });
}

// Resolve a freehand issuer name to a supplier_id: reuse an existing
// supplier (case-insensitive match) or create a new one on the fly.
export async function resolveSupplierId(
  companyId: number,
  rawName: string,
  suppliers: Customer[],
): Promise<number | null> {
  const name = rawName.trim();
  if (!name) return null;
  const existing = suppliers.find(
    (s) => s.name.toLowerCase() === name.toLowerCase(),
  );
  if (existing) return existing.id;
  return createCustomer({
    company_id: companyId,
    customer_number: null,
    name,
    contact_name: null,
    email: null,
    phone: null,
    street: null,
    postal_code: null,
    city: null,
    country_code: "DE",
    vat_id: null,
    website: null,
    type: "lieferant",
  });
}

// DAT-5.b: helper to land a PDF on disk under <appdata>/incoming_invoices/
// when S3 is unavailable. Mirrors the path layout used by the DAT-5.a
// backfill (`<appdata>/incoming_invoices/<basename>`) so all on-disk
// supplier PDFs share one directory under the user's backup boundary.
async function writeLocalAttachment(file: File): Promise<string> {
  const appDataDir = await invoke<string>("get_app_data_dir");
  const sep = appDataDir.endsWith("/") || appDataDir.endsWith("\\") ? "" : "/";
  // Disambiguate by timestamp so two uploads with the same filename
  // (e.g. "rechnung.pdf" from two suppliers) don't clobber each other.
  const stamp = Date.now();
  const safeName = file.name.replace(/[\\/]/g, "_");
  const path = `${appDataDir}${sep}incoming_invoices/${stamp}-${safeName}`;
  await writeBinaryFile(path, new Uint8Array(await file.arrayBuffer()));
  return path;
}

/** `attachError`: what went wrong storing the file; `attached`: whether the row has it anyway (local fallback after an S3 failure). */
export type Stored = { id: number; attached: boolean; attachError?: unknown };

/**
 * Creates the row from `f` and attaches `file` (S3, local disk or, in cloud
 * mode, the server's bucket). An attach failure is returned, not thrown; the
 * row stays.
 */
export async function storeInvoice(
  companyId: number,
  f: InvoiceForm,
  file: File | undefined,
  suppliers: Customer[],
): Promise<Stored> {
  const net = parseFloat(f.netAmount);
  const tax = parseFloat(f.taxAmount) || 0;

  let fileName: string | null = null;
  let fileType: string | null = null;
  let s3Key: string | null = null;
  // DAT-5.b: no-S3 uploads (or S3 fall-throughs on failure) land at
  // `local_path` instead of the legacy `file_data` BLOB.
  let localPath: string | null = null;
  let attachError: unknown;

  // Cloud: the receipt goes to the server's bucket after the row exists (below).
  if (!cloud() && file) {
    fileName = file.name;
    fileType = file.type;

    const s3Config = await getS3Settings();
    if (s3Config.enabled) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        s3Key = await uploadFile(s3Config, "eingehende-rechnungen", file.name, bytes, file.type || "application/octet-stream");
      } catch (err) {
        attachError = err;
        try {
          localPath = await writeLocalAttachment(file);
        } catch (diskErr) {
          log.warn("Local attachment write failed after S3 failure", diskErr);
        }
      }
    } else {
      try {
        localPath = await writeLocalAttachment(file);
      } catch (err) {
        attachError = err;
      }
    }
  }

  // DAT-1.d: convert float inputs to integer cents at the DB boundary.
  // `gross_cents` is derived inside `createIncomingInvoice`.
  const id = await createIncomingInvoice({
    company_id: companyId,
    supplier_id: await resolveSupplierId(companyId, f.supplierName, suppliers),
    invoice_number: f.invoiceNumber.trim() || null,
    invoice_date: f.invoiceDate,
    net_cents: Math.round(net * 100),
    tax_cents: Math.round(tax * 100),
    status: "offen",
    file_name: fileName,
    file_type: fileType,
    s3_key: s3Key,
    local_path: localPath,
    notes: f.notes.trim() || null,
  });

  let attached = !!(s3Key || localPath);
  if (cloud() && file) {
    try {
      await uploadReceipt(id, file);
      attached = true;
    } catch (err) {
      attachError = err;
    }
  }
  return { id, attached, attachError };
}
