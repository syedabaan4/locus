This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npm test                    # the store and lock screen states, in node (see Tests)
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint, typecheck and `npm test` before declaring any task done. If you touched the Kotlin code, also run `gradlew :locus-native:testDebugUnitTest` in `android/`.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## What this app is for

**The computer is where you focus. The phone keeps you in the session when you're not at the keyboard.** It's a companion, not a copy of the desktop app. Its jobs, in order:

1. **See and control the session**: glance at the timer, pause, stop or start a break, mostly from the notification.
2. **Catch things**: save a thought, plan tasks away from the desk.
3. **Not be the distraction**: count distracting phone apps against focus on the computer. Only a phone app can do this.

Looking back at the data matters too: the phone keeps the desktop's deeper analysis, not just a summary. It also has to work without a computer, for focus elsewhere, but as the fallback.

Ask of any new feature: does it help away from the keyboard? If not, it belongs on the desktop. There is one session across both devices (see One session below).

## Locus specifics

The look follows the desktop app in the repo root (see `../AGENTS.md` for its UI conventions: colour only for meaning, no glows, gradients, pulsing dots or decorative icons, sentence-case copy). Unlike the desktop note, mobile supports system, dark, and light themes (dark by default).

- **UI stack.** [React Native Reusables](https://reactnativereusables.com) (the shadcn port, built on `@rn-primitives`) styled with [Uniwind](https://uniwind.dev) (Tailwind v4). Add components from the Uniwind registry, `https://reactnativereusables.com/r/uniwind/<name>.json`, then move them into `src/components/ui/` and fix imports to `@/`.
- **Tokens & themes.** `global.css` defines the dark and light oklch tokens under `@layer theme { :root { @variant dark { ... } @variant light { ... } } }` (`focus`, `break`, `overtime`, `distract`, …) — both variants must define the exact same variable set for Uniwind. `src/theme.ts` provides `DARK_COLORS`, `LIGHT_COLORS`, `useThemeColors()`, and `useResolvedTheme()` for props that cannot take a `className` (placeholder colours, SVG fills, native UI). Keep the two in step.
- **Shared pieces.** `src/components/locus/` (Screen, Sheet, StatGrid, List, Toaster, TabBar, RollingDigits, …). Bottom sheets stand in for the desktop's menus and dialogs; deletes show an Undo toast, never a confirm dialog.
- **Routes.** `src/app/_layout.tsx` (startup, theme, toaster) and `src/app/(tabs)/` (Focus, Tasks, Insights, Settings), plus `app-rules.tsx`, `reminders.tsx` and `timer-privacy.tsx` in `src/app/`, pushed from Settings. Screens live in `src/screens/`.
- **Settings.** The main page holds only what is about the phone: the computer, phone distractions, notifications and the app itself. Rarely changed settings go in a sub-page. Gentle overtime and the reminder defaults sync with the computer (`SHARED_SETTING_KEYS`); app tracking and privacy mode are per device. "Count phone distractions" switches both the synced setting, for sessions on the computer, and app tracking, for sessions on the phone.
- **Adding tasks.** `TaskComposer` shows its chips only while the box is in use, and the keyboard stays open after Add. Tasks have no time estimates: they were removed from both apps on purpose. The unused `estimated_sec` column stays in both databases, because old migrations are never edited.
- **Renaming, and the Done list.** "Rename" in a task's actions opens `RenameSheet`. Done is always latest first and grouped by day: `groupDoneByDay` in `src/format.ts` matches the desktop's in `deadlines.ts`, so change them together. Tasks can't be dragged on the phone yet, because a long press selects them.
- **Selecting tasks.** The button in the Tasks header or a long press starts it, and the actions sit above the tab bar (`footer` on `Screen`). Round boxes complete a task, square ones select it, as on the desktop. An action takes one Undo for the whole batch. Switching lists, leaving the tab or Back ends it.
- **Insights.** `src/db/insights.ts` ports the desktop's `analytics.rs` and `insights.rs`, so the same data gives the same numbers on both. Change them together.
- **Rounds.** The computer sends its timer state while idle too. Between rounds `followIdleCycle` in `useLocusStore.ts` takes over its preset, round and cycle, so both apps show and start the same round. A cycle begun on the phone is kept.
- **Phone pickups.** `PickupCounter.kt` reads unlocks from Android's usage events and `src/lib/phone-use.ts` decides which fall in focus. A pickup is an unlock after which another app stays in front for 5 seconds, or none is opened. Waking the lock screen and unlocking only to use Locus don't count. Numbers always come from the events, never from ticks, because JS pauses in the background. For a session on the computer, the stretches of focus come from the computer (`focusRuns` on the timer state), since the phone may have missed pauses while it was closed or disconnected. On Focus, `PhoneUseLine` says how long the phone has been left alone and draws the session so far as one line that breaks at each use. Keep it a line, not a card or a grid of stats.
- **Timer notification.** On Android 16 and up `CycleBar.kt` draws the cycle as one segment per round and break. The service moves it once a minute, only while the screen is on. Flow has no end, so it has no bar, but it does get the status bar timer. Android turns the status bar timer off without a word if a notification breaks its rules; they're listed where it is requested. The bot is the status bar icon and marks the place on the bar (`BotMood.kt`): awake in focus, asleep on a break, red while a distracting app is open. JS picks the mood in `pushTimerNotification`. Status bar icons only keep their shape, so the eyes are holes; the colour pictures come from `scripts/bot-icons.mjs`, with darker ones for the light theme.
- **Lock screen timer.** The user sees and controls the timer without unlocking. Things to know:
  - **By default** it is the same live notification, on a channel of its own (`CHANNEL_LOCKED`) with normal importance and no sound: Android can hide quiet channels like the usual one on the lock screen. It has to stay promoted and ongoing, "Break over" included, or Android shows it closed, without its buttons. A card with custom views was tried and dropped, because it always started closed on the phone.
  - **Full-screen view**, an option in Settings, off by default: `LockScreenView.kt` opens `LockTimerActivity`. It stays on and dims only while charging; unplugged, the screen goes off after 10 seconds, like the lock screen (`DeskPolicy.kt` holds the rules). Swiping up, the handle and Back all show the normal lock screen. Don't ask Android to unlock from the view: it lays its fingerprint circle over the timer. `LockLoco.kt` draws the bot from the same shapes as `src/lib/bot.ts`; change them together.
  - **No state may get stuck.** JS sleeps while the phone is locked, so each `LockState` carries what follows it (`next`) and when it leaves (`expiresAtMs`). `src/lib/lock-state.ts` builds it and has to foresee what `tick` will do. Native code always draws `state.at(now)`, and `PhaseAlarm` wakes the phone at the next change. "Break over" leaves after 30 minutes, and so does a session whose computer can't be reached. Every other state has a button.
  - **Buttons** come only from the lock state, in every look. `TimerActions.kt` runs them one at a time as the `TimerAction` task, which calls `runTimerAction` in the store. It ignores a button that no longer fits the timer.
- **Closed by Android.** JS sleeps while the phone is locked, so it can't save as it goes. A checkpoint says whether time was being counted and since when. After a restart `reopenSession` asks `AppExit.kt` when Locus was closed or the phone turned off, counts up to that moment, past any round or break that ended on the way, and pauses there. If nobody knows, it goes back to the checkpoint; never make up time. Sessions that have ended but aren't in the database yet are in the checkpoint too (`unsaved`).
- **Tests.** `npm test` runs the real store in node with a fake clock, phone and computer (`test/support/`), including random use that looks for stuck states and lost sessions. `FUZZ_SEED=12 npm test` repeats one run and `FUZZ_SEEDS=1-1000 npm test` does more. The Kotlin tests read examples made by the app's own code: after changing `lock-state.ts`, run `npm run test:fixtures`.
- **Focus screen bot.** `phone-bot.tsx` stands on the current round's bar, at the point the round has reached (`BotOnBars`), as it does in the notification. Flow has no bars, so there it sits at the end of the task row. No line separates the timer from what follows; that one was removed on purpose. The bot is attentive in focus, asleep on a break and looks around more otherwise. Once each, it winks when Locus opens, glares red instead if a distracting app was open in the last 15 seconds (`recent-distraction.ts`), and hops when a session's summary shows.
  - Movement comes from `bot-avatars`, pinned to the desktop's version. `src/lib/bot.ts` draws it with `react-native-svg` and holds the reactions; the hop is copied from the desktop's `PillBot.tsx`, so change both. The library's own React Native version needs Skia, which adds 15 MB.
  - It is redrawn only when something has visibly moved, checked 15 times a second while calm, and stops on other tabs and in the background. Keep it that way: drawing every frame took about a full processor core.
- **Welcome screens.** `src/components/welcome/`, shown once over the whole app (`Welcome` in `_layout.tsx`): the first time it opens, and after the update that brought them on phones that already had Locus. The idea: only big words, and Loco is the full stop of every sentence, then whatever the step needs (a switch, a pen, a finder, a slider's thumb). Keep it to that; no cards, pictures or progress dots.
  - The step is kept in `sync_meta` under `welcome_step` ("done" at the end), on this phone only, so it carries on where it was if Android closes the app. A phone without a saved step starts at the first, however long it has been used. If a session is still open at launch, the screens wait until the app comes to the front with nothing running (`onAppForeground`). Add new steps at the end of `STEPS`, since the saved number is a place in that list.
  - There is one Loco (`loco.tsx`), above the steps. The UI thread moves him; JS draws his face and size. A step gets `loco`, waits for his moves in a `useScript` script, and calls `next()`. The script stops when the step goes.
  - `Sentence` leaves room for him and says where he stands (`endings()`). Under a question mark he is the dot: he stands on the line at his full stop's size, and the hook, Geist's own outline, is as wide as he is and raised over him. When he leaves, it settles into the font's own mark. A question mark has to end the longest line, or the hook runs into the line above.
  - Steps with nothing to ask are skipped (`applies` in `welcome.tsx`): exact alarms unless notifications are on and it's off, and the session length if a computer is paired, since the phone then takes the computer's usual cadence, or if the phone's own usual one is a custom cadence. Steps that are already done show it and offer Continue: notifications, usage access and a paired computer. The length picked here is saved without a new timestamp (`setDefaultPreset`), so pairing later doesn't change the computer's.
  - At the end the chosen number shrinks into the Focus clock and Loco jumps onto the real bot's place (`landing.ts`). Focus reports both through `useLandingPlace`, so keep those calls when moving the clock or the bot. The real bot isn't drawn until he has landed.
  - To see it again, clear the data of the side-by-side dev copy: `adb shell pm clear app.locus.android.dev`. Never do that to the real app.
- **Saving a thought.** The pencil in the Focus header opens `ThoughtSheet`, the phone's version of the desktop pill's box. It saves to Backlog, never touches the timer, and keeps unfinished text when closed. Dates in the text are deliberately not parsed.
- **Session finish.** When a focus session of 5 minutes or more ends, the task row on Focus gives way to one line such as "52m focused  44m deep" for 6 seconds. The rules and wording live in `src/lib/session-finish.ts` and match the desktop's `session_finish` (`timer.rs`) and `finishSummary`; change them together. The 6 seconds only run while the screen is in view, since rounds often end with the phone locked. Sessions mirrored from the computer don't show one.
- **How a session felt.** After a session this phone ran itself, Focus asks "How did that session feel?" until it is answered, the break ends or the next session starts (5 minutes with no break). Sessions on the computer are asked about there. The answer never changes quality. It feeds two Patterns cards (`feelInsights`), which must match the desktop's `feel_insights`.
- **Being away.** When the computer pauses a session as Away, Focus asks whether to "Leave it out" or "Count it", in the popover's words. The rules are the desktop's (`../AGENTS.md`). `awaySinceMs` turns the time it was sent into a start, so the prompt and notification keep counting.
- **Staying connected.** With a paired computer, Locus keeps running in the background ("Stay connected in background", on by default, this phone only). `FocusTimerService` is the one foreground service: it shows the timer, or else a quiet "Connected to …" notice. Things to know:
  - The connection lives in JS (`src/sync/client.ts`), and React Native pauses JS timers without a screen. So `FocusTimerService` decides when to check (Wi-Fi changes, screen on, every minute, or backing off to 5 minutes while the computer is away) and `BackgroundConnection.kt` runs the `KeepConnected` task in `src/background.ts`. Never rely on `setTimeout` or `setInterval` for background work outside that task.
  - The computer listens on IPv4 only. React Native's `WebSocket` crashes the whole app on a URL it can't parse, such as a bare IPv6 address, so every host goes through `isUsableHost` first.
  - `index.ts` is the entry point so the task is registered even when no screen opens, as after a phone restart. The task calls the store's `init()` itself.
  - Android refuses to start a foreground service from the background. Send commands through `FocusTimerService.deliver`, which hands them to the running service.
  - Don't switch to React Native's `HeadlessJsTaskService`: it holds a wake lock for as long as it lives.
- **One session.** Start on the phone runs on the computer when it's connected (`startOnComputer`), and on the phone otherwise (`startFocusHere`). Both are in `useLocusStore.ts`. Don't bring back separate timers or a screen that asks which one to keep.
  - No answer within 3 seconds, or a lost connection, starts it on the phone, counted from when Start was pressed.
  - A session started on the phone less than 15 seconds before the computer connects moves over. After that it stays on the phone until it ends.
  - If both are running, the computer's focus wins and the phone's time is saved (`handOverToComputer`). A computer that's paused, away or on a break doesn't interrupt the phone; it shows up once the phone's session ends.
  - A start passes the phone's cycle and round, so the next round keeps its number.
- **Sync wording.** `src/sync/copy.ts` holds the phone's sync status lines and turns raw sync errors into plain ones. The phone calls the PC "your computer" (or its name), and the synced setting is "Count phone distractions". The desktop Sync settings and popover use the same words, so change both together.
- **Fonts.** Geist and Geist Mono are embedded by the `expo-font` plugin (families `Geist` and `GeistMono`, so `fontWeight` works). Changing them needs a native rebuild.
- **Gotchas.**
  - `<Icon fill="currentColor">` is resolved to the icon's colour in `src/components/ui/icon.tsx`. Don't pass `fill` otherwise; lucide's default is `none`.
  - On Android, changing a view's background colour after mount can drop its `borderRadius` (seen on the tab highlight). Mount a separate rounded view instead of toggling the colour.

## Dev loop on a USB-connected Android phone

The phone runs a development build (package `app.locus.android`). JS changes reload over Metro; only native changes need a rebuild.

```powershell
npm start                                   # Metro: expo start --dev-client
adb reverse tcp:8081 tcp:8081               # phone reaches Metro over USB
adb shell am start -a android.intent.action.VIEW -d "exp+locus://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081" app.locus.android
adb exec-out screencap -p > shot.png        # screenshot, to check UI changes
```

`adb` is in `%LOCALAPPDATA%\Android\Sdk\platform-tools`.

## Building the Android app locally (Windows)

Rebuild after adding a package with native code, or after changing `app.json` or a config plugin. From `mobile/`, in PowerShell:

```powershell
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
npx expo prebuild --platform android --clean --no-install   # regenerate android/ (never edit it by hand)
npx expo run:android --no-bundler                           # build, install and open on the connected phone
```

**Standalone release build** (embeds the JS, runs without Metro). It's signed with the Locus release key when the signing properties below are set, otherwise with the debug key (see Releases and self-update). Limit it to the phone's CPU type, or it compiles four ABIs and takes over 20 minutes:

```powershell
npx expo run:android --variant release -PreactNativeArchitectures=arm64-v8a
```

If the CLI crashes after `BUILD SUCCESSFUL` (a Node segfault was seen once), install the APK directly: `adb install -r android\app\build\outputs\apk\release\app-release.apk`. To go back to the dev build, run `npx expo run:android`.

**Windows 260-character path limit.** The native C++ builds (React Native codegen, Reanimated, Worklets, Gesture Handler, Screens) write CMake objects whose names embed the full source path. Under `C:\Users\...\locus\mobile` they pass 260 characters, and ninja fails with `Filename longer than 260 characters` or a failed `mkdir`. `plugins/withShortCmakePaths.js` fixes this at prebuild time, on Windows only:

- it moves every module's `.cxx` folder to `%USERPROFILE%\.cxx\locus\<module>`, which removes the long project prefix from each object path;
- it sets `CMAKE_OBJECT_PATH_MAX=250`, so CMake hashes any object path that is still too long. Don't lower it: CMake only hashes when the shortened path fits under the limit, so a lower value can make a build fail;
- the block has to sit before `apply plugin: "expo-root-project"` in `android/build.gradle`. The React Native root plugin evaluates `:app` straight away, and after that Gradle refuses `buildStagingDirectory` ("It is too late to set buildStagingDirectory").

If a native build fails:

1. Read the first `What went wrong` in the Gradle output.
2. If prebuild says `EBUSY ... rmdir android`, stop the Gradle daemon first (`cd android; .\gradlew --stop`).
3. For stale CMake errors, delete `%USERPROFILE%\.cxx\locus` and any `node_modules/**/android/.cxx`, then prebuild and build again.
4. If a new native library still hits the path limit, check that its module appears under `%USERPROFILE%\.cxx\locus`. Don't move the project or map a `subst` drive: Gradle resolves real paths and autolinking breaks at a drive root.

## Releases and self-update

The Android app updates itself from GitHub Releases, like the desktop app.

- **Publishing.** `.github/workflows/release.yml` builds the APK (arm64) next to the Windows installer on every `v*` tag and attaches `Locus_<version>_android_arm64.apk` and `latest-android.json` (version, versionCode, URL, SHA-256) to the same draft release. The app reads `releases/latest/download/latest-android.json`, so nothing reaches phones until the draft is published.
- **Versions move together.** `version` in `mobile/app.json` must equal `version` in `src-tauri/tauri.conf.json`; the release job fails otherwise. `plugins/withReleaseSigning.js` derives `versionCode` from it (`major*10000 + minor*100 + patch`), so keep minor and patch under 100.
- **Signing.** Android installs an update only if it's signed with the same key as the installed app. Release builds use the Locus release key from Gradle properties or environment variables: `LOCUS_UPLOAD_STORE_FILE`, `LOCUS_UPLOAD_STORE_PASSWORD`, `LOCUS_UPLOAD_KEY_ALIAS`, `LOCUS_UPLOAD_KEY_PASSWORD`. Locally they go in `%USERPROFILE%\.gradle\gradle.properties`; in CI they come from the secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Without them a release build falls back to the debug key with a Gradle warning, and that APK can't update a release install. Never commit the keystore (`*.jks` is ignored) and keep a backup: without it, no existing install can be updated.
- **In the app.** `src/update/useUpdateStore.ts` checks on launch and on resume (at most every 12 hours) when "Check for updates on launch" is on, and on demand from Settings. `AppUpdater.kt` downloads the APK, checks its SHA-256, package name, version code and signing certificate, then opens the system installer through a `PackageInstaller` session. The first update asks the user to allow Locus to install apps.
- **Testing an update locally.** Build the app with `EXPO_PUBLIC_LOCUS_UPDATE_URL=http://localhost:8099/latest-android.json` (only such a build accepts plain HTTP), run `adb reverse tcp:8099 tcp:8099`, and serve a higher-version APK plus a matching `latest-android.json` from a local folder.

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md
