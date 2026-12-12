<script lang="ts">
	import { onboarding } from '$lib/onboarding.svelte';
	import { session } from '$lib/session.svelte';
	import { t, tp } from '$lib/i18n';

	let { variant }: { variant: 'sidebar' | 'topbar' } = $props();

	const company = $derived(session.company);
	const daysLeft = $derived.by(() => {
		const iso = company?.trialEndsAt;
		if (!iso) return null;
		const ms = new Date(iso).getTime() - Date.now();
		if (ms <= 0) return 0;
		return Math.ceil(ms / 86_400_000);
	});
	const showForAdmin = $derived(
		company?.role === 'admin' && daysLeft !== null && daysLeft >= 0
	);
	const isUrgent = $derived(daysLeft !== null && daysLeft <= 4);
</script>

{#if showForAdmin && daysLeft !== null}
	{#if variant === 'sidebar'}
		<div
			class="rounded-xl p-2.5 text-xs ring-1 {isUrgent
				? 'bg-amber-50/90 text-amber-900 ring-amber-600/20 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-400/25'
				: 'bg-accent-50/70 text-accent-950 ring-accent-600/15 dark:bg-accent-950/35 dark:text-accent-100 dark:ring-accent-400/20'}"
			data-testid="trial-sidebar-pill"
		>
			<div class="flex items-center justify-between gap-2">
				<span class="font-semibold">{t('conversion.trialPillTitle')}</span>
				<span class="tabular-nums opacity-80">
					{daysLeft <= 1
						? t('conversion.trialOneDayLeft')
						: tp('conversion.trialDaysLeft', { days: daysLeft })}
				</span>
			</div>
			<button
				type="button"
				onclick={() => onboarding.openUpgradeModal()}
				data-testid="trial-choose-plan-btn"
				class="mt-2 w-full rounded-lg px-2.5 py-1.5 text-center text-xs font-medium transition {isUrgent
					? 'bg-amber-600 text-white hover:bg-amber-700'
					: 'bg-accent-600 text-white hover:bg-accent-700'}"
			>
				{t('conversion.trialChoosePlan')}
			</button>
		</div>
	{:else if isUrgent}
		<div
			class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 ring-1 ring-amber-600/20 dark:bg-amber-900/25 dark:text-amber-100 dark:ring-amber-400/25"
			role="status"
			data-testid="trial-urgent-banner"
		>
			<span>
				{daysLeft <= 1
					? t('conversion.trialUrgentLastDay')
					: tp('conversion.trialUrgentBar', { days: daysLeft })}
			</span>
			<button
				type="button"
				class="btn-primary shrink-0 px-3 py-1 text-xs"
				onclick={() => onboarding.openUpgradeModal()}
			>
				{t('conversion.trialChoosePlan')}
			</button>
		</div>
	{/if}
{/if}
