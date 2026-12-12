<script lang="ts">
	import { openUrl } from '@tauri-apps/plugin-opener';
	import Dialog from './Dialog.svelte';
	import { api } from '$lib/cloud';
	import { onboarding } from '$lib/onboarding.svelte';
	import { session } from '$lib/session.svelte';
	import { t, tp } from '$lib/i18n';
	import { messageForUnknown } from '$lib/shared/errors';
	import { toasts } from '$lib/ui/toasts.svelte';

	type BillingPlansInfo = {
		seats: number;
		soloAllowed: boolean;
		soloYearlyAvailable: boolean;
		teamFoundingAvailable: boolean;
		billingDisabled: boolean;
	};

	let interval = $state<'month' | 'year'>('year');
	let plans = $state<BillingPlansInfo | null>(null);
	let busyPlan = $state<'solo' | 'team' | null>(null);

	const company = $derived(session.company);
	const seats = $derived(plans?.seats ?? session.me?.active?.seats ?? 1);
	const soloAllowed = $derived(plans ? plans.soloAllowed : seats <= 1);
	const showYearlyToggle = $derived(plans ? plans.soloYearlyAvailable : true);
	const showFounding = $derived(plans ? plans.teamFoundingAvailable : true);

	$effect(() => {
		if (!onboarding.upgradeModalOpen) return;
		api<BillingPlansInfo>('/billing/plans')
			.then((res) => {
				plans = res;
				if (!res.soloYearlyAvailable) interval = 'month';
			})
			.catch(() => {
				plans = null;
			});
	});

	async function startCheckout(plan: 'solo' | 'team') {
		busyPlan = plan;
		try {
			const res = await api<{ url: string }>('/billing/checkout', 'POST', {
				plan,
				interval: plan === 'solo' ? interval : 'month'
			});
			onboarding.closeUpgradeModal();
			await openUrl(res.url);
		} catch (e) {
			toasts.error(messageForUnknown(e));
		} finally {
			busyPlan = null;
		}
	}
</script>

<Dialog
	bind:open={onboarding.upgradeModalOpen}
	title={tp('conversion.upgradeTitle', { company: company?.name ?? 'Clankbook Cloud' })}
	size="lg"
