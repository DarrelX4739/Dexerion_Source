# S1.0.1 verification ledger (work in progress)

Read the [major scope](S1_0_1_MAJOR_PLAN.md), [initial foundation](S1_0_1_UPGRADES.md) and [research register](research/s101/README.md). This is not a public-release approval. Codex will be used only after all development verification is complete.

## Immutable evidence so far

- S1 comparison baseline: `2f28f88dd7c63db868aae31d6512b13b4ec26f45`. The primary branch continued to move independently; do not describe its current tip as unchanged or merge work back to it.
- Foundation desktop validation: [GitHub run 46219687755](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46219687755) at `28aff0c2787790a13391e3006a9a5611ae97cb9c`. Both Windows 2025 and Ubuntu 22.04 jobs passed. Gates included a production BrowserWindow, a genuine child WebContentsView, focused-page → finder → Escape focus restoration, exact tab identity without duplication, release/About parity and draft-sleep. This applies only to that revision, not to subsequent feature code.
- Expanded native Library and live transfer: [GitHub run 46222569413](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46222569413) at `9d250b567abd50bcf0e47bf3876314cfe724316b`, exact tree `eb9d97a50d6f5620178cc500f7b4fe56b7ebe3a4`. Windows 2025 and Ubuntu 22.04 both passed, including real file-transfer progression, Library profile isolation and native Finder/Command focus. The new restart and fractional-scale checks were added later and are not covered by this run.
- Saved Sessions refinement, local `5a8502b81ad912e609a0e91adfaf9eced1bd87b9` and hosted candidate `d99560409772f9020afbbd5f801683ce72c6dedd` share tree `22165eb8683b33ac2d410985ae59c87605386528`. Ran `node code/build/scripts/test-saved-sessions-ui.cjs --browser /path/to/chromium --output /path/to/evidence` for desktop dark/light, narrow large-font touch and short forced colors. Verified the original active tab is marked before restore, other tabs' lazy behavior is disclosed, save and removal recover safely from a subsequent list error, and Escape during an input-method composition is not consumed by the page in the synthetic keyboard fixture. The fixture simulates model requests and faults; native runtime gates remain separate.
- Baseline and initial integrated renderer: pinned Electron 44.11.6 with actual sandboxed preload/renderer and synthetic main IPC. S1 baseline 33 cases and 13 suite assertions; initial candidate 33 cases and 14 suite assertions. This covers scroll with 96 tabs, viewport sizes 480 and 600×390, all three text sizes, picker/rich controls, timer, report menu and exact top-three task rendering. It is not native desktop focus or live transfer evidence.
- Baseline core test: 41 passing. Initial candidate core test: 45 passing. S1 already references five absent standalone scripts (`test:repo`, `test:sidebar`, `test:memsaver`, `test:profile-save`, `test:site-quality`); no passing claim for those. `test:text-size` and `test:polish` separately succeeded. Native profile and draft smoke cover different paths.
- Dot cloud container cannot create the process-singleton Unix socket for the full desktop app. Github-hosted desktop runners above provided independent Windows/Linux native execution. Headless Electron renderer fixtures do not bypass Chromium's sandbox.
- Research: 80 initially individually interpreted sources, 1,298 distinct issue bodies screened programmatically, 94 discovery-only, 545 pre-existing; see the follow-up body-review addendum and its separate method. See the [counting method](research/s101/README.md).

## Performance probes (not end-to-end performance claims)

- Tab Finder ranking, Node 24, local synthetic input, 1,000 measured queries at each tab count plus 150 warm-ups, five rotating queries: 96 tabs median 0.115ms, p95 0.297ms; 300 tabs median 0.418ms, p95 0.788ms; 1,000 tabs median 1.400ms, p95 2.099ms. This times only the pure ranking path, not Electron layout/IPC, memory draw, disk or real-world latency. Offscreen fixture confirms results are capped to 80 DOM rows while all tabs remain searchable.
- Transfer Centre matched work over 240 simulated rows and 32 progress updates per run, three rounds: S1 median 330.0ms with 15,360 direct row additions/removals and lost focus; foundation median 34.5ms; expanded candidate median 19.1ms with zero direct row moves, 128 leaf changes and focused action retained. Run `DEX_LIBRARY_MEASURE=1 DEX_LIBRARY_BASELINE=/path/to/exact/S1 CHROMIUM_EXECUTABLE=/path/to/chromium node code/build/scripts/test-library-renderer.cjs`. Durations are local renderer JS/DOM proxy, not native frame rates or memory optimisation claims.

## Candidate check status

No row below is declared fully release-ready from a component fixture. Update with distinct tested exact snapshots, tasks and proof; do not count the same implementation twice.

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

## Public release gate

Before final Codex review: close all outstanding VERSION gates; get matching true-native packaged Windows/Linux smoke, profile migration/restart, overlay hit targets at 125%/150%, and read-only signing/updater readiness evidence. No forced bypass, no public signing secrets, no release creation or promotion. Record release blockers separately from whether the code branch is reviewable.
