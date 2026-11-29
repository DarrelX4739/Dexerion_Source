# Dexerion S1

Real, functional browser built from scratch on embedded Chromium (Electron).
Owns its windows, tabs (`WebContentsView` per tab), profile, and extension
engine. No external Chrome/Edge involved.

See the [S1 release guide](docs/S1_RELEASE.md) for supported platforms, upgrades, recovery, and release limits.

## Run (dev)

```powershell
cd code/build
npm ci
npm start
```

## Verify the release candidate

From `code/build`, run `npm test` for the source checks and focused regression
suite. Run `npm run test:smoke` on a desktop with a display to launch real
Electron and check **Settings → About**, sandboxed web content, and Dexi's
local task and Pomodoro controls using disposable profiles. The Linux CI
supplies a virtual display and a test-only keyring.

## Package (Windows)

`npm run dist:win` builds the stock NSIS package for development; it is
not the public S1 branded Setup. Public packaging and signing follow the
[S1 release guide](docs/S1_RELEASE.md). The branded Windows artifact is
`Dexerion-Setup-Branded.exe` and the Linux x64 artifact is
`Dexerion-Setup-Linux-x64.run`. A branch build is not a public release.

## Profile data

`%APPDATA%\Dexerion\` — settings, bookmarks, history, downloads, tabs, focus,
closed tabs, extensions. Restored on launch.

## Modes (focus)

Open `dexerion://modes` (toolbar lock button, or the overflow menu). Create a
**mode**: a name, a site list that either **allows only** those sites or
**blocks** them, and how it runs — either a **timer** (its own on/off switch, and
optionally a duration or “until turned off”) or a **time frame** (a daily from→to
window that repeats on the weekdays you pick, or just today). There is no `.ics`
import and no default mode: nothing is enforced until you create a mode. While a
mode is on, Dexerion enforces it across all tabs and accounts and shows a branded
`dexerion://blocked` page. Everything persists in `focus.json`.

## Docs

- [S1 highlights](docs/S1_HIGHLIGHTS.md) — features, performance and compatibility
- [Architecture](code/code/ARCHITECTURE.md) — tech evaluation + module map + future-AI hook point
- [Extensions](code/code/EXTENSIONS.md) — extension support, Web Store flow, honest limitations
- [Historical test log](code/code/TESTLOG.md) — V1 verification record

Copyright (c) 2026 scSpace. All Rights Reserved.

This software and its source code are proprietary. No part of it may be copied,
modified, distributed, sublicensed or used to build other works without prior
written permission from the copyright holder.

Third-party components bundled with this software, remain
under their own licences.
