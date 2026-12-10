# Contributing

Thank you for your interest in Clankbook! Here's everything you need to get started.

## Prerequisites

- **Rust** (stable) — [rustup.rs](https://rustup.rs)
- **Bun** — [bun.sh](https://bun.sh)
- **Linux:** Install system dependencies:
  ```bash
  sudo apt install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libssl-dev libdbus-1-dev
  ```
- **macOS:** Xcode Command Line Tools (`xcode-select --install`)
- **Windows:** [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/), WebView2 (pre-installed on Windows 10/11)

## Project Setup

```bash
git clone https://github.com/logscale-it/clankbook.git
cd clankbook
bun install
bun run tauri dev
```

## 5-minute setup

1. Install the prerequisites above.
2. `git clone https://github.com/logscale-it/clankbook.git && cd clankbook && bun install`
3. `bun run tauri dev` (first Rust build takes a few minutes)
4. Make a change, run `bun test` and `bun run check`.
5. Browse [`good first issue`s](https://github.com/logscale-it/clankbook/labels/good%20first%20issue).

## Development

| Command               | Description                         |
| --------------------- | ----------------------------------- |
| `bun run tauri dev`   | Start the app with hot-reload       |
| `bun run check`       | TypeScript / Svelte type checking   |
| `bun test`            | Frontend tests (`tests/`)           |
| `bun run test:all`    | Full pre-push gate (all 7 checks)   |
| `bun run tauri build` | Production build of the desktop app |

## Code Style

### Frontend (TypeScript / Svelte)

- Svelte 5 runes syntax (`$state`, `$derived`, `$bindable`)
- Tailwind CSS for styling, no component library
- German UI labels, English code
- Check formatting:
  ```bash
  bunx prettier --check "src/**/*.{svelte,ts,js,css,html}"
  ```
- Apply formatting:
  ```bash
  bunx prettier --write "src/**/*.{svelte,ts,js,css,html}"
  ```

### Backend (Rust)

- Check formatting:
  ```bash
  cargo fmt --check --manifest-path src-tauri/Cargo.toml
  ```
- Apply formatting:
  ```bash
  cargo fmt --manifest-path src-tauri/Cargo.toml
  ```
- Linting:
  ```bash
  cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
  ```

## Pull Requests

1. Create a branch from `master`
2. Make small, focused commits
3. Run `bun run test:all` and ensure it exits 0.
4. Include a summary of changes in the PR description
5. One feature or bugfix per PR

PR checklist: tests added or updated, `bun run test:all` green, UI labels in
German, code and identifiers in English, and a `CHANGELOG.md` entry for
user-visible changes.

## Database Migrations

- Create new migrations under `src-tauri/migrations/NNNN/`
- Always create a corresponding rollback migration under `NNNN_down/`
- Migrations run automatically on app startup

## Supply-chain advisories

Dependency CVE advisories surface as Dependabot pull requests, configured in
`.github/dependabot.yml` (monthly cadence, up to 3 open PRs per ecosystem for
`npm` and `cargo`). Review and merge them like any other PR; the local
pre-push gate (`bun run test:all`) is the source of truth for correctness
since GitHub Actions CI is disabled.
