import { describe, expect, test } from "bun:test";
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  buildDatevExportZip,
  createZipArchive,
  readZipEntries,
} from "../../../src/lib/csv/datev-zip";
import type { DatevBooking } from "../../../src/lib/csv/datev-csv";
import {
  ADVISOR_PDF_FILENAME,
  createDatevAdvisorPdf,
} from "../../../src/lib/pdf/datev-advisor-pdf";

async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = doc.getPage(0);
  const contents = doc.context.lookup(page.node.Contents());
  const streams: PDFRawStream[] = [];
  if (contents instanceof PDFRawStream) {
    streams.push(contents);
  } else if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const item = doc.context.lookup(contents.get(i));
      if (item instanceof PDFRawStream) streams.push(item);
    }
  }
  const raw = streams
    .map((s) => new TextDecoder("latin1").decode(decodePDFRawStream(s).decode()))
    .join("\n");
  return raw.replace(/<([0-9A-Fa-f]+)>/g, (_, hex: string) => {
    let out = "";
    for (let i = 0; i < hex.length; i += 2) {
      out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    }
    return out;
  });
}

const BOOKINGS: DatevBooking[] = [
  {
    grossCents: 119000,
    taxRate: 19,
    date: "2026-03-05",
    documentNumber: "RE-2026-001",
    text: "Kunde GmbH €",
    kind: "revenue",
  },
  {
    grossCents: 5950,
    taxRate: 19,
    date: "2026-03-12",
    documentNumber: "ER-77",
    text: "Lieferant AG",
    kind: "expense",
  },
];

describe("Fuer_Ihren_Steuerberater.pdf", () => {
  test("generates a crisp 1-page PDF with all required DATEV/GoBD advisor info", async () => {
    const createdAt = new Date("2026-07-15T10:00:00Z");
    const pdfBytes = await createDatevAdvisorPdf({
      companyName: "Muster Studio GmbH",
      consultantNumber: "1001",
      clientNumber: "10001",
      skr: "03",
      year: 2026,
      bookingCount: 2,
      csvFileName: "EXTF_Buchungsstapel_2026.csv",
      createdAt,
    });

    expect(new TextDecoder("latin1").decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");

    const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toContain("2026");
    expect(doc.getCreator()).toBe("Clankbook");
    expect(doc.getProducer()).toBe("Clankbook (pdf-lib)");
    expect(doc.getCreationDate()?.toISOString()).toBe("2026-07-15T10:00:00.000Z");

    const text = await extractPdfText(pdfBytes);
    expect(text).toContain("EXTF_Buchungsstapel_2026.csv");
    expect(text).toContain("Windows-1252");
    expect(text).toContain("SKR03");
    expect(text).toContain("Belegbilder");
    expect(text).toContain("ZUGFeRD");
    expect(text).toContain("XRechnung");
    expect(text).toContain("Festschreibung");
    expect(text).toContain("DATEV Unternehmen online");
    expect(text).toContain("DATEV Kanzlei-Rechnungswesen");
    expect(text).toContain("clankbook.app");
    expect(text).toContain("LogScale-IT");
  });
});

describe("buildDatevExportZip", () => {
  test("bundles EXTF CSV (Windows-1252) and Fuer_Ihren_Steuerberater.pdf (valid PDF) into a ZIP", async () => {
    const result = await buildDatevExportZip(BOOKINGS, {
      companyName: "Muster Studio GmbH",
      consultantNumber: "1001",
      clientNumber: "10001",
      skr: "04",
      year: 2026,
      generatedAt: new Date(2026, 6, 15, 12, 30, 0, 0),
    });

    expect(result.zipFileName).toBe("DATEV_Export_2026.zip");
    expect(result.csvFileName).toBe("EXTF_Buchungsstapel_2026.csv");
    expect(result.pdfFileName).toBe(ADVISOR_PDF_FILENAME);

    // PKZIP local header magic
    expect(result.zipBytes[0]).toBe(0x50);
    expect(result.zipBytes[1]).toBe(0x4b);
    expect(result.zipBytes[2]).toBe(0x03);
    expect(result.zipBytes[3]).toBe(0x04);

    const entries = readZipEntries(result.zipBytes);
    expect(entries.map((e) => e.name)).toEqual([
      "EXTF_Buchungsstapel_2026.csv",
      "Fuer_Ihren_Steuerberater.pdf",
    ]);

    const csvEntry = entries[0];
    expect(csvEntry.data[0]).toBe(0x22); // starts with '"', no UTF-8 BOM
    expect(csvEntry.data.includes(0x80)).toBe(true); // € encoded as Windows-1252 0x80
    const csvText = new TextDecoder("windows-1252").decode(csvEntry.data);
    expect(csvText.startsWith('"EXTF";700;21;"Buchungsstapel";12;')).toBe(true);
    expect(csvText).toContain(';"04";');
    expect(csvText).toContain('"RE-2026-001"');
    expect(csvText).toContain('"ER-77"');

    const pdfEntry = entries[1];
    expect(new TextDecoder("latin1").decode(pdfEntry.data.subarray(0, 5))).toBe("%PDF-");
    const doc = await PDFDocument.load(pdfEntry.data, { updateMetadata: false });
    expect(doc.getPageCount()).toBe(1);
    const pdfText = await extractPdfText(pdfEntry.data);
    expect(pdfText).toContain("SKR04");
    expect(pdfText).toContain("clankbook.app");
  });

  test("readZipEntries rejects corrupted CRC-32", () => {
    const zip = createZipArchive([
      { name: "hello.txt", data: new TextEncoder().encode("hello") },
    ]);
    // Flip a byte inside the stored payload
    const corrupted = new Uint8Array(zip);
    corrupted[30 + "hello.txt".length] ^= 0xff;
    expect(() => readZipEntries(corrupted)).toThrow("CRC-32 mismatch");
  });
});
