<script lang="ts">
	import { onMount } from 'svelte';
	import { CloudError, login, publicApi, savedAccount } from '$lib/cloud';
	import { openExternal } from '$lib/platform';
	import { messageForUnknown } from '$lib/shared/errors';
	import { removeStorageItem } from '$lib/storage';
	import { setLocale, t, tp } from '$lib/i18n';
	import { theme } from '$lib/ui/theme.svelte';

	type Props = {
		onAuthenticated: () => Promise<void>;
	};

	let { onAuthenticated }: Props = $props();

	const DEFAULT_URL =
		(import.meta.env.VITE_DEFAULT_CLOUD_URL as string | undefined)?.trim() ||
		'https://api.clankbook.app';
	const IMPORTED = 'clankbook.cloud.imported';
	const LEGACY_IMPORTED = 'bookie.cloud.imported';

	const saved = savedAccount();
	let mode = $state<'login' | 'register' | 'forgot' | 'verify'>('login');
	let serverUrl = $state(saved?.url ?? DEFAULT_URL);
	let showCustomServer = $state((saved?.url ?? DEFAULT_URL) !== DEFAULT_URL);
	let email = $state(saved?.email ?? '');
	let name = $state('');
	let companyName = $state('');
	let password = $state('');
	let showPassword = $state(false);
	let terms = $state(false);
	let needsCode = $state(false);
	let code = $state('');
	let busy = $state(false);
	let notice = $state('');
	let error = $state('');

	const pwCharsLeft = $derived(Math.max(0, 12 - password.length));

	const errorText = (e: unknown) => {
		const k = e instanceof CloudError ? `cloudSettings.errors.${e.code}` : '';
		return (k && t(k) !== k && t(k)) || messageForUnknown(e);
	};

	onMount(() => {
		const params = new URLSearchParams(location.search);
		const langParam = params.get('lang');
		if (langParam === 'en' || langParam === 'de') {
			setLocale(langParam);
		}
		const modeParam = params.get('mode');
		if (modeParam === 'signup' || params.has('neu') || params.has('plan')) {
			mode = 'register';
		}
		const emailParam = params.get('email');
		if (emailParam) {
			email = emailParam.trim();
		}
		// Never populate serverUrl from the URL query string: a crafted link to
		// app.clankbook.app/?server=https://evil.example would hijack credentials/MFA.
		// Self-hosted users can set a custom server manually via the custom-server control.
	});

	function switchMode(next: 'login' | 'register' | 'forgot' | 'verify') {
		mode = next;
		error = '';
		notice = '';
		if (next !== 'login') {
			needsCode = false;
			code = '';
		}
	}

	async function handleLogin(e?: SubmitEvent) {
		e?.preventDefault();
		if (busy || !serverUrl.trim() || !email.trim() || !password) return;
		busy = true;
		error = '';
		notice = '';
		try {
			const res = await login(
				serverUrl.trim(),
				email.trim(),
				password,
				needsCode ? code : undefined
			);
			if (res === 'mfa') {
				mode = 'login';
				needsCode = true;
				return;
			}
			removeStorageItem(IMPORTED, LEGACY_IMPORTED);
			await onAuthenticated();
		} catch (err) {
			error = errorText(err);
		} finally {
			busy = false;
		}
	}

	async function handleRegister(e: SubmitEvent) {
		e.preventDefault();
		if (
			busy ||
			!serverUrl.trim() ||
			!email.trim() ||
			!name.trim() ||
			password.length < 12 ||
			(!!companyName.trim() && !terms)
		) {
			return;
		}
		busy = true;
		error = '';
		notice = '';
		try {
			await publicApi(serverUrl.trim(), '/auth/register', {
				email: email.trim(),
				name: name.trim(),
				password,
				...(companyName.trim() ? { company: companyName.trim(), terms } : {})
			});
			mode = 'verify';
		} catch (err) {
			error = errorText(err);
		} finally {
			busy = false;
		}
	}

	async function handleForgot(e: SubmitEvent) {
		e.preventDefault();
		if (busy || !serverUrl.trim() || !email.trim()) return;
		busy = true;
		error = '';
		notice = '';
		try {
			await publicApi(serverUrl.trim(), '/auth/password/forgot', { email: email.trim() });
			mode = 'login';
			notice = t('cloudSettings.resetSent');
		} catch (err) {
			error = errorText(err);
		} finally {
			busy = false;
		}
	}

	async function checkVerifiedOnFocus() {
		if (mode !== 'verify' || busy) return;
		try {
			const res = await login(serverUrl.trim(), email.trim(), password);
			if (res === 'mfa') {
				mode = 'login';
				needsCode = true;
				return;
			}
			removeStorageItem(IMPORTED, LEGACY_IMPORTED);
			await onAuthenticated();
		} catch {
			// still unverified — user can click the confirm button once verified
		}
	}

	const openLegal = (path: string) => openExternal(`${serverUrl.trim().replace(/\/+$/, '')}${path}`);
