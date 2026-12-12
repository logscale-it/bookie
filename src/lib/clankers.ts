// Supported MCP clients ("Clankers") and setup snippet generators for Clankbook Cloud.
// Every client talks to the same standalone stdio MCP script (`mcp.ts` in this repo);
// only the registration command or config file schema differs.

export const MCP_SCRIPT_URL =
	'https://raw.githubusercontent.com/logscale-it/clankbook/master/mcp.ts';
export const MCP_SCRIPT_FILE = 'clankbook-mcp.ts';
export const MCP_PLACEHOLDER_PATH = '/path/to/clankbook-mcp.ts';

export type ClankerId =
	| 'antigravity'
	| 'gemini'
	| 'codex'
	| 'claude-code'
	| 'claude-desktop'
	| 'cursor'
	| 'vscode'
	| 'windsurf'
	| 'opencode'
	| 'generic';

export type ClankerCategory = 'cli' | 'ide' | 'desktop' | 'custom';
export type SetupMode = 'cli' | 'config';

export type ClankerAccent = {
	ring: string;
	bg: string;
	iconBg: string;
	dot: string;
	glow: string;
	badge: string;
};

export type Clanker = {
	id: ClankerId;
	name: string;
	vendor: string;
	category: ClankerCategory;
	defaultTokenName: string;
	keywords: readonly string[];
	hasCli: boolean;
	configPath: string;
	configLang: 'json' | 'toml';
	accent: ClankerAccent;
};

