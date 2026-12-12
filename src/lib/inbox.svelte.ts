// Eingangsordner (inbox folder): the user drops receipts into a folder they picked.
// While the app is open, each file is read (an e-invoice directly, anything else by
// the AI the bulk capture uses), booked as an open incoming invoice flagged for
// review, and filed into a subfolder so no pass sees it again:
//
//   verarbeitet/  booked      doppelt/  already booked      fehler/  not readable or not storable
//
// The folder is a setting of this machine (localStorage, like the AI config), kept per
// company: a receipt must never land in the books of whichever company is active.

import { invoke } from "@tauri-apps/api/core";
import { aiConfig, extractInvoice, extractInvoiceCloud, type Extracted } from "./ai";
import { ensureCompanyId, initialForm, storeInvoice } from "./capture";
import { cloud, CloudError } from "./cloud";
import { listSuppliers } from "./db/customers";
import { deleteIncomingInvoice, listAllIncomingInvoices } from "./db/incoming-invoices";
import type { Customer } from "./db/types";
import { readEInvoice } from "./einvoice";
import { t, tp } from "./i18n";
import { createLogger } from "./logger";
import { isWeb } from "./platform";
import { isSub, session } from "./session.svelte";
import { messageFor, parseClankbookError } from "./shared/errors";
import { getStorageItem, removeStorageItem } from "./storage";
import { toasts } from "./ui/toasts.svelte";

const log = createLogger("inbox");

const EVERY_MS = 5 * 60_000;
// ponytail: the rest waits for the next pass; clankbook-server allows 100 OCR calls per hour and company.
const PER_PASS = 25;
// Same list as INBOX_EXTENSIONS in src-tauri/src/lib.rs.
const TYPES: Record<string, string> = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", xml: "application/xml" };

export type Sub = "verarbeitet" | "doppelt" | "fehler";
export type Booked = { invoice_number: string | null; supplier_name: string | null; invoice_date: string; gross_cents: number };
export type InboxResult = { booked: number; unread: number; duplicates: number; failed: number; waiting: boolean; error: string };

/** Everything a pass touches, so the rules below run against fakes in tests/inbox.test.ts. */
export type InboxIo = {
  list(): Promise<string[]>;
  read(name: string): Promise<File>;
  extract(file: File): Promise<Extracted>;
  /** The invoices already booked; called once, and only when the folder holds files. */
  rows(): Promise<Booked[]>;
  /** Books the receipt with its file. Throws when the file could not be stored; then no row may stay. */
  store(x: Extracted, file: File): Promise<void>;
  move(name: string, sub: Sub): Promise<void>;
  /** True once the session this pass started in is gone (sign-out, company switch). */
  halted(): boolean;
};

const norm = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();
const cents = (v: string | undefined) => Math.round((parseFloat(v ?? "") || 0) * 100);
const gross = (x: Extracted) => cents(x.netAmount) + cents(x.taxAmount);

/**
 * Already booked? Same invoice number (unless both suppliers are known and differ);
 * without a number: same supplier, date and gross amount. Same rule as the agent
 * path (`sameInvoice` in mcp.ts).
 */
export function isDuplicate(x: Extracted, rows: Booked[]): boolean {
  const number = norm(x.invoiceNumber), supplier = norm(x.supplierName);
  return rows.some((r) =>
    number
      ? norm(r.invoice_number) === number && (!supplier || !r.supplier_name || norm(r.supplier_name) === supplier)
      : !!supplier && !!x.invoiceDate && gross(x) > 0 && norm(r.supplier_name) === supplier && r.invoice_date === x.invoiceDate && r.gross_cents === gross(x),
  );
}

// A thrown Error or string already is the message; only real ClankbookErrors get their translated text.
function message(e: unknown): string {
  const b = parseClankbookError(e);
  return b.kind === "Unknown" ? b.message : messageFor(b);
}

/** Not the file's fault and gone by itself: offline, signed out, unpaid, forbidden, rate limit, OCR not set up. */
export const waits = (e: unknown) => e instanceof CloudError && [0, 401, 402, 403, 429, 503].includes(e.status);

