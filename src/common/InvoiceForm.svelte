<script lang="ts">
	import TextInput from './TextInput.svelte';
	import DateInput from './DateInput.svelte';
	import Select from './Select.svelte';
	import Dialog from './Dialog.svelte';
	import QuickCustomerModal from './QuickCustomerModal.svelte';
	import CompanyQuickSetupBanner from './CompanyQuickSetupBanner.svelte';
	import ContextualCloudNudge from './ContextualCloudNudge.svelte';
	import { createCompany, listCompanies } from '$lib/db/companies';
	import { listClients } from '$lib/db/customers';
	import {
		getInvoiceSettings,
		getOrganizationSettings,
		getS3Settings,
		listVatTaxes
	} from '$lib/db/settings';
	import { uploadFile, uploadInvoicePdf, presignDownloadUrl } from '$lib/s3/client';
	import type { Company, Customer, Invoice, VatTax } from '$lib/db/types';
	import { cloud, CloudError } from '$lib/cloud';
	import { can, session } from '$lib/session.svelte';
	import { sendInvoiceMail, smtpConfig } from '$lib/mail';
	import { generateInvoiceHtml, type InvoicePdfData } from '$lib/pdf/invoice-pdf';
	import { generateInvoiceNumber as formatInvoiceNumber } from '$lib/invoice-number';
	import { messageForUnknown } from '$lib/shared/errors';
	import { saveFileBytes } from '$lib/platform';
	import { t, tp, translations, translationsFor, LOCALE_LABELS, type Locale } from '$lib/i18n';
	import { LEGAL_COUNTRIES, type LegalCountry } from '$lib/legal';
	import { computeInvoiceTotals, lineTotal, toCents } from '$lib/shared/invoice-totals';
	import { buildInvoiceXmlData } from '$lib/einvoice/build';
	import { describeIssue } from '$lib/einvoice/format';
	import { hasErrors, validateInvoiceXmlData, type EInvoiceIssue } from '$lib/einvoice/validate';
	import { isSaveKey } from '$lib/ui/shortcut';

	type LineItem = {
		id?: number;
		description: string;
		quantity: string;
		unit_price_net: string;
		tax_rate: string;
	};

	type Props = {
		mode: 'create' | 'edit';
		initialInvoiceNumber?: string;
		initialCustomerId?: string;
		initialCurrency?: string;
		initialIssueDate?: string;
		initialDueDate?: string;
		initialDueSurcharge?: string;
		initialServicePeriodStart?: string;
		initialServicePeriodEnd?: string;
		initialBuyerReference?: string;
		initialDeliveryDate?: string;
		initialNotes?: string;
		initialItems?: LineItem[];
		initialStatus?: string;
		initialS3Key?: string | null;
		initialLanguage?: string;
		initialLegalCountry?: string;
		onSave: (data: SaveData) => Promise<void>;
		onS3KeyUpdate?: (s3Key: string) => void;
		readonly?: boolean;
		/** The issued invoice; its issuer/recipient snapshot goes on the PDF and e-invoice. */
		snapshot?: Invoice | null;
	};

	export type SaveData = {
		company: Company;
		customer: Customer | undefined;
		customerId: number;
		invoiceNumber: string;
		currency: string;
		issueDate: string;
		dueDate: string;
		dueSurcharge: number;
		servicePeriodStart: string;
		servicePeriodEnd: string;
		buyerReference: string;
		deliveryDate: string;
		notes: string;
		language: string;
		legalCountry: string;
		items: LineItem[];
		subtotal: number;
		taxTotal: number;
		grossTotal: number;
		taxGroups: Array<{ label: string; rate: number; netAmount: number; amount: number }>;
	};

	let {
		mode,
		initialInvoiceNumber = '',
		initialCustomerId = '',
		initialCurrency = '',
		initialIssueDate = '',
		initialDueDate = '',
		initialDueSurcharge = '0',
		initialServicePeriodStart = '',
		initialServicePeriodEnd = '',
		initialBuyerReference = '',
		initialDeliveryDate = '',
		initialNotes = '',
		initialItems = [],
		initialStatus = 'draft',
		initialS3Key = null,
		initialLanguage = '',
		initialLegalCountry = '',
		onSave,
		onS3KeyUpdate,
		readonly = false,
		snapshot = null
	}: Props = $props();

	const emptyItem = (): LineItem => ({
		description: '',
		quantity: '1',
		unit_price_net: '',
		tax_rate: '19'
	});

	let company = $state<Company | null>(null);
	let customers = $state<Customer[]>([]);
	let vatTaxes = $state<VatTax[]>([]);
	let orgSettings = $state({ name: '', country: '', address: '', street: '', postal_code: '', city: '', email: '', phone_number: '', registering_id: '', bank_name: '', bank_iban: '', bank_account_holder: '', vatin: '', website: '', default_locale: '', default_legal_country: '', einvoice_format: 'plain' as 'plain' | 'zugferd' | 'xrechnung' });
	let invoiceSettings = $state({ currency: 'EUR', decimal_places: 2, days_till_due: 14, due_surcharge: 0, notes: '', invoice_number_format: 'RE-{YYYY}-{COUNT}', invoice_number_incrementor: 1, company_logo_data_url: null as string | null, show_clankbook_footer: 1 });

	let loading = $state(true);
	let saving = $state(false);
	let showPreview = $state(false);
	let previewHtml = $state('');
	let quickCustomerOpen = $state(false);
	let advancedOpen = $state(false);

	let customerId = $state('');
	let invoiceNumber = $state('');
	let currency = $state('EUR');
	let issueDate = $state('');
	let dueDate = $state('');
	let dueSurcharge = $state('0');
	let servicePeriodStart = $state('');
	let servicePeriodEnd = $state('');
	let buyerReference = $state('');
	let deliveryDate = $state('');
	let notes = $state('');
	let language = $state('de');
	let legalCountry = $state('DE');
	let items = $state<LineItem[]>([emptyItem()]);

	const CURRENCIES = [
		{ value: 'EUR', label: 'EUR' },
		{ value: 'USD', label: 'USD' },
		{ value: 'GBP', label: 'GBP' },
		{ value: 'CHF', label: 'CHF' }
	];

	const localeOptions = Object.entries(LOCALE_LABELS).map(([value, label]) => ({ value, label }));
	const legalCountryOptions = LEGAL_COUNTRIES.map((c) => ({ value: c.value, label: c.label }));

	function today(): string {
		const d = new Date();
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	}

	function addDays(dateStr: string, days: number): string {
		const d = new Date(dateStr);
		d.setDate(d.getDate() + days);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	}

	const totals = $derived(computeInvoiceTotals(items));
	const subtotal = $derived(totals.subtotal);
	const taxGroups = $derived(
		totals.taxGroups.map((g) => {
			const vat = vatTaxes.find((v) => v.goods_value_percent === g.rate);
			return { ...g, label: vat ? `${vat.name} ${g.rate}%` : `Steuer ${g.rate}%` };
		})
	);
	const taxTotal = $derived(totals.taxTotal);
	const grossTotal = $derived(totals.grossTotal);

	const vatOptions = $derived(
		vatTaxes.map((v) => ({ value: String(v.goods_value_percent), label: `${v.name} ${v.goods_value_percent}%` }))
	);

	const customerOptions = $derived(
		customers.map((c) => ({ value: String(c.id), label: c.name }))
	);

	const isEditable = $derived(!readonly && (initialStatus === 'draft' || mode === 'create'));

	$effect(() => {
		// A failed load (e.g. 403 on settings) must not leave the form spinning forever.
		loadData().catch((e) => {
			pdfError = messageForUnknown(e);
			loading = false;
		});
	});

	async function loadData() {
		loading = true;
		const [companies, org, inv, vats] = await Promise.all([
			listCompanies(),
			getOrganizationSettings(),
			getInvoiceSettings(),
			listVatTaxes()
		]);
		orgSettings = org;
		invoiceSettings = inv;
		vatTaxes = vats;
		if (companies.length > 0) {
			company = companies[0];
			customers = await listClients(company.id);
		}
		if (
			initialBuyerReference ||
			initialServicePeriodStart ||
			initialServicePeriodEnd ||
			(initialDueSurcharge && initialDueSurcharge !== '0')
		) {
			advancedOpen = true;
		}

		if (mode === 'create') {
			issueDate = today();
			dueDate = addDays(issueDate, invoiceSettings.days_till_due);
			deliveryDate = issueDate;
			currency = invoiceSettings.currency;
			dueSurcharge = String(invoiceSettings.due_surcharge);
			notes = invoiceSettings.notes || '';
			language = orgSettings.default_locale || 'de';
			legalCountry = orgSettings.default_legal_country || 'DE';
			invoiceNumber = formatInvoiceNumber(
				invoiceSettings.invoice_number_format,
				invoiceSettings.invoice_number_incrementor
			);
			if (vatTaxes.length > 0) {
				items = [{ ...emptyItem(), tax_rate: String(vatTaxes[0].goods_value_percent) }];
			}
		} else {
			customerId = initialCustomerId;
			invoiceNumber = initialInvoiceNumber;
			currency = initialCurrency || 'EUR';
			issueDate = initialIssueDate;
			dueDate = initialDueDate || '';
			dueSurcharge = initialDueSurcharge;
			servicePeriodStart = initialServicePeriodStart;
			servicePeriodEnd = initialServicePeriodEnd;
			buyerReference = initialBuyerReference;
			deliveryDate = initialDeliveryDate || initialIssueDate;
			notes = initialNotes;
			language = initialLanguage || 'de';
			legalCountry = initialLegalCountry || 'DE';
			items = initialItems.length > 0 ? initialItems : [emptyItem()];
		}
		// Cloud drafts have no number yet (the server assigns it on issue): show the expected one.
		if (cloud() && !invoiceNumber) {
			invoiceNumber = formatInvoiceNumber(
				invoiceSettings.invoice_number_format,
				invoiceSettings.invoice_number_incrementor
			);
		}

		loading = false;
	}

	function addItem() {
		const defaultRate = vatTaxes.length > 0 ? String(vatTaxes[0].goods_value_percent) : '19';
		items = [...items, { ...emptyItem(), tax_rate: defaultRate }];
	}

	function removeItem(index: number) {
		if (items.length <= 1) return;
		items = items.filter((_, i) => i !== index);
	}

	function getSelectedCustomer(): Customer | undefined {
		return customers.find((c) => c.id === Number(customerId));
	}

	const formatAddress = (street?: string | null, postalCode?: string | null, city?: string | null) =>
		[street, [postalCode, city].filter(Boolean).join(' ')].filter(Boolean).join(', ');

	function buildPdfData(): InvoicePdfData {
		const customer = getSelectedCustomer();
		const companyAddress = company ? formatAddress(company.street, company.postal_code, company.city) : '';
		const issuerAddress = companyAddress || formatAddress(orgSettings.street, orgSettings.postal_code, orgSettings.city) || orgSettings.address;

		const recipientAddress = customer ? formatAddress(customer.street, customer.postal_code, customer.city) : '';

		return {
			language: language as Locale,
			legalCountry: legalCountry as LegalCountry,
			issuerName: company?.legal_name || orgSettings.name || company?.name || '',
			issuerAddress,
			issuerTaxNumber: company?.tax_number || orgSettings.registering_id,
			issuerVatId: company?.vat_id || orgSettings.vatin,
			issuerBankAccountHolder: company?.bank_account_holder || orgSettings.bank_account_holder || orgSettings.name,
			issuerBankName: company?.bank_name || orgSettings.bank_name,
			issuerBankIban: company?.bank_iban || orgSettings.bank_iban,
			issuerBankBic: company?.bank_bic || '',
			issuerEmail: orgSettings.email,
			issuerWebsite: orgSettings.website,
			issuerPhone: orgSettings.phone_number,
			logoDataUrl: invoiceSettings.company_logo_data_url,
			recipientName: customer?.name || '',
			recipientAddress,
			invoiceNumber,
			issueDate,
			dueDate,
			deliveryDate: deliveryDate || issueDate,
			overdueCharge: parseFloat(dueSurcharge) || 0,
			servicePeriodStart,
			servicePeriodEnd,
			currency,
			notes,
			items: items.map((item, i) => ({
				position: i + 1,
				description: item.description,
				quantity: parseFloat(item.quantity) || 0,
				unit: 'Stk',
				unitPriceNetCents: toCents(parseFloat(item.unit_price_net) || 0),
				taxRate: parseFloat(item.tax_rate) || 0,
				lineTotalNetCents: toCents(lineTotal(item))
			})),
			subtotalCents: toCents(subtotal),
			taxGroups: taxGroups.map((g) => ({
				label: g.label,
				rate: g.rate,
				netAmountCents: toCents(g.netAmount),
				amountCents: toCents(g.amount)
			})),
			totalCents: toCents(grossTotal),
			showClankbookFooter: invoiceSettings.show_clankbook_footer !== 0,
			...(snapshot ? snapshotPdfFields(snapshot) : {})
		};
	}

	function snapshotPdfFields(inv: Invoice): Partial<InvoicePdfData> {
		// Older invoices lack parts of the snapshot (addresses before migration 0033,
		// recipient on local ones): empty fields keep the live value.
		return Object.fromEntries(
			Object.entries({
				issuerName: inv.issuer_name,
				issuerAddress: formatAddress(inv.issuer_street, inv.issuer_postal_code, inv.issuer_city),
				issuerTaxNumber: inv.issuer_tax_number,
				issuerVatId: inv.issuer_vat_id,
				issuerBankAccountHolder: inv.issuer_bank_account_holder,
				issuerBankName: inv.issuer_bank_name,
				issuerBankIban: inv.issuer_bank_iban,
				issuerBankBic: inv.issuer_bank_bic,
				recipientName: inv.recipient_name,
				recipientAddress: formatAddress(inv.recipient_street, inv.recipient_postal_code, inv.recipient_city)
			}).filter(([, v]) => v)
		);
	}

	function togglePreview() {
		if (showPreview) {
			showPreview = false;
			return;
		}
		previewHtml = generateInvoiceHtml(buildPdfData());
		showPreview = true;
	}

	let pdfError = $state('');
	let pdfSuccess = $state('');
	let pdfLoading = $state(false);
	let s3Key = $state<string | null>(null);
	$effect(() => { s3Key = initialS3Key ?? null; });
	let linkCopying = $state(false);

	function validatePdfData(data: InvoicePdfData): string[] {
		const missing: string[] = [];
		if (!data.issuerName) missing.push(t('invoiceForm.missingCompanyName'));
		if (!data.issuerAddress) missing.push(t('invoiceForm.missingCompanyAddress'));
		if (!data.issuerVatId?.trim() && !data.issuerTaxNumber?.trim()) missing.push(t('invoiceForm.missingVatId'));
		if (!data.recipientName) missing.push(t('invoiceForm.missingCustomerName'));
		if (!data.invoiceNumber) missing.push(t('invoiceForm.missingInvoiceNumber'));
		if (data.items.length === 0 || !data.items.some(i => i.description && i.unitPriceNetCents > 0)) missing.push(t('invoiceForm.missingLineItem'));
		return missing;
	}

	/** Structured data + pre-flight issues for the configured e-invoice format. */
	function prepareEInvoice(data: InvoicePdfData) {
		const format = orgSettings.einvoice_format;
		if (format === 'plain') return null;
		const xml = buildInvoiceXmlData(data, { org: orgSettings, company, customer: getSelectedCustomer(), buyerReference, snapshot });
		return { format, xml, issues: validateInvoiceXmlData(xml, format) };
	}

	function issueText(title: string, issues: EInvoiceIssue[]): string {
		return `${title}:\n• ${issues.map(describeIssue).join('\n• ')}`;
	}

	/** One click, one file: the PDF (hybrid for ZUGFeRD), or the XRechnung XML. */
	async function download(kind: 'pdf' | 'xml') {
		const data = buildPdfData();
		const missing = validatePdfData(data);
		if (missing.length > 0) {
			pdfError = `${t('invoiceForm.missingFields')}:\n• ${missing.join('\n• ')}`;
			return;
		}
		pdfError = '';
		pdfSuccess = '';

		const eInvoice = prepareEInvoice(data);
		if (eInvoice && hasErrors(eInvoice.issues)) {
			pdfError = issueText(t('einvoice.errorsTitle'), eInvoice.issues.filter((i) => i.severity === 'error'));
			return;
		}

		const safeNumber = invoiceNumber.replace(/[^a-zA-Z0-9\-_]/g, '-');
		// XRechnung: the XML is the legal original, the plain PDF only a visual copy.
		const format = kind === 'xml' ? 'xrechnung' : 'zugferd';
		const structured = eInvoice?.format === format ? eInvoice : null;
		if (kind === 'xml' && !structured) return;

		pdfLoading = true;
		try {
			let bytes: Uint8Array;
			let warnings: EInvoiceIssue[] = [];
			if (structured) {
				const { createEInvoice } = await import('$lib/einvoice/export');
				const file = await createEInvoice(data, structured.xml, format);
				bytes = file.bytes;
				warnings = file.warnings;
			} else {
				bytes = await (await import('$lib/pdf/invoice-pdf-writer')).createInvoicePdf(data);
			}
			const saved = await saveFileBytes(`Rechnung-${safeNumber}.${kind}`, bytes, {
				title: t(kind === 'xml' ? 'invoiceForm.downloadXml' : 'invoiceForm.savePdf'),
				mimeType: kind === 'xml' ? 'application/xml' : 'application/pdf',
				filters: [{ name: kind.toUpperCase(), extensions: [kind] }]
			});
			if (saved && warnings.length > 0) pdfSuccess = issueText(t('einvoice.warningsTitle'), warnings);
		} catch (err) {
			pdfError = `${t('invoiceForm.pdfError')}: ${messageForUnknown(err)}`;
		} finally {
			pdfLoading = false;
		}
	}

	// --- Mail an issued invoice ($lib/mail: clankbook-server in cloud mode, own SMTP server locally) ---
	let mailOpen = $state(false);
	let mailTo = $state('');
	let mailSubject = $state('');
	let mailText = $state('');
	let mailSending = $state(false);
	let smtpNudgeOpen = $state(false);
	// Cloud trial: the server sends its own fixed text (clankbook-server invoices.ts SEND_ROUTE).
	const mailFixed = $derived(!!cloud() && !!session.company?.trialEndsAt);

	function openMail() {
		pdfError = '';
		pdfSuccess = '';
		smtpNudgeOpen = false;
		if (!cloud() && !smtpConfig()) {
			smtpNudgeOpen = true;
			return;
		}
		const data = buildPdfData();
		// In the invoice's language, like the PDF.
		const tr = (translationsFor(data.language) ?? translations()).invoiceForm;
		const fill = (s: string) => s.replaceAll('{number}', invoiceNumber).replaceAll('{company}', data.issuerName);
		mailTo = getSelectedCustomer()?.email ?? '';
		mailSubject = fill(tr.mailSubjectDefault);
		mailText = fill(tr.mailTextDefault);
		mailOpen = true;
	}

	async function sendMail() {
		if (!snapshot) return;
		const data = buildPdfData();
		const missing = validatePdfData(data);
		const eInvoice = prepareEInvoice(data);
		mailOpen = false;
		if (missing.length > 0) {
			pdfError = `${t('invoiceForm.missingFields')}:\n• ${missing.join('\n• ')}`;
			return;
		}
		if (eInvoice && hasErrors(eInvoice.issues)) {
			pdfError = issueText(t('einvoice.errorsTitle'), eInvoice.issues.filter((i) => i.severity === 'error'));
			return;
		}
		mailSending = true;
		try {
			const { createEInvoice } = await import('$lib/einvoice/export');
			// Same files as the download: ZUGFeRD is the PDF itself, XRechnung an XML next to it.
			const pdf =
				eInvoice?.format === 'zugferd'
					? (await createEInvoice(data, eInvoice.xml, 'zugferd')).bytes
					: await (await import('$lib/pdf/invoice-pdf-writer')).createInvoicePdf(data);
			const xml = eInvoice?.format === 'xrechnung' ? (await createEInvoice(data, eInvoice.xml, 'xrechnung')).bytes : undefined;
			const to = mailTo.trim();
			await sendInvoiceMail(snapshot.id, {
				to,
				subject: mailSubject,
				text: mailText,
				fileName: `Rechnung-${invoiceNumber.replace(/[^a-zA-Z0-9\-_]/g, '-')}`,
				pdf,
				xml
			});
			pdfSuccess = tp('invoiceForm.mailSent', { to });
		} catch (err) {
			pdfError =
				err instanceof CloudError && err.code === 'too_many_requests'
					? t('invoiceForm.mailLimit')
					: `${t('invoiceForm.mailFailed')}: ${messageForUnknown(err)}`;
		} finally {
			mailSending = false;
		}
	}

	async function handleSave() {
		if (!customerId || !invoiceNumber.trim()) return;
		if (!company) return;
		saving = true;
		pdfError = '';
		pdfSuccess = '';

		await onSave({
			company,
			customer: getSelectedCustomer(),
			customerId: Number(customerId),
			invoiceNumber,
			currency,
			issueDate,
			dueDate,
			dueSurcharge: parseFloat(dueSurcharge) || 0,
			servicePeriodStart,
			servicePeriodEnd,
			buyerReference: buyerReference.trim(),
			deliveryDate: deliveryDate || issueDate,
			notes,
			language,
			legalCountry,
			items,
			subtotal,
			taxTotal,
			grossTotal,
			taxGroups
		});

		try {
			// S3 archival stays desktop-only for now (cloud has no S3 settings of its own yet).
			const s3Config = cloud() ? null : await getS3Settings();
			if (s3Config?.enabled) {
				const data = buildPdfData();
				const eInvoice = prepareEInvoice(data);
				// XRechnung is XML-only: S3 gets the XML (the legal original) next to the visual PDF.
				const pdfBytes =
					eInvoice?.format === 'zugferd'
						? (await (await import('$lib/einvoice/export')).createEInvoice(data, eInvoice.xml, 'zugferd')).bytes
						: await (await import('$lib/pdf/invoice-pdf-writer')).createInvoicePdf(data);
				const safeNumber = invoiceNumber.replace(/[^a-zA-Z0-9\-_]/g, '-');
				const key = await uploadInvoicePdf(s3Config, safeNumber, pdfBytes);
				s3Key = key;
				onS3KeyUpdate?.(key);
				if (eInvoice?.format === 'xrechnung') {
					// after the PDF, so an XML validation error does not cost the PDF upload
					const xml = await (await import('$lib/einvoice/export')).createEInvoice(data, eInvoice.xml, 'xrechnung');
					await uploadFile(s3Config, s3Config.path_prefix, `${safeNumber}.xml`, xml.bytes, 'application/xml');
				}
			}
		} catch (err) {
			pdfError = `${t('invoiceForm.s3UploadFailed')}: ${err instanceof Error ? err.message : err}`;
		}

		saving = false;
	}

	async function copySignedLink() {
		if (!s3Key) return;
		linkCopying = true;
		pdfError = '';
		pdfSuccess = '';
		try {
			const s3Config = await getS3Settings();
			const url = await presignDownloadUrl(s3Config, s3Key);
			await navigator.clipboard.writeText(url);
			pdfSuccess = t('invoiceForm.linkCopied');
		} catch (err) {
			pdfError = `${t('invoiceForm.linkCopyFailed')}: ${err instanceof Error ? err.message : err}`;
		} finally {
			linkCopying = false;
		}
	}

	// Line-item cells: quiet until hovered/focused, so the grid reads as a table.
	const cell =
		'w-full rounded-md border border-transparent bg-transparent px-2 py-1.5 text-sm text-zinc-900 outline-none transition duration-200 ease-spring hover:border-zinc-200 focus:border-accent-500 focus:bg-white focus:ring-4 focus:ring-accent-500/15 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-transparent dark:text-zinc-100 dark:hover:border-zinc-600 dark:focus:bg-zinc-700';
	const canSave = $derived(isEditable && !saving && !!customerId && !!invoiceNumber.trim());

	function onWindowKey(e: KeyboardEvent) {
		if (!isSaveKey(e) || !isEditable) return;
		e.preventDefault();
		if (canSave) handleSave();
	}

	function formatAmount(amount: number): string {
		return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(amount);
	}

	async function ensureCompanyForQuickAdd(): Promise<number> {
		if (company) return company.id;
		const companies = await listCompanies();
		if (companies.length > 0) {
			company = companies[0];
			return company.id;
		}
		const id = await createCompany({
			name: orgSettings.name.trim() || 'Standardfirma',
			legal_name: orgSettings.name.trim() || null,
			street: orgSettings.street || null,
			postal_code: orgSettings.postal_code || null,
			city: orgSettings.city || null,
			country_code: orgSettings.default_legal_country || 'DE',
			tax_number: orgSettings.registering_id || null,
			vat_id: orgSettings.vatin || null,
			bank_account_holder: orgSettings.bank_account_holder || null,
			bank_iban: orgSettings.bank_iban || null,
			bank_bic: null,
			bank_name: orgSettings.bank_name || null
		});
		const refreshed = await listCompanies();
		company = refreshed[0] ?? null;
		return id;
	}

	async function openQuickCustomer() {
		await ensureCompanyForQuickAdd();
		quickCustomerOpen = true;
	}

	async function handleQuickCustomerCreated(newId: number) {
		const cid = company?.id ?? (await ensureCompanyForQuickAdd());
		customers = await listClients(cid);
		customerId = String(newId);
	}

	async function refreshCompanyData() {
		const [companies, org] = await Promise.all([listCompanies(), getOrganizationSettings()]);
		orgSettings = org;
		if (companies.length > 0) company = companies[0];
	}
