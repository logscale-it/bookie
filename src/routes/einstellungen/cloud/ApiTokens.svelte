<script lang="ts">
	import { onMount } from 'svelte';
	import TextInput from '../../../common/TextInput.svelte';
	import ClankerIcon from './ClankerIcon.svelte';
	import { api } from '$lib/cloud';
	import {
		CLANKERS,
		CLANKER_BY_ID,
		DEFAULT_CLANKER_ID,
		buildClankerSetup,
		isDefaultTokenName,
		matchClankerForName,
		type ClankerId,
		type SetupMode
	} from '$lib/clankers';
	import { getLocaleFormatting, t, tp } from '$lib/i18n';
	import { onboarding } from '$lib/onboarding.svelte';

	// API tokens for agents (mcp.ts in this repo): limited server-side to incoming
	// invoices, companies, projects, time entries and the DATEV export, bound to the
	// active company, revocable here. The client script comes from the public repo;
	// the server hands out no code.
	type Token = {
		id: number;
		name: string;
		created_at: string;
		last_used_at: string | null;
		token?: string;
	};

	let {
		busy,
		run,
		url
	}: { busy: boolean; run: (fn: () => Promise<unknown>) => Promise<void>; url: string } = $props();

	let tokens = $state<Token[]>([]);
	let name = $state('');
	// The secret only exists in the answer to the create call: shown until the page is left.
	let created = $state<Token | null>(null);

	let selectedId = $state<ClankerId>(DEFAULT_CLANKER_ID);
	let setupMode = $state<SetupMode>('cli');
	let manualPick = $state(false);
	let copied = $state<'main' | 'download' | null>(null);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	const selected = $derived(CLANKER_BY_ID[selectedId]);
	const setup = $derived(
		created?.token
			? buildClankerSetup(selectedId, { url, token: created.token, mode: setupMode })
			: null
	);

	// Typing a known clanker name before manually picking a card smoothly highlights it.
	$effect(() => {
		if (manualPick) return;
		const matched = matchClankerForName(name);
		if (matched && matched.id !== selectedId) {
			selectedId = matched.id;
			setupMode = matched.hasCli ? 'cli' : 'config';
		}
	});

	const load = async () => {
		tokens = await api<Token[]>('/api/tokens');
	};
	onMount(() => {
		void run(load);
		return () => {
			if (copyTimer) clearTimeout(copyTimer);
		};
	});

	function selectClanker(id: ClankerId) {
		const target = CLANKER_BY_ID[id];
		selectedId = id;
		setupMode = target.hasCli ? 'cli' : 'config';
		manualPick = true;
		copied = null;
		if (!name.trim() || isDefaultTokenName(name)) {
			name = target.defaultTokenName;
		}
	}

	const create = () =>
		run(async () => {
			const trimmed = name.trim();
			const matched = !manualPick ? matchClankerForName(trimmed) : undefined;
			if (matched) {
				selectedId = matched.id;
				setupMode = matched.hasCli ? 'cli' : 'config';
			}
			created = await api<Token>('/api/tokens', 'POST', { name: trimmed });
			onboarding.markMcpConfigured();
			name = '';
			copied = null;
			await load();
		});

	const revoke = (id: number) =>
		run(async () => {
			await api(`/api/tokens/${id}`, 'DELETE');
			if (created?.id === id) created = null;
			await load();
		});

	async function copyText(text: string, which: 'main' | 'download') {
		try {
			await navigator.clipboard.writeText(text);
			onboarding.markMcpConfigured();
			copied = which;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => (copied = null), 1800);
		} catch {
			// Clipboard API may be unavailable in restricted contexts; <pre> stays select-all.
		}
	}

	const day = (iso: string) => new Date(iso).toLocaleDateString(getLocaleFormatting());

	const categoryLabel = (c: (typeof CLANKERS)[number]['category']) =>
		c === 'cli' ? 'CLI' : c === 'ide' ? 'IDE' : c === 'desktop' ? 'App' : 'JSON';
</script>

