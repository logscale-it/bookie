// Cloud mode: signed in to a clankbook-server, the ported db modules (companies,
// customers, projects, time entries) call its REST API instead of the local
// SQLite file, and every other local query refuses (see getDb), so local and
// cloud ids never mix.
//
// url and email live in localStorage, the session token in the OS keyring
// (loadCloudToken() fills `token` before the first cloud() call).

import { invoke } from "@tauri-apps/api/core";
import type { Area } from "$lib/team";
import { net } from "$lib/net.svelte";
import { toasts } from "$lib/ui/toasts.svelte";
import { t } from "$lib/i18n";
import { getStorageItem, removeStorageItem } from "$lib/storage";
import { isWeb } from "$lib/platform";

const KEY = "clankbook.cloud";
const LEGACY_KEY = "bookie.cloud";
const WEB_TOKEN_KEY = "clankbook.web.token";

export type CloudSession = { url: string; token: string; email: string };

let token: string | null = null;
/** Boot could not read the keyring: signed out although url/email are saved. */
export let keyringError = false;

/** url/email of the last session (prefills the login form), even without a token. */
export function savedAccount(): { url: string; email: string } | null {
  try {
    return JSON.parse(getStorageItem(KEY, LEGACY_KEY) ?? "null");
  } catch {
    return null;
  }
}

type BoundToken = { url: string; email: string; token: string };

function decodeStoredToken(raw: string | null, expected?: { url: string; email: string }): string | null {
  if (!raw) return null;
  if (raw.startsWith("{")) {
    try {
      const p = JSON.parse(raw) as Partial<BoundToken>;
      if (typeof p.token !== "string" || !p.token) return null;
      if (expected && (p.url !== expected.url || p.email !== expected.email)) return null;
      return p.token;
    } catch {
      return null;
    }
  }
  // Legacy raw token string (pre-binding): still accepted for the already-saved account.
  return raw;
}

function readWebToken(expected?: { url: string; email: string }): string | null {
  try {
    return decodeStoredToken(localStorage.getItem(WEB_TOKEN_KEY), expected);
  } catch {
    return null;
  }
}

export function cloud(): CloudSession | null {
  try {
    const s = JSON.parse(getStorageItem(KEY, LEGACY_KEY) ?? "null");
    if (!s || typeof s.url !== "string" || typeof s.email !== "string") return null;
    // In Web Mode, always read from localStorage directly so sign-out or account
    // switches in another tab take effect immediately instead of reusing a stale per-tab cache.
    const t = isWeb() ? (readWebToken(s) ?? s?.token ?? null) : (token ?? s?.token ?? null);
    return t ? { url: s.url, email: s.email, token: t } : null;
  } catch {
    return null; // no localStorage (tests) = local mode
  }
}

// Keep background browser tabs synchronized on Web Mode sign-out or account switch.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e: StorageEvent) => {
    if (!isWeb()) return;
    if (e.key === KEY || e.key === LEGACY_KEY || e.key === WEB_TOKEN_KEY || e.key === null) {
      token = null;
      if (!cloud()) location.reload();
    }
  });
}

// Keyring unavailable (e.g. no Secret Service on Linux): the token stays in
// memory only, so the session lasts until the app closes.
// In Web Mode (no OS keyring), persist the bearer token bound to {url, email} in localStorage.
async function storeToken(t: string | null, bind?: { url: string; email: string }): Promise<boolean> {
  token = t;
  const serialized = t === null ? null : bind ? JSON.stringify({ url: bind.url, email: bind.email, token: t }) : t;
  if (isWeb()) {
    try {
      if (serialized === null) localStorage.removeItem(WEB_TOKEN_KEY);
      else localStorage.setItem(WEB_TOKEN_KEY, serialized);
      return true;
    } catch {
      return false;
    }
  }
  try {
    await invoke("set_cloud_token", { token: serialized });
    return true;
  } catch (e) {
    console.warn("[cloud] keyring", e);
    return false;
  }
}

/** Persists a rotated session token returned after password or 2FA changes. */
export async function rotateToken(nextToken: string | undefined): Promise<void> {
  if (!nextToken || typeof nextToken !== "string") return;
  const cur = savedAccount();
  await storeToken(nextToken, cur ?? undefined);
}

