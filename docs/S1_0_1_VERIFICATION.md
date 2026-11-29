# S1.0.1 verification ledger (work in progress)

Read the [major scope](S1_0_1_MAJOR_PLAN.md), [initial foundation](S1_0_1_UPGRADES.md) and [research register](research/s101/README.md). This is not a public-release approval. Codex will be used only after all development verification is complete.

## Immutable evidence so far

- S1 comparison baseline: `2f28f88dd7c63db868aae31d6512b13b4ec26f45`. The primary branch continued to move independently; do not describe its current tip as unchanged or merge work back to it.
- Foundation desktop validation: [GitHub run 46219687755](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46219687755) at `28aff0c2787790a13391e3006a9a5611ae97cb9c`. Both Windows 2025 and Ubuntu 22.04 jobs passed. Gates included a production BrowserWindow, a genuine child WebContentsView, focused-page → finder → Escape focus restoration, exact tab identity without duplication, release/About parity and draft-sleep. This applies only to that revision, not to subsequent feature code.
- Expanded native Library and live transfer: [GitHub run 46222569413](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46222569413) at `9d250b567abd50bcf0e47bf3876314cfe724316b`, exact tree `eb9d97a50d6f5620178cc500f7b4fe56b7ebe3a4`. Windows 2025 and Ubuntu 22.04 both passed, including real file-transfer progression, Library profile isolation and native Finder/Command focus. The new restart and fractional-scale checks were added later and are not covered by this run.
- [Hosted verification 46227991506](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46227991506), exact `25ece652e63e3a8c46145a4e39f492bcd8aa0dba`: Windows and Linux native suites and Chromium renderer suites passed; real deferred tab allowed one request only on explicit activation. The Sidebar AI sent the relevant excerpt to an isolated local mock and left another already-open tab out. On Linux the suite ran with a disposable real OS keyring, not with weaker product storage. Captured and inspected actual sidebar source and response states. This verifies attachment and scope, not real provider answer quality.
- Integrated Windows/Linux gate [46226841142](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46226841142) at `716b7b9c723f0e44197c12e0a250994b96edcc60`, tree `374f3ccaa7b56d9a56c8c4ce5ec1c14779c52361`: 12 native cases per OS passed and renderer jobs passed. The Library kept the marked reading item, named session and task reference across a real graceful shutdown and restart, with profile separation. Confirmed exact duplicate bookmark removal preserves pinned order, Recently Closed does not remove visits, original reopen works, and 125%/150% controls retain focus. This revision predates the additional saved-tab activation and Sidebar AI evidence tests.
- Saved Sessions refinement, local `5a8502b81ad912e609a0e91adfaf9eced1bd87b9` and hosted candidate `d99560409772f9020afbbd5f801683ce72c6dedd` share tree `22165eb8683b33ac2d410985ae59c87605386528`. Ran `node code/build/scripts/test-saved-sessions-ui.cjs --browser /path/to/chromium --output /path/to/evidence` for desktop dark/light, narrow large-font touch and short forced colors. Verified the original active tab is marked before restore, other tabs' lazy behavior is disclosed, save and removal recover safely from a subsequent list error, and Escape during an input-method composition is not consumed by the page in the synthetic keyboard fixture. The fixture simulates model requests and faults; native runtime gates remain separate.
- Baseline and initial integrated renderer: pinned Electron 44.11.6 with actual sandboxed preload/renderer and synthetic main IPC. S1 baseline 33 cases and 13 suite assertions; initial candidate 33 cases and 14 suite assertions. This covers scroll with 96 tabs, viewport sizes 480 and 600×390, all three text sizes, picker/rich controls, timer, report menu and exact top-three task rendering. It is not native desktop focus or live transfer evidence.
- Baseline core test: 41 passing. Initial candidate core test: 45 passing. S1 already references five absent standalone scripts (`test:repo`, `test:sidebar`, `test:memsaver`, `test:profile-save`, `test:site-quality`); no passing claim for those. `test:text-size` and `test:polish` separately succeeded. Native profile and draft smoke cover different paths.
- Dot cloud container cannot create the process-singleton Unix socket for the full desktop app. Github-hosted desktop runners above provided independent Windows/Linux native execution. Headless Electron renderer fixtures do not bypass Chromium's sandbox.
- Research: 80 initially individually interpreted sources, 1,298 distinct issue bodies screened programmatically, 94 discovery-only, 545 pre-existing; see the follow-up body-review addendum and its separate method. See the [counting method](research/s101/README.md).

