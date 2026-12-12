<script lang="ts">
	import { save } from '@tauri-apps/plugin-dialog';
	import { invoke } from '@tauri-apps/api/core';
	import { isWeb, openExternal, saveFileBytes } from '$lib/platform';
	import { createZipArchive } from '$lib/csv/datev-zip';
	import AddEntryFormSection from '../../common/components/AddEntryFormSection.svelte';
	import TextInput from '../../common/TextInput.svelte';
	import Select from '../../common/Select.svelte';
	import { createCompany, listCompanies } from '$lib/db/companies';
	import { createCustomer, listCustomers, updateCustomer } from '$lib/db/customers';
	import { anonymizeCustomer } from '$lib/db/dsgvo_erasure';
	import type { Customer } from '$lib/db/types';
	import { t, tp } from '$lib/i18n';
	import { isValidVatId } from '$lib/validation';
	import { toasts } from '$lib/ui/toasts.svelte';
	import { isPlainKey } from '$lib/ui/shortcut';
	import { isAdmin, isSub } from '$lib/session.svelte';
	import Dialog from '../../common/Dialog.svelte';
	import SkeletonRows from '../../common/SkeletonRows.svelte';
	import EmptyState from '../../common/EmptyState.svelte';

	type CustomerForm = {
		name: string;
		street: string;
		postalCode: string;
		city: string;
		emails: string;
		phone: string;
		vatId: string;
		website: string;
		type: string;
	};

	const typeOptions = $derived([
		{ value: 'kunde', label: t('companies.typeCustomer') },
		{ value: 'lieferant', label: t('companies.typeSupplier') },
		{ value: 'beides', label: t('companies.typeBoth') }
	]);

	const typeLabels: Record<string, string> = $derived({
		kunde: t('companies.typeCustomer'),
		lieferant: t('companies.typeSupplier'),
		beides: t('companies.typeBoth')
	});

	const initialForm = (): CustomerForm => ({
		name: '',
		street: '',
		postalCode: '',
		city: '',
		emails: '',
		phone: '',
		vatId: '',
		website: '',
		type: 'kunde'
	});

	// Subcontractors only read customers of assigned projects (server: writes 403).
	const canWrite = $derived(!isSub());
	let customers = $state<Customer[]>([]);
	let search = $state('');
	let typeFilter = $state('');
	let loading = $state(true);
	let saving = $state(false);
	let showAddForm = $state(false);
	let form = $state<CustomerForm>(initialForm());
	let editingCustomerId = $state<number | null>(null);
	let editForm = $state<CustomerForm>(initialForm());
	let exportingCustomerId = $state<number | null>(null);
	let erasingCustomerId = $state<number | null>(null);
	// DSGVO erasure is irreversible: confirm in a dialog, not an undo toast.
	let eraseTarget = $state<Customer | null>(null);
	const cols = 'minmax(0,1.4fr) minmax(0,0.8fr) minmax(0,1fr) minmax(0,0.6fr) minmax(0,0.8fr) minmax(0,1.4fr) minmax(0,0.9fr) minmax(0,0.9fr) minmax(0,0.9fr) 152px';

	// Live USt-IdNr (VAT ID) validation for the add/edit forms. Empty is allowed
	// (the field is optional); a non-empty malformed value shows inline guidance.
	const vatIdError = $derived(
		form.vatId.trim() && !isValidVatId(form.vatId) ? t('common.invalidVatId') : ''
	);
	const editVatIdError = $derived(
		editForm.vatId.trim() && !isValidVatId(editForm.vatId) ? t('common.invalidVatId') : ''
	);

	const filteredCustomers = $derived.by(() => {
		let result = customers;

		if (typeFilter) {
			result = result.filter((c) => c.type === typeFilter);
		}

		const term = search.trim().toLowerCase();
		if (term) {
			result = result.filter((c) => {
				const haystack = [c.name, c.street, c.email, c.phone, c.vat_id, c.website]
					.filter(Boolean)
					.join(' ')
					.toLowerCase();
				return haystack.includes(term);
			});
		}

		return result;
	});

	$effect(() => {
		loadCustomers();
	});

	async function ensureCompanyId(): Promise<number> {
		const companies = await listCompanies();
		if (companies.length > 0) return companies[0].id;

		return createCompany({
			name: 'Standardfirma',
			legal_name: null,
			street: null,
			postal_code: null,
			city: null,
			country_code: 'DE',
			tax_number: null,
			vat_id: null,
			bank_account_holder: null,
			bank_iban: null,
			bank_bic: null,
			bank_name: null
		});
	}

	function toForm(customer: Customer): CustomerForm {
		return {
			name: customer.name,
			street: customer.street ?? '',
			postalCode: customer.postal_code ?? '',
			city: customer.city ?? '',
			emails: customer.email ?? '',
			phone: customer.phone ?? '',
			vatId: customer.vat_id ?? '',
			website: customer.website ?? '',
			type: customer.type ?? 'kunde'
		};
	}

	async function loadCustomers() {
		loading = true;
		const companyId = await ensureCompanyId();
		customers = await listCustomers(companyId);
		loading = false;
	}

	async function addCustomer() {
		if (!form.name.trim()) return;
		saving = true;

		const companyId = await ensureCompanyId();
		await createCustomer({
			company_id: companyId,
			customer_number: null,
			name: form.name.trim(),
			contact_name: null,
			email: form.emails.trim() || null,
			phone: form.phone.trim() || null,
			street: form.street.trim() || null,
			postal_code: form.postalCode.trim() || null,
			city: form.city.trim() || null,
			country_code: 'DE',
			vat_id: form.vatId.trim() || null,
			website: form.website.trim() || null,
			type: form.type
		});

		form = initialForm();
		showAddForm = false;
		saving = false;
		await loadCustomers();
	}

	function startEdit(customer: Customer) {
		editingCustomerId = customer.id;
		editForm = toForm(customer);
	}

	function cancelEdit() {
		editingCustomerId = null;
		editForm = initialForm();
	}

	async function saveEdit() {
		if (!editingCustomerId || !editForm.name.trim()) return;
		saving = true;
		await updateCustomer(editingCustomerId, {
			name: editForm.name.trim(),
			email: editForm.emails.trim() || null,
			phone: editForm.phone.trim() || null,
			street: editForm.street.trim() || null,
			postal_code: editForm.postalCode.trim() || null,
			city: editForm.city.trim() || null,
			vat_id: editForm.vatId.trim() || null,
			website: editForm.website.trim() || null,
			type: editForm.type
		});
		cancelEdit();
		saving = false;
		await loadCustomers();
	}

	async function openCustomerWebsite(rawWebsite: string | null) {
		if (!rawWebsite) return;
		const normalized = rawWebsite.startsWith('http') ? rawWebsite : `https://${rawWebsite}`;
		await openExternal(normalized);
	}

	async function handleDsgvoErase(customer: Customer) {
		eraseTarget = null;
		erasingCustomerId = customer.id;
		try {
			await anonymizeCustomer(customer.id);
			toasts.success(tp('companies.anonymized', { name: customer.name }));
			await loadCustomers();
		} catch (e) {
			const err = e as Error;
			if (err?.name === 'RetentionViolation') {
				toasts.error(tp('companies.eraseRefused', { error: err.message }));
			} else {
				toasts.error(tp('companies.eraseFailed', { error: err?.message ?? String(e) }));
			}
		} finally {
			erasingCustomerId = null;
		}
	}

	async function handleDsgvoExport(customer: Customer) {
		exportingCustomerId = customer.id;
		try {
			const { exportCustomerData, suggestExportFileName } = await import('$lib/db/dsgvo_export');
			const defaultName = suggestExportFileName(customer);
			if (isWeb()) {
				const { textEntries, binaryEntries } = await exportCustomerData(customer.id);
				const enc = new TextEncoder();
				const zipBytes = createZipArchive([
					...textEntries.map(([name, text]) => ({ name, data: enc.encode(text) })),
					...binaryEntries.map(([name, data]) => ({ name, data }))
				]);
				await saveFileBytes(defaultName, zipBytes, { mimeType: 'application/zip' });
				toasts.success(tp('companies.dsgvoExported', { name: customer.name }));
				return;
			}
			const filePath = await save({
				title: t('companies.dsgvoExportSave'),
				defaultPath: defaultName,
				filters: [{ name: 'ZIP', extensions: ['zip'] }]
			});
			if (!filePath) {
				exportingCustomerId = null;
				return;
			}
			const { textEntries, binaryEntries } = await exportCustomerData(customer.id);
			// Rust assembles the ZIP straight to the chosen path; only the small
			// entry contents cross IPC (the PDF is a one-page summary).
			await invoke('write_zip_file', {
				targetPath: filePath,
				textEntries,
				binaryEntries: binaryEntries.map(([name, bytes]) => [name, Array.from(bytes)])
			});
			toasts.success(tp('companies.dsgvoExported', { name: customer.name }));
		} catch (e) {
			toasts.error(tp('companies.dsgvoExportFailed', { error: (e as Error).message ?? String(e) }));
		} finally {
			exportingCustomerId = null;
		}
	}
	function onKeydown(e: KeyboardEvent) {
		if (isPlainKey(e, 'n') && !showAddForm && canWrite) {
			e.preventDefault();
			showAddForm = true;
		}
	}
