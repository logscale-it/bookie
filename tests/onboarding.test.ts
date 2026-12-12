import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createTestDb, type TestDb } from "./db/harness";
import { __setDbForTesting } from "$lib/db/connection";
import { listCustomers } from "$lib/db/customers";
import { getInvoiceById, updateInvoiceStatus } from "$lib/db/invoices";
import { listProjects } from "$lib/db/projects";
import { saveOrganizationSettings } from "$lib/db/settings";
import {
  clearDemoWorkspace,
  seedDemoWorkspace,
} from "$lib/demo-data";
import {
  DEMO_IDS_KEY,
  ONBOARDING_DONE_KEY,
  evaluateFirstRun,
  getMissingCompanyFields,
  isPlaceholderCompanyName,
  loadActivationStatus,
  onboarding,
} from "$lib/onboarding.svelte";

// Minimal localStorage polyfill for Bun unit tests.
const store = new Map<string, string>();
const storageStub = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};

describe("onboarding & GoBD-safe demo seeder", () => {
  let testDb: TestDb;
  let origStorage: unknown;

  beforeEach(() => {
    origStorage = (globalThis as Record<string, unknown>).localStorage;
    (globalThis as Record<string, unknown>).localStorage = storageStub;
    store.clear();
    onboarding.wizardOpen = false;
    onboarding.wizardChecked = false;
    onboarding.syncFromStorage();
    testDb = createTestDb();
    __setDbForTesting(testDb);
  });

  afterEach(async () => {
    __setDbForTesting(null);
    await testDb.close();
    (globalThis as Record<string, unknown>).localStorage = origStorage;
  });

  test("identifies placeholder company names and missing § 14 UStG fields", () => {
    expect(isPlaceholderCompanyName("")).toBe(true);
    expect(isPlaceholderCompanyName("Standardfirma")).toBe(true);
    expect(isPlaceholderCompanyName("Studio Nord GmbH")).toBe(false);

    expect(
      getMissingCompanyFields({
        name: "Standardfirma",
        street: "",
        postal_code: "",
        city: "",
        vatin: "",
        registering_id: "",
        bank_iban: "",
      }),
    ).toEqual(["name", "address", "taxId", "iban"]);

    expect(
      getMissingCompanyFields({
        name: "Studio Nord GmbH",
        street: "Torstraße 1",
        postal_code: "10119",
        city: "Berlin",
        vatin: "DE123456789",
        registering_id: "",
        bank_iban: "DE89370400440532013000",
      }),
    ).toEqual([]);
  });

  test("opens wizard on fresh local DB and auto-skips when real data exists", async () => {
    expect(await evaluateFirstRun()).toBe(true);
    expect(onboarding.wizardOpen).toBe(true);

    // Completing persists the flag so subsequent boots never re-open it.
    onboarding.completeWizard();
    expect(store.get(ONBOARDING_DONE_KEY)).toBe("1");
    expect(await evaluateFirstRun()).toBe(false);

    // Clear flag, but add a real organization name -> auto-skips silently.
    store.delete(ONBOARDING_DONE_KEY);
    await saveOrganizationSettings({
      name: "Echte Firma GmbH",
      country: "Deutschland",
      address: "",
      street: "Hauptstr. 1",
      postal_code: "60311",
      city: "Frankfurt",
      email: "",
      phone_number: "",
      registering_id: "",
      bank_name: "",
      bank_iban: "DE89370400440532013000",
      bank_account_holder: "Echte Firma GmbH",
      vatin: "DE123456789",
      website: "",
      default_locale: "de",
      default_legal_country: "DE",
      einvoice_format: "zugferd",
      datev_consultant_number: "",
      datev_client_number: "",
      datev_skr: "03",
      datev_private_accounts: "",
    });
    expect(await evaluateFirstRun()).toBe(false);
    expect(onboarding.wizardOpen).toBe(false);
  });

  test("activation checklist starts with endowed progress (1/5) and tracks completion", async () => {
    const initial = await loadActivationStatus();
    expect(initial.completedCount).toBe(1);
    expect(initial.totalCount).toBe(5);
    expect(initial.hasAnyData).toBe(false);

    onboarding.markMcpConfigured();
    const afterMcp = await loadActivationStatus();
    expect(afterMcp.clankerOrBackup).toBe(true);
    expect(afterMcp.completedCount).toBe(2);
  });

  test("demo seeder creates only a draft invoice and removes cleanly without GoBD conflict", async () => {
    const ids = await seedDemoWorkspace();
    expect(store.get(DEMO_IDS_KEY)).toBeTruthy();
    expect(onboarding.demoActive).toBe(true);

    const inv = await getInvoiceById(ids.invoiceId);
    expect(inv?.status).toBe("draft");
    expect(inv?.gross_cents).toBe(199_920);

    const res = await clearDemoWorkspace();
    expect(res.keptIssuedInvoice).toBe(false);
    expect(onboarding.demoActive).toBe(false);
    expect(await getInvoiceById(ids.invoiceId)).toBeUndefined();
    expect(await listCustomers(inv!.company_id)).toHaveLength(0);
    expect(await listProjects(inv!.company_id)).toHaveLength(0);
  });

  test("demo cleanup respects GoBD immutability if the user issued the sample invoice", async () => {
    const ids = await seedDemoWorkspace();
    await updateInvoiceStatus(ids.invoiceId, "draft", "sent");

    const res = await clearDemoWorkspace();
    expect(res.keptIssuedInvoice).toBe(true);
    expect(onboarding.demoActive).toBe(false);
    const inv = await getInvoiceById(ids.invoiceId);
    expect(inv?.status).toBe("sent");
  });
});
