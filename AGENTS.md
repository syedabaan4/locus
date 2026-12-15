# AGENTS.md

Locus is a local-first focus timer for Windows 11, built with Tauri 2 (Rust backend, React 19 frontend). It has three windows:

- **pill**: an always-on-top HUD at the top edge of the screen. Supports a minimal top-edge **notch** style (default, with optional active progress bar) and a floating **orb/pill** style, with independent `pillScale` (0.85–1.4) and `notchScale` (0.7–2.0) sliders in Settings.
- **popover**: a 400×528 panel that drops down from the pill. It holds the timer controls, cadence selector (built-in Pomodoro presets, custom cadences, and Flow mode), and the Today, Tasks and Insights tabs.
- **dashboard**: a normal window with Daily, Weekly, Monthly, Patterns and Settings views. Settings is split into sections with its own vertical nav (icons only below `lg`); keep each section short enough to fit the 900×620 minimum window without scrolling.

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
.github/workflows/{ci,release}.yml        GitHub Actions CI; tagged releases build the NSIS installer and Android APK
scripts/demo/                             README demo recorder (stage.html + record.mjs, dev only)
mobile/                                   Expo Android app (own AGENTS.md: UI stack, dev loop, Windows build)
src/
  assets/app-icon.png                     Dashboard brand icon and favicon (mirrors src-tauri/icons/)
  windows/{pill,popover,dashboard}/       Each window's app; main.tsx mounts it
  components/ui/                          shadcn/ui components (generated, then lightly customized)
  components/locus/                       Shared app components (stat row, empty state, period nav, …)
  lib/api.ts                              Every Tauri command and event the frontend uses
  lib/types.ts                            TypeScript mirrors of the Rust models
  lib/format.ts, audio.ts, keyboard.ts    Formatting, Web Audio chimes, keyboard target guard
  stores/useTimerStore.ts                 zustand store fed by the locus:timer-state event
  hooks/use-undoable-delete.ts            Delete with an Undo toast and Ctrl+Z
  dev/mockTauri.ts                        Fake backend for browser preview (dev only)
  styles/theme.css                        Design tokens, Tailwind v4 theme, pill/popover surfaces
src-tauri/src/
  lib.rs                                  App setup, plugins, tray, command registration
  state.rs                                Shared runtime state (timer, hit-test, pill/notch scale)
  commands/                               #[tauri::command] handlers, grouped by area
  engine/timer.rs                         Timer state machine (focus, break, overtime, away)
  engine/analytics.rs, insights.rs        Daily/weekly/monthly stats and pattern insights
  db/                                     SQLite connection, migrations (currently v2), queries
  platform/windows/                       Win32: overlay/hit-testing, watcher, fullscreen, power, icons
  models.rs                               Serde models shared with the frontend
  tests.rs                                Rust unit tests
```

## Frontend ↔ backend contract

- The frontend calls the backend only through `src/lib/api.ts`. Don't call `invoke` anywhere else.
- Rust models use `#[serde(rename_all = "camelCase")]`, and `src/lib/types.ts` mirrors them by hand. When a model changes, update both sides.
- The backend pushes state with events named `locus:*`, such as `locus:timer-state`, `locus:tasks-changed`, `locus:sessions-changed`, `locus:settings-changed`, and `locus:pill-hover`. Listeners live in `api.ts`.
- To add a command:
  1. Write the handler in `src-tauri/src/commands/`.
  2. Register it in `generate_handler!` in `lib.rs`.
  3. Add a wrapper in `api.ts`.
  4. Add a handler in `src/dev/mockTauri.ts`, or the browser preview will throw for that command.
- Schema changes go in `db/migrations.rs`. Add a new `migrate_vN`, bump `LATEST_VERSION` (currently `2`), and gate the step on `PRAGMA user_version`. Never edit an existing migration.
- Built-in cadences (`preset_free`, `preset_25_5`, `preset_50_10`, `preset_90_20`) are protected from deletion in both Rust and the UI. Only custom cadences can be deleted (with undo).
- `src-tauri/tauri.conf.json` enforces a local-only CSP (no external network origins).

## Previewing UI without Tauri

`pnpm dev` serves all three windows in a normal browser. When `__TAURI_INTERNALS__` is missing, each `main.tsx` loads `src/dev/mockTauri.ts`, which fakes every command and ticks the timer. The mock is gated on `import.meta.env.DEV`, so it never reaches a production build.

Query parameters:

- `?state=idle|focus|break|overtime|paused|away` sets the starting timer state.
- `?empty=1` starts with no data, to check empty states.
- `?tab=daily|weekly|monthly|patterns|settings` sets the dashboard's starting view.
- `?section=general|focus|pill|tasks|rules|privacy|shortcuts` opens a Settings section (with `?tab=settings`).