<div class="space-y-4 border-t border-zinc-100 pt-5 dark:border-zinc-700/70">
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div class="flex items-center gap-2">
			<h3 class="text-sm font-semibold tracking-tight">{t('apiTokens.title')}</h3>
			<span class="badge badge-blue">{t('apiTokens.toolsBadge')}</span>
		</div>
		<span class="text-xs text-zinc-500 dark:text-zinc-400">{t('apiTokens.runtimeHint')}</span>
	</div>
	<p class="text-sm text-zinc-600 dark:text-zinc-300">{t('apiTokens.pitch')}</p>

	<!-- Eye-candy Clanker selector tray -->
	<div
		class="space-y-2.5 rounded-2xl bg-zinc-900/[0.028] p-2.5 ring-1 ring-zinc-900/5 dark:bg-white/[0.03] dark:ring-white/10"
	>
		<div class="flex flex-wrap items-center justify-between gap-2 px-1">
			<span class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
				{t('apiTokens.chooseClanker')}
			</span>
			<span
				class="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-[11px] {selected.accent.badge}"
			>
				<span class="h-1.5 w-1.5 rounded-full {selected.accent.dot}"></span>
				{selected.hasCli ? `${selected.id === 'antigravity' ? 'agy' : selected.id === 'claude-code' ? 'claude' : selected.id} mcp add` : selected.configPath}
			</span>
		</div>

		<div
			class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
			role="radiogroup"
			aria-label={t('apiTokens.chooseClanker')}
			data-testid="clanker-picker"
		>
			{#each CLANKERS as clanker (clanker.id)}
				{@const active = selectedId === clanker.id}
				<button
					type="button"
					role="radio"
					aria-checked={active}
					data-testid="clanker-option-{clanker.id}"
					onclick={() => selectClanker(clanker.id)}
					class="group relative overflow-hidden rounded-xl border p-2.5 text-left transition duration-200 ease-spring hover:-translate-y-0.5 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40 {active
						? `${clanker.accent.ring} ${clanker.accent.bg} shadow-soft`
						: 'border-zinc-200/80 bg-white hover:border-zinc-300 hover:shadow-soft dark:border-zinc-700/60 dark:bg-zinc-900/80 dark:hover:border-zinc-500/80'}"
				>
					<!-- Subtle brand ambient glow -->
					<span
						aria-hidden="true"
						class="pointer-events-none absolute -right-4 -top-4 h-16 w-16 rounded-full bg-gradient-to-br blur-xl transition-opacity duration-300 {clanker.accent.glow} {active
							? 'opacity-100'
							: 'opacity-0 group-hover:opacity-75'}"
					></span>

					<div class="relative flex items-start justify-between gap-2">
						<span
							class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-transform duration-200 ease-spring group-hover:scale-105 {clanker.accent.iconBg}"
						>
							<ClankerIcon id={clanker.id} class="h-4 w-4" />
						</span>

						{#if active}
							<span
								class="flex h-4 w-4 items-center justify-center rounded-full text-white shadow-xs {clanker.accent.dot}"
								aria-hidden="true"
							>
								<svg class="h-2.5 w-2.5" viewBox="0 0 12 12" fill="none">
									<path
										d="M2.5 6.2L5 8.7L9.5 3.5"
										stroke="currentColor"
										stroke-width="1.8"
										stroke-linecap="round"
										stroke-linejoin="round"
									/>
								</svg>
							</span>
						{:else}
							<span
								class="rounded px-1 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-400 dark:text-zinc-500"
							>
								{categoryLabel(clanker.category)}
							</span>
						{/if}
					</div>

					<div class="relative mt-2.5 min-w-0">
						<div class="truncate text-xs font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
							{clanker.name}
						</div>
						<div class="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
							{clanker.vendor}
						</div>
					</div>
				</button>
			{/each}
		</div>
	</div>

	<!-- Token creation form -->
	<div class="flex flex-wrap items-end gap-3">
		<div class="min-w-52 flex-1 sm:max-w-xs">
			<TextInput bind:value={name} label={t('apiTokens.name')} placeholder={selected.defaultTokenName} />
		</div>
		<button class="btn-primary" onclick={create} disabled={busy || !name.trim()}>
			{t('apiTokens.create')}
		</button>
	</div>

	<!-- Machined one-time setup studio -->
	{#if setup}
		<div class="animate-pop space-y-2.5">
			<p class="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-200">
				<svg
					class="h-4 w-4 shrink-0 text-amber-500"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					aria-hidden="true"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="M15.75 5.25a3 3 0 013 3m3 0a6 6 0 01-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1121.75 8.25z"
					/>
				</svg>
				<span>{tp('apiTokens.shownOnce', { clanker: selected.name })}</span>
			</p>

			<div
				class="overflow-hidden rounded-2xl bg-zinc-950 text-zinc-100 shadow-soft ring-1 ring-zinc-900/15 dark:ring-white/10"
			>
				<!-- Studio header bar -->
				<div
					class="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-white/[0.03] px-3.5 py-2.5"
				>
					<div class="flex min-w-0 items-center gap-2.5">
						<span class="hidden items-center gap-1 sm:inline-flex" aria-hidden="true">
							<span class="h-2.5 w-2.5 rounded-full bg-zinc-700"></span>
							<span class="h-2.5 w-2.5 rounded-full bg-zinc-700"></span>
							<span class="h-2.5 w-2.5 rounded-full bg-zinc-700"></span>
						</span>
						<ClankerIcon id={selected.id} class="h-4 w-4 shrink-0 text-zinc-200" />
						<span class="truncate text-xs font-semibold text-zinc-100">{selected.name}</span>
						<span
							class="truncate rounded-md bg-white/[0.07] px-2 py-0.5 font-mono text-[11px] text-zinc-300"
						>
							{setup.mode === 'cli' ? 'Terminal' : setup.filePath}
						</span>
					</div>

					<div class="flex items-center gap-2">
						{#if selected.hasCli}
							<div
								class="inline-flex rounded-lg bg-white/[0.06] p-0.5 ring-1 ring-white/10"
								role="tablist"
							>
								<button
									type="button"
									role="tab"
									aria-selected={setup.mode === 'cli'}
									onclick={() => ((setupMode = 'cli'), (copied = null))}
									class="rounded-md px-2 py-1 text-[11px] font-medium transition duration-150 {setup.mode === 'cli'
										? 'bg-white text-zinc-950 shadow-xs'
										: 'text-zinc-400 hover:text-zinc-200'}"
								>
									{t('apiTokens.modeCli')}
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={setup.mode === 'config'}
									onclick={() => ((setupMode = 'config'), (copied = null))}
									class="rounded-md px-2 py-1 text-[11px] font-medium transition duration-150 {setup.mode === 'config'
										? 'bg-white text-zinc-950 shadow-xs'
										: 'text-zinc-400 hover:text-zinc-200'}"
								>
									{t('apiTokens.modeConfig')}
								</button>
							</div>
						{/if}

						<button
							type="button"
							onclick={() => copyText(setup.code, 'main')}
							class="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1 text-xs font-medium text-zinc-100 transition duration-150 ease-spring hover:bg-white/15 active:scale-[0.97]"
						>
							{#if copied === 'main'}
								<svg class="h-3.5 w-3.5 text-emerald-400" viewBox="0 0 20 20" fill="none" aria-hidden="true">
									<path
										d="M4.5 10.5L8.2 14.2L15.8 6.5"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										stroke-linejoin="round"
									/>
								</svg>
								<span class="text-emerald-300">{t('apiTokens.copied')}</span>
							{:else}
								<svg class="h-3.5 w-3.5 text-zinc-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
									<rect x="9" y="9" width="11" height="11" rx="2" />
									<path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
								</svg>
								<span>{t('apiTokens.copy')}</span>
							{/if}
						</button>
					</div>
				</div>

				<!-- Step 1 download helper for config-file mode -->
				{#if setup.mode === 'config' && setup.downloadCmd}
					<div class="border-b border-white/10 bg-white/[0.02] px-4 py-2.5">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<span class="text-[11px] font-medium text-zinc-400">{t('apiTokens.stepDownload')}</span>
							<button
								type="button"
								onclick={() => copyText(setup.downloadCmd!, 'download')}
								class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-zinc-300 transition hover:bg-white/10"
							>
								{#if copied === 'download'}
									<span class="text-emerald-300">{t('apiTokens.copied')}</span>
								{:else}
									<span>{t('apiTokens.copy')}</span>
								{/if}
							</button>
						</div>
						<pre class="mt-1 select-all overflow-x-auto font-mono text-[11px] leading-relaxed text-zinc-300">{setup.downloadCmd}</pre>
					</div>
					<div class="px-4 pt-2.5 text-[11px] font-medium text-zinc-400">
						{tp('apiTokens.stepConfig', { path: setup.filePath ?? selected.configPath })}
					</div>
				{/if}

				<pre
					data-testid="token-setup"
					class="select-all overflow-x-auto whitespace-pre-wrap break-words px-4 py-3.5 font-mono text-xs leading-relaxed text-zinc-100">{setup.code}</pre>

				<div
					class="border-t border-white/10 bg-white/[0.02] px-4 py-2 text-[11px] leading-relaxed text-zinc-400"
				>
					{#if setup.mode === 'config'}
						<p>{t('apiTokens.replacePathHint')}</p>
					{/if}
					<p>{t('apiTokens.switchHint')}</p>
				</div>
			</div>
		</div>
	{/if}

	<!-- Active tokens list -->
	{#if tokens.length > 0}
		<div class="space-y-2">
			<span class="block text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
				{t('apiTokens.activeTokens')}
			</span>
			<div
				class="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200/80 bg-white dark:divide-zinc-700/70 dark:border-zinc-700/70 dark:bg-zinc-900/30"
			>
				{#each tokens as tok (tok.id)}
					{@const badgeClanker = matchClankerForName(tok.name) ?? CLANKER_BY_ID.generic}
					<div
						class="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
						data-testid="token-row"
					>
						<div class="flex min-w-0 items-center gap-2.5">
							<span
								class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md {badgeClanker.accent.iconBg}"
							>
								<ClankerIcon id={badgeClanker.id} class="h-3.5 w-3.5" />
							</span>
							<span class="text-sm">
								<strong>{tok.name}</strong> · {tp('apiTokens.created', { date: day(tok.created_at) })} ·
								{tok.last_used_at
									? tp('apiTokens.lastUsed', { date: day(tok.last_used_at) })
									: t('apiTokens.neverUsed')}
							</span>
						</div>
						<button class="btn-secondary" onclick={() => revoke(tok.id)} disabled={busy}>
							{t('apiTokens.revoke')}
						</button>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>
