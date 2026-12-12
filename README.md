<p align="center">
  <img src="static/clankbook.svg" alt="Clankbook Logo" width="160">
</p>

<p align="center">
  <a href="https://github.com/logscale-it/clankbook/releases/latest"><img src="https://img.shields.io/github/v/release/logscale-it/clankbook" alt="Latest release"></a>
  <a href="https://github.com/logscale-it/clankbook/releases"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Flogscale-it.github.io%2Fclankbook%2Fdownloads.json&cacheSeconds=86400" alt="Downloads"></a>
  <a href="LICENSE.txt"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License"></a>
  <a href="https://tauri.app"><img src="https://img.shields.io/badge/made%20with-Tauri-24C8DB" alt="Made with Tauri"></a>
</p>

# Clankbook

**Clanker-first, local-first invoicing & bookkeeping for freelancers and small businesses.**
Built around your clanker (AI agent) — connect via MCP, drop receipts for automatic AI capture, and keep your books local, free, and open source. No subscription, no cloud required. ~6 MB.

[⬇ Download for Windows / macOS / Linux](https://github.com/logscale-it/clankbook/releases/latest) · [🌐 Website](https://clankbook.app/en/) · [🇩🇪 Deutsch](README.de.md)

<p align="center"><img src="docs/screenshots/dashboard-profit-loss.jpg" alt="Clankbook dashboard with profit and loss" width="800"></p>

A free, offline, agent-ready alternative to subscription invoicing tools like lexoffice or sevDesk — designed so your clanker handles the busywork while you stay in control.

### Why Clankbook?

- 🤖 **Built for your clanker (MCP):** connect **Antigravity, Gemini CLI, OpenAI Codex, Claude Code, Claude Desktop, Cursor, VS Code, Windsurf, OpenCode** or any MCP client via [`mcp.ts`](mcp.ts) — with an interactive setup selector in **Settings → Cloud** and scoped, revocable API tokens for incoming invoices, receipts, companies, time entries, and DATEV exports
- 📥 **AI inbox folder:** drop receipts (PDF, image, e-invoice XML) into a folder of your choice; Clankbook reads them automatically and books them as open incoming invoices for review
- 💬 **Built-in assistant:** ask questions right on the page you are looking at (with your own API key locally, or via Clankbook Cloud)
- 🧾 Create invoices with country-specific mandatory fields (profiles for DE, AT, CH, FR, NL, US)
- 🎨 Personalized invoice PDFs: upload your own logo, preview the PDF before sending
- 🔒 100% local: your data stays on your machine (SQLite)
- 📊 Dashboard for revenue and profit/loss
- ⏱ Built-in time tracking
- 💾 Backups, with optional S3 sync
- ☁️ Optional cloud mode for teams: shared data, roles, monthly time approval
- 🪶 Tiny: ~6 MB, built with Tauri + Svelte

<p align="center"><img src="docs/screenshots/new-invoice-pdf-preview.jpg" alt="Creating an invoice with PDF preview" width="800"></p>

## Download & install

Get the installer from the [website](https://clankbook.app/en/#download) (it detects your OS) or straight from the [latest release](https://github.com/logscale-it/clankbook/releases/latest):

- **Windows:** `.msi` or `.exe`
- **macOS:** `.dmg` (Apple Silicon)
- **Linux:** `.AppImage`, `.deb` or `.rpm`

Clankbook updates itself from GitHub Releases.

### "Unknown publisher" / "can't be opened" warnings

Since v0.1.15 the macOS app is signed with a Developer ID and notarized by Apple, so it opens without the "unidentified developer" warning. The Windows build is not yet code-signed, so SmartScreen may warn you. The app is open source and you can inspect or build it yourself.

- **Windows (SmartScreen):** click **More info** → **Run anyway**.
- **macOS before v0.1.15 (Gatekeeper):** right-click the app → **Open** → **Open**. Or: System Settings → Privacy & Security → scroll down → **Open Anyway**.
- **Linux:** `chmod +x Clankbook*.AppImage`, then run it.

## Cloud mode (optional)

Clankbook stays fully usable offline. If you work as a team or want your clanker connected over hosted MCP, sign in to a Clankbook server under **Einstellungen → Cloud**:

- 👥 Team with roles (admin, member, subcontractor), per-area rights (view / edit) and email invitations
- ⏱ Monthly time approval: members hand in a month, a lead approves or returns it; approved entries are locked and can be invoiced
- 🟢 Live presence, an activity feed, and a hint when a teammate has the same record open
- 🧾 Invoices, payments, storno, incoming invoices with receipts, recurring entries and reports all run against the server
- 🔐 Two-factor authentication; the session token is kept in the OS keyring
- 📦 One-time move of your local data (including receipt files) into an empty cloud company; your local file stays untouched and is back when you sign out
- 💾 Cloud export of all company data and receipts, also without an active subscription
- 🤖 Your own AI agent via MCP ([`mcp.ts`](mcp.ts)): record and look up incoming invoices (`find_invoices`, `add_invoice`, `attach_document`), companies (`list_companies`, `save_company`), projects and time entries (`list_projects`, `list_time_entries`, `add_time_entry`, `update_time_entry`, `delete_time_entry`), and export the DATEV Buchungsstapel (`export_datev`), with a revocable API token limited to exactly that (Einstellungen → Cloud)

Local desktop is free forever (MIT). Optional cloud plans: **Solo Comfort** €9/month (€79/year) or **Clankbook Cloud Team** €29/month up to 3 seats (+€7/seat; Founding offer €19/month) — 14-day free trial at [clankbook.app](https://clankbook.app/en/#pricing). Without signing in, nothing leaves your machine.

<p align="center"><img src="docs/screenshots/cloud-team.jpg" alt="Team page in cloud mode with hours per person and monthly approvals" width="800"></p>

## Screenshots

| | |
|---|---|
| ![Incoming invoices](docs/screenshots/incoming-invoices.jpg) | ![Time tracking](docs/screenshots/time-tracking-timesheet.jpg) |
| ![Settings: organisation](docs/screenshots/settings-organisation.jpg) | ![Team in cloud mode](docs/screenshots/cloud-team.jpg) |

_Screenshots show sample data (Muster GmbH, example.com)._

## Roadmap

- E-Rechnung (XRechnung / ZUGFeRD): receiving and creating, in progress, see [docs/e-rechnung-status.md](docs/e-rechnung-status.md)
- English UI and more jurisdictions, see the open issues labelled `help wanted`

## Development

Prerequisites: [Rust](https://rustup.rs) (stable), [Bun](https://bun.sh), and the [Tauri system dependencies](https://v2.tauri.app/start/prerequisites/) for your OS. Exact packages are listed in [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
bun install          # install dependencies
bun run tauri dev    # run in dev mode
bun run tauri build  # production build
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Look for [`good first issue`](https://github.com/logscale-it/clankbook/labels/good%20first%20issue)s. Help with other languages and jurisdictions, and with performance and bundle size, is very welcome.

## License

MIT, see [LICENSE.txt](LICENSE.txt).
