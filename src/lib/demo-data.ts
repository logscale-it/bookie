import { cloud } from '$lib/cloud';
import { createCompany, listCompanies } from '$lib/db/companies';
import { getDb } from '$lib/db/connection';
import { createCustomer, deleteCustomer } from '$lib/db/customers';
import {
	createInvoice,
	deleteInvoice,
	getInvoiceById,
	syncInvoiceItems
} from '$lib/db/invoices';
import { createProject, deleteProject } from '$lib/db/projects';
import { getOrganizationSettings } from '$lib/db/settings';
import { readDemoIds, writeDemoIds, type DemoIds } from '$lib/onboarding.svelte';

function isoToday(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isoPlusDays(days: number): string {
	const d = new Date();
	d.setDate(d.getDate() + days);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Seeds a GoBD-safe sample workspace consisting of 1 sample client, 1 sample project,
 * and 1 editable DRAFT invoice (`status = 'draft'`). Drafts never touch the GoBD
 * immutability trigger or invoice_number_incrementor and can be cleanly removed in 1 click.
 */
export async function seedDemoWorkspace(): Promise<DemoIds> {
	const existing = readDemoIds();
	if (existing) {
		const inv = await getInvoiceById(existing.invoiceId).catch(() => undefined);
		if (inv) return existing;
	}

	const [companies, org] = await Promise.all([listCompanies(), getOrganizationSettings()]);
	let companyId: number;
	let company = companies[0];

	if (company) {
		companyId = company.id;
	} else {
		companyId = await createCompany({
			name: org.name.trim() || 'Musterbetrieb GmbH',
			legal_name: org.name.trim() || 'Musterbetrieb GmbH',
			street: org.street || null,
			postal_code: org.postal_code || null,
			city: org.city || null,
			country_code: org.default_legal_country || 'DE',
			tax_number: org.registering_id || null,
			vat_id: org.vatin || null,
			bank_account_holder: org.bank_account_holder || null,
			bank_iban: org.bank_iban || null,
			bank_bic: null,
			bank_name: org.bank_name || null
		});
		company = (await listCompanies())[0];
	}

	const customerId = await createCustomer({
		company_id: companyId,
		customer_number: 'DEMO-001',
		name: 'Nordlicht Studio GmbH (Muster)',
		contact_name: 'Anna Lindemann',
		email: 'buchhaltung@nordlicht-studio.example',
		phone: '+49 30 5550192',
		street: 'Torstraße 112',
		postal_code: '10119',
		city: 'Berlin',
		country_code: 'DE',
		vat_id: 'DE298765432',
		website: 'nordlicht-studio.example',
		type: 'kunde'
	});

	const projectId = await createProject({
		company_id: companyId,
		customer_id: customerId,
		project_number: 'PRJ-DEMO',
		name: 'Website & Automatisierung (Muster)',
		description: 'Beispielprojekt zum Testen von Zeiterfassung und Abrechnung',
		status: 'active',
		hourly_rate: 120,
		starts_on: isoToday(),
		ends_on: null
	});

	const issueDate = isoToday();
	const dueDate = isoPlusDays(14);
	// Net: (10 * 120) + (4 * 120) = 1680.00 EUR, VAT 19%: 319.20 EUR, Gross: 1999.20 EUR
	const netCents = 168_000;
	const taxCents = 31_920;
	const grossCents = netCents + taxCents;

	const invoiceId = await createInvoice({
		company_id: companyId,
		customer_id: customerId,
		project_id: projectId,
		invoice_number: 'ENTWURF-MUSTER-1',
		status: 'draft',
		issue_date: issueDate,
		due_date: dueDate,
		service_period_start: issueDate,
		service_period_end: issueDate,
		buyer_reference: null,
		currency: 'EUR',
		net_cents: netCents,
		tax_cents: taxCents,
		gross_cents: grossCents,
		issuer_name: org.name.trim() || company?.legal_name || company?.name || 'Musterbetrieb GmbH',
		issuer_tax_number: org.registering_id || company?.tax_number || null,
		issuer_vat_id: org.vatin || company?.vat_id || null,
		issuer_bank_account_holder: org.bank_account_holder || company?.bank_account_holder || null,
		issuer_bank_iban: org.bank_iban || company?.bank_iban || null,
		issuer_bank_bic: company?.bank_bic || null,
		issuer_bank_name: org.bank_name || company?.bank_name || null,
		issuer_street: org.street || company?.street || null,
		issuer_postal_code: org.postal_code || company?.postal_code || null,
		issuer_city: org.city || company?.city || null,
		issuer_country_code: org.default_legal_country || company?.country_code || 'DE',
		recipient_name: 'Nordlicht Studio GmbH (Muster)',
		recipient_street: 'Torstraße 112',
		recipient_postal_code: '10119',
		recipient_city: 'Berlin',
		recipient_country_code: 'DE',
		notes: 'Muster-Entwurf zum Testen von PDF/ZUGFeRD-Vorschau. Kann jederzeit rückstandsfrei entfernt werden.',
		s3_key: null,
		language: org.default_locale || 'de',
		legal_country_code: org.default_legal_country || 'DE',
		delivery_date: issueDate,
		due_surcharge: 0
	});

	await syncInvoiceItems(invoiceId, [
		{
			position: 1,
			description: 'Konzeption & Systemarchitektur',
			quantity: 10,
			unit: 'Std',
			unit_price_net_cents: 12_000,
			tax_rate: 19,
			line_total_net_cents: 120_000
		},
		{
			position: 2,
			description: 'ZUGFeRD & DATEV-Anbindung',
			quantity: 4,
			unit: 'Std',
			unit_price_net_cents: 12_000,
			tax_rate: 19,
			line_total_net_cents: 48_000
		}
	]);

	const ids: DemoIds = { customerId, projectId, invoiceId };
	writeDemoIds(ids);
	return ids;
}

/**
 * Cleanly removes sample draft records. Respects GoBD immutability: if the user
 * already issued the sample invoice, it is left untouched and reported back.
 */
export async function clearDemoWorkspace(): Promise<{ keptIssuedInvoice: boolean }> {
	const ids = readDemoIds();
	if (!ids) return { keptIssuedInvoice: false };

	let keptIssuedInvoice = false;
	try {
		const inv = await getInvoiceById(ids.invoiceId);
		if (inv) {
			if (inv.status === 'draft') {
				if (cloud()) {
					await deleteInvoice(ids.invoiceId);
				} else {
					// Local deleteInvoice() enforces §147 AO retention even on drafts.
					// Unissued sample drafts (ENTWURF-MUSTER-1) are not books-relevant and can be purged safely.
					const db = await getDb();
					await db.execute(
						"DELETE FROM invoices WHERE id = $1 AND status = 'draft' AND invoice_number = 'ENTWURF-MUSTER-1'",
						[ids.invoiceId]
					);
				}
			} else {
				keptIssuedInvoice = true;
			}
		}
	} catch {
		// already deleted or unreachable
	}

	if (!keptIssuedInvoice) {
		await deleteProject(ids.projectId).catch(() => {});
		await deleteCustomer(ids.customerId).catch(() => {});
	}

	writeDemoIds(null);
	return { keptIssuedInvoice };
}