export const CLANKERS: readonly Clanker[] = [
	{
		id: 'antigravity',
		name: 'Antigravity',
		vendor: 'Google',
		category: 'cli',
		defaultTokenName: 'Antigravity',
		keywords: ['antigravity', 'agy'],
		hasCli: true,
		configPath: '~/.gemini/config/mcp_config.json',
		configLang: 'json',
		accent: {
			ring: 'border-indigo-400/70 ring-2 ring-indigo-500/20 dark:border-indigo-400/60 dark:ring-indigo-400/25',
			bg: 'bg-indigo-50/60 dark:bg-indigo-950/30',
			iconBg: 'bg-gradient-to-br from-blue-500/15 via-indigo-500/15 to-cyan-400/20 text-indigo-600 ring-1 ring-indigo-500/20 dark:from-blue-400/20 dark:via-indigo-400/20 dark:to-cyan-300/20 dark:text-indigo-300 dark:ring-indigo-400/30',
			dot: 'bg-indigo-500 dark:bg-indigo-400',
			glow: 'from-blue-500/12 via-indigo-500/10 to-cyan-400/12',
			badge: 'bg-indigo-100/80 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300'
		}
	},
	{
		id: 'gemini',
		name: 'Gemini CLI',
		vendor: 'Google',
		category: 'cli',
		defaultTokenName: 'Gemini CLI',
		keywords: ['gemini'],
		hasCli: true,
		configPath: '~/.gemini/settings.json',
		configLang: 'json',
		accent: {
			ring: 'border-sky-400/70 ring-2 ring-sky-500/20 dark:border-sky-400/60 dark:ring-sky-400/25',
			bg: 'bg-sky-50/60 dark:bg-sky-950/30',
			iconBg: 'bg-gradient-to-br from-sky-500/15 via-blue-500/15 to-violet-500/20 text-sky-600 ring-1 ring-sky-500/20 dark:from-sky-400/20 dark:via-blue-400/20 dark:to-violet-400/20 dark:text-sky-300 dark:ring-sky-400/30',
			dot: 'bg-sky-500 dark:bg-sky-400',
			glow: 'from-sky-500/12 via-blue-500/10 to-violet-500/12',
			badge: 'bg-sky-100/80 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300'
		}
	},
	{
		id: 'codex',
		name: 'OpenAI Codex',
		vendor: 'OpenAI',
		category: 'cli',
		defaultTokenName: 'OpenAI Codex',
		keywords: ['codex', 'openai', 'oai', 'chatgpt'],
		hasCli: true,
		configPath: '~/.codex/config.toml',
		configLang: 'toml',
		accent: {
			ring: 'border-emerald-400/70 ring-2 ring-emerald-500/20 dark:border-emerald-400/60 dark:ring-emerald-400/25',
			bg: 'bg-emerald-50/60 dark:bg-emerald-950/30',
			iconBg: 'bg-gradient-to-br from-emerald-500/15 to-teal-500/20 text-emerald-700 ring-1 ring-emerald-500/20 dark:from-emerald-400/20 dark:to-teal-400/20 dark:text-emerald-300 dark:ring-emerald-400/30',
			dot: 'bg-emerald-500 dark:bg-emerald-400',
			glow: 'from-emerald-500/12 via-teal-500/10 to-emerald-400/12',
			badge: 'bg-emerald-100/80 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
		}
	},
	{
		id: 'claude-code',
		name: 'Claude Code',
		vendor: 'Anthropic',
		category: 'cli',
		defaultTokenName: 'Claude Code',
		keywords: ['claude code', 'claude-code', 'claude'],
		hasCli: true,
		configPath: '.mcp.json',
		configLang: 'json',
		accent: {
			ring: 'border-orange-400/70 ring-2 ring-orange-500/20 dark:border-orange-400/60 dark:ring-orange-400/25',
			bg: 'bg-orange-50/60 dark:bg-orange-950/30',
			iconBg: 'bg-gradient-to-br from-orange-500/15 to-amber-500/20 text-orange-700 ring-1 ring-orange-500/20 dark:from-orange-400/20 dark:to-amber-400/20 dark:text-orange-300 dark:ring-orange-400/30',
			dot: 'bg-orange-500 dark:bg-orange-400',
			glow: 'from-orange-500/12 via-amber-500/10 to-orange-400/12',
			badge: 'bg-orange-100/80 text-orange-700 dark:bg-orange-900/50 dark:text-orange-300'
		}
	},
	{
		id: 'claude-desktop',
		name: 'Claude Desktop',
		vendor: 'Anthropic',
		category: 'desktop',
		defaultTokenName: 'Claude Desktop',
		keywords: ['claude desktop', 'claude-desktop'],
		hasCli: false,
		configPath: 'claude_desktop_config.json',
		configLang: 'json',
		accent: {
			ring: 'border-amber-400/70 ring-2 ring-amber-500/20 dark:border-amber-400/60 dark:ring-amber-400/25',
			bg: 'bg-amber-50/60 dark:bg-amber-950/30',
			iconBg: 'bg-gradient-to-br from-amber-500/15 to-orange-500/20 text-amber-700 ring-1 ring-amber-500/20 dark:from-amber-400/20 dark:to-orange-400/20 dark:text-amber-300 dark:ring-amber-400/30',
			dot: 'bg-amber-500 dark:bg-amber-400',
			glow: 'from-amber-500/12 via-orange-500/10 to-amber-400/12',
			badge: 'bg-amber-100/80 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300'
		}
	},
	{
		id: 'cursor',
		name: 'Cursor',
		vendor: 'Cursor IDE',
		category: 'ide',
		defaultTokenName: 'Cursor',
		keywords: ['cursor'],
		hasCli: false,
		configPath: '~/.cursor/mcp.json',
		configLang: 'json',
		accent: {
			ring: 'border-slate-400/80 ring-2 ring-slate-500/20 dark:border-slate-400/60 dark:ring-slate-300/25',
			bg: 'bg-slate-50/80 dark:bg-slate-900/40',
			iconBg: 'bg-gradient-to-br from-slate-500/15 to-zinc-600/20 text-slate-700 ring-1 ring-slate-500/20 dark:from-slate-300/15 dark:to-zinc-400/20 dark:text-slate-200 dark:ring-slate-400/30',
			dot: 'bg-slate-600 dark:bg-slate-300',
			glow: 'from-slate-500/12 via-zinc-500/10 to-slate-400/12',
			badge: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'
		}
	},
	{
		id: 'vscode',
		name: 'VS Code',
		vendor: 'Copilot',
		category: 'ide',
		defaultTokenName: 'VS Code',
		keywords: ['vscode', 'vs code', 'copilot'],
		hasCli: false,
		configPath: '.vscode/mcp.json',
		configLang: 'json',
		accent: {
			ring: 'border-blue-400/70 ring-2 ring-blue-500/20 dark:border-blue-400/60 dark:ring-blue-400/25',
			bg: 'bg-blue-50/60 dark:bg-blue-950/30',
			iconBg: 'bg-gradient-to-br from-blue-500/15 to-sky-500/20 text-blue-600 ring-1 ring-blue-500/20 dark:from-blue-400/20 dark:to-sky-400/20 dark:text-blue-300 dark:ring-blue-400/30',
			dot: 'bg-blue-500 dark:bg-blue-400',
			glow: 'from-blue-500/12 via-sky-500/10 to-blue-400/12',
			badge: 'bg-blue-100/80 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300'
		}
	},
	{
		id: 'windsurf',
		name: 'Windsurf',
		vendor: 'Codeium',
		category: 'ide',
		defaultTokenName: 'Windsurf',
		keywords: ['windsurf', 'codeium'],
		hasCli: false,
		configPath: '~/.codeium/windsurf/mcp_config.json',
		configLang: 'json',
		accent: {
			ring: 'border-teal-400/70 ring-2 ring-teal-500/20 dark:border-teal-400/60 dark:ring-teal-400/25',
			bg: 'bg-teal-50/60 dark:bg-teal-950/30',
			iconBg: 'bg-gradient-to-br from-teal-500/15 to-cyan-500/20 text-teal-700 ring-1 ring-teal-500/20 dark:from-teal-400/20 dark:to-cyan-400/20 dark:text-teal-300 dark:ring-teal-400/30',
			dot: 'bg-teal-500 dark:bg-teal-400',
			glow: 'from-teal-500/12 via-cyan-500/10 to-teal-400/12',
			badge: 'bg-teal-100/80 text-teal-700 dark:bg-teal-900/50 dark:text-teal-300'
		}
	},
	{
		id: 'opencode',
		name: 'OpenCode',
		vendor: 'OpenCode',
		category: 'cli',
		defaultTokenName: 'OpenCode',
		keywords: ['opencode', 'open code'],
		hasCli: false,
		configPath: 'opencode.json',
		configLang: 'json',
		accent: {
			ring: 'border-violet-400/70 ring-2 ring-violet-500/20 dark:border-violet-400/60 dark:ring-violet-400/25',
			bg: 'bg-violet-50/60 dark:bg-violet-950/30',
			iconBg: 'bg-gradient-to-br from-violet-500/15 to-purple-500/20 text-violet-700 ring-1 ring-violet-500/20 dark:from-violet-400/20 dark:to-purple-400/20 dark:text-violet-300 dark:ring-violet-400/30',
			dot: 'bg-violet-500 dark:bg-violet-400',
			glow: 'from-violet-500/12 via-purple-500/10 to-violet-400/12',
			badge: 'bg-violet-100/80 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
		}
	},
	{
		id: 'generic',
		name: 'MCP JSON',
		vendor: 'Cline, Zed, …',
		category: 'custom',
		defaultTokenName: 'MCP Agent',
		keywords: ['mcp', 'cline', 'roo', 'zed', 'goose'],
		hasCli: false,
		configPath: 'mcp_config.json',
		configLang: 'json',
		accent: {
			ring: 'border-zinc-400/80 ring-2 ring-zinc-500/15 dark:border-zinc-400/60 dark:ring-zinc-300/20',
			bg: 'bg-zinc-100/70 dark:bg-zinc-800/70',
			iconBg: 'bg-gradient-to-br from-zinc-500/10 to-zinc-600/20 text-zinc-700 ring-1 ring-zinc-500/20 dark:from-zinc-400/15 dark:to-zinc-500/20 dark:text-zinc-200 dark:ring-zinc-400/30',
			dot: 'bg-zinc-600 dark:bg-zinc-300',
			glow: 'from-zinc-500/10 via-zinc-400/10 to-zinc-500/10',
			badge: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200'
		}
	}
] as const;