## Performance probes (not end-to-end performance claims)

- Tab Finder ranking, Node 24, local synthetic input, 1,000 measured queries at each tab count plus 150 warm-ups, five rotating queries: 96 tabs median 0.115ms, p95 0.297ms; 300 tabs median 0.418ms, p95 0.788ms; 1,000 tabs median 1.400ms, p95 2.099ms. This times only the pure ranking path, not Electron layout/IPC, memory draw, disk or real-world latency. Offscreen fixture confirms results are capped to 80 DOM rows while all tabs remain searchable.
- Transfer Centre matched work over 240 simulated rows and 32 progress updates per run, three rounds: S1 median 330.0ms with 15,360 direct row additions/removals and lost focus; foundation median 34.5ms; expanded candidate median 19.1ms with zero direct row moves, 128 leaf changes and focused action retained. Run `DEX_LIBRARY_MEASURE=1 DEX_LIBRARY_BASELINE=/path/to/exact/S1 CHROMIUM_EXECUTABLE=/path/to/chromium node code/build/scripts/test-library-renderer.cjs`. Durations are local renderer JS/DOM proxy, not native frame rates or memory optimisation claims.

- [Paired Windows/Linux run 46224282943](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46224282943) tested `76e571397f8f624e819f575cb87a3add97d7bb73` against the exact S1 SHA. Three samples per side per OS with the same locked Electron, eight static loopback tabs, 24 measured switches per sample, six reported processes, a 3.5 s idle interval and fresh profiles. Baseline → candidate median working-set sums: Linux 761,904 → 758,404 KiB; Windows 607,044 → 614,844 KiB. Median switch sample: Linux 6.16 → 5.59 ms; Windows 14.73 → 15.16 ms. Median bridge-ready launch through Playwright: Linux 285 → 290 ms; Windows 609 → 623 ms (initial baseline launch was the high outlier on both runners). These are three-pair, software-composited automation observations, not proof of a broad speedup or slowdown. Working sets can double-count shared pages, idle CPU was close to the sampling resolution and no energy or GPU hardware was measured. Repeat on the final candidate.
- Large Bookmark Library, exact `51352d9` renderer versus `f067687`: same 1,500 synthetic pinned rows; clearing a single-result query rendered 1,500 versus 100 rows initially, with explicit incremental reveal. In seven repeated query clears per variant with the same Chromium, median synchronous query-clear/render work was 44.1 → 1.8 ms in one sandboxed Chromium fixture. All 1,500 remain in the sort/search index, pinned order and focus are tested. This is local DOM work, not end-to-end browser or memory performance.
- Native fractional scale passed at 1.25× and 1.5× on Windows and Ubuntu in [46222968733](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46222968733) and [46224282879](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46224282879), including native input, hit-tested Settings controls, focus, unchanged font preference and finder overlay geometry. Both runs still failed the new Library restart fixture at its shell-load barrier, so no overall native pass or persistence claim for either revision.

## Exact historical candidates and profile adoption

Use the [exact-version evidence](S1_0_1_VERSION_EVIDENCE.md) for the 20 individually archived trees and their four scoped changes, including narrow or accessibility states. Those runs are separate from the hosted desktop and packaging gates.

[Hosted native migration 46231479817](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46231479817) passed on both Windows and Linux at exact commit `e8e4f57786fc89b11b885bc9a1b5bc73499fbb78`. The real S1 browser wrote an isolated profile, then the candidate opened the same profile using identical locked dependencies. Tests checked original storage for a local website, exact named group and tab order/selection, toolbar bookmark record, saved theme/font/teal settings, Pomodoro preferences, and the original top-three task fold and full scrollable order. This is source-to-source compatibility, not an enrolled update or installer-over-installed-profile result. S1 stayed read-only.

