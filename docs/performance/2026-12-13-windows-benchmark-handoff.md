# Windows performance handoff — 2026-12-13

**Status: paused.** This is the handoff for the next optimization session on `E-dev`. No application, CI, release, browser settings, or account settings change is included. No benchmark was restarted for this handoff. The Windows benchmark dispatcher stopped and its scheduled checks were paused. Do not restart either without explicit authorization.

## Start here

- **Optimization starting point:** `E-dev` at `8e82dcdb070f60ba188957525937d190018b40fc` before this docs-only handoff. The existing [Windows measurement harness](../../experiments/cloud-triad-windows/) remains the source of truth for process ownership and benchmark admission. Use [the raw-result summary](2026-12-13-windows-benchmark-data.json) for all eligible current pairs and excluded attempts.
- **What was physically measured:** stock Microsoft Edge on Windows versus the unchanged **S-Release** archive from `c5958fef8a1417ae2038472bba5a4f04bf28b844`, hosted by official Electron 44.11.6 in verified **unpackaged** mode. Neither browser used a normal profile. This is an exploratory lab pairing, **not a measurement of an E-dev candidate or the shipped Dexerion installer**.
- **Where to pick up:** establish a reproducible baseline first. Then investigate hardware 3D workload cost and navigator CPU/visible latency as separate tracks. The data does not establish a RAM win, overall Edge parity, or a reliable 20% reduction. Power was **not measured**.

### Binary and measurement pins

| Item | Identity |
| --- | --- |
| S-Release application archive | SHA-256 `62d3548c5a9e32cbbbadd981fbb13aa8c1ad151b7cc78590b6597b361ad63ea4`, 30,842,647 bytes |
| Official Windows x64 Electron runtime | 44.11.6; executable SHA-256 `f85deacab8fbe16c0d23c535b7f8117f840c658065c30585bc47b2b840b14f03` |
| Edge executable | SHA-256 `16a60fd58dc3af1437acd28130f0b14e5bdeffb270ab2bebf2be5b40cdf7ff43` |
| Native harness used | `experiments/cloud-triad-windows/win32_native.py`, as-run SHA-256 `b0b08efd1eb8f9669b6ecd6b787014a344fc66d9bde41857910b219b09c29a2b` |
| Final lab guard | V4, bounded 256 KiB archive hashing; as-run SHA-256 `b36410bae044260bcd2e52ade2c45c3f7e658edaeb2de8a6f2f20285783f0c35`. It passed a no-product probe: unpackaged, isolated storage, product entry point not loaded. |
| Page-load fixture | 24 local navigations plus the initial marker, 960×600 CSS px at 1.25×; no external pages. Four RAM samples at 0/10/30/60 seconds in the repeated series. |
| WebGL fixture | 120 verified renders, 960×602 CSS px at 1.25×; observed Intel 3D engine busy time for attributable live owned processes only. |

## Latest results

**Do not combine these small exploratory pairs with the paused repeated series.** Signs are for Dexerion relative to Edge; CPU milliseconds are the sum over the owned job and are not the same as elapsed time.

| Protocol | Paired sample count | Edge → Dexerion |
| --- | ---: | --- |
| Earlier 24-page pilot 1 | 1 | CPU 10,640.62 → 8,125.00 ms (**23.64% less**); elapsed 12.606 → 12.251 s; endpoint private resident RAM 229.75 → 240.25 MiB (**4.57% more**) |
| Earlier 24-page reverse-order pilot | 1 | CPU 10,796.88 → 9,140.62 ms (**15.34% less**); elapsed 12.389 → 12.685 s; endpoint RAM 259.23 → 236.25 MiB (**8.86% less**) |
| Paused repeated series, eligible page pair | 1 of planned 20 | CPU 12,937.50 → 7,843.75 ms (**39.37% less**); elapsed 13.761 → 11.935 s (**13.27% less**); RAM below |
| Earlier matched WebGL pilot only | 1 | Live Intel 3D busy time 62.5628 → 88.5047 ms (**41.47% more**); both quiet brackets 0 ms and both rendered the same 120 frames in about 6.54 s |
| Paused repeated series, eligible WebGL pairs | 0 of planned 20 | No comparison or average from this series |

| Private resident RAM after the eligible repeated navigation pair | Edge (MiB) | Dexerion (MiB) |
| --- | ---: | ---: |
| 0 s | 228.05 | 241.00 |
| 10 s | 193.94 | 200.13 |
| 30 s | 155.71 | 152.57 |
| 60 s | 149.11 | 150.75 |

Three attempts were recorded for each repeated workload before pause. One navigation pair was eligible; two were excluded for lost foreground (one had a valid but unmatched Dexerion arm). Three GPU pairs were excluded: job-population change at the quiet boundary, fixture foreground not settling, and loss of owned foreground during job settle. Do not treat invalid or missing measurements as zero. An eight-collected-process vs six-collected-process result is workload-specific, not a general process-count claim. The power target is open: no validated energy-meter capability was available on this machine.

## Next optimization work, in order