/** One pass over the folder. Never throws for a single file; a failing `list`/`rows` rejects. */
export async function consume(io: InboxIo): Promise<InboxResult> {
  const r: InboxResult = { booked: 0, unread: 0, duplicates: 0, failed: 0, waiting: false, error: "" };
  const names = (await io.list()).slice(0, PER_PASS);
  if (!names.length) return r;
  const rows = await io.rows();
  for (const name of names) {
    if (io.halted()) break;
    let file: File;
    try {
      file = await io.read(name);
    } catch (e) {
      r.error = `${name}: ${message(e)}`; // gone or unreadable: nothing to file away
      continue;
    }
    try {
      const x = await io.extract(file);
      if (isDuplicate(x, rows)) {
        await io.move(name, "doppelt");
        r.duplicates++;
        continue;
      }
      if (io.halted()) break;
      await io.store(x, file);
      // The same invoice twice in one pass (scan + mail attachment) is a duplicate too.
      rows.push({ invoice_number: x.invoiceNumber ?? null, supplier_name: x.supplierName ?? null, invoice_date: x.invoiceDate ?? "", gross_cents: gross(x) });
      r.booked++;
      if (!x.netAmount) r.unread++;
      await io.move(name, "verarbeitet");
    } catch (e) {
      r.error = `${name}: ${message(e)}`;
      if (waits(e)) {
        r.waiting = true; // the file stays for the next pass
        break;
      }
      r.failed++;
      await io.move(name, "fehler").catch((err) => log.warn(`Inbox: could not file ${name} into fehler`, err));
      // ponytail: one failure ends the pass, so an AI outage costs one file per pass instead of
      // emptying the folder into fehler/. Count strikes per file if single bad files hold others up.
      break;
    }
  }
  return r;
}

// --- the real thing ---

const scope = () => {
  const c = cloud();
  if (!c) return "local";
  return `${c.url}|${session.me?.user.id ?? "none"}|${session.me?.activeCompanyId ?? "none"}`;
};
const key = () => `clankbook.inbox.${scope()}`;
const legacyKey = () => (cloud() ? "" : "bookie.inbox.local");
const savedDir = () => getStorageItem(key(), legacyKey()) || null;

export const inbox = $state({
  dir: null as string | null,
  busy: false,
  /** Outcome of the last pass that found something, for the card on the incoming invoices page. */
  status: "",
  failed: false,
  /** Bumped when a pass booked something, so an open list reloads. */
  booked: 0,
});

/** The folder exists only on desktop where local filesystem + AI capture exist; subcontractors have no receipt routes. */
export const inboxAvailable = () => !isWeb() && !isSub() && (cloud() !== null || aiConfig() !== null);

let stopped = false;
/** Before a company switch: no pass may book into the next company. The app reloads right after; `false` when the switch failed. */
export const haltInbox = (on = true) => void (stopped = on);

// An e-invoice (XRechnung, ZUGFeRD) carries its data: exact and without an AI call.
async function extract(file: File): Promise<Extracted> {
  const xml = file.type === TYPES.xml;
  const e = await readEInvoice(new Uint8Array(await file.arrayBuffer())).catch((err) => {
    if (xml) throw err;
    return null; // a PDF whose embedded XML is broken is still a readable PDF
  });
  if (e)
    return {
      ...(e.seller.name.trim() ? { supplierName: e.seller.name.trim() } : {}),
      ...(e.number.trim() ? { invoiceNumber: e.number.trim() } : {}),
      ...(/^\d{4}-\d{2}-\d{2}$/.test(e.issueDate) ? { invoiceDate: e.issueDate } : {}),
      netAmount: (e.totals.netCents / 100).toFixed(2),
      taxAmount: (e.totals.taxCents / 100).toFixed(2),
    };
  if (xml) throw new Error(t("inbox.notEInvoice"));
  return (cloud() ? extractInvoiceCloud(file) : extractInvoice(file, aiConfig()!)).catch((err) => {
    if (waits(err)) throw err;
    throw new Error(`${t("incomingInvoices.aiError")}: ${message(err)}`);
  });
}

