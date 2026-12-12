<script lang="ts">
	import Dialog from './Dialog.svelte';
	import TextInput from './TextInput.svelte';
	import { createCustomer } from '$lib/db/customers';
	import { isValidVatId } from '$lib/validation';
	import { t } from '$lib/i18n';
	import { toasts } from '$lib/ui/toasts.svelte';
	import { messageForUnknown } from '$lib/shared/errors';

	let {
		open = $bindable(false),
		companyId,
		onCreated
	}: {
		open: boolean;
		companyId: number;
		onCreated: (customerId: number) => void | Promise<void>;
	} = $props();

	let name = $state('');
	let street = $state('');
	let postalCode = $state('');
	let city = $state('');
	let email = $state('');
	let vatId = $state('');
	let saving = $state(false);

	const vatIdError = $derived(
		vatId.trim() && !isValidVatId(vatId) ? t('common.invalidVatId') : ''
	);

	function reset() {
		name = '';
		street = '';
		postalCode = '';
		city = '';
		email = '';
		vatId = '';
	}

	async function handleSave() {
		if (!name.trim() || vatIdError) return;
		saving = true;
		try {
			const id = await createCustomer({
				company_id: companyId,
				customer_number: null,
				name: name.trim(),
				contact_name: null,
				email: email.trim() || null,
				phone: null,
				street: street.trim() || null,
				postal_code: postalCode.trim() || null,
				city: city.trim() || null,
				country_code: 'DE',
				vat_id: vatId.trim() || null,
				website: null,
				type: 'kunde'
			});
			reset();
			open = false;
			await onCreated(id);
		} catch (e) {
			toasts.error(messageForUnknown(e));
		} finally {
			saving = false;
		}
	}
</script>

<Dialog
	bind:open
	title={t('onboarding.quickCustomerTitle')}
	size="md"
	onclose={() => {
		if (!saving) reset();
	}}
>
	<form
		id="quick-customer-form"
		class="grid gap-3 sm:grid-cols-2"
		onsubmit={(e) => {
			e.preventDefault();
			void handleSave();
		}}
	>
		<div class="sm:col-span-2">
			<TextInput bind:value={name} label={t('common.name')} placeholder="Muster GmbH" />
		</div>
		<div class="sm:col-span-2">
			<TextInput bind:value={street} label={t('companies.street')} placeholder="Musterstraße 12" />
		</div>
		<TextInput bind:value={postalCode} label={t('companies.postalCode')} placeholder="10115" />
		<TextInput bind:value={city} label={t('companies.city')} placeholder="Berlin" />
		<TextInput bind:value={email} label={t('companies.emails')} placeholder="buchhaltung@firma.de" type="email" />
		<TextInput bind:value={vatId} label={t('companies.vatId')} placeholder="DE123456789" error={vatIdError} />
	</form>
	{#snippet footer()}
		<button type="button" class="btn-secondary" onclick={() => (open = false)} disabled={saving}>
			{t('common.cancel')}
		</button>
		<button
			type="submit"
			form="quick-customer-form"
			class="btn-primary"
			disabled={saving || !name.trim() || !!vatIdError}
			data-testid="quick-customer-save"
		>
			{saving ? t('common.saving') : t('onboarding.quickCustomerSave')}
		</button>
	{/snippet}
</Dialog>
