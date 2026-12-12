/**
 * Runtime environment detection & cross-platform helpers (Tauri Desktop vs Hosted Web App).
 *
 * `isTauri()` is true inside the native Tauri desktop app AND in existing Playwright E2E
 * tests that inject `tauri-shim.js` (which defines `window.__TAURI_INTERNALS__`).
 * `isWeb()` is true in standard browsers without a Tauri runtime (e.g. `app.clankbook.app`).
 * Both return false in SSR / Bun unit tests where `window` is undefined.
 */

import { save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { writeBinaryFile } from "$lib/fs";

export type FileFilter = { name: string; extensions: string[] };

export type SaveFileOptions = {
  title?: string;
  mimeType?: string;
  filters?: FileFilter[];
};

export type PickedFile = {
  name: string;
  bytes: Uint8Array;
  mimeType: string;
};

/** True inside the Tauri desktop shell (and shimmed desktop E2E tests). */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** True in a plain web browser (hosted Cloud Web App, no Tauri runtime). */
export function isWeb(): boolean {
  return typeof window !== "undefined" && !isTauri();
}

/** Opens an external HTTP(S) URL in the OS browser (Tauri) or a new tab (Web). */
export async function openExternal(url: string): Promise<void> {
  if (isWeb()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await openUrl(url);
}

/**
 * Saves binary data to disk via native Save dialog in Tauri, or triggers a
 * browser file download in Web Mode. Returns the chosen path / file name, or
 * `null` if the user cancelled.
 */
export async function saveFileBytes(
  defaultName: string,
  bytes: Uint8Array,
  opts?: SaveFileOptions,
): Promise<string | null> {
  if (isWeb()) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], {
      type: opts?.mimeType ?? "application/octet-stream",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = defaultName;
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    try {
      a.click();
    } finally {
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
    return defaultName;
  }

  const filePath = await save({
    title: opts?.title,
    defaultPath: defaultName,
    filters: opts?.filters,
  });
  if (!filePath) return null;
  await writeBinaryFile(filePath, bytes);
  return filePath;
}

/**
 * Prompts the user to pick a single file in Web Mode via a hidden `<input type="file">`.
 * Returns `null` if cancelled or invoked outside a browser DOM.
 */
export function pickBrowserFile(accept?: string): Promise<PickedFile | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    if (accept) input.accept = accept;
    input.style.display = "none";

    let settled = false;
    const finish = (value: PickedFile | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(value);
    };

    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return finish(null);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        finish({
          name: file.name,
          bytes,
          mimeType: file.type || "application/octet-stream",
        });
      } catch {
        finish(null);
      }
    });
    input.addEventListener("cancel", () => finish(null));

    document.body.appendChild(input);
    input.click();
  });
}
