import { describe, expect, test } from "bun:test";
import {
  CLANKERS,
  MCP_DOWNLOAD_CMD,
  buildClankerSetup,
  isDefaultTokenName,
  matchClankerForName,
} from "../src/lib/clankers";

const URL = "https://api.clankbook.app/";
const TOKEN = "bk.secret-token-123";

describe("Clanker registry and setup generators", () => {
  test("includes Antigravity, Gemini CLI, OpenAI Codex, Claude and common MCP providers", () => {
    const ids = CLANKERS.map((c) => c.id);
    expect(ids).toEqual([
      "antigravity",
      "gemini",
      "codex",
      "claude-code",
      "claude-desktop",
      "cursor",
      "vscode",
      "windsurf",
      "opencode",
      "generic",
    ]);
    expect(new Set(ids).size).toBe(CLANKERS.length);
  });

  test("generates accurate CLI commands for Antigravity, Gemini CLI, OpenAI Codex and Claude Code", () => {
    const agy = buildClankerSetup("antigravity", { url: URL, token: TOKEN, mode: "cli" });
    expect(agy.mode).toBe("cli");
    expect(agy.code).toContain(MCP_DOWNLOAD_CMD);
    expect(agy.code).toContain(
      `agy mcp add -e 'CLANKBOOK_URL=https://api.clankbook.app' -e 'CLANKBOOK_TOKEN=${TOKEN}' clankbook -- bun "$PWD/clankbook-mcp.ts"`,
    );

    const gem = buildClankerSetup("gemini", { url: URL, token: TOKEN, mode: "cli" });
    expect(gem.code).toContain(
      `gemini mcp add -e 'CLANKBOOK_URL=https://api.clankbook.app' -e 'CLANKBOOK_TOKEN=${TOKEN}' clankbook bun "$PWD/clankbook-mcp.ts"`,
    );

    const codex = buildClankerSetup("codex", { url: URL, token: TOKEN, mode: "cli" });
    expect(codex.code).toContain(
      `codex mcp add clankbook --env 'CLANKBOOK_URL=https://api.clankbook.app' --env 'CLANKBOOK_TOKEN=${TOKEN}' -- bun "$PWD/clankbook-mcp.ts"`,
    );

    const claude = buildClankerSetup("claude-code", { url: URL, token: TOKEN, mode: "cli" });
    expect(claude.code).toContain(
      `claude mcp add clankbook -e 'CLANKBOOK_URL=https://api.clankbook.app' -e 'CLANKBOOK_TOKEN=${TOKEN}' -- bun "$PWD/clankbook-mcp.ts"`,
    );

    // Shell metacharacters in url or token are safely single-quoted
    const injected = buildClankerSetup("claude-code", { url: "https://api.example.com/$(whoami)", token: "bk.';id;'", mode: "cli" });
    expect(injected.code).toContain(`'CLANKBOOK_URL=https://api.example.com/$(whoami)'`);
    expect(injected.code).toContain(`'CLANKBOOK_TOKEN=bk.'\\''`);
  });

  test("generates valid config files in each client's native schema", () => {
    // Antigravity mcp_config.json
    const agyCfg = buildClankerSetup("antigravity", { url: URL, token: TOKEN, mode: "config" });
    expect(agyCfg.mode).toBe("config");
    expect(agyCfg.filePath).toBe("~/.gemini/config/mcp_config.json");
    expect(agyCfg.downloadCmd).toBe(MCP_DOWNLOAD_CMD);
    expect(JSON.parse(agyCfg.code)).toEqual({
      mcpServers: {
        clankbook: {
          command: "bun",
          args: ["/path/to/clankbook-mcp.ts"],
          env: {
            CLANKBOOK_URL: "https://api.clankbook.app",
            CLANKBOOK_TOKEN: TOKEN,
          },
        },
      },
    });

    // OpenAI Codex config.toml
    const codexCfg = buildClankerSetup("codex", { url: URL, token: TOKEN, mode: "config" });
    expect(codexCfg.filePath).toBe("~/.codex/config.toml");
    expect(codexCfg.code).toContain("[mcp_servers.clankbook]");
    expect(codexCfg.code).toContain("[mcp_servers.clankbook.env]");
    expect(codexCfg.code).toContain('CLANKBOOK_URL = "https://api.clankbook.app"');
    expect(codexCfg.code).toContain(`CLANKBOOK_TOKEN = "${TOKEN}"`);

    // VS Code uses top-level `servers` + `type: "stdio"`
    const vscode = buildClankerSetup("vscode", { url: URL, token: TOKEN });
    expect(vscode.mode).toBe("config");
    expect(vscode.filePath).toBe(".vscode/mcp.json");
    expect(JSON.parse(vscode.code)).toEqual({
      servers: {
        clankbook: {
          type: "stdio",
          command: "bun",
          args: ["/path/to/clankbook-mcp.ts"],
          env: {
            CLANKBOOK_URL: "https://api.clankbook.app",
            CLANKBOOK_TOKEN: TOKEN,
          },
        },
      },
    });

    // OpenCode uses `mcp`, `type: "local"`, array `command` and `environment`
    const opencode = buildClankerSetup("opencode", { url: URL, token: TOKEN });
    expect(opencode.mode).toBe("config");
    expect(opencode.filePath).toBe("opencode.json");
    expect(JSON.parse(opencode.code)).toEqual({
      mcp: {
        clankbook: {
          type: "local",
          command: ["bun", "/path/to/clankbook-mcp.ts"],
          enabled: true,
          environment: {
            CLANKBOOK_URL: "https://api.clankbook.app",
            CLANKBOOK_TOKEN: TOKEN,
          },
        },
      },
    });

    // Every JSON-based clanker emits parseable JSON in config mode
    for (const c of CLANKERS) {
      const s = buildClankerSetup(c.id, { url: URL, token: TOKEN, mode: "config" });
      expect(s.filePath).toBe(c.configPath);
      expect(s.downloadCmd).toBe(MCP_DOWNLOAD_CMD);
      if (c.configLang === "json") {
        expect(() => JSON.parse(s.code)).not.toThrow();
      }
    }
  });

  test("matches human token names back to the right Clanker", () => {
    expect(matchClankerForName("Antigravity Work")?.id).toBe("antigravity");
    expect(matchClankerForName("agy laptop")?.id).toBe("antigravity");
    expect(matchClankerForName("Gemini CLI")?.id).toBe("gemini");
    expect(matchClankerForName("OpenAI Codex")?.id).toBe("codex");
    expect(matchClankerForName("OAI agent")?.id).toBe("codex");
    expect(matchClankerForName("Claude Desktop")?.id).toBe("claude-desktop");
    expect(matchClankerForName("Claude Code")?.id).toBe("claude-code");
    expect(matchClankerForName("Cursor IDE")?.id).toBe("cursor");
    expect(matchClankerForName("GitHub Copilot")?.id).toBe("vscode");
    expect(matchClankerForName("Windsurf")?.id).toBe("windsurf");
    expect(matchClankerForName("OpenCode")?.id).toBe("opencode");
    expect(matchClankerForName("Steuerberater Bot")).toBeUndefined();
  });

  test("recognizes default token names case-insensitively", () => {
    expect(isDefaultTokenName("Antigravity")).toBe(true);
    expect(isDefaultTokenName("  claude code ")).toBe(true);
    expect(isDefaultTokenName("My Custom Agent")).toBe(false);
  });
});
