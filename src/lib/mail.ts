// Invoice mail. Cloud mode: clankbook-server sends it as "<company> via Clankbook"
// with the company as reply address (POST /api/invoices/:id/send). Local mode:
// the user's own SMTP server (Einstellungen → E-Mail); its settings live in
// localStorage, the password in the OS keyring and never comes back into JS.

import { invoke } from "@tauri-apps/api/core";
import { api, cloud, CloudError } from "$lib/cloud";
import { t } from "$lib/i18n";
import { isWeb } from "$lib/platform";
import { session } from "$lib/session.svelte";
import { getStorageItem } from "$lib/storage";

const KEY = "clankbook.smtp";
const LEGACY_KEY = "bookie.smtp";

export type SmtpConfig = {
  host: string;
  port: number;
  /** "starttls" (port 587) or "tls" (TLS from the first byte, port 465). */
  security: "starttls" | "tls";
  /** Empty: no login. */
  username: string;
  fromName: string;
  fromEmail: string;
};

/** The saved SMTP server, or null when none was set up. */
export function smtpConfig(): SmtpConfig | null {
  try {
    const c = JSON.parse(getStorageItem(KEY, LEGACY_KEY) ?? "null");
    return c?.host && c.fromEmail ? c : null;
  } catch {
    return null;
  }
}

export const saveSmtpConfig = (c: SmtpConfig) =>
  localStorage.setItem(KEY, JSON.stringify(c));

/** Stores the password in the keyring, or deletes it with null. */
export const setSmtpPassword = (password: string | null) =>
  invoke("set_smtp_password", { password });

type Attachment = { filename: string; content: string };

export const sendSmtp = (
  c: SmtpConfig,
  mail: {
    to: string;
    subject: string;
    text: string;
    attachments?: Attachment[];
  },
) => invoke<void>("smtp_send", { mail: { attachments: [], ...c, ...mail } });

/** In chunks: spreading a whole PDF into fromCharCode overflows the stack. */
export function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export type InvoiceMail = {
  to: string;
  subject: string;
  text: string;
  /** Attachment name without extension (local mode; the server names its own). */
  fileName: string;
  pdf: Uint8Array;
  /** XRechnung: the XML original next to the visual PDF. */
  xml?: Uint8Array;
};

export async function sendInvoiceMail(
  invoiceId: number,
  m: InvoiceMail,
): Promise<void> {
  const pdf = base64(m.pdf);
  const xml = m.xml && base64(m.xml);
  const { to, subject, text } = m;
  if (cloud()) {
    await api(`/api/invoices/${invoiceId}/send`, "POST", {
      to,
      subject,
      text,
      pdf,
      xml,
    });
    return;
  }
  // Never silently fall back to local SMTP when the app is in cloud mode or Web Mode
  // (e.g. after a background 401 sign-out cleared the cloud token).
  if (isWeb() || session.me !== null) {
    throw new CloudError(401, "session_expired", t("cloudErrors.sessionExpired"));
  }
  const c = smtpConfig();
  if (!c) throw new Error(t("invoiceForm.mailNotConfigured"));
  await sendSmtp(c, {
    to,
    subject,
    text,
    attachments: [
      { filename: `${m.fileName}.pdf`, content: pdf },
      ...(xml ? [{ filename: `${m.fileName}.xml`, content: xml }] : []),
    ],
  });
}
