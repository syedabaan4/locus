# Security policy

## Supported versions

Locus is in active development. Security fixes target the latest release on `main`.

## Data and privacy model

Locus saves session history, tasks, rules, and settings locally in a SQLite database at `%LOCALAPPDATA%\Locus\locus.db`. The app sends no telemetry or analytics. The only optional outbound request is checking GitHub Releases for signed app updates (verified with Minisign), which can be turned off in Settings.

Active window tracking runs locally through Win32 APIs when enabled. Turning on Privacy mode in Settings saves only executable names and categories and does not store window or tab titles. You can also turn off active app tracking completely in Settings.

## Reporting a vulnerability

Do not open a public issue for security bugs. Report them privately through GitHub Security Advisories at https://github.com/locus-timer/locus/security/advisories/new.

Include steps to reproduce the issue, the Locus and Windows versions you tested on, and any relevant logs. I will respond within a few days and coordinate a fix before public disclosure.
