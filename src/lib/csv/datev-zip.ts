/**
 * DATEV ZIP export builder.
 *
 * Bundles the EXTF Buchungsstapel CSV (Windows-1252, no BOM) together with
 * `Fuer_Ihren_Steuerberater.pdf` in a standard PKZIP archive (Store / method 0,
 * IEEE CRC-32, UTF-8 filename flag). Pure TypeScript with zero extra dependencies
 * so it runs identically in Tauri, browsers and Bun unit tests.
 */

import {
  encodeCp1252,
  generateDatevBuchungsstapel,
  type DatevBooking,
  type DatevExportOptions,
} from "./datev-csv";
import {
  ADVISOR_PDF_FILENAME,
  createDatevAdvisorPdf,
} from "$lib/pdf/datev-advisor-pdf";

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
  modifiedAt?: Date;
}

export interface ParsedZipEntry {
  name: string;
  crc32: number;
  data: Uint8Array;
}

export interface DatevZipExportOptions extends DatevExportOptions {
  companyName?: string;
}

export interface DatevZipExportResult {
  zipBytes: Uint8Array;
  zipFileName: string;
  csvFileName: string;
  pdfFileName: string;
}

// Standard IEEE 802.3 CRC-32 table (polynomial 0xedb88320).
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTimeDate(d: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const time =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((d.getSeconds() >> 1) & 0x1f);
  const date =
    (((year - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0x0f) << 5) |
    (d.getDate() & 0x1f);
  return { time, date };
}

/**
 * Assemble a valid PKZIP archive (compression method 0 / Store) from in-memory
 * entries. Compatible with Windows Explorer, macOS Archive Utility, unzip,
 * Python zipfile and DATEV tooling.
 */
export function createZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const utf8 = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = utf8.encode(entry.name);
    const data = entry.data;
    const sum = crc32(data);
    const { time, date } = dosTimeDate(entry.modifiedAt ?? new Date());

    // Local file header (30 bytes + filename)
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); // local file header signature
    lv.setUint16(4, 20, true); // version needed: 2.0
    lv.setUint16(6, 0x0800, true); // general purpose bit 11: UTF-8 names
    lv.setUint16(8, 0, true); // compression method: 0 (store)
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, data.length, true); // compressed size
    lv.setUint32(22, data.length, true); // uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra field length
    local.set(nameBytes, 30);

    // Central directory header (46 bytes + filename)
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); // central file header signature
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // method: store
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra length
    cv.setUint16(32, 0, true); // comment length
    cv.setUint16(34, 0, true); // disk number start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true); // local header offset
    central.set(nameBytes, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // end of central dir signature
  ev.setUint16(4, 0, true); // disk number
  ev.setUint16(6, 0, true); // disk with central dir
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true); // comment length

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

/** Parse entries from a Store-method PKZIP archive (verifying headers & CRC-32). */
export function readZipEntries(zip: Uint8Array): ParsedZipEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const utf8 = new TextDecoder();
  const out: ParsedZipEntry[] = [];
  let pos = 0;

  while (pos + 4 <= zip.length && view.getUint32(pos, true) === 0x04034b50) {
    const method = view.getUint16(pos + 8, true);
    if (method !== 0) {
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }
    const expectedCrc = view.getUint32(pos + 14, true);
    const size = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const nameStart = pos + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = utf8.decode(zip.subarray(nameStart, nameStart + nameLen));
    const data = zip.subarray(dataStart, dataStart + size);
    if (crc32(data) !== expectedCrc) {
      throw new Error(`CRC-32 mismatch for ZIP entry ${name}`);
    }
    out.push({ name, crc32: expectedCrc, data });
    pos = dataStart + size;
  }
  return out;
}

/**
 * Build the complete DATEV export ZIP containing the EXTF Buchungsstapel CSV
 * (Windows-1252) and `Fuer_Ihren_Steuerberater.pdf`.
 */
export async function buildDatevExportZip(
  bookings: DatevBooking[],
  opts: DatevZipExportOptions,
): Promise<DatevZipExportResult> {
  const csvFileName = `EXTF_Buchungsstapel_${opts.year}.csv`;
  const zipFileName = `DATEV_Export_${opts.year}.zip`;
  const csv = generateDatevBuchungsstapel(bookings, opts);
  const csvBytes = encodeCp1252(csv);
  const pdfBytes = await createDatevAdvisorPdf({
    companyName: opts.companyName ?? "",
    consultantNumber: opts.consultantNumber,
    clientNumber: opts.clientNumber,
    skr: opts.skr,
    year: opts.year,
    bookingCount: bookings.filter((b) => b.grossCents !== 0).length,
    csvFileName,
    createdAt: opts.generatedAt,
  });

  const zipBytes = createZipArchive([
    { name: csvFileName, data: csvBytes, modifiedAt: opts.generatedAt },
    {
      name: ADVISOR_PDF_FILENAME,
      data: pdfBytes,
      modifiedAt: opts.generatedAt,
    },
  ]);

  return {
    zipBytes,
    zipFileName,
    csvFileName,
    pdfFileName: ADVISOR_PDF_FILENAME,
  };
}
