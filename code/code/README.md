# Dexerion V1 — standalone Chromium desktop browser (Windows)

Real, functional browser built from scratch on embedded Chromium (Electron).
Owns its windows, tabs (`WebContentsView` per tab), profile, and extension
engine. No external Chrome/Edge involved.

## Run and verify a source checkout

Run these commands **from `code/build`**, not the application source
directory:

```sh
npm ci
npm test
npm start
```

With a desktop display, `npm run test:smoke` opens actual browser windows
with disposable test profiles. It checks the S1.0.0 label in Settings → About,
the web sandbox and Dexi's local task and timer controls. Do not disable
Chromium's sandbox to get a passing run.

Use the repository root README and `docs/S1_RELEASE.md` for platform support
and branded installer details. A development package is not a public release.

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

- `ARCHITECTURE.md` — tech evaluation + module map + future-AI hook point
- `EXTENSIONS.md` — extension support, Web Store flow, honest limitations
- `TESTLOG.md` — V1 verification record
