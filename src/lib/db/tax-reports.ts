import { api, cloud } from "$lib/cloud";
import { getDb } from "./connection";
import { periodExpr, yearBounds, type GroupBy } from "./dashboard";
import { createLogger } from "$lib/logger";

const log = createLogger("tax-reports");

export interface UstvaRow {
  period: string;
  revenue19Net: number;
  vat19: number;
  revenue7Net: number;
  vat7: number;
  revenue0Net: number;
  inputTaxNet: number;
  inputTaxVat: number;
  vatPayable: number;
}

export interface EuerRow {
  period: string;
  incomeNet: number;
  incomeTax: number;
  incomeGross: number;
  expenseNet: number;
  expenseTax: number;
  expenseGross: number;
  profit: number;
}

/** EÜR (§ 4 Abs. 3 EStG) for a caller-chosen period. Amounts in euros. */
export interface EuerReport {
  from: string;
  to: string;
  /** Umsatzsteuerpflichtige Betriebseinnahmen, netto (Anlage EÜR Zeile 14). */
  incomeTaxableNet: number;
  /** Vereinnahmte Umsatzsteuer (Anlage EÜR Zeile 16). */
  incomeVat: number;
  /** Umsatzsteuerfreie / nicht steuerbare Betriebseinnahmen. */
  incomeTaxFreeNet: number;
  incomeTotal: number;
  /** Betriebsausgaben, netto. */
  expenseNet: number;
  /** Gezahlte Vorsteuerbeträge (Anlage EÜR Zeile 55). */
  expenseVat: number;
  expenseTotal: number;
  /** An das Finanzamt abzuführende USt: vereinnahmte USt − gezahlte Vorsteuer. */
  vatPayable: number;
  /** Gewinn/Verlust: Einnahmen − Ausgaben − USt-Zahllast (= netto − netto). */
  profit: number;
}

interface RevenueByRateRow {
  period: string;
  tax_rate: number;
  total_net: number;
  total_vat: number;
}

interface PeriodTotalRow {
  period: string;
  total_net: number;
  total_tax: number;
}

// DAT-1.d (#54): aggregations now read the integer-cent columns and divide
// by 100.0 at the SQL boundary so the consumer-facing API still returns
// values in major units (euros). The legacy REAL columns are no longer
// populated by writes and would return 0 if queried.

export async function getUstvaData(
  companyId: number,
  year: number,
  groupBy: GroupBy,
): Promise<UstvaRow[]> {
  if (cloud())
    return api(
      `/api/reports/ustva?from=${year}-01-01&to=${year}-12-31&groupBy=${groupBy}`,
    );
  const db = await getDb();
  const expr = periodExpr(groupBy, "i.issue_date");

  // Revenue broken down by tax rate
  const revenueRows = await db.select<RevenueByRateRow[]>(
    `SELECT ${expr} as period,
            ii.tax_rate,
            COALESCE(SUM(ii.line_total_net_cents), 0) / 100.0 as total_net,
            COALESCE(SUM(ii.line_total_net_cents * ii.tax_rate / 100.0), 0) / 100.0 as total_vat
     FROM invoices i
     JOIN invoice_items ii ON ii.invoice_id = i.id
     WHERE i.company_id = $1
       AND i.issue_date >= $2 AND i.issue_date < $3
       AND i.status IN ('sent', 'paid')
     GROUP BY period, ii.tax_rate
     ORDER BY period`,
    [companyId, ...yearBounds(year)],
  );

  // Input tax from incoming invoices
  const inputExpr = periodExpr(groupBy, "invoice_date");
  const inputRows = await db.select<PeriodTotalRow[]>(
    `SELECT ${inputExpr} as period,
            COALESCE(SUM(net_cents), 0) / 100.0 as total_net,
            COALESCE(SUM(tax_cents), 0) / 100.0 as total_tax
     FROM incoming_invoices
     WHERE company_id = $1 AND invoice_date >= $2 AND invoice_date < $3
     GROUP BY period ORDER BY period`,
    [companyId, ...yearBounds(year)],
  );

  // Build period map
  const periods = new Map<
    string,
    {
      r19n: number;
      v19: number;
      r7n: number;
      v7: number;
      r0n: number;
      inN: number;
      inV: number;
    }
  >();

  const ensure = (p: string) => {
    if (!periods.has(p))
      periods.set(p, {
        r19n: 0,
        v19: 0,
        r7n: 0,
        v7: 0,
        r0n: 0,
        inN: 0,
        inV: 0,
      });
    return periods.get(p)!;
  };

  for (const row of revenueRows) {
    const d = ensure(row.period);
    if (row.tax_rate === 19) {
      d.r19n += row.total_net;
      d.v19 += row.total_vat;
    } else if (row.tax_rate === 7) {
      d.r7n += row.total_net;
      d.v7 += row.total_vat;
    } else {
      d.r0n += row.total_net;
    }
  }

  for (const row of inputRows) {
    const d = ensure(row.period);
    d.inN += row.total_net;
    d.inV += row.total_tax;
  }

  const result: UstvaRow[] = [];
  for (const [period, d] of [...periods.entries()].sort()) {
    const vatOut = d.v19 + d.v7;
    result.push({
      period,
      revenue19Net: d.r19n,
      vat19: d.v19,
      revenue7Net: d.r7n,
      vat7: d.v7,
      revenue0Net: d.r0n,
      inputTaxNet: d.inN,
      inputTaxVat: d.inV,
      vatPayable: vatOut - d.inV,
    });
  }

  log.debug("UStVA data", { year, groupBy, rows: result.length });
  return result;
}

