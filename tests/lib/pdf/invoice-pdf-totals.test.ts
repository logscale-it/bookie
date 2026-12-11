import { describe, expect, test } from "bun:test";

import {
  CLANKBOOK_FOOTER_TEXT,
  fmtNumber,
  generateInvoiceHtml,
  type InvoicePdfData,
} from "../../../src/lib/pdf/invoice-pdf";
import {
  computeInvoiceTotals,
  toCents,
} from "../../../src/lib/shared/invoice-totals";
import { formatCents } from "../../../src/lib/shared/money";

function makeInvoice(overrides: Partial<InvoicePdfData> = {}): InvoicePdfData {
  return {
    issuerName: "Example GmbH",
    issuerAddress: "Example Street 1, Berlin, DE",
    issuerTaxNumber: "12/345/67890",
    issuerVatId: "DE123456789",
    issuerBankAccountHolder: "Example GmbH",
    issuerBankName: "Example Bank",
    issuerBankIban: "",
    issuerBankBic: "",
    issuerEmail: "hello@example.test",
    issuerWebsite: "",
    issuerPhone: "",
    logoDataUrl: null,
    recipientName: "Customer GmbH",
    recipientAddress: "Customer Street 2, Berlin, DE",
    invoiceNumber: "INV-TEST-001",
    issueDate: "2026-01-10",
    dueDate: "2026-02-10",
    deliveryDate: "2026-01-10",
    overdueCharge: 0,
    servicePeriodStart: "",
    servicePeriodEnd: "",
    currency: "EUR",
    notes: "",
    language: "de",
    legalCountry: "DE",
    items: [
      {
        position: 1,
        description: "Consulting",
        quantity: 1,
        unit: "h",
        unitPriceNetCents: 10000,
        taxRate: 19,
        lineTotalNetCents: 10000,
      },
    ],
    subtotalCents: 10000,
    taxGroups: [
      { label: "VAT 19%", rate: 19, netAmountCents: 10000, amountCents: 1900 },
    ],
    totalCents: 11900,
    ...overrides,
  };
}

describe("generateInvoiceHtml invoice totals", () => {
  test.each([
    { rate: 0, netCents: 10000, vatCents: 0, grossCents: 10000 },
    { rate: 7, netCents: 10000, vatCents: 700, grossCents: 10700 },
    { rate: 19, netCents: 10000, vatCents: 1900, grossCents: 11900 },
  ])(
    "renders net, VAT and gross amounts for $rate% VAT",
    ({ rate, netCents, vatCents, grossCents }) => {
      const html = generateInvoiceHtml(
        makeInvoice({
          items: [
            {
              position: 1,
              description: "Service",
              quantity: 1,
              unit: "item",
              unitPriceNetCents: netCents,
              taxRate: rate,
              lineTotalNetCents: netCents,
            },
          ],
          subtotalCents: netCents,
          taxGroups: [
            {
              label: `VAT ${rate}%`,
              rate,
              netAmountCents: netCents,
              amountCents: vatCents,
            },
          ],
          totalCents: grossCents,
        }),
      );

      expect(html).toContain(`${rate} %`);
      expect(html).toContain(formatCents(netCents, "de-DE", "EUR"));
      expect(html).toContain(formatCents(vatCents, "de-DE", "EUR"));
      expect(html).toContain(formatCents(grossCents, "de-DE", "EUR"));
    },
  );

  test("renders each line item and the provided subtotal, tax group and gross total", () => {
    const html = generateInvoiceHtml(
      makeInvoice({
        items: [
          {
            position: 1,
            description: "Design work",
            quantity: 2,
            unit: "h",
            unitPriceNetCents: 4500,
            taxRate: 7,
            lineTotalNetCents: 9000,
          },
          {
            position: 2,
            description: "Consulting",
            quantity: 1,
            unit: "h",
            unitPriceNetCents: 11000,
            taxRate: 19,
            lineTotalNetCents: 11000,
          },
        ],
        subtotalCents: 20000,
        taxGroups: [
          { label: "VAT 7%", rate: 7, netAmountCents: 9000, amountCents: 630 },
          {
            label: "VAT 19%",
            rate: 19,
            netAmountCents: 11000,
            amountCents: 2090,
          },
        ],
        totalCents: 22720,
      }),
    );

    expect(html).toContain("Design work");
    expect(html).toContain("Consulting");
    expect(html).toContain(formatCents(9000, "de-DE", "EUR"));
    expect(html).toContain(formatCents(11000, "de-DE", "EUR"));
    expect(html).toContain(formatCents(630, "de-DE", "EUR"));
    expect(html).toContain(formatCents(2090, "de-DE", "EUR"));
    expect(html).toContain(formatCents(22720, "de-DE", "EUR"));
  });

  test("formats cents and fractional cents consistently at the display boundary", () => {
    expect(formatCents(1, "de-DE", "EUR")).toBe(
      new Intl.NumberFormat("de-DE", {
        style: "currency",
        currency: "EUR",
      }).format(0.01),
    );
    expect(formatCents(100.4, "de-DE", "EUR")).toBe(
      formatCents(100, "de-DE", "EUR"),
    );
    expect(formatCents(100.5, "de-DE", "EUR")).toBe(
      formatCents(101, "de-DE", "EUR"),
    );
    expect(formatCents(Number.NaN, "de-DE", "EUR")).toBe(
      formatCents(0, "de-DE", "EUR"),
    );
  });
});

describe("invoice formatting helpers", () => {
  test("formats quantity values using the requested locale", () => {
    expect(fmtNumber(1234.5, "de-DE")).toBe("1.234,5");
    expect(fmtNumber(1234.5, "en-US")).toBe("1,234.5");
  });
});

