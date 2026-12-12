<script lang="ts">
	import type { ClankerId } from '$lib/clankers';

	let { id, class: className = 'h-5 w-5' }: { id: ClankerId; class?: string } = $props();
</script>

{#if id === 'antigravity'}
	<!-- Orbital lift prism + star -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<path
			d="M12 3.5L18.5 18.5L12 15.2L5.5 18.5L12 3.5Z"
			stroke="currentColor"
			stroke-width="1.7"
			stroke-linejoin="round"
		/>
		<path
			d="M4 13.5C6.8 11.2 10.1 10 13.8 10.2C16.6 10.35 18.9 11.2 20.5 12.4"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			opacity="0.65"
		/>
		<circle cx="12" cy="11" r="1.4" fill="currentColor" />
	</svg>
{:else if id === 'gemini'}
	<!-- Four-point Gemini sparkle -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<path
			d="M12 2.5C12.9 7.6 16.4 11.1 21.5 12C16.4 12.9 12.9 16.4 12 21.5C11.1 16.4 7.6 12.9 2.5 12C7.6 11.1 11.1 7.6 12 2.5Z"
			fill="currentColor"
			fill-opacity="0.18"
			stroke="currentColor"
			stroke-width="1.7"
			stroke-linejoin="round"
		/>
		<circle cx="18.2" cy="5.8" r="1.1" fill="currentColor" opacity="0.7" />
	</svg>
{:else if id === 'codex'}
	<!-- Interwoven hex knot (OpenAI / Codex inspired) -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<path
			d="M12 3.2L19.4 7.5V16.5L12 20.8L4.6 16.5V7.5L12 3.2Z"
			stroke="currentColor"
			stroke-width="1.65"
			stroke-linejoin="round"
		/>
		<path
			d="M12 7.2L16 9.5V14.5L12 16.8L8 14.5V9.5L12 7.2Z"
			fill="currentColor"
			fill-opacity="0.16"
			stroke="currentColor"
			stroke-width="1.4"
			stroke-linejoin="round"
		/>
		<path
			d="M12 3.2V7.2M19.4 7.5L16 9.5M19.4 16.5L16 14.5M12 20.8V16.8M4.6 16.5L8 14.5M4.6 7.5L8 9.5"
			stroke="currentColor"
			stroke-width="1.3"
			stroke-linecap="round"
			opacity="0.7"
		/>
	</svg>
{:else if id === 'claude-code'}
	<!-- Claude radial starburst -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<path
			d="M12 3V21M3 12H21M5.64 5.64L18.36 18.36M18.36 5.64L5.64 18.36"
			stroke="currentColor"
			stroke-width="1.8"
			stroke-linecap="round"
		/>
		<circle cx="12" cy="12" r="2.6" fill="currentColor" />
	</svg>
{:else if id === 'claude-desktop'}
	<!-- Desktop app frame with Claude spark -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<rect
			x="3"
			y="4"
			width="18"
			height="13.5"
			rx="2.5"
			stroke="currentColor"
			stroke-width="1.65"
		/>
		<path d="M8.5 20.5H15.5M12 17.5V20.5" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" />
		<path
			d="M12 7.5V14M8.75 10.75H15.25M9.7 8.45L14.3 13.05M14.3 8.45L9.7 13.05"
			stroke="currentColor"
			stroke-width="1.45"
			stroke-linecap="round"
		/>
	</svg>
{:else if id === 'cursor'}
	<!-- Isometric faceted cursor cube -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<path
			d="M12 3L20 7.6V16.4L12 21L4 16.4V7.6L12 3Z"
			stroke="currentColor"
			stroke-width="1.65"
			stroke-linejoin="round"
		/>
		<path
			d="M12 3V12M20 7.6L12 12L4 7.6"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linejoin="round"
		/>
		<path d="M12 12L20 7.6V16.4L12 21V12Z" fill="currentColor" fill-opacity="0.2" />
	</svg>
{:else if id === 'vscode'}
	<!-- Folded editor ribbon -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<path
			d="M16.8 3.6L20.5 5.4V18.6L16.8 20.4L8.5 13.1L5.2 15.8L3.5 14.7V9.3L5.2 8.2L8.5 10.9L16.8 3.6Z"
			fill="currentColor"
			fill-opacity="0.14"
			stroke="currentColor"
			stroke-width="1.6"
			stroke-linejoin="round"
		/>
		<path d="M16.8 7.4L11.5 12L16.8 16.6V7.4Z" fill="currentColor" fill-opacity="0.3" />
	</svg>
{:else if id === 'windsurf'}
	<!-- Flowing wave strokes -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<path
			d="M4 9.5C6.2 6.5 9.2 6.5 11.4 9.5C13.6 12.5 16.6 12.5 20 8.5"
			stroke="currentColor"
			stroke-width="1.9"
			stroke-linecap="round"
		/>
		<path
			d="M4 15.2C6.6 12.2 9.6 12.2 12 15.2C14.4 18.2 17.4 18.2 20 14.2"
			stroke="currentColor"
			stroke-width="1.9"
			stroke-linecap="round"
			opacity="0.72"
		/>
	</svg>
{:else if id === 'opencode'}
	<!-- Minimal terminal prompt square -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<rect
			x="3.5"
			y="4.5"
			width="17"
			height="15"
			rx="3"
			fill="currentColor"
			fill-opacity="0.1"
			stroke="currentColor"
			stroke-width="1.65"
		/>
		<path
			d="M8 9.5L11 12L8 14.5M13 14.5H16.5"
			stroke="currentColor"
			stroke-width="1.7"
			stroke-linecap="round"
			stroke-linejoin="round"
		/>
	</svg>
{:else}
	<!-- Generic MCP protocol plug / interlocking nodes -->
	<svg class={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
		<path
			d="M7.5 8.5L12 4L16.5 8.5M16.5 15.5L12 20L7.5 15.5"
			stroke="currentColor"
			stroke-width="1.65"
			stroke-linecap="round"
			stroke-linejoin="round"
		/>
		<circle cx="7.5" cy="12" r="2.2" stroke="currentColor" stroke-width="1.65" />
		<circle cx="16.5" cy="12" r="2.2" stroke="currentColor" stroke-width="1.65" />
		<path d="M9.7 12H14.3" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" />
	</svg>
{/if}
