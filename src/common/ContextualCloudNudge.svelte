<script lang="ts">
	import { t } from '$lib/i18n';

	let {
		title,
		desc,
		primaryLabel,
		primaryHref,
		secondaryLabel,
		secondaryHref,
		onDismiss,
		testId = 'contextual-cloud-nudge'
	}: {
		title: string;
		desc: string;
		primaryLabel: string;
		primaryHref: string;
		secondaryLabel?: string;
		secondaryHref?: string;
		onDismiss?: () => void;
		testId?: string;
	} = $props();
</script>

<div
	class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent-500/20 bg-accent-50/50 px-4 py-3 text-xs text-zinc-700 dark:border-accent-400/25 dark:bg-accent-950/25 dark:text-zinc-200"
	data-testid={testId}
>
	<div class="min-w-0 flex-1 space-y-0.5">
		<p class="font-semibold text-zinc-900 dark:text-zinc-50">{title}</p>
		<p class="text-zinc-600 dark:text-zinc-300">{desc}</p>
	</div>
	<div class="flex flex-wrap items-center gap-2">
		<a href={primaryHref} class="btn-primary px-3 py-1.5 text-xs">
			{primaryLabel}
		</a>
		{#if secondaryLabel && secondaryHref}
			<a href={secondaryHref} class="btn-secondary px-3 py-1.5 text-xs">
				{secondaryLabel}
			</a>
		{/if}
		{#if onDismiss}
			<button
				type="button"
				onclick={onDismiss}
				class="rounded-md px-2 py-1 text-zinc-400 transition hover:text-zinc-700 dark:hover:text-zinc-200"
				aria-label={t('onboarding.checklistDismiss')}
			>
				✕
			</button>
		{/if}
	</div>
</div>
