<script lang="ts">
	import { refreshMe } from '$lib/session.svelte';
	import { onMount } from 'svelte';
	import { isWeb, openExternal } from '$lib/platform';
	import TextInput from '../../../common/TextInput.svelte';
	import Security from './Security.svelte';
	import ApiTokens from './ApiTokens.svelte';
	import ClankerIcon from './ClankerIcon.svelte';
	import { CLANKERS, MCP_DOWNLOAD_CMD } from '$lib/clankers';
	import { onboarding } from '$lib/onboarding.svelte';
	import { api, cloud, CloudError, keyringError, login, logout, publicApi, savedAccount, type Me } from '$lib/cloud';
	import { messageForUnknown } from '$lib/shared/errors';
	import { acceptInvitation } from '$lib/team';
	import { haltInbox } from '$lib/inbox.svelte';
	import { getLocaleFormatting, t, tp } from '$lib/i18n';
	import { getStorageItem, removeStorageItem } from '$lib/storage';
	import { countsOf, pushImport, pushOrganization, pushReceipts, readLocalImport, skipped, type ReceiptProgress } from '$lib/cloud-import';

	// Server error codes with a cloudSettings.errors.<code> text; t() returns the key itself when missing.
	const message = (e: unknown) => {
		const k = e instanceof CloudError ? `cloudSettings.errors.${e.code}` : '';
		return (k && t(k) !== k && t(k)) || messageForUnknown(e);
	};

	const initial = cloud();
	const saved = initial ?? savedAccount();
	let session = $state(initial);
	// verify: registered, waiting for the mail link; signs in by itself on return.
	// ?neu=1 (cloud teasers on Team / Urlaub, settings card) opens the signup.
	let mode = $state<'login' | 'register' | 'forgot' | 'verify'>('login');
	const DEFAULT_URL = 'https://api.clankbook.app';
	let url = $state(saved?.url ?? DEFAULT_URL);
	// Self-hosted / test servers only: hidden unless asked for or already in use.
	let customServer = $state((saved?.url ?? DEFAULT_URL) !== DEFAULT_URL);
	let email = $state(saved?.email ?? '');
	let name = $state('');
	let password = $state('');
	let showPassword = $state(false);
	let localCmdCopied = $state(false);
	let notice = $state('');
	let code = $state('');
	let needsCode = $state(false);
	let companyName = $state('');
	let terms = $state(false);
	let inviteToken = $state('');
	let me = $state<Me | null>(null);
	let busy = $state(false);
	let error = $state(
		!initial && keyringError ? t('cloudSettings.keyringError') : ''
	);

	const active = $derived(me?.companies.find((c) => c.id === me?.activeCompanyId));
	const pwCharsLeft = $derived(Math.max(0, 12 - password.length));

	async function copyLocalMcpCmd() {
		try {
			await navigator.clipboard.writeText(MCP_DOWNLOAD_CMD);
			localCmdCopied = true;
			onboarding.markMcpConfigured();
			setTimeout(() => (localCmdCopied = false), 1800);
		} catch {
			// clipboard unavailable
		}
	}

	onMount(async () => {
		if (!session && new URLSearchParams(location.search).has('neu')) mode = 'register'; // not at prerender
		if (session) await run(loadMe);
	});

	const loadMe = async () => {
		me = await refreshMe();
		const a = me.companies.find((c) => c.id === me?.activeCompanyId);
		// Switching to the cloud moves the local data along: automatically into the first
		// paid company this device administers (the button covers any further company).
		// Web Mode has no local SQLite file, so skip local import there.
		if (!isWeb() && a?.role === 'admin' && a.paid && !imported.length) await importLocal(a, true);
	};

	async function run(fn: () => Promise<unknown>) {
		busy = true;
		error = '';
		try {
			await fn();
		} catch (e) {
			error = message(e);
			session = cloud(); // a 401 cleared it: back to the login form
		} finally {
			busy = false;
		}
	}

	// Every page loads its data on mount, so a mode switch reloads the app.
	const signIn = () =>
		run(async () => {
			if ((await login(url, email, password, needsCode ? code : undefined)) === 'mfa') {
				mode = 'login';
				needsCode = true;
				return;
			}
			// A fresh sign-in always offers the import again (ids of another server
			// must not suppress it); the server refuses a non-empty company anyway.
			removeStorageItem(IMPORTED, LEGACY_IMPORTED);
			location.reload();
		});

	// The company (with the 14-day trial) is set up by the server at the first sign-in.
	const register = () =>
		run(async () => {
			await publicApi(url, '/auth/register', {
				email,
				name,
				password,
				...(companyName.trim() ? { company: companyName.trim(), terms } : {})
			});
			mode = 'verify';
			notice = '';
		});
	// Back from the browser after clicking the mail link: try quietly, stay put while unverified.
	async function verifiedYet() {
		try {
			if ((await login(url, email, password)) === 'mfa') return void (mode = 'login', (needsCode = true));
			removeStorageItem(IMPORTED, LEGACY_IMPORTED);
			location.reload();
		} catch {
			// still unverified (or offline): the button retries with a visible error
		}
	}

	const forgot = () =>
		run(async () => {
			await publicApi(url, '/auth/password/forgot', { email });
			mode = 'login';
			notice = t('cloudSettings.resetSent');
		});

	const switchMode = (m: typeof mode) => ((mode = m), (notice = error = ''));

	const signOut = () =>
		run(async () => {
			await logout();
			if (isWeb()) location.href = '/';
			else location.reload();
		});

	const createCompany = () =>
		run(async () => {
			await api('/companies', 'POST', { name: companyName, terms });
			me = await refreshMe();
			if (!isWeb() && active?.paid) await importLocal(active, true); // trial: move the local data in right away
		});
	// Open invitations to this address (from /me): join without pasting the mail link.
	const joinInvited = (id: number) =>
		run(async () => {
			await api('/api/invitations/accept', 'POST', { id });
			location.reload();
		});
	const legal = (path: string) => openExternal(`${url.replace(/\/+$/, '')}${path}`);
	const trialEnd = (iso: string) => new Date(iso).toLocaleDateString(getLocaleFormatting());

	// The server switches the session to the invited company: reload like a company switch.
	const acceptInvite = () =>
		run(async () => {
			await acceptInvitation(inviteToken);
			location.reload();
		});

	// Every page loads its data on mount, so a company switch reloads the app.
	const switchCompany = (companyId: number) =>
		run(async () => {
			haltInbox(); // a running pass must not book into the next company
			try {
				await api('/session/company', 'POST', { companyId });
			} catch (e) {
				haltInbox(false);
				throw e;
			}
			location.reload();
		});

	const openBilling = (path: '/billing/checkout' | '/billing/portal') =>
		run(async () => openExternal((await api<{ url: string }>(path, 'POST', {})).url));

	// Local → cloud import, offered once per cloud company (admin, paid).
	// shortcut: "already imported" is per device and reset on every sign-in, so a second device auto-imports into the next empty paid company; move it to the server if users run several devices.
	const IMPORTED = 'clankbook.cloud.imported';
	const LEGACY_IMPORTED = 'bookie.cloud.imported';
	const readImported = (): number[] => {
		try {
			return JSON.parse(getStorageItem(IMPORTED, LEGACY_IMPORTED) ?? '[]');
		} catch {
			return [];
		}
	};
	let imported = $state(readImported());
	const markImported = (id: number) => {
		imported = [...imported, id];
		try {
			localStorage.setItem(IMPORTED, JSON.stringify(imported));
		} catch {
			// only hides the section; the server refuses a second import anyway
		}
	};

	async function importLocal(target: { id: number; name: string }, auto: boolean) {
		const doc = await readLocalImport();
		const c = countsOf(doc);
		const { vat_taxes, ...data } = c; // VAT rates are seeded locally, they alone are no data
		if (auto && !Object.values(data).some(Boolean)) return;
		const text = tp('cloudSettings.importConfirm', {
			name: target.name,
			customers: c.customers,
			projects: c.projects,
			time_entries: c.time_entries,
			invoices: c.invoices,
			incoming: c.incoming_invoices,
			recurring: c.recurring_entries,
			vat: c.vat_taxes,
			skipped: skipped().join('\n- ')
		});
		if (!auto && !confirm(text)) return;
		try {
			const r = await pushImport(doc);
			await pushOrganization();
			notice = tp('cloudSettings.imported', {
				customers: r.customers,
				projects: r.projects,
				time_entries: r.time_entries,
				invoices: r.invoices,
				incoming: r.incoming_invoices,
				recurring: r.recurring_entries,
				skipped: skipped().join(', ')
			});
			await transferReceipts().catch((e) => (error = message(e))); // the import itself went through
		} catch (e) {
			const filled = e instanceof CloudError && e.code === 'company_not_empty';
			// Auto: a failure must not block loading /me; the button stays for a retry.
			if (auto && !filled) return void (error = message(e));
			if (!filled) throw e;
			if (!auto) error = message(e);
		}
		markImported(target.id);
	}

	const transfer = (target: { id: number; name: string }) => run(() => importLocal(target, false));

	// Receipt files after the import; repeatable, it only fills cloud rows without a receipt.
	let progress = $state<ReceiptProgress | null>(null);
	async function transferReceipts() {
		const r = await pushReceipts((p) => (progress = p)).finally(() => (progress = null));
		const done = tp('cloudSettings.receiptsDone', { count: r.done });
		notice = notice ? `${notice} ${done}` : done;
		if (r.failed.length) error = tp('cloudSettings.receiptsFailed', { list: r.failed.join('\n') });
	}

	// Back from the Stripe page in the browser: pick up the new subscription status.
	const onFocus = () => {
		if (!session && mode === 'verify' && !busy) void verifiedYet();
		if (session && !busy) loadMe().catch(() => (session = cloud()));
	};
