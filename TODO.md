# Dexerion TODO

## Release candidate checklist — HOLD

Current app and tooling `70d46ba4baf310747de845b6126f70f0045477c0`, tree `461b2797936e28bba796ca77a4726e3e4bf5712a`. Documentation on this review branch does not build or qualify an installer.

**Owner actions in order**

1. Retain the one-day unsigned QA ZIP privately and compare both hashes below. Keep it out of release and updater channels.
2. Approve the corrected app for signed rebuild and arrange the existing restricted Windows signer, publisher pin and timestamp service. Require a signed-build receipt before any client acceptance.
3. Provide clean authorized Windows 10 and 11 x64 snapshots for both Finish paths and a physical desktop for media and hardware checks.
4. Authorize the independent update signer, private staging capability and exact enrolled baseline and newer signed target. Keep live AI deferred until the isolated test provider is approved.
5. Review all outstanding gates and approve any future release separately.

| Area | Verified | Still open |
| --- | --- | --- |
| Windows | Corrected unsigned x64 Setup and embedded payload verified. Offline results below | Trusted signing, native Windows 10/11 install and relaunch, live signed staging update and recovery |
| Linux | Clean graphical Setup, checked Finish, desktop-entry cold relaunch and 8/8 installed checks passed on hosted Ubuntu x64 | Repeat on any changed shipping package. Physical desktop and hardware media coverage remain separate. |
| Live AI | Not run; offline checks do not count as live acceptance | Approved live-provider setup and installed-browser tool-call acceptance |

### Linux installed-browser checks · 22 December 2026

- [x] [Original 6/8](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50723262972) and [focused reproduction 0/2](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50960492624) retained. The menu reached fully loaded Settings. Both polls looked for fragments after Settings had expanded its links to absolute URLs.
- [x] [Historical app 854d834 verification 8/8](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50961948648) on workflow 39cfc9134bb26354c4e31e8ee09a53223f43bdaa, tree b0bb1559657107001b4a69a60efa53db538d7cd1. Application unchanged. Hosted Ubuntu 22.04 x64 Xvfb, normal sandbox, synthetic profiles. Clean graphical install, checked Finish, full process exit and independent desktop-entry launch restored the local tab and profile sentinel.
- [x] Browser menu → Settings → About matched release and engine labels. Library and Privacy clicks reached all six destinations. No skips or retries.
- [x] Fresh QA package SHA-256 values
  - Wrapper `4045e2c705482211065abbcc9cc0e9e1e5db45fa7dac0fbb4c2473a0239d0ac4`
  - AppImage `762178533c0c2f01a5dcecdb4e492eed087f8e1af8a799a6211ceba31a8b80ba`
  - ASAR `ab426f4cdb28ecf15f062229d788966e9fb1b42e9bae194780368ffa0d16c2db`
- [x] The [selector-only run](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50961297942) passed 7/8. A subsequent Settings choice was dropped at Saved Sessions. The 854d834 pass above waited for the 350 ms duplicate-command window to clear. It does not establish rapid repeated choice behavior.
- [x] Current review candidate `70d46ba4baf310747de845b6126f70f0045477c0`, tree `461b2797936e28bba796ca77a4726e3e4bf5712a`, distinguishes explicit Settings menu choices from duplicate shortcuts. [50962536437](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50962536437) on `5812314df2296976672f465468c45fedc308faaf` passed clean Setup, checked Finish, independent cold launch and all eight installed cases without the cadence wait. No skips or retries. Two same-tick selections were verified in the dispatcher fixture. No exact inter-click timing claimed for this installed run.
  - Wrapper `9635098bddd1e3f306c43caf43fa7538e8dafcf81eb0252a3d21a1546b865f06`
  - AppImage `dafad36970e989f9cf6c304657dadfd7b3ad45ef387c9473814df4d949cea85b`
  - ASAR `ac6b98d5b2cb7afb3d47005cc499027b849401c34a5536ac2465f9d0486ce8e1`
- [ ] Qualify signed Windows and signed staging from the corrected revision. Prior package results remain specific to the original app.
- [ ] Repeat on any changed final package. Verify actual desktop integration, uninstall with profile preservation, hardware playback, capture and PiP separately. Permission fixtures do not exercise hardware.

### Live AI: verify actual tool calls in the installed browser