/**
 * Per-period EÜR rows for one year, on the same Zufluss-/Abflussprinzip
 * (§ 11 EStG) as getEuerReport: only paid rows count, allocated to the
 * period of their paid_date. The CSV's full-year profit total therefore
 * matches the PDF report for the same year (both are net − net; the
 * Zahllast is treated as paid in the period it arises, see getEuerReport).
 */
export async function getEuerData(
  companyId: number,
  year: number,
  groupBy: GroupBy,
): Promise<EuerRow[]> {
  if (cloud()) return api(`/api/reports/euer?year=${year}&groupBy=${groupBy}`);
  const db = await getDb();
  const expr = periodExpr(groupBy, "paid_date");

  const incomeRows = await db.select<PeriodTotalRow[]>(
    `SELECT ${expr} as period,
            COALESCE(SUM(net_cents), 0) / 100.0 as total_net,
            COALESCE(SUM(tax_cents), 0) / 100.0 as total_tax
     FROM invoices
     WHERE company_id = $1
       AND status = 'paid'
       AND paid_date >= $2 AND paid_date < $3
     GROUP BY period ORDER BY period`,
    [companyId, ...yearBounds(year)],
  );

  const expenseRows = await db.select<PeriodTotalRow[]>(
    `SELECT ${expr} as period,
            COALESCE(SUM(net_cents), 0) / 100.0 as total_net,
            COALESCE(SUM(tax_cents), 0) / 100.0 as total_tax
     FROM incoming_invoices
     WHERE company_id = $1
       AND status = 'bezahlt'
       AND paid_date >= $2 AND paid_date < $3
     GROUP BY period ORDER BY period`,
    [companyId, ...yearBounds(year)],
  );

  const periods = new Map<
    string,
    { iN: number; iT: number; eN: number; eT: number }
  >();
  const ensure = (p: string) => {
    if (!periods.has(p)) periods.set(p, { iN: 0, iT: 0, eN: 0, eT: 0 });
    return periods.get(p)!;
  };

  for (const row of incomeRows) {
    const d = ensure(row.period);
    d.iN += row.total_net;
    d.iT += row.total_tax;
  }

  for (const row of expenseRows) {
    const d = ensure(row.period);
    d.eN += row.total_net;
    d.eT += row.total_tax;
  }

  const result: EuerRow[] = [];
  for (const [period, d] of [...periods.entries()].sort()) {
    result.push({
      period,
      incomeNet: d.iN,
      incomeTax: d.iT,
      incomeGross: d.iN + d.iT,
      expenseNet: d.eN,
      expenseTax: d.eT,
      expenseGross: d.eN + d.eT,
      profit: d.iN - d.eN,
    });
  }

  log.debug("EÜR data", { year, groupBy, rows: result.length });
  return result;
}

/**
 * EÜR for [from, to] (ISO dates, inclusive) on the Zufluss-/Abflussprinzip
 * (§ 11 EStG): only rows whose paid_date falls in the period count — unpaid
 * invoices and open bills are excluded. Gross method per Anlage EÜR:
 * vereinnahmte USt is a Betriebseinnahme, gezahlte Vorsteuer a
 * Betriebsausgabe. Clankbook does not track actual USt payments to the
 * Finanzamt, so the report deducts the period's Zahllast (vereinnahmte USt −
 * Vorsteuer) as if paid in the same period; the profit therefore equals
 * net income − net expenses.
 *
 * Storno invoices marked paid enter with their negated amounts, which is
 * exactly the Zufluss treatment of a refund.
 */
export async function getEuerReport(
  companyId: number,
  from: string,
  to: string,
): Promise<EuerReport> {
  if (cloud()) return api(`/api/reports/euer-report?from=${from}&to=${to}`);
  const db = await getDb();

  const incomeRows = await db.select<
    { taxable_net: number; vat: number; tax_free_net: number }[]
  >(
    `SELECT COALESCE(SUM(CASE WHEN tax_cents != 0 THEN net_cents END), 0) / 100.0 AS taxable_net,
            COALESCE(SUM(tax_cents), 0) / 100.0 AS vat,
            COALESCE(SUM(CASE WHEN tax_cents = 0 THEN net_cents END), 0) / 100.0 AS tax_free_net
     FROM invoices
     WHERE company_id = $1 AND status = 'paid'
       AND paid_date >= $2 AND paid_date <= $3`,
    [companyId, from, to],
  );

  const expenseRows = await db.select<{ net: number; vat: number }[]>(
    `SELECT COALESCE(SUM(net_cents), 0) / 100.0 AS net,
            COALESCE(SUM(tax_cents), 0) / 100.0 AS vat
     FROM incoming_invoices
     WHERE company_id = $1 AND status = 'bezahlt'
       AND paid_date >= $2 AND paid_date <= $3`,
    [companyId, from, to],
  );

  const inc = incomeRows[0] ?? { taxable_net: 0, vat: 0, tax_free_net: 0 };
  const exp = expenseRows[0] ?? { net: 0, vat: 0 };
  const incomeTotal = inc.taxable_net + inc.vat + inc.tax_free_net;
  const expenseTotal = exp.net + exp.vat;
  const vatPayable = inc.vat - exp.vat;

  const report: EuerReport = {
    from,
    to,
    incomeTaxableNet: inc.taxable_net,
    incomeVat: inc.vat,
    incomeTaxFreeNet: inc.tax_free_net,
    incomeTotal,
    expenseNet: exp.net,
    expenseVat: exp.vat,
    expenseTotal,
    vatPayable,
    profit: incomeTotal - expenseTotal - vatPayable,
  };
  log.debug("EÜR report", { from, to, profit: report.profit });
  return report;
}
