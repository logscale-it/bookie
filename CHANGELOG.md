# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); entries are grouped by date.

## [Unreleased]

## [0.2.0] - 2026-12-11

- **Rebrand from Bookie to Clankbook:** Due to a naming/trademark conflict with an existing German book company
  (*Namens-/Markenkonflikt mit einem bestehenden Buchunternehmen bzw. anderem Firmennamen*), Bookie has been renamed to
  **Clankbook**.
- New domains: Website at `https://clankbook.app`, default Clankbook Cloud server at `https://api.clankbook.app`
  (updated default in Einstellungen → Cloud).
- Renamed the application, crate, bundle identifier (`com.logscale.clankbook`), SQLite database (`clankbook.db`),
  MCP env vars (`CLANKBOOK_URL` / `CLANKBOOK_TOKEN`, with `BOOKIE_URL` / `BOOKIE_TOKEN` fallbacks), and shipped the
  new Clankbook app icon.
- Existing Bookie installations automatically migrate their data/config directory, SQLite database (including WAL/SHM
  siblings), OS keyring entries, and browser storage settings on first start.

## [0.1.21] - 2026-12-06

- bookie Cloud, AI agents (MCP): the MCP server is now also hosted by bookie Cloud at `/mcp`. An agent that can
  send the API token as a request header connects with one command and needs neither Bun nor a download:
  `claude mcp add --transport http bookie https://bookie.logscale-it.com/mcp --header "Authorization: Bearer bk.…"`.
  Same token, same tools and same limits as `mcp.ts`. Documents are attached through an upload link instead of a
  local path.
- bookie Cloud, AI agents (MCP): new tool `export_datev`. An agent can export the DATEV Buchungsstapel of a
  month, quarter or year (`2026-03`, `2026-Q1`, `2026`) if your account may see the reports: `mcp.ts` saves the
  file into a folder you name, the hosted server returns a download link that is valid for 5 minutes. API tokens
  you already created can do this too.

## [0.1.20] - 2026-12-01

- Eingehende Rechnungen: new "Eingangsordner". Pick a folder and drop receipts into it (PDF, image, e-invoice
  XML). While bookie is open the folder is read every few minutes: each receipt becomes an open invoice marked
  for review with its file attached and moves to the subfolder `verarbeitet`. Invoices that are already booked
  go to `doppelt`, files that cannot be read or stored to `fehler`. E-invoices (XRechnung, ZUGFeRD) are read
  directly; everything else by the AI capture (bookie Cloud, or your own key from Einstellungen → KI). The folder
  is a setting of this computer, kept per company.
- bookie Cloud: API tokens for AI agents (Einstellungen → Cloud). A token lets an agent such as Claude Code
  record and look up incoming invoices (with the document) and companies through the MCP server `mcp.ts` in this
  repository, and nothing else. It is bound to one company, shown once, can be revoked at any time, and a
  password or 2FA change revokes all of them.

## [0.1.19] - 2026-12-01

- Invoices: an issued invoice can be sent by email from its page ("Per E-Mail senden"), with the PDF attached
  (XRechnung: PDF and XML). In bookie Cloud the mail goes out through bookie in your company's name, replies and
  a copy go to the company's email address. In local mode it goes through your own SMTP server, set up under
  Einstellungen → E-Mail; the password is kept in the system keyring.
- Invoices with XRechnung: "PDF herunterladen" saves only the PDF, and the XML has its own button
  ("XML herunterladen"). Before, one click wrote both files.
- Zeiterfassung: entries with the same Mitarbeiter, project and day are marked "doppelt?" in the list, and the
  entry dialog warns before another one is saved. Nothing is blocked.
- bookie Cloud: an invoice from time entries has one item per project with its total hours, instead of one item
  per entry.

## [0.1.18] - 2026-11-25

- Stundenzettel: entries are grouped by project, each with its hours and share of the sheet. In bookie Cloud a
  team sheet can be filtered by Mitarbeiter. The PDF export uses the same project groups.
- PDFs (invoice, Stundenzettel, EÜR, DSGVO export) no longer carry the blue bar at the top. In the Stundenzettel
  PDF the separator lines sit below each entry instead of running through it.