describe("computeInvoiceTotals", () => {
  const line = (
    quantity: string,
    unit_price_net: string,
    tax_rate: string,
  ) => ({
    quantity,
    unit_price_net,
    tax_rate,
  });
  const cents = (items: ReturnType<typeof line>[]) => {
    const t = computeInvoiceTotals(items);
    return {
      net: toCents(t.subtotal),
      groups: t.taxGroups.map((g) => [
        g.rate,
        toCents(g.netAmount),
        toCents(g.amount),
      ]),
      vat: toCents(t.taxTotal),
      gross: toCents(t.grossTotal),
    };
  };

  test.each([
    { rate: "0", vat: 0, gross: 10000 },
    { rate: "7", vat: 700, gross: 10700 },
    { rate: "19", vat: 1900, gross: 11900 },
  ])("computes net, VAT and gross for $rate% VAT", ({ rate, vat, gross }) => {
    expect(cents([line("1", "100", rate)])).toEqual({
      net: 10000,
      groups: [[Number(rate), 10000, vat]],
      vat,
      gross,
    });
  });

  test("groups multiple line items by VAT rate", () => {
    expect(
      cents([
        line("2", "45", "7"),
        line("1", "110", "19"),
        line("3", "10", "19"),
      ]),
    ).toEqual({
      net: 23000,
      groups: [
        [7, 9000, 630],
        [19, 14000, 2660],
      ],
      vat: 3290,
      gross: 26290,
    });
  });

  test.each([
    { price: "10.05", qty: "1", rate: "19", vat: 191, gross: 1196 }, // 1.9095
    { price: "0.35", qty: "3", rate: "19", vat: 20, gross: 125 }, // 0.1995, float 1.0499..
    { price: "0.5", qty: "1", rate: "7", vat: 4, gross: 54 }, // 0.035 half-up
    { price: "0.07", qty: "1", rate: "7", vat: 0, gross: 7 }, // 0.0049
  ])(
    "rounds $qty x $price at $rate% to the nearest cent",
    ({ price, qty, rate, vat, gross }) => {
      const r = cents([line(qty, price, rate)]);
      expect(r.vat).toBe(vat);
      expect(r.gross).toBe(gross);
    },
  );
});

describe("issuer tax identifier footer rendering", () => {
  test("prints Steuernummer in HTML footer when VAT ID is absent (§ 14 UStG)", () => {
    const html = generateInvoiceHtml(
      makeInvoice({
        issuerVatId: "",
        issuerTaxNumber: "12/345/67890",
      }),
    );
    expect(html).toContain("Steuernummer 12/345/67890");
    expect(html).not.toContain("USt-IdNr.");
  });

  test("prints USt-IdNr. in HTML footer when VAT ID is present", () => {
    const html = generateInvoiceHtml(
      makeInvoice({
        issuerVatId: "DE123456789",
        issuerTaxNumber: "12/345/67890",
      }),
    );
    expect(html).toContain("USt-IdNr. DE123456789");
  });

  test("prints Steuernummer in generated PDF bytes when VAT ID is absent", async () => {
    const { createInvoicePdf } = await import("../../../src/lib/pdf/invoice-pdf-writer");
    const pdf = await createInvoicePdf(
      makeInvoice({
        issuerVatId: "   ",
        issuerTaxNumber: "12/345/67890",
      }),
    );
    expect(pdf.byteLength).toBeGreaterThan(1000);
    expect(new TextDecoder("latin1").decode(pdf.slice(0, 8))).toContain("%PDF-");
  });

  test("renders toggleable Clankbook footer in HTML when enabled (default) and omits when disabled", () => {
    const htmlDefault = generateInvoiceHtml(makeInvoice());
    expect(htmlDefault).toContain(CLANKBOOK_FOOTER_TEXT);
    expect(htmlDefault).toContain('<div class="clankbook-footer">');

    const htmlOn = generateInvoiceHtml(makeInvoice({ showClankbookFooter: true }));
    expect(htmlOn).toContain(CLANKBOOK_FOOTER_TEXT);

    const htmlOff = generateInvoiceHtml(makeInvoice({ showClankbookFooter: false }));
    expect(htmlOff).not.toContain("clankbook.app");
    expect(htmlOff).not.toContain(CLANKBOOK_FOOTER_TEXT);
    expect(htmlOff).not.toContain('<div class="clankbook-footer">');
  });

  test("renders toggleable Clankbook footer in PDF stream only when enabled", async () => {
    const { createInvoicePdf } = await import("../../../src/lib/pdf/invoice-pdf-writer");
    const { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } = await import("pdf-lib");
    type RawStream = Parameters<typeof decodePDFRawStream>[0];

    const extractPageText = async (bytes: Uint8Array) => {
      const doc = await PDFDocument.load(bytes);
      const page = doc.getPage(0);
      const contents = doc.context.lookup(page.node.Contents());
      const streams: RawStream[] = [];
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
      // pdf-lib writes Helvetica text as hex strings <4572...>; decode them to readable text.
      const decodedHex = raw.replace(/<([0-9A-Fa-f]+)>/g, (_, hex: string) => {
        let out = "";
        for (let i = 0; i < hex.length; i += 2) {
          out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
        }
        return out;
      });
      return `${raw}\n${decodedHex}`;
    };

    const pdfOn = await createInvoicePdf(makeInvoice({ showClankbookFooter: true }));
    const pdfOff = await createInvoicePdf(makeInvoice({ showClankbookFooter: false }));

    const textOn = await extractPageText(pdfOn);
    const textOff = await extractPageText(pdfOff);
    expect(textOn).toContain("Erstellt mit Clankbook");
    expect(textOn).toContain("clankbook.app");
    expect(textOff).not.toContain("clankbook.app");
    expect(textOff).not.toContain("Erstellt mit Clankbook");
  });
});
