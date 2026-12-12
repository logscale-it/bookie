import { afterEach, describe, expect, mock, test } from "bun:test";

// Mock Tauri modules so platform.ts can be tested in Bun without a native bridge.
const openerCalls: string[] = [];
const saveDialogCalls: unknown[] = [];
const writtenFiles: Array<{ path: string; bytes: Uint8Array }> = [];

mock.module("@tauri-apps/plugin-opener", () => ({
  openUrl: async (url: string) => {
    openerCalls.push(url);
  },
}));
mock.module("@tauri-apps/plugin-dialog", () => ({
  save: async (opts: unknown) => {
    saveDialogCalls.push(opts);
    return "/tmp/mock-saved.pdf";
  },
}));
mock.module("$lib/fs", () => ({
  writeBinaryFile: async (path: string, bytes: Uint8Array) => {
    writtenFiles.push({ path, bytes });
  },
}));

const { isTauri, isWeb, openExternal, saveFileBytes } = await import(
  "$lib/platform"
);

const origWindow = (globalThis as any).window;
const origDocument = (globalThis as any).document;
const origURL = globalThis.URL;

afterEach(() => {
  openerCalls.length = 0;
  saveDialogCalls.length = 0;
  writtenFiles.length = 0;
  if (origWindow === undefined) delete (globalThis as any).window;
  else (globalThis as any).window = origWindow;
  if (origDocument === undefined) delete (globalThis as any).document;
  else (globalThis as any).document = origDocument;
  globalThis.URL = origURL;
});

describe("platform runtime detection", () => {
  test("SSR / Bun (no window): neither Tauri nor Web", () => {
    delete (globalThis as any).window;
    expect(isTauri()).toBe(false);
    expect(isWeb()).toBe(false);
  });

  test("Tauri Desktop (window.__TAURI_INTERNALS__ present)", () => {
    (globalThis as any).window = { __TAURI_INTERNALS__: {} };
    expect(isTauri()).toBe(true);
    expect(isWeb()).toBe(false);
  });

  test("Web Browser (window present, no __TAURI_INTERNALS__)", () => {
    (globalThis as any).window = {};
    expect(isTauri()).toBe(false);
    expect(isWeb()).toBe(true);
  });
});

describe("openExternal", () => {
  test("uses @tauri-apps/plugin-opener in Tauri mode", async () => {
    (globalThis as any).window = { __TAURI_INTERNALS__: {} };
    await openExternal("https://clankbook.app");
    expect(openerCalls).toEqual(["https://clankbook.app"]);
  });

  test("uses window.open with noopener,noreferrer in Web mode", async () => {
    const opened: unknown[][] = [];
    (globalThis as any).window = {
      open: (...args: unknown[]) => {
        opened.push(args);
      },
    };
    await openExternal("https://clankbook.app/agb");
    expect(opened).toEqual([
      ["https://clankbook.app/agb", "_blank", "noopener,noreferrer"],
    ]);
    expect(openerCalls).toEqual([]);
  });
});

describe("saveFileBytes", () => {
  test("uses Tauri dialog + writeBinaryFile in Tauri mode", async () => {
    (globalThis as any).window = { __TAURI_INTERNALS__: {} };
    const payload = new Uint8Array([37, 80, 68, 70]);
    const res = await saveFileBytes("Rechnung-1.pdf", payload, {
      title: "PDF speichern",
      mimeType: "application/pdf",
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    expect(res).toBe("/tmp/mock-saved.pdf");
    expect(saveDialogCalls).toHaveLength(1);
    expect(writtenFiles).toHaveLength(1);
    expect(writtenFiles[0]!.path).toBe("/tmp/mock-saved.pdf");
    expect(Array.from(writtenFiles[0]!.bytes)).toEqual([37, 80, 68, 70]);
  });

  test("triggers browser Blob anchor download in Web mode", async () => {
    (globalThis as any).window = {};
    let clicked = false;
    let removed = false;
    const anchor: Record<string, any> = {
      style: {},
      click: () => {
        clicked = true;
      },
      remove: () => {
        removed = true;
      },
    };
    (globalThis as any).document = {
      createElement: () => anchor,
      body: { appendChild: () => {} },
    };
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let createdBlob: Blob | null = null;
    URL.createObjectURL = (b: Blob) => {
      createdBlob = b;
      return "blob:mock-1";
    };
    URL.revokeObjectURL = () => {};

    try {
      const payload = new Uint8Array([1, 2, 3, 4]);
      const res = await saveFileBytes("export.zip", payload, {
        mimeType: "application/zip",
      });
      expect(res).toBe("export.zip");
      expect(clicked).toBe(true);
      expect(removed).toBe(true);
      expect(anchor.download).toBe("export.zip");
      expect(anchor.href).toBe("blob:mock-1");
      expect(createdBlob).not.toBeNull();
      expect(createdBlob!.type).toBe("application/zip");
      expect(saveDialogCalls).toHaveLength(0);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
