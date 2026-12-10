// MCP server (stdio) for Clankbook Cloud: incoming invoices (Eingangsrechnungen) with an
// optional receipt file, companies (Kunden/Lieferanten) and the DATEV export. A thin client of the
// clankbook-server REST API, so tenancy, authz, validation and the audit trail stay there.
//
// Auth is an API token the member creates in the desktop app (Einstellungen -> Konto ->
// API-Token): bound to one company, limited to the calls below (the DATEV export also
// needs the member's reports permission), revocable there.
// No password ever reaches this script.
//
//   claude mcp add clankbook -e CLANKBOOK_URL=https://... -e CLANKBOOK_TOKEN=bk.... -- bun /path/to/mcp.ts
//
// Standalone on purpose (only Bun/node built-ins): one file to download and run.
// Hand-written JSON-RPC (newline-delimited, the MCP stdio transport): four methods, no SDK.

import { basename, extname, isAbsolute, join } from "node:path";

export type Cfg = { url: string; token: string };
type Args = Record<string, any>;

function config(): Cfg {
  const url = (Bun.env.CLANKBOOK_URL ?? Bun.env.BOOKIE_URL ?? "").replace(/\/+$/, ""),
    token = Bun.env.CLANKBOOK_TOKEN ?? Bun.env.BOOKIE_TOKEN ?? "";
  if (!url || !token) throw new Error("CLANKBOOK_URL and CLANKBOOK_TOKEN are not set (token: Clankbook -> Einstellungen -> Konto -> API-Token)");
  // The token must not cross the network in clear text.
  if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$)/.test(url)) throw new Error("CLANKBOOK_URL must be https:// (http only for localhost)");
  return { url, token };
}