## Initial candidate status (historical)

This table records the original gaps from component fixtures; the exact-version ledger and hosted evidence above supersede it where those checks are documented. No row is fully release-ready from a component fixture alone.

| Gates | Evidence available | Remaining checks |
|---|---|---|
| V01–V02 | Pure route matching, 96-tab keyboard and reduced-motion Electron fixture, confirmed Windows/Linux native focus and exact ID test on the foundation. | Repeat on frozen integrated state; exact forced-colors selection; uncommon hide/restore/overlay matrix. |
| V03–V04 | Allowlisted Command Launcher unit tests and target-group/shortcut/IME acceptance added. | Execute exact integrated renderer tests and native menu route, visual review short window. |
| V05–V06 | Saved Sessions 8 pure tests and four sandboxed page profiles, screenshots. | Native multi-window restore, lazy activation and persisted/read-back profile separation on exact candidate. |
| V07–V08 | Read Later pure tests and sandboxed page/keyboard checks; credential exclusion. | Native save/mark/open, profile isolation and restart on exact candidate. |
| V09–V10 | Recent Closing 7 pure tests and sandboxed renderer stale, duplicate, retention, narrow and retries. | Native select nonlatest and legacy shortcut continuity, removal persists without touching browsing history. |
| V11–V12 | Transfer Centre synthetic IPC result; tests of all existing action meanings, accessible unknown progress and DOM benchmark. | Real disposable transfer/cancel/pause/retry, open location semantics and confirmed disk behavior per OS. |
| V13–V14 | Settings in dark/light, 480/360, forced colours; native links/Back, narrow keyboard and no setting changes; text-size parity. | Repeat exact candidate; screen-reader pairing and high-DPI desktop. |
| V15–V16 | Bookmark filters, URL/domain matching, scope, sort, existing commands and stale-load recovery verified in sandboxed renderer. | Native toolbar order unchanged and actual mutation/view recovery. |
| V17–V18 | Four Chromium cases plus isolated pinned Electron internal fragment/focus and clipboard round-trip, exact displayed main/shell chords. | Complete product route, native run and cross-platform notation caveats. |
| V19–V20 | Task References model verified seven cases including task rank/top three, account isolation and URL safety. | Native exact profile/link isolation and real persistence after restart, release candidate desktop/performance/packaging checks. |

## Unsigned packaging evidence

[Hosted rehearsal 46229318734](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46229318734) passed on Windows 2025 and Ubuntu 22.04 at exact branch commit `a89c0574aa5c2bb7edf8bc9956f30fff49826900`. Both exercised the branded visible Setup, its Finish launch, matching installed content, sandboxed native browser boot and same-profile session restoration. Windows verified the custom destination with spaces; Linux verified the installed AppImage bytes and desktop entry in an isolated account directory. Digest-verified screenshot artifacts show the actual setup controls and clean assets. The Linux Finish screenshot caught the browser loading, so it is evidence of handoff, not of its settled start-page appearance. Installed app logs separately prove the loaded local content and restore checks. Only verification artifacts were uploaded; no installer, signed manifest, tag, release or update-feed change.

[Repeat hosted rehearsal 46229839340](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46229839340) again passed both OS jobs, including guided fresh installation and same-profile boot/restart, at exact branch commit `6e67c8367d3f8169314f9793a7ae68dbb2f5efab`. The rehearsal still covers the unsigned installer only. Re-run at the final immutable candidate.

The separate [desktop validation at the same SHA](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46229318717) was green on Ubuntu and passed 12/13 native Windows cases; the About probe attempted to read absent DOM nodes during load. The later test waits for the exact About fields without removing its version assertions. Re-run both on the final source revision.

## Public release gate

