import { beforeEach, describe, expect, test } from "bun:test";
import { getStorageItem, removeStorageItem } from "../src/lib/storage";

const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

describe("legacy localStorage key migration", () => {
  beforeEach(() => store.clear());

  test("returns new key when present without touching legacy key", () => {
    store.set("clankbook.theme", "dark");
    store.set("bookie-theme", "light");
    expect(getStorageItem("clankbook.theme", "bookie-theme")).toBe("dark");
  });

  test("migrates legacy bookie key to clankbook key on first read", () => {
    store.set("bookie.cloud", '{"url":"https://clankbook.logscale-it.com"}');
    expect(getStorageItem("clankbook.cloud", "bookie.cloud")).toBe(
      '{"url":"https://clankbook.logscale-it.com"}',
    );
    expect(store.get("clankbook.cloud")).toBe(
      '{"url":"https://clankbook.logscale-it.com"}',
    );
    expect(store.has("bookie.cloud")).toBe(false);
  });

  test("removeStorageItem clears both current and legacy keys", () => {
    store.set("clankbook.ai", "{}");
    store.set("bookie.ai", "{}");
    removeStorageItem("clankbook.ai", "bookie.ai");
    expect(store.has("clankbook.ai")).toBe(false);
    expect(store.has("bookie.ai")).toBe(false);
  });
});
