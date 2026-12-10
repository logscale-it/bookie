<script lang="ts">
	// Local mode: the user's own SMTP server for invoice mails ($lib/mail).
	// Cloud mode has no tab for this page, clankbook-server sends there.
	import TextInput from '../../../common/TextInput.svelte';
	import { smtpConfig, saveSmtpConfig, setSmtpPassword, sendSmtp, type SmtpConfig } from '$lib/mail';
	import { messageForUnknown } from '$lib/shared/errors';
	import { t, tp } from '$lib/i18n';
	import SectionHead from '../SectionHead.svelte';
	import SaveBar from '../SaveBar.svelte';

	const saved = smtpConfig();
	let host = $state(saved?.host ?? '');
	let port = $state(String(saved?.port ?? 587));
	let security = $state<SmtpConfig['security']>(saved?.security ?? 'starttls');
	let username = $state(saved?.username ?? '');
	let password = $state('');
	let fromName = $state(saved?.fromName ?? '');
	let fromEmail = $state(saved?.fromEmail ?? '');
	let busy = $state(false);
	let feedback = $state('');
	let failed = $state(false);

	const PORTS = { starttls: '587', tls: '465' };
	const complete = $derived(!!host.trim() && Number(port) > 0 && /^\S+@\S+\.\S+$/.test(fromEmail.trim()));

	function changeSecurity() {
		// Follow the usual port unless the user typed their own.
		if (Object.values(PORTS).includes(port)) port = PORTS[security];
	}

	async function save(): Promise<SmtpConfig> {
		const c: SmtpConfig = {
			host: host.trim(),
			port: Number(port),
			security,
			username: username.trim(),
			fromName: fromName.trim(),
			fromEmail: fromEmail.trim()
		};
		// Empty field = keep the stored password.
		if (password) {
			await setSmtpPassword(password);
			password = '';
		}
		saveSmtpConfig(c);
		return c;
	}

	async function run(fn: () => Promise<string>) {
		busy = true;
		feedback = '';
		failed = false;
		try {
			feedback = await fn();
		} catch (e) {
			failed = true;
			feedback = messageForUnknown(e);
		} finally {
			busy = false;
		}
	}

	const handleSave = () =>
		run(async () => {
			await save();
			return t('smtpSettings.saved');
		});

	// Saves first: the test must use exactly what later sends the invoices.
	const handleTest = () =>
		run(async () => {
			const c = await save();
			await sendSmtp(c, { to: c.fromEmail, subject: t('smtpSettings.testSubject'), text: t('smtpSettings.testText') });
			return tp('smtpSettings.testSent', { to: c.fromEmail });
		});
</script>

<section class="card space-y-5 p-5">
	<SectionHead eyebrow={t('settings.email')} title={t('smtpSettings.title')} desc={t('smtpSettings.desc')} />

	<div class="grid gap-3 md:grid-cols-2">
		<TextInput bind:value={host} label={t('smtpSettings.host')} placeholder="smtp.example.com" />
		<div class="grid grid-cols-2 gap-3">
			<div class="flex flex-col gap-1.5">
				<label class="label" for="smtp-security">{t('smtpSettings.security')}</label>
				<select id="smtp-security" class="input-base input-valid" bind:value={security} onchange={changeSecurity}>
					<option value="starttls">STARTTLS</option>
					<option value="tls">SSL/TLS</option>
				</select>
			</div>
			<TextInput bind:value={port} label={t('smtpSettings.port')} type="number" placeholder="587" />
		</div>
		<TextInput bind:value={username} label={t('smtpSettings.username')} />
		<div class="flex flex-col gap-1.5">
			<label class="label" for="smtp-password">{t('smtpSettings.password')}</label>
			<input
				id="smtp-password"
				type="password"
				autocomplete="off"
				class="input-base input-valid"
				bind:value={password}
				placeholder={saved ? t('smtpSettings.passwordKeep') : ''}
			/>
		</div>
		<TextInput bind:value={fromName} label={t('smtpSettings.fromName')} />
		<TextInput bind:value={fromEmail} label={t('smtpSettings.fromEmail')} type="email" placeholder="rechnung@example.com" />
	</div>
	<p class="text-xs text-zinc-500 dark:text-zinc-400">{t('smtpSettings.passwordNote')} {t('aiSettings.keyringNote')}</p>

	<SaveBar saving={busy} disabled={!complete} onsave={handleSave}>
		<button type="button" onclick={handleTest} disabled={busy || !complete} class="btn-secondary">
			{t('smtpSettings.test')}
		</button>
	</SaveBar>
	{#if feedback}
		<p class="flex items-center gap-1.5 text-xs {failed ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}">
			<span class="h-1.5 w-1.5 shrink-0 rounded-full {failed ? 'bg-red-500' : 'bg-emerald-500'}"></span>{feedback}
		</p>
	{/if}
</section>
