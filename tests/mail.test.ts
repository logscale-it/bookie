import { afterAll, expect, mock, test } from "bun:test";

// Invoice mail: own SMTP server (Tauri smtp_send) in local mode, clankbook-server in cloud mode.
const invoked: { cmd: string; args: any }[] = [];
mock.module("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: unknown) => void invoked.push({ cmd, args }),
}));

const store = new Map<string, string>();
const saved = { localStorage: (globalThis as any).localStorage, fetch: globalThis.fetch };
afterAll(() => Object.assign(globalThis, saved));
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
const posted: { url: string; body: any }[] = [];
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  posted.push({ url, body: JSON.parse(init.body as string) });
  return Response.json({ ok: true });
}) as typeof fetch;

const { base64, saveSmtpConfig, sendInvoiceMail } = await import("$lib/mail");

// Larger than one fromCharCode chunk, every byte value.
const pdf = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
const mail = { to: "kunde@example.org", subject: "Rechnung RE-1", text: "Guten Tag", fileName: "Rechnung-RE-1", pdf };

test("base64 matches Buffer across chunk borders", () => {
  expect(base64(pdf)).toBe(Buffer.from(pdf).toString("base64"));
  expect(base64(new Uint8Array())).toBe("");
});

test("local mode: refuses without an SMTP server, then sends PDF and XML through smtp_send", async () => {
  await expect(sendInvoiceMail(1, mail)).rejects.toThrow();
  expect(invoked).toEqual([]);

  const smtp = { host: "smtp.example.com", port: 587, security: "starttls" as const, username: "u", fromName: "Firma", fromEmail: "buero@example.com" };
  saveSmtpConfig(smtp);
  await sendInvoiceMail(1, { ...mail, xml: new TextEncoder().encode("<xml/>") });
  expect(invoked).toEqual([{
    cmd: "smtp_send",
    args: { mail: { ...smtp, to: mail.to, subject: mail.subject, text: mail.text, attachments: [
      { filename: "Rechnung-RE-1.pdf", content: Buffer.from(pdf).toString("base64") },
      { filename: "Rechnung-RE-1.xml", content: btoa("<xml/>") },
    ] } },
  }]);
  expect(posted).toEqual([]);
});

test("cloud mode: posts the files to the server, never to the local SMTP server", async () => {
  store.set("clankbook.cloud", JSON.stringify({ url: "http://s", email: "e", token: "t" }));
  invoked.length = 0;
  await sendInvoiceMail(7, mail);
  expect(invoked).toEqual([]);
  expect(posted).toEqual([{
    url: "http://s/api/invoices/7/send",
    body: { to: mail.to, subject: mail.subject, text: mail.text, pdf: Buffer.from(pdf).toString("base64") },
  }]);
});
