// Eingangsordner: the rules of one pass (src/lib/inbox.svelte.ts) against a fake
// folder, AI and ledger. The real wiring (Rust commands, server, OCR) is covered by
// src-tauri/tests/inbox.rs and clankbook-server/e2e/inbox.e2e.ts.
import { expect, test } from "bun:test";
import type { Extracted } from "$lib/ai";
import { CloudError } from "$lib/cloud";
import { consume, isDuplicate, waits, type Booked, type InboxIo, type Sub } from "$lib/inbox.svelte";

const row = (number: string | null, supplier: string | null, date = "2026-03-01", gross = 11900): Booked =>
  ({ invoice_number: number, supplier_name: supplier, invoice_date: date, gross_cents: gross });
const x = (o: Extracted = {}): Extracted => ({ supplierName: "Hetzner", invoiceNumber: "RE-1", invoiceDate: "2026-03-01", netAmount: "100.00", taxAmount: "19.00", ...o });

/** A folder of `files` (name -> what the AI answers, or an error it throws) and what the pass did with it. */
function folder(files: Record<string, Extracted | Error>, o: Partial<InboxIo> & { booked?: Booked[] } = {}) {
  const left = new Set(Object.keys(files));
  const moved: Record<string, Sub> = {};
  const stored: string[] = [];
  const io: InboxIo = {
    list: async () => [...left],
    read: async (name) => new File(["x"], name),
    extract: async (file) => {
      const r = files[file.name];
      if (r instanceof Error) throw r;
      return r;
    },
    rows: async () => [...(o.booked ?? [])],
    store: async (_x, file) => void stored.push(file.name),
    move: async (name, sub) => {
      if (!left.delete(name)) throw new Error(`moved twice: ${name}`);
      moved[name] = sub;
    },
    halted: () => false,
    ...o,
  };
  return { io, left, moved, stored };
}

test("isDuplicate: same number unless both suppliers are known and differ", () => {
  const rows = [row("RE-1", "Hetzner")];
  expect(isDuplicate(x(), rows)).toBe(true);
  expect(isDuplicate(x({ invoiceNumber: " re-1 ", supplierName: "HETZNER" }), rows)).toBe(true);
  expect(isDuplicate(x({ supplierName: undefined }), rows)).toBe(true); // supplier not read: the number decides
  expect(isDuplicate(x(), [row("RE-1", null)])).toBe(true);
  expect(isDuplicate(x({ supplierName: "Strato" }), rows)).toBe(false); // RE-1 of someone else
  expect(isDuplicate(x({ invoiceNumber: "RE-2" }), rows)).toBe(false);
  // Amount and date play no role once the number matches.
  expect(isDuplicate(x({ netAmount: "1.00", invoiceDate: "2020-01-01" }), rows)).toBe(true);
});

test("isDuplicate: without a number, supplier + date + gross must all match", () => {
  const rows = [row(null, "Hetzner"), row("RE-9", "Strato", "2026-03-01", 500)];
  const n = (o: Extracted = {}) => x({ invoiceNumber: undefined, ...o });
  expect(isDuplicate(n(), rows)).toBe(true);
  expect(isDuplicate(n({ netAmount: "119.00", taxAmount: "0.00" }), rows)).toBe(true); // same gross, other split
  expect(isDuplicate(n({ netAmount: "100.00", taxAmount: "19.01" }), rows)).toBe(false);
  expect(isDuplicate(n({ invoiceDate: "2026-03-02" }), rows)).toBe(false);
  expect(isDuplicate(n({ supplierName: "Strato" }), rows)).toBe(false);
  // A numbered row still counts when the new receipt has no number.
  expect(isDuplicate(n({ supplierName: "strato", netAmount: "5.00", taxAmount: "0" }), rows)).toBe(true);
  // Too little read to tell: never a duplicate, or unreadable receipts would swallow each other.
  expect(isDuplicate({}, [row(null, null, "", 0)])).toBe(false);
  expect(isDuplicate(n({ supplierName: undefined }), rows)).toBe(false);
  expect(isDuplicate(n({ invoiceDate: undefined }), rows)).toBe(false);
  expect(isDuplicate(n({ netAmount: undefined, taxAmount: undefined }), [row(null, "Hetzner", "2026-03-01", 0)])).toBe(false);
});

test("waits: only errors that pass by themselves", () => {
  for (const status of [0, 401, 402, 403, 429, 503]) expect(waits(new CloudError(status, "x", "x"))).toBe(true);
  for (const status of [400, 404, 409, 413, 500, 502]) expect(waits(new CloudError(status, "x", "x"))).toBe(false);
  expect(waits(new Error("offline"))).toBe(false);
  expect(waits("KI-Fehler")).toBe(false); // local AI errors are plain strings from Rust
});

test("a pass books new receipts, files duplicates and reports the unread ones", async () => {
  const f = folder(
    {
      "a.pdf": x(),
      "b.pdf": x({ invoiceNumber: "RE-2" }),
      "c.pdf": x({ invoiceNumber: "ALT-7" }), // already in the books
      "d.pdf": {}, // AI found nothing: booked for manual entry
      "e.pdf": x({ invoiceNumber: "re-2" }), // same invoice dropped twice in one pass
    },
    { booked: [row("ALT-7", "Hetzner")] },
  );
  expect(await consume(f.io)).toEqual({ booked: 3, unread: 1, duplicates: 2, failed: 0, waiting: false, error: "" });
  expect(f.stored).toEqual(["a.pdf", "b.pdf", "d.pdf"]);
  expect(f.moved).toEqual({ "a.pdf": "verarbeitet", "b.pdf": "verarbeitet", "c.pdf": "doppelt", "d.pdf": "verarbeitet", "e.pdf": "doppelt" });
  expect([...f.left]).toEqual([]);
  // The next pass finds an empty folder and does not even load the ledger.
  let loaded = false;
  expect((await consume({ ...f.io, rows: async () => ((loaded = true), []) })).booked).toBe(0);
  expect(loaded).toBe(false);
});

