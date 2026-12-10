/// <reference types="bun" />
import { test, expect, describe } from "bun:test";

import {
  isClankbookError,
  parseClankbookError,
  messageFor,
  messageForUnknown,
  type ClankbookError,
  type ClankbookErrorKind,
} from "../../../src/lib/shared/errors";

// Single source of truth for the variant set the TS mirror claims to support.
// Keeping this list explicit (rather than reusing the type alias) is what makes
// the tests below catch silent drift between the Rust enum and the TS mirror.
const UNIT_KINDS: ReadonlyArray<ClankbookErrorKind> = [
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
];

const STRUCT_KINDS: ReadonlyArray<
  Extract<ClankbookError, { message: string }>["kind"]
> = ["IoError", "Unknown"];

describe("isClankbookError()", () => {
  test("accepts every unit variant shape", () => {
    for (const kind of UNIT_KINDS) {
      expect(isClankbookError({ kind })).toBe(true);
    }
  });

  test("accepts every struct variant shape", () => {
    for (const kind of STRUCT_KINDS) {
      expect(isClankbookError({ kind, message: "boom" })).toBe(true);
    }
  });

  test("rejects struct variant without message", () => {
    for (const kind of STRUCT_KINDS) {
      expect(isClankbookError({ kind })).toBe(false);
    }
  });

  test("rejects struct variant with non-string message", () => {
    expect(isClankbookError({ kind: "IoError", message: 42 })).toBe(false);
    expect(isClankbookError({ kind: "Unknown", message: null })).toBe(false);
  });

  test("rejects unknown kinds", () => {
    expect(isClankbookError({ kind: "NotARealVariant" })).toBe(false);
    expect(isClankbookError({ kind: "" })).toBe(false);
  });

  test("rejects non-objects and missing kind", () => {
    expect(isClankbookError(null)).toBe(false);
    expect(isClankbookError(undefined)).toBe(false);
    expect(isClankbookError("S3CredsInvalid")).toBe(false);
    expect(isClankbookError(42)).toBe(false);
    expect(isClankbookError({})).toBe(false);
    expect(isClankbookError({ kind: 123 })).toBe(false);
  });
});

describe("parseClankbookError()", () => {
  test("returns the input when it is already a ClankbookError", () => {
    const err: ClankbookError = { kind: "S3BucketMissing" };
    expect(parseClankbookError(err)).toBe(err);
  });

  test('parses the JSON shape produced by `serde(tag = "kind")` for unit variants', () => {
    // This is exactly what `serde_json::to_string(&ClankbookError::S3CredsInvalid)`
    // emits — see the Rust round-trip test in src-tauri/src/lib.rs.
    const json = '{"kind":"S3CredsInvalid"}';
    expect(parseClankbookError(json)).toEqual({ kind: "S3CredsInvalid" });
  });

  test('parses the JSON shape produced by `serde(tag = "kind")` for struct variants', () => {
    const json = '{"kind":"IoError","message":"file not found"}';
    expect(parseClankbookError(json)).toEqual({
      kind: "IoError",
      message: "file not found",
    });
  });

  test("falls back to Unknown for non-JSON strings", () => {
    const result = parseClankbookError("not json at all");
    expect(result).toEqual({ kind: "Unknown", message: "not json at all" });
  });

  test("falls back to Unknown for JSON that isn't a ClankbookError", () => {
    const result = parseClankbookError('{"foo":"bar"}');
    expect(result.kind).toBe("Unknown");
    // The original payload is preserved verbatim so it can be surfaced for
    // debugging instead of silently swallowed.
    expect((result as { message: string }).message).toBe('{"foo":"bar"}');
  });

  test("extracts message from Error instances", () => {
    const result = parseClankbookError(new Error("whoops"));
    expect(result).toEqual({ kind: "Unknown", message: "whoops" });
  });

  test("stringifies arbitrary objects into Unknown", () => {
    const result = parseClankbookError({ random: "shape" });
    expect(result.kind).toBe("Unknown");
    expect((result as { message: string }).message).toContain("random");
  });

  test("never throws on hostile input", () => {
    // A circular object cannot be JSON.stringified — the helper must still
    // produce a usable ClankbookError rather than propagating the TypeError.
    type Circular = { self?: Circular };
    const cyclic: Circular = {};
    cyclic.self = cyclic;
    expect(() => parseClankbookError(cyclic)).not.toThrow();
    const result = parseClankbookError(cyclic);
    expect(result.kind).toBe("Unknown");
    expect(typeof (result as { message: string }).message).toBe("string");
  });
});

describe("messageFor()", () => {
  test("returns a non-empty German message for every variant", () => {
    const samples: ReadonlyArray<ClankbookError> = [
      ...UNIT_KINDS.map((kind) => ({ kind }) as ClankbookError),
      { kind: "IoError", message: "disk full" },
      { kind: "Unknown", message: "ufo" },
    ];
    for (const err of samples) {
      const msg = messageFor(err);
      expect(typeof msg).toBe("string");
      expect(msg.length).toBeGreaterThan(0);
    }
  });

  test("interpolates the message field for struct variants", () => {
    expect(messageFor({ kind: "IoError", message: "EACCES" })).toContain(
      "EACCES",
    );
    expect(messageFor({ kind: "Unknown", message: "boom-42" })).toContain(
      "boom-42",
    );
  });

  test("returns the German wording for the seed S3 case", () => {
    // This is the failure mode the issue's verification step calls out
    // explicitly ("provoking an S3 cred failure shows the German messageFor(err)
    // text instead of the raw stringified error"). Pin the wording so a
    // future translation refactor doesn't silently regress it.
    const msg = messageFor({ kind: "S3CredsInvalid" });
    expect(msg).toContain("S3-Zugangsdaten");
    expect(msg).toContain("ungültig");
  });

  test("returns distinct messages for distinct kinds", () => {
    // Distinguishability is the whole point of the typed-error surface — if
    // two kinds collapse to the same string the UX gain is lost.
    const messages = new Set<string>();
    for (const kind of UNIT_KINDS) {
      messages.add(messageFor({ kind } as ClankbookError));
    }
    expect(messages.size).toBe(UNIT_KINDS.length);
  });
});

describe("messageForUnknown()", () => {
  test("composes parse + render for raw rejection values", () => {
    expect(messageForUnknown('{"kind":"S3BucketMissing"}')).toContain(
      "S3-Bucket",
    );
    expect(messageForUnknown(new Error("nope"))).toContain("nope");
    expect(messageForUnknown({ kind: "IoError", message: "x" })).toContain("x");
  });

  test("never throws regardless of input", () => {
    const hostile: unknown[] = [
      undefined,
      null,
      0,
      "",
      [],
      { kind: "NotReal" },
    ];
    for (const value of hostile) {
      expect(() => messageForUnknown(value)).not.toThrow();
      expect(typeof messageForUnknown(value)).toBe("string");
    }
  });
});