>
	<div class="space-y-5" data-testid="upgrade-modal">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<p class="text-sm text-zinc-500 dark:text-zinc-400">
				{t('conversion.upgradeSubtitle')}
			</p>
			{#if showYearlyToggle}
				<div
					class="inline-flex items-center rounded-full bg-zinc-900/[0.04] p-0.5 ring-1 ring-zinc-900/5 dark:bg-white/[0.05] dark:ring-white/10"
					role="group"
					aria-label="Billing interval"
				>
					<button
						type="button"
						aria-pressed={interval === 'month'}
						onclick={() => (interval = 'month')}
						data-testid="upgrade-interval-month"
						class="rounded-full px-3 py-1 text-xs font-medium transition {interval === 'month'
							? 'bg-white text-zinc-900 shadow-soft dark:bg-zinc-700 dark:text-white'
							: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
					>
						{t('conversion.intervalMonthly')}
					</button>
					<button
						type="button"
						aria-pressed={interval === 'year'}
						onclick={() => (interval = 'year')}
						data-testid="upgrade-interval-year"
						class="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition {interval === 'year'
							? 'bg-white text-zinc-900 shadow-soft dark:bg-zinc-700 dark:text-white'
							: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
					>
						<span>{t('conversion.intervalYearly')}</span>
						<span class="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
							{t('conversion.saveBadge')}
						</span>
					</button>
				</div>
			{/if}
		</div>

		<div class="grid gap-4 sm:grid-cols-2">
			<!-- Solo Comfort -->
			<article
				class="flex flex-col justify-between gap-4 rounded-xl border border-zinc-200/80 bg-zinc-50/40 p-4 dark:border-zinc-700/70 dark:bg-zinc-800/30 {!soloAllowed
					? 'opacity-65'
					: ''}"
			>
				<div class="space-y-3">
					<div>
						<p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
							{t('conversion.soloTag')}
						</p>
						<h3 class="mt-0.5 text-base font-semibold text-zinc-900 dark:text-zinc-50">
							{t('conversion.soloTitle')}
						</h3>
					</div>
					<div>
						<div class="flex items-baseline gap-1">
							<span class="text-2xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-white" data-testid="solo-price">
								{interval === 'year' && showYearlyToggle
									? t('conversion.soloPriceYearly')
									: t('conversion.soloPriceMonthly')}
							</span>
							<span class="text-xs text-zinc-500 dark:text-zinc-400">{t('conversion.soloPerMonth')}</span>
						</div>
						<p class="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
							{interval === 'year' && showYearlyToggle
								? t('conversion.soloYearlyNote')
								: t('conversion.soloMonthlyNote')}
						</p>
					</div>
					<ul class="space-y-1.5 text-xs text-zinc-600 dark:text-zinc-300">
						<li>✓ {t('conversion.soloF1')}</li>
						<li>✓ {t('conversion.soloF2')}</li>
						<li>✓ {t('conversion.soloF3')}</li>
						<li>✓ {t('conversion.soloF4')}</li>
					</ul>
				</div>

				<div class="space-y-2">
					{#if !soloAllowed}
						<p class="text-xs text-amber-700 dark:text-amber-300">
							{tp('conversion.soloSeatLimit', { seats })}
						</p>
					{/if}
					<button
						type="button"
						class="btn-secondary w-full"
						disabled={!soloAllowed || busyPlan !== null}
						onclick={() => startCheckout('solo')}
						data-testid="upgrade-choose-solo"
					>
						{t('conversion.soloCta')}
					</button>
				</div>
			</article>

			<!-- Cloud Team -->
			<article
				class="flex flex-col justify-between gap-4 rounded-xl border border-accent-500/40 bg-accent-50/30 p-4 ring-1 ring-accent-500/15 dark:border-accent-400/40 dark:bg-accent-950/20"
			>
				<div class="space-y-3">
					<div>
						<div class="flex flex-wrap items-center justify-between gap-2">
							<p class="text-[11px] font-semibold uppercase tracking-wider text-accent-600 dark:text-accent-400">
								{t('conversion.teamTag')}
							</p>
							{#if showFounding}
								<span class="badge badge-green text-[10px]">
									{t('conversion.teamFoundingBadge')}
								</span>
							{/if}
						</div>
						<h3 class="mt-0.5 text-base font-semibold text-zinc-900 dark:text-zinc-50">
							{t('conversion.teamTitle')}
						</h3>
					</div>
					<div>
						<div class="flex items-baseline gap-1.5">
							<span class="text-2xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-white" data-testid="team-price">
								{showFounding ? t('conversion.teamPriceFounding') : t('conversion.teamPriceStandard')}
							</span>
							{#if showFounding}
								<span class="text-xs text-zinc-400 line-through">{t('conversion.teamPriceStandard')}</span>
							{/if}
							<span class="text-xs text-zinc-500 dark:text-zinc-400">{t('conversion.soloPerMonth')}</span>
						</div>
						<p class="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
							{t('conversion.teamSeatsNote')}
						</p>
					</div>
					<ul class="space-y-1.5 text-xs text-zinc-600 dark:text-zinc-300">
						<li>✓ {t('conversion.teamF1')}</li>
						<li>✓ {t('conversion.teamF2')}</li>
						<li>✓ {t('conversion.teamF3')}</li>
						<li>✓ {t('conversion.teamF4')}</li>
					</ul>
				</div>

				<button
					type="button"
					class="btn-primary w-full"
					disabled={busyPlan !== null}
					onclick={() => startCheckout('team')}
					data-testid="upgrade-choose-team"
				>
					{t('conversion.teamCta')}
				</button>
			</article>
		</div>

		<p class="text-center text-xs text-zinc-500 dark:text-zinc-400">
			{t('conversion.riskReversal')}
		</p>
	</div>
</Dialog>
