/**
 * Read a localStorage key, transparently migrating a legacy `bookie` key on
 * first read so existing installs keep their settings after the rename.
 */
export function getStorageItem(key: string, legacyKey: string): string | null {
  try {
    const val = localStorage.getItem(key);
    if (val !== null) return val;
    const legacy = localStorage.getItem(legacyKey);
    if (legacy !== null) {
      try {
        localStorage.setItem(key, legacy);
        localStorage.removeItem(legacyKey);
      } catch {
        // quota/read-only: still return the legacy value
      }
      return legacy;
    }
    return null;
  } catch {
    return null;
  }
}

export function removeStorageItem(key: string, legacyKey: string): void {
  try {
    localStorage.removeItem(key);
    localStorage.removeItem(legacyKey);
  } catch {
    // no localStorage (tests/SSR)
  }
}