async function api(c: Cfg, path: string, method = "GET", body?: unknown): Promise<any> {
  const res = await fetch(c.url + path, {
    method,
    headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data?.error ?? ""}${res.status === 401 ? " (API token invalid or revoked)" : ""}`);
  return data;
}

// --- receipts ---

// The receipt types clankbook-server accepts.
const TYPES: Record<string, string> = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".xml": "application/xml" };

async function receipt(path: string) {
  const type = TYPES[extname(path).toLowerCase()];
  if (!type) throw new Error(`unsupported file type (pdf, png, jpg, webp, xml): ${path}`);
  const file = Bun.file(path);
  if (!(await file.exists()) || !file.size) throw new Error(`file not found or empty: ${path}`);
  return { type, file, name: basename(path) };
}

// Presigned PUT straight to the bucket, then the confirm that drops a replaced receipt.
async function attach(c: Cfg, id: number, r: Awaited<ReturnType<typeof receipt>>): Promise<Args> {
  const up = await api(c, `/api/incoming-invoices/${id}/receipt-url`, "POST", { content_type: r.type, size: r.file.size, file_name: r.name });
  const put = await fetch(up.url, { method: "PUT", headers: { "content-type": r.type }, body: await r.file.arrayBuffer(), signal: AbortSignal.timeout(120_000) });
  if (!put.ok) throw new Error(`upload failed: ${put.status}`);
  return api(c, `/api/incoming-invoices/${id}/receipt`, "POST", { s3_key: up.invoice.s3_key });
}

// --- tools ---

const INVOICE = ["invoice_number", "invoice_date", "supplier_id", "net_cents", "tax_cents", "status", "paid_date", "notes"];
const COMPANY = ["customer_number", "type", "name", "contact_name", "email", "phone", "website", "street", "postal_code", "city", "country_code", "vat_id"];

const pick = (keys: string[], a: Args) => Object.fromEntries(keys.filter((k) => k in a).map((k) => [k, a[k]]));
const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const invoice = (r: Args) => ({ id: r.id, ...pick([...INVOICE, "supplier_name", "gross_cents", "file_name"], r), has_document: r.s3_key != null });

// Already booked? Same number (unless the suppliers are known and differ); without a
// number: same supplier, date and gross amount.
const sameInvoice = (a: Args, r: Args) => a.invoice_number
  ? norm(a.invoice_number) === norm(r.invoice_number) && (a.supplier_id == null || r.supplier_id == null || a.supplier_id === r.supplier_id)
  : (a.supplier_id ?? null) === r.supplier_id && a.invoice_date === r.invoice_date && (a.net_cents ?? 0) + (a.tax_cents ?? 0) === r.gross_cents;

const str = { type: "string" }, int = { type: "integer" };
const day = { type: "string", description: "YYYY-MM-DD" };

const TOOLS: { name: string; description: string; inputSchema: Args; run: (c: Cfg, a: Args) => Promise<unknown> }[] = [
  {
    name: "find_invoices",
    description: "Search incoming invoices (Eingangsrechnungen) of the active company, newest first, e.g. to check whether one is already booked. All filters optional; returns at most 100 rows plus the total. Amounts are integer cents.",
    inputSchema: { type: "object", properties: {
      query: { type: "string", description: "substring of invoice number, supplier name, notes or file name" },
      supplier_id: int, date_from: day, date_to: day, gross_cents: int,
    } },
    // ponytail: fetches the whole list and filters here; add server-side filters once a company holds tens of thousands of receipts.
    run: async (c, a) => {
      const q = norm(a.query);
      const rows = (await api(c, "/api/incoming-invoices") as Args[]).filter((r) =>
        (!q || [r.invoice_number, r.supplier_name, r.notes, r.file_name].some((v) => norm(v).includes(q)))
        && (a.supplier_id == null || r.supplier_id === a.supplier_id)
        && (!a.date_from || r.invoice_date >= a.date_from) && (!a.date_to || r.invoice_date <= a.date_to)
        && (a.gross_cents == null || r.gross_cents === a.gross_cents));
      return { total: rows.length, invoices: rows.slice(0, 100).map(invoice) };
    },
  },
  {
    name: "add_invoice",
    description: "Book an incoming invoice (Eingangsrechnung), optionally with its document. Refuses and returns duplicate_of when it looks already booked (same invoice number, or same supplier + date + gross); pass allow_duplicate to book anyway. supplier_id must be a company of type lieferant or beides (list_companies / save_company). Amounts are integer cents; gross = net + tax.",
    inputSchema: { type: "object", required: ["invoice_date"], properties: {
      invoice_date: day, invoice_number: str, supplier_id: int, net_cents: int, tax_cents: int,
      status: { type: "string", enum: ["offen", "bezahlt"], description: "default offen" },
      paid_date: { ...day, description: "YYYY-MM-DD, only with status bezahlt (default: invoice_date)" },
      notes: str,
      file_path: { type: "string", description: "absolute path of a local pdf, png, jpg, webp or xml to attach" },
      allow_duplicate: { type: "boolean" },
    } },
    run: async (c, a) => {
      if (!a.allow_duplicate) {
        const dup = (await api(c, "/api/incoming-invoices") as Args[]).filter((r) => sameInvoice(a, r));
        if (dup.length) return { created: false, duplicate_of: dup.map(invoice) };
      }
      const file = a.file_path ? await receipt(a.file_path) : null; // before the insert: a bad path must not leave a row behind
      const row = await api(c, "/api/incoming-invoices", "POST", pick(INVOICE, a));
      if (!file) return { created: true, invoice: invoice(row) };
      try {
        return { created: true, invoice: invoice(await attach(c, row.id, file)) };
      } catch (e) {
        return { created: true, invoice: invoice({ ...row, s3_key: null }), document_error: `${(e as Error).message}; retry with attach_document` };
      }
    },
  },
  {
    name: "attach_document",
    description: "Attach a local file (pdf, png, jpg, webp, xml) to an existing incoming invoice; replaces its current document.",
    inputSchema: { type: "object", required: ["invoice_id", "file_path"], properties: { invoice_id: int, file_path: { type: "string", description: "absolute path" } } },
    run: async (c, a) => ({ invoice: invoice(await attach(c, a.invoice_id, await receipt(a.file_path))) }),
  },
  {
    name: "list_companies",
    description: "List the companies (customers and suppliers, the Unternehmen page; not the own company) of the active company. Optional filters.",
    inputSchema: { type: "object", properties: {
      query: { type: "string", description: "substring of name, customer number, VAT ID, e-mail or city" },
      type: { type: "string", enum: ["kunde", "lieferant", "beides"] },
    } },
    run: async (c, a) => {
      const q = norm(a.query);
      return (await api(c, "/api/customers") as Args[])
        .filter((r) => (!a.type || r.type === a.type) && (!q || [r.name, r.customer_number, r.vat_id, r.email, r.city].some((v) => norm(v).includes(q))))
        .map((r) => ({ id: r.id, ...pick(COMPANY, r) }));
    },
  },
  {
    name: "save_company",
    description: "Create a company (customer/supplier), or with id update the given fields of an existing one. type: kunde (default), lieferant or beides; a supplier on incoming invoices needs lieferant or beides. country_code is ISO 3166 alpha-2 (default DE).",
    inputSchema: { type: "object", properties: {
      id: { type: "integer", description: "omit to create (then name is required)" },
      ...Object.fromEntries(COMPANY.map((k) => [k, str])),
      type: { type: "string", enum: ["kunde", "lieferant", "beides"] },
    } },
    run: async (c, a) => {
      const r = a.id == null ? await api(c, "/api/customers", "POST", pick(COMPANY, a)) : await api(c, `/api/customers/${a.id}`, "PATCH", pick(COMPANY, a));
      return { id: r.id, ...pick(COMPANY, r) };
    },
  },
  {
    name: "export_datev",
    description: "Export the DATEV Buchungsstapel (EXTF CSV for the tax advisor: outgoing and incoming invoices plus bank transactions) of one month, quarter or year. Needs the reports permission and the DATEV consultant and client number in the settings. Saves the file into directory as EXTF_Buchungsstapel_<period>.csv, replacing an earlier export of the same period.",
    inputSchema: { type: "object", required: ["period", "directory"], properties: {
      period: { type: "string", description: "2026-03 (month), 2026-Q1 (quarter) or 2026 (year)" },
      directory: { type: "string", description: "absolute path of the folder to save into" },
    } },
    run: async (c, a) => {
      if (typeof a.directory !== "string" || !isAbsolute(a.directory)) throw new Error("directory must be an absolute path");
      const l = await api(c, "/api/reports/datev-link", "POST", { period: a.period });
      if (!l.bookings) return { exported: false, from: l.from, to: l.to, reason: "no bookings in this period" };
      // The link is signed for this export and short-lived; it needs no token.
      const res = await fetch(c.url + l.path, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`download failed: ${res.status}`);
      const file = join(a.directory, l.file_name);
      await Bun.write(file, await res.arrayBuffer()); // the bytes as sent: Windows-1252, as DATEV expects
      return { exported: true, file, from: l.from, to: l.to, bookings: l.bookings };
    },
  },
];

// --- JSON-RPC ---

// One request -> its response; notifications (no id) get none.
export async function handle(cfg: () => Cfg, msg: Args): Promise<Args | undefined> {
  if (msg.id === undefined) return undefined;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    // ponytail: echoes the client's protocol version; tools/list + tools/call have the same shape in every revision so far.
    case "initialize": return reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "clankbook", version: "1" } });
    case "ping": return reply({});
    case "tools/list": return reply({ tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call":
      try {
        const tool = TOOLS.find((t) => t.name === msg.params?.name);
        if (!tool) throw new Error(`unknown tool: ${msg.params?.name}`);
        return reply({ content: [{ type: "text", text: JSON.stringify(await tool.run(cfg(), msg.params.arguments ?? {})) }] });
      } catch (e) {
        return reply({ content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    default: return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } };
  }
}

if (import.meta.main) {
  for await (const line of console) {
    if (!line.trim()) continue;
    let out: Args | undefined;
    try {
      out = await handle(config, JSON.parse(line));
    } catch {
      out = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } };
    }
    if (out) process.stdout.write(JSON.stringify(out) + "\n"); // stdout carries only protocol messages
  }
}