- Invoice preview: the installed app showed the preview without styling. Fixed.
- Assistant: in bookie Cloud with the server assistant switched off, your own key from Einstellungen → KI is used.
  Provider errors are shown in plain text instead of "[object Object]", answers that arrive in several parts are
  read correctly, and the page figures are sent in a more compact format (fewer tokens).
- Updated to SvelteKit 3 (clears a security advisory in the previous version).

## [0.1.17] - 2026-11-10

- Assistant in bookie Cloud: the panel now asks the server (Mistral, EU) instead of needing your own API key.
  Each company has a monthly quota (100 requests per seat), shown at the top of the panel. It stays off until the
  server enables it; local mode keeps using your own key. Subcontractors have no assistant.
- DATEV export: after a bank statement import the app asks which transfers without IBAN go to a private account
  (booked as Privatentnahme/-einlage). Everything else counts as a move between Spaces and is not booked. Before,
  lines like "Hauptkonto", "Steuer Rücklage" and "Mehrwertsteuer" were left out of the export without a word.
- Assistant answers appear token by token.

## [0.1.16] - 2026-11-10

- The Finanzberater page is replaced by an assistant panel next to every page (⌘J / Ctrl+J, or the sidebar).
  It sees the figures of the open page and shows exactly what is sent before you ask. It reads only; it changes
  nothing. Set up your provider under Einstellungen → KI.
- macOS: the downloadable DMG is notarized too, so opening it no longer raises a Gatekeeper warning.

## [0.1.15] - 2026-11-09

- Faster start: the app no longer waits for an S3 test upload before showing the window (it took up to ~30 s on
  slow object storage). S3 problems still show in the backup status and under Einstellungen → S3.
- Log files are written again (they stayed empty since the logging rework).
- Finanzberater: the AI advisor is now a conversation. Ask follow-up questions; earlier answers stay in context.
  "Neues Gespräch" starts over. A failed answer puts the question back in the field to send again.
