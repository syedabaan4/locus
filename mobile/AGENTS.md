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
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Locus specifics

Locus mobile mirrors the desktop app in the repo root (see `../AGENTS.md` for its UI conventions: colour only for meaning, no glows, gradients, pulsing dots or decorative icons, sentence-case copy). Unlike the desktop note, mobile supports system, dark, and light themes (dark by default).

- **UI stack.** [React Native Reusables](https://reactnativereusables.com) (the shadcn port, built on `@rn-primitives`) styled with [Uniwind](https://uniwind.dev) (Tailwind v4). Add components from the Uniwind registry, `https://reactnativereusables.com/r/uniwind/<name>.json`, then move them into `src/components/ui/` and fix imports to `@/`.
- **Tokens & themes.** `global.css` defines the dark and light oklch tokens under `@layer theme { :root { @variant dark { ... } @variant light { ... } } }` (`focus`, `break`, `overtime`, `distract`, …) — both variants must define the exact same variable set for Uniwind. `src/theme.ts` provides `DARK_COLORS`, `LIGHT_COLORS`, `useThemeColors()`, and `useResolvedTheme()` for props that cannot take a `className` (placeholder colours, SVG fills, native UI). Keep the two in step.
- **Shared pieces.** `src/components/locus/` (Screen, Sheet, StatGrid, List, Toaster, TabBar, RollingDigits, …). Bottom sheets stand in for the desktop's menus and dialogs; deletes show an Undo toast, never a confirm dialog.
- **Routes.** `src/app/_layout.tsx` (startup, theme, toaster) and `src/app/(tabs)/` (Focus, Tasks, Insights, Settings)., plus `src/app/app-rules.tsx` pushed from Settings. Screens live in `src/screens/`.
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

**Standalone release build** (embeds the JS, runs without Metro; signed with the debug keystore, so it installs over the dev build and keeps the app's data). Limit it to the phone's CPU type, or it compiles four ABIs and takes over 20 minutes:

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

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md