test("two unreadable receipts are both booked, not taken for each other", async () => {
  const f = folder({ "a.pdf": {}, "b.pdf": {} });
  expect(await consume(f.io)).toMatchObject({ booked: 2, unread: 2, duplicates: 0 });
});

test("an unreadable file goes to fehler and ends the pass; the rest is read next time", async () => {
  const f = folder({ "a.pdf": x(), "kaputt.pdf": new CloudError(502, "ocr_failed", "KI-Erfassung fehlgeschlagen"), "c.pdf": x({ invoiceNumber: "RE-3" }) });
  const r = await consume(f.io);
  expect(r).toMatchObject({ booked: 1, failed: 1, waiting: false });
  expect(r.error).toBe("kaputt.pdf: KI-Erfassung fehlgeschlagen");
  expect(f.moved).toEqual({ "a.pdf": "verarbeitet", "kaputt.pdf": "fehler" });
  expect([...f.left]).toEqual(["c.pdf"]);
  expect(await consume(f.io)).toMatchObject({ booked: 1, failed: 0 });
  expect([...f.left]).toEqual([]);
});

test("rate limit, offline, unpaid, signed out: nothing is moved, nothing booked, the pass stops", async () => {
  for (const status of [0, 401, 402, 403, 429, 503]) {
    const f = folder({ "a.pdf": new CloudError(status, "x", "später"), "b.pdf": x() });
    expect(await consume(f.io)).toEqual({ booked: 0, unread: 0, duplicates: 0, failed: 0, waiting: true, error: "a.pdf: später" });
    expect(f.moved).toEqual({});
    expect(f.stored).toEqual([]);
    expect([...f.left]).toEqual(["a.pdf", "b.pdf"]);
  }
});

test("a receipt that cannot be stored is not counted as booked", async () => {
  // store() throws after removing its row (see runInbox): transient -> stays, anything else -> fehler.
  const offline = folder({ "a.pdf": x() }, { store: async () => Promise.reject(new CloudError(0, "offline", "Keine Verbindung")) });
  expect(await consume(offline.io)).toMatchObject({ booked: 0, failed: 0, waiting: true });
  expect([...offline.left]).toEqual(["a.pdf"]);

  const refused = folder({ "a.pdf": x(), "b.pdf": x({ invoiceNumber: "RE-2" }) }, { store: async () => Promise.reject(new CloudError(400, "invalid_size", "zu groß")) });
  expect(await consume(refused.io)).toMatchObject({ booked: 0, failed: 1, waiting: false, error: "a.pdf: zu groß" });
  expect(refused.moved).toEqual({ "a.pdf": "fehler" });
  // Not stored, so not a duplicate for the retry after the user fixed the file.
  expect([...refused.left]).toEqual(["b.pdf"]);
});

test("a file that vanished between listing and reading is skipped, the others still run", async () => {
  const f = folder({ "weg.pdf": x(), "b.pdf": x() });
  const r = await consume({ ...f.io, read: async (name) => (name === "weg.pdf" ? Promise.reject(new Error("No such file")) : new File(["x"], name)) });
  expect(r).toMatchObject({ booked: 1, failed: 0, error: "weg.pdf: No such file" });
  expect(f.moved).toEqual({ "b.pdf": "verarbeitet" });
});

test("a failing move never books the same file twice in one pass", async () => {
  // verarbeitet/ not writable: the row exists, the file stays; the pass stops instead of looping.
  const f = folder({ "a.pdf": x(), "b.pdf": x({ invoiceNumber: "RE-2" }) });
  const r = await consume({ ...f.io, move: async () => Promise.reject(new Error("Permission denied")) });
  expect(r).toMatchObject({ booked: 1, failed: 1, error: "a.pdf: Permission denied" });
  expect(f.stored).toEqual(["a.pdf"]);
  // Next pass: the row is in the ledger now, so the leftover file is recognised, not booked again.
  const again = folder({ "a.pdf": x() }, { booked: [row("RE-1", "Hetzner")] });
  expect(await consume(again.io)).toMatchObject({ booked: 0, duplicates: 1 });
});

test("sign-out or company switch mid-pass: no further receipt is booked", async () => {
  let halted = false;
  const f = folder({ "a.pdf": x(), "b.pdf": x({ invoiceNumber: "RE-2" }) });
  const r = await consume({ ...f.io, halted: () => halted, store: async (_x, file) => void (f.stored.push(file.name), (halted = true)) });
  expect(r).toMatchObject({ booked: 1, failed: 0 });
  expect(f.stored).toEqual(["a.pdf"]);
  expect([...f.left]).toEqual(["b.pdf"]);

  // Halted while the AI was reading: the answer is dropped, the file stays.
  halted = false;
  const g = folder({ "a.pdf": x() });
  const r2 = await consume({ ...g.io, halted: () => halted, extract: async () => ((halted = true), x()) });
  expect(r2).toMatchObject({ booked: 0, failed: 0, waiting: false });
  expect(g.stored).toEqual([]);
  expect([...g.left]).toEqual(["a.pdf"]);
});

test("a pass takes at most 25 files", async () => {
  const f = folder(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`r${i}.pdf`, x({ invoiceNumber: `N-${i}` })])));
  expect((await consume(f.io)).booked).toBe(25);
  expect(f.left.size).toBe(5);
});
