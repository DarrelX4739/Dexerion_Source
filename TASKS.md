# Dexerion dev-M task plan

This file records the historical dev-M plan. For the current release
candidate, use the [release checklist](INSTALLER.md#verify-the-beta-candidate-without-publishing)
and [S1 release guide](docs/S1_RELEASE.md). The current build
[security tracker](code/build/TASKS.md#browser-security) already records
sandboxed tabs, default-deny site permissions, and OS-protected storage for
saved credentials and AI keys. The historical items below are not a current
release status.

**Status: dev-T candidate integrated; dev-V fixes ported for validation. No public release.** The original dev-T base was
`70eed524e6e762874390b0a4397436c3bf4837ac`. The reviewed local dev-T candidate
`e0d079b95c1cd99bad3cb16834af97aa4c06ab0c` was integrated through `3e08c9d`.
The source verification and all 16 updater/text-size unit tests passed on that
integration. Full signed-package verification is still open. The integration applies the net
product fixes and matching regression tests from dev-V
`e5896bfb18cd11da4d175a953ac26a0ff6a95c33` onto dev-M `b2ab180`. The
development checks run on dev-M without publishing. Historical experiments and
unqualified cross-browser benchmarks stay on their source branch. Browser-wide
sandbox changes and release activity remain out of scope.

## Inactive reference branches

- [UI-DD](https://github.com/DarrelX4739/Dexerion_Source/tree/UI-DD): **Inactive.** Original UI iterations and branded Windows Setup history.
- [UI-DD-test](https://github.com/DarrelX4739/Dexerion_Source/tree/UI-DD-test): **Inactive.** UI experiments and narrow-window fixes; the fixes worth retaining are already in dev-M.

Keep both branches for reference. Do not merge them wholesale; port only a specific fix if release testing identifies a regression.

## 1. Carry forward dev-T

- [x] Verify the dev-T baseline and [design system](DESIGN_SYSTEM.md). The integration preserves the existing dev-M plan and otherwise matches the reviewed candidate tree, including report editing, Settings navigation, the sidebar divider and the Windows Setup progress correction.
- [ ] Build and launch the unmodified baseline on Windows and Linux. Record the source revision, a basic feature inventory and screenshots of the actual app. Keep this baseline available for comparison and rollback.
- [ ] Treat dev-T's design system as the product direction: browser content first, compact chrome, restrained SC Teal, original branding, accessible keyboard controls, and working alternative themes. Learn from Dia, Arc and Zen without copying their layouts.

## 2. Integrate all applicable dev-V fixes

- [ ] Compare the agreed dev-V head and dev-T base. Inventory fixes, tests, dependencies and diagnostics. Review and port coherent groups in small commits. Record the source commit, transferred files, test results, and a reason for every deferred, superseded or unsafe change. Do not blindly merge historic or benchmark-only experiments.
- [ ] Bring over tab-sleep protections for unsaved forms, including idle and memory-pressure tests. Verify that edited pages retain input, pristine tabs still sleep, and reopening a protected tab does not reload it. Document cases kept awake conservatively.
- [ ] Bring over first-chat reliability: images and PDF text reach the intended chat, failed saves retain the draft, retry avoids duplicates, and chat or account changes do not redirect a pending send. Keep the actual packaged PDF upload test and first-turn wire checks.
- [ ] Bring over the report-menu repairs. On a narrow desktop window, verify pointer and keyboard selection, arrow focus, Escape and intentional scroll dismissal. Make sure every menu item is reachable, not merely present.
- [ ] Bring over the extension lifecycle and settings fixes. Test enable, disable, reload, failed-load recovery, account isolation and the popup-to-worker round trip with local MV3 fixtures. Check reported real extensions individually; document supported APIs and upstream limits rather than promising full Chrome Web Store compatibility.
- [ ] Carry over the measured low-risk packaging and runtime optimisations with their tests: smaller packaged archive, icon loading, AI streaming/search, and relevant cleanup fixes. Verify shipped functionality and assets are intact. Keep CI targeted to the integration branch; confirm workflows actually exercise dev-M instead of silently skipping due to dev-V-only filters.

## 3. Verify and polish the integrated app

- [ ] Run focused regressions, the broad desktop suite and the packaged-app smoke tests from the same dev-M revision on Windows and Linux. Verify tabs and restore, account sign-in and isolation, downloads, extensions, PDF/OCR, and AI first use before calling the candidate ready.
- [ ] Use the design system to polish the omnibox, tab rail, sidebar, menus and AI states. Review the actual app with narrow and wide windows, long titles, many tabs, dark and light themes, high DPI, reduced motion and keyboard-only navigation. Capture before/after screenshots and fix usability issues before cosmetic ones.
- [ ] Recheck performance on matched workloads. Report live tabs separately from tab unloading, check whether unsaved work survives, and keep RAM, CPU, GPU and battery results separate. No general 20% or 40% claim without reproducible, like-for-like evidence.

## 4. Review release gates with Darrel

- [ ] Keep the browser-wide sandbox upgrade a separate approval and compatibility pass. Before a public release, review sandbox coverage and Chromium updates, and prove sign-in popups, profile isolation and supported extensions still work in the hardened candidate.
- [ ] Keep installer/UI behavior unchanged unless a specific issue is agreed. Before an approved release, verify the actual downloadable build, profile-safe upgrade, uninstall and rollback; document supported platforms, AI data handling, extension limits, known issues and support contact.
- [ ] Present the final dev-M revision, checks, known limitations and rollback point. A merge to another branch, tag, publication or deployment requires separate direction.

## 5. Missing public-release gates

- [ ] **Site isolation and permissions.** In the separately approved hardening pass, require renderer sandboxing for ordinary tabs and popups, verify the boundary between websites and privileged browser controls, and add origin-specific, default-deny site permission handling. Check grant, deny, revoke, account isolation, sign-in, extensions and normal browsing on both platforms.
- [ ] **Protect credentials and AI keys.** Do not write new secrets when the OS cannot provide secure storage. Remove unencrypted fallbacks; handle existing data with a tested, non-destructive migration or explicit re-entry path. Cover Linux with and without a working secret store, plus the Windows path. Make UI claims match the actual storage behavior.
- [ ] **Sign and rehearse updates.** Verify Authenticode on the final Windows installer and verify the signed update manifest separately. Rehearse a real staged download, consent/cancel, install, restart, interruption/retry and authentic recovery on disposable Windows and Linux profiles. Verify that tabs, bookmarks, settings and user files survive. Follow [the updater runbook](docs/AUTO_UPDATE.md), use separate staging credentials, and keep stable promotion explicitly approved.
- [ ] **Verify the exact shippable revision.** Get Windows and Linux packaging and smoke checks running for dev-M in CI without stable publication. Test the resulting downloads on clean supported systems, including Linux X11 and Wayland, Windows display scaling, and installer/updater progress and reduced motion. Run source, native UI, report editing/save/reopen, update and profile checks. Record artifact hashes and check Chromium/Electron and shipped dependency security before sign-off.
- [ ] **Finish user-facing release materials.** Add concise install/update and recovery instructions, platform support, extension and font-size limitations, an explanation of what AI sends to providers, third-party notices, and a private way to report security issues. Keep existing browser UI unless testing finds a release-blocking issue.

## After release

- [ ] Add bookmark HTML import/export with folder preservation and duplicate handling. This is not a launch gate.

**Working rules:** Keep `main`, `dev-T` and `dev-V` unchanged during integration. Update the checklist with evidence as each item is completed. Do not mark an item done just because code was written or a test was queued.
