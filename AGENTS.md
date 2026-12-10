# AGENTS.md

Locus is a local-first focus timer for Windows 11, built with Tauri 2 (Rust backend, React 19 frontend). It has three windows:

- **pill**: a small always-on-top HUD at the top of the screen showing the timer.
- **popover**: a 400×528 panel that drops down from the pill. It holds the timer controls and the Today, Tasks and Insights tabs.
- **dashboard**: a normal window with Daily, Weekly, Monthly, Patterns and Settings views.

All data stays on the device, in SQLite at `%LOCALAPPDATA%\Locus\locus.db`.

## Commands

Use pnpm. Run these from the repo root unless noted.

| Task | Command |
| --- | --- |
| Install | `pnpm install` |
| Frontend only, with a mocked backend | `pnpm dev`, then open `http://localhost:1420/{pill,popover,dashboard}.html` |
| Full app in dev | `pnpm tauri dev` |
| Typecheck | `pnpm typecheck` |
| Frontend build | `pnpm build` (runs the typecheck first) |
| Rust tests | `cargo test` in `src-tauri/` |
| Release installer | `pnpm tauri build`, output in `src-tauri/target/release/bundle/nsis/` |
| Debug installer | `pnpm tauri build --debug`, output in `src-tauri/target/debug/bundle/nsis/` |

Before you say a change is done, run `pnpm typecheck`. If you touched Rust, also run `cargo test`. TypeScript runs in strict mode with `noUnusedLocals`, so an unused import fails the build.

The production build prints a size warning for the dashboard chunk, which is about 520 kB because of recharts. The app loads it from disk, so this is expected.

## Layout

```
pill.html, popover.html, dashboard.html   Vite entry points, one per window
src/
  windows/{pill,popover,dashboard}/       Each window's app; main.tsx mounts it
  components/ui/                          shadcn/ui components (generated, then lightly customized)
  components/locus/                       Shared app components (stat row, empty state, period nav, …)
  lib/api.ts                              Every Tauri command and event the frontend uses
  lib/types.ts                            TypeScript mirrors of the Rust models
  lib/format.ts                           Duration, date and chart-axis formatting
  stores/useTimerStore.ts                 zustand store fed by the locus:timer-state event
  hooks/use-undoable-delete.ts            Delete with an Undo toast and Ctrl+Z
  dev/mockTauri.ts                        Fake backend for browser preview (dev only)
  styles/theme.css                        Design tokens, Tailwind v4 theme, pill/popover surfaces
src-tauri/src/
  lib.rs                                  App setup, plugins, tray, command registration
  commands/                               #[tauri::command] handlers, grouped by area
  engine/timer.rs                         Timer state machine (focus, break, overtime, away)
  engine/analytics.rs, insights.rs        Daily/weekly/monthly stats and pattern insights
  db/                                     SQLite connection, migrations, queries
  platform/windows/                       Win32: foreground-app watcher, full-screen detection, power/lock
  models.rs                               Serde models shared with the frontend
  tests.rs                                Rust unit tests
```

## Frontend ↔ backend contract

- The frontend calls the backend only through `src/lib/api.ts`. Don't call `invoke` anywhere else.
- Rust models use `#[serde(rename_all = "camelCase")]`, and `src/lib/types.ts` mirrors them by hand. When a model changes, update both sides.
- The backend pushes state with events named `locus:*`, such as `locus:timer-state` and `locus:tasks-changed`. Listeners live in `api.ts`.
- To add a command:
  1. Write the handler in `src-tauri/src/commands/`.
  2. Register it in `generate_handler!` in `lib.rs`.
  3. Add a wrapper in `api.ts`.
  4. Add a handler in `src/dev/mockTauri.ts`, or the browser preview will throw for that command.
- Schema changes go in `db/migrations.rs`. Add a new `migrate_vN`, bump `LATEST_VERSION` and gate the step on `PRAGMA user_version`. Never edit an existing migration.

## Previewing UI without Tauri

`pnpm dev` serves all three windows in a normal browser. When `__TAURI_INTERNALS__` is missing, each `main.tsx` loads `src/dev/mockTauri.ts`, which fakes every command and ticks the timer. The mock is gated on `import.meta.env.DEV`, so it never reaches a production build.

Query parameters:

- `?state=idle|focus|break|overtime|paused|away` sets the starting timer state.
- `?empty=1` starts with no data, to check empty states.
- `?tab=daily|weekly|monthly|patterns|settings` sets the dashboard's starting view.

The popover's transparent window is 448×592 in Tauri, so preview it at a desktop width. Below 768px the browser pane emulates touch, and Radix tabs then ignore synthetic clicks.

## UI conventions

- **Components.** Use shadcn/ui from `@/components/ui` and the shared pieces in `@/components/locus`. Add new shadcn components with the shadcn CLI. Check the result: the CLI once imported `cn` from an npm package, and it must come from `@/lib/utils`.
- **Imports.** Use the `@/` alias, which points at `src/`.
- **Colour.**
  - The app is dark-only: graphite neutrals and a monochrome primary.
  - Colour carries meaning only, through tokens: `focus` (green), `break` (blue), `overtime` (amber), `distract` (red). Use them as `text-focus`, `bg-overtime` and so on.
  - `free` is an alias of `focus`.
  - Don't hard-code hex or rgba values; use the tokens, or `color-mix(in oklch, var(--x) N%, transparent)`.
- **Type.**
  - Use Geist, plus Geist Mono only for genuinely technical strings such as executable names and regex patterns.
  - Add the `tabular` utility to any number that changes.
- **Keep it plain.** The UI was deliberately cleaned of LLM-style decoration. Don't reintroduce:
  - glows, drop-shadows used as glows, backdrop blur, gradient fills, or blur-in transitions;
  - pulsing or pinging dots;
  - looping animations on static states;
  - cards nested in cards, or a grid of identical stat cards (use `StatGrid`/`StatCard`, a row divided by hairlines);
  - decorative icons on headings, stats or empty states (icons belong on icon-only buttons and in navigation);
  - small uppercase labels above headings, or sparkle icons;
  - badges for states that are always on;
  - copy that describes the screen, sells the product, repeats a button label, or explains how the app is built.
- **Copy.** Plain and specific: sentence case, no exclamation marks, no emoji. Empty states get a short title and at most one useful sentence.
- **Keyboard.** Global handlers skip events where `isTypingTarget()` is true or `e.defaultPrevented` is set. Radix calls `preventDefault` on Escape when it closes its own layers. Shortcuts:
  - popover: Space, Ctrl+1–3, Ctrl+, and Esc;
  - dashboard: Ctrl+1–5, Ctrl+, and `[` / `]`.
- **Destructive actions.** Hide the item immediately and show an Undo toast with `useUndoableDelete`. Don't use a confirm dialog.
- **Motion.** Use `motion/react` with `MotionConfig reducedMotion="user"`. Keep transitions short (under 250 ms) and tied to a state change.

## Platform notes

- **Windows only.** The Win32 code in `platform/windows/` sits behind `cfg(windows)`.
- **Window sizes.** Each Tauri window is transparent and larger than its visible content:
  - pill: 340×84
  - popover: 448×592
- **Pill input.** Rust hit-tests the cursor for the pill. When the pill's visible width changes, the frontend must call `api.setPillHitWidth`.
- **Window background.** `commands/windows.rs` sets the dashboard background to `Color(18, 18, 21)` so it matches the theme and doesn't flash white on open.

## Git

- Work on a branch, not `main`.
- Don't commit `.claude/`, `dist/`, `src-tauri/target/` or `*.db` files.