</script>

<svelte:window onkeydown={onWindowKey} />

<div class="flex gap-6" class:flex-col={!showPreview}>
	{#if loading}
		<div class="space-y-4" aria-busy="true" aria-label={t('invoiceForm.loadingData')}>
			<div class="skeleton h-40 w-full rounded-xl"></div>
			<div class="skeleton h-32 w-full rounded-xl"></div>
		</div>
	{:else}
		<!-- Form -->
		<div class="min-w-0 flex-1 space-y-6">
			{#if isEditable}
				<CompanyQuickSetupBanner {orgSettings} onUpdated={refreshCompanyData} />
			{/if}

			<div class="card space-y-3 p-5">
				<h2 class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">{t('invoiceForm.sectionDetails')}</h2>
				<!-- Row 1: Customer (+ inline quick-create), Invoice Number, Currency -->
				<div class="grid gap-3 md:grid-cols-3">
					<div class="space-y-1.5">
						<div class="flex items-end gap-2">
							<div class="min-w-0 flex-1">
								<Select
									bind:value={customerId}
									label={t('invoiceForm.selectCustomer')}
									options={customerOptions}
									placeholder={t('invoiceForm.selectCustomerPlaceholder')}
									disabled={!isEditable}
								/>
							</div>
							{#if isEditable}
								<button
									type="button"
									class="btn-secondary shrink-0 px-2.5 py-2 text-xs"
									onclick={openQuickCustomer}
									data-testid="quick-customer-open"
								>
									{t('onboarding.quickCustomerBtn')}
								</button>
							{/if}
						</div>
						{#if isEditable && customers.length === 0}
							<p class="text-xs text-zinc-500 dark:text-zinc-400">
								{t('onboarding.quickCustomerEmptyHint')}
								<button
									type="button"
									class="font-medium text-accent-600 hover:underline dark:text-accent-400"
									onclick={openQuickCustomer}
								>
									{t('onboarding.quickCustomerFirstBtn')}
								</button>
							</p>
						{/if}
					</div>
					<TextInput bind:value={invoiceNumber} label={t('invoiceForm.invoiceNumber')} disabled={!isEditable || !!cloud()} />
					<Select bind:value={currency} label={t('invoiceForm.currency')} options={CURRENCIES} disabled={!isEditable} />
				</div>

				<!-- Row 2: Core Dates -->
				<div class="grid gap-3 md:grid-cols-2">
					<DateInput bind:value={issueDate} label={t('invoiceForm.issueDate')} disabled={!isEditable} />
					<DateInput bind:value={dueDate} label={t('invoiceForm.dueDate')} disabled={!isEditable} />
				</div>

				<!-- Progressive disclosure: less-common & statutory edge-case fields -->
				<details
					bind:open={advancedOpen}
					class="rounded-lg border border-zinc-200/70 bg-zinc-50/50 px-3.5 py-2.5 dark:border-zinc-700/60 dark:bg-zinc-900/30"
				>
					<summary class="cursor-pointer select-none text-xs font-medium text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">
						{t('onboarding.advancedDetailsToggle')}
					</summary>
					<div class="mt-3 space-y-3">
						<div class="grid gap-3 md:grid-cols-4">
							<DateInput bind:value={deliveryDate} label={t('invoiceForm.deliveryDate')} disabled={!isEditable} />
							<DateInput bind:value={servicePeriodStart} label={t('invoiceForm.servicePeriodFrom')} disabled={!isEditable} />
							<DateInput bind:value={servicePeriodEnd} label={t('invoiceForm.servicePeriodTo')} disabled={!isEditable} />
							<div class="flex flex-col gap-1">
								<TextInput bind:value={dueSurcharge} label={t('invoiceForm.overdueInterest')} type="number" placeholder="0" disabled={!isEditable} />
								<span class="text-right text-[10px] text-zinc-400">% p.a.</span>
							</div>
						</div>
						<div class="grid gap-3 md:grid-cols-3">
							<Select bind:value={language} label={t('invoiceForm.language')} options={localeOptions} disabled={!isEditable} />
							<Select bind:value={legalCountry} label={t('invoiceForm.legalCountry')} options={legalCountryOptions} disabled={!isEditable} />
							<TextInput bind:value={buyerReference} label={t('invoiceForm.buyerReference')} placeholder="04011000-12345-34" disabled={!isEditable} />
						</div>
					</div>
				</details>
			</div>

			{#if company}
				<QuickCustomerModal
					bind:open={quickCustomerOpen}
					companyId={company.id}
					onCreated={handleQuickCustomerCreated}
				/>
			{/if}

			<!-- Line items -->
			<div class="table-card">
				<div class="flex items-center justify-between px-5 pb-2 pt-4">
					<h2 class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">{t('invoiceForm.sectionItems')}</h2>
					<span class="text-xs tabular-nums text-zinc-400">{items.length}</span>
				</div>
				<div
					class="grid border-y border-zinc-200/80 bg-zinc-50 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400"
					style="grid-template-columns: minmax(0,1fr) 100px 120px 140px 120px 40px"
				>
					<div class="px-4 py-2">{t('invoiceForm.description')}</div>
					<div class="px-3 py-2 text-right">{t('invoiceForm.quantity')}</div>
					<div class="px-3 py-2 text-right">{t('invoiceForm.unitPrice')}</div>
					<div class="px-3 py-2">{t('invoiceForm.taxPercent')}</div>
					<div class="px-4 py-2 text-right">{t('invoiceForm.total')}</div>
					<div class="px-3 py-2"></div>
				</div>

				{#each items as item, i}
					<div
						class="group grid items-center border-b border-zinc-100 transition-colors duration-200 ease-spring hover:bg-zinc-50/60 dark:border-zinc-700/70 dark:hover:bg-zinc-700/20"
						style="grid-template-columns: minmax(0,1fr) 100px 120px 140px 120px 40px"
					>
						<div class="px-2 py-1.5">
							<input
								type="text"
								bind:value={item.description}
								aria-label="{t('invoiceForm.description')} {i + 1}"
								placeholder="{t('invoiceForm.description')}…"
								disabled={!isEditable}
								class={cell}
							/>
						</div>
						<div class="px-2 py-1.5">
							<input
								type="number"
								bind:value={item.quantity}
								aria-label="{t('invoiceForm.quantity')} {i + 1}"
								min="0"
								step="1"
								disabled={!isEditable}
								class="{cell} text-right tabular-nums"
							/>
						</div>
						<div class="px-2 py-1.5">
							<input
								type="number"
								bind:value={item.unit_price_net}
								aria-label="{t('invoiceForm.unitPrice')} {i + 1}"
								min="0"
								step="0.01"
								placeholder="0,00"
								disabled={!isEditable}
								class="{cell} text-right tabular-nums"
							/>
						</div>
						<div class="px-2 py-1.5">
							{#if vatOptions.length > 0}
								<select
									bind:value={item.tax_rate}
									aria-label="{t('invoiceForm.taxPercent')} {i + 1}"
									disabled={!isEditable}
									class="{cell} cursor-pointer dark:[&>option]:bg-zinc-800"
								>
									{#each vatOptions as opt}
										<option value={opt.value}>{opt.label}</option>
									{/each}
								</select>
							{:else}
								<input
									type="number"
									bind:value={item.tax_rate}
									aria-label="{t('invoiceForm.taxPercent')} {i + 1}"
									min="0"
									step="1"
									placeholder="19"
									disabled={!isEditable}
									class="{cell} tabular-nums"
								/>
							{/if}
						</div>
						<div class="px-4 py-1.5 text-right text-sm font-medium tabular-nums text-zinc-800 dark:text-zinc-100">
							{formatAmount(lineTotal(item))}
						</div>
						<div class="px-1 py-1.5 text-center">
							{#if isEditable}
								<span class="row-actions justify-center">
									<button
										type="button"
										onclick={() => removeItem(i)}
										disabled={items.length <= 1}
										class="icon-btn icon-btn-danger h-7 w-7"
										title={t('invoiceForm.removeItem')}
										aria-label={t('invoiceForm.removeItem')}
									>
										<svg class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
									</button>
								</span>
							{/if}
						</div>
					</div>
				{/each}

				{#if isEditable}
					<div class="px-3 py-2">
						<button
							type="button"
							onclick={addItem}
							class="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-medium text-accent-600 transition duration-200 ease-spring hover:bg-accent-50 active:scale-[0.98] dark:text-accent-400 dark:hover:bg-accent-900/30"
						>
							{t('invoiceForm.addItem')}
						</button>
					</div>
				{/if}
			</div>

			<!-- Notes + Summary -->
			<div class="flex flex-wrap items-start gap-6">
				<div class="card min-w-64 flex-1 p-5">
					<label class="block text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
						{t('invoiceForm.customerNote')}
						<textarea
							bind:value={notes}
							rows="4"
							disabled={!isEditable}
							class="input-base input-valid mt-2 normal-case tracking-normal"
						></textarea>
					</label>
				</div>
				<div class="bezel w-72">
					<div class="bezel-core space-y-1.5 text-sm">
						<div class="flex justify-between gap-4">
							<span class="text-zinc-500 dark:text-zinc-400">{t('invoiceForm.subtotal')}</span>
							<span class="tabular-nums">{formatAmount(subtotal)}</span>
						</div>
						{#each taxGroups as g}
							<div class="flex justify-between gap-4">
								<span class="text-zinc-500 dark:text-zinc-400">{g.label}</span>
								<span class="tabular-nums">{formatAmount(g.amount)}</span>
							</div>
						{/each}
						<div class="mt-2 flex items-baseline justify-between gap-4 border-t border-zinc-200/80 pt-2.5 dark:border-zinc-700">
							<span class="font-medium">{t('invoiceForm.grossTotal')}</span>
							<span class="text-lg font-semibold tracking-tight tabular-nums">{formatAmount(grossTotal)}</span>
						</div>
					</div>
				</div>
			</div>

			{#if smtpNudgeOpen}
				<ContextualCloudNudge
					title={t('conversion.nudgeMailTitle')}
					desc={t('conversion.nudgeMailDesc')}
					primaryLabel={t('conversion.nudgeMailCloud')}
					primaryHref="/einstellungen/cloud?neu=1"
					secondaryLabel={t('conversion.nudgeMailSmtp')}
					secondaryHref="/einstellungen/email"
					onDismiss={() => (smtpNudgeOpen = false)}
					testId="nudge-local-smtp"
				/>
			{/if}
			{#if pdfError}
				<div class="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm whitespace-pre-line text-red-800 dark:border-red-700 dark:bg-red-900/20 dark:text-red-300">{pdfError}</div>
			{/if}
			{#if pdfSuccess}
				<div class="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300">{pdfSuccess}</div>
			{/if}

			<!-- Action buttons -->
			<div class="flex flex-wrap items-center gap-3">
				<button
					type="button"
					onclick={togglePreview}
					class="btn-secondary"
				>
					{showPreview ? t('invoiceForm.closePreview') : t('invoiceForm.preview')}
				</button>
				<button
					type="button"
					onclick={() => download('pdf')}
					disabled={pdfLoading}
					class="btn-secondary"
				>
					{pdfLoading ? t('invoiceForm.creatingPdf') : t('invoiceForm.downloadPdf')}
				</button>
				{#if orgSettings.einvoice_format === 'xrechnung'}
					<button
						type="button"
						onclick={() => download('xml')}
						disabled={pdfLoading}
						class="btn-secondary"
					>
						{t('invoiceForm.downloadXml')}
					</button>
				{/if}
				{#if snapshot && can('invoices', 'edit')}
					<button type="button" onclick={openMail} disabled={mailSending} class="btn-secondary">
						{mailSending ? t('invoiceForm.mailSending') : t('invoiceForm.sendMail')}
					</button>
				{/if}
				{#if s3Key}
					<button
						type="button"
						onclick={copySignedLink}
						disabled={linkCopying}
						class="btn-secondary"
					>
						{linkCopying ? t('invoiceForm.creatingLink') : t('invoiceForm.copyLink')}
					</button>
				{/if}
				{#if isEditable}
					<button
						type="button"
						onclick={handleSave}
						disabled={saving || !customerId || !invoiceNumber.trim()}
						class="btn-primary ml-auto"
						title="⌘S"
					>
						{saving ? t('common.saving') : mode === 'create' ? t('invoiceForm.createInvoice') : t('common.saveChanges')}
						<kbd class="kbd !border-white/25 !bg-white/15 !text-white/80">⌘S</kbd>
					</button>
				{/if}
			</div>
		</div>

		<Dialog bind:open={mailOpen} title={t('invoiceForm.mailTitle')}>
			<form
				id="invoice-mail-form"
				class="space-y-3"
				onsubmit={(e) => {
					e.preventDefault();
					sendMail();
				}}
			>
				<label class="block space-y-1">
					<span class="label">{t('invoiceForm.mailTo')}</span>
					<input type="email" required bind:value={mailTo} class="input-base input-valid" />
				</label>
				<label class="block space-y-1">
					<span class="label">{t('invoiceForm.mailSubject')}</span>
					<input type="text" required maxlength="200" bind:value={mailSubject} disabled={mailFixed} class="input-base input-valid" />
				</label>
				<label class="block space-y-1">
					<span class="label">{t('invoiceForm.mailMessage')}</span>
					<textarea rows="7" required maxlength="5000" bind:value={mailText} disabled={mailFixed} class="input-base input-valid"></textarea>
				</label>
				<p class="text-xs text-zinc-500 dark:text-zinc-400">
					{cloud() ? t('invoiceForm.mailCloudNote') : t('invoiceForm.mailLocalNote')}
					{#if mailFixed}{t('invoiceForm.mailTrialNote')}{/if}
				</p>
			</form>
			{#snippet footer()}
				<button type="button" class="btn-secondary" onclick={() => (mailOpen = false)}>{t('common.cancel')}</button>
				<button type="submit" form="invoice-mail-form" class="btn-primary">{t('invoiceForm.mailSend')}</button>
			{/snippet}
		</Dialog>

		<!-- PDF Preview -->
		{#if showPreview}
			<div class="w-[520px] shrink-0">
				<div class="sticky top-4 overflow-hidden rounded-xl border border-zinc-200/80 bg-white shadow-soft dark:border-zinc-700/70 dark:bg-zinc-800/40">
					<div class="flex items-center justify-between border-b border-zinc-200 px-3 py-2 dark:border-zinc-700">
						<span class="label">{t('invoiceForm.pdfPreview')}</span>
						<button
							type="button"
							onclick={() => (showPreview = false)}
							class="icon-btn h-7 w-7"
							aria-label={t('common.close')}
							title={t('common.close')}
						>
							<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
						</button>
					</div>
					<div class="overflow-hidden" style="height: 735px;">
						<iframe
							srcdoc={previewHtml}
							title={t('invoiceForm.invoicePreview')}
							class="border-0"
							style="width: 793px; height: 1122px; transform: scale(0.655); transform-origin: top left;"
							sandbox="allow-same-origin"
						></iframe>
					</div>
				</div>
			</div>
		{/if}
	{/if}
</div>
