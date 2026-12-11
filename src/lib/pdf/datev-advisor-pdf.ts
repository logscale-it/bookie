/**
 * 1-page German companion PDF (`Fuer_Ihren_Steuerberater.pdf`) bundled inside
 * the DATEV ZIP export. Explains the EXTF Buchungsstapel, supporting receipts /
 * e-invoices, GoBD locking status and DATEV import steps to the tax advisor.
 */

import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";

// -- A4 dimensions & margins (mm) --
const PW = 210;
const PH = 297;
const ML = 25;
const MR = 25;
const MT = 20;
const CW = PW - ML - MR;

const C = {
  text: rgb(26 / 255, 26 / 255, 26 / 255),
  dark: rgb(51 / 255, 51 / 255, 51 / 255),
  gray: rgb(85 / 255, 85 / 255, 85 / 255),
  light: rgb(136 / 255, 136 / 255, 136 / 255),
  border: rgb(224 / 255, 224 / 255, 224 / 255),
  headerBorder: rgb(204 / 255, 204 / 255, 204 / 255),
  bgLight: rgb(250 / 255, 250 / 255, 250 / 255),
};

const PRODUCER = "Clankbook (pdf-lib)";
const CREATOR = "Clankbook";

export const ADVISOR_PDF_FILENAME = "Fuer_Ihren_Steuerberater.pdf";

export interface DatevAdvisorPdfOptions {
  companyName: string;
  consultantNumber: string;
  clientNumber: string;
  skr: "03" | "04";
  year: number;
  bookingCount: number;
  csvFileName: string;
  /** Injected so tests get deterministic PDF metadata. */
  createdAt: Date;
}

function mm2pt(mm: number): number {
  return mm * 2.83465;
}

function yPt(yMm: number): number {
  return mm2pt(PH - yMm);
}

function textWidthMm(text: string, font: PDFFont, sizePt: number): number {
  return font.widthOfTextAtSize(text, sizePt) * 0.3528;
}

