<script lang="ts">
	import { onMount } from 'svelte';
	import TextInput from '../../../common/TextInput.svelte';
	import { api } from '$lib/cloud';
	import { getLocaleFormatting, t, tp } from '$lib/i18n';

	// API tokens for agents (mcp.ts in this repo): limited server-side to incoming
	// invoices, companies and the DATEV export, bound to the active company, revocable here.
	// The client script comes from the public repo; the server hands out no code.
	const MCP_SCRIPT = 'https://raw.githubusercontent.com/logscale-it/clankbook/master/mcp.ts';
	type Token = { id: number; name: string; created_at: string; last_used_at: string | null; token?: string };

	let {
		busy,
		run,
		url
	}: { busy: boolean; run: (fn: () => Promise<unknown>) => Promise<void>; url: string } = $props();

	let tokens = $state<Token[]>([]);
	let name = $state('');
	// The secret only exists in the answer to the create call: shown until the page is left.
	let created = $state<Token | null>(null);

	const load = async () => {
		tokens = await api<Token[]>('/api/tokens');
	};
	onMount(() => run(load));

	const create = () =>
		run(async () => {
			created = await api<Token>('/api/tokens', 'POST', { name: name.trim() });
			name = '';
			await load();
		});

	const revoke = (id: number) =>
		run(async () => {
			await api(`/api/tokens/${id}`, 'DELETE');
			if (created?.id === id) created = null;
			await load();
		});

	const day = (iso: string) => new Date(iso).toLocaleDateString(getLocaleFormatting());
	const setup = $derived(
		created &&
			`curl -fsS -o clankbook-mcp.ts ${MCP_SCRIPT}\nclaude mcp add clankbook -e CLANKBOOK_URL=${url} -e CLANKBOOK_TOKEN=${created.token} -- bun "$PWD/clankbook-mcp.ts"`
	);
</script>

<div class="space-y-3 border-t border-zinc-100 pt-5 dark:border-zinc-700/70">
	<h3 class="text-sm font-semibold tracking-tight">{t('apiTokens.title')}</h3>
	<p class="text-sm text-zinc-600 dark:text-zinc-300">{t('apiTokens.pitch')}</p>
	{#each tokens as tok (tok.id)}
		<div class="flex flex-wrap items-center justify-between gap-3" data-testid="token-row">
			<span class="text-sm">
				<strong>{tok.name}</strong> · {tp('apiTokens.created', { date: day(tok.created_at) })} ·
				{tok.last_used_at ? tp('apiTokens.lastUsed', { date: day(tok.last_used_at) }) : t('apiTokens.neverUsed')}
			</span>
			<button class="btn-secondary" onclick={() => revoke(tok.id)} disabled={busy}>{t('apiTokens.revoke')}</button>
		</div>
	{/each}
	{#if setup}
		<p class="text-sm text-zinc-600 dark:text-zinc-300">{t('apiTokens.shownOnce')}</p>
		<pre
			data-testid="token-setup"
			class="select-all whitespace-pre-wrap break-all rounded-xl bg-zinc-50 p-4 text-xs leading-relaxed ring-1 ring-zinc-900/5 dark:bg-zinc-900/60 dark:ring-white/10">{setup}</pre>
	{/if}
	<div class="flex flex-wrap items-end gap-3">
		<TextInput bind:value={name} label={t('apiTokens.name')} placeholder="Claude Code" />
		<button class="btn-secondary" onclick={create} disabled={busy || !name.trim()}>{t('apiTokens.create')}</button>
	</div>
</div>