- [ ] Obtain approval for an isolated, supported test-provider account and model. Provision a fresh credential through the approved private setup; do not paste credentials into chat, source, logs, or artifacts. Use synthetic data and a disposable profile only.
- [ ] From the built-in Dexi sidebar, make ordinary natural-language requests, not exact command templates. Verify that real provider tool calls are dispatched and that the UI and stored result agree before treating the assistant's confirmation as evidence.
- [ ] Create a task with a title, high priority, and a due date/time; verify it appears in Tasks with the correct local time. Use a follow-up request to update it and check there is no duplicate.
- [ ] Start a Focus/Pomodoro session with custom work and break durations, music, and blocked sites. Verify countdown, state and controls in the native UI. Verify the configured blocking activates and clears when the session ends. Use dedicated test domains.
- [ ] Generate a report; check the created report, formatting, and persistence after reopening. Check other advertised tools supported by this build, including History and Settings/theme; verify correct scope and confirmation where required. Record unsupported or untested capabilities separately.
- [ ] Test a provider error and cancellation; confirm truthful status, no unintended or duplicate changes on retry, and no credentials in evidence. Record platform, exact installer, model, masked/sanitized results, and separate pass/fail/not-run counts.

## Windows installer and updater

### 1. Correct Windows download

**Current unsigned QA only.** [Host preflight 50964020895](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50964020895) and [packaging 50964224679](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50964224679) passed on standard hosted Windows Server. No installer was run.

- [Actions artifact 17507807950](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50964224679/artifacts/17507807950) named `qa-package-windows-50964224679`, scheduled expiry `2026-12-23T03:36:00Z`
- Review `33c2dc219b567f60d425af40aaafbf7a06383dce`, tree `72c010cc9ff1ca733addc00d79f9ce856ddf587d`
- ZIP (128,588,604 bytes) SHA-256 `ad64a18be16022a043e3941364212fb872d685caa8f1725dbd1b22973943287e`
- `Dexerion-Setup-Branded.exe` v1.0.0 (128,584,192 bytes) SHA-256 `4c18a5a748e0ac51f34cab709b548c563b5adeb8bf447724302841fa2f244539`
- Browser SHA-256 `bca220a855a245b6c207476459124fd8232c0b1e01c5c3056f62c0870d7e3e28`
- ASAR SHA-256 `af03886ecbd091c89f3fb2927f091899630ba4732c6db864ab68c7d892f743dd`
- [x] Downloaded and checked archive, Setup, inner NSIS, browser and source content. All three executables reported NotSigned. No update enrollment.
- [x] [Independent extraction and recovery](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50964996139) passed 27/27 offline checks using the extracted app, actual installer bytes and synthetic responses. This includes refusal, cancellation, digest and length failures, interruption, clean retry and pre-install recovery. No live manifest, installer execution or rollback. The 297 archive members include 278 source files. Only browser.js and shell.js differed from the historical Windows archive.
- [x] Hosted sandboxed Chromium updater renderer fixture passed at 900 and 480 px with synthetic IPC. The local launcher failed on missing Playwright Chromium and incompatible host sandbox. Local source checks passed 64/64 plus 13/13 Windows policy tests. Counts overlap shipped-code coverage. Signing and live tests are still NOT RUN.
- [ ] Verify any retained copy using `Get-FileHash -Algorithm SHA256`. Stop on either mismatch. Never substitute Latest or an older installer.

#### Historical only — 854d834

The previous private Library copy and identifiers below are historical. Do not use them for current QA.

- [GitHub Actions run 50686175089](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50686175089)
- [Artifact 17390710398](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/50686175089/artifacts/17390710398)
- Artifact name `qa-package-windows-50686175089`
- Installer filename `Dexerion-Setup-Branded.exe`
- Application version `1.0.0`
- Application commit `854d834a311741c6dbd2f3d4154d3f6958a323fd`
- Application tree `c252b6b8c5c219a08e819df0f0598db08d5d6ebd`
- Workflow commit `7089520fc83cb052ac41c5a7c26658a7b87e6c83`
- Workflow tree `0cecee682b1801fcb5d776abde79f616fba98686`

**Original ZIP — 128,588,092 bytes**

```text
7d104a6bde2119b6543a0532585729b55af5a26b6ffd388f46fa037f7dcc94f1
```

