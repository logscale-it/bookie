<script lang="ts">
	import { goto } from '$app/navigation';
	import { seedDemoWorkspace } from '$lib/demo-data';
	import { t, tp } from '$lib/i18n';
	import { onboarding, type ActivationStatus } from '$lib/onboarding.svelte';
	import { messageForUnknown } from '$lib/shared/errors';
	import { toasts } from '$lib/ui/toasts.svelte';

	let {
		status,
		onSeeded
	}: {
		status: ActivationStatus;
		onSeeded?: () => void;
	} = $props();

	let seeding = $state(false);

	const items = $derived([
		{
			id: 'started',
			done: status.started,
			title: t('onboarding.checkStartedTitle'),
			desc: t('onboarding.checkStartedDesc'),
			href: null as string | null,
			cta: null as string | null
		},
		{
			id: 'company',
			done: status.companyProfile,
			title: t('onboarding.checkCompanyTitle'),
			desc: t('onboarding.checkCompanyDesc'),
			href: '/einstellungen/organisation',
			cta: t('onboarding.checkCompanyCta')
		},
		{
			id: 'invoice',
			done: status.firstInvoice,
			title: t('onboarding.checkInvoiceTitle'),
			desc: t('onboarding.checkInvoiceDesc'),
			href: '/rechnungen/neu',
			cta: t('onboarding.checkInvoiceCta')
		},
		{
			id: 'receipt',
			done: status.firstReceipt,
			title: t('onboarding.checkReceiptTitle'),
			desc: t('onboarding.checkReceiptDesc'),
			href: '/eingehende-rechnungen',
			cta: t('onboarding.checkReceiptCta')
		},
		{
			id: 'clanker',
			done: status.clankerOrBackup,
			title: t('onboarding.checkClankerTitle'),
			desc: t('onboarding.checkClankerDesc'),
			href: '/einstellungen/cloud',
			cta: t('onboarding.checkClankerCta')
		}
	]);

	const pct = $derived(Math.round((status.completedCount / status.totalCount) * 100));

	async function loadSampleDraft() {
		seeding = true;
		try {
			const ids = await seedDemoWorkspace();
			onSeeded?.();
			await goto(`/rechnungen/${ids.invoiceId}`);
		} catch (e) {
			toasts.error(messageForUnknown(e));
		} finally {
			seeding = false;
		}
	}
</script>

<section class="card space-y-4" data-testid="onboarding-checklist">
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div class="space-y-1">
			<p class="text-[11px] font-semibold uppercase tracking-wider text-accent-600 dark:text-accent-400">
				{t('onboarding.checklistEyebrow')}
			</p>
			<h2 class="text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
				{t('onboarding.checklistTitle')}
			</h2>
		</div>
		<div class="flex items-center gap-3">
			<span class="text-xs font-medium tabular-nums text-zinc-500 dark:text-zinc-400">
				{tp('onboarding.checklistProgress', { done: status.completedCount, total: status.totalCount })}
			</span>
			<button
				type="button"
				onclick={() => onboarding.dismissChecklist()}
				class="text-xs text-zinc-400 transition hover:text-zinc-700 dark:hover:text-zinc-200"
			>
				{t('onboarding.checklistDismiss')}
			</button>
		</div>
	</div>

	<div class="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
		<div
			class="h-full rounded-full bg-accent-600 transition-[width] duration-500 ease-spring dark:bg-accent-400"
			style="width: {pct}%"
		></div>
	</div>

	<ul class="divide-y divide-zinc-100 dark:divide-zinc-800">
		{#each items as item (item.id)}
			<li class="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0">
				<div class="flex min-w-0 items-start gap-3">
					<span
						class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition-colors {item.done
							? 'bg-emerald-500 text-white'
							: 'border border-zinc-300 bg-white dark:border-zinc-600 dark:bg-zinc-900'}"
						aria-hidden="true"
					>
						{#if item.done}
							<svg class="h-3 w-3" viewBox="0 0 12 12" fill="none">
								<path d="M2.5 6.2L5 8.7L9.5 3.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
							</svg>
						{/if}
					</span>
					<div class="min-w-0">
						<p class="text-sm font-medium {item.done ? 'text-zinc-400 line-through dark:text-zinc-500' : 'text-zinc-900 dark:text-zinc-100'}">
							{item.title}
						</p>
						<p class="text-xs text-zinc-500 dark:text-zinc-400">{item.desc}</p>
					</div>
				</div>
				{#if !item.done && item.href && item.cta}
					<a href={item.href} class="btn-secondary shrink-0 px-3 py-1.5 text-xs">
						{item.cta}
					</a>
				{/if}
			</li>
		{/each}
	</ul>

	{#if !status.firstInvoice && !onboarding.demoActive}
		<div class="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-zinc-50 px-3.5 py-2.5 text-xs ring-1 ring-zinc-900/5 dark:bg-zinc-800/50 dark:ring-white/10">
			<span class="text-zinc-600 dark:text-zinc-300">{t('onboarding.actionDemoDesc')}</span>
			<button type="button" class="btn-secondary shrink-0 px-3 py-1 text-xs" disabled={seeding} onclick={loadSampleDraft}>
				{t('onboarding.actionDemoTitle')}
			</button>
		</div>
	{/if}
</section>