export const CLANKER_BY_ID: Record<ClankerId, Clanker> = Object.fromEntries(
	CLANKERS.map((c) => [c.id, c])
) as Record<ClankerId, Clanker>;

export const DEFAULT_CLANKER_ID: ClankerId = 'antigravity';

export const MCP_DOWNLOAD_CMD = `curl -fsS -o ${MCP_SCRIPT_FILE} ${MCP_SCRIPT_URL}`;

export type ClankerSetup = {
	clanker: Clanker;
	mode: SetupMode;
	code: string;
	filePath?: string;
	downloadCmd?: string;
};

const tomlStr = (value: string) =>
	`"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`;

function standardMcpServersJson(url: string, token: string): string {
	return JSON.stringify(
		{
			mcpServers: {
				clankbook: {
					command: 'bun',
					args: [MCP_PLACEHOLDER_PATH],
					env: {
						CLANKBOOK_URL: url,
						CLANKBOOK_TOKEN: token
					}
				}
			}
		},
		null,
		2
	);
}

const shellQuote = (value: string) => `'${value.replace(/[\r\n\0]/g, '').replace(/'/g, "'\\''")}'`;

function buildCliCommand(id: ClankerId, url: string, token: string): string {
	const u = shellQuote(`CLANKBOOK_URL=${url}`);
	const tk = shellQuote(`CLANKBOOK_TOKEN=${token}`);
	switch (id) {
		case 'antigravity':
			return `${MCP_DOWNLOAD_CMD}\nagy mcp add -e ${u} -e ${tk} clankbook -- bun "$PWD/${MCP_SCRIPT_FILE}"`;
		case 'gemini':
			return `${MCP_DOWNLOAD_CMD}\ngemini mcp add -e ${u} -e ${tk} clankbook bun "$PWD/${MCP_SCRIPT_FILE}"`;
		case 'codex':
			return `${MCP_DOWNLOAD_CMD}\ncodex mcp add clankbook --env ${u} --env ${tk} -- bun "$PWD/${MCP_SCRIPT_FILE}"`;
		case 'claude-code':
			return `${MCP_DOWNLOAD_CMD}\nclaude mcp add clankbook -e ${u} -e ${tk} -- bun "$PWD/${MCP_SCRIPT_FILE}"`;
		default:
			return buildConfigSnippet(id, url, token);
	}
}