function summary(r: InboxResult): string {
  const parts = [
    r.booked && tp("inbox.booked", { n: r.booked }),
    r.unread && tp("inbox.unread", { n: r.unread }),
    r.duplicates && tp("inbox.duplicates", { n: r.duplicates }),
    r.failed && tp("inbox.failed", { n: r.failed }),
    r.waiting && t("inbox.waiting"),
  ].filter(Boolean);
  return [parts.join(", "), r.error].filter(Boolean).join(" – ");
}

/** One pass, if a folder is set and nothing else is running. Never throws. */
export async function runInbox(): Promise<void> {
  const dir = inbox.dir;
  if (!dir || inbox.busy || stopped || !inboxAvailable()) return;
  inbox.busy = true;
  const startCloud = cloud();
  const token = startCloud?.token;
  const startCompanyId = session.me?.activeCompanyId ?? null;
  const isCloud = startCloud !== null;
  const isHalted = () =>
    stopped ||
    (isCloud
      ? cloud()?.token !== token || (session.me?.activeCompanyId ?? null) !== startCompanyId
      : cloud() !== null);
  const path = (name: string) => `${dir.replace(/[\\/]+$/, "")}/${name}`;
  let companyId = 0;
  let suppliers: Customer[] = [];
  try {
    const r = await consume({
      list: () => invoke<string[]>("inbox_list", { dir }),
      read: async (name) =>
        new File([await invoke<ArrayBuffer>("read_binary_file", { path: path(name) })], name, { type: TYPES[name.split(".").pop()!.toLowerCase()] }),
      extract,
      rows: async () => {
        companyId = await ensureCompanyId();
        suppliers = await listSuppliers(companyId);
        return listAllIncomingInvoices(companyId);
      },
      store: async (x, file) => {
        if (isHalted()) return;
        const notes = t(x.netAmount ? "inbox.note" : "incomingInvoices.aiFailedNote");
        const s = await storeInvoice(companyId, { ...initialForm(), netAmount: "0", ...x, notes }, file, suppliers);
        if (!s.attached) {
          // Only roll back if the session/company has not changed (prevents deleting an
          // unrelated local SQLite row or cross-company invoice after 401 sign-out / switch).
          if (!isHalted()) {
            await deleteIncomingInvoice(s.id).catch((err) => log.warn("Inbox: could not remove the row of a failed upload", err));
          }
          throw s.attachError ?? new Error(t("incomingInvoices.s3UploadFailed"));
        }
        if (!isHalted()) suppliers = await listSuppliers(companyId); // a supplier created for this receipt is reused by the next
      },
      move: (name, sub) => invoke("inbox_move", { dir, name, sub }),
      halted: isHalted,
    });
    const text = summary(r);
    if (!text) return; // empty folder: keep the last outcome on screen
    inbox.status = text;
    inbox.failed = r.failed > 0 || r.waiting || !!r.error;
    if (r.booked) inbox.booked++;
    // A waiting pass repeats every few minutes: its message lives in the card, not in a toast each time.
    if (r.failed) toasts.error(`${t("inbox.title")}: ${text}`);
    else if (r.booked || r.duplicates) toasts.success(`${t("inbox.title")}: ${text}`);
  } catch (e) {
    log.warn("Inbox pass failed", e);
    inbox.status = message(e);
    inbox.failed = true;
  } finally {
    inbox.busy = false;
  }
}

/** Picks (or with null removes) the folder of the active company and reads it right away. */
export function setInboxDir(dir: string | null): void {
  if (dir) localStorage.setItem(key(), dir);
  else removeStorageItem(key(), legacyKey());
  inbox.dir = dir;
  inbox.status = "";
  inbox.failed = false;
  void runInbox();
}

let timer: ReturnType<typeof setInterval> | undefined;
/** Boot (root layout, once the session is loaded): one pass now, then every few minutes while the app is open. */
export function startInbox(): void {
  if (isWeb()) return;
  inbox.dir = savedDir();
  void runInbox();
  // ponytail: polling instead of a file watcher; a dropped receipt shows up within EVERY_MS or via "Jetzt einlesen".
  timer ??= setInterval(() => void runInbox(), EVERY_MS);
}
