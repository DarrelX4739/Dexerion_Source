# Dexerion S1.0.0

Real, functional browser built from scratch on embedded Chromium (Electron).
Owns its windows, tabs (`WebContentsView` per tab), profile, and extension
engine. No external Chrome or Edge browser is required.

See the [S1 release guide](docs/S1_RELEASE.md) for Windows and Linux support,
installer trust, signed updates, upgrade recovery, and known limits.

## Run (dev)

```powershell
cd code/build
npm ci
npm start
```

## Window controls

On Windows and Linux, the top strip uses Dexerion's theme with your desktop's
native window controls. Drag or double-click the strip as you would the system
titlebar. If your desktop hides a caption button, press Alt to reach the
**Window** menu. To switch back to the system titlebar, launch with
`--native-titlebar` (e.g. `dexerion --native-titlebar` on Linux).

## Tab workspaces

Open **Workspaces** in the sidebar to name a workspace or switch to an existing
one. Right-click an ordinary tab and choose **Move to workspace**. Pinned tabs
stay visible in every workspace in that window, and tab search can find tabs
across workspaces. Open the **⋯** next to a named workspace to rename or remove
it. Removing a workspace moves all its tabs and groups to **Main** without
closing anything. Workspaces follow each normal window when restoring your
session; they do not share data with private windows.

## Select several tabs

Ctrl-click to select or deselect tabs, or Shift-click to select a range.
On the keyboard, focus a tab and use Ctrl+Space to toggle it or Shift+Space to
select a range. Use the sidebar's selection actions to bookmark those pages or
choose and confirm a destination workspace. Escape or a normal tab click
clears the selection. Pins and tabs in collapsed groups are not included.

## Split view

Open both tabs once, then right-click the other tab in your current workspace
and choose **Split with current tab**. Click either pane to make it the toolbar
and keyboard target. The toolbar shows which pane is focused; click that button
to return to one pane without closing either tab. Split view is not restored
after a restart and ends when you choose a different tab or workspace.

## Reader view

Press **F9** on an article to enter Reader view, and again to return to the
original page. The reader lets you adjust text size, line spacing, page width
and its own light or dark colors. **System at launch** uses the desktop's
appearance when Dexerion started. These choices are saved separately for each
normal account and do not change the browser's theme.

## Verify the release candidate

From `code/build`, run `npm ci`, `npm test` (offline regressions), and
`npm run verify` (source and renderer checks). The Windows and Linux Beta
desktop jobs run the Electron suite with disposable profiles and mock AI
providers. For packaged updates and release checks, use the separate
[installer and update verification guide](INSTALLER.md). A local desktop
run requires a display and the appropriate OS keyring for credential tests.

## Dexi Tasks and Focus Timer

The sidebar uses the same native tasks and Focus Timer as Dexi. With a
configured provider, a fresh, direct sidebar message can ask for a task or
timer change in ordinary language. Dexi shows the exact proposed action for
confirmation and reports the result from the browser. It does not execute tasks
or timer commands found in pages, files or prior chats. Tasks are stored per
account; the browser Focus Timer is shared and uses per-session settings.

## Package (Windows)

```powershell
npm run dist:win
```

Produces `dist\win-unpacked\Dexerion.exe` and `dist\Dexerion-Setup-1.0.0.exe`
(NSIS installer: Start Menu entry, desktop shortcut, taskbar-pinnable,
per-user install, clean uninstall). Icon + new-tab branding use the supplied
`assets/logo.png` (see `src/main/branding.js` for the reskin point).

## Profile data

`%APPDATA%\Dexerion\` — settings, bookmarks, history, downloads, tabs, focus,
closed tabs, extensions. Restored on launch.

## Library and privacy

Use the Library menu for nested bookmarks, history, the single Reading List,
Recently Closed, or named Saved Sessions. A saved session includes the current
workspace's tabs and shared pins without opening hidden tabs. Private windows
do not enter the ordinary restore, library history, or saved session data.

## Docs

- [S1 release and recovery](docs/S1_RELEASE.md)
- [Auto-update security and release operation](docs/AUTO_UPDATE.md)
- [Extension support and limits](code/code/EXTENSIONS.md)
- [S1 feature decisions and source catalogue](docs/research/s1-overnight/S1_FEATURE_DECISIONS.md)
- [Private security reporting](SECURITY.md)

Copyright (c) 2026 scSpace. All Rights Reserved.

This software and its source code are proprietary. No part of it may be copied,
modified, distributed, sublicensed or used to build other works without prior
written permission from the copyright holder.

Third-party components bundled with this software, remain
under their own licences.