/** Boot: loads the session token from the OS keyring (or web storage in browser); moves a legacy localStorage token there. */
export async function loadCloudToken(): Promise<void> {
  let s: { url: string; email: string; token?: string } | null;
  try {
    s = JSON.parse(getStorageItem(KEY, LEGACY_KEY) ?? "null");
  } catch {
    return;
  }
  if (!s) return;
  if (isWeb()) {
    if (s.token) {
      if (await storeToken(s.token, { url: s.url, email: s.email }))
        localStorage.setItem(KEY, JSON.stringify({ url: s.url, email: s.email }));
      return;
    }
    token = readWebToken({ url: s.url, email: s.email });
    return;
  }
  if (s.token) {
    // Strip it from localStorage only once the keyring holds it.
    if (await storeToken(s.token, { url: s.url, email: s.email }))
      localStorage.setItem(KEY, JSON.stringify({ url: s.url, email: s.email }));
    return;
  }
  try {
    const raw = await invoke<string | null>("get_cloud_token");
    const decoded = decodeStoredToken(raw, { url: s.url, email: s.email });
    if (raw && !decoded) {
      // Mismatched server/account binding: clear stale keyring entry instead of leaking it.
      await invoke("set_cloud_token", { token: null }).catch(() => {});
    }
    token = decoded;
  } catch (e) {
    keyringError = true;
    console.warn("[cloud] keyring", e);
  }
}

function signOut() {
  removeStorageItem(KEY, LEGACY_KEY);
  void storeToken(null);
}

export class CloudError extends Error {
  constructor(
    public status: number,
    public code: string,
    message = status === 402
      ? t("cloudErrors.unpaid")
      : status === 403
        ? t("cloudErrors.forbidden")
        : code === "conflict"
          ? t("cloudErrors.conflict")
          : code === "quota_exceeded"
            ? t("cloudErrors.quotaExceeded")
            : code === "too_many_requests"
              ? t("cloudErrors.tooManyRequests")
              : code === "ai_failed"
                ? t("cloudErrors.aiFailed")
                : code === "mail_failed"
                  ? t("cloudErrors.mailFailed")
                  : `Server: ${status} ${code}`,
  ) {
    super(message);
  }
}

// Optimistic concurrency: the updated_at of each row as last loaded, keyed by
// its item path (/api/customers/5, /api/company). A PATCH to that path echoes
// it as expected_updated_at; the server answers 409 conflict when someone else
// wrote since. Keeps pages unaware of it.
// ponytail: last load wins; a list refetched elsewhere while a form is open refreshes the stamp.
const seen = new Map<string, string>();

function remember(path: string, method: string, data: any) {
  path = path.split("?")[0];
  const rows = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : null;
  if (rows) {
    for (const r of rows) if (r?.updated_at && r.id != null) seen.set(`${path}/${r.id}`, r.updated_at);
  } else if (data?.updated_at) {
    seen.set(method === "POST" && data.id != null ? `${path}/${data.id}` : path, data.updated_at);
  }
}

async function request<T>(
  url: string,
  path: string,
  method: string,
  body?: unknown,
  token?: string,
): Promise<T> {
  // Session / company switch: stamps of the previous company must not leak into the next.
  // The local import rewrites company_settings: stamps loaded before it are stale.
  if (method !== "GET" && (!path.startsWith("/api/") || path === "/api/import")) seen.clear();
  const expected = method === "PATCH" ? seen.get(path) : undefined;
  if (expected && body && typeof body === "object" && !(body instanceof Blob))
    body = { ...body, expected_updated_at: expected };
  // A Blob/File goes as the raw body with its own type (e.g. a receipt), anything else as JSON.
  const raw = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(url + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": raw ? (body as Blob).type : "application/json" }),
      },
      body: body === undefined ? undefined : raw ? (body as Blob) : JSON.stringify(body),
    });
  } catch (e) {
    // Network failure (offline, server down, DNS): the shell shows one global bar.
    console.warn("[cloud]", e);
    net.offline = true;
    throw new CloudError(0, "offline", t("cloudErrors.offline"));
  }
  net.offline = false;
  const data = await res.json().catch(() => null);
  // Only "unauthorized" means the session is gone; a 401 invalid_credentials
  // (wrong current password on change / 2FA disable) must not sign out.
  if (res.status === 401 && token && data?.error === "unauthorized") {
    signOut();
    throw new CloudError(
      401,
      "session_expired",
      t("cloudErrors.sessionExpired"),
    );
  }
  if (res.status === 409 && data?.error === "conflict") {
    const err = new CloudError(409, "conflict");
    toasts.error(err.message, 0, {
      label: t("cloudErrors.reload"),
      run: () => location.reload(),
    });
    throw err;
  }
  if (!res.ok) throw new CloudError(res.status, data?.error ?? res.statusText);
  remember(path, method, data);
  return data as T;
}

