# Contributing to Locus

Open an issue or pull request for bug reports, UI changes, or Rust backend work.

## Prerequisites

- Node.js 22 or newer and `pnpm`
- For the full desktop app on Windows 11: the Rust toolchain (`rustup`) and Visual Studio 2022 Build Tools with the "Desktop development with C++" workload

You do not need Windows or Rust for frontend UI work. Browser preview mode mocks the Tauri backend so all three windows run on macOS, Linux, or Windows.

## Local setup

```bash
git clone https://github.com/locus-timer/locus.git
cd locus
pnpm install
```

Start the frontend with the mocked backend:

```bash
pnpm dev
```

Open any window in your browser:

- `http://localhost:1420/pill.html`
- `http://localhost:1420/popover.html`
- `http://localhost:1420/dashboard.html`

Query parameters let you jump straight to a specific state:

- `?state=idle|focus|break|overtime|paused|away` sets the starting timer phase.
- `?empty=1` starts with no sessions or tasks.
- `?tab=daily|weekly|monthly|patterns|settings` selects the initial dashboard view.

To run the full desktop app on Windows 11:

```bash
pnpm tauri dev
```

## Project layout

- `src/windows/{pill,popover,dashboard}/`: React 19 entry points for the three windows.
- `src/components/ui/` and `src/components/locus/`: shadcn/ui primitives and shared app components.
- `src/lib/api.ts`: single boundary for all Tauri `invoke` calls and `locus:*` event listeners.
- `src/lib/types.ts`: TypeScript mirrors of the Rust serde models in `src-tauri/src/models.rs`.
- `src/dev/mockTauri.ts`: mocked Tauri backend used in browser preview.
- `src-tauri/src/commands/`: `#[tauri::command]` handlers.
- `src-tauri/src/engine/`: timer state machine, analytics calculations, and pattern insights.
- `src-tauri/src/db/`: SQLite connection, migrations, and queries.
- `src-tauri/src/platform/windows/`: Win32 foreground tracking, overlay positioning, full-screen detection, and power hooks behind `cfg(windows)`.

## Guidelines

- Work on a branch off `main` and keep pull requests focused on one change.
- When you add a Tauri command, register it in `src-tauri/src/lib.rs`, wrap it in `src/lib/api.ts`, and add a mock handler in `src/dev/mockTauri.ts`.
- Never edit an existing database migration in `src-tauri/src/db/migrations.rs`. Add a new `migrate_vN` function, bump `LATEST_VERSION`, and gate it on `PRAGMA user_version`.
- Match the dark graphite theme and design tokens in `src/styles/theme.css`. Skip glows, decorative gradients, pulsing dots, and confirmation dialogs for undoable deletes.
- If you use a coding agent, see `AGENTS.md` for more detailed conventions.

## Checks before opening a pull request

Run the frontend typecheck and build:

```bash
pnpm typecheck
pnpm build
```

If you touched Rust code, also run the backend tests:

```bash
cd src-tauri
cargo test
```