function wrapText(
  text: string,
  font: PDFFont,
  sizePt: number,
  maxWidthMm: number,
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (textWidthMm(candidate, font, sizePt) > maxWidthMm && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [""];
}

function drawText(
  page: PDFPage,
  text: string,
  xMm: number,
  yMm: number,
  font: PDFFont,
  sizePt: number,
  color: ReturnType<typeof rgb>,
) {
  page.drawText(text, {
    x: mm2pt(xMm),
    y: yPt(yMm),
    size: sizePt,
    font,
    color,
  });
}

function drawLine(
  page: PDFPage,
  x1Mm: number,
  yMm: number,
  x2Mm: number,
  color: ReturnType<typeof rgb>,
  widthPt = 0.5,
) {
  page.drawLine({
    start: { x: mm2pt(x1Mm), y: yPt(yMm) },
    end: { x: mm2pt(x2Mm), y: yPt(yMm) },
    thickness: widthPt,
    color,
  });
}

function drawRect(
  page: PDFPage,
  xMm: number,
  yMm: number,
  wMm: number,
  hMm: number,
  color: ReturnType<typeof rgb>,
) {
  page.drawRectangle({
    x: mm2pt(xMm),
    y: yPt(yMm + hMm),
    width: mm2pt(wMm),
    height: mm2pt(hMm),
    color,
  });
}

export async function createDatevAdvisorPdf(
  opts: DatevAdvisorPdfOptions,
): Promise<Uint8Array> {
  const skrLabel = `SKR${opts.skr}`;
  const dateLabel = opts.createdAt.toLocaleDateString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Hinweise für Ihre Steuerberatung – DATEV-Export ${opts.year}`);
  pdfDoc.setSubject(
    `Begleitdokument zum DATEV EXTF Buchungsstapel (${skrLabel})`,
  );
  pdfDoc.setAuthor(opts.companyName || CREATOR);
  pdfDoc.setKeywords([
    "DATEV",
    "EXTF",
    "Buchungsstapel",
    "Steuerberater",
    "GoBD",
    skrLabel,
  ]);
  pdfDoc.setCreator(CREATOR);
  pdfDoc.setProducer(PRODUCER);
  pdfDoc.setCreationDate(opts.createdAt);
  pdfDoc.setModificationDate(opts.createdAt);

  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const page = pdfDoc.addPage([mm2pt(PW), mm2pt(PH)]);

  let y = MT + 2;

  // -- Header --
  drawText(
    page,
    "Für Ihre Steuerberatung",
    ML,
    y,
    fontBold,
    16,
    C.text,
  );
  y += 6;
  drawText(
    page,
    `Begleitdokument zum DATEV-Export ${opts.year} aus Clankbook`,
    ML,
    y,
    font,
    8.5,
    C.gray,
  );
  y += 7;

  // -- Metadata box --
  const metaH = 24;
  drawRect(page, ML, y - 1, CW, metaH, C.bgLight);
  drawLine(page, ML, y - 1, ML + CW, C.border, 0.35);
  drawLine(page, ML, y - 1 + metaH, ML + CW, C.border, 0.35);

  const col2 = ML + CW * 0.52;
  const metaPairs: Array<[string, string, number]> = [
    ["MANDANT / UNTERNEHMEN", opts.companyName || "—", ML + 4],
    ["WIRTSCHAFTSJAHR", String(opts.year), col2],
    [
      "BERATER- / MANDANTENNUMMER",
      `${opts.consultantNumber} / ${opts.clientNumber}`,
      ML + 4,
    ],
    ["KONTENRAHMEN", `${skrLabel} (Windows-1252 / EXTF 700)`, col2],
    ["BUCHUNGSZEILEN", String(opts.bookingCount), ML + 4],
    ["EXPORTIERT AM", dateLabel, col2],
  ];
  for (let i = 0; i < metaPairs.length; i++) {
    const [label, value, x] = metaPairs[i];
    const rowY = y + 2 + Math.floor(i / 2) * 7.5;
    drawText(page, label, x, rowY, fontBold, 5.4, C.light);
    drawText(page, value, x, rowY + 3.2, font, 7.8, C.text);
  }
  y += metaH + 9;

  // -- Section helpers --
  function section(title: string) {
    drawText(page, title, ML, y, fontBold, 8, C.gray);
    y += 1.8;
    drawLine(page, ML, y, ML + CW, C.text, 0.7);
    y += 4.8;
  }

  function paragraph(text: string, sizePt = 8.4) {
    const lines = wrapText(text, font, sizePt, CW);
    for (const line of lines) {
      drawText(page, line, ML, y, font, sizePt, C.dark);
      y += 3.9;
    }
    y += 1.6;
  }

  function bullet(lead: string, body: string, sizePt = 8.3) {
    const indent = 3.5;
    drawText(page, "•", ML, y, fontBold, sizePt, C.text);
    const full = `${lead} ${body}`;
    const lines = wrapText(full, font, sizePt, CW - indent);
    for (let i = 0; i < lines.length; i++) {
      if (i === 0 && lines[0].startsWith(lead)) {
        drawText(page, lead, ML + indent, y, fontBold, sizePt, C.text);
        const rest = lines[0].slice(lead.length);
        if (rest) {
          const leadW = textWidthMm(lead, fontBold, sizePt);
          drawText(page, rest, ML + indent + leadW, y, font, sizePt, C.dark);
        }
      } else {
        drawText(page, lines[i], ML + indent, y, font, sizePt, C.dark);
      }
      y += 3.8;
    }
    y += 1.2;
  }

  // -- 1. ZIP Contents --
  section("1. INHALT DIESES ZIP-ARCHIVS");
  bullet(
    `${opts.csvFileName}:`,
    `Offizieller DATEV-Buchungsstapel im EXTF-Format (Header-Version 700, Formatversion 12, Semikolon-getrennt, Dezimalkomma, Zeilenumbruch CRLF, Kodierung Windows-1252 / ANSI ohne BOM). Kontenzuordnung nach ${skrLabel} (Erlös-Automatikkonten, Aufwandskonto mit Vorsteuer-BU-Schlüssel 9/8 sowie importierte Bankumsätze inkl. Privatentnahmen/-einlagen).`,
  );
  bullet(
    `${ADVISOR_PDF_FILENAME}:`,
    "Dieses Begleitdokument mit technischen Eckdaten sowie Hinweisen zu Belegen, GoBD-Festschreibung und Import.",
  );
  y += 2;

  // -- 2. Supporting receipts & e-invoices --
  section("2. BELEGBILDER & E-RECHNUNGEN (PDF / XML)");
  paragraph(
    "Zugehörige Belegbilder (PDF, PNG, JPG) sowie strukturierte E-Rechnungen im XML-Format (ZUGFeRD / Factur-X nach EN 16931 und XRechnung) liegen im Belegarchiv des Mandanten und können ergänzend über den GoBD- bzw. Cloud-Export bereitgestellt oder direkt in DATEV Unternehmen online hochgeladen werden.",
  );
  paragraph(
    "Über Belegfeld 1 im Buchungsstapel ist jede Ausgangs- und Eingangsrechnung anhand der Rechnungsnummer eindeutig dem jeweiligen Originalbeleg zuordenbar.",
  );
  y += 2;

  // -- 3. GoBD & Festschreibung --
  section("3. GOBD-FESTSCHREIBUNG & PRÜFBARKEIT");
  paragraph(
    "Der Buchungsstapel wird bewusst unverschlossen (Festschreibungskennzeichen = 0 im EXTF-Header) übergeben. So kann Ihre Kanzlei Kontierungen, BU-Schlüssel und Sachkonten vor der endgültigen Festschreibung in DATEV prüfen und bei Bedarf anpassen.",
  );
  paragraph(
    "In Clankbook selbst sind ausgestellte Ausgangsrechnungen GoBD-konform unveränderlich gespeichert (lückenlose Rechnungsnummern, Storno-Gegenbuchung statt Löschung, unveränderliches Änderungsprotokoll sowie 10-Jahres-Aufbewahrung gemäß § 147 AO).",
  );
  y += 2;

  // -- 4. Import instructions --
  section("4. IMPORT-HINWEISE FÜR DATEV");
  bullet(
    "DATEV Kanzlei-Rechnungswesen:",
    `Bestand > Importieren > ASCII-Daten (DATEV-Format / Stapelverarbeitung). Wählen Sie ${opts.csvFileName} aus dem entpackten ZIP-Archiv. Beraternummer (${opts.consultantNumber}), Mandantennummer (${opts.clientNumber}), Wirtschaftsjahr (${opts.year}) und Kontenrahmen (${skrLabel}) sind im EXTF-Header bereits eingetragen.`,
  );
  bullet(
    "DATEV Unternehmen online:",
    "Den Buchungsstapel kanzleiseitig wie oben einspielen; ergänzende PDF-Belege und XML-E-Rechnungen können über den Belegupload in DATEV Unternehmen online bereitgestellt und den Buchungen zugeordnet werden.",
  );
  bullet(
    "Zeichensatz-Hinweis:",
    "Die CSV-Datei bitte vor dem Import nicht in Excel öffnen und neu speichern, da sonst die Windows-1252-Kodierung, führende Nullen im Belegdatum (TTMM) oder Datumsformate verändert werden können.",
  );

  // -- Footer --
  const footerY = PH - 15;
  drawLine(page, ML, footerY - 3, ML + CW, C.headerBorder, 0.35);
  drawText(
    page,
    "Erstellt mit Clankbook (clankbook.app) · LogScale-IT",
    ML,
    footerY,
    fontBold,
    6.5,
    C.gray,
  );
  drawText(
    page,
    "Open-Source-Rechnungs- & Buchhaltungssoftware für Deutschland (MIT) · Technische Infos: https://clankbook.app",
    ML,
    footerY + 3.2,
    font,
    6.2,
    C.light,
  );

  return new Uint8Array(await pdfDoc.save());
}
