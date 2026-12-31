# AGENTS.md

Locus is a local-first focus timer for Windows 11, built with Tauri 2 (Rust backend, React 19 frontend). It has three windows:

- **pill**: an always-on-top HUD at the top edge of the screen. Supports a minimal top-edge **notch** style (default, with optional active progress bar) and a floating **orb/pill** style (called "Loco" in Settings, saved as `orb`), with independent `pillScale` (0.85–1.4) and `notchScale` (0.7–2.0) sliders in Settings. Right-clicking the pill opens a native menu (`show_pill_menu`) with "Save a thought", preset pill and notch sizes and Settings; the choice goes through `update_settings` like the sliders. A small animated bot (see [Pill bot](#pill-bot)) sits in the idle orb, the hover bar and the active pill's glyph slot.
- **popover**: a 400×528 panel that drops down from the pill. Dragging its bottom edge (`PopoverResizeHandle.tsx`) makes it taller, up to what fits on the screen; the height is saved per device under the `popover_height` settings key, outside `AppSettings`, so it isn't synced. Dragging a bottom corner (`PopoverScaleHandles.tsx`) scales the whole panel, 75–160% within what fits; it is saved the same way under `popover_scale`, and double-clicking a corner resets it. It holds the timer controls, cadence selector (built-in Pomodoro presets, custom cadences, and Flow mode), and the Today, Tasks and Insights tabs.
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
.github/workflows/{ci,release,pages}.yml  GitHub Actions CI; tagged releases build the NSIS installer and Android APK; pages.yml puts the website live
scripts/demo/                             README demo recorder (dev only): film.mjs is the story, stage.* and world.js the set, record.mjs films it
scripts/app-icons.mjs                     Draws both apps' icon files (see App icon)
scripts/bot-icons.mjs                     Draws the bot pictures for the phone's notifications
site/                                     Website with the playable app (see Website)
mobile/                                   Expo Android app (own AGENTS.md: UI stack, dev loop, Windows build)
src/
  assets/app-icon.png                     Small version of the icon: dashboard, favicon, tray, taskbar
  windows/{pill,popover,dashboard}/       Each window's app; main.tsx mounts it
  windows/dashboard/recap/                The week played as a sunrise (see Week recap)
  windows/pill/PillBot.tsx                The pill's animated bot (bot-avatars), its moods and tuning
  windows/pill/PillButton.tsx             The pill's round buttons, with click areas as tall as the pill
  windows/pill/pillIcons.tsx              Solid icons that match Lucide's filled play and pause
  windows/pill/useCentredLine.ts          Centres a line of digits on the bot, in whole device pixels
  windows/pill/useBotMood.ts              Which mood the bot is in, and its one-off reactions
  windows/pill/useSessionFinish.ts        The summary shown on the pill when a focus session ends
  windows/pill/useThoughtCapture.ts       The pill's one-line box for a stray thought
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
  db/                                     SQLite connection, migrations (currently v7), queries
  sync/                                   Encrypted LAN sync with the paired phone
  platform/windows/                       Win32: overlay/hit-testing, watcher, fullscreen, power, icons
  models.rs                               Serde models shared with the frontend
  tests.rs                                Rust unit tests
```

## Frontend ↔ backend contract

- The frontend calls the backend only through `src/lib/api.ts`. Don't call `invoke` anywhere else.
- Rust models use `#[serde(rename_all = "camelCase")]`, and `src/lib/types.ts` mirrors them by hand. When a model changes, update both sides.
- The backend pushes state with events named `locus:*`, such as `locus:timer-state`, `locus:tasks-changed`, `locus:sessions-changed`, `locus:settings-changed`, `locus:session-finished`, `locus:capture-open`, and `locus:pill-hover`. Listeners live in `api.ts`.
- To add a command:
  1. Write the handler in `src-tauri/src/commands/`.
  2. Register it in `generate_handler!` in `lib.rs`.
  3. Add a wrapper in `api.ts`.
  4. Add a handler in `src/dev/mockTauri.ts`, or the browser preview will throw for that command.
- Schema changes go in `db/migrations.rs`. Add a new `migrate_vN`, bump `LATEST_VERSION` (currently `7`), and gate the step on `PRAGMA user_version`. Never edit an existing migration.
- Sync keeps the row with the later `updated_at_utc` and ignores a tie, and times are whole seconds. Every local edit of a synced row, here and in `mobile/src/db/queries.ts`, therefore writes `MAX(now, updated_at_utc + 1)`; with a plain `now`, a second edit within the same second never reaches the other device.
- The running timer keeps its own copy of the task's title. Anything that renames a task has to update it too: `edit_task` does, and `refresh_active_task_title` after a sync.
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

## Running a dev copy beside the real app

A dev copy needs its own identifier and data folder, or it opens the real database and timer. With Vite running (`pnpm dev`), in Git Bash from `src-tauri/`:

```bash
TAURI_CONFIG='{"identifier":"app.locus.desktop.dev","productName":"Locus Dev"}' cargo build
LOCALAPPDATA="$(cygpath -w "$PWD")\\target\\dev-data" ./target/debug/locus.exe
```

- Set the same `TAURI_CONFIG` for `cargo test --lib`, or Cargo rebuilds everything each time you switch.
- To see Away without waiting, lower `idle_threshold_sec` in the dev copy's settings to a few seconds. It is ignored while the session is [led from the phone](#sessions-led-from-the-phone); restart the copy to clear that.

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
  - looping animations on static states (two intentional exceptions: the `bot-avatars` bot in `PillBot.tsx`, shown in the idle orb, the hover bar and the active pill's glyph slot, and `break-done-breathe`, which breathes blue on the notch and on the next round's bar once a break is over, in both apps);
  - cards nested in cards, or a grid of identical stat cards (use `StatGrid`/`StatCard`, a row divided by hairlines);
  - decorative icons on headings, stats or empty states (icons belong on icon-only buttons and in navigation);
  - small uppercase labels above headings, or sparkle icons;
  - badges for states that are always on;
  - copy that describes the screen, sells the product, repeats a button label, or explains how the app is built.
- **Copy.** Plain and specific: sentence case, no exclamation marks, no emoji. Empty states get a short title and at most one useful sentence.
- **Keyboard.** Global handlers skip events where `isTypingTarget()` is true or `e.defaultPrevented` is set. Radix calls `preventDefault` on Escape when it closes its own layers. Shortcuts:
  - global: `Ctrl+Alt+S` (start/pause), `Ctrl+Alt+L` (toggle popover), `Ctrl+Alt+N` (save a thought);
  - popover: Space, Ctrl+1–3, Ctrl+,, Ctrl+Z (undo), and Esc;
  - dashboard: Ctrl+1–5, Ctrl+,, and `[` / `]`.
- **Selecting tasks.** The button beside the lists, "Select" in a task's menu or Ctrl+click starts it; Shift+click takes a range, Ctrl+A takes all and Esc ends it. The bar replaces the "Add a task" box, which keeps its text. Round boxes complete a task, square ones select it. The phone app works the same way.
- **A task's play button.** It starts a session only when idle or on a break. During focus it switches the task or pauses, and never restarts the clock; while Away it is disabled, because the prompt comes first. New tasks go on top. The phone app works the same way.
- **Editing the task list (desktop).** Double-click, F2 or the menu renames a task in place. Dragging a row (`useRowDrag.ts`) or Alt+Up/Down reorders it; both are off while sorted by deadline. The drag moves the elements directly and the list renders once, on drop, so don't key or remount rows mid-drag. Done is always latest first, grouped by day (`groupDoneByDay`).
- **Destructive actions.** Hide the item immediately and show an Undo toast with `useUndoableDelete` (or backend restore for active session discard). Don't use a confirm dialog.
- **Motion.**
  - Use `motion/react` with `MotionConfig reducedMotion="user"` for view transitions and `RollingDigits` (170 ms).
  - Pill morphs share one spring-derived curve from `src/windows/pill/pillMotion.ts` (`SHELL_MS`, `SHELL_EASE_CSS` for CSS, `springEase` for motion/react). Don't hand-write another easing for anything that moves with the shell.
  - Keep `key="active"` mounted across active pill states and `key="notch"` across idle/active notch. Content that changes inside a mounted layer (glyph, clock/Away, extra buttons, round dots, pause/play) crossfades or slides; it never pops.
  - Snap the notch progress bar width to even pixels so it stays centered.
  - Popover open uses CSS `@starting-style` (`260ms` transform, `210ms` opacity), and popover tooltips/toasts stay clipped inside the popover HUD.

## Session finish

When a focus session of 5 minutes or more ends, the pill opens for 4.2 seconds and sums it up: a happy hop, the finished round's dot filling in, and one line such as "52m focused  44m deep". It then becomes the break timer, or goes back to idle.

- **Source.** `stop_and_commit` in `engine/timer.rs` returns `TimerSideEffect::SessionFinished`, sent as `locus:session-finished`. `start_focus` drops it, because going straight into another session leaves no moment to show it. The numbers are decided in Rust (`session_finish`); "longest today" needs at least a minute more than any other session that day.
- **Display.** `useSessionFinish.ts` holds it and picks the wording (`finishSummary`): the cycle total after the last round, else "longest today", else deep time. If less than half the session was deep, only the focused time is shown; never show a low score. Any phase other than break or idle ends it early.
- **Layout.** The finish takes over the `active` layer: no clock and no buttons. The pill's width comes from the text's measured size, and the dots are left out if the line would pass 320 px.
- **Notch mode.** The pill opens without being hovered, so `setPillHitWidth(width, heldOpen)` tells the hit test it isn't collapsed; otherwise clicks would pass through.
- **Round dots.** The current round's dot stays dim on the pill until its session ends.
- **Preview.** `__locus.finish({ longestToday: true })` in the browser console plays it.

## How a session felt

After a focus session of 5 minutes or more, the popover asks "How did that feel?": Locked in (3), Okay (2) or Scattered (1), saved as `sessions.subjective_feel`. The phone asks the same about sessions it ran itself. It is asked only there, never on the pill.

- **How long it stays.** Until it is answered, the break ends or the next focus session starts. With no break it stays 5 minutes (`FEEL_PROMPT_IDLE_SEC`, in `timer.rs` and `useLocusStore.ts`).
- **Never scored.** The answer doesn't change quality, which is measured only. A session without app tracking gets a fixed value for the fifth of its score the answer once had, so new scores stay comparable with saved ones.
- **Where it shows.** Two Patterns cards: time of day, and app switching when scattered against locked in. They need 10 answers, 3 in each group and a clear difference. `feel_insights` in `insights.rs` and `feelInsights` in the phone's `insights.ts` must stay the same.

## Saving a thought

The pill turns into a one-line box that saves to Backlog, without opening the popover or touching the timer. It opens from the pencil shown on hover, "Save a thought" in the right-click menu, or `Ctrl+Alt+N`.

- **Keyboard focus.** The pill window is `WS_EX_NOACTIVATE` and never takes focus otherwise. All three ways go through `open_capture_impl`, which focuses the pill and then sends `locus:capture-open`; the page never opens the box by itself. `close_capture` hands focus back to the window in `PREVIOUS_FOREGROUND`, but only if the pill still has it. That window is remembered when the cursor reaches the pill, because a click may already put the pill in front.
- **Keys.** Enter saves and closes, Shift+Enter saves and stays open, Esc or the shortcut closes. Clicking another window closes it too. Closing always keeps the unfinished text for next time. Tab does nothing, and the hidden buttons are `inert`: they once took Tab, and Enter then paused the session.
- **A failed save** keeps the text and shows "Not saved" where the clock was, until the text changes or a save works.
- **Layout.** Like the finish, it takes over the `active` layer and holds the pill open (`takenOver` in `PillApp.tsx`). The clock stays, dimmed. A session finish that is still running waits until the box closes.
- **Shortcut hint.** "Ctrl+Alt+N works too" follows the first three saves, and never shows again once the shortcut has been used (`locus:capture-hint` in localStorage).
- **Plain text only.** Dates in the text are deliberately not parsed.
- **Bot.** Its eyes follow the text (`watch` on `ActiveBot`).
- **Preview.** `__locus.capture()` in the browser console opens it.

## Being away

Focus pauses as Away after the idle threshold, or on unlock or wake after 2 minutes or more. The popover, and the phone for a session here, then ask one thing: "Leave it out" (`resume`) or "Count it" (`count_offline`). Both carry on with the session. Stopping and discarding are the normal buttons afterwards, so don't add them back to the prompt.

- **On the pill.** Away never stays a notch: the pill opens by itself and stays open (`heldOpen` in `PillApp.tsx`) until it is answered.
- **The time shown** is `away_total_sec`, worked out live, and is exactly what "Count it" adds. The phone counts on from the number it was sent.
- **Counting** more than the round had left makes the rest overtime (`count_as_focus`), and the next `tick` ends the round.
- **Leaving out** idle time takes it from overtime first. Someone who left before the round was over gets the rest of the round back.
- `keep_pre_lock` and `discard` remain in `resolve_away` only for phones that haven't been updated.

## Sessions led from the phone

The paired phone starts and controls sessions here (`handle_remote_timer_command` in `sync/server.rs`), often with nobody at the computer. `TimerEngine::phone_led` is true from the phone's last command until the next keyboard or mouse input. While it is:

- an idle or self-locked computer isn't treated as Away;
- the window left open isn't recorded as activity;
- a running timer keeps Windows from going to sleep (`power::keep_awake`); the screen can still turn off.

Sleep the user causes, such as closing the lid, still pauses the session. `tick` needs the real idle time on every call, because `phone_led` depends on it.

## Phone pickups

The phone counts how often it was picked up during focus and reports a running total with `phone_foreground` (`pickupCount`). `ingest_remote_pickups` in `engine/timer.rs` keeps the highest number, and it is saved as `sessions.pickup_count`. Null means it wasn't measured, which isn't the same as 0.

- Pickups are shown (Daily's timeline tooltip and session rows), never scored: they don't change quality or deep time.
- A desktop drops the connection over a message type it doesn't know but ignores an unknown field, so extend existing messages.
- A synced row without a count must not erase a stored one.

## Pill bot

The pill shows a bot from [`bot-avatars`](https://libraries.dev/bots) (MIT, no dependencies, draws on a 2D canvas). It is pinned to exactly `0.2.2` in `package.json`, because `PillBot.tsx` relies on lower-level exports whose behaviour could change between versions. Check the bot still looks and moves right before bumping it.

- **Where it shows.** `IdleBot` sits in the idle orb (21 px × `pillScale`) and the idle hover bar (16 px). `ActiveBot` sits in the active pill's glyph slot (17 px) and replaced the old progress ring and phase glyphs. The collapsed notch has no bot.
- **How it's drawn.** `PillBot.tsx` does not use the `<BotAvatar>` component. It runs the library's `BotAvatarSim` and calls `drawBotAvatarFrame` itself, so it can change the pose before every frame. The canvas is larger than the bot, with negative margins, so the body stays centred in its `box` while it moves. The library stacks 17 fills per body, which destroys edge antialiasing at pill size, so each frame is drawn 8× larger (4× on high-density screens, `supersampleFor`) and scaled down by halves, never in one step (WebView2 can skip pixels there, though the browser preview doesn't). Keep the visible canvas a whole number of device pixels, on whole-pixel positions (`canvasLayout`, `box`), or the bot turns soft.
- **The look.** A `circle` body in `crisp` shading, pearl `#DCE2F2` (the app icon's ring), `saturation` 1 so colours stay as given, and `theme: "dark"`. The pill window never applies the light theme, so don't let the library fall back to the OS colour scheme. Pearl is a deliberate exception to "colour carries meaning". The only meaningful colour on the bot is red for distraction.
- **Moods.** Each mood is a `Motion` record: `state`, `speed`, `lift`, `jumpEvery`, `jumpHeight`, `turn`, `gaze` and `glare`. `useBotMood.ts` maps the timer to a mood, and holds the timings, because the bot unmounts whenever the pill is a notch:

  | Phase | Mood | What it does |
  | --- | --- | --- |
  | Idle | `IDLE` | Looks around; a small hop and flip about every 12 s |
  | Focus, Flow: first 6 s, and after a pause | `working` | Library `working` state at speed 0.75, hops scaled to a bob |
  | Focus, Flow: the rest | `settled` | Breathes, blinks, small looks around; no hops, so it doesn't pull the eye |
  | Overtime | `hurrying` | Same as working, speed 0.95 |
  | Break | `resting` | Library `sleeping` state |
  | Paused, Away, Break done | `waiting` | Idle look-around, no hops |
  | Distracting app in front (focus) | `ANGRY` | Red, narrowed eyes, head down and a fixed stare, puffed up, one shake as it starts |

- **Reactions.** One-off `BotCue`s play over the mood (`applyCue`): a nod when focus starts (not on resume), a stretch upwards with wide eyes when the last minute begins (not in Flow or while distracted), two hops with laughing eyes for the [session finish](#session-finish), a squash and one hop when a [thought](#saving-a-thought) is saved, and a stretch and hop when a break ends. A bot that mounts more than 600 ms later skips the cue. Don't make any of them repeat.
- **Eyes.** `FACE_SCALE` draws the face 1.28× the library's size. At this size only the eyes' position and height read, so poses move both the head and the eyes the same way.

- **Things to know when tuning.**
  - The library's `working` hops have a fixed height (18 body units, and 26 on every third hop, which also spins). `jumpHeight` doesn't affect them. `lift` scales the vertical travel, and `WORKING_SETTLE` (6 units, weighted by the working blend `pose.w[1]`) moves the bob back down so its *average* position matches the resting position. If you change the working `lift` or `speed`, re-measure that offset: sample the silhouette's vertical centre over a few seconds and compare it with the paused state.
  - Keep `jumpHeight` around 14 so idle flips aren't clipped by the 26 px orb or the 28 px bar (`.pill-island` has `overflow: hidden`).
  - Theme tokens are oklch, which the library can't parse. `tokenHex()` converts them to hex through a canvas and caches the result.
  - Colour changes are eased over 220 ms by `useTweenedColor`. Mood changes are the simulator's own cross-animation, because one bot stays mounted through the whole active session. Never key or remount it per phase.
  - The library has no angry face and no eyebrows. Negative `laugh` is clamped, so it does nothing. The glare comes only from the lids (`blinkL`/`blinkR`), the head pose, the shakes and the colour.
  - Wear (hats, glasses and so on) appears instantly when the prop changes; the library has no transition for it. We tried a party hat for Break done and dropped it.
  - Reduced motion draws one still pose per mood and runs no animation loop.
  - A click calls `sim.poke()`, a hop and full turn. The eyes and head follow the cursor while it is within about three head widths, but not while the bot is angry.
- **Library props we don't use but could.** 18 body `type`s; `face: "mouth"`; `shading` `plastic`/`fabric`/`smooth`/`flat`, with `light`, `shadow`, `highlight`, `rim`, `spread`, `depth` and `roundness`; `brightness`; wear (`hat`, `glasses`, `headphones`, `bowTie`, `accessoryColor`); `whirl`; and the full jump shape (`jumpTime`, `jumpSquash*`, `jumpSpin`, `jumpLean` and others). The full list is in `node_modules/bot-avatars/dist/index.d.ts`. With our own renderer, these map to `BotAvatarDrawConfig` fields, or to `sim.setJump()` and `sim.setTurn()`.

## Week recap

"Play the week" in the Weekly view plays the week over the whole dashboard window, in about 16 seconds. Each day with focus pushes a ring out from Loco, night turns to dawn, and the last frame stays as a poster that "Save picture" writes to Downloads.

- **One function of time.** `drawStory(ctx, story, t)` in `story.ts` draws any moment on a canvas, words included. The player, skipping, reduced motion (which shows only the last frame) and the saved picture all use it, so keep state out of it.
- **Only good news.** It mentions the best day, more focus than the week before, and deep time if it was at least half. A smaller or scattered week isn't pointed out. A day without focus is a "Day off", and the current week stops at today.
- **Scenery.** `landscape.ts` and `loco.ts` started as copies of the README demo's (`scripts/demo/`) and are separate on purpose. Their hex colours are an illustration's palette, an exception to the token rule. bot-avatars clears the canvas under the bot, so `drawLoco` draws on its own and copies it over.
- **Desktop only** so far.

## Website

`site/` runs the real pill, panel and dashboard pages in iframes on the preview's fake backend, under the README demo's sky. It is static and uses relative paths, so it can be hosted in any folder. Every push to `main` builds it and deploys it to GitHub Pages at `https://locus-timer.github.io/locus/` (`pages.yml`).

- **Run and build.** `node node_modules/vite/bin/vite.js --config site/vite.config.ts` serves it on port 1421. Add `build` after `vite.js` to write `site/dist`. Judge speed only on the build: the dev server sends hundreds of small files.
- **Charts.** The site swaps recharts for `site/app/charts.jsx`, a small copy of the parts the dashboard uses, because mounting recharts froze the page. A new recharts import in the dashboard has to be added there or the site's build fails, and a new prop on an existing chart is ignored without a word. The desktop app keeps recharts.
- **Loading.** The pages load one after another (pill, panel, dashboard), and the next sky is painted ahead so that its wave only copies pixels. Keep heavy work out of the leap, the wave and scrolling.

## App icon

Loco, the bot, coming up like the sun against a night sky. `scripts/app-icons.mjs` draws every file for both apps, so change the drawing there and run it again; never edit the PNGs.

- **Small sizes.** At 40 px and below Loco is taller with bigger eyes, and more so at 20 px and below. The `.ico` holds both. Tauri's default window icon is the largest picture in the `.ico`, so the tray and the dashboard window use `SMALL_ICON` (`lib.rs`) instead.
- **Android.** The sky and Loco are separate layers, plus a one-colour version for themed icons. That one is Loco's whole round face (`FACE` in the script, the same path as `ic_stat_bot_awake.xml`), because Nothing's launcher shrinks and centres whatever shape it gets, and the rising Loco looks too low there. Run `npx expo prebuild -p android` in `mobile/` afterwards.
- **Status bar.** `ic_stat_locus.xml` is the same dome, for every notification but the timer, which shows the whole bot.

## Platform notes

- **Windows only.** The Win32 code in `platform/windows/` sits behind `cfg(windows)`.
- **Window sizes.** Each Tauri window is transparent and larger than its visible content:
  - pill: 340×84 (`TOP_MARGIN_LOGICAL = 0`, `PILL_TOP_GUTTER_LOGICAL = 14`, so the collapsed notch sits flush at the top bezel while the expanded pill sits cleanly below)
  - popover: 448×592 on a screen with at least 1032 logical px of usable height (the 27" 1080p monitor it was designed on). On shorter screens `position_popover_window` shrinks the window and zooms the webview by the same factor (`popover_zoom_for`, floor 0.6, never above 1), so the popover keeps the same share of the screen and the page still lays out at 448×592 CSS px. A taller dragged panel adds its extra height to the window (`popover_layout` in `overlay.rs` works out the tallest that fits below the pill). While dragging, the window opens to that tallest size so the panel can follow the pointer, then shrinks back on release. The user's own scale multiplies the screen zoom (`popover_zoom_range`, floor 0.6). The window is always wide enough for the largest scale and clipped to the panel's width with a window region (`clip_window_sides`), because moving its left edge makes the panel flash sideways. A window with a region gets the classic title bar painted on it when it opens, so `suppress_popover_title_bar` swallows those messages. So `innerWidth` is not the visible width: menus and tooltips get their limits from `CollisionBoundaryContext`. During a corner drag the page scales the panel with the CSS `scale` property, and on release `set_popover_scale` moves it into the webview zoom; `usePopoverScale` tracks `devicePixelRatio` so the handover isn't visible. The page keeps the top gutter the same size on screen at any user scale.
- **Pill input.** Rust hit-tests the cursor for the pill (`pill_cursor_hit_state` in `overlay.rs`) using `hit_width_logical`, `pill_scale`, `notch_scale`, and notch collapsed/expanded state. When the pill's visible width changes, the frontend must call `api.setPillHitWidth`.
- **Pill sharpness.** Everything in the pill sits on whole device pixels, on every frame of a morph and not only at rest: WebView2 can keep text it first drew on half a pixel mid-morph, and it then stays blurred. So size centred things with `evenPx`, other lengths with `wholePx`, and snap every position in `applyDom`. Text gets its line height and top from `useCentredLine`, never from `items-center`, which leaves it up to 2 px off the bot. The clock's font size comes from its digits' height, an even number of device pixels at every pill size, because an odd height can't be centred in the even bar. A smaller character beside the digits, like the "m", goes in an inner span with `leading-[0]`, or it makes the row taller. Playwright's `deviceScaleFactor` rounds fonts differently from real scaling; test with `--force-device-scale-factor`.
- **Deadline dot.** One dot sits on the pill's lower-right curve in every shape, placed by `applyDom` from the corner radius. Hovering the pill names the task in the tooltip.
- **Pill buttons.** Use `PillButton`, with solid icons in the same white. A start button is always `bg-primary`. A press that misses a button opens the popover, so click areas fill the pill's height and meet without gaps or overlaps, even where the circles overlap. Round dots are sized in whole device pixels, or they come out uneven.
- **Window chrome.** `commands/windows.rs` sets the dashboard background to `Color(18, 18, 21)` so it doesn't flash white on open, and explicitly attaches `SMALL_ICON`.

## Git

- Commit small adjustments directly on `main`; only create a branch when asked.
- Don't commit `.claude/`, `dist/`, `src-tauri/target/` or `*.db` files.
