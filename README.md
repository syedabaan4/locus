<div align="center">
  <img src="src-tauri/icons/128x128.png" width="84" height="84" alt="Locus app icon" />
  <h1>Locus</h1>
  <p>A local-first focus timer, task list, and analytics app for Windows 11 and Android.</p>
  <p>
    <a href="https://github.com/locus-timer/locus/releases"><img src="https://img.shields.io/github/v/release/locus-timer/locus?style=flat-square&color=18181b&labelColor=27272a" alt="Latest release" /></a>
    <a href="https://github.com/locus-timer/locus/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/locus-timer/locus/ci.yml?style=flat-square&label=CI&labelColor=27272a" alt="CI status" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/locus-timer/locus?style=flat-square&color=18181b&labelColor=27272a" alt="MIT license" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%2011%20%7C%20Android-18181b?style=flat-square&labelColor=27272a" alt="Windows 11 and Android" />
  </p>
</div>

Locus runs as a small notch or pill at the top of your screen, with a drop-down panel for timer controls and tasks plus a separate window for session analytics. All data lives locally in SQLite with no accounts or telemetry. The desktop app is built with Tauri 2, Rust, and React 19.

The Android app keeps you in the session when you're away from the keyboard. Paired with your computer over local Wi-Fi, it shows and controls the same timer, keeps tasks and sessions in sync, and can count distracting phone apps against your focus. Without a computer nearby, it runs the timer itself. It's built with Expo and React Native in [`mobile/`](mobile/).

<p align="center">
  <img src="docs/demo.gif" width="1000" alt="Locus demo: Loco, a small round bot, sits on the horizon as the rising sun, then leaps into the timer at the top of the screen. The sky turns green during focus, red when a cat video comes up, gold in overtime and blue on a break. A thought is saved without stopping the timer, the drop-down panel and the analytics window open, a session started on the phone appears on the computer, and Loco leaps back to the horizon." />
</p>

## What it does

- Top-edge notch or floating pill that stays out of the way, with an optional progress bar during sessions, independent pill and notch size sliders, and drag positioning along the top edge.
- Built-in Pomodoro cadences (25/5, 50/10, 90/20), custom cadences with adjustable round counts, and an open-ended Flow mode.
- Gentle overtime chimes softly and keeps counting past zero. Idle and sleep detection pause the timer and ask whether time away from the keyboard counts.
- Full-screen detection automatically hides or dims the pill when a game or video goes full screen.
- The drop-down panel holds Today, Tasks, and Insights tabs, supports task deadlines with custom-spaced reminders, and uses undoable deletes (`Ctrl+Z`).
- The analytics window breaks down Daily, Weekly, Monthly, and Patterns views, tracks foreground app distractions with custom rules, and exports to JSON or CSV.
- Play the week in the Weekly view: each day adds a ring to the sky around Loco, thicker the more you focused, until the sun is up. The last frame can be saved as a picture.
- On Android: a live timer notification, phone app tracking with its own rules, deadline reminders, and pairing with the desktop by QR code for sync and phone distraction counting.
- Both apps check GitHub Releases for signed updates and install them in place. You can turn this off.

## Install

Download from the [Releases](https://github.com/locus-timer/locus/releases) page:

- **Windows 11 (x64):** `Locus_*_x64-setup.exe`
- **Android 7.0 or newer (64-bit ARM):** `Locus_*_android_arm64.apk`. Open it on your phone and allow your browser or file manager to install apps when Android asks. To pair, choose Pair phone in the desktop app under Settings, then Sync. Then tap Pair in the phone app's Settings and scan the code.

### Windows SmartScreen notice

Release installers are currently unsigned, so Windows Defender SmartScreen will show a "Windows protected your PC" dialog on first run. Select "More info" and then "Run anyway" to install, or build the installer locally from source. Each GitHub Release includes a `SHA256SUMS.txt` file so you can verify the download hash first.

## Keyboard shortcuts

| Scope | Shortcut | Action |
| --- | --- | --- |
| Global | `Ctrl+Alt+S` | Start or pause the timer |
| Global | `Ctrl+Alt+L` | Toggle the popover panel |
| Popover | `Space` | Start or pause focus |
| Popover | `Ctrl+1`, `Ctrl+2`, `Ctrl+3` | Switch between Today, Tasks, and Insights |
| Popover | `Ctrl+,` | Open Settings |
| Popover | `Ctrl+Z` | Undo the last delete or session discard |
| Popover | `Esc` | Close the popover |
| Dashboard | `Ctrl+1` to `Ctrl+5` | Switch between Daily, Weekly, Monthly, Patterns, and Settings |
| Dashboard | `[` / `]` | Move to the previous or next day, week, or month |

## Privacy and local storage

Locus stores everything on your devices, at `%LOCALAPPDATA%\Locus\locus.db` on Windows and in the app's private storage on Android, and sends no analytics, telemetry, or crash reports. The only optional outbound request is checking GitHub Releases for signed app updates, which can be turned off in Settings to run completely offline. Phone and desktop sync runs directly between the two devices over your local Wi-Fi, encrypted, and never goes through a server.

Active window tracking uses local Win32 APIs (Android's usage access on the phone) and runs only during focus sessions. Turning on Privacy mode in Settings saves only executable names and categories and drops window and browser tab titles, or you can turn off app tracking completely. Export your data as JSON or CSV from Settings at any time.

## Build from source

### Prerequisites

- Node.js 22 or newer and `pnpm`
- Rust toolchain via [rustup](https://rustup.rs)
- Visual Studio 2022 Build Tools with the "Desktop development with C++" workload (Windows 11)

### Run locally

```bash
git clone https://github.com/locus-timer/locus.git
cd locus
pnpm install
```

Run the full desktop app on Windows 11:

```bash
pnpm tauri dev
```

To work on the UI without Tauri or Windows, start the browser preview server (which mocks the backend):

```bash
pnpm dev
```

Open `http://localhost:1420/pill.html`, `http://localhost:1420/popover.html`, or `http://localhost:1420/dashboard.html`.

### Build the Windows installer

```bash
pnpm tauri build
```

The build writes the NSIS installer to `src-tauri/target/release/bundle/nsis/`.

### Build the Android app

The Android app lives in `mobile/` and uses npm. With Android Studio installed and a phone connected over USB:

```bash
cd mobile
npm install
npx expo run:android
```

See [`mobile/AGENTS.md`](mobile/AGENTS.md) for the development loop, release builds, signing, and Windows-specific build notes.

### Re-record the demo

The README demo is scripted against the browser preview. With `pnpm dev` running, run:

```bash
node scripts/demo/record.mjs
```

It drives Microsoft Edge headlessly and needs `ffmpeg` on `PATH` (or in the `FFMPEG` environment variable). It writes `docs/demo.gif` and a full-quality `scripts/demo/out/demo.mp4`. Add `--stills` to save one picture per scene instead, or `--every 10` for a quick look at every tenth frame.

The story is in `scripts/demo/film.mjs`. The pill, panel and analytics window are the real pages with sample data. The phone is drawn in `stage.js`, so update it there when the phone app's Focus screen changes.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup and project conventions, and [SECURITY.md](SECURITY.md) for reporting vulnerabilities privately.

## License

Locus is available under the [MIT License](LICENSE).