export function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const c = cloud();
  if (!c) throw new Error(t("cloudErrors.notSignedIn"));
  return request<T>(c.url, path, method, body, c.token);
}

/** REST resource of clankbook-server (`/api/<name>`) in the shape the db modules return. */
export function resource<T>(name: string) {
  return {
    list: () => api<T[]>(`/api/${name}`),
    page: (limit: number, offset: number) =>
      api<{ rows: T[]; totalCount: number }>(
        `/api/${name}?limit=${limit}&offset=${offset}`,
      ),
    get: (id: number) =>
      api<T>(`/api/${name}/${id}`).catch((e) =>
        e instanceof CloudError && e.status === 404
          ? undefined
          : Promise.reject(e),
      ),
    create: async (data: object) =>
      (await api<{ id: number }>(`/api/${name}`, "POST", data)).id,
    update: async (id: number, data: object) =>
      void (await api(`/api/${name}/${id}`, "PATCH", data)),
    remove: async (id: number) =>
      void (await api(`/api/${name}/${id}`, "DELETE")),
  };
}

/** Unauthenticated call (register, password reset mail). */
export const publicApi = <T>(url: string, path: string, body: unknown) =>
  request<T>(url.replace(/\/+$/, ""), path, "POST", body);

/** The server takes a 6-digit TOTP as `code`, anything else as `recoveryCode`. */
export const secondFactor = (code: string) =>
  /^\d{6}$/.test(code.trim()) ? { code: code.trim() } : { recoveryCode: code };

/** Returns "mfa" when the account has 2FA and no code was given. */
export async function login(
  url: string,
  email: string,
  password: string,
  code?: string,
): Promise<"mfa" | void> {
  url = url.replace(/\/+$/, "");
  let r = await request<{ token?: string; mfaToken?: string }>(
    url,
    "/auth/login",
    "POST",
    { email, password },
  );
  if (r.mfaToken) {
    if (!code) return "mfa";
    r = await request(url, "/auth/login/totp", "POST", {
      mfaToken: r.mfaToken,
      ...secondFactor(code),
    });
  }
  if (typeof r.token !== "string" || !r.token.trim()) {
    throw new CloudError(502, "invalid_response", "Server returned no session token");
  }
  const stored = await storeToken(r.token, { url, email });
  if (!stored) {
    token = null;
    throw new Error("Could not store session token securely");
  }
  localStorage.setItem(KEY, JSON.stringify({ url, email }));
}

export async function logout(): Promise<void> {
  await api("/auth/logout", "POST", {}).catch(() => {}); // local sign-out even if the server is gone
  signOut();
}

export type Me = {
  user: { id: number; email: string; name: string; totpEnabled: boolean };
  activeCompanyId: number | null;
  /** The active company as the shell needs it; null without one. */
  active: {
    grants: Partial<Record<Area, "view" | "edit">>;
    logo: string | null;
    seats: number;
    /** Every member's name for labels; empty for subcontractors. */
    members: { id: number; name: string; role: "admin" | "member" | "subcontractor" }[];
  } | null;
  companies: {
    id: number;
    name: string;
    role: "admin" | "member" | "subcontractor";
    /** True while subscribed or in the trial. */
    paid: boolean;
    /** Set during the card-free trial without a subscription yet. */
    trialEndsAt?: string | null;
  }[];
  /** Open invitations to this address; accept by id (/api/invitations/accept). */
  invitations?: { id: number; company: string; role: "member" | "subcontractor" }[];
};