1. **Qualify the bench, then measure the actual E-dev baseline.** Once testing is authorized again, use a separate approved disposable Windows account or isolated VM for the exact packaged build. Do not start the packaged build under an ordinary user account: startup can change registered browser commands even with a disposable profile. Retain artifact pins, synthetic profiles, foreground ownership, and WebGL process/engine checks. Retake the E-dev baseline on the same hardware before attributing any Edge comparison to E-dev. Do not weaken a gate just to fill a cell.
2. **Resolve the GPU counter and foreground holds, then replicate the WebGL finding.** Separate live process turnover from steady hardware work. Match content, viewport, DPR, frame count and dwell times. If the observed 3D cost persists, compare an idle page, static canvas, and the same WebGL draw loop, then attribute browser compositor/render/wakeups with owned-process traces. Keep actual decode, inactive tabs, software fallback and hardware paths separate. Do not change adaptive graphics defaults or trade away visuals, video, compatibility or foreground response merely to lower a counter.
3. **Investigate foreground/navigation CPU and actual visual response together.** Higher-priority source leads are repeated suggestion overlay attach/detach while typing, full shell-state payloads on navigation-related events, and deferred history/top-sites save work near navigation. Trace first correct frame or settled visible state alongside CPU, at typical and stressed profile sizes. Prefer a small coalescing or batching change only if it preserves result order, user-visible transitions, persistence and error behavior. In particular, check whether changes move cost into the next interaction rather than removing it.
4. **Treat RAM as a trajectory, not a favorable snapshot.** Compare private resident RAM at a fixed interval after identical foreground work; retain renderer lifetimes and tab counts. For inactive workspaces and secondary window teardown, verify content IDs and process generations at scheduled offsets without keeping strong references. Pooled/shared processes after content teardown are not proof of a leak. Do not discard an eligible session to win a benchmark.
5. **Measure the effect of one change at a time.** Compare original vs candidate as well as Edge, 20 eligible pairs per workload when approved, counterbalance browser/arm order, save arithmetic means and spread and all holds. Include common workloads beyond this synthetic navigation and WebGL pair: typing/loading, multiple active/idle tabs, workspace switching, video and editor/tool paths. Confirm visual fidelity, reliable defaults, camera/mic consent and browser functionality. Do not claim success without repeatable improvements at comparable response time/render quality and no meaningful regression.

### Already measured, but not native browser wins

On exact E-dev `8e82dcd`, the earlier offline QA passed 441 Python cases and 1,089 Node cases (four expected Windows-only Node skips), and parsed 280 JS plus 23 inline scripts. These were cloud/offline checks; they do not certify Windows release behavior or resource gains. Source-level experiments on Linux Node with generated data:

- **History persistence:** 502 vs 5,000 saved entries (about 68 KB vs 675 KB), identical newest entries used by suggestions and identical top-sites content. Encoding-only median additional CPU about **0.98 ms**. Full save paired CPU median about **+1.29 ms** with overlap in same-size noise; wall-time sample ranged **−10 to +14 ms** and is inconclusive. Do not ascribe a whole-browser spike to this component without native timing.
- **Local suggestions `buildSuggestLocal`:** attributable `.flat()` prepass grows with bookmarks even when a cap would end scanning early. Representative late/miss medians at 250 entries were about **24 µs**, at 5,000 about **0.43 ms**, and at 10,000 about **0.9 ms**; result outputs matched the controls. This is a stress-path lead, not evidence of an ordinary Windows browser lag. Preserve ordering and limits if changing it.
- **Detached WebContents / overlay handling:** source investigation only; verify real lifetimes and visible response before calling anything a leak or optimization. Avoid forcing garbage collection or retiring shared processes as a proxy for a fix.

## Reproducer reference and safety

The [redacted reference directory](2026-12-13-windows-benchmark-reference/) preserves the local 20-pair orchestrator, navigation/retained-RAM fixture, WebGL fixture/collector, and guarded Electron bootstrap. The `.txt` suffix and invalid host/root/GPU placeholders are deliberate: these are **review-only** copies; nothing here is wired into CI or starts on checkout. The measured copies remain retained separately. The packaged Windows launcher and unreviewed early scripts are intentionally not included.

When the owner authorizes a new run:

1. Work in a new private scratch directory, never a real browser profile. Acquire the exact verified inputs (or declare new baselines). Recreate the reviewed support-layout under an approved private work root: `dexerion-source/experiments/cloud-triad-windows/win32_native.py`, `built-s-c5958fe/win-unpacked/resources/app.asar`, a separate official runtime in the scratch tree, and the separate guard package. Substitute only the approved host, scratch/work path, and independently qualified GPU adapter LUID. Review and pin the hashes of the newly prepared fixtures/guard in the orchestrator; the as-run hash gates deliberately do not accept the redacted copies. Do not disable gates or Python assertions.
2. Run a **no-product** guard probe first: exact digest and runtime, `app.isPackaged === false`, `process.defaultApp === true`, exact isolated user/session/crash paths, no entry-point load. Validate actual synthetic profile/fixture receipts before using any warm profile. The reference harness expects earlier Edge visible/warm and both eligible navigation seed receipts; on a fresh workspace rebuild those through an actual qualifying pilot, do not fabricate receipts. These script names, seed contracts and profile names are visible in the reference copies.
3. Launch only owned test processes. The collector records whole-owned-job process CPU time, exact CSS viewport, request count, and private working set; the WebGL arm also checks stable observed GPU PID creation epochs and pre/post render view. Any loss of owned foreground, missing fixture signal, changed inputs, process membership ambiguity or clock mismatch is a hold. Verify ordinary installed handlers and defaults remain unchanged; never rewrite them as part of the experiment.
4. Run the 24-page plus timed RAM workload and the 120-frame WebGL workload separately, reversing first browser by eligible pair. Keep pilot, failed and unmatched arms outside the repeated average. To pause an already approved local batch, the runner checks its scratch-local `stop.txt` before new arms; it finishes closing the already-running owned arm. Preserve the existing stop flag and receipts. Report actual counts and limitations, never an automatic release decision.