The popover's transparent window is 448×592 in Tauri, so preview it at a desktop width. Below 768px the browser pane emulates touch, and Radix tabs then ignore synthetic clicks.

## UI conventions

- **Components.** Use shadcn/ui from `@/components/ui` and the shared pieces in `@/components/locus`. Add new shadcn components with the shadcn CLI. Check the result: the CLI once imported `cn` from an npm package, and it must come from `@/lib/utils`.
- **Imports.** Use the `@/` alias, which points at `src/`.
- **Colour.**
  - The app is dark-only: graphite neutrals and a monochrome primary.
  - Colour carries meaning only, through tokens: `focus` (green), `break` (blue), `overtime` (amber), `distract` (red). Use them as `text-focus`, `bg-overtime` and so on.
  - Open-ended focus is named **Flow** in the UI; its internal mode is `free`, which is a colour alias of `focus`.
  - Don't hard-code hex or rgba values; use the tokens, or `color-mix(in oklch, var(--x) N%, transparent)`.
- **Type.**
  - Use Geist, plus Geist Mono only for genuinely technical strings such as executable names and regex patterns.
  - Add the `tabular` utility to any number that changes.
- **Keep it plain.** The UI was deliberately cleaned of LLM-style decoration. Don't reintroduce:
  - glows, drop-shadows used as glows, backdrop blur, gradient fills, or blur-in transitions (`.pill-island` is intentionally borderless with no state tint or glow);
  - pulsing or pinging dots;
  - looping animations on static states (the one intentional exception is `IdleRing.tsx`, the optional flowing idle ring in orb mode);
  - cards nested in cards, or a grid of identical stat cards (use `StatGrid`/`StatCard`, a row divided by hairlines);
  - decorative icons on headings, stats or empty states (icons belong on icon-only buttons and in navigation);
  - small uppercase labels above headings, or sparkle icons;
  - badges for states that are always on;
  - copy that describes the screen, sells the product, repeats a button label, or explains how the app is built.
- **Copy.** Plain and specific: sentence case, no exclamation marks, no emoji. Empty states get a short title and at most one useful sentence.
- **Keyboard.** Global handlers skip events where `isTypingTarget()` is true or `e.defaultPrevented` is set. Radix calls `preventDefault` on Escape when it closes its own layers. Shortcuts:
  - global: `Ctrl+Alt+S` (start/pause), `Ctrl+Alt+L` (toggle popover);
  - popover: Space, Ctrl+1–3, Ctrl+,, Ctrl+Z (undo), and Esc;
  - dashboard: Ctrl+1–5, Ctrl+,, and `[` / `]`.
- **Destructive actions.** Hide the item immediately and show an Undo toast with `useUndoableDelete` (or backend restore for active session discard). Don't use a confirm dialog.
- **Motion.**
  - Use `motion/react` with `MotionConfig reducedMotion="user"` for view transitions and `RollingDigits` (170 ms).
  - Pill morphs share one spring-derived curve from `src/windows/pill/pillMotion.ts` (`SHELL_MS`, `SHELL_EASE_CSS` for CSS, `springEase` for motion/react). Don't hand-write another easing for anything that moves with the shell.
  - Keep `key="active"` mounted across active pill states and `key="notch"` across idle/active notch. Content that changes inside a mounted layer (glyph, clock/Away, extra buttons, round dots, pause/play) crossfades or slides; it never pops.
  - Snap the notch progress bar width to even pixels so it stays centered.
  - Popover open uses CSS `@starting-style` (`260ms` transform, `210ms` opacity), and popover tooltips/toasts stay clipped inside the popover HUD.

## Platform notes

- **Windows only.** The Win32 code in `platform/windows/` sits behind `cfg(windows)`.
- **Window sizes.** Each Tauri window is transparent and larger than its visible content:
  - pill: 340×84 (`TOP_MARGIN_LOGICAL = 0`, `PILL_TOP_GUTTER_LOGICAL = 14`, so the collapsed notch sits flush at the top bezel while the expanded pill sits cleanly below)
  - popover: 448×592
- **Pill input.** Rust hit-tests the cursor for the pill (`pill_cursor_hit_state` in `overlay.rs`) using `hit_width_logical`, `pill_scale`, `notch_scale`, and notch collapsed/expanded state. When the pill's visible width changes, the frontend must call `api.setPillHitWidth`.
- **Window chrome.** `commands/windows.rs` sets the dashboard background to `Color(18, 18, 21)` so it doesn't flash white on open, and explicitly attaches `app.default_window_icon()`.

## Git

- Commit small adjustments directly on `main`; only create a branch when asked.
- Don't commit `.claude/`, `dist/`, `src-tauri/target/` or `*.db` files.
