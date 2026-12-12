<script lang="ts">
	import Dialog from './Dialog.svelte';
	import TextInput from './TextInput.svelte';
	import { createCompany, listCompanies, updateCompany } from '$lib/db/companies';
	import { getOrganizationSettings, saveOrganizationSettings } from '$lib/db/settings';
	import { getMissingCompanyFields, type MissingCompanyField } from '$lib/onboarding.svelte';
	import { t, tp } from '$lib/i18n';
	import { toasts } from '$lib/ui/toasts.svelte';
	import { messageForUnknown } from '$lib/shared/errors';

	let {
		orgSettings,
		onUpdated
	}: {
		orgSettings: {
			name: string;
			street: string;
			postal_code: string;
			city: string;
			vatin: string;
			registering_id: string;
			bank_iban: string;
			bank_account_holder: string;
			default_legal_country: string;
		};
		onUpdated: () => void | Promise<void>;
	} = $props();

	let open = $state(false);
	let saving = $state(false);
	let name = $state('');
	let street = $state('');
	let postalCode = $state('');
	let city = $state('');
	let vatin = $state('');
	let registeringId = $state('');
	let bankIban = $state('');

	const FIELD_KEYS: Record<MissingCompanyField, string> = {
		name: 'onboarding.fieldName',
		address: 'onboarding.fieldAddress',
		taxId: 'onboarding.fieldTaxId',
		iban: 'onboarding.fieldIban'
	};

	const missing = $derived(getMissingCompanyFields(orgSettings));
	const missingLabels = $derived(missing.map((f) => t(FIELD_KEYS[f])).join(', '));

	function openModal() {
		name = orgSettings.name === 'Standardfirma' ? '' : orgSettings.name;
		street = orgSettings.street;
		postalCode = orgSettings.postal_code;
		city = orgSettings.city;
		vatin = orgSettings.vatin;
		registeringId = orgSettings.registering_id;
		bankIban = orgSettings.bank_iban;
		open = true;
	}

	async function handleSave() {
		if (!name.trim()) return;
		saving = true;
		try {
			const [fullOrg, companies] = await Promise.all([
				getOrganizationSettings(),
				listCompanies()
			]);

			const trimmed = name.trim();
			const payload = {
				name: trimmed,
				legal_name: trimmed,
				street: street.trim() || null,
				postal_code: postalCode.trim() || null,
				city: city.trim() || null,
				country_code: fullOrg.default_legal_country || 'DE',
				tax_number: registeringId.trim() || null,
				vat_id: vatin.trim() || null,
				bank_account_holder: fullOrg.bank_account_holder || trimmed,
				bank_iban: bankIban.trim() || null,
				bank_bic: null,
				bank_name: fullOrg.bank_name || null
			};

			if (companies.length > 0) {
				await updateCompany(companies[0].id, payload);
			} else {
				await createCompany(payload);
			}

			await saveOrganizationSettings({
				...fullOrg,
				name: trimmed,
				street: street.trim(),
				postal_code: postalCode.trim(),
				city: city.trim(),
				vatin: vatin.trim(),
				registering_id: registeringId.trim(),
				bank_iban: bankIban.trim(),
				bank_account_holder: fullOrg.bank_account_holder || trimmed
			});

			open = false;
			toasts.success(t('onboarding.companyModalSaved'));
			await onUpdated();
		} catch (e) {
			toasts.error(messageForUnknown(e));
		} finally {
			saving = false;
		}
	}
</script>

{#if missing.length > 0}
	<div
		class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/70 bg-amber-50/90 px-4 py-3 text-sm text-amber-900 dark:border-amber-700/70 dark:bg-amber-900/20 dark:text-amber-200"
		data-testid="company-incomplete-banner"
	>
		<div class="min-w-0 space-y-0.5">
			<p class="font-medium">{t('onboarding.companyIncompleteTitle')}</p>
			<p class="text-xs opacity-85">{tp('onboarding.companyIncompleteDesc', { fields: missingLabels })}</p>
		</div>
		<button type="button" class="btn-secondary shrink-0 px-3 py-1.5 text-xs" onclick={openModal} data-testid="company-incomplete-cta">
			{t('onboarding.companyIncompleteCta')}
		</button>
	</div>
{/if}

<Dialog bind:open title={t('onboarding.companyModalTitle')} size="md">
	<form
		id="company-quick-setup-form"
		class="grid gap-3 sm:grid-cols-2"
		onsubmit={(e) => {
			e.preventDefault();
			void handleSave();
		}}
	>
		<div class="sm:col-span-2">
			<TextInput bind:value={name} label={t('common.name')} placeholder="Studio Nord GmbH" />
		</div>
		<div class="sm:col-span-2">
			<TextInput bind:value={street} label={t('settings.streetLabel')} placeholder={t('settings.streetPlaceholder')} />
		</div>
		<TextInput bind:value={postalCode} label={t('settings.postalCode')} placeholder="10115" />
		<TextInput bind:value={city} label={t('settings.cityLabel')} placeholder="Berlin" />
		<TextInput bind:value={vatin} label={t('settings.vatinLabel')} placeholder="DE123456789" />
		<TextInput bind:value={registeringId} label={t('settings.registeringId')} placeholder="12/345/67890" />
		<div class="sm:col-span-2">
			<TextInput bind:value={bankIban} label={t('settings.bankIban')} placeholder="DE89 3704 0044 0532 0130 00" />
		</div>
	</form>
	{#snippet footer()}
		<button type="button" class="btn-secondary" onclick={() => (open = false)} disabled={saving}>
			{t('common.cancel')}
		</button>
		<button
			type="submit"
			form="company-quick-setup-form"
			class="btn-primary"
			disabled={saving || !name.trim()}
			data-testid="company-quick-save"
		>
			{saving ? t('common.saving') : t('common.save')}
		</button>
	{/snippet}
</Dialog>