</script>

<svelte:window onfocus={checkVerifiedOnFocus} />

<div
	class="flex min-h-screen flex-col items-center justify-center bg-zinc-100 px-4 py-10 text-zinc-900 antialiased dark:bg-zinc-950 dark:text-zinc-100"
	data-testid="web-auth-gate"
>
	<div class="fixed right-4 top-4">
		<button
			type="button"
			onclick={() => theme.cycle()}
			class="rounded-lg bg-white/80 px-2.5 py-1.5 text-xs font-medium text-zinc-600 shadow-soft ring-1 ring-zinc-900/5 transition hover:bg-white hover:text-zinc-900 dark:bg-zinc-900/80 dark:text-zinc-300 dark:ring-white/10 dark:hover:bg-zinc-800"
			aria-label={t('common.theme')}
		>
			{theme.value === 'light'
				? t('common.themeLight')
				: theme.value === 'dark'
					? t('common.themeDark')
					: t('common.themeSystem')}
		</button>
	</div>

	<div class="w-full max-w-md space-y-6">
		<!-- Brand Header -->
		<div class="flex flex-col items-center text-center">
			<img src="/clankbook.svg" alt="Clankbook" class="h-12 w-12 rounded-2xl shadow-float" />
			<p class="mt-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-600 dark:text-accent-400">
				{t('webAuth.eyebrow')}
			</p>
			<h1 class="mt-1 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
				{#if mode === 'register' || mode === 'verify'}
					{t('webAuth.titleSignup')}
				{:else if mode === 'forgot'}
					{t('webAuth.titleForgot')}
				{:else}
					{t('webAuth.titleLogin')}
				{/if}
			</h1>
			<p class="mt-1.5 max-w-sm text-sm text-zinc-500 dark:text-zinc-400">
				{#if mode === 'register' || mode === 'verify'}
					{t('webAuth.subtitleSignup')}
				{:else if mode === 'forgot'}
					{t('webAuth.subtitleForgot')}
				{:else}
					{t('webAuth.subtitleLogin')}
				{/if}
			</p>
		</div>

		<!-- Auth Card -->
		<div class="rounded-2xl border border-zinc-200/80 bg-white p-6 shadow-float dark:border-zinc-800 dark:bg-zinc-900">
			{#if mode === 'login' || mode === 'register'}
				<div
					class="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800/80"
					role="tablist"
				>
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'login'}
						onclick={() => switchMode('login')}
						data-testid="web-auth-tab-login"
						class="rounded-lg px-3 py-1.5 text-xs font-semibold transition {mode === 'login'
							? 'bg-white text-zinc-900 shadow-soft dark:bg-zinc-700 dark:text-white'
							: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
					>
						{t('webAuth.tabLogin')}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'register'}
						onclick={() => switchMode('register')}
						data-testid="web-auth-tab-signup"
						class="rounded-lg px-3 py-1.5 text-xs font-semibold transition {mode === 'register'
							? 'bg-white text-zinc-900 shadow-soft dark:bg-zinc-700 dark:text-white'
							: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
					>
						{t('webAuth.tabSignup')}
					</button>
				</div>
			{/if}

			{#if mode === 'verify'}
				<div class="space-y-4">
					<div class="rounded-xl bg-accent-500/10 p-4 text-sm text-zinc-800 ring-1 ring-accent-600/15 dark:text-zinc-100">
						{t('cloudSettings.verifyLead')} <strong>{email}</strong>
						{t('cloudSettings.verifyRest')}
					</div>
					{#if error}
						<p class="text-xs text-red-600 dark:text-red-400" role="alert">{error}</p>
					{/if}
					<div class="flex flex-wrap gap-2">
						<button
							type="button"
							class="btn-primary flex-1 justify-center"
							onclick={() => handleLogin()}
							disabled={busy}
						>
							{t('cloudSettings.confirmed')}
						</button>
						<button type="button" class="btn-secondary" onclick={() => switchMode('login')}>
							{t('common.back')}
						</button>
					</div>
				</div>
			{:else if mode === 'forgot'}
				<form class="space-y-4" onsubmit={handleForgot}>
					<div>
						<label class="label" for="web-auth-email">{t('cloudSettings.email')}</label>
						<input
							id="web-auth-email"
							type="email"
							autocomplete="email"
							required
							class="input-base input-valid mt-1 w-full"
							bind:value={email}
						/>
					</div>

					{#if showCustomServer}
						<div>
							<label class="label" for="web-auth-server">{t('webAuth.serverLabel')}</label>
							<input
								id="web-auth-server"
								class="input-base input-valid mt-1 w-full"
								bind:value={serverUrl}
								placeholder={DEFAULT_URL}
							/>
						</div>
					{:else}
						<button
							type="button"
							data-testid="web-auth-custom-server"
							class="text-xs text-zinc-500 hover:underline dark:text-zinc-400"
							onclick={() => (showCustomServer = true)}
						>
							{t('cloudSettings.customServer')}
						</button>
					{/if}

					{#if error}
						<p class="text-xs text-red-600 dark:text-red-400" role="alert">{error}</p>
					{/if}

					<div class="flex flex-col gap-2 pt-1">
						<button
							type="submit"
							class="btn-primary w-full justify-center"
							disabled={busy || !serverUrl.trim() || !email.trim()}
						>
							{t('cloudSettings.sendReset')}
						</button>
						<button
							type="button"
							class="btn-secondary w-full justify-center"
							onclick={() => switchMode('login')}
						>
							{t('webAuth.backToLogin')}
						</button>
					</div>
				</form>
			{:else if mode === 'register'}
				<form class="space-y-3.5" onsubmit={handleRegister}>
					<div class="rounded-xl bg-accent-500/10 px-3.5 py-2.5 text-xs text-zinc-700 ring-1 ring-accent-600/15 dark:text-zinc-200">
						<strong>{t('cloudSettings.trialStrong')}</strong>{t('cloudSettings.trialRest')}
					</div>

					<div>
						<label class="label" for="web-auth-company">{t('cloudSettings.company')}</label>
						<input
							id="web-auth-company"
							autocomplete="organization"
							class="input-base input-valid mt-1 w-full"
							bind:value={companyName}
							placeholder={t('cloudSettings.companyPlaceholder')}
						/>
					</div>

					<div>
						<label class="label" for="web-auth-name">{t('common.name')}</label>
						<input
							id="web-auth-name"
							autocomplete="name"
							required
							class="input-base input-valid mt-1 w-full"
							bind:value={name}
						/>
					</div>

					<div>
						<label class="label" for="web-auth-email">{t('cloudSettings.email')}</label>
						<input
							id="web-auth-email"
							type="email"
							autocomplete="email"
							required
							class="input-base input-valid mt-1 w-full"
							bind:value={email}
						/>
					</div>

					<div>
						<label class="label" for="web-auth-password">{t('cloudSettings.passwordMin')}</label>
						<div class="relative mt-1">
							<input
								id="web-auth-password"
								type={showPassword ? 'text' : 'password'}
								autocomplete="new-password"
								required
								minlength="12"
								class="input-base input-valid w-full pr-10"
								bind:value={password}
							/>
							<button
								type="button"
								onclick={() => (showPassword = !showPassword)}
								aria-label={showPassword ? t('onboarding.passwordHide') : t('onboarding.passwordShow')}
								class="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center justify-center rounded p-1 text-zinc-400 transition-colors hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
							>
								{#if showPassword}
									<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" /></svg>
								{:else}
									<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" /><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
								{/if}
							</button>
						</div>
						<p class="mt-1 text-[11px] {pwCharsLeft === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500 dark:text-zinc-400'}">
							{pwCharsLeft === 0
								? tp('onboarding.passwordCharsOk', { count: password.length })
								: tp('onboarding.passwordCharsMore', { left: pwCharsLeft })}
						</p>
					</div>

					{#if companyName.trim()}
						<label class="flex items-start gap-2 text-xs text-zinc-600 dark:text-zinc-300">
							<input type="checkbox" class="mt-0.5 accent-accent-600" bind:checked={terms} />
							<span>
								{t('cloudSettings.termsLead')}
								<button
									type="button"
									class="text-accent-600 hover:underline dark:text-accent-400"
									onclick={() => openLegal('/agb')}
								>
									{t('cloudSettings.termsAgb')}
								</button>
								{t('cloudSettings.termsAnd')}
								<button
									type="button"
									class="text-accent-600 hover:underline dark:text-accent-400"
									onclick={() => openLegal('/avv')}
								>
									{t('cloudSettings.termsAvv')}
								</button>.
							</span>
						</label>
					{/if}

					{#if showCustomServer}
						<div>
							<label class="label" for="web-auth-server">{t('webAuth.serverLabel')}</label>
							<input
								id="web-auth-server"
								class="input-base input-valid mt-1 w-full"
								bind:value={serverUrl}
								placeholder={DEFAULT_URL}
							/>
						</div>
					{:else}
						<button
							type="button"
							data-testid="web-auth-custom-server"
							class="text-xs text-zinc-500 hover:underline dark:text-zinc-400"
							onclick={() => (showCustomServer = true)}
						>
							{t('cloudSettings.customServer')}
						</button>
					{/if}

					{#if error}
						<p class="text-xs text-red-600 dark:text-red-400" role="alert">{error}</p>
					{/if}

					<button
						type="submit"
						data-testid="web-auth-submit"
						class="btn-primary w-full justify-center"
						disabled={busy ||
							!serverUrl.trim() ||
							!email.trim() ||
							!name.trim() ||
							password.length < 12 ||
							(!!companyName.trim() && !terms)}
					>
						{t('cloudSettings.register')}
					</button>
				</form>
			{:else}
				<form class="space-y-4" onsubmit={handleLogin}>
					<div>
						<label class="label" for="web-auth-email">{t('cloudSettings.email')}</label>
						<input
							id="web-auth-email"
							type="email"
							autocomplete="email"
							required
							class="input-base input-valid mt-1 w-full"
							bind:value={email}
						/>
					</div>

					<div>
						<div class="flex items-center justify-between">
							<label class="label" for="web-auth-password">{t('security.password')}</label>
							<button
								type="button"
								onclick={() => switchMode('forgot')}
								class="text-xs text-accent-600 hover:underline dark:text-accent-400"
							>
								{t('webAuth.forgotLink')}
							</button>
						</div>
						<div class="relative mt-1">
							<input
								id="web-auth-password"
								type={showPassword ? 'text' : 'password'}
								autocomplete="current-password"
								required
								class="input-base input-valid w-full pr-10"
								bind:value={password}
							/>
							<button
								type="button"
								onclick={() => (showPassword = !showPassword)}
								aria-label={showPassword ? t('onboarding.passwordHide') : t('onboarding.passwordShow')}
								class="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center justify-center rounded p-1 text-zinc-400 transition-colors hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
							>
								{#if showPassword}
									<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" /></svg>
								{:else}
									<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" /><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
								{/if}
							</button>
						</div>
					</div>

					{#if needsCode}
						<div>
							<label class="label" for="web-auth-totp">{t('security.codeOrRecovery')}</label>
							<input
								id="web-auth-totp"
								autocomplete="one-time-code"
								class="input-base input-valid mt-1 w-full"
								bind:value={code}
							/>
						</div>
					{/if}

					{#if showCustomServer}
						<div>
							<label class="label" for="web-auth-server">{t('webAuth.serverLabel')}</label>
							<input
								id="web-auth-server"
								class="input-base input-valid mt-1 w-full"
								bind:value={serverUrl}
								placeholder={DEFAULT_URL}
							/>
						</div>
					{:else}
						<button
							type="button"
							data-testid="web-auth-custom-server"
							class="text-xs text-zinc-500 hover:underline dark:text-zinc-400"
							onclick={() => (showCustomServer = true)}
						>
							{t('cloudSettings.customServer')}
						</button>
					{/if}

					{#if notice}
						<p class="text-xs text-emerald-600 dark:text-emerald-400" role="status">{notice}</p>
					{/if}
					{#if error}
						<p class="text-xs text-red-600 dark:text-red-400" role="alert">{error}</p>
					{/if}

					<button
						type="submit"
						data-testid="web-auth-submit"
						class="btn-primary w-full justify-center"
						disabled={busy || !serverUrl.trim() || !email.trim() || !password}
					>
						{t('cloudSettings.signIn')}
					</button>
				</form>
			{/if}
		</div>

		<!-- Offline Desktop Alternative -->
		<p class="text-center text-xs text-zinc-500 dark:text-zinc-400">
			{t('webAuth.desktopPrompt')}
			<a
				href="https://clankbook.app/#download"
				target="_blank"
				rel="noopener noreferrer"
				class="font-medium text-accent-600 hover:underline dark:text-accent-400"
			>
				{t('webAuth.desktopLink')}
			</a>
		</p>
	</div>
</div>
