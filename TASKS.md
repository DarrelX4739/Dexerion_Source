# Dexerion dev-M task plan

**Status: planned only.** This branch was created to hold the integration plan. Do not start the port, merge code, change sandbox settings, or publish a release until Darrel asks. The base is `dev-T` at `70eed524e6e762874390b0a4397436c3bf4837ac`; its tracked files are inherited, not reimplemented. The `dev-V` head observed when writing this plan was `e5896bfb18cd11da4d175a953ac26a0ff6a95c33`. Pin the latest agreed snapshots again before any work starts.

## 1. Carry forward dev-T

- [ ] Verify the new branch has the intended dev-T baseline and [design system](DESIGN_SYSTEM.md). Review any changes to dev-T since the branch was cut and explicitly decide which to bring over.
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

**Working rules:** Keep `main`, `dev-T` and `dev-V` unchanged during integration. Update the checklist with evidence as each item is completed. Do not mark an item done just because code was written or a test was queued.