**Dexerion-Setup-Branded.exe — 128,583,680 bytes**

```text
94f28cfd331ae2b3a383439d5d97734c0f28aac6e773a1964db86f94fdd7df1e
```

For historical comparison only, use `Get-FileHash -Algorithm SHA256` with the historical hashes above. The current verifier rejects this older package.
- [ ] Stop if either hash differs.
- [ ] Avoid the historical public Latest link and `Main_Exe_Dexerion.exe`.
- [ ] Preserve the original ZIP and its provenance receipts.

The diagnostic ZIP and embedded EXE hashes were independently verified. The original GitHub artifact expired on December 21, 2026 at 22:07 UTC; the retained copy is for historical comparison only.

**This package is unsigned and update-disabled. Do not distribute it as production software or use it for signed acceptance.**

### 2. Trusted Windows signing

- [ ] Authorize an existing publicly trusted Windows code-signing provider and isolated signing environment.
- [ ] Use the approved non-exportable hardware-backed signing identity.
- [ ] Follow the pinned [Windows signing operator guide](https://github.com/DarrelX4739/Dexerion_Source/blob/70d46ba4baf310747de845b6126f70f0045477c0/docs/WINDOWS_SIGNING.md).
- [ ] Configure the approved public selectors in the restricted signing environment.

| Configuration | Purpose |
|---|---|
| `DEX_WINDOWS_SIGNING_THUMBPRINT` | Approved certificate selector |
| `DEX_WINDOWS_PUBLISHER_SHA256` | Independently verified publisher fingerprint |
| `DEX_WINDOWS_TIMESTAMP_URL` | Approved timestamp authority |

- [ ] Rebuild the exact approved source through the documented `-SignRelease` procedure.
- [ ] Require trusted signatures on the browser, generated uninstaller, embedded NSIS and branded wrapper.
- [ ] Record fresh signed hashes and complete provenance.
- [ ] Keep private keys, PFX files, passwords and credentials outside chat, source and artifacts.

Before installation, check every signed executable on a clean Windows system.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath $file
Get-AuthenticodeSignature -LiteralPath $file
signtool verify /pa /all /tw /v $file
```

Require valid Authenticode, an approved publisher fingerprint, trusted certificate chain, valid timestamp and exact expected hash. Stop on any mismatch.

### 3. Windows 10 and 11 acceptance

Use clean authorized x64 desktop snapshots and disposable user profiles. Reset the snapshot before each case.

| Test | Expected result |
|---|---|
| [ ] Windows 10 — Finish checked | Exactly one visible, usable browser launches |
| [ ] Windows 10 — Finish unchecked | No automatic launch. Manual launch succeeds |
| [ ] Windows 11 — Finish checked | Exactly one visible, usable browser launches |
| [ ] Windows 11 — Finish unchecked | No automatic launch. Manual launch succeeds |

For every case:

- [ ] Verify signed package identity before starting.
- [ ] Check graphical installation, destination, progress, keyboard navigation and completion.
- [ ] Verify installed executable and application archive hashes.
- [ ] Verify Start menu and desktop shortcuts.
- [ ] Quit completely and independently relaunch.
- [ ] Open local links and HTML files.
- [ ] Verify ordinary browsing, downloads, tabs, history, bookmarks and Settings.
- [ ] Verify default-browser changes require consent.
- [ ] Exercise cancellation, launch failure, retry and crash recovery.
- [ ] Test repair, upgrade and uninstall/reinstall using synthetic profile data.
- [ ] Confirm retained data under `%APPDATA%\Dexerion`.
- [ ] Test approved installation scopes and declined elevation.

Hosted Windows Server packaging does not satisfy these four client tests.

### 4. Private signed updater acceptance

Required prerequisites:

- [ ] Existing authorized independent Ed25519 signing operator.
- [ ] Isolated HTTPS staging route supported by the client.
- [ ] Exact trusted, enrolled baseline installer.
- [ ] Exact trusted newer installer.
- [ ] Verified signed manifest.
- [ ] Known-good recovery installer and disposable snapshots.

The present client uses fixed GitHub Releases routes. A separately reviewed staging capability is required unless an existing supported isolated route can be demonstrated. Do not redirect production requests or change certificate trust.

Verify each baseline and target against its receipt.

- [ ] Correct embedded `update-build-info.json`.
- [ ] Approved public verification identity.
- [ ] Correct source commit and application version.
- [ ] Positive build identifier.
- [ ] Schema 1 and stable channel.
- [ ] Valid manifest signature and expiration.
- [ ] Distinct approved target source.
- [ ] Strictly higher build number and numeric release version.
- [ ] Correct release tag, Windows x64 platform, installer filename, size and SHA-256.

The client checks source inequality. Independently establish that the target is the approved successor.

**Success cases**

- [ ] Startup discovery and manual update check.
- [ ] Disabled automatic checking respected.
- [ ] Not now downloads nothing.
- [ ] Update now downloads and verifies the complete installer.
- [ ] Unsaved work can prevent shutdown.
- [ ] Exactly one updater takes ownership.
- [ ] Existing installation is updated in place.
- [ ] Exactly one visible browser restarts.
- [ ] New version and installed hashes match.
- [ ] User data remains intact.
- [ ] Subsequent cold launch succeeds without a duplicate update offer.

**Failure and recovery cases**

- [ ] Cancel during download.
- [ ] Interrupted download followed by successful retry.
- [ ] Corrupt package or incorrect size.
- [ ] Invalid or expired signed metadata.
- [ ] Incorrect platform or channel.
- [ ] Older or equal version/build refusal.
- [ ] Failed updater launch.
- [ ] Interrupted native replacement.
- [ ] Failed browser restart.
- [ ] Verified recovery using the authenticated known-good installer.

Anti-downgrade protection does not establish automatic rollback. The documented recovery route includes manual authenticated reinstallation into the original location. Verify the actual files and preserved profile after failure.

### 5. Evidence to send Dexi

- [ ] Windows version, architecture and snapshot identifiers.
- [ ] Exact artifact and run links.
- [ ] Source, tooling and workflow identities.
- [ ] Installer and installed-file hashes.
- [ ] Signature, publisher and timestamp verification results.
- [ ] Finish checkbox selections and observed launch counts.
- [ ] Sanitized installation and browser screenshots.
- [ ] Baseline and target update identities.
- [ ] Manifest digest and verification outcome.
- [ ] Consent, cancellation, restart and recovery results.
- [ ] Before-and-after synthetic profile comparisons.
- [ ] Separate pass, failure, skipped and not-run totals.

Exclude credentials, private keys, tokens, browser profiles and raw environment dumps.

**Current result — HOLD.** Twenty offline checks passed. Native Windows acceptance, trusted signing, signed staging and actual post-install recovery remain outstanding.
### Final release decision

- [ ] Review evidence against the exact artifacts intended for distribution. Do not substitute hosted package builds for native desktop acceptance, offline mocks for the live provider, or unsigned diagnostics for trusted signed installers.
- [ ] Keep the release on hold until required Windows, updater, Linux, and live AI acceptance is recorded or the owner explicitly revises the supported release scope. Verify production downloads only point to approved artifacts. This checklist does not authorize publication.

## Existing engineering backlog

Goal: add useful scTerra features without increasing startup, memory or install costs unnecessarily. Keep AI and VPN feature work out of scope. Keep existing AI functionality and fix regressions when needed, but do not add new AI features. Work only in the Dexerion fork.

## Hands-on test feedback

- [x] Ship the Dia-inspired workspace chrome in [#87](https://github.com/Chibbit-99/Dexerion_Source/pull/87): pinned-tab grid, quieter Light/Dark surfaces, rounded native split panes, and native minimize/maximize/close on the address row without a separate title strip. Verified [browser](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46232658177), [sidebar](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46232658270), and [installed packages](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46232658183) on Windows, Ubuntu and Debian; reviewed [actual Linux captures](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46232658193) of synthetic pages. The intermittent black-screen report stays open.

- [x] Integrate both original upstream Nov 29 commits in [#85](https://github.com/Chibbit-99/Dexerion_Source/pull/85). Verified Windows, Ubuntu and Debian [browser](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46228569421), [sidebar including Compact group editing](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46228569376), and [installed packages](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46228569381). Kept opt-in tools, profile credential protections and manual-only releases.

Verified in [PR #26](https://github.com/Chibbit-99/Dexerion_Source/pull/26) on Windows, Ubuntu 24.04 and Debian 12: [desktop behaviour](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46117790721), [sidebar and bookmarks](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46117790706), and [installed packages](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46117790728).

- [x] Move sidebar settings into **Sidebar** in `dexerion://settings` and keep a direct shortcut from the tab rail. Include the tool placements and expansion settings.
- [x] Offer optional auto-expand animation, without repeated native page resizes. Respect reduced motion and keep animation off by default.
- [x] Replace the default system title bar with Dexerion-themed minimize, maximize/restore, and close controls on Linux and Windows. Keep dragging, keyboard window actions, and fullscreen working.
- [x] Move address-bar search suggestions into the same window instead of a separate native popup window.
- [x] Show the destination URL in the address bar after a search or navigation. Select the entire value on the first click into the field; allow normal caret placement and editing on subsequent clicks.
- [x] Keep loaded pages visible when opening or closing the three-dot menu. Verify real page pixels, page clicks and tab switching on Windows and Linux.
- [x] Give top-level network/certificate failures and stopped tab renderers an actionable recovery message without automatically replaying submissions. Verify explicit Retry/reload on Windows, Ubuntu, and Debian. Verified in [PR #29](https://github.com/Chibbit-99/Dexerion_Source/pull/29) with [desktop checks](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46118878967) and [installed packages](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46118878972).
- [x] Keep Stop available while a main-page request is waiting for its first response. Preserve the previous page, do not replay submissions, and show no warning for an already loaded page with a slow subresource. Verified in [PR #31](https://github.com/Chibbit-99/Dexerion_Source/pull/31), [desktop tests](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46119169675) and [installed packages](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46119169618).
- [ ] Investigate and fix black or failed loads **without opening any menu**. Check fresh navigation, tab switching, refresh and waking sleeping tabs. Distinguish a network or renderer failure from a loaded page whose view is hidden; keep this open until the reported symptom is reproduced and verified.
- [x] Update to Electron 44.11.6 in [#83](https://github.com/Chibbit-99/Dexerion_Source/pull/83). [Windows, Ubuntu and Debian installers](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46229989855) passed. In the [same-source Ubuntu comparison](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46228472298), 44.4.5 hid the front view in the overlapping-sibling control while 44.11.6 showed it. Normal switch and restore passed on both; the intermittent report stays open.
  - Desktop fixture: complete a held main-page response while a tab is detached, then switch back and refresh, with and without minimize/restore and with Adaptive GPU. [Native CI](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46123632563) and [runner desktop pixel comparison](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46124065090) passed on Windows, Ubuntu and Debian. These tests did not reproduce the intermittent report on the user’s machine.
- [x] Show a clear outcome and explicit Retry for a proved first-load HTTP 204/205, without retrying automatically or treating a download, Stop, or previously loaded page as an error. [#81 installed checks](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46231155370) passed on Windows, Ubuntu and Debian. This is separate from the intermittent paint problem.
- [x] Add a clearly labeled Startup setting to disable the recurring Welcome page without disabling the first-run tour. Verify the preference after restarting on Windows, Ubuntu, and Debian.
- [x] Make the enabled bookmarks bar discoverable even when empty, and put newly starred web pages on it while enabled without moving existing bookmarks.

## Next after the bug fixes

- [x] Offer to save or update after a qualifying one-page sign-in, require consent, and use OS-protected storage within the active profile. Autofill only a single exact-origin match; do not autofill old entries using the legacy format. Verified in [desktop tests](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46122765333) and [installed packages](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46122765319) on Windows, Ubuntu and Debian, including refusal without a protected Linux keyring.
- [x] Offer a browser-chrome chooser for multiple protected, exact-origin saved logins. The choice fills but never submits or overwrites fields, and private windows cannot use it. [PR #42](https://github.com/Chibbit-99/Dexerion_Source/pull/42), verified on Windows, Ubuntu and Debian in [desktop](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46130999698) and [installed package](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46130999708) tests.
- [x] Explicit identifier-first autofill for clearly marked same-origin, full-document sign-ins. Confirm “Fill username,” use the site's Continue button, then confirm “Fill password” on the verified second page. A directly visited password-only form stays manual; ordinary two-field autofill is unchanged. [PR #59](https://github.com/Chibbit-99/Dexerion_Source/pull/59) verified real protected storage and profile/origin/private isolation in [desktop](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46137742199) and [installed](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46137742147) tests on Windows, Ubuntu and Debian.
- [ ] Extend saving to sign-ins without a new document. Do not infer success from a submit event. Consider a separate explicit standalone password-only re-auth affordance (no silent fills).

## UI and platform compatibility

- [x] Land the sidebar fix: keep it open while hovered, focused or being dragged; cancel stray hover; resize the page once per transition. Merged in [PR #3](https://github.com/Chibbit-99/Dexerion_Source/pull/3).
- [x] Land sidebar settings for auto-expand, always expanded and compact modes, width, and hover/close delays.
- [x] Start with an empty tool dock and offer opt-in sidebar mini apps with inline or icon/pop-up placement.
- [x] Verify Find in Page, including previous/next and typing a new query before pressing Enter. See [PR #1](https://github.com/Chibbit-99/Dexerion_Source/pull/1).
- [ ] Continue improving keyboard and focus behavior for the browser menu and command palette.
- [x] Pass Electron sidebar tests for pinning, mode and width preferences, hover and persistence on Windows and Ubuntu 24.04. See the [desktop run](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46092108231).
- [ ] Verify keyboard and drag behavior, rapid pointer crossings, touch, and narrow windows manually on Windows, Ubuntu and Debian.
- [x] Make Light/Dark mode and named/custom accent colours accessible, live and persistent. Add appearance checks to Windows, Ubuntu and Debian desktop/package CI.
- [ ] Continue the scTerra-inspired UI pass for navigation, menus, library and Settings. Use clean hierarchy and familiar placement, while retaining Dexerion’s accent, type, icons and branding.
- [x] Install and launch the actual Windows NSIS installer and `.deb` on Ubuntu 24.04 and Debian 12. The sidebar smoke test passed on all three in the [artifact-only installer run](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46100607206).
- [x] Verify that the Ubuntu package declares HTTP/HTTPS handling and opens local HTTP links through the installed desktop entry during startup and while already running. See the [packaging run](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46105358179).
- [x] Run the actual generated AppImage on Ubuntu and Debian using its non-FUSE extract-and-run fallback, with a throwaway profile and a real local URL. [PR #67](https://github.com/Chibbit-99/Dexerion_Source/pull/67), [installer run](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46141798523).
- [x] Verify upgrade from the checksum-pinned published preview to a newer, unpublished build on Windows NSIS, Ubuntu .deb and Debian .deb. A disposable default profile kept bookmarks, appearance and preferences after upgrade and uninstall/reinstall; a workspace created after upgrade also persisted. [PR #74](https://github.com/Chibbit-99/Dexerion_Source/pull/74), [lifecycle run](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46150049857).
- [ ] Verify real GNOME and KDE/Wayland integration and Windows default-app selection, mounted AppImage launch, and migration/retention for additional profile and installation configurations.
- [x] Record a paired Windows and Ubuntu baseline for fresh-profile startup, 1- and 10-tab memory, package/unpacked bytes, and profile growth. See [benchmark results](code/docs/optimisation/RESOURCE-BENCHMARK.md#first-measured-baseline).
- [x] Add mixed local tabs, a short idle checkpoint, warm profile restart and tab readiness to the Windows/Ubuntu resource benchmark. See the [mixed-tab results](code/docs/optimisation/RESOURCE-BENCHMARK.md#mixed-tab-runs-with-idle-and-warm-restarts).
- [x] Measure memory after the idle policy discards nine loaded background tabs and time one wake, with no changes to the app. See [sleep and wake results](code/docs/optimisation/RESOURCE-BENCHMARK.md#paired-background-tab-sleep-and-wake) on Windows and Ubuntu. Real elapsed idle scheduling is separate.
- [x] Measure warmed external-link launch by boot phase on Windows and Ubuntu. [Pre-Workspaces phase results](code/docs/optimisation/RESOURCE-BENCHMARK.md#startup-phase-probe) separate deferred dispatch from a Windows-only pre-profile budget.
- [x] Recheck dispatch timing with Workspaces on both runners. [The phase results](code/docs/optimisation/RESOURCE-BENCHMARK.md#check-after-workspaces) confirm the wait shifted before CLI dispatch, not after it.
- [ ] Measure bounded startup improvements without regressing external-link, session restore, or onboarding behavior.
- [x] Batch the Windows registration without changing defaults. [Paired startup results](code/docs/optimisation/RESOURCE-BENCHMARK.md#same-runtime-windows-registration-comparison) account for all 16 prior registry values and both Windows launch paths.
- [x] Recheck Windows registration on the combined build with split view and two-step credentials. [PR #61](https://github.com/Chibbit-99/Dexerion_Source/pull/61) preserved first and later URL/file handling and defaults. [Paired Windows measurement](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46138925158) and [all three installers](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46138925152) passed.
- [ ] Evaluate opening external links earlier without sacrificing session-restore correctness. Verify installed footprint and longer idle under a controlled workload, and set regression limits only once variation is known.
- [ ] Check High DPI, light/dark, low screen resolutions, and native dialogs on both platforms.

## First-run onboarding

- [x] Automatically show a short setup tour to every profile that has never seen it, including existing profiles. Remember completion or Skip so it does not reopen automatically; let people replay it from Settings.
- [x] Implement a three-step tour designed to take under one minute. It previews appearance, lets people opt into sidebar tools and choose Inline or Icon / popup, and introduces tab pins and shortcuts. See the [cross-platform desktop](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46115688397) and [installed package](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46115688355) runs.
- [ ] Manually time the full tour and review Light/Dark appearance, keyboard use, and small layouts on Windows and Linux. Automated tests cover a compact layout, focus movement, live light/dark preview, and Skip/replay across restarts.

## Browser features verified in the desktop app

- [x] Add profile-specific address shortcuts (`!docs` for a saved URL, `!find query` for a fixed search template). No defaults, background provider lookups for matches, or use from web pages/private windows. [PR #78](https://github.com/Chibbit-99/Dexerion_Source/pull/78) verified on [installed Windows, Ubuntu 24.04, and Debian 12](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46151191595).
- [x] Add an explicit, bounded JSON tree for already loaded top-level HTTP(S) JSON responses. Raw/Original keep Chromium’s exact displayed text; no request replay, automatic viewer, downloads, subframes or extra renderer. [PR #72](https://github.com/Chibbit-99/Dexerion_Source/pull/72) verified the [desktop](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46142826850) and [installed](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46142826887) cases on Windows, Ubuntu and Debian.
- [x] Verify Find in Page, Reader View and return to the original article, reading list, tab search, and privacy settings on Windows, Ubuntu 24.04 and Debian 12. See the [parity run](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46096573525).
- [x] Per-account Reader appearance (Light, Dark or System at launch, size, spacing and width) without running article scripts or saving reading history. [PR #72](https://github.com/Chibbit-99/Dexerion_Source/pull/72) verified native settings and isolation after restart on Windows, Ubuntu and Debian. Reading position remains separate.
- [x] Recheck the sidebar against the integrated browser changes on all three platforms. See the [sidebar run](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46096573513).
- [ ] Smoke-test the bookmark import/export dialogs, command palette, zoom, print, fullscreen, HTML/MHTML save, and picture-in-picture on the packaged builds.

## Remaining non-AI, non-VPN scTerra parity

- [x] Private Windows use temporary cookies and site storage, never enter normal history/sessions, and cannot use or save profile passwords. [PR #39](https://github.com/Chibbit-99/Dexerion_Source/pull/39), verified on Windows, Ubuntu and Debian in [desktop](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46129687684) and [installed package](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46129687654) tests.
- [ ] Add reusable isolated containers and verify that their sessions do not mix with normal or private sessions.
- [x] Pin individual tabs, save them across restarts, and preserve lazy background loading.
- [x] Name and switch workspaces, move ordinary tabs via the tab menu, keep pinned tabs in every workspace in the window, and preserve them on session restore without allocating hidden tab renderers at startup. [PR #48](https://github.com/Chibbit-99/Dexerion_Source/pull/48) verified [desktop](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46134200635) and [installed packages](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46134200694) on Windows, Ubuntu and Debian.
- [x] Rename workspaces and confirm removal to move tabs to Main without closing them or waking tabs in hidden workspaces. Verified restart, repeated switching and shared pins in [PR #54](https://github.com/Chibbit-99/Dexerion_Source/pull/54).
- [x] Offer fixed-width split view for two already-loaded tabs in one normal workspace. It reuses existing views, indicates the focused pane, exits without closing tabs, and keeps both pages painted beneath the menu. [PR #59](https://github.com/Chibbit-99/Dexerion_Source/pull/59) verified desktop and installed tests on Windows, Ubuntu and Debian.
- [ ] Evaluate adjustable or persistent split pairs after the pending tab-paint issue is understood. Further tab session/restore improvements remain separate.
- [x] Select multiple visible ordinary tabs by mouse or keyboard to bookmark or move them. Bulk move requires confirmation and does not wake dormant or destination tabs. Bulk close is out of scope. Verified in [PR #65](https://github.com/Chibbit-99/Dexerion_Source/pull/65) on Windows, Ubuntu and Debian in [desktop checks](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46139895638) and [installed tests](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46139895614).
- [x] Bookmark all tabs in the current window into a dated folder, skipping duplicate and already-bookmarked URLs.
- [x] Create, rename and move nested folders under Other bookmarks and organize links within them. Retain profile isolation and the existing bookmarks bar; HTML export preserves folder hierarchy. [PR #48](https://github.com/Chibbit-99/Dexerion_Source/pull/48) verified in the desktop and installed builds above.
- [x] Preserve nested folders, empty folders and toolbar placement in a Netscape HTML export/import round-trip. Keep the location of existing duplicate bookmarks. Verified the actual transfer from synthetic Chrome/Firefox exports and into a fresh Dexerion profile on [installed Windows, Ubuntu, and Debian](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46136219180) in [PR #54](https://github.com/Chibbit-99/Dexerion_Source/pull/54).
- [ ] Expand toolbar folder navigation beyond a shortcut to the Library, clean up existing duplicates, and support direct browser-profile import.
- [x] Top-level web page autoplay preferences with global defaults and exact-host exceptions. [PR #39](https://github.com/Chibbit-99/Dexerion_Source/pull/39), verified in the desktop and installed package tests above.
- [x] Block separate pop-up windows per exact top-level opener origin and profile; default and ordinary tab links are unchanged. Manage rules under Privacy controls → Site pop-ups. Verified exact origin/profile isolation, ordinary links, restart, and unchanged private behavior in [PR #65](https://github.com/Chibbit-99/Dexerion_Source/pull/65) on Windows, Ubuntu and Debian.
- [ ] Autoplay coverage beyond ordinary top-level HTML media (including cross-origin embeds and Web Audio); per-site storage controls.
- [ ] Per-site web notification controls. Do not override unrelated permissions just to install a notification rule. Electron 44.4.5 offers session-wide Boolean permission hooks without a delegate-to-default result and has distinct native clipboard, geolocation and MIDI behavior. Private Windows already deny permission requests; leave them untouched.
- [x] Add an opt-in Now Playing sidebar tool, inline or via an icon. It switches to or mutes/unmutes audible tabs in the current normal window and does not monitor audio when hidden. Verified in [sidebar desktop](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46130999794) and installed tests on Windows, Ubuntu and Debian.
- [ ] Evaluate native play/pause and richer media controls if they can be added without polling hidden tabs or injecting player scripts.
- [x] Add one optional file-extension routing rule per account, using a folder chosen through the native dialog. Preserve collision handling and fall back when the folder is unavailable or redirected. [PR #78](https://github.com/Chibbit-99/Dexerion_Source/pull/78) verified profile scope, persistence and fallback on [installed Windows, Ubuntu 24.04, and Debian 12](https://github.com/Chibbit-99/Dexerion_Source/actions/runs/46151191595).
- [ ] Evaluate multiple routing rules separately.
- [ ] Audit normal-account download history visibility separately: Downloads history is shared between normal accounts even when their file-type routing rules differ. Private windows still deny downloads.
- [ ] Remaining navigation, PDF/reading, download, toolbar, library and settings features in the [parity notes](BROWSER-PARITY.md).


## Later release work

- [ ] Add optional in-app updates from the fork’s versioned GitHub Releases. Verify update authenticity and checksums, distinguish stable from prerelease versions, preserve profiles, and support the installed package formats appropriately. Never overwrite the running app from a raw repository checkout.

Use existing dependencies and avoid waking hidden tabs unnecessarily. Keep PRs small and verify the exact commit on both platforms before merging code changes.
