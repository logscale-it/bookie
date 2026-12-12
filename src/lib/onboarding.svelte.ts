import { api, cloud } from '$lib/cloud';
import { listCompanies } from '$lib/db/companies';
import { listCustomers } from '$lib/db/customers';
import { listIncomingInvoices } from '$lib/db/incoming-invoices';
import { listAllInvoices } from '$lib/db/invoices';
import { getOrganizationSettings, getS3Settings } from '$lib/db/settings';
import type { OrganizationSettings } from '$lib/db/types';

export const ONBOARDING_DONE_KEY = 'clankbook.onboarding.done';
export const CHECKLIST_DISMISSED_KEY = 'clankbook.onboarding.checklist_dismissed';
export const MCP_CONFIGURED_KEY = 'clankbook.onboarding.mcp_configured';
export const DEMO_IDS_KEY = 'clankbook.demo.ids';
export const BACKUP_NUDGE_DISMISSED_KEY = 'clankbook.nudge.backup_dismissed';
export const AI_NUDGE_DISMISSED_KEY = 'clankbook.nudge.ai_dismissed';

export type DemoIds = {
	customerId: number;
	projectId: number;
	invoiceId: number;
};

export type MissingCompanyField = 'name' | 'address' | 'taxId' | 'iban';

export type ActivationStatus = {
	started: true;
	companyProfile: boolean;
	missingCompanyFields: MissingCompanyField[];
	firstInvoice: boolean;
	firstReceipt: boolean;
	clankerOrBackup: boolean;
	hasAnyData: boolean;
	completedCount: number;
	totalCount: 5;
};

function storageGet(key: string): string | null {
	try {
		return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
	} catch {
		return null;
	}
}

function storageSet(key: string, value: string): void {
	try {
		if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
	} catch {
		// ignore restricted storage contexts
	}
}

function storageRemove(key: string): void {
	try {
		if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
	} catch {
		// ignore restricted storage contexts
	}
}

export function readDemoIds(): DemoIds | null {
	const raw = storageGet(DEMO_IDS_KEY);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as Partial<DemoIds>;
		if (
			typeof parsed.customerId === 'number' &&
			typeof parsed.projectId === 'number' &&
			typeof parsed.invoiceId === 'number'
		) {
			return parsed as DemoIds;
		}
		return null;
	} catch {
		return null;
	}
}

export function writeDemoIds(ids: DemoIds | null): void {
	if (ids) {
		storageSet(DEMO_IDS_KEY, JSON.stringify(ids));
		onboarding.demoActive = true;
	} else {
		storageRemove(DEMO_IDS_KEY);
		onboarding.demoActive = false;
	}
}

export function isPlaceholderCompanyName(name: string | null | undefined): boolean {
	const trimmed = (name ?? '').trim();
	return !trimmed || trimmed === 'Standardfirma';
}

export function getMissingCompanyFields(
	org: Pick<
		OrganizationSettings,
		'name' | 'street' | 'postal_code' | 'city' | 'vatin' | 'registering_id' | 'bank_iban'
	>
): MissingCompanyField[] {
	const missing: MissingCompanyField[] = [];
	if (isPlaceholderCompanyName(org.name)) missing.push('name');
	if (!org.street.trim() || !org.postal_code.trim() || !org.city.trim()) missing.push('address');
	if (!org.vatin.trim() && !org.registering_id.trim()) missing.push('taxId');
	if (!org.bank_iban.trim()) missing.push('iban');
	return missing;
}

class OnboardingState {
	wizardOpen = $state(false);
	wizardChecked = $state(false);
	checklistDismissed = $state(storageGet(CHECKLIST_DISMISSED_KEY) === '1');
	demoActive = $state(readDemoIds() !== null);
	upgradeModalOpen = $state(false);
	backupNudgeDismissed = $state(storageGet(BACKUP_NUDGE_DISMISSED_KEY) === '1');
	aiNudgeDismissed = $state(storageGet(AI_NUDGE_DISMISSED_KEY) === '1');

	syncFromStorage(): void {
		this.checklistDismissed = storageGet(CHECKLIST_DISMISSED_KEY) === '1';
		this.demoActive = readDemoIds() !== null;
		this.backupNudgeDismissed = storageGet(BACKUP_NUDGE_DISMISSED_KEY) === '1';
		this.aiNudgeDismissed = storageGet(AI_NUDGE_DISMISSED_KEY) === '1';
	}

	openUpgradeModal(): void {
		this.upgradeModalOpen = true;
	}

	closeUpgradeModal(): void {
		this.upgradeModalOpen = false;
	}