</script>

<svelte:window onfocus={onFocus} />

{#snippet termsBox()}
	<label class="flex items-start gap-2 text-sm">
		<input type="checkbox" class="mt-1" bind:checked={terms} />
		<span>
			{t('cloudSettings.termsLead')}
			<button type="button" class="text-accent-600 hover:underline dark:text-accent-400" onclick={() => legal('/agb')}>{t('cloudSettings.termsAgb')}</button>
			{t('cloudSettings.termsAnd')}
			<button type="button" class="text-accent-600 hover:underline dark:text-accent-400" onclick={() => legal('/avv')}>{t('cloudSettings.termsAvv')}</button>.
		</span>
	</label>
{/snippet}

<section class="card space-y-4">
	<h2 class="text-base font-semibold">Clankbook Cloud</h2>
	<p class="text-sm text-zinc-500 dark:text-zinc-400">
		{t('cloudSettings.intro')}
	</p>
	{#if !session}
		<div
			class="space-y-3 rounded-xl bg-zinc-900/[0.025] p-3.5 ring-1 ring-zinc-900/5 dark:bg-white/[0.03] dark:ring-white/10"
		>
			<div class="flex flex-wrap items-center justify-between gap-2">
				<span class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
					{t('onboarding.localClankerTitle')}
				</span>
				<span class="badge badge-blue">{t('apiTokens.toolsBadge')}</span>
			</div>
			<p class="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
				{t('onboarding.localClankerDesc')}
			</p>
			<div class="flex flex-wrap gap-1.5">
				{#each CLANKERS as clanker (clanker.id)}
					<span
						class="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-xs font-medium text-zinc-700 shadow-2xs dark:border-zinc-700/70 dark:bg-zinc-900/60 dark:text-zinc-200"
					>
						<span class="flex h-4 w-4 items-center justify-center rounded {clanker.accent.iconBg}">
							<ClankerIcon id={clanker.id} class="h-3 w-3" />
						</span>
						{clanker.name}
					</span>
				{/each}
			</div>
			<div class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-950 px-3 py-2 font-mono text-[11px] text-zinc-200">
				<code class="min-w-0 flex-1 truncate select-all">{MCP_DOWNLOAD_CMD}</code>
				<button
					type="button"
					onclick={copyLocalMcpCmd}
					class="shrink-0 rounded bg-white/10 px-2 py-0.5 font-sans text-[11px] font-medium text-zinc-100 transition hover:bg-white/20"
				>
					{localCmdCopied ? t('onboarding.localClankerCopied') : t('onboarding.localClankerCopy')}
				</button>
			</div>
		</div>
	{/if}

	{#if !session && mode === 'verify'}
		<div class="space-y-3">
			<p class="text-sm">
				{t('cloudSettings.verifyLead')} <strong>{email}</strong>
				{t('cloudSettings.verifyRest')}
			</p>
			<div class="flex flex-wrap gap-3">
				<button class="btn-primary" onclick={signIn} disabled={busy}>{t('cloudSettings.confirmed')}</button>
				<button class="btn-secondary" onclick={() => switchMode('login')}>{t('common.back')}</button>
			</div>
		</div>
	{:else if !session}
		{#if mode === 'register'}
			<div class="rounded-lg bg-accent-500/10 p-3 text-sm ring-1 ring-accent-600/15">
				<strong>{t('cloudSettings.trialStrong')}</strong>{t('cloudSettings.trialRest')}
			</div>
		{/if}
		<div class="grid gap-3 md:grid-cols-2">
			{#if mode === 'register'}
				<TextInput bind:value={companyName} label={t('cloudSettings.company')} placeholder={t('cloudSettings.companyPlaceholder')} />
				<TextInput bind:value={name} label={t('common.name')} />
			{/if}
			<TextInput bind:value={email} label={t('cloudSettings.email')} type="email" />
			{#if mode !== 'forgot'}
				<div class="flex flex-col gap-1">
					<label class="label" for="cloud-password">
						{mode === 'register' ? t('cloudSettings.passwordMin') : t('security.password')}
					</label>
					<div class="relative">
						<input
							id="cloud-password"
							type={showPassword ? 'text' : 'password'}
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
					{#if mode === 'register'}
						<p class="text-xs {pwCharsLeft === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500 dark:text-zinc-400'}">
							{pwCharsLeft === 0
								? tp('onboarding.passwordCharsOk', { count: password.length })
								: tp('onboarding.passwordCharsMore', { left: pwCharsLeft })}
						</p>
					{/if}
				</div>
			{/if}
			{#if mode === 'login' && needsCode}
				<TextInput bind:value={code} label={t('security.codeOrRecovery')} />
			{/if}
		</div>
		{#if mode === 'register' && companyName.trim()}
			{@render termsBox()}
		{/if}
		{#if customServer}
			<div class="max-w-md">
				<TextInput bind:value={url} label="Server" placeholder={DEFAULT_URL} />
			</div>
		{:else}
			<button
				type="button"
				class="text-xs text-zinc-500 hover:underline dark:text-zinc-400"
				onclick={() => (customServer = true)}
			>
				{t('cloudSettings.customServer')}
			</button>
		{/if}
		<div class="flex flex-wrap items-center gap-3">
			{#if mode === 'login'}
				<button class="btn-primary" onclick={signIn} disabled={busy || !url || !email || !password}>
					{t('cloudSettings.signIn')}
				</button>
				<button class="btn-secondary" onclick={() => switchMode('register')}>{t('cloudSettings.createAccount')}</button>
				<button class="btn-secondary" onclick={() => switchMode('forgot')}>
					{t('cloudSettings.forgotPassword')}
				</button>
			{:else if mode === 'register'}
				<button
					class="btn-primary"
					onclick={register}
					disabled={busy ||
						!url ||
						!email ||
						!name.trim() ||
						password.length < 12 ||
						(!!companyName.trim() && !terms)}
				>
					{t('cloudSettings.register')}
				</button>
				<button class="btn-secondary" onclick={() => switchMode('login')}>{t('common.back')}</button>
			{:else}
				<button class="btn-primary" onclick={forgot} disabled={busy || !url || !email}>
					{t('cloudSettings.sendReset')}
				</button>
				<button class="btn-secondary" onclick={() => switchMode('login')}>{t('common.back')}</button>
			{/if}
		</div>
	{:else}
		<p class="text-sm">{t('cloudSettings.signedInAs')} <strong>{session.email}</strong> {tp('cloudSettings.signedInAt', { url: session.url })}</p>
		{#if me?.invitations?.length}
			<div class="space-y-2 rounded-lg bg-accent-500/10 p-3 ring-1 ring-accent-600/15">
				<h3 class="text-sm font-semibold">{t('cloudSettings.openInvitations')}</h3>
				{#each me.invitations as inv (inv.id)}
					<div class="flex flex-wrap items-center justify-between gap-3" data-testid="invitation-row">
						<span class="text-sm">
							<strong>{inv.company}</strong> · {t(inv.role === 'subcontractor' ? 'shell.roleSubcontractor' : 'shell.roleMember')}
						</span>
						<button class="btn-primary" onclick={() => joinInvited(inv.id)} disabled={busy}>
							{t('cloudSettings.join')}
						</button>
					</div>
				{/each}
			</div>
		{/if}
		{#if me && !active}
			<div class="flex flex-wrap items-end gap-3">
				<TextInput bind:value={companyName} label={t('cloudSettings.createCompany')} />
				<button
					class="btn-primary"
					onclick={createCompany}
					disabled={busy || !companyName.trim() || !terms}
				>
					{t('cloudSettings.create')}
				</button>
			</div>
			{@render termsBox()}
			<p class="text-sm text-zinc-500 dark:text-zinc-400">
				{t('cloudSettings.newCompanyTrial')}
			</p>
			<p class="text-sm text-zinc-500 dark:text-zinc-400">{t('cloudSettings.orJoin')}</p>
			<div class="flex flex-wrap items-end gap-3">
				<TextInput bind:value={inviteToken} label={t('cloudSettings.inviteToken')} />
				<button class="btn-primary" onclick={acceptInvite} disabled={busy || !inviteToken.trim()}>
					{t('cloudSettings.accept')}
				</button>
			</div>
		{:else if me && active}
			{#if me.companies.length > 1}
				<div class="flex flex-col gap-1">
					<label for="cloud-company" class="label">{t('cloudSettings.switchCompany')}</label>
					<select
						id="cloud-company"
						class="input-base input-valid"
						value={active.id}
						disabled={busy}
						onchange={(e) => switchCompany(Number(e.currentTarget.value))}
					>
						{#each me.companies as c (c.id)}
							<option value={c.id}>{c.name}</option>
						{/each}
					</select>
				</div>
			{/if}
			<p class="text-sm">
				{t('cloudSettings.companyLabel')} <strong>{active.name}</strong> ·
				{active.trialEndsAt
					? tp('cloudSettings.trialUntil', { date: trialEnd(active.trialEndsAt) })
					: active.paid
						? t('cloudSettings.subscriptionActive')
						: t('cloudSettings.noSubscription')}{#if me.active}
					· {tp(me.active.seats === 1 ? 'cloudSettings.seat' : 'cloudSettings.seats', { n: me.active.seats })}{/if}
			</p>
			<div class="flex flex-wrap gap-3">
				{#if active.role === 'admin'}
					{#if active.paid && !active.trialEndsAt}
						<button
							class="btn-secondary"
							onclick={() => openBilling('/billing/portal')}
							disabled={busy}
						>
							{t('cloudSettings.manageSubscription')}
						</button>
					{:else}
						<button
							class="btn-primary"
							onclick={() => onboarding.openUpgradeModal()}
							disabled={busy}
						>
							{t('cloudSettings.subscribe')}
						</button>
					{/if}
				{/if}
				<button class="btn-secondary" onclick={() => run(loadMe)} disabled={busy}>
					{t('cloudSettings.refreshStatus')}
				</button>
			</div>
			{#if !isWeb() && active.role === 'admin' && active.paid && imported.includes(active.id)}
				<div class="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-700">
					<p class="text-sm text-zinc-500 dark:text-zinc-400">
						{t('cloudSettings.receiptsNote')}
					</p>
					<button class="btn-secondary" onclick={() => run(transferReceipts)} disabled={busy}>
						{t('cloudSettings.transferReceipts')}
					</button>
				</div>
			{/if}
			{#if !isWeb() && active.role === 'admin' && active.paid && !imported.includes(active.id)}
				<div class="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-700">
					<h3 class="text-sm font-semibold">{t('cloudSettings.importTitle')}</h3>
					<p class="text-sm text-zinc-500 dark:text-zinc-400">
						{t('cloudSettings.importNote')}
					</p>
					<button class="btn-secondary" onclick={() => transfer(active)} disabled={busy}>
						{t('cloudSettings.importButton')}
					</button>
				</div>
			{/if}
		{/if}
		{#if me && active}<ApiTokens {busy} {run} url={session.url} />{/if}
		{#if me}<Security bind:me {busy} {run} />{/if}
		<button class="btn-secondary" onclick={signOut} disabled={busy}>{t('cloudSettings.signOut')}</button>
	{/if}

	{#if progress}
		<div class="space-y-1">
			<p class="text-xs">
				{tp('cloudSettings.receiptsProgress', { done: progress.done, total: progress.total })}
			</p>
			<progress class="w-full" value={progress.done} max={progress.total || 1}></progress>
		</div>
	{/if}
	{#if notice}<p class="text-xs text-green-600 dark:text-green-400">{notice}</p>{/if}
	{#if error}<p class="whitespace-pre-line text-xs text-red-600">{error}</p>{/if}
</section>