- Zeiterfassung and Projekte: "Ohne Kundenbezug" / "Ohne Projektbezug" can be chosen again; the prefilled
  customer or project no longer sticks (#353).
- macOS: the app is signed with a Developer ID and notarized by Apple, so it opens without the "unidentified
  developer" warning.

## [0.1.14] - 2026-11-09

- Finanzberater (new page): Liquiditätsplan, Steuerrücklage, Leisten-, Mieten-oder-kaufen- and Investitionsrechner;
  questions to the AI provider set under Einstellungen → KI.
- Remaining hard-coded German labels moved to translations, so the English UI is complete.
- Projekte shows the total tracked hours per project.
- Invoice detail page no longer reloads endlessly.
- Kontoauszug importieren (CSV, N26 layout) under Übersicht → Exporte. Already imported lines are skipped, also
  from overlapping exports; two identical transfers on one day stay two. The DATEV-Export books each line on the bank
  account (SKR03 1200 / SKR04 1800): inflow Soll against Forderungen, outflow Haben against Verbindlichkeiten.
  Accounts listed under Einstellungen → Organisation → DATEV → "Private Konten" are booked as Privatentnahme
  (1800 / 2100) and Privateinlage (1890 / 2180); other transfers without partner IBAN (moves between Spaces of the
  same account) are not booked.

## [0.1.13] - 2026-11-04

- Cloud signup from the app: the register form asks for the company and AGB/AVV acceptance; new companies get a
  14-day free trial without a card ("Testphase bis …"). After registering, the app signs in by itself once the
  address is verified and the window regains focus.
- Open team invitations show under Einstellungen → Konto & Abo and can be accepted with one click.
- The server field is hidden behind "Eigener Server…"; local mode shows Cloud, Team and Urlaub as teasers with
  "Kostenlos testen".
- Release assets now include version-free installer names, so the website links straight to the right download.
- Needs bookie-server with the trial (`0004_trial`); older servers keep the previous flow.

## [0.1.12] - 2026-11-04

- Incoming invoices: AI receipt capture. Uploading a PDF or photo prefills supplier, number, date, net and VAT for
  review. Local mode: pick a provider under Einstellungen → KI (Anthropic, OpenAI-compatible such as Z.AI/OpenRouter,
  Gemini, Mistral or self-hosted Ollama); the API key stays in the OS keyring and the request runs in Rust. Cloud mode:
  bookie-server reads the receipt (Mistral OCR), no own key needed.
- Incoming invoices: bulk capture ("Belege per KI erfassen") creates one open invoice per receipt, prefilled by AI and
  flagged in the notes for review; receipts the AI could not read are flagged too and the error is shown.
- Cloud vacation requests (/urlaub, hidden for subcontractors): request days off with a live weekday count, delete own
  requests; the admin approves or rejects with a reason. Leave actions show in the team feed.
- Cloud features above need the matching bookie-server (`/api/incoming-invoices/extract` with `MISTRAL_API_KEY`,
  `/api/leave`).

## [0.1.11] - 2026-11-02

- Cloud time approval: members hand in a month ("Monat zur Freigabe einreichen"); a lead approves or returns only
  handed-in months (their own hours directly). An edit withdraws the submission. The dashboard approvals card lists only
  handed-in months. Needs the matching bookie-server (approving an unsubmitted month answers `not_submitted`).
- Cloud invitations: a fresh account without a company can accept an invite next to "Firma anlegen"; the settings
  overview lists Team.
- Cloud mode: Einstellungen → Backup shows only the cloud export (local backup and S3 act on the local file).

## [0.1.10] - 2026-11-01

- Time tracking: entries may cross midnight; an end at exactly 24:00 is kept when editing.
- Linux build fixed: `rfd` follows `tauri-plugin-dialog` to 0.17 with the gtk3 backend. v0.1.9 was never published
  because its Linux build failed.

## [0.1.9] - 2026-11-01

- Cloud team work: live presence avatars (one color per person), a hint when a teammate has the same record open, and a
  "Neue Änderungen im Team" pill that reloads the page once others changed data. Needs bookie-server with migration
  `0002_team_activity`.
- Team page (Team → Stunden, Freigaben, Aktivität): hours per person and month with status bar (abgerechnet /
  freigegeben / offen), approve or send back a month with a reason, open approvals of other months, online dot, and a
  shared activity feed of every team action that pages back ("Mehr"). The dashboard shows the same feed.
- Workspace shell for multi-user companies: company switcher, user menu, navigation follows the caller's rights, invite
  presets (Buchhaltung, Steuerberater, Teamleitung), admin handover, invoice audit trail (Verlauf), time entries show
  their author with a member filter.
- Projects: hour and euro budget with burn bar, staffing per project.
- Cloud: offline bar when the server is unreachable; saving a record someone else changed meanwhile shows a reload
  prompt instead of overwriting. Registration asks to confirm the password. Server URL prefilled with
  `https://bookie.logscale-it.com`.
- New design system and polished pages: bundled Geist fonts, dialogs instead of browser prompts, undo for deletes,
  skeletons and empty states, sidebar timer that survives reloads, ⌘S to save, keyboard shortcut `n` to create.
- Time tracking and timesheet: filter by customer and project; project options follow the selected customer.

## [0.1.8] - 2026-10-26

- Cloud mode (Einstellungen → Cloud): sign in to a bookie-server; account, 2FA, billing, team with roles, invitations,
  monthly approval and subcontractor overview. Invoices, payments, storno, incoming invoices, recurring entries and
  reports work against the server. Local data moves into an empty cloud company on switch, including receipt files.
  The session token is kept in the OS keyring.
- Einstellungen → Wiederkehrend: list, edit, pause and delete recurring schedules.
- XRechnung export now saves a PDF plus the XML original next to it. Validation messages say what a valid VAT ID, IBAN
  and BIC look like.
- Links to http(s) URLs (Stripe Checkout, customer websites) open again.
- `zip` bumped to 9 (RUSTSEC-2026-0367/0368/0369); English UI wording reviewed, more strings moved to `src/lib/i18n`.
- App identifier is now `com.logscale.bookie` (was `com.ranelkarimov.bookie`). On first start the old data
  directories and keyring entries (S3 credentials, cloud session) move over automatically.
- Invoices now keep the seller address (migration 0033, `invoices.issuer_*` address columns) and, in local mode, the
  recipient as they were when saved. Issued invoices render PDF and e-invoice from that snapshot in local mode too, so a
  later change of company or customer address no longer alters old invoices. Older invoices fall back to the live data.
- Cloud-Export (Einstellungen → Backup & Wiederherstellung): saves all cloud company data (`bookie-export.json`) and
  every receipt into a folder, also without an active subscription. A cancelled cloud company is deleted after 90 days.
- Local mode: an invoice can be cancelled (storno) only once, and a storno itself not at all, like in cloud mode.

## [0.1.7] - 2026-10-14

- Release pipeline: builds now upload into a single draft release and the release is only published after every
  installer, signature and a complete updater manifest (`latest.json`) are verified (`scripts/release-check.sh`).
  Fixes the v0.1.6 release, which was published with Linux files only.
- Landing page and website: German page (`docs/de/`), language switch, screenshots, notice about unsigned installers.
- E-Rechnung export: with `einvoice_format = zugferd`, "PDF speichern" now creates a ZUGFeRD / Factur-X
  (EN 16931 profile) hybrid PDF/A-3 with embedded `factur-x.xml`; `xrechnung` saves an XRechnung 3.0 XML.
  A pre-flight check (`src/lib/einvoice/validate.ts`) blocks export with a list of fixable problems, and the
  generated file is read back before it is handed over. The ZUGFeRD PDF and both XML flavours pass the
  Mustangproject validator (XSD, EN 16931 + XRechnung Schematron, veraPDF PDF/A-3B); run it with
  `scripts/fetch-mustang.sh`. New dependency `@pdf-lib/fontkit`; Liberation Sans (OFL) and an sRGB ICC profile are bundled.
- E-Rechnung: new per-invoice field "Leitweg-ID / Käuferreferenz" (BT-10, migration 0032, `invoices.buyer_reference`),
  frozen once the invoice is issued. XRechnung export now works when it is filled in.

## [0.1.6] - withdrawn

- Published incomplete (Linux files only) and removed. Its changes are part of 0.1.7.

## [0.1.5]

- Reworked `README.md`, added `README.de.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`.
- E-Rechnung: incoming XRechnung and ZUGFeRD invoices can be read (see `docs/e-rechnung.md`).
- Removed `package-lock.json`; Bun (`bun.lock`) is the only package manager.

## 2026-05-17

- **Restored `.github/dependabot.yml`** with monthly cadence and
  `open-pull-requests-limit: 3` for `npm` and `cargo` ecosystems
  (OPS-8). The file had been removed alongside CI in commit `d6904ba`;
  Dependabot still files PRs without Actions, and a human reviews them.
  Documented the new flow in CONTRIBUTING.md § Supply-chain advisories.

## 2026-05-15

- **OPS-5.e verification (issue #220).** Ran the 5 sandbox-safe steps of
  `bun run test:all` (steps 1 `bun run check`, 2 `bun test`,
  3 `cargo fmt --check`, 6 `cargo audit`, 7 `bun audit`) on master HEAD
  (`8302806`). Steps 1, 2, 3, and 6 pass. **Step 7 (`bun audit
--audit-level=high`) fails** with one high-severity advisory
  (`GHSA-77vg-94rm-hx3p`, "Svelte devalue: DoS via sparse array
  deserialization") affecting `devalue >=5.6.3 <=5.8.0` transitively via
  `@sveltejs/kit` and `svelte`. Steps 4 (`cargo clippy`) and 5
  (`cargo test`) require GTK system libs (`libgtk-3-dev`,
  `libwebkit2gtk-4.1-dev`, `libsoup-3.0-dev`,
  `libjavascriptcoregtk-4.1-dev`, `pkg-config`) and must be attested by
  a maintainer on a dev box. Full log on issue #220.

## 2026-05-14

- **CI switched to local pre-push gate.** GitHub Actions CI was disabled in
  commit `d6904ba` to save runner cost. Contributors now run
  `bun run test:all` (which invokes `scripts/test-all.sh`) before pushing —
  see `CLAUDE.md` § Pre-push checks and `CONTRIBUTING.md` § Pull Requests
  step 3.

## 2026-05-11

- Restored GitHub Actions CI by renaming `.github/workflows/ci.yml.disabled`
  back to `.github/workflows/ci.yml`; CI now runs frontend type checking,
  Rust formatting, clippy, Rust security audit, frontend security audit,
  frontend tests, and backend tests for `master` pushes and pull requests.
- Added a tag-triggered release workflow for `logscale-it/bookie` that builds
  Tauri bundles on Linux, macOS, and Windows and uploads them to a GitHub
  Release.