	dismissBackupNudge(): void {
		storageSet(BACKUP_NUDGE_DISMISSED_KEY, '1');
		this.backupNudgeDismissed = true;
	}

	dismissAiNudge(): void {
		storageSet(AI_NUDGE_DISMISSED_KEY, '1');
		this.aiNudgeDismissed = true;
	}

	completeWizard(): void {
		storageSet(ONBOARDING_DONE_KEY, '1');
		this.wizardOpen = false;
		this.wizardChecked = true;
	}

	reopenWizard(): void {
		this.wizardOpen = true;
	}

	dismissChecklist(): void {
		storageSet(CHECKLIST_DISMISSED_KEY, '1');
		this.checklistDismissed = true;
	}

	showChecklist(): void {
		storageRemove(CHECKLIST_DISMISSED_KEY);
		this.checklistDismissed = false;
	}

	markMcpConfigured(): void {
		storageSet(MCP_CONFIGURED_KEY, '1');
	}
}

export const onboarding = new OnboardingState();

/**
 * Decides on first boot whether to open the focused First-Run Wizard.
 * Never interrupts cloud sessions, existing users with real data, or deep links.
 */
export async function evaluateFirstRun(): Promise<boolean> {
	onboarding.syncFromStorage();
	if (storageGet(ONBOARDING_DONE_KEY) === '1') {
		onboarding.wizardOpen = false;
		onboarding.wizardChecked = true;
		return false;
	}

	// Cloud users already authenticated (or seeded E2E sessions) skip the local wizard
	// and receive the contextual dashboard checklist instead if their workspace is empty.
	if (cloud()) {
		onboarding.completeWizard();
		return false;
	}

	try {
		const [org, companies, invoices] = await Promise.all([
			getOrganizationSettings(),
			listCompanies(),
			listAllInvoices({ limit: 1, offset: 0 })
		]);

		const hasOrg = !isPlaceholderCompanyName(org.name);
		const hasCompany = companies.some((c) => !isPlaceholderCompanyName(c.name));
		const [customers, incoming] =
			companies.length > 0
				? await Promise.all([
						listCustomers(companies[0].id),
						listIncomingInvoices(companies[0].id, { limit: 1, offset: 0 })
					])
				: [[], { rows: [], totalCount: 0 }];

		if (
			hasOrg ||
			hasCompany ||
			invoices.totalCount > 0 ||
			incoming.totalCount > 0 ||
			customers.length > 0
		) {
			onboarding.completeWizard();
			return false;
		}

		onboarding.wizardOpen = true;
		onboarding.wizardChecked = true;
		return true;
	} catch {
		onboarding.wizardOpen = false;
		onboarding.wizardChecked = true;
		return false;
	}
}

/** Computes live activation progress for the Endowed-Progress dashboard checklist (starts at 1/5). */
export async function loadActivationStatus(): Promise<ActivationStatus> {
	const [org, companies, invoices] = await Promise.all([
		getOrganizationSettings().catch(() => null),
		listCompanies().catch(() => []),
		listAllInvoices({ limit: 1, offset: 0 }).catch(() => ({ rows: [], totalCount: 0 }))
	]);
	const incomingCompanyId = cloud() ? 0 : companies[0]?.id;
	const incoming =
		incomingCompanyId !== undefined
			? await listIncomingInvoices(incomingCompanyId, { limit: 1, offset: 0 }).catch(() => ({
					rows: [],
					totalCount: 0
				}))
			: { rows: [], totalCount: 0 };

	const missingCompanyFields: MissingCompanyField[] = org
		? getMissingCompanyFields(org)
		: ['name', 'address', 'taxId', 'iban'];
	const companyProfile = missingCompanyFields.length === 0;
	const firstInvoice = invoices.totalCount > 0;
	const firstReceipt = incoming.totalCount > 0;

	let clankerOrBackup = storageGet(MCP_CONFIGURED_KEY) === '1';
	if (!clankerOrBackup) {
		if (cloud()) {
			const tokens = await api<unknown[]>('/api/tokens').catch(() => []);
			clankerOrBackup = tokens.length > 0;
		} else {
			const s3 = await getS3Settings(false).catch(() => null);
			clankerOrBackup = Boolean(s3?.enabled);
		}
	}

	const completedCount =
		1 +
		(companyProfile ? 1 : 0) +
		(firstInvoice ? 1 : 0) +
		(firstReceipt ? 1 : 0) +
		(clankerOrBackup ? 1 : 0);

	return {
		started: true,
		companyProfile,
		missingCompanyFields,
		firstInvoice,
		firstReceipt,
		clankerOrBackup,
		hasAnyData: firstInvoice || firstReceipt,
		completedCount,
		totalCount: 5
	};
}