Before final Codex review: close all outstanding VERSION gates; get matching true-native packaged Windows/Linux smoke, profile migration/restart, overlay hit targets at 125%/150%, and read-only signing/updater readiness evidence. No forced bypass, no public signing secrets, no release creation or promotion. Record release blockers separately from whether the code branch is reviewable.

## Local update and signing-policy rehearsal

On the exact local candidate `a9610f6` (tree `5beee3f58e2bfa5226296e1d0bed9debaa0f9ce3`), the updater, stable predecessor, Windows release trust and signer-policy tests returned **26 passed, 0 failed**. The isolated Chromium renderer rehearsal exercised the real updater UI files at 900 and 480 px: Settings toggle/manual check, branded consent, keyboard cancellation, progress/fail status and relaunch intent. The tests used isolated inputs and no production feed or certificate. The stable release workflow, update trust sources and existing mock rehearsal are unchanged from the S1 baseline. This evidence does not establish that a candidate is enrolled in the stable update feed or ready to publish with a real certificate.

## Frozen product source: hosted integration, package and performance

Product code tree: `6a6225451e5aa9c96189ca0cfe93f10e6689f55e`. The three hosted gates below built or ran source at the same immutable branch commit, `296f776bac825c07997da3b2c1ad41e31dde212f` (whole tree `9331595eec3f5ae0e40d8236f5008ba10159bda6`). The subsequent capture-only change `7966e4ec966b58862ea5d472f7bef5edd4d44242` changes just the profile test's screenshot timing and scroll. It does not change or repackage product code, runtime dependencies, or distribution tooling.

- [Native desktop validation](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46231945463): Windows 2025 14/14, Ubuntu 22.04 13/13 plus the real disposable-keyring 1/1. Exact older S1 profile adoption, visible controls at 125% and 150%, graceful shutdown/restart, real transfer actions, task and shortcut copy, loopback AI scope, and source/renderer checks all passed.
- [Unsigned installer rehearsal](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46231945438): both real branded installers passed fresh install, startup, sandbox and same-profile restart. Downloaded evidence archives matched their GitHub SHA-256 receipts; package provenance names the exact source and tool commit. Installer screenshots show the actual wizard, not mockups. Installed browser page readiness is established by the running app's probe, not inferred from an early compositor capture. Policy checks reject unsigned or mismatched production admission. The workflow uploaded only hashes, receipts and screenshots, not either installer.
- [Matched performance observation](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46231945488): six measured pairs per OS, alternating first/second, plus one separate warm-up per variant. Eight static local tabs, 24 switches per measured sample, same locked Electron, disposable profiles and software rendering. All six pairs per platform had stable idle process sets. Values are medians; lower is better in this table.

| Runner | Measure | Pinned S1 | S1.0.1 | Change |
|---|---|---:|---:|---:|
| Windows 2025 | Shell ready | 620.0 ms | 618.6 ms | −0.2% |
| Windows 2025 | Summed idle working set | 619,364 KiB | 601,172 KiB | −2.9% |
| Windows 2025 | Tab-switch sample | 14.33 ms | 14.03 ms | −2.1% |
| Ubuntu 22.04 | Shell ready | 394.6 ms | 406.0 ms | +2.9% |
| Ubuntu 22.04 | Summed idle working set | 765,922 KiB | 762,130 KiB | −0.5% |
| Ubuntu 22.04 | Tab-switch sample | 7.60 ms | 7.67 ms | +0.8% |

This is a narrow synthetic desktop workload. The working-set sum can double-count shared pages, Playwright adds overhead, and no GPU hardware, energy or external networking was measured. Ubuntu was slightly slower on time-to-shell and tab switch in this sample; do not describe the upgrade as universally faster.

**Public release boundary:** The build still carries the development package version. No merge, release tag, installer upload, signing credential or stable-channel change was authorized or made. A production-signed Windows installer and a real staged updater rollout would require a separate release decision and proof. The unsigned rehearsal and fixture trust checks do not replace them.

