export interface Company {
  id: number;
  name: string;
  legal_name: string | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  country_code: string;
  tax_number: string | null;
  vat_id: string | null;
  bank_account_holder: string | null;
  bank_iban: string | null;
  bank_bic: string | null;
  bank_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface Customer {
  id: number;
  company_id: number;
  customer_number: string | null;
  name: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  country_code: string;
  vat_id: string | null;
  website: string | null;
  type: string;
  created_at: string;
  updated_at: string;
}

export interface Project {
  id: number;
  company_id: number;
  customer_id: number | null;
  project_number: string | null;
  name: string;
  description: string | null;
  status: string;
  hourly_rate: number | null;
  /** Cloud: the server omitted the rate (no invoices/reports grant). */
  hourly_rate_hidden?: boolean;
  /** Cloud only: planned effort. budget_cents is omitted like the rate without a finance grant. */
  budget_minutes?: number | null;
  budget_cents?: number | null;
  starts_on: string | null;
  ends_on: string | null;
  created_at: string;
  updated_at: string;
}

export interface Invoice {
  id: number;
  company_id: number;
  customer_id: number;
  project_id: number | null;
  invoice_number: string;
  status: string;
  issue_date: string;
  due_date: string | null;
  service_period_start: string | null;
  service_period_end: string | null;
  currency: string;
  net_cents: number;
  tax_cents: number;
  gross_cents: number;
  issuer_name: string | null;
  issuer_tax_number: string | null;
  issuer_vat_id: string | null;
  issuer_bank_account_holder: string | null;
  issuer_bank_iban: string | null;
  issuer_bank_bic: string | null;
  issuer_bank_name: string | null;
  /** Seller address snapshot (migration 0033); NULL on older invoices. */
  issuer_street: string | null;
  issuer_postal_code: string | null;
  issuer_city: string | null;
  issuer_country_code: string | null;
  recipient_name: string | null;
  recipient_street: string | null;
  recipient_postal_code: string | null;
  recipient_city: string | null;
  recipient_country_code: string | null;
  delivery_date: string | null;
  due_surcharge: number;
  language: string;
  legal_country_code: string;
  notes: string | null;
  s3_key: string | null;
  references_invoice_id: number | null;
  cancellation_reason: string | null;
  /** E-invoice BT-10 (Leitweg-ID / PO number); mandatory for XRechnung. */
  buyer_reference: string | null;
  /**
   * Zufluss date (§ 11 EStG): the day the payment arrived. Non-NULL exactly
   * while status = 'paid'; maintained by updateInvoiceStatus. Basis for the
   * EÜR period report (tax-reports.ts).
   */
  paid_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface InvoiceItem {
  id: number;
  invoice_id: number;
  project_id: number | null;
  time_entry_id: number | null;
  position: number;
  description: string;
  quantity: number;
  unit: string | null;
  tax_rate: number;
  unit_price_net_cents: number;
  line_total_net_cents: number;
  created_at: string;
  updated_at: string;
}

export interface TimeEntry {
  id: number;
  company_id: number;
  customer_id: number | null;
  project_id: number | null;
  entry_date: string;
  started_at: string | null;
  ended_at: string | null;
  duration_minutes: number | null;
  description: string | null;
  billable: number;
  /** Cloud: set = read-only copy of the caller's hours at a client. */
  source_entry_id?: number | null;
  /** Cloud: set = month approved; the server refuses edits until it is taken back. */
  approved_at?: string | null;
  /** Cloud: who booked it (others' entries are visible with the team_time grant). */
  user_id?: number;
  created_at: string;
  updated_at: string;
}

export interface Payment {
  id: number;
  invoice_id: number;
  payment_date: string;
  amount_cents: number;
  method: string | null;
  reference: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrganizationSettings {
  id: number;
  name: string;
  country: string;
  address: string;
  street: string;
  postal_code: string;
  city: string;
  email: string;
  phone_number: string;
  registering_id: string;
  bank_name: string;
  bank_iban: string;
  bank_account_holder: string;
  vatin: string;
  website: string;
  default_locale: string;
  default_legal_country: string;
  einvoice_format: EInvoiceFormat;
  datev_consultant_number: string;
  datev_client_number: string;
  datev_skr: string;
  datev_private_accounts: string;
  created_at: string;
  updated_at: string;
}

/**
 * COMP-3.a: Output format for issued invoices.
 *  - 'plain'     — pdf-lib PDF only (current behaviour, default).
 *  - 'zugferd'   — hybrid PDF/A-3 with embedded XML (planned in COMP-3.b).
 *  - 'xrechnung' — pure XRechnung XML (planned in COMP-3.b).
 *
 * The XML emitter lands in COMP-3.b; this enum only captures the user's
 * selection so it can be persisted and surfaced in the UI.
 */
export type EInvoiceFormat = "plain" | "zugferd" | "xrechnung";

export interface InvoiceSettings {
  id: number;
  currency: string;
  decimal_places: number;
  days_till_due: number;
  due_surcharge: number;
  notes: string;
  invoice_number_format: string;
  invoice_number_incrementor: number;
  company_logo_data_url: string | null;
  show_clankbook_footer: number;
  created_at: string;
  updated_at: string;
}

export interface VatTax {
  id: number;
  name: string;
  description: string;
  goods_value_percent: number;
  created_at: string;
  updated_at: string;
}

export interface IncomingInvoice {
  id: number;
  company_id: number;
  supplier_id: number | null;
  invoice_number: string | null;
  invoice_date: string;
  net_cents: number;
  tax_cents: number;
  gross_cents: number;
  status: string;
  // DAT-5.b (#66): the legacy `file_data` BLOB column is no longer exposed
  // on the type. New rows store their PDF in either S3 (`s3_key`) or on disk
  // (`local_path`). The column itself was dropped in migration 0023.
  file_name: string | null;
  file_type: string | null;
  s3_key: string | null;
  /**
   * Filesystem path under `<appdata>/incoming_invoices/` populated either by
   * the DAT-5.a backfill or by the no-S3 upload path in the UI. NULL on rows
   * that were evacuated to S3 and on rows with no file attached.
   */
  local_path: string | null;
  notes: string | null;
  /**
   * Abfluss date (§ 11 EStG): the day the bill was paid. Non-NULL exactly
   * while status = 'bezahlt'; maintained by updateIncomingInvoiceStatus /
   * createIncomingInvoice. Basis for the EÜR period report (tax-reports.ts).
   */
  paid_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface RecurringEntry {
  id: number;
  company_id: number;
  kind: "invoice" | "incoming";
  label: string;
  frequency: "weekly" | "monthly" | "quarterly" | "yearly";
  interval_count: number;
  next_run_date: string;
  end_date: string | null;
  active: number; // 0 | 1 — SQLite has no boolean
  payload: string; // JSON snapshot of the create-args, see recurring.ts
  last_run_date: string | null;
  created_at: string;
  updated_at: string;
}

export type AutoBackupStatus = "success" | "failure";

export interface S3Settings {
  id: number;
  enabled: number;
  endpoint_url: string;
  region: string;
  bucket_name: string;
  access_key_id: string;
  secret_access_key: string;
  path_prefix: string;
  auto_backup_enabled: number;
  last_auto_backup_at: string | null;
  last_auto_backup_status: AutoBackupStatus | null;
  last_auto_backup_error: string | null;
  created_at: string;
  updated_at: string;
}
