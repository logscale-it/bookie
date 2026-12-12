<script lang="ts">
	import { goto } from '$app/navigation';
	import { fade, fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { isWeb, openExternal } from '$lib/platform';
	import { createCompany, listCompanies, updateCompany } from '$lib/db/companies';
	import {
		getInvoiceSettings,
		getOrganizationSettings,
		saveInvoiceSettings,
		saveOrganizationSettings
	} from '$lib/db/settings';
	import { CloudError, login, publicApi } from '$lib/cloud';
	import { seedDemoWorkspace } from '$lib/demo-data';
	import { LEGAL_COUNTRIES } from '$lib/legal';
	import { t, tp } from '$lib/i18n';
	import { onboarding } from '$lib/onboarding.svelte';
	import { removeStorageItem } from '$lib/storage';
	import { messageForUnknown } from '$lib/shared/errors';
	import { toasts } from '$lib/ui/toasts.svelte';

	const DEFAULT_URL = 'https://api.clankbook.app';
	const IMPORTED = 'clankbook.cloud.imported';
	const LEGACY_IMPORTED = 'bookie.cloud.imported';

	type Step = 'mode' | 'cloud' | 'company' | 'firstAction';
	let step = $state<Step>(isWeb() ? 'company' : 'mode');
	let busy = $state(false);
	let error = $state('');

	// Cloud sub-step state (1 password field with show/hide + live 12-char counter)
	let cloudView = $state<'login' | 'register' | 'verify'>('login');
	let cloudUrl = $state(DEFAULT_URL);
	let showCustomServer = $state(false);
	let email = $state('');
	let userName = $state('');
	let cloudCompany = $state('');
	let password = $state('');
	let showPassword = $state(false);
	let terms = $state(false);
	let needsCode = $state(false);
	let totpCode = $state('');

	// Step 2: Company quick setup
	let companyName = $state('');
	let legalCountry = $state('DE');
	let smallBusiness = $state(false);
	let showOptional = $state(false);
	let street = $state('');
	let postalCode = $state('');
	let city = $state('');
	let vatin = $state('');
	let bankIban = $state('');
	let logoDataUrl = $state<string | null>(null);

	const stepNumber = $derived(step === 'mode' || step === 'cloud' ? 1 : step === 'company' ? 2 : 3);
	const pwCharsLeft = $derived(Math.max(0, 12 - password.length));

	const cloudErrorMessage = (e: unknown) => {
		const k = e instanceof CloudError ? `cloudSettings.errors.${e.code}` : '';
		return (k && t(k) !== k && t(k)) || messageForUnknown(e);
	};

	function handleSkip() {
		onboarding.completeWizard();
	}

	async function handleLogoChange(e: Event) {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		if (!file) return;
		logoDataUrl = await new Promise<string>((resolve, reject) => {
			const r = new FileReader();
			r.onload = () => resolve(String(r.result));
			r.onerror = () => reject(r.error);
			r.readAsDataURL(file);
		});
	}

	async function handleCloudLogin() {
		busy = true;
		error = '';
		try {
			const res = await login(cloudUrl, email, password, needsCode ? totpCode : undefined);
			if (res === 'mfa') {
				needsCode = true;
				return;
			}
			removeStorageItem(IMPORTED, LEGACY_IMPORTED);
			onboarding.completeWizard();
			location.reload();
		} catch (e) {
			error = cloudErrorMessage(e);
		} finally {
			busy = false;
		}
	}

	async function handleCloudRegister() {
		busy = true;
		error = '';
		try {
			await publicApi(cloudUrl, '/auth/register', {
				email,
				name: userName.trim(),
				password,
				...(cloudCompany.trim() ? { company: cloudCompany.trim(), terms } : {})
			});
			cloudView = 'verify';
		} catch (e) {
			error = cloudErrorMessage(e);
		} finally {
			busy = false;
		}
	}

	async function checkVerifiedOnFocus() {
		if (step !== 'cloud' || cloudView !== 'verify' || busy) return;
		try {
			const res = await login(cloudUrl, email, password);
			if (res === 'mfa') {
				cloudView = 'login';
				needsCode = true;
				return;
			}
			removeStorageItem(IMPORTED, LEGACY_IMPORTED);
			onboarding.completeWizard();
			location.reload();
		} catch {
			// still unverified
		}
	}

	async function saveCompanyStep() {
		const trimmed = companyName.trim();
		if (!trimmed) return;
		busy = true;
		error = '';
		try {
			const [companies, org, inv] = await Promise.all([
				listCompanies(),
				getOrganizationSettings(),
				getInvoiceSettings()
			]);

			const companyPayload = {
				name: trimmed,
				legal_name: trimmed,
				street: street.trim() || null,
				postal_code: postalCode.trim() || null,
				city: city.trim() || null,
				country_code: legalCountry,
				tax_number: null,
				vat_id: vatin.trim() || null,
				bank_account_holder: trimmed,
				bank_iban: bankIban.trim() || null,
				bank_bic: null,
				bank_name: null
			};

			if (companies.length > 0) {
				await updateCompany(companies[0].id, companyPayload);
			} else {
				await createCompany(companyPayload);
			}

			const countryEntry = LEGAL_COUNTRIES.find((c) => c.value === legalCountry);
			await saveOrganizationSettings({
				...org,
				name: trimmed,
				country: countryEntry?.label ?? legalCountry,
				street: street.trim(),
				postal_code: postalCode.trim(),
				city: city.trim(),
				vatin: vatin.trim(),
				bank_account_holder: trimmed,
				bank_iban: bankIban.trim(),
				default_legal_country: legalCountry,
				// Smart DE default: ZUGFeRD (EN 16931 PDF/A-3) right out of the box.
				einvoice_format: legalCountry === 'DE' ? 'zugferd' : org.einvoice_format
			});

			const smallBusinessNote =
				'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.';
			if (logoDataUrl || smallBusiness) {
				await saveInvoiceSettings({
					...inv,
					...(logoDataUrl ? { company_logo_data_url: logoDataUrl } : {}),
					...(smallBusiness && !inv.notes.includes('§ 19 UStG')
						? { notes: inv.notes ? `${inv.notes}\n${smallBusinessNote}` : smallBusinessNote }
						: {})
				});
			}

			step = 'firstAction';
		} catch (e) {
			error = messageForUnknown(e);
		} finally {
			busy = false;
		}
	}

	async function startAction(kind: 'invoice' | 'receipt' | 'demo' | 'clanker' | 'dashboard') {
		busy = true;
		error = '';
		try {
			onboarding.completeWizard();
			if (kind === 'invoice') {
				await goto('/rechnungen/neu');
			} else if (kind === 'receipt') {
				await goto('/eingehende-rechnungen');
			} else if (kind === 'clanker') {
				await goto('/einstellungen/cloud');
			} else if (kind === 'demo') {
				const ids = await seedDemoWorkspace();
				await goto(`/rechnungen/${ids.invoiceId}`);
			} else {
				await goto('/uebersicht');
			}
		} catch (e) {
			toasts.error(messageForUnknown(e));
		} finally {
			busy = false;
		}
	}

	const openLegal = (path: string) => openExternal(`${cloudUrl.replace(/\/+$/, '')}${path}`);
</script>

<svelte:window onfocus={checkVerifiedOnFocus} />

<div
	class="fixed inset-0 z-[150] flex items-center justify-center overflow-y-auto bg-zinc-950/60 p-4 backdrop-blur-md"
	role="dialog"
	aria-modal="true"
	aria-labelledby="onboarding-title"
	data-testid="onboarding-wizard"
	transition:fade={{ duration: 200 }}
>
	<div
		class="my-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-float dark:border-zinc-700/70 dark:bg-zinc-900"
		transition:fly={{ y: 12, duration: 260, easing: cubicOut }}
	>
		<!-- Top bar: Brand + Progress + Skip -->
		<div class="flex items-center justify-between gap-4 border-b border-zinc-200/70 px-6 py-4 dark:border-zinc-800">
			<div class="flex items-center gap-2.5">
				<img src="/clankbook.svg" alt="" class="h-7 w-7 rounded-lg shadow-soft" />
				<span class="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">Clankbook</span>
				<span class="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
					{tp('onboarding.stepLabel', { step: stepNumber, total: 3 })}
				</span>
			</div>
			<button
				type="button"
				onclick={handleSkip}
				class="text-xs font-medium text-zinc-500 transition hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
				data-testid="onboarding-skip"
			>
				{t('onboarding.skip')}
			</button>
		</div>

		<!-- Progress bar -->
		<div class="h-0.5 w-full bg-zinc-100 dark:bg-zinc-800">
			<div
				class="h-full bg-accent-600 transition-[width] duration-300 ease-spring dark:bg-accent-400"
				style="width: {(stepNumber / 3) * 100}%"
			></div>
		</div>

		<div class="p-6 sm:p-8">
			{#if step === 'mode'}
				<div class="space-y-6">
					<div>
						<p class="text-[11px] font-semibold uppercase tracking-wider text-accent-600 dark:text-accent-400">
							{t('onboarding.welcomeEyebrow')}
						</p>
						<h1 id="onboarding-title" class="mt-1 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
							{t('onboarding.step1Title')}
						</h1>
						<p class="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400">
							{t('onboarding.step1Subtitle')}
						</p>
					</div>

					<div class="grid gap-3 sm:grid-cols-2">
						<button
							type="button"
							onclick={() => (step = 'company')}
							data-testid="onboarding-mode-local"
							class="group flex flex-col justify-between gap-4 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 text-left transition duration-200 ease-spring hover:-translate-y-0.5 hover:border-accent-500/60 hover:bg-white hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40 dark:border-zinc-700/80 dark:bg-zinc-800/40 dark:hover:border-accent-400/60 dark:hover:bg-zinc-800"
						>
							<div class="flex items-start justify-between gap-2">
								<span class="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-50 text-accent-600 ring-1 ring-accent-600/15 dark:bg-accent-500/15 dark:text-accent-300 dark:ring-accent-400/20">
									<svg class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6"><path stroke-linecap="round" stroke-linejoin="round" d="M9 17.25v1.007a3 3 0 01-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0115 18.257V17.25m6-12V15a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 15V5.25A2.25 2.25 0 015.25 3h13.5A2.25 2.25 0 0121 5.25z" /></svg>
								</span>
								<span class="badge badge-green">{t('onboarding.modeLocalBadge')}</span>
							</div>
							<div>
								<p class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t('onboarding.modeLocalTitle')}</p>
								<p class="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">{t('onboarding.modeLocalDesc')}</p>
							</div>
						</button>

						<button
							type="button"
							onclick={() => {
								cloudView = 'login';
								error = '';
								step = 'cloud';
							}}
							data-testid="onboarding-mode-cloud"
							class="group flex flex-col justify-between gap-4 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 text-left transition duration-200 ease-spring hover:-translate-y-0.5 hover:border-accent-500/60 hover:bg-white hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40 dark:border-zinc-700/80 dark:bg-zinc-800/40 dark:hover:border-accent-400/60 dark:hover:bg-zinc-800"
						>
							<div class="flex items-start justify-between gap-2">
								<span class="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-600/15 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/20">
									<svg class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6"><path stroke-linecap="round" stroke-linejoin="round" d="M2.25 15a4.5 4.5 0 004.5 4.5H18a3.75 3.75 0 001.332-7.257 3 3 0 00-3.758-3.848 5.25 5.25 0 00-10.233 2.33A4.502 4.502 0 002.25 15z" /></svg>
								</span>
								<span class="badge badge-blue">{t('onboarding.modeCloudBadge')}</span>
							</div>
							<div>
								<p class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t('onboarding.modeCloudTitle')}</p>
								<p class="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">{t('onboarding.modeCloudDesc')}</p>
							</div>
						</button>
					</div>

					<button
						type="button"
						onclick={() => {
							onboarding.completeWizard();
							void goto('/einstellungen/cloud');
						}}
						class="flex w-full items-center justify-between gap-3 rounded-xl border border-zinc-200/80 px-4 py-3 text-left transition hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50"
					>
						<div>
							<p class="text-sm font-medium text-zinc-800 dark:text-zinc-200">{t('onboarding.modeInviteTitle')}</p>
							<p class="text-xs text-zinc-500 dark:text-zinc-400">{t('onboarding.modeInviteDesc')}</p>
						</div>
						<svg class="h-4 w-4 shrink-0 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6"><path stroke-linecap="round" stroke-linejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" /></svg>
					</button>
				</div>
			{:else if step === 'cloud'}
				<div class="space-y-5">
					<div>
						<h1 id="onboarding-title" class="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
							{cloudView === 'register' ? t('cloudSettings.createAccount') : t('onboarding.cloudSignInTitle')}
						</h1>
						{#if cloudView === 'register'}
							<p class="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
								<strong>{t('cloudSettings.trialStrong')}</strong>{t('cloudSettings.trialRest')}
							</p>
						{/if}
					</div>

					{#if cloudView === 'verify'}
						<div class="space-y-4 rounded-xl bg-accent-500/10 p-4 text-sm ring-1 ring-accent-600/15">
							<p>
								{t('cloudSettings.verifyLead')} <strong>{email}</strong>
								{t('cloudSettings.verifyRest')}
							</p>
							<div class="flex flex-wrap gap-2">
								<button type="button" class="btn-primary" onclick={handleCloudLogin} disabled={busy}>
									{t('cloudSettings.confirmed')}
								</button>
								<button type="button" class="btn-secondary" onclick={() => (cloudView = 'login')}>
									{t('onboarding.back')}
								</button>
							</div>
						</div>
					{:else}
						<div class="grid gap-3 sm:grid-cols-2">
							{#if cloudView === 'register'}
								<div>
									<label class="label" for="ob-cloud-company">{t('cloudSettings.company')}</label>
									<input id="ob-cloud-company" class="input-base input-valid mt-1 w-full" bind:value={cloudCompany} placeholder={t('cloudSettings.companyPlaceholder')} />
								</div>
								<div>
									<label class="label" for="ob-cloud-name">{t('common.name')}</label>
									<input id="ob-cloud-name" class="input-base input-valid mt-1 w-full" bind:value={userName} />
								</div>
							{/if}
							<div class={cloudView === 'login' ? 'sm:col-span-2' : ''}>
								<label class="label" for="ob-cloud-email">{t('cloudSettings.email')}</label>
								<input id="ob-cloud-email" type="email" class="input-base input-valid mt-1 w-full" bind:value={email} />
							</div>
							<div class={cloudView === 'login' ? 'sm:col-span-2' : ''}>
								<label class="label" for="ob-cloud-pw">
									{cloudView === 'register' ? t('cloudSettings.passwordMin') : t('security.password')}
								</label>
								<div class="relative mt-1">
									<input
										id="ob-cloud-pw"
										type={showPassword ? 'text' : 'password'}
										class="input-base input-valid w-full pr-10"
										bind:value={password}
									/>
									<button
										type="button"
										onclick={() => (showPassword = !showPassword)}
										class="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center justify-center rounded p-1 text-zinc-400 transition-colors hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
										aria-label={showPassword ? t('onboarding.passwordHide') : t('onboarding.passwordShow')}
									>
										{#if showPassword}
											<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" /></svg>
										{:else}
											<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" /><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
										{/if}
									</button>
								</div>
								{#if cloudView === 'register'}
									<p class="mt-1 text-[11px] {pwCharsLeft === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500'}">
										{pwCharsLeft === 0
											? tp('onboarding.passwordCharsOk', { count: password.length })
											: tp('onboarding.passwordCharsMore', { left: pwCharsLeft })}
									</p>
								{/if}
							</div>
							{#if cloudView === 'login' && needsCode}
								<div class="sm:col-span-2">
									<label class="label" for="ob-cloud-totp">{t('security.codeOrRecovery')}</label>
									<input id="ob-cloud-totp" class="input-base input-valid mt-1 w-full" bind:value={totpCode} />
								</div>
							{/if}
						</div>

						{#if cloudView === 'register' && cloudCompany.trim()}
							<label class="flex items-start gap-2 text-xs text-zinc-600 dark:text-zinc-300">
								<input type="checkbox" class="mt-0.5" bind:checked={terms} />
								<span>
									{t('cloudSettings.termsLead')}
									<button type="button" class="text-accent-600 hover:underline dark:text-accent-400" onclick={() => openLegal('/agb')}>{t('cloudSettings.termsAgb')}</button>
									{t('cloudSettings.termsAnd')}
									<button type="button" class="text-accent-600 hover:underline dark:text-accent-400" onclick={() => openLegal('/avv')}>{t('cloudSettings.termsAvv')}</button>.
								</span>
							</label>
						{/if}

						{#if showCustomServer}
							<div>
								<label class="label" for="ob-cloud-url">Server</label>
								<input id="ob-cloud-url" class="input-base input-valid mt-1 w-full" bind:value={cloudUrl} placeholder={DEFAULT_URL} />
							</div>
						{:else}
							<button type="button" class="text-xs text-zinc-500 hover:underline dark:text-zinc-400" onclick={() => (showCustomServer = true)}>
								{t('cloudSettings.customServer')}
							</button>
						{/if}

						{#if error}
							<p class="text-xs text-red-600 dark:text-red-400">{error}</p>
						{/if}

						<div class="flex flex-wrap items-center justify-between gap-3 pt-2">
							<button type="button" class="btn-secondary" onclick={() => (step = 'mode')}>
								{t('onboarding.back')}
							</button>
							<div class="flex flex-wrap items-center gap-3">
								{#if cloudView === 'login'}
									<button type="button" class="text-xs font-medium text-accent-600 hover:underline dark:text-accent-400" onclick={() => ((cloudView = 'register'), (error = ''))}>
										{t('onboarding.cloudCreateLink')}
									</button>
									<button type="button" class="btn-primary" onclick={handleCloudLogin} disabled={busy || !email || !password}>
										{t('cloudSettings.signIn')}
									</button>
								{:else}
									<button type="button" class="text-xs font-medium text-zinc-500 hover:underline dark:text-zinc-400" onclick={() => ((cloudView = 'login'), (error = ''))}>
										{t('onboarding.cloudBackToLogin')}
									</button>
									<button
										type="button"
										class="btn-primary"
										onclick={handleCloudRegister}
										disabled={busy || !email || !userName.trim() || password.length < 12 || (!!cloudCompany.trim() && !terms)}
									>
										{t('cloudSettings.register')}
									</button>
								{/if}
							</div>
						</div>
					{/if}
				</div>
			{:else if step === 'company'}
				<form
					class="space-y-5"
					onsubmit={(e) => {
						e.preventDefault();
						void saveCompanyStep();
					}}
				>
					<div>
						<h1 id="onboarding-title" class="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
							{t('onboarding.step2Title')}
						</h1>
						<p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
							{t('onboarding.step2Subtitle')}
						</p>
					</div>

					<div class="grid gap-4 sm:grid-cols-3">
						<div class="sm:col-span-2">
							<label class="label" for="ob-company-name">{t('onboarding.companyNameLabel')}</label>
							<input
								id="ob-company-name"
								class="input-base input-valid mt-1 w-full"
								bind:value={companyName}
								placeholder={t('onboarding.companyNamePlaceholder')}
								required
							/>
						</div>
						<div>
							<label class="label" for="ob-country">{t('onboarding.countryLabel')}</label>
							<select id="ob-country" class="input-base input-valid mt-1 w-full" bind:value={legalCountry}>
								{#each LEGAL_COUNTRIES as c (c.value)}
									<option value={c.value}>{c.label}</option>
								{/each}
							</select>
						</div>
					</div>

					{#if legalCountry === 'DE'}
						<div class="space-y-2.5 rounded-xl bg-zinc-50 p-3.5 ring-1 ring-zinc-900/5 dark:bg-zinc-800/50 dark:ring-white/10">
							<label class="flex cursor-pointer items-start gap-2.5">
								<input type="checkbox" class="mt-0.5 h-4 w-4 rounded accent-accent-600" bind:checked={smallBusiness} />
								<span class="space-y-0.5">
									<span class="block text-sm font-medium text-zinc-900 dark:text-zinc-100">{t('onboarding.smallBusinessLabel')}</span>
									<span class="block text-xs text-zinc-500 dark:text-zinc-400">{t('onboarding.smallBusinessHint')}</span>
								</span>
							</label>
							<p class="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
								<svg class="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
								{t('onboarding.zugferdNote')}
							</p>
						</div>
					{/if}

					<div class="rounded-xl border border-zinc-200/80 dark:border-zinc-700/70">
						<button
							type="button"
							onclick={() => (showOptional = !showOptional)}
							aria-expanded={showOptional}
							class="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100"
						>
							<span>{t('onboarding.optionalDetailsToggle')}</span>
							<svg class="h-4 w-4 transition-transform duration-200 {showOptional ? 'rotate-180' : ''}" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" /></svg>
						</button>
						{#if showOptional}
							<div class="grid gap-3 border-t border-zinc-200/70 p-4 sm:grid-cols-2 dark:border-zinc-700/70">
								<div class="sm:col-span-2">
									<label class="label" for="ob-street">{t('settings.streetLabel')}</label>
									<input id="ob-street" class="input-base input-valid mt-1 w-full" bind:value={street} placeholder={t('settings.streetPlaceholder')} />
								</div>
								<div>
									<label class="label" for="ob-zip">{t('settings.postalCode')}</label>
									<input id="ob-zip" class="input-base input-valid mt-1 w-full" bind:value={postalCode} placeholder="10115" />
								</div>
								<div>
									<label class="label" for="ob-city">{t('settings.cityLabel')}</label>
									<input id="ob-city" class="input-base input-valid mt-1 w-full" bind:value={city} placeholder="Berlin" />
								</div>
								<div>
									<label class="label" for="ob-vat">{t('settings.vatinLabel')}</label>
									<input id="ob-vat" class="input-base input-valid mt-1 w-full" bind:value={vatin} placeholder="DE123456789" />
								</div>
								<div>
									<label class="label" for="ob-iban">{t('settings.bankIban')}</label>
									<input id="ob-iban" class="input-base input-valid mt-1 w-full" bind:value={bankIban} placeholder="DE89 3704 0044 …" />
								</div>
								<div class="sm:col-span-2">
									<label class="label" for="ob-logo">{t('settings.companyLogo')}</label>
									<div class="mt-1 flex items-center gap-3">
										{#if logoDataUrl}
											<img src={logoDataUrl} alt="" class="h-10 w-auto rounded-lg bg-white p-1 ring-1 ring-zinc-900/10" />
										{/if}
										<input id="ob-logo" type="file" accept="image/*" onchange={handleLogoChange} class="text-xs text-zinc-500 file:mr-2 file:rounded-md file:border-0 file:bg-zinc-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-zinc-700 hover:file:bg-zinc-200 dark:file:bg-zinc-800 dark:file:text-zinc-200" />
									</div>
								</div>
							</div>
						{/if}
					</div>

					{#if error}
						<p class="text-xs text-red-600 dark:text-red-400">{error}</p>
					{/if}

					<div class="flex items-center justify-between pt-2">
						{#if !isWeb()}
							<button type="button" class="btn-secondary" onclick={() => (step = 'mode')}>
								{t('onboarding.back')}
							</button>
						{:else}
							<span></span>
						{/if}
						<button type="submit" class="btn-primary" disabled={busy || !companyName.trim()} data-testid="onboarding-company-next">
							{busy ? t('common.saving') : t('onboarding.next')}
						</button>
					</div>
				</form>
			{:else}
				<div class="space-y-5">
					<div>
						<h1 id="onboarding-title" class="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
							{t('onboarding.step3Title')}
						</h1>
						<p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
							{t('onboarding.step3Subtitle')}
						</p>
					</div>

					<div class="grid gap-3 sm:grid-cols-2">
						<button
							type="button"
							disabled={busy}
							onclick={() => startAction('invoice')}
							data-testid="onboarding-action-invoice"
							class="flex flex-col gap-2 rounded-xl border border-accent-500/30 bg-accent-50/40 p-4 text-left transition duration-200 ease-spring hover:-translate-y-0.5 hover:border-accent-500/60 hover:bg-accent-50/70 hover:shadow-soft dark:border-accent-400/30 dark:bg-accent-950/30 dark:hover:bg-accent-950/50"
						>
							<span class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t('onboarding.actionInvoiceTitle')}</span>
							<span class="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">{t('onboarding.actionInvoiceDesc')}</span>
						</button>

						<button
							type="button"
							disabled={busy}
							onclick={() => startAction('receipt')}
							data-testid="onboarding-action-receipt"
							class="flex flex-col gap-2 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 text-left transition duration-200 ease-spring hover:-translate-y-0.5 hover:border-zinc-300 hover:bg-white hover:shadow-soft dark:border-zinc-700/80 dark:bg-zinc-800/40 dark:hover:bg-zinc-800"
						>
							<span class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t('onboarding.actionReceiptTitle')}</span>
							<span class="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">{t('onboarding.actionReceiptDesc')}</span>
						</button>

						<button
							type="button"
							disabled={busy}
							onclick={() => startAction('demo')}
							data-testid="onboarding-action-demo"
							class="flex flex-col gap-2 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 text-left transition duration-200 ease-spring hover:-translate-y-0.5 hover:border-zinc-300 hover:bg-white hover:shadow-soft dark:border-zinc-700/80 dark:bg-zinc-800/40 dark:hover:bg-zinc-800"
						>
							<span class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t('onboarding.actionDemoTitle')}</span>
							<span class="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">{t('onboarding.actionDemoDesc')}</span>
						</button>

						<button
							type="button"
							disabled={busy}
							onclick={() => startAction('clanker')}
							data-testid="onboarding-action-clanker"
							class="flex flex-col gap-2 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 text-left transition duration-200 ease-spring hover:-translate-y-0.5 hover:border-zinc-300 hover:bg-white hover:shadow-soft dark:border-zinc-700/80 dark:bg-zinc-800/40 dark:hover:bg-zinc-800"
						>
							<span class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t('onboarding.actionClankerTitle')}</span>
							<span class="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">{t('onboarding.actionClankerDesc')}</span>
						</button>
					</div>

					<div class="flex justify-end pt-1">
						<button type="button" class="btn-secondary" disabled={busy} onclick={() => startAction('dashboard')}>
							{t('onboarding.goDashboard')}
						</button>
					</div>
				</div>
			{/if}
		</div>
	</div>
</div>