function buildConfigSnippet(id: ClankerId, url: string, token: string): string {
	switch (id) {
		case 'codex':
			return [
				'[mcp_servers.clankbook]',
				'command = "bun"',
				`args = [${tomlStr(MCP_PLACEHOLDER_PATH)}]`,
				'',
				'[mcp_servers.clankbook.env]',
				`CLANKBOOK_URL = ${tomlStr(url)}`,
				`CLANKBOOK_TOKEN = ${tomlStr(token)}`
			].join('\n');
		case 'vscode':
			return JSON.stringify(
				{
					servers: {
						clankbook: {
							type: 'stdio',
							command: 'bun',
							args: [MCP_PLACEHOLDER_PATH],
							env: {
								CLANKBOOK_URL: url,
								CLANKBOOK_TOKEN: token
							}
						}
					}
				},
				null,
				2
			);
		case 'opencode':
			return JSON.stringify(
				{
					mcp: {
						clankbook: {
							type: 'local',
							command: ['bun', MCP_PLACEHOLDER_PATH],
							enabled: true,
							environment: {
								CLANKBOOK_URL: url,
								CLANKBOOK_TOKEN: token
							}
						}
					}
				},
				null,
				2
			);
		default:
			return standardMcpServersJson(url, token);
	}
}

/** Builds the ready-to-copy CLI or config setup snippet for a chosen Clanker. */
export function buildClankerSetup(
	id: ClankerId,
	opts: { url: string; token: string; mode?: SetupMode }
): ClankerSetup {
	const clanker = CLANKER_BY_ID[id];
	const url = opts.url.replace(/\/+$/, '');
	const token = opts.token;
	const mode: SetupMode = opts.mode === 'cli' && clanker.hasCli
		? 'cli'
		: opts.mode === 'config'
			? 'config'
			: clanker.hasCli
				? 'cli'
				: 'config';

	if (mode === 'cli') {
		return {
			clanker,
			mode: 'cli',
			code: buildCliCommand(id, url, token)
		};
	}

	return {
		clanker,
		mode: 'config',
		code: buildConfigSnippet(id, url, token),
		filePath: clanker.configPath,
		downloadCmd: MCP_DOWNLOAD_CMD
	};
}

/** Matches a human token label (e.g. "Claude Code", "Antigravity Work") back to its Clanker. */
export function matchClankerForName(name: string): Clanker | undefined {
	const needle = name.trim().toLowerCase();
	if (!needle) return undefined;
	// Check longer keywords first so "claude desktop" matches before "claude".
	const ordered = [...CLANKERS]
		.flatMap((clanker) => clanker.keywords.map((kw) => ({ clanker, kw })))
		.sort((a, b) => b.kw.length - a.kw.length);
	return ordered.find(({ kw }) => needle.includes(kw))?.clanker;
}

export const isDefaultTokenName = (name: string): boolean => {
	const n = name.trim().toLowerCase();
	return CLANKERS.some((c) => c.defaultTokenName.toLowerCase() === n);
};