</script>

<svelte:window onkeydown={onKeydown} />

<section class="space-y-6">
	<header class="flex flex-wrap items-start justify-between gap-3">
		<div>
			<h1 class="page-header">{t('companies.title')}</h1>
			<p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
				{t('companies.subtitle')}
			</p>
		</div>
		{#if canWrite}
			<button type="button" class="btn-primary shrink-0" onclick={() => (showAddForm = true)}>
				<svg class="-ml-1 h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
				{t('companies.addButton')}
				<kbd class="kbd !border-white/25 !bg-white/15 !text-white/80">N</kbd>
			</button>
		{/if}
	</header>

	<AddEntryFormSection
		title={t('companies.newTitle')}
		buttonLabel={t('companies.addButton')}
		bind:open={showAddForm}
	>
		<div class="grid gap-3 md:grid-cols-2">
			<TextInput bind:value={form.name} label={t('common.name')} placeholder="Muster GmbH" />
			<Select bind:value={form.type} label={t('common.type')} options={typeOptions} />
			<TextInput bind:value={form.street} label={t('companies.street')} placeholder="Musterweg 5" />
			<TextInput bind:value={form.postalCode} label={t('companies.postalCode')} placeholder="10115" />
			<TextInput bind:value={form.city} label={t('companies.city')} placeholder="Berlin" />
			<TextInput bind:value={form.emails} label={t('companies.emails')} placeholder="kontakt@firma.de; buchhaltung@firma.de" />
			<TextInput bind:value={form.phone} label={t('companies.phone')} placeholder="+49 ..." />
			<TextInput bind:value={form.vatId} label={t('companies.vatId')} placeholder="DE123456789" error={vatIdError} />
			<TextInput bind:value={form.website} label={t('companies.website')} placeholder="firma.de" />
		</div>
		<div class="flex justify-end">
			<button
				type="button"
				onclick={addCustomer}
				disabled={saving || !form.name.trim() || !!vatIdError}
				class="btn-primary"
			>
				{saving ? t('common.saving') : t('companies.saveCompany')}
			</button>
		</div>
	</AddEntryFormSection>

	<div class="space-y-3">
		<div class="flex flex-wrap items-end justify-between gap-3">
			<div class="flex flex-wrap items-end gap-3">
				<h2 class="text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-300">
					{t('companies.overview')}
					{#if !loading}<span class="ml-1 font-normal text-zinc-400">({filteredCustomers.length})</span>{/if}
				</h2>
				<div class="flex gap-0.5 rounded-lg bg-zinc-900/[0.04] p-0.5 ring-1 ring-zinc-900/5 dark:bg-white/[0.04] dark:ring-white/10" role="group" aria-label={t('common.type')}>
					{#each [{ value: '', label: t('common.all') }, ...typeOptions] as opt}
						<button
							type="button"
							onclick={() => (typeFilter = opt.value)}
							aria-pressed={typeFilter === opt.value}
							class="rounded-md px-2.5 py-1 text-xs font-medium transition duration-200 ease-spring {typeFilter === opt.value ? 'bg-white text-zinc-900 shadow-soft dark:bg-zinc-700 dark:text-zinc-100' : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100'}"
						>{opt.label}</button>
					{/each}
				</div>
			</div>
			<div class="w-full max-w-sm">
				<TextInput bind:value={search} label={t('common.search')} placeholder={t('companies.searchPlaceholder')} />
			</div>
		</div>

		<div class="table-card">
			{#if loading}
				<div data-testid="customers-loading"><SkeletonRows rows={6} cols={6} /></div>
			{:else if filteredCustomers.length === 0}
				<div data-testid="customers-empty">
					{#if search || typeFilter}
						<EmptyState
							icon="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z"
							title={t('companies.empty')}
							hint={t('companies.noMatchHint')}
						/>
					{:else}
						<EmptyState
							icon="M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.971 5.971 0 00-.941-3.197m0 0A5.995 5.995 0 0012 12.75a5.995 5.995 0 00-5.058 2.772m0 0a3 3 0 00-4.681 2.72 8.986 8.986 0 003.74.477m.94-3.197a5.971 5.971 0 00-.94 3.197M15 6.75a3 3 0 11-6 0 3 3 0 016 0zm6 3a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0zm-13.5 0a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0z"
							title={t('companies.empty')}
							hint={t('companies.emptyHint')}
							actionLabel={canWrite ? t('companies.addButton') : undefined}
							onaction={canWrite ? () => (showAddForm = true) : undefined}
						/>
					{/if}
				</div>
			{:else}
				<div class="table-scroll">
					<div class="min-w-[1080px]">
						<div class="table-head" style="grid-template-columns: {cols}">
							<div class="px-3 py-2.5">{t('common.name')}</div>
							<div class="px-3 py-2.5">{t('common.type')}</div>
							<div class="px-3 py-2.5">{t('companies.street')}</div>
							<div class="px-3 py-2.5">{t('companies.postalCode')}</div>
							<div class="px-3 py-2.5">{t('companies.city')}</div>
							<div class="px-3 py-2.5">{t('companies.emails')}</div>
							<div class="px-3 py-2.5">{t('companies.phone')}</div>
							<div class="px-3 py-2.5">{t('companies.vatId')}</div>
							<div class="px-3 py-2.5">{t('companies.website')}</div>
							<div class="px-3 py-2.5 text-right">{t('common.action')}</div>
						</div>

						<div>
							{#each filteredCustomers as customer (customer.id)}
								<div
									data-testid="customer-row"
									class="data-row group {editingCustomerId === customer.id ? 'bg-accent-50/40 dark:bg-accent-900/10' : ''}"
									style="grid-template-columns: {cols}; min-height: 48px"
								>
									{#if editingCustomerId === customer.id}
										<div class="px-3 py-2"><input bind:value={editForm.name} aria-label={t('common.name')} class="input-base input-valid rounded-lg px-2 py-1" /></div>
										<div class="px-3 py-2">
											<select bind:value={editForm.type} aria-label={t('common.type')} class="input-base input-valid rounded-lg px-2 py-1">
												{#each typeOptions as opt}
													<option value={opt.value}>{opt.label}</option>
												{/each}
											</select>
										</div>
										<div class="px-3 py-2"><input bind:value={editForm.street} aria-label={t('companies.street')} class="input-base input-valid rounded-lg px-2 py-1" /></div>
										<div class="px-3 py-2"><input bind:value={editForm.postalCode} aria-label={t('companies.postalCode')} class="input-base input-valid rounded-lg px-2 py-1" /></div>
										<div class="px-3 py-2"><input bind:value={editForm.city} aria-label={t('companies.city')} class="input-base input-valid rounded-lg px-2 py-1" /></div>
										<div class="px-3 py-2"><input bind:value={editForm.emails} aria-label={t('companies.emails')} class="input-base input-valid rounded-lg px-2 py-1" /></div>
										<div class="px-3 py-2"><input bind:value={editForm.phone} aria-label={t('companies.phone')} class="input-base input-valid rounded-lg px-2 py-1" /></div>
										<div class="px-3 py-2"><input bind:value={editForm.vatId} aria-label={t('companies.vatId')} title={editVatIdError} aria-invalid={editVatIdError ? 'true' : undefined} class="input-base rounded-lg px-2 py-1 {editVatIdError ? 'input-error' : 'input-valid'}" /></div>
										<div class="px-3 py-2"><input bind:value={editForm.website} aria-label={t('companies.website')} class="input-base input-valid rounded-lg px-2 py-1" /></div>
										<div class="flex justify-end gap-2 px-3 py-2 text-xs">
											<button type="button" onclick={saveEdit} class="btn-primary px-2.5 py-1 text-xs" disabled={saving || !editForm.name.trim() || !!editVatIdError}>{t('common.save')}</button>
											<button type="button" onclick={cancelEdit} class="btn-secondary px-2.5 py-1 text-xs">{t('common.cancel')}</button>
										</div>
									{:else}
										<div class="truncate px-3 py-2 font-medium text-zinc-900 dark:text-zinc-100" title={customer.name}>{customer.name}</div>
										<div class="px-3 py-2">
											<span class="badge {customer.type === 'kunde' ? 'badge-blue' : customer.type === 'lieferant' ? 'badge-amber' : 'badge-green'}">
												{typeLabels[customer.type] ?? customer.type}
											</span>
										</div>
										<div class="truncate px-3 py-2" title={customer.street ?? ''}>{customer.street || '—'}</div>
										<div class="truncate px-3 py-2">{customer.postal_code || '—'}</div>
										<div class="truncate px-3 py-2" title={customer.city ?? ''}>{customer.city || '—'}</div>
										<div class="truncate px-3 py-2" title={customer.email ?? ''}>{customer.email || '—'}</div>
										<div class="truncate px-3 py-2">{customer.phone || '—'}</div>
										<div class="truncate px-3 py-2 text-xs tabular-nums">{customer.vat_id || '—'}</div>
										<div class="truncate px-3 py-2" title={customer.website ?? ''}>{customer.website || '—'}</div>
										<div class="row-actions gap-0.5 px-2 py-2">
											<button
												type="button"
												onclick={() => openCustomerWebsite(customer.website)}
												disabled={!customer.website}
												title={t('common.open')}
												aria-label={t('common.open')}
												class="icon-btn"
											>
												<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" /></svg>
											</button>
											{#if canWrite}
											<button
												type="button"
												onclick={() => startEdit(customer)}
												title={t('common.edit')}
												aria-label={t('common.edit')}
												class="icon-btn"
											>
												<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Z" /></svg>
											</button>
											{/if}
											<!-- DSGVO export/erasure are admin-only on the server (export.ts). -->
											{#if isAdmin()}
											<button
												type="button"
												onclick={() => handleDsgvoExport(customer)}
												disabled={exportingCustomerId === customer.id}
												title={t('companies.dsgvoExportTitle')}
												aria-label={t('companies.dsgvoExportLabel')}
												class="icon-btn icon-btn-blue"
											>
												{#if exportingCustomerId === customer.id}
													<svg class="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" /><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
												{:else}
													<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" /></svg>
												{/if}
											</button>
											<button
												type="button"
												onclick={() => (eraseTarget = customer)}
												disabled={erasingCustomerId === customer.id}
												title={t('companies.dsgvoEraseTitle')}
												aria-label={t('companies.dsgvoErase')}
												class="icon-btn icon-btn-danger"
											>
												{#if erasingCustomerId === customer.id}
													<svg class="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" /><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
												{:else}
													<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.16-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.04-2.09 1.02-2.09 2.2v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" /></svg>
												{/if}
											</button>
											{/if}
										</div>
									{/if}
								</div>
							{/each}
						</div>
					</div>
				</div>
			{/if}
		</div>
	</div>
</section>

<Dialog open={eraseTarget !== null} title={t('companies.dsgvoErase')} size="sm" onclose={() => (eraseTarget = null)}>
	{#if eraseTarget}
		<p class="text-sm text-zinc-600 dark:text-zinc-300">
			{tp('companies.dsgvoErasePrompt', { name: eraseTarget.name })}
		</p>
	{/if}
	{#snippet footer()}
		<button type="button" class="btn-secondary" onclick={() => (eraseTarget = null)}>{t('common.cancel')}</button>
		<button type="button" class="btn-danger" onclick={() => eraseTarget && handleDsgvoErase(eraseTarget)}>{t('companies.dsgvoEraseConfirm')}</button>
	{/snippet}
</Dialog>
