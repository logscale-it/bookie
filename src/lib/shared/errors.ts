/**
 * Frontend mirror of `ClankbookError` (defined in `src-tauri/src/lib.rs`).
 *
 * The Rust enum is serialized via `#[serde(tag = "kind")]`, which means every
 * variant — both unit and struct — is emitted as a JSON object with a `kind`
 * discriminant string. Struct variants additionally carry their fields
 * alongside `kind` (e.g. `{kind: "IoError", message: "..."}`).
 *
 * Tauri's command bridge resolves `Result<T, ClankbookError>::Err(e)` into a
 * rejected promise whose rejection value is the JSON-serialized `ClankbookError`.
 * In TypeScript that surfaces as either:
 *   - the parsed object itself (modern Tauri),
 *   - or a string holding the JSON (older bridges / event channels).
 * `parseClankbookError()` accepts either shape.
 *
 * Keep this file in lock-step with the Rust enum: every variant added there
 * must appear in `ClankbookErrorKind`, `ClankbookError`, and `messageFor()`.
 */

import { t, tp } from "../i18n";

export type ClankbookErrorKind =
  | "S3CredsInvalid"
  | "S3Unreachable"
  | "S3BucketMissing"
  | "S3EndpointInvalid"
  | "BackupCorrupt"
  | "BackupSidecarMismatch"
  | "BackupSidecarMissing"
  | "KeyringUnavailable"
  | "MigrationOutOfDate"
  | "InvoiceImmutable"
  | "IoError"
  | "Unknown";

/** Discriminated union mirroring the Rust `ClankbookError` enum. */
export type ClankbookError =
  | { kind: "S3CredsInvalid" }
  | { kind: "S3Unreachable" }
  | { kind: "S3BucketMissing" }
  | { kind: "S3EndpointInvalid" }
  | { kind: "BackupCorrupt" }
  | { kind: "BackupSidecarMismatch" }
  | { kind: "BackupSidecarMissing" }
  | { kind: "KeyringUnavailable" }
  | { kind: "MigrationOutOfDate" }
  | { kind: "InvoiceImmutable" }
  | { kind: "IoError"; message: string }
  | { kind: "Unknown"; message: string };

const ALL_KINDS: ReadonlySet<ClankbookErrorKind> = new Set([
  "S3CredsInvalid",
  "S3Unreachable",
  "S3BucketMissing",
  "S3EndpointInvalid",
  "BackupCorrupt",
  "BackupSidecarMismatch",
  "BackupSidecarMissing",
  "KeyringUnavailable",
  "MigrationOutOfDate",
  "InvoiceImmutable",
  "IoError",
  "Unknown",
]);

const STRUCT_KINDS: ReadonlySet<ClankbookErrorKind> = new Set([
  "IoError",
  "Unknown",
]);

/**
 * Type guard for objects that look like a `ClankbookError`. Accepts only objects
 * whose `kind` string matches a known variant; struct-variant kinds must
 * additionally carry a `message: string` field.
 */
export function isClankbookError(value: unknown): value is ClankbookError {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as { kind?: unknown; message?: unknown };
  if (typeof candidate.kind !== "string") return false;
  if (!ALL_KINDS.has(candidate.kind as ClankbookErrorKind)) return false;
  if (STRUCT_KINDS.has(candidate.kind as ClankbookErrorKind)) {
    return typeof candidate.message === "string";
  }
  return true;
}

/**
 * Parse an arbitrary rejection value into a `ClankbookError`. Accepts:
 *   - a `ClankbookError` object (returned as-is after validation),
 *   - a JSON string holding a serialized `ClankbookError`,
 *   - any other shape (returned as `{kind: "Unknown", message: <stringified>}`).
 *
 * Never throws; the fallback ensures call sites can render *something*.
 */
export function parseClankbookError(value: unknown): ClankbookError {
  if (isClankbookError(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (isClankbookError(parsed)) return parsed;
    } catch {
      /* fall through to Unknown */
    }
    return { kind: "Unknown", message: value };
  }
  if (value instanceof Error) {
    return { kind: "Unknown", message: value.message };
  }
  try {
    return { kind: "Unknown", message: JSON.stringify(value) ?? String(value) };
  } catch {
    return { kind: "Unknown", message: String(value) };
  }
}

/**
 * Return a user-facing message (current locale) for a `ClankbookError`.
 * The settings page (and any other error-rendering site) should call this
 * instead of stringifying the raw rejection.
 */
export function messageFor(err: ClankbookError): string {
  if (err.kind === "IoError" || err.kind === "Unknown") return tp(`errors.${err.kind}`, { message: err.message });
  return t(`errors.${err.kind}`);
}

/**
 * Convenience wrapper: parse + render in one call. Use this for the common
 * `catch (err) { feedback = messageForUnknown(err); }` pattern.
 */
export function messageForUnknown(value: unknown): string {
  return messageFor(parseClankbookError(value));
}