[Capture-only validation](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46232927012) passed on both OSes. The settled native profile screenshot shows the original quote, existing saved bookmark, and the original first three of five ranked tasks with an internal scrollbar. The explicit test checks both tab groups and the task order against the original running S1 browser before and after adoption. Separately, the pinned offscreen Electron shell finished 33 captured states and 15 interaction checks on the same product source, including scrolling 96 tabs, group editor, narrow chrome, all three text sizes, keyboard behavior, reduced motion and forced colors. The shell capture uses synthetic main IPC, not a substitute for the hosted native window test.

## Read-only review finding and compatibility correction

The independent cloud review of `3801bfbe08c17642028aa8c31dbdffbed7c4fa26` found a real legacy-parity blocker: normalizing a closed-tab record with a valid URL longer than 8,192 characters dropped the most recent entry. Ctrl+Shift+T could then open an older tab instead; listing Recently Closed could persist the loss. S1 preserved the exact URL. This invalidated the earlier candidate as a final handoff, even though the shorter URL in its native test passed.

The correction removes that arbitrary limit from the existing closed-stack URL validation, while retaining its original malformed and non-navigable scheme checks and 25-record bound. The exact URL is preserved for migrated and new closures, selection, and reopening; the narrow Library UI still clamps the visible address to two lines and searches its full text. The added regression failed against the review candidate and passed once corrected. A distinct hosted fixture uses a real BrowserWindow with two loopback pages: read the Library list, reopen the exact longer latest URL through the real app-menu accelerator, and check that the older stack entry stayed available. The branch-only checkpoint opts into new unsigned packaging and matched performance for this changed product code. The previous performance and installer receipts remain historical, not current-source evidence.

### Corrected exact product gates

All three hosted gates passed on Windows 2025 and Ubuntu 22.04 at exact branch commit `837cff6bade9002591b48324a41717f176e74239`, source tree `97c964c07b34031db65fe50383111c0dc99ff868`, product subtree `854aef91815696c96f0767b6abb164c03f2d60bf`.

- [Native desktop validation](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46233913523): 15/15 Windows, Ubuntu 14/14 plus the isolated real-keyring 1/1. The actual new long-URL reopening case passed on both OSes along with exact S1 profile migration. Model regression 8/8, archived renderer layouts and existing visual checks passed.
- [Unsigned installer rehearsal](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46233913525): both exact package receipts matched the candidate source and tooling commit. Both real installed apps booted with a sandboxed local tab and restarted in the original isolated profile. Evidence archive SHA-256 values matched the published receipts. No installer was uploaded or published.
- [Matched performance observation](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46233913661): all six matched pairs per OS had stable process sets. Each uses one warm-up per variant, eight static loopback tabs and 24 switch timings per measured sample. Figures below are medians and relate to this specific workload; no GPU, network, energy or user-device claim.

| Runner | Measure | Pinned S1 | Corrected S1.0.1 | Change |
|---|---|---:|---:|---:|
| Windows 2025 | Shell ready | 441.0 ms | 438.7 ms | −0.5% |
| Windows 2025 | Summed idle working set | 599,522 KiB | 587,644 KiB | −2.0% |
| Windows 2025 | Tab switch | 9.46 ms | 9.30 ms | −1.7% |
| Ubuntu 22.04 | Shell ready | 514.9 ms | 513.3 ms | −0.3% |
| Ubuntu 22.04 | Summed idle working set | 761,250 KiB | 758,644 KiB | −0.3% |
| Ubuntu 22.04 | Tab switch | 10.75 ms | 10.52 ms | −2.1% |

Idle CPU was too near the clock's resolution on this simple workload to generalize. Results differed between runner sessions, including the earlier result where Ubuntu was slightly slower. Do not claim a general speedup. No release tags, signing credentials or change to the stable update feed were used for this rehearsal.

**Independent Codex Cloud recheck:** the same read-only reviewer matched the corrected whole and product trees, independently replayed the old failure versus the corrected legacy undo behavior, reran all eight Recently Closed model tests, and inspected the exact hosted logs. It closed the P2 blocker with high confidence and recommended the branch for development review. The actual model metadata was not exposed. This documentation-only update is not a product code modification or authorization to sign or release.
