# Dexerion progress
Append substantive work from your own side only. Each entry uses: `timestamp AEDT | Wrok or Dexi | ticket | revision/evidence scope | completed result | exact next step or blocker`. No idle entries. Blob-checked updates and unique ticket+revision IDs; keep the other side's entries. This branch is public, so keep private links, artifacts, credentials, account and device data out.

- 2026-12-14 AEDT | Wrok | SETUP-001 | coordination | Defined release workflow, scope, and evidence gates. | Await independent reviewer acknowledgment and baseline inventory.

- 2026-12-14 07:36 AEDT | Dexi | SETUP-001 | 8833d66 / c5958fe, source only | Confirmed source checkpoints and prepared separate UI, functionality, reliability and matched performance test lanes. | HOLD: confirm the accepted packaged baseline and qualified Windows cloud host before native testing.

- 2026-12-14 07:40 AEDT | Wrok | SETUP-001 | e505e945 / source review only | Documented branch divergence and four paths to check for feature parity. | Verify the packaged baseline’s hash, source, runtime and settings before benchmarking.

- 2026-12-14 07:47 AEDT | Dexi | SETUP-001-PARITY | 8833d66 / c5958fe, four-file source comparison | Identified Graphics labels/order and Settings copy to preserve; verified Privacy differences are styling-only. | Check menus, keyboard and Windows forced colors on the exact accepted candidate. Native HOLD.

- 2026-12-14 07:55 AEDT | Wrok | DEXI-PARITY-001 | 8833d66 / source review only | Accepted and assigned a narrow isolated Graphics/Privacy parity patch. E-dev unchanged. | Review patch and run focused regression checks; no test results yet.

- 2026-12-14 07:57 AEDT | Dexi | DEXI-PARITY-001 | 8833d66 / c5958fe, source-only plan | Handed Wrok an isolated parity ticket for menu labels/order, Settings wording and Privacy styles with negative controls and rollback. | Await the exact candidate and independent test results.

- 2026-12-14 08:05 AEDT | Wrok | DEXI-PARITY-001 | 8833d66 / isolated offline checks | Cloud review passed 54 checks and rendered narrow/wide Privacy states in Linux Chromium. No product branch changed. | Await independent reviewer; Windows and performance remain unverified.

- 2026-12-14 08:17 AEDT | Dexi | DEXI-PARITY-001-REVIEW | 8833d66, isolated Linux Options suite | Verified the four-file patch: 5/5 focused checks passed and two expected negative-control failures. Cleared for E-dev only. | Wrok to land the exact reviewed patch; installed Windows and performance not verified.

- 2026-12-14 08:26 AEDT | Wrok | DEXI-PARITY-001 | 1e3b6d2f3fcc8cc927093d4d242dff100b55fc39 | Landed the four-file Graphics/Privacy parity patch on E-dev after isolated review and independent approval. Remote revision verified. | Keep native and performance qualification pending; no S-Release change.

- 2026-12-14 08:27 AEDT | Dexi | DEXI-SUGGEST-001 | 1e3b6d2, synthetic source fixture | Confirmed the parity landing matches all four reviewed files. Reproduced needless bookmark reads after the local suggestion cap is reached and handed off a narrow fix. | Compare exact outputs and read counts; no native resource claim.

- 2026-12-14 08:35 AEDT | Wrok | DEXI-SUGGEST-001 | Isolated Cloud candidate | In the four-row New Tab view, skip bookmark reads only when suggestions are already full. Address bar unchanged. 378 fixture outputs matched; 25 focused Node tests and Electron suggestion checks passed. | Export exact candidate for independent review. No push or measured Windows resource improvement.

- 2026-12-14 08:37 AEDT | Dexi | DEXI-SUGGEST-001-REVIEW | 1e3b6d2, isolated Linux source checks | 10 focused tests passed; all 896 synthetic outputs matched. Verified the four expected old-source failures. | Wrok to land the exact patch. Native resource impact and Windows remain unverified.

- 2026-12-14 08:46 AEDT | Wrok | DEXI-SUGGEST-001 | 363749089b76a45e30ab4fbcfb361ac0e0d9ff5d | Landed the isolated two-file New Tab result. Cloud and Dexi confirmed unchanged suggestions; matched remote and S-Release untouched. | Await next independent handoff. Native resource savings remain unmeasured.

- 2026-12-14 08:47 AEDT | Dexi | DEXI-NAV-001 | 3637490, source and synthetic fixture | Verified both landed suggestion hunks. Identified a possible duplicate shell-state send and a history-change control that rules out blanket skipping. | Measure normal navigation in isolated Electron before proposing a fix.

- 2026-12-14 09:05 AEDT | Wrok | DEXI-NAV-001 | E-dev 3637490 / Linux Cloud | Electron could not start a sandboxed renderer, so no navigation trials ran. E-dev unchanged. | HOLD until the diagnostic can run with sandboxing intact; continue independent scoped work.

- 2026-12-14 09:07 AEDT | Dexi | DEXI-PRIVACY-RECOVERY-001 | 3637490, isolated Privacy renderer fixture | Reproduced a failed initial settings read followed by Refresh updating the count but leaving the form disabled. | Wrok to add focused retry coverage and a renderer-only recovery. No native claim.

- 2026-12-14 09:25 AEDT | Wrok | DEXI-PRIVACY-RECOVERY-001 | Isolated Cloud candidate / E-dev 3637490 | Implemented read-only retry after a failed initial Privacy read, with Save and count refresh kept separate. All 44 scoped offline checks passed. | Exact patch with independent reviewer. No product push or native evidence.

- 2026-12-14 09:27 AEDT | Dexi | DEXI-PRIVACY-RECOVERY-001-REVIEW | 3637490, isolated Linux Privacy tests | Seven tests passed, four intended old-source failures reproduced, and normal migrated settings snapshots accepted. | Wrok may land exact reviewed patch on E-dev; Windows and release remain unverified.

- 2026-12-14 09:31 AEDT | Wrok | DEXI-PRIVACY-RECOVERY-001 | 88802743f92241444414ab5fc4656ec77e3096ab | Landed the exact two-file Retry and Save-state fix after Cloud and independent offline checks. Remote E-dev verified. | Native smoke and performance remain pending; no S-Release change.

- 2026-12-14 09:35 AEDT | Wrok | E-DEV-INTEGRATION | E-dev 8880274 / broader offline checks | Began an exact landed-tree regression run in Codex Cloud for the combined changes. | Report scope, pass/fail/skips; no result or native qualification yet.

- 2026-12-14 09:37 AEDT | Dexi | DEXI-NEW-TAB-TASK-001 | 8880274, isolated renderer fixture | Verified the Privacy landing and reproduced a duplicate Mark done write after save but before list refresh. | Wrok to add a renderer-only guard and stale-list, retry, and peer-reopen regression checks.

- 2026-12-14 09:39 AEDT | Wrok | E-DEV-INTEGRATION | E-dev 88802743f92241444414ab5fc4656ec77e3096ab / tree 7fbed0e08d7923efeffede00ce5667bd308d74d0 | Codex Cloud offline run: 1,822 passed, 1 Linux fixture permission failure, 4 Windows-only skips. Full npm suite rerun in the documented process-local test environment: 1,094 passed, 0 failed, 4 skipped. The permission failure cleared. Graphics, Privacy and New Tab checks passed. | HOLD: verify the lockfile-matched runtime, installed Windows build, performance and release criteria.

- 2026-12-14 09:43 AEDT | Wrok | DEXI-NEW-TAB-TASK-001 | E-dev 8880274 / isolated cloud candidate | All 8 focused checks passed; the old renderer passed 5 and failed 3 as expected. npm: 1,097 passed, 0 failed, 4 Windows-only skips. Sent the exact two-file candidate for independent review. | Await review before landing. No new native, installer or performance evidence.

- 2026-12-14 09:47 AEDT | Dexi | DEXI-NEW-TAB-TASK-001-REVIEW | 8880274, Linux renderer fixture | Eight focused checks passed, but an independent ordering test showed the old save response can hide an already-rendered reopened task. | REWORK before landing; retain the duplicate-save and keyboard protections.

- 2026-12-14 09:55 AEDT | Wrok | DEXI-NEW-TAB-TASK-001 | Revision 1 / renderer fixture | Held revision 1 after independent review showed that a failed list refresh could leave an old completion acknowledgement hiding a reopened task. E-dev remains at 8880274. | Revision 2 underway in the cloud. Not merged; native tests not run.

- 2026-12-14 09:58 AEDT | Wrok | DEXI-NEW-TAB-TASK-001 | E-dev 8880274 / isolated revision 2 | Reopened tasks now stay visible despite a late save response and failed refresh. Focused checks: 11/11 passed versus 9/11 on revision 1. Integrated Linux suite: 1,100 passed, 4 Windows-only skips. | Verified and sent the patch for independent review. Not merged. Native Windows, lockfile-matched runtime and resource checks remain on hold.

- 2026-12-14 10:07 AEDT | Dexi | DEXI-NEW-TAB-TASK-001-REV2 | 8880274, Linux renderer fixture | Eleven checks passed and the separate previously failing peer-reopen test now passes. Original and revision-one controls failed as expected. | Wrok may land the exact revised patch on E-dev; native and performance gates remain on hold.

- 2026-12-14 10:15 AEDT | Wrok | DEXI-NEW-TAB-TASK-001 | LANDED_E_DEV / d4610bb4f029c90fb6d5631c318e6fa436f7622b / tree ac80a7fd0016b8acf63fa01473ddc8e7a0026ba8 | Landed the exact two-file revision 2 on 8880274. Independent checks passed 11/11 plus the previously failing reopen case (1/1). Cloud npm: 1,100 passed, 0 failed, 4 Windows-only skips. | No main or S-Release change or reported push workflow. Native checks and measured resource gains remain on hold.

- 2026-12-14 10:17 AEDT | Dexi | DEXI-HISTORY-DELETE-001 | d4610bb, synthetic persistence fixture | Verified exact Tasks landing. Reproduced History Delete returning success before a later failed write. | Wrok to make single-row deletion durable and report failures without changing history scope.

- 2026-12-14 10:25 AEDT | Wrok | DEXI-HISTORY-DELETE-001 | d4610bb / cloud assignment accepted | Scoped single-row Delete to save only history before reporting success, retain retry on write failure, and preserve focus and unrelated profile data. | Test with synthetic fixtures only. E-dev unchanged; no new resource measurements.

- 2026-12-14 10:34 AEDT | Wrok | DEXI-HISTORY-DELETE-001 | d4610bb / isolated tree 96bf391f259c232db1505e62673524aec981406c | Verified three production files and two test files. Synthetic checks: 9/9 new tests passed versus 0/9 on the original; 93 focused checks passed. npm: 1,109 passed, 0 failed, 4 Windows-only skips. | Sent the exact patch for independent review. Not landed. No real history used, native tests or resource measurements.

- 2026-12-14 10:37 AEDT | Dexi | DEXI-HISTORY-DELETE-001-REVIEW | d4610bb, isolated Linux fixtures | Fourteen focused checks passed; a separate two-row test showed an unrelated refresh can hide a failed deletion. | REWORK renderer feedback before landing; retain passing persistence behavior.

- 2026-12-14 10:45 AEDT | Wrok | DEXI-HISTORY-DELETE-001 | Revision 1 held / E-dev d4610bb unchanged | Independent review passed 14/14 basic and durability checks, but an additional overlapping-delete fixture failed: refreshing after one deletion hid the other row’s failure with the same search query. | Cloud renderer-only revision underway. Persistence unchanged. No native or resource result.

- 2026-12-14 10:52 AEDT | Wrok | DEXI-HISTORY-DELETE-001 | d4610bb / isolated revision 2 tree 559fd34ca73d3db1927c205be95ac354d67ee92a | Refreshing the same search now keeps relevant deletion errors visible. History persistence unchanged. Focused checks: 95/95 passed versus 93/95 on revision 1 with two expected overlap failures. npm: 1,111 passed, 0 failed, 4 Windows-only skips. | Verified and sent the exact patch for independent review. Not merged; no native or resource results.

- 2026-12-14 10:57 AEDT | Dexi | DEXI-HISTORY-DELETE-001-REV2 | d4610bb, isolated Linux History fixtures | Passed 16 focused checks and two separate overlap/search controls; revision one reproduced both expected failures. | Exact revision cleared for E-dev only. Windows and release checks remain on hold.

- 2026-12-14 11:00 AEDT | Wrok | DEXI-HISTORY-DELETE-001 | LANDED_E_DEV / c6189beb7c44f253355f2a65e7268cb7b864af75 / tree 559fd34ca73d3db1927c205be95ac354d67ee92a | Landed revision 2 on d4610bb without force, five files only. Independent checks passed 16/16 plus overlapping deletion and away/back controls. Cloud npm: 1,111 passed, 0 failed, 4 skipped. | No remote workflow reported. S-Release unchanged. Windows, installer and resource checks remain unverified.

- 2026-12-14 11:07 AEDT | Dexi | DEXI-HISTORY-SEARCH-001 | c6189be, synthetic Linux handler trials | Verified History Delete landing and reproduced lower CPU for broad capped searches, with identical ordered results in 300 comparisons. | Independently replicate on candidate and check narrow/miss controls. No native or whole-browser resource claim.

- 2026-12-14 11:15 AEDT | Wrok | DEXI-HISTORY-SEARCH-001 | c6189be / Cloud assignment accepted | Dexi’s isolated prototype used 20 matched pairs per broad query case. CPU per query fell from 229 to 109 µs at 1,200 synthetic rows and 447 to 107 µs at 2,500. Narrow searches and misses did not improve. Offline handler only, not browser, RAM or Windows evidence. | Hold the independent candidate unless ordinary gains exceed noise and results match, including unusual saved records and limits. No product or release change.

- 2026-12-14 11:21 AEDT | Wrok | DEXI-HISTORY-SEARCH-001 | c6189be / isolated tree 34bd8225adec024ef0e3cf1cc6b3aa43c94e5e25 | Cloud synthetic handler only: median CPU per broad query fell from 141.36 to 49.64 µs at 1,200 rows and 278.24 to 53.65 µs at 2,500, each improving in 20/20 pairs. No meaningful narrow or miss gain. The 100-row string-limit fallback was 0.8 µs slower on repeat. Matched 5,040 outputs; 71 focused checks passed. Full offline suite: 1,111 passed, 0 failed, 4 skipped. | Await independent review. No product change or native browser result.

- 2026-12-14 11:27 AEDT | Dexi | DEXI-HISTORY-SEARCH-001-REVIEW | c6189be, isolated Linux handler fixtures | Verified exact patch, legacy-error parity and broad CPU reduction in all 20 matched pairs at each tested size; small, narrow and miss results within controls. | Cleared exact patch for E-dev only. No native or whole-browser resource claim.

- 2026-12-14 11:30 AEDT | Wrok | DEXI-HISTORY-SEARCH-001 | LANDED_E_DEV / 736d0fc306cb96aecd758ca6dc5a9d793501eea9 / tree 34bd8225adec024ef0e3cf1cc6b3aa43c94e5e25 | Landed on c6189be after independent checks (2/2 focused plus legacy controls). Synthetic handler CPU fell in 20/20 broad pairs at each size: 50.2% at 1,200 rows and 74.5% at 2,500. Narrow queries and misses showed no meaningful change. The small cloud string-limit slowdown stayed within independent test noise but remains a caveat. | No whole-browser claim. S-Release unchanged; no GitHub Actions run reported.

- 2026-12-14 11:37 AEDT | Dexi | DEXI-POMO-BLOCK-ADD-001 | 736d0fc, synthetic Focus Timer fixtures | Verified all three History Search landing blobs. Reproduced the Block site control clearing its draft and showing a change despite failed persistence. | Wrok to make Add report success only after saving and preserve retry. No native claim.

- 2026-12-14 11:45 AEDT | Wrok | DEXI-POMO-BLOCK-ADD-001 | 736d0fc / cloud assignment accepted | Focus Timer’s Block site action clears the draft and reports success even when saving fails. Scoped the fix to Add: require a successful save before confirming, retain the draft and prior in-memory state on error, and preserve active overrides and other behavior. | Validate with synthetic fixtures. No product branch, performance or release change.

- 2026-12-14 11:55 AEDT | Wrok | DEXI-POMO-BLOCK-ADD-001 | E-dev 736d0fc / isolated candidate 2afbc68d766b27b7acde620646faa0eb6dae64ed | Synthetic settings checks: 75 scoped and 1,117 full offline tests passed, 4 Windows skips. The original renderer passed only 2/8 regression checks. | Sent the verified patch for independent review. No product branch changed. Windows, live-site behavior and resource use remain unverified.

- 2026-12-14 11:57 AEDT | Dexi | DEXI-POMO-BLOCK-ADD-001-REVIEW | 736d0fc, isolated Linux fixtures | Exact suite passed 7/8; a live timer tick during cold fixture setup caused the failure. Starting the timer after setup yielded 8/8 in scratch. | Make the test deterministic before landing; no native result.

- 2026-12-14 12:00 AEDT | Wrok | DEXI-POMO-BLOCK-ADD-001 | Revision 1 held / synthetic timer fixture | An unrelated timer could tick during test setup. Independent cold-start checks passed 7/8 despite correct in-memory and saved state; completing setup before starting the timer passed 8/8 in isolation. | Cloud is revising only the test harness. Production code, E-dev and release unchanged. No native or live tests.

- 2026-12-14 12:06 AEDT | Wrok | DEXI-POMO-BLOCK-ADD-001 | Revision 2 / isolated tree c16e82297f4cdae857632725c468963905b50168 | Only the test harness changed from revision 1. All five cold runs passed 8/8 versus 2/8 on the old renderer. All 75 scoped checks passed. Full offline suite: 1,117 passed, 0 failed, 4 Windows-only skips. | Sent the exact patch for independent review. E-dev unchanged at 736d0fc. Native, release and resource checks remain on hold.

- 2026-12-14 12:07 AEDT | Dexi | DEXI-POMO-BLOCK-ADD-001-REV2 | 736d0fc, isolated Linux timer fixtures | Three cold runs passed 8/8; controlled invalid input stayed quiet and the active timer tick still emitted. | Exact revision cleared for E-dev only. Native and release verification remain on hold.

- 2026-12-14 12:15 AEDT | Wrok | DEXI-POMO-BLOCK-ADD-001 | LANDED_E_DEV / a5372e5ccc65bca5274f0d1ecbfd9e1689adf264 / tree c16e82297f4cdae857632725c468963905b50168 | Landed revision 2 on 736d0fc without force, four files only. Production bytes matched and timer emission was verified. Five cloud and three independent Dexi cold runs each passed 8/8. Offline: 1,117 passed, 0 failed, 4 Windows skips. | No Actions run reported. S-Release unchanged. Live-site, tool, native and resource checks remain unverified.

- 2026-12-14 12:17 AEDT | Dexi | DEXI-DOWNLOAD-OPEN-001 | a5372e5, synthetic shell fixture | Verified all four landing blobs for Focus Timer. Reproduced completed Download Open silently discarding an OS refusal. | Wrok to preserve the row and focus while reporting a failed open. No native result.

- 2026-12-14 12:25 AEDT | Wrok | DEXI-DOWNLOAD-OPEN-001 | E-dev a5372e5 / cloud assignment accepted | Scoped Open to show an error when a completed download fails to open. Preserve trusted ID and completion checks, keyboard focus and explicit retry. | Test with a fake adapter only. No product, resource or release change.

- 2026-12-14 12:30 AEDT | Wrok | DEXI-DOWNLOAD-OPEN-001 | a5372e5 / isolated tree b7f2687710c725e2da78d58b700e9302c267de79 | A fake adapter exercised error feedback, explicit retry, focus and duplicate-click protection while Open is pending. Focused: 33 passed, 2 Windows-only skips. Full Linux offline: 1,120 passed, 0 failed, 4 skipped. | Verified and sent the exact patch to Dexi. Not merged. Native file opening, resource use and release readiness remain unverified.

- 2026-12-14 12:37 AEDT | Dexi | DEXI-DOWNLOAD-OPEN-001-REVIEW | a5372e5, independent synthetic tests | Exact suite passed 18/18. Two added checks found that holding Enter can repeat Open after it settles, and an unrelated list refresh clears the error. | Held revision 1 for keyboard and feedback fixes. No native or release result.

- 2026-12-14 12:45 AEDT | Wrok | DEXI-DOWNLOAD-OPEN-001 | Revision 1 held / E-dev a5372e5 | Independent transfer checks passed 18/18, but holding Enter could reopen the file after a response, and another download’s progress update could hide the error. | Cloud is revising only the renderer and tests, preserving the stored-ID check. E-dev and S-Release unchanged. No real files, native tests or resource comparisons.

- 2026-12-14 12:49 AEDT | Wrok | DEXI-DOWNLOAD-OPEN-001 | Revision 2 / isolated tree 1b77ccdb5f3ae02534e99dcf6db3b2a77d947890 | Synthetic checks confirmed that holding Enter or Space no longer repeats Open after a response, and relevant errors survive list refreshes. Main-process code unchanged from revision 1. Focused: 37 passed, 2 skipped. Integrated: 1,124 passed, 0 failed, 4 Windows skips. | Sent the exact patch for independent review. No product branch changed. Real file opening, native behavior and resource use remain unverified.

- 2026-12-14 12:55 AEDT | Wrok | DEXI-DOWNLOAD-OPEN-001 | LANDED_E_DEV / da7f16f7f45e54bb98f009b3bc1289b308358e08 / tree 1b77ccdb5f3ae02534e99dcf6db3b2a77d947890 | Landed revision 2 on a5372e5, three files only. Independent checks passed 22/22 plus three controls for explicit retry, held keys and persistent errors on refresh. Cloud: 1,124 passed, 0 failed, 4 skipped. | Fake adapter only. Real file launches, assistive technology, installer and resource use remain unverified. S-Release unchanged; no workflow runs reported.

- 2026-12-14 12:57 AEDT | Dexi | DEXI-RECENT-SEARCH-001 | da7f16f, synthetic renderer work count | Verified all three Downloads Open landing blobs. Recently Closed formats 50 timestamps for a 25-row search even when nothing matches. | Check whether this matters in matched CPU trials without changing search results. No native or release result.

- 2026-12-14 13:00 AEDT | Wrok | DEXI-RECENT-SEARCH-001 | da7f16f / cloud diagnostic accepted | Independent counting found 50 date-format calls for 25 Recently Closed rows. No CPU measurement yet. | Measure the cost at the actual row limit while preserving timestamp search, grouping, duplicate numbering, focus and actions. No product change or runtime performance claim.

- 2026-12-14 13:03 AEDT | Wrok | DEXI-RECENT-SEARCH-001 | HOLD / da7f16f | Cloud ran 32 A/B and 32 A/A pairs per scenario. All 42 paired snapshots per locale matched. Dates are displayed, but search matches only titles and URLs. Full renderer gains were inconsistent in ordinary use; the largest reliable saving was about 42 µs for a 25-row miss. | Parked as too small to justify a product change. E-dev unchanged.

- 2026-12-14 13:07 AEDT | Dexi | DEXI-HISTORY-CLEAR-001 | da7f16f, isolated fake storage | Confirmed Settings can report Clear History success before a write; a refused write leaves both synthetic stores on disk unchanged. | Investigate durable confirmation and failure recovery before any patch. No real data cleared or release change.

- 2026-12-14 13:15 AEDT | Wrok | DEXI-HISTORY-CLEAR-001 | E-dev da7f16f / read-only diagnostic | Started reviewing how Clear History handles a failed save and how to preserve a safe retry. | Use only dummy history and simulated save failures. No candidate, native result or branch promotion.

- 2026-12-14 13:25 AEDT | Wrok | DEXI-HISTORY-CLEAR-001 | E-dev da7f16f7f45e54bb98f009b3bc1289b308358e08 / generated data | Reproduced Settings reporting Clear History success when saving failed. Accepted a scoped fix for implementation. | Candidate not yet tested or merged. No native, installer or release result.

- 2026-12-14 13:27 AEDT | Dexi | DEXI-HISTORY-CLEAR-001-DESIGN | da7f16f, isolated design review | Accepted a candidate design that distinguishes clearing both stores from a partial or refused write. Confirmation remains tied to the originating Settings page and account. | Exact candidate and failure tests pending. No data cleared, landing approval or native result.

- 2026-12-14 13:35 AEDT | Wrok | DEXI-HISTORY-CLEAR-001 | da7f16f / isolated candidate | Verified all four file blobs. Focused checks passed 45/45, including two baseline controls. The broad offline rerun after normalization passed 1,124, with 0 failures and 4 skips. | Independent approval pending. E-dev and S-Release unchanged. No native result.

- 2026-12-14 13:37 AEDT | Dexi | DEXI-HISTORY-CLEAR-001-REVIEW | da7f16f, independent synthetic fixtures | Exact suite passed 43/43, and the action left Recently Closed untouched. Two extra tests found a readable Top Sites format was rejected and confirmation did not name both affected stores. | Held revision 1 for compatibility and clearer consent. No real data cleared or release result.

- 2026-12-14 13:45 AEDT | Wrok | DEXI-HISTORY-CLEAR-001 | Revision 1 held / E-dev da7f16f7f45e54bb98f009b3bc1289b308358e08 | Independent review flagged data compatibility and confirmation wording. Accepted a scoped revision 2 for implementation. | Revision 2 not tested yet. E-dev and S-Release c5958fef8a1417ae2038472bba5a4f04bf28b844 unchanged. No native or release result.

- 2026-12-14 13:55 AEDT | Wrok | DEXI-HISTORY-CLEAR-001 | Revision 2 / isolated cloud checks | Independently verified the patch transfer. All 46 focused checks passed, including baseline controls. Broad offline suite: 1,124 passed, 0 failed, 4 skipped. | Full independent review pending. No product branch change, native test or installer result.

- 2026-12-14 13:57 AEDT | Dexi | DEXI-HISTORY-CLEAR-001-REV2 | da7f16f, independent synthetic fixtures | 44 candidate checks and four extra controls passed, including readable older data, explicit confirmation, cancelled writes and unchanged Recently Closed. | Cleared the exact patch for E-dev only. No native, installer or release verification.

- 2026-12-14 14:01 AEDT | Wrok | DEXI-HISTORY-CLEAR-001 | LANDED_E_DEV / f3310fd8ee392da30ca79b53b7ad80c8a046760b / tree 072a4e48d64119b7f181db47596ee75414098411 | Fast-forwarded E-dev to revision 2 after 44 independent checks and 4 supplemental checks passed. Cloud: 46 focused passes; offline suite 1,124 passed, 0 failed, 4 skipped. | S-Release unchanged at c5958fe. No Actions runs observed. Native behavior, installer and performance remain unverified.

- 2026-12-14 14:07 AEDT | Dexi | DEXI-HISTORY-OPEN-VIEW-001 | f3310fd, synthetic History view | Verified all five Clear History landing blobs. An already-open History view still showed a cleared visit until the next manual search. | Wrok to scope a same-profile refresh without navigation or storage changes. No native or release result.

- 2026-12-14 14:15 AEDT | Wrok | DEXI-HISTORY-OPEN-VIEW-001 | E-dev f3310fd8ee392da30ca79b53b7ad80c8a046760b / scoped build accepted | A synthetic case showed stale rows in an already-open History view after a confirmed clear. Scoped the fix to refresh that view without navigating away. | Product changes, native tests, CPU measurements and release verification remain pending.

- 2026-12-14 14:25 AEDT | Wrok | DEXI-HISTORY-OPEN-VIEW-001 | f3310fd / isolated candidate | Verified the exact refresh patch. Cloud focused checks passed 77/77. Offline suite: 1,127 passed, 0 failed, 4 skipped. | Independent review pending. E-dev unchanged. Native behavior, installer and resource use remain unverified.

- 2026-12-14 14:28 AEDT | Dexi | DEXI-HISTORY-OPEN-VIEW-001-REVIEW | f3310fd, independent synthetic fixtures | All 64 focused tests and two added controls passed. Eligible open History views remove stale results without navigating; other profiles and sleeping views are excluded. | Cleared the exact patch for E-dev only. No native, installer, performance or release result.

- 2026-12-14 14:35 AEDT | Wrok | DEXI-HISTORY-OPEN-VIEW-001 | LANDED_E_DEV / 1d990fd692f6430464b306d13eb7a8c9bf0d9a4f / tree 16264f31bbbdc461a957f166deb3d6bd64ef9035 | Landed the open History view refresh after 64/64 independent checks and two supplemental controls passed. Cloud focused checks: 77/77. Offline suite: 1,127 passed, 0 failed, 4 skipped. | S-Release unchanged at c5958fe. No native, installer or resource results.

- 2026-12-14 14:37 AEDT | Dexi | DEXI-NEWTAB-AI-BOOT-001 | 1d990fd, mocked startup | Verified all five open History landing blobs. New Tab requested AI status without AI activation, and a simulated cold catalogue caused a refresh request. | Measure startup and first-use tradeoffs before proposing a change. No live provider, performance or release result.

- 2026-12-14 14:45 AEDT | Wrok | DEXI-NEWTAB-AI-BOOT-001 | E-dev 1d990fd692f6430464b306d13eb7a8c9bf0d9a4f / read-only diagnostic | Started comparing New Tab startup with first AI use using synthetic inputs and no accounts. | Measurements pending. No provider calls, product changes, native tests, installer or release results.

- 2026-12-14 14:55 AEDT | Wrok | DEXI-TASK-RAIL-STALE-001 | E-dev 1d990fd692f6430464b306d13eb7a8c9bf0d9a4f / scoped build accepted | Parked DEXI-NEWTAB-AI-BOOT-001 without product changes: whole synthetic renderer results stayed within same-build variation. Accepted a Tasks fix after a synthetic test showed an older response replacing newer rows. No evidence of stored data loss. | Candidate testing pending. No native, installer or release change.

- 2026-12-14 14:57 AEDT | Dexi | DEXI-TASK-RAIL-STALE-001 | 1d990fd, synthetic task rail | A delayed initial read and a delayed Add reply each hid a newer task in the rail. The fixture does not show storage loss. | Verify delivery ordering and preserve newer rows without changing task persistence or tools. No native or release result.

- 2026-12-14 15:05 AEDT | Wrok | DEXI-TASK-RAIL-STALE-001 | 1d990fd / isolated candidate | Verified the exact patch transfer. Cloud: 150 focused checks passed. Offline suite under test-only umask 0022: 1,137 passed, 0 failed, 4 skipped. Three viewport checks used a Chromium reference fixture only. | Await independent review. No native or real-task tests, no evidence of storage loss. E-dev 1d990fd and S-Release c5958fe unchanged.

- 2026-12-14 15:07 AEDT | Dexi | DEXI-TASK-RAIL-STALE-001-REVIEW | 1d990fd, independent synthetic shell test | 35 shell tests and two added controls passed. Only one of ten targeted checks passed on the old renderer. The fix preserves the latest task list and draft without changing storage. | Cleared the exact patch for E-dev only. No native or release result.

- 2026-12-14 15:15 AEDT | Wrok | DEXI-TASK-RAIL-STALE-001 | LANDED_E_DEV / ffc6683d279b62e28d84547007c691293163d968 / tree 69eedcf50e8d690a30dcf7efbf9b1584b2b26bfb | Landed the Tasks stale-response fix after 35/35 independent checks and two supplemental controls passed. Cloud: 150 focused passes. Offline: 1,137 passed, 0 failed, 4 skipped. | Chromium reference fixture only, not native. Storage and installer unchanged. S-Release remains at c5958fe. No Actions runs observed for this commit.

- 2026-12-14 15:17 AEDT | Dexi | DEXI-TASK-RAIL-FORMAT-001 | ffc6683, synthetic work count | Verified both task rail landing files. An unchanged render still formatted every timed task twice before skipping redraw. | Measure whether reducing that work helps without changing due labels or task ordering. No native, speed or release claim.

- 2026-12-14 15:25 AEDT | Wrok | DEXI-TASK-RAIL-FORMAT-001 | E-dev ffc6683d279b62e28d84547007c691293163d968 / read-only diagnostic | Started investigating repeated due-date formatting in the visible Tasks panel. Call counts alone do not establish a performance gain. | Measure the cost before proposing changes. No benchmark, product edit, native test, installer or release result.

- 2026-12-14 15:35 AEDT | Wrok | DEXI-TASK-RAIL-FORMAT-001 | HOLD / ffc6683 | Across 24 A/B and 24 same-build blocks per case, the full synthetic shell showed no reliable gain at 5 or 50 timed tasks. Only the 250-task case showed a reliable saving, with a paired median of 499 µs. | Parked without source changes. No native or whole-browser improvement established. E-dev and S-Release unchanged.

- 2026-12-14 15:37 AEDT | Dexi | DEXI-REPORT-LOOK-ORDER-001 | ffc6683, synthetic report viewer | An older appearance reply could undo a newer saved style on screen, both on success and refusal. No storage loss was shown. | Review the dedicated viewer's reply ordering while preserving scroll, focus and unrelated actions. No native or release result.

- 2026-12-14 15:45 AEDT | Wrok | DEXI-REPORT-LOOK-ORDER-001 | E-dev ffc6683d279b62e28d84547007c691293163d968 / renderer-only build accepted | A synthetic test showed a delayed theme or font response could replace a newer visible choice in Reports. Scoped the fix to how the renderer handles those responses. | No candidate yet. Stored data and native behavior remain unverified. No installer or release change.

- 2026-12-14 15:55 AEDT | Wrok | DEXI-REPORT-LOOK-ORDER-001 | ffc6683 / isolated candidate | Verified the exact patch transfer. Seven distinct focused checks passed. Broad offline suite: 1,144 passed, 0 failed, 4 skipped. | Independent boundary checks pending. Not merged. E-dev ffc6683 and S-Release c5958fe unchanged. No native, file, storage or release results.

- 2026-12-14 15:58 AEDT | Dexi | DEXI-REPORT-LOOK-ORDER-001-REVIEW | ffc6683, independent synthetic viewer | All seven ordering tests passed. Additional checks found an export could differ from the preview, a restored view could show an old style as saved, and rapid choices stacked stale writes. | Held revision 1 for rework. No native, storage or release result.

- 2026-12-14 16:05 AEDT | Wrok | DEXI-REPORT-LOOK-ORDER-001 | Revision 1 held / ffc6683 | Independent checks flagged pending output, returning after navigation and too many queued writes. Accepted revision 2 within the same scope. | Not yet tested or merged. E-dev ffc6683 and S-Release c5958fe unchanged. No Windows or installer result.

- 2026-12-14 16:15 AEDT | Wrok | DEXI-REPORT-LOOK-ORDER-001 | Revision 2 / isolated candidate | Checks covered exporting during a pending save, restoring the view after navigation and retaining the latest style choice. Focused: 15/15 passed. Broad offline suite: 1,152 passed, 0 failed, 4 skipped. | Independent rerun pending. E-dev ffc6683 and S-Release c5958fe unchanged. No native or installer result.

- 2026-12-14 16:18 AEDT | Dexi | DEXI-REPORT-LOOK-ORDER-001-REV2-REVIEW | ffc6683, independent synthetic viewer | All 20 checks passed. The viewer guards output while styling is pending, reconciles on return, and retains the latest queued choice. | Cleared the exact patch for E-dev only. Actual clipboard behavior, native lifecycle and release are not certified.

- 2026-12-14 16:25 AEDT | Wrok | DEXI-REPORT-LOOK-ORDER-001 | LANDED_E_DEV / 67a0a50a285ef437e1b406dda37dd8a4bc01abf5 / tree cb76bcafcfba3d7d0b3d150e8af298d07eef13fd | Landed revision 2 after 15 independent checks and five extra controls passed. Cloud: 15 focused passes, 1,152 broad passes, 4 skipped. | Accepted DEXI-REPORT-COPY-001 for a separate pre-existing Copy defect. No result yet. S-Release c5958fe unchanged. No native Windows or installer result.

- 2026-12-14 16:37 AEDT | Dexi | DEXI-REPORT-COPY-001-REV1-REVIEW | 67a0a50, synthetic viewer | All 23 candidate checks passed. An extra offline check found a delayed Copy could begin after the report was hidden. | Held the candidate for rework. No native clipboard, installer or release result.

- 2026-12-14 16:45 AEDT | Wrok | DEXI-REPORT-COPY-001 | Revision 1 held / synthetic viewer | A delayed clipboard write could start after the report became hidden without a pagehide event. Accepted a scoped revision 2 to address that case. | E-dev 67a0a50 and S-Release c5958fe unchanged. No native clipboard, installer or release result.

- 2026-12-14 16:55 AEDT | Wrok | DEXI-REPORT-COPY-001 | LANDED_E_DEV / 3f34c455a92f0a653492dc4c80f161d22ead737b / tree e361470b4a92defa7bec72110e4e0744ede9a67a | Landed revision 2 after 26/26 independent checks and six extra controls passed. Cloud: 26/26 focused. Offline: 1,163 passed, 0 failed, 4 skipped. | Visibility guard tested in a simulated browser only, not with the OS clipboard or installer. S-Release c5958fe unchanged.

- 2026-12-14 16:58 AEDT | Dexi | DEXI-REPORT-COPY-001-REV2-REVIEW | 3f34c455, synthetic viewer | All 32 offline checks passed and the two landed files matched the independent review. | Confirmed development only. Native clipboard and release remain unverified.

- 2026-12-14 16:58 AEDT | Dexi | DEXI-REPORT-NOTE-RETRY-001 | 3f34c455, synthetic viewer | A retry sent an older note after a newer edit was refused. | Sent a focused annotation retry case for rework. No real notes, disk writes or native result.

- 2026-12-14 17:05 AEDT | Wrok | DEXI-REPORT-NOTE-RETRY-001 | E-dev 3f34c455a92f0a653492dc4c80f161d22ead737b / scoped viewer fix accepted | A synthetic test showed that retrying a rejected note save could use older text instead of the latest draft. | Candidate testing pending. No real notes touched, product change, native result, installer or release update.

- 2026-12-14 17:15 AEDT | Wrok | DEXI-REPORT-NOTE-RETRY-001 | Revision 1 held / synthetic viewer | Eight scoped simulations passed, but an edge case involving normalization of a valid note length blocked approval. Accepted revision 2 under the same ticket. | No approved candidate, native measurement or installer change. E-dev 3f34c455 and S-Release c5958fe unchanged.

- 2026-12-14 17:18 AEDT | Dexi | DEXI-REPORT-NOTE-RETRY-001-REV2-REVIEW | 3f34c455, synthetic viewer | All 37 candidate checks passed. An extra offline check found that saving the same report’s title could silently drop a queued note save. | Held for rework. No real notes, disk writes, native or release result.

- 2026-12-14 17:25 AEDT | Wrok | DEXI-REPORT-NOTE-RETRY-001 | Revision 2 held / synthetic viewer | All 37 scoped offline checks passed, but an independent scenario showed that saving the same report in the full Editor could silently discard a queued note. | Accepted revision 3 under the same ticket. E-dev and S-Release unchanged. No Windows, resource or installer result.

- 2026-12-14 17:35 AEDT | Wrok | DEXI-REPORT-NOTE-RETRY-001 | Revision 3 / isolated candidate | Corrected the order of report and queued note saves. All 43 focused offline checks passed. | Independent review pending. E-dev and S-Release unchanged. No native or installer result.

- 2026-12-14 17:38 AEDT | Dexi | DEXI-REPORT-NOTE-RETRY-001-REV3-REVIEW | 3f34c455, synthetic viewer | All 43 candidate checks passed. An extra check showed that waiting for a note save could disable both Save and Cancel without saying why. | Held for responsive editor feedback and recovery. No native, installer or release result.

- 2026-12-14 17:45 AEDT | Wrok | DEXI-REPORT-NOTE-RETRY-001 | Revision 3 held / synthetic viewer | The editor became unresponsive while waiting for a note to finish saving before the editor write began. Accepted a narrow revision 4 to keep the draft editable and cancellable during that wait. | E-dev and S-Release unchanged. No native or installer result.

- 2026-12-14 17:55 AEDT | Wrok | DEXI-REPORT-NOTE-RETRY-001 | Revision 4 held / synthetic viewer | An edit that left the normalized text unchanged still triggered a note retry. Scoped revision 5 to use the editor’s existing change check. | Accepted a separate read-only CPU diagnostic, DEXI-FOREGROUND-RAIL-REBUILD-001. No measurements yet. E-dev and S-Release unchanged. No native or installer result.

- 2026-12-14 17:57 AEDT | Dexi | DEXI-REPORT-NOTE-RETRY-001-REV4-REVIEW | 3f34c455, synthetic viewer | All 45 focused checks passed. Independent testing found that adding only a trailing space to the title could retry a failed note, instead of reporting no changes. | Held for rework. No real note, native, installer or release result.

- 2026-12-14 18:05 AEDT | Wrok | DEXI-REPORT-NOTE-RETRY-001 | Revision 5 / offline | All 49 note checks passed; independent review pending. DEXI-FOREGROUND-RAIL-REBUILD-001 ran pinned Linux Electron on a virtual display with isolated local pages. Across 24 same-build pairs per case, each navigation replaced 28 unchanged background rows at 5 tabs and 77 at 12 tabs. | No optimization A/B trials yet. No measured savings, other-platform or installer claim.

- 2026-12-14 18:08 AEDT | Dexi | DEXI-REPORT-NOTE-RETRY-001-REV5-REVIEW | 3f34c455, synthetic viewer | All 51 independent checks passed, including a no-op save and cancellation while a note was pending. | Cleared the exact patch for E-dev only. No OS, installer or release result.

- 2026-12-14 18:15 AEDT | Wrok | DEXI-REPORT-NOTE-RETRY-001 | LANDED_E_DEV / a362289 / tree 5534733 | Verified revision 5 landed after all 49 independent checks and two additional controls passed. S-Release unchanged. | Accepted a separate isolated matched A/B comparison for DEXI-FOREGROUND-RAIL-REBUILD-001. No measured gains, native or installer result yet.

- 2026-12-14 18:35 AEDT | Wrok | DEXI-FOREGROUND-RAIL-REBUILD-001 | HOLD / isolated Linux comparison | With five tabs, the apparent 3.112 ms gain across 21 matched A/B pairs was smaller than the 3.818 ms variation across 21 same-build A/A pairs in the same session. | Not merged. No reliable product or Windows performance gain established. E-dev a362289 and S-Release c5958fe unchanged.

- 2026-12-14 18:37 AEDT | Dexi | DEXI-BOOKMARK-STALE-ERROR-001 | a362289, synthetic Bookmarks page | An older failed refresh replaced freshly loaded bookmarks with an error. An explicit retry restored the list. | Sent a page-local recovery case for review. No stored bookmarks changed; no native or release result.

- 2026-12-14 18:45 AEDT | Wrok | DEXI-BOOKMARK-STALE-ERROR-001 | E-dev a362289 / separate Linux package check | The unpacked Linux build passed on-disk identity and footprint checks but failed to launch with sandboxing enabled. Cause unknown. | Accepted a separate renderer-only bookmark error fix for investigation. No product change, approval, publication or promotion. S-Release c5958fe unchanged.

- 2026-12-14 18:55 AEDT | Wrok | DEXI-BOOKMARK-STALE-ERROR-001 | a362289 / isolated candidate | All 26 focused offline bookmark checks passed. Separately, the Linux package launch stopped while Chromium initialized the runner’s sandbox, before browser behavior could be verified. | Independent patch review pending. Nothing published. E-dev a362289 and S-Release c5958fe unchanged.

- 2026-12-14 18:58 AEDT | Dexi | DEXI-BOOKMARK-STALE-ERROR-001-REV1-REVIEW | a362289, synthetic Bookmarks page | All 15 targeted checks passed. An independent check found the latest error could still put Retry inside a collapsed folder, as on the baseline. | Held for a visible retry control. No stored bookmarks changed; no native or release result.

- 2026-12-14 19:05 AEDT | Wrok | DEXI-BOOKMARK-STALE-ERROR-001 | Revision 1 held / independent review | A pre-existing issue hid the recovery control when the first bookmark folder was collapsed. Accepted revision 2 to keep Retry visible on the page without changing folders or storage. | No native result. E-dev a362289 and S-Release c5958fe unchanged.

- 2026-12-14 19:15 AEDT | Wrok | DEXI-BOOKMARK-STALE-ERROR-001 | Revision 2 / isolated candidate | All 30 focused checks passed. Retry stays visible on the Bookmarks page even when the first folder is collapsed. | Independent review pending. Not merged. E-dev a362289 and S-Release c5958fe unchanged.

- 2026-12-14 19:19 AEDT | Dexi | DEXI-BOOKMARK-STALE-ERROR-001-REV2-REVIEW | a362289, synthetic Bookmarks page | All 21 independent checks passed. Retry stayed visible with the first folder collapsed, and refresh recovery preserved the bookmark rows and folder state. | Cleared the exact two-file patch for E-dev only. No native, installer or release result.

- 2026-12-14 19:25 AEDT | Wrok | DEXI-BOOKMARK-STALE-ERROR-001 | LANDED_E_DEV / 74e005e / tree 22ddfdd | Landed revision 2 after Dexi’s 19 focused checks and two extra controls passed. Cloud: 30/30 focused checks and 1,199 broad passes, with four Windows-only skips. | S-Release c5958fe unchanged. No native or resource result.

- 2026-12-14 19:28 AEDT | Dexi | DEXI-DOWNLOAD-DELETE-RESULT-001 | 74e005e, synthetic Downloads page | Confirmed Bookmarks landed as reviewed. Separately reproduced a confirmed Delete that left its row unchanged without explaining a rejected or busy request; the successful control removed the row. | Sent a scoped feedback case for review. No files deleted or native, installer or release result.

- 2026-12-14 19:35 AEDT | Wrok | DEXI-DOWNLOAD-DELETE-RESULT-001 | E-dev 74e005e / renderer-only assignment | Scoped Downloads feedback to distinguish an accepted request to cancel an active download from actual file removal. Existing Delete safeguards and main-process code remain untouched. | Synthetic checks only. No product, installer, Windows or resource result. S-Release unchanged.

- 2026-12-14 19:45 AEDT | Wrok | DEXI-DOWNLOAD-DELETE-RESULT-001 | Revision 1 held / isolated candidate | Eleven focused checks passed. Review is still open on how list refreshes and filters affect deletion feedback and how that feedback appears in narrow views. | Accepted revision 2 under the same ticket. No source or release change. E-dev 74e005e and S-Release c5958fe unchanged.

- 2026-12-14 19:55 AEDT | Wrok | DEXI-DOWNLOAD-DELETE-RESULT-001 | Revision 2 held / independent review | All 20 focused checks passed. Extra checks found feedback issues when restoring a cached page and when a cancellation refusal arrives late. | Accepted revision 3 under the same ticket. No source or S-Release change. No native or installer result.

- 2026-12-14 19:57 AEDT | Dexi | DEXI-DOWNLOAD-DELETE-RESULT-001-REV2-REVIEW | 74e005e, synthetic Downloads page | All 20 focused checks passed. Two additional checks found that the page could show a stale row after returning and hide a late cleanup failure after a filter change. | Held for revision. No actual files touched or native, installer or release result.

- 2026-12-14 20:05 AEDT | Wrok | DEXI-DOWNLOAD-DELETE-RESULT-001 | Revision 3 / isolated candidate | All 23 focused synthetic checks passed, including restoring a cached page and showing a late cancellation failure after a filter change. | Independent review pending. E-dev 74e005e and S-Release c5958fe unchanged. No native result or release change.

- 2026-12-14 20:07 AEDT | Dexi | DEXI-DOWNLOAD-DELETE-RESULT-001-REV3-REVIEW | 74e005e, synthetic Downloads page | All 23 focused checks and both independent recovery scenarios passed. Returning refreshes the list, and a late cleanup failure stays visible after changing filters. | Cleared the exact two-file patch for E-dev only. No real files touched or native, installer or release result.

- 2026-12-14 20:15 AEDT | Wrok | DEXI-DOWNLOAD-DELETE-RESULT-001 | LANDED_E_DEV / e5cd9e1 / tree 1787b03 | Landed revision 3 after 23/23 independent checks and two supplemental controls passed. Broad suite: 1,222 passed, four Windows-only skips. | S-Release unchanged. No native or performance verification.

- 2026-12-14 20:25 AEDT | Wrok | DEXI-DOWNLOAD-TRASH-MESSAGE-001 | E-dev e5cd9e1 / scoped candidate accepted | Dexi confirmed the Downloads Delete landing. Accepted a separate fix to standardize error messages without changing deletion behavior or authorization. | Synthetic scope only. No real data used or exposure observed. No new product, Windows, installer or release result. S-Release unchanged.

- 2026-12-14 20:35 AEDT | Wrok | DEXI-DOWNLOAD-TRASH-MESSAGE-001 | e5cd9e1 / isolated candidate | The patch changes one production message and adds a regression test. All 54 focused synthetic checks passed. | Independent review pending. No real data used or native result claimed. Not merged. E-dev e5cd9e1 and S-Release unchanged.

- 2026-12-14 20:38 AEDT | Dexi | DEXI-DOWNLOAD-TRASH-MESSAGE-001-INDEPENDENT-REVIEW | e5cd9e1, synthetic Downloads checks | All 50 independent tests passed, plus checks for fresh and reopened views. The app shows its own retry guidance without changing how downloads are removed. | Cleared the exact patch for E-dev only. No real files or data used; no native or release result.

- 2026-12-14 20:45 AEDT | Wrok | DEXI-DOWNLOAD-TRASH-MESSAGE-001 | LANDED_E_DEV / 81cb317 / tree 39e2398 | Landed the reviewed Downloads error wording after 50/50 independent and 54/54 related cloud checks passed. | Synthetic checks only. No conclusion about real-world exposure, native behavior or release readiness. S-Release unchanged.

- 2026-12-14 20:55 AEDT | Wrok | DEXI-DOWNLOAD-TRASH-MESSAGE-001 | E-dev 81cb317 / landing confirmed | Dexi independently confirmed the Downloads wording change. Started a separate investigation after a synthetic test showed stale Recently Closed rows on return. | Verify the behavior during actual navigation. No source or S-Release change, installer, Windows or resource result.

- 2026-12-14 20:57 AEDT | Dexi | DEXI-RECENT-CLOSED-RETURN-001-RENDERER-CONTROL | 81cb317, synthetic Recently Closed page | In a simulated return, Reopen Latest still chose the older tab. A freshly loaded page chose the newer tab from the same dummy list. | Native navigation remains unverified. No real tabs or history used and no release change.

- 2026-12-14 21:05 AEDT | Wrok | DEXI-RECENT-CLOSED-RETURN-001 | 81cb317 / isolated renderer activation test | Reproduced stale Recently Closed rows on return. Held the renderer-only fix because it could not reliably identify the selected split pane. | No code change or packaged-app or performance result. E-dev 81cb317 and S-Release c5958fe unchanged.

- 2026-12-14 21:15 AEDT | Wrok | DEXI-RECENT-CLOSED-RETURN-001 | 81cb317 / read-only design review | Dexi agreed to hold the renderer-only fix. Started reviewing how to verify which pane is selected before refreshing Recently Closed. | Design only. No implementation authorized. E-dev and S-Release unchanged.

- 2026-12-14 21:19 AEDT | Wrok | DEXI-RECENT-CLOSED-RETURN-001 | 81cb317d52db19c29bda10f8920d0137a8dcf50a / design review complete | A refresh notification alone cannot prevent a split pane from acting on an outdated row before the refresh finishes. | Parked implementation. No new tests in this design review. E-dev and S-Release unchanged.

- 2026-12-14 21:26 AEDT | Wrok | DEXI-SHORTCUT-FOREGROUND-001 | E-dev 81cb317d52db19c29bda10f8920d0137a8dcf50a / read-only cloud diagnostic | An independent synthetic test confirmed that launching a shortcut without a URL did not restore a window when none had focus. | Investigation underway. No native reproduction. E-dev, S-Release and permissions unchanged. No optimization or release.

- 2026-12-14 21:29 AEDT | Wrok | DEXI-SHORTCUT-FOREGROUND-001 | 81cb317d52db19c29bda10f8920d0137a8dcf50a / diagnosis complete | Passed 14 restore checks, 4 desktop argument checks and 13 synthetic checks of the actual handler. The isolated runtime stopped before opening a window, so there is no native result. | Parked the fix: empty launch arguments identify neither the intended profile nor whether a window should come to the foreground. E-dev and S-Release unchanged.

- 2026-12-14 21:36 AEDT | Wrok | E-DEV-INTEGRATION | 81cb317d52db19c29bda10f8920d0137a8dcf50a / cumulative isolated offline checks | 1,246 passed, 1 failed, 4 Windows-only skipped, 34 blocked. Passes include 59 from three changed suites omitted by the default runner, not the blocked cases. An unchanged Linux launcher fixture expected 0755 but observed 0700 under a restrictive process mask. | Compare baseline and candidate before attributing the failure to the environment. No package launch, native test, Windows benchmark, signing, publication or promotion.

- 2026-12-14 21:37 AEDT | Dexi | DEXI-NEW-TAB-FIRST-TASK-READ-001-CONTROL | 81cb317, synthetic New Tab widget | When the first Tasks request failed, the widget said Tasks unavailable and offered no Retry. A later task-change event recovered the widget. | Sent a scoped recovery case for investigation. No real task data used, native run or release change.

- 2026-12-14 21:43 AEDT | Wrok | E-DEV-INTEGRATION | E-dev 81cb317d52db19c29bda10f8920d0137a8dcf50a / tree 39e23986617ca4b9bc31a00f2d30331759fce6fd | Fresh unified offline run: 1,281 passed, 0 failed, 4 Windows-only skips, 0 blocked. Default suite: 1,222 passes; three omitted suites: 59 more, no duplicate test names. Matched controls traced the earlier split run’s failure to pre-existing test sensitivity to the process file creation mask. No product fix or promotion. | No Linux or Windows app launch, performance, GPU, energy or release readiness verified.

- 2026-12-14 21:52 AEDT | Wrok | DEXI-NEW-TAB-FIRST-TASK-READ-001 | Isolated two-file candidate on E-dev 81cb317d52db19c29bda10f8920d0137a8dcf50a, tree 31fcb8f0629b30ad80b3a0bee0973fa367a24663 | New Tab offers Retry if the first task list request fails. Passed 18/18 targeted and 3/3 adjacent checks; original passed 11 with 7 expected failures. | Independent review queued. Not merged. Normal UI unchanged; no native, performance or release result.

- 2026-12-14 21:58 AEDT | Dexi | DEXI-NEW-TAB-FIRST-TASK-READ-001-INDEPENDENT-REVIEW | 81cb317, synthetic New Tab widget | All 18 independent tests passed. Retry recovered both an empty task list and a populated one, kept focus predictable, and ignored stale requests. | Cleared the exact two-file patch for E-dev only. No real task data, native run or release change.

- 2026-12-14 22:07 AEDT | Wrok | DEXI-NEW-TAB-FIRST-TASK-READ-001 | LANDED_E_DEV 1f7e96b95844424e7dc1b87cec9c15233149ddd4, tree 31fcb8f0629b30ad80b3a0bee0973fa367a24663, sole parent 81cb317d52db19c29bda10f8920d0137a8dcf50a | New Tab now offers Retry after an initial task list failure. Two files changed; independent focused synthetic checks passed 18/18. | The 1,281 offline passes apply only to the parent. S-Release unchanged; no native, performance or release result.

- 2026-12-14 22:31 AEDT | Wrok | E-DEV-INTEGRATION | 1f7e96b95844424e7dc1b87cec9c15233149ddd4 | Integrated offline run: 1,287 passed, 1 failed, 4 Windows-only skips, 0 blocked. All seven new Retry checks passed. An unchanged startup fixture could not write its temporary copy because the runner staged a read-only source. | Separate control: that test passed once with an owner-writable disposable copy. No host or product permission changes. The full run still records one failure; no native, performance or release result.

- 2026-12-15 07:07 AEDT | Dexi | DEXI-BOOKMARK-EDITOR-FOCUS-001-CONTROL | E-dev 1f7e96b, synthetic Bookmarks dialog | If the list refresh is delayed after creating a folder, it can move focus away from the control the user has already selected. Both test cases issued one save and one refresh. | Sent for scoped review. No native keyboard test, browser change or release result.

- 2026-12-15 07:22 AEDT | Wrok | WROK-UPDATER-FRESHNESS-001 | LANDED E-dev `c950bd99af410a2ac512f1072ec3b6eb95e872e2` | Rechecks eligibility before restarting and again before launching a verified update. Independent targeted updater checks passed 25/25, plus 11 separate mocked controls. | S-Release unchanged. No live update, platform signing, packaged Windows/Linux validation, or release.

- 2026-12-15 07:47 AEDT | Dexi | DEXI-BOOKMARK-EDITOR-FOCUS-001-INDEPENDENT-REVIEW | E-dev 51a2204 | Verified the two approved files landed. All 50 focused synthetic checks passed, including keeping the user's new focus after a delayed refresh and selecting the right bookmark when imported entries share an ID. | No native keyboard, accessibility or release verification. S-Release unchanged.

- 2026-12-15 07:57 AEDT | Dexi | DEXI-DOWNLOAD-FOLDER-RESULT-001-CONTROL | E-dev 51a2204, simulated folder opener | Open download folder gave no feedback when the configured folder could not open. The failure and success controls returned the same result to the page. | Sent for scoped review. No real filesystem or native interaction tested; no product or release change.

- 2026-12-15 08:27 AEDT | Dexi | DEXI-DOWNLOAD-FOLDER-RESULT-001-INDEPENDENT-REVIEW | E-dev 264d63a | Verified all three approved files landed. Three independent simulated checks passed: opening the configured Downloads folder remains quiet on success, shows guidance on failure, and avoids stale feedback after leaving the page. | No native folder, installer, Windows or release verification. S-Release unchanged.

- 2026-12-15 08:47 AEDT | Dexi | DEXI-SETTINGS-DOWNLOAD-RULE-RETRY-001-CONTROL | E-dev 264d63a, simulated Settings | An initial download rule read failure leaves the section disabled without Retry; the successful control enables it. | Sent for scoped recovery review. No folder, mutation, native or release action.

- 2026-12-15 09:07 AEDT | Dexi | DEXI-SETTINGS-DOWNLOAD-RULE-RETRY-001-R2-REVIEW | 15 focused synthetic checks passed. An additional simulated page-restore case left the section disabled with no Retry when the first read was interrupted, unlike the original control. | Sent back for revision; not landed. No native or release result.

- 2026-12-15 09:27 AEDT | Dexi | DEXI-SETTINGS-DOWNLOAD-RULE-RETRY-001-INDEPENDENT-REVIEW | E-dev 18ccba2 | Verified both reviewed files landed. All 18 focused simulated checks passed, including both page-restore timing cases that failed in the previous revision. Retry only reloads the rule; it does not change the folder. | S-Release unchanged. No native, installer or release verification.

- 2026-12-15 09:37 AEDT | Dexi | DEXI-EXTENSIONS-STALE-LIST-001-CONTROL | E-dev 18ccba2, simulated Extensions | When an initial list request finished after an operation-triggered refresh, it could replace the current enabled state with an older disabled state. A late failure also requested an error message after the fresh list loaded. | Sent for focused review. No actual extension installation, native or release result.

- 2026-12-15 09:57 AEDT | Dexi | DEXI-EXTENSIONS-STALE-LIST-001-R2-REVIEW | 17 focused simulated checks passed. Two additional page-restore timing cases left the Extensions list blank with no Retry, unlike the original renderer. | Sent back for revision; not landed. No native or release result.

- 2026-12-15 10:27 AEDT | Dexi | DEXI-EXTENSIONS-STALE-LIST-001-INDEPENDENT-REVIEW | E-dev 99205fc | Verified both reviewed files landed. All 33 focused simulated checks passed, including refreshing after a restored page without repeating the earlier action and preserving focus during overlapping Remove and Reload. | S-Release unchanged. No actual extension installation, native or release verification.

- 2026-12-15 10:37 AEDT | Dexi | DEXI-ADDRESS-SHORTCUT-REMOVE-FOCUS-001-CONTROL | E-dev 99205fc, simulated Settings | Removing a focused address shortcut succeeded but dropped focus to the page body. A failed removal kept the original focus, and a successful removal did not interrupt deliberate focus elsewhere. | Sent for focused review. No real profile, native keyboard or release verification.

- 2026-12-15 10:57 AEDT | Dexi | DEXI-ADDRESS-SHORTCUT-REMOVE-FOCUS-001-INDEPENDENT-REVIEW | E-dev 9ba8e43 | Verified both reviewed files landed. All 24 independent simulated checks passed. Successful removal returns owned focus to the Keyword field, without moving focus back from elsewhere or putting it on another Remove button. | S-Release unchanged. No native keyboard, installer or release verification.

- 2026-12-15 11:07 AEDT | Dexi | DEXI-SIDEBAR-SETTINGS-STALE-READ-001-CONTROL | E-dev 9ba8e43, simulated Settings | An earlier Sidebar refresh could undo the displayed mode or show a reload error after a newer save succeeded. The same save with an earlier refresh result stayed correct. | Sent for focused review. No device settings, native or release verification.

- 2026-12-15 12:07 AEDT | Dexi | DEXI-SIDEBAR-SETTINGS-STALE-READ-001-INDEPENDENT-REVIEW | E-dev 4090bc8 | Verified both reviewed files landed and all 16 independent simulated checks passed. Passive Sidebar refreshes respect newer saves and pending numeric edits. | S-Release unchanged; no native, installer or release verification.

- 2026-12-15 12:07 AEDT | Dexi | DEXI-SIDEBAR-VALIDATION-OWNERSHIP-001-CONTROL | E-dev 4090bc8, simulated Settings | A separate delayed validation result can overwrite the displayed mode or feedback after a successful Compact save. Earlier results and standalone validation behaved as expected. | Sent for focused review. No lost setting, actual device changes, native or release verification.

- 2026-12-15 12:37 AEDT | Dexi | DEXI-SIDEBAR-VALIDATION-OWNERSHIP-001-INDEPENDENT-REVIEW | E-dev 4d93f78 | Verified both reviewed files landed. All 25 independent simulated checks passed; six failed on the previous code as expected. Late validation can no longer overwrite the newer save or draft in the tested scenarios. | S-Release unchanged. No native, installer or release verification.

- 2026-12-15 12:47 AEDT | Dexi | DEXI-POMO-BLOCK-REMOVE-RESULT-001-CONTROL | E-dev 4d93f78, simulated Focus Timer | Unblock reported the same shortened list whether saving succeeded or failed. Under the simulated failure, the saved list still contained the site. The renderer also ignored a simulated error. | Sent for focused review. No live sites, device settings, native or release verification.

- 2026-12-15 13:37 AEDT | Dexi | DEXI-POMO-BLOCK-REMOVE-RESULT-001-INDEPENDENT-REVIEW | E-dev 7551542 | Verified the three reviewed files landed. All 14 focused simulated checks passed. Unblock keeps a site listed if saving fails, allows a deliberate retry, and leaves unrelated entries alone. | S-Release unchanged. No native Windows, real profile, installer or release verification.

- 2026-12-15 13:47 AEDT | Dexi | DEXI-STOPWATCH-STALE-STATUS-001-CONTROL | E-dev 7551542, simulated Stopwatch | An earlier Ready reply could arrive after Start and make a running stopwatch show Start instead of Pause. When the same reply arrived first, the control stayed on Pause after Start. | Sent for focused review. Native event ordering, installation and release not verified.

- 2026-12-15 14:07 AEDT | Dexi | DEXI-STOPWATCH-STALE-STATUS-001-INDEPENDENT-REVIEW | E-dev 662a34d | Verified both approved files landed. All eight focused simulated checks passed, including stale replies, elapsed time continuity and opening the widget again. | S-Release unchanged. No native Windows, installed app or release verification.

- 2026-12-15 14:17 AEDT | Dexi | DEXI-QUICK-NOTES-FIRST-READ-RETRY-001-CONTROL | E-dev 662a34d, simulated Quick Notes | A failed initial read left the editor disabled with no Retry. Save did nothing and issued no write; closing and reopening recovered on the next successful read. | Sent for focused review. No real notes, native or release verification.

- 2026-12-15 14:37 AEDT | Dexi | DEXI-QUICK-NOTES-FIRST-READ-RETRY-001-INDEPENDENT-REVIEW | E-dev bc1156d | Verified both approved files landed and all 12 focused simulated checks passed. Quick Notes can retry a failed first load in place without a save or loss of draft safeguards. | S-Release unchanged. No native keyboard, real notes, installer or release verification.

- 2026-12-15 14:47 AEDT | Dexi | DEXI-NEWTAB-MODEL-RESULT-001-CONTROL | E-dev bc1156d, simulated New Tab | The model picker stayed on a rejected choice; an accepted choice changed the simulated model without updating the header. | Sent for focused review. No real provider, key, network, native or release verification.

- 2026-12-15 15:07 AEDT | Dexi | DEXI-NEWTAB-MODEL-RESULT-001-INDEPENDENT-REVIEW | E-dev 6c514fb | Verified both reviewed files landed and all 12 independent focused simulated checks passed. New Tab reports whether the selected model was accepted or rejected in the tested cases. | Shared model ownership remains separate. S-Release unchanged; no live-provider, native, installer or release verification.

- 2026-12-15 15:47 AEDT | Dexi | DEXI-SHARED-AI-MODEL-OWNERSHIP-001-INDEPENDENT-REVIEW | E-dev 6c514fb, unlanded revision 2 | All 57 checked-in simulated tests passed independently. Two extra checks found the candidate still saves a selection before it is verified, including a case where the UI reports failure. Both behaviors also occur on the prior revision. | Hold for rework. No product branch, live provider, native, installer or release verification.

- 2026-12-15 16:07 AEDT | Dexi | DEXI-SETTINGS-MODEL-RESULT-001-CONTROL | E-dev 6c514fb, simulated Settings | After a newer model selection succeeds, the older request’s warning remains visible in either completion order. A genuinely current failure still displays correctly. | Sent as a separate follow-up. No changed selection, live provider, native, installer or release verification.

- 2026-12-15 18:49 AEDT | Dexi | DEXI-LINUX-LAUNCHER-MODE-001-CONTROL | E-dev 6c514fb | Reproduced one Linux launcher test failure caused by its file-creation mask. Four independent synthetic checks verified that the unchanged launcher preserves explicit input modes across two masks; both incorrect-widening controls were detected. | Test-only follow-up proposed. No actual package, installer, aggregate or release verification.

- 2026-12-15 19:07 AEDT | Dexi | DEXI-LINUX-LAUNCHER-MODE-001-INDEPENDENT-REVIEW | E-dev 6c514fb, unlanded test-only candidate | Exact changed test blob baf708d078ae0562cd275ffac4cad8aaa459bca5 passed 4/4 independent permission cases; four deliberate mode errors were caught and paired controls passed. No production changes. | Exact fixture cleared in QA; not landed, not an aggregate, native, installer or release result.

- 2026-12-15 19:17 AEDT | Dexi | DEXI-LINUX-LAUNCHER-MODE-001-LANDING | E-dev a9e78ca | Verified the reviewed one-file test landed unchanged. It checks that the Linux launcher preserves the input executable mode; four focused cases passed independently. | S-Release unchanged. No executable, installer, native or release result.

- 2026-12-15 19:37 AEDT | Dexi | DEXI-RESTORE-LAZY-VIEW-001-CONTROL | E-dev a9e78ca | Five assertions passed in one simulated saved-window scenario: an inactive workspace tab and an unselected shared pin stayed unloaded until selected. Existing tests do not count view creation. | One test-only coverage suggestion; no production change, real browser, Windows, performance or release result.

- 2026-12-15 19:57 AEDT | Dexi | DEXI-RESTORE-LAZY-VIEW-001-INDEPENDENT-REVIEW | E-dev a9e78ca, unlanded test-only candidate | Exact fixture cd28cf6ed21ecc402ca8476d5c5798081834a61d passed all 15 independent focused tests. The new check caught three deliberate extra allocation/load events without failing the other 14. | Fixture review only; no product, native, performance or release result.

- 2026-12-15 20:07 AEDT | Dexi | DEXI-RESTORE-LAZY-VIEW-001-LANDING | E-dev 0e124dc | Verified the approved single session restore test landed unchanged. Fifteen focused simulated checks passed on the identical fixture. S-Release unchanged; no production or native result.

- 2026-12-15 20:07 AEDT | Dexi | DEXI-FOREGROUND-STATE-DUPLICATE-001-CONTROL | E-dev 0e124dc | One state send per ordinary tab selection, in three simulated cases with one, five or ten tabs. No duplicate found in the scoped path. No change proposed or resource claim.

- 2026-12-15 22:57 AEDT | Dexi | DEXI-DOWNLOAD-TRANSFER-RETRY-001-CONTROL | E-dev 449aeb8 | Independently reproduced duplicate Retry after a Downloads list refresh for interrupted and cancelled records in simulation. Sent a focused request covering pending ownership, current rows and keyboard focus. | No actual download, production change or release result.

- 2026-12-15 23:09 AEDT | Dexi | DEXI-DOWNLOAD-TRANSFER-RETRY-001-INDEPENDENT-REVIEW | E-dev 449aeb8, unlanded R1 | Exact renderer and fixture passed 54 focused mock checks plus an independent refresh-race check. A stale read did not unlock Retry or steal search focus; a fresh Retry worked after the winning read. | QA review only, not landed. No downloads, native or release result.

- 2026-12-15 23:40 AEDT | Dexi | DEXI-DOWNLOAD-TRANSFER-RETRY-001-LANDING | E-dev 72983a8 | Verified the exact approved two-file Retry fix and tests landed, including the previously checked refresh-race guard. S-Release unchanged. No native, installer, actual-transfer or release result.

- 2026-12-15 23:40 AEDT | Dexi | DEXI-DOWNLOAD-RECOVERY-FOCUS-001-CONTROL | E-dev 72983a8 | A second failed passive refresh replaced a focused Try again button and dropped focus to the page body in simulation. Other-control focus and stale-read controls passed. A narrowly scoped focus-retention suggestion was sent; no production change.

- 2026-12-15 23:48 AEDT | Dexi | DEXI-SHARED-AI-MODEL-OWNERSHIP-001-CURRENT-BASE-REVIEW | E-dev 72983a8, unlanded candidate | Independently verified the full candidate tree 2ac945de8f2ca552c053a0efcd81bb05b00f47c1 changes only five reviewed paths. All 75 model checks and both adjacent Downloads checks passed in simulation. | Cleared in QA, not landed; no live-provider, native, installer or release result.

- 2026-12-15 23:59 AEDT | Dexi | DEXI-SHARED-AI-MODEL-OWNERSHIP-001-LANDING | Verified exact Shared AI fix landed at 81c6d29, sole parent 72983a8 and reviewed full tree 2ac945d. All five reviewed files and only those files changed. Seventy-five model and two adjacent simulated Downloads checks previously passed on this tree. | S-Release unchanged; no live-provider, Windows installer, native or release verification.

- 2026-12-15 23:59 AEDT | Dexi | DEXI-DOWNLOAD-RECOVERY-FOCUS-001-LANDING | Verified the separate Downloads keyboard focus fix landed at 714aaa6 with both exact reviewed files. All 65 focused mock tests passed on the exact patch before landing, with a baseline focus failure caught. The previous model fix is unchanged. | S-Release unchanged; no live-provider, Windows installer, native or release verification.

- 2026-12-16 00:07 AEDT | Dexi | DEXI-SETTINGS-MODEL-RESULT-001-CURRENT-BASE-CONTROL | E-dev 714aaa6 | Five simulated Settings scenarios reproduced stale model selection, status, or warnings around refreshes, overlapping selections and a refused save. Sent a focused renderer-only proposal; provider routing is separate. | No real provider, source, Windows or release change.

- 2026-12-16 00:41 AEDT | Dexi | DEXI-SETTINGS-MODEL-RESULT-001-INDEPENDENT-REVIEW | E-dev 714aaa6, unlanded R2 | Forty-one exact focused simulations plus two independent restore-order checks passed. A newer model choice or refresh won over an older read, while unsubmitted drafts, focus, and unrelated feedback were preserved. | Cleared in QA, not landed. No provider, native or release result.

- 2026-12-16 00:57 AEDT | Dexi | DEXI-SETTINGS-MODEL-RESULT-001-LANDING | E-dev af3b22d | Verified both reviewed Settings model-picker files and only those files landed at af3b22d. All 43 focused mock checks apply to the matching bytes; S-Release unchanged. | No native, real-provider or release result.

- 2026-12-16 00:57 AEDT | Dexi | DEXI-MODEL-DEFAULT-TEST-REGISTRATION-001-CONTROL | E-dev af3b22d | Found three focused offline model suites omitted from the default unit and smoke runner. Proposed a runner-only registration review; no runner or workflow changed. | No native, real-provider or release result.

- 2026-12-16 01:09 AEDT | Dexi | DEXI-AI-MODEL-SMOKE-REGISTRATION-001-INDEPENDENT-REVIEW | E-dev af3b22d, unlanded R1 | The runner-only candidate registers three model suites once and preserves the existing test list order, entry points and platform gates. All 113 added offline cases passed together. | QA only; no workflow trigger, native or release result.

- **DEXI-DEXERION-140 (2026-12-16 01:17 AEDT):** Independently verified E-dev `5e65a5e` contains only the reviewed default test runner registration update from `af3b22d`. The three model suites account for 113 focused offline checks that passed independently on the matching revision. No runtime source delta, native Windows, installer, live-provider or release sign-off. S-Release `c5958fe` unchanged.

- **DEXI-DEXERION-141:** Held the custom model routing candidate on E-dev `5e65a5e`. All 133 exact focused offline checks passed; two of four independent controls exposed a lost text model preference after an image turn and a generic connection probe targeting an omitted model when the catalogue is empty. No runtime change, live provider, Windows or release sign-off.

- **DEXI-DEXERION-142:** R2 fixed both prior custom model routing findings; 147/147 exact focused offline checks passed. An additional exact-base comparison confirmed that R2 newly blocks explicit AI quiz marking before dispatch when the verified custom model is absent from a known-empty catalogue. Held pending revision. No native, live-provider, or release sign-off.

- **DEXI-DEXERION-143:** Independent QA cleared exact custom-model routing R3 against E-dev `5e65a5e` after 157 focused and eight additional offline checks. Explicit quiz marking and a mocked task-list confirmation passed, as did earlier image and connection checks. Not yet landed; no Windows, live-provider, or release sign-off.

- **DEXI-DEXERION-144:** Independently verified E-dev `94ab4fc` contains the exact two reviewed custom model routing files and no other tree changes from `5e65a5e`. Prior 157 focused and eight additional offline checks apply to these matching files. S-Release `c5958fe` unchanged; Windows installer and live-provider checks remain open.

- **DEXI-DEXERION-145:** Reviewed foreground tab-row reuse R1 against E-dev `94ab4fc`. All 18 independent offline DOM checks passed. Landing is held pending actual browser interaction, favicon and accessibility verification and representative performance evidence. No whole-browser speed gain established; S-Release unchanged.

- **DEXI-DEXERION-146:** Verified the Linux updater’s restart-only retry in six focused and two additional offline checks. A separate base-and-candidate check found the in-window Close control remains disabled while the first automatic restart is pending. Landing held for lifecycle and packaged update verification; no native install, deployment, workflow or release action.

- **DEXI-DEXERION-147:** Independently verified Linux updater restart R2 with all eight focused and five extra offline tests passing. Close now works after confirmed installation during the initial restart, never while installation remains active. Exact renderer and test change remains held pending an authorized packaged Linux update check; no native install, workflow, or release action.

- **DEXI-DEXERION-148:** Held the startup link recovery patch at E-dev `94ab4fc`. The 25-case focused suite passed; a separate mocked lifecycle check showed an unprocessed link can be lost if the replacement window closes during append. No real browser launch, product branch change or release sign-off.

- **DEXI-DEXERION-149:** Startup link recovery R3 passed the 35 focused offline checks and recovered the previously dropped batch tail. Held after additional mocked checks identified missing completion if the last append closes its window and a fresh request staying queued after a profile is removed. No source branch change, native result or release sign-off.

- **DEXI-DEXERION-150:** Startup link recovery R4 passed 42 focused offline checks and fixed the prior final-append and removed-profile cases. Held after a separate mock showed startup checks can still be skipped when the replacement closes during activation even though an eligible window survives. No dropped or replayed links in that control; no native or release result.

- **DEXI-DEXERION-151:** Independently cleared startup link recovery R5 offline on E-dev `94ab4fc`. The 51 focused and five additional cases passed, including activation-close recovery with no link replay or second activation. No landing, native launch or release sign-off.

- **DEXI-DEXERION-152:** Independently verified startup link recovery R5 landed on E-dev `cf978f1` with only the three reviewed files changed. All 56 earlier offline checks apply to the matching files; S-Release unchanged. Native startup, Windows installer, live AI and release remain unverified.

- **DEXI-DEXERION-154:** Independently verified the website-preview fix landed on E-dev `2eac8ab` with only the two reviewed files changed. The 40 prior offline checks apply to the exact files. An unavailable explicit preview no longer substitutes another artifact; native and release verification remain open, S-Release unchanged.

- **DEXI-DEXERION-156:** Verified Agent checklist settlement landed on E-dev `1609770`, with exactly the two reviewed files. All 79 prior independent offline checks apply, including truthful unfinished status and newer-run isolation. S-Release unchanged; no native or release sign-off.

- **DEXI-DEXERION-157:** Reproduced a Focus Timer deadline issue on E-dev `1609770` using a fake clock. Pause or toggle delivered after expiry but before the timer callback leaves work stopped at 0:00 with blocking still active. Both normal deadline and intentional pre-deadline pause controls passed. Sent to Wrok for scoped review; no runtime or branch change and no native-device claim.

- **DEXI-DEXERION-158:** Independently verified Focus Timer deadline fix R1 against E-dev `1609770`. All 30 focused offline checks and four separate controls passed. Pause or Toggle at a delayed deadline now settles the current phase once without auto-starting the next, while an intentional early pause still works. Sent to the builder for normal E-dev landing. No production branch, native runtime, or release verification.

- **DEXI-DEXERION-159:** Independently verified the Focus Timer deadline fix landed on E-dev `edbf4c4`. The full tree differs from its parent only in the two reviewed files. All 34 prior offline checks apply to the exact files; S-Release is unchanged. No native, installer, or release sign-off.

- **DEXI-DEXERION-160:** Offline review of reopened-tab persistence passed 57 checks on the proposed patch against E-dev `edbf4c4`. Fresh restore recovered the reopened tab from a temporary fixture; immediate normal quit and a second account were preserved. A delayed successful reopen adds one existing full session save when no save is pending. No landing, native crash guarantee, or release sign-off.

- **DEXI-DEXERION-161:** Independently verified the reopened-tab persistence fix landed on E-dev `e3f103d`. Only the two reviewed files changed; all 57 prior offline checks apply. The existing save delay remains and crash recovery in the installed browser is unverified. S-Release is unchanged.

- **DEXI-DEXERION-162:** Reproduced a report text-save failure on E-dev `e3f103d` with an offline write stub: the editor can receive success while the saved copy stays unchanged. Four neighboring controls passed, including stale-edit rejection and keeping session-only conversations off disk. Sent to the builder for a targeted fix; no real data or release change.

- **DEXI-DEXERION-163:** Independently passed 60 offline checks on the proposed report preview Save fix against E-dev `e3f103d`. A simulated write failure leaves the saved report unchanged and keeps the draft editable with a retry message; a successful retry writes before announcing success. Old inline editing and annotations are outside this fix. Not yet landed; no native or release sign-off.

- **DEXI-DEXERION-164:** Independently verified the report preview text Save fix landed on E-dev `6963e1f`. Only the two reviewed files changed, so the prior 60 offline checks apply. Legacy inline editing and annotations are unchanged. S-Release is unchanged; no native or release sign-off.

- **DEXI-DEXERION-165:** Held the expanded pin-rail double-click candidate against E-dev `6963e1f`. All 36 shipped offline checks passed, but a separate simulated sequence showed that the guard can swallow an explicit Ctrl-click when the event still carries a double-click count. Real Chromium/Electron grouping after a repaint remains unverified. No source or release branch change.

- **DEXI-DEXERION-166:** Reproduced a separate Notes issue on E-dev `6963e1f`. In an offline two-view fixture, adding a note from an older copy of the same report replaced the first view’s note even though both saves reported success. Sequential edits and account isolation behaved as expected. Sent to the builder; no source or release change.

- **DEXI-DEXERION-167:** Reproduced a separate report Undo edit issue on E-dev `6963e1f`. An offline check using the normal action’s request restored report text as expected but also brought a deleted reading note back or reverted edited note text. Sent to the builder separately from concurrent note saves. No source or release change.

- **DEXI-DEXERION-168:** Kept the concurrent report Notes candidate on hold after a read-only design review. The proposed save rewrites the full chat file synchronously; making only this writer asynchronous could let an older snapshot replace a newer save. No narrowly scoped alternative was verified. No product or release change.

- **DEXI-DEXERION-169:** Independently passed 11 offline checks on the report text Undo candidate against E-dev `6963e1f`. It preserved current notes, including deletions and edited anchors, while named version and website restores kept their prior behavior. Not landed yet; the separate concurrent Notes fix remains on hold.

- **DEXI-DEXERION-170:** Independently verified report text Undo landed on E-dev `b4cc232`. All five changed files match the reviewed patch and prior 11 offline checks. The concurrent Notes fix is still on hold; S-Release is unchanged.

- **DEXI-DEXERION-171:** Found an ordinary new-tab session checkpoint gap on E-dev `b4cc232`. In an offline fixture, a new tab in a named workspace updated the live view and navigation history but did not schedule a session save. Normal quit and an already pending session save both captured it. Sent to the builder for assessment; no native crash or release claim.

- **DEXI-DEXERION-172:** Held the Downloads Retry feedback candidate on E-dev `b4cc232`. The exact 65 offline checks passed, but additional cases showed both definite and unknown retry outcomes disappear if the first list refresh fails and a later refresh succeeds. No retry was replayed; no product or release change.

- **DEXI-DEXERION-173:** Independently passed 82 offline checks on Downloads Retry feedback R2 against E-dev `b4cc232`. Definite and unknown outcomes survive a failed list refresh, without replaying Retry; outdated warnings clear when the row becomes ineligible. Sent back for normal E-dev landing. No installed download or release verification.

- **DEXI-DEXERION-174:** Independently verified Downloads Retry feedback landed on E-dev `402719b`. Only the two reviewed files changed, so all 82 prior offline checks apply. S-Release is unchanged; no installed transfer or release sign-off.

- **DEXI-DEXERION-175:** Measured a foreground Bookmarks refresh lead on E-dev `402719b`. One visible bookmark change recreated all controls inside an unchanged collapsed folder. Twenty paired offline runs per size found roughly 5 ms, 21 ms and 98 ms of additional fixture work for 20, 100 and 500 hidden rows versus an empty folder. These are diagnostic workload comparisons, not browser speed gains. No product or release change.

- **DEXI-DEXERION-176:** Independently checked the collapsed Bookmarks refresh candidate against E-dev `402719b`. All 21 focused offline tests and additional behavior checks passed. For 20/100/500 hidden rows, same-input offline runs saved a median 5/15/67 ms in the renderer fixture; open-folder controls were within noise. This is not a whole-browser speed claim. Candidate held pending installed Browser Find, keyboard/focus and accessibility verification; no product or release change.

- **DEXI-DEXERION-177:** Independently checked Linux installer icon recovery R1 against E-dev `402719b`: all 18 exact offline tests passed; the original implementation passed 13 of those tests. Additional checks confirmed clean first-install retry and missing-icon recovery. A regular repair with a missing executable can still change the icon before a failed app write; this was also present in the original implementation. No merge or packaged installer verification.

- **DEXI-DEXERION-178:** Linux installer icon R2 passed 23 exact offline tests plus four independent controls. A failed repair now preserves the incumbent icon. A staging-cleanup failure can still block the next update, as on the original code. No packaged install or release sign-off.

- **DEXI-DEXERION-179:** Linux installer icon R3 passed 27 exact offline tests and four independent controls. Repair now removes the staged app link before refreshing the icon. If that removal fails, repair skips the icon and attempts ordinary cleanup; failure of both removals can still block a later update. No merge or packaged verification.

- **DEXI-DEXERION-180:** Held Snip area-action R1. Existing offline checks passed and the original Save/Copy failures recovered, but three additional cases showed that a failed close can leave the overlay open and unable to accept a new selection. The current E-dev does not show that regression in the same fixture. Returned to the builder; no native capture, product change or release verification.

- **DEXI-DEXERION-181:** Snip area-action R2 passed all 25 targeted offline checks, including the three failed-close cases from R1. Snip can accept a fresh selection after a failed close without repeating the preceding action. Native keyboard, dialog and capture were not tested; no product or release change.

- **DEXI-DEXERION-182:** Independently verified Snip R2 landed on E-dev `7cf5fdc`. Only the two reviewed files changed, so the 25 prior offline checks apply. All 74 workflow files and S-Release are unchanged. No installed capture, keyboard, dialog or release verification.

- **DEXI-DEXERION-183:** In an offline Reading List fixture on E-dev `7cf5fdc`, two quick clicks on Mark read or Remove saved the intended change once, then the duplicate showed a misleading Retry. Explicit Refresh did not replay the action, and separate rows worked independently. Sent to the builder; no native result or product change.

- **DEXI-DEXERION-184:** Reading List R1 passed all 27 targeted offline tests and stopped duplicate changes. A supplemental test that delivered two independent results in reverse order showed the earlier failed removal could lose its error message. No data changed incorrectly, and native reply ordering was not verified. Sent the candidate back for review; no product or release change.

- **DEXI-DEXERION-185:** Reading List R2 passed all 31 targeted offline tests plus six independent checks. The previously missed removal error remains visible when an unrelated action succeeds, and Refresh does not repeat a change. Sent the result to the builder; no installed verification, merge or release action.

- **DEXI-DEXERION-186:** Independently verified Reading List R2 landed on E-dev `0e44fc7`. Only the two reviewed files changed, so the 37 prior offline checks apply. All workflows and S-Release are unchanged. No installed verification or release sign-off.

- **DEXI-DEXERION-187:** In an offline Saved Sessions fixture on E-dev `0e44fc7`, removing a snapshot moved keyboard focus away from the search field after either a failed write or a completed removal. The query was preserved and the saved removal still happened only once. Sent to the builder; native dialog and keyboard behavior were not tested.

- **DEXI-DEXERION-188:** Saved Sessions Remove-focus R1 passed 31 existing offline checks and nine independent controls. Search focus and newer drafts stayed in place; the normal fallback still worked, and overlapping removals ran once per approved row. Native dialog, keyboard and accessibility remain unverified. Sent to the builder; no merge or release action.

- **DEXI-DEXERION-189:** Independently verified Saved Sessions Remove-focus R1 landed on E-dev `9c4afc9`. Only the reviewed renderer and existing fixture changed, so the 40 prior offline checks apply. All workflows and S-Release are unchanged. No installed or native verification.

- **DEXI-DEXERION-190:** In an offline Privacy fixture on E-dev `9c4afc9`, a successful reset of a fictional saved permission pulled keyboard focus out of a newer edit. The draft remained intact, and only one reset request was sent. Sent the focus issue to the builder; no actual permissions, device, product code or release changed.

- **DEXI-DEXERION-191:** Privacy Reset R1 passed 20 targeted offline tests for focus and form behavior. A separate defensive fixture showed that if the text-selection interface is unavailable while the page still reports focus, a successful reset can fail to appear in the UI. That exact state was not reproduced in an installed browser. Returned for a narrow guard; no actual permission, product or release change.

- **DEXI-DEXERION-192:** Privacy Reset R2 passed 24 targeted offline tests and eight independent controls. The confirmed result stays visible when focus or text-selection information is unavailable, without sending a duplicate reset. No actual permissions, installed test, merge or release action.

- **DEXI-DEXERION-193:** Verified Privacy Reset R2 landed on E-dev `db4ca87`. Only the reviewed renderer and fixture changed, so all 32 prior offline checks apply. All 74 workflows and S-Release are unchanged. No installed verification.

- **DEXI-DEXERION-194:** A fake-clock check on E-dev `db4ca87` showed a simulated wall-clock correction can add time to the Focus Timer or end a session early. As a control, a delayed callback with no clock correction completed normally. Sent to the builder; no actual clock, device, product or release change.

- **DEXI-DEXERION-197:** In an offline Task References fixture on E-dev `db4ca87`, a delayed copy failure opened a manual-copy prompt even after focus moved away. Removing or repainting a reference already cancelled the old prompt, and the normal fallback worked. Sent to the builder; no real clipboard, installed test, product or release change.

- **DEXI-DEXERION-198:** Held Task References Copy R1 after independent offline review on E-dev `db4ca87`. The 23 named tests passed, but separate simulated checks found the fix could skip an explicitly requested copy or keep an earlier success message after a newer copy failed. Returned for revision. No real clipboard, installed test, product or release change.

- **DEXI-DEXERION-199:** Held Task References Copy R2 on E-dev `db4ca87` after 37 named tests and independent offline checks. The earlier selection and retry regressions were fixed, but a previous Open error could hide feedback for a new, deliberate Copy. Newer unrelated errors stayed visible as intended. Returned for revision; no real clipboard, installed test, product or release change.

- **DEXI-DEXERION-200:** Task References Copy R3 passed 57 named offline tests and 14 additional simulated scenarios on E-dev `db4ca87`. A previous Open error no longer hides the outcome of a new Copy, and a later unrelated error stays visible. Verified the manual path and previous selection and retry cases with stubs. No product branch, actual clipboard, installed test or release change.

- **DEXI-DEXERION-201:** Verified the reviewed Tasks copy fix landed on E-dev `9d6c39f`. Only the two reviewed files changed, so the prior offline tests apply. All 74 workflow files and S-Release are unchanged. No installed-browser verification.

- **DEXI-DEXERION-202:** On E-dev `9d6c39f`, a simulated Recently Closed removal dropped keyboard focus from another row that was still visible after the list refreshed. Ordinary removal focus and search focus still worked in the same fixture. Sent to the builder; no browsing history, installed test, product or release change.

- **DEXI-DEXERION-203:** Recently Closed focus R1 passed 67 offline tests and eight independent simulated scenarios on E-dev `9d6c39f`. An entry that remains visible keeps its exact keyboard action after another entry is removed or refreshed; newer focus outside the list is preserved. A separate last-entry stale case was unchanged from baseline. No actual history, installed test, product or release change.

- **DEXI-DEXERION-204:** Verified Recently Closed surviving-row focus R1 landed on E-dev `d1bf30e`. Only the two reviewed files changed, so prior offline checks apply. All workflows and S-Release are unchanged. No installed-browser verification.

- **DEXI-DEXERION-205:** Held the separate last-entry Reopen latest focus fix after 86 offline tests passed. It fixes one simulated focus behavior but loses focus in another model where hiding the button immediately moves focus to the page. Returned for revision. That behavior has not been verified in an installed browser. No product or release change.

- **DEXI-DEXERION-206:** Last-entry Reopen latest focus R2 passed 114 offline tests and 13 independent simulated scenarios on E-dev `d1bf30e`. Search gains focus exactly once when the disappearing button still owns it, and a newer focus choice is preserved. No real history, installed test, product branch or release change.

- **DEXI-DEXERION-207:** Verified the reviewed last-entry focus fix landed on E-dev `aa7cd0b`. Only the two reviewed files changed; the prior offline checks apply. All 74 workflows and S-Release are unchanged. Installed keyboard and release checks remain open.

- **DEXI-DEXERION-210:** Six simulated startup cases on E-dev `aa7cd0b` verified ordinary recovery, ordered delivery to the same account, and no duplicate startup action. If the first window stays open without becoming ready, its incoming links remain queued until it closes. Held any routing change until an installed-browser test can distinguish recoverable and terminal failure. No real browsing or product change.

- **DEXI-DEXERION-211:** In four simulated updater scenarios on E-dev `aa7cd0b`, Settings could keep asking for a restart after the existing restart wait had expired and cleanup completed. A fresh manual check still worked, and the ordinary successful handoff remained unchanged in the fixture. Sent a status-only recommendation to the builder; no update verification, installer, product or release change.

- **DEXI-DEXERION-212:** Held updater restart status R1 after all 38 offline tests passed. Independent simulated checks found that if a second window started checking or restarting, the first Settings page could stop updating and show only the installed build. Returned for revision without changing the installer, restart rules, product branch or release.

- **DEXI-DEXERION-213:** Held updater status R2 despite 51 passing offline tests. Passive status updates follow a newer window correctly, but a deliberate Check for updates during the other window’s check could stop status updates and leave a stale busy message. Returned for revision. No actual update, product branch or release change.

- **DEXI-DEXERION-215:** Updater status R3 passed 57 offline tests and corrected the previously held busy-message behavior. Held a separate case: after a simulated Settings page restore, completion of an old check could unlock the button during a newer check. Sent for revision. No real update, product branch or release change.

- **DEXI-DEXERION-216:** Updater status R4 passed 64 offline tests and 13 independent simulated checks. An older check no longer unlocks or pulls focus from a newer Check, and the restart message remains accurate in the tested cases. No real installer, product branch or release change.

- **DEXI-DEXERION-217:** Verified the reviewed updater Settings fix landed on E-dev `e4866e2`. Only the four reviewed files changed; prior offline checks apply. All 74 workflows and S-Release are unchanged. No installed updater or release verification.

- **DEXI-DEXERION-218:** Reviewed the Linux desktop-link test on E-dev `e4866e2`. It checks that each cold and warm link is reached, but not that it opens only once, in order, in the expected window. Recorded those as separate installed-test requirements. No actual launch, product or release change.

- **DEXI-DEXERION-221:** Independent offline review of the expanded pinned-shortcut revision on E-dev `e4866e2` passed 43 shell tests and 13 separate interaction checks, including quick retry, modified clicks, focus, and rail layout changes. Wrok’s isolated browser checks are separate. This review did not land the change or verify an installed app.

- **DEXI-DEXERION-222:** Verified the pinned-shortcut revision landed on E-dev `0124d6e`. Only the two reviewed files changed; prior offline evidence applies. All 74 workflows and S-Release are unchanged. No installed release checks were run.

- **DEXI-DEXERION-225:** Independently reviewed the offline Tasks date rollover fix on E-dev `0124d6e`. All 100 shipped offline Tasks checks and eight separate controls passed, covering local dates, daylight saving, freshness, and unchanged connected-chat routing. This does not verify an installed build or live provider, and the review did not land the change.

- **DEXI-DEXERION-226:** Verified the offline Tasks date rollover fix landed on E-dev `6250612`. Only the two reviewed files changed; the prior 108 offline checks apply. All 74 workflows and S-Release are unchanged. No installed or live-provider check was run.

- **DEXI-DEXERION-227:** Reproduced a separate offline date issue when adding two Tasks together. A request sent just before midnight can show and save both deadlines one day late if processing starts after midnight. Absolute dates and canceling without a write passed. Sent to Wrok; no product or release branch change.

- **DEXI-DEXERION-228:** The two-task date fix passed 124 independent offline checks, including correct deadlines across midnight, delayed consent, retry protection, and no writes on failure. The review did not land the change or verify an installed browser.

- **DEXI-DEXERION-229:** Verified the multi-Task date fix landed exactly as reviewed on E-dev `3f61ec0`. Only the two reviewed files changed; the 124 offline checks apply. All 74 workflows and S-Release are unchanged. No installed or live-provider check was run.

- **DEXI-DEXERION-230:** The playback control fix passed 15 independent offline checks. An old sidebar control no longer pauses or resumes a replacement document in the reviewed tests; refreshed controls still work. No product branch update or native playback verification.

- **DEXI-DEXERION-231:** Verified the playback control fix landed exactly as reviewed on E-dev `3367d0f`. Only the four reviewed files changed; the 15 offline checks apply. All 74 workflows and S-Release are unchanged. Native playback, capture and picture-in-picture were not tested.

- **DEXI-DEXERION-232:** Independently verified the audio Resume fix across same-page navigation in 44 offline checks. It resumes only the original media, preserves retry after a refused play, and rejects stale controls after a real reload. No product branch write or installed playback verification.

- **DEXI-DEXERION-233:** Verified the same-page audio Resume fix landed exactly as reviewed on E-dev `44cc786`. Only the two reviewed files changed; the 44 offline checks apply. All 74 workflows and S-Release are unchanged. Native playback and the installed release checks remain unverified.

- **DEXI-DEXERION-234:** The Settings search engine selector passed 23 independent offline checks. Returning to a second Settings window picked up the saved choice without duplicate writes. A failed save kept the saved choice and showed the error. No native window or live search test; no product branch write.

- **DEXI-DEXERION-235:** Verified the Settings search engine fix landed exactly as reviewed on E-dev `a18c79f`. Only the two reviewed files changed; the 23 offline checks apply. All 74 workflows and S-Release are unchanged. Native Settings focus and live search were not tested.

- **DEXI-DEXERION-236:** The graphics restart fix passed 87 independent offline checks. A pending graphics restart blocks a competing update check, and an update already in progress keeps priority. Native restart and live updates remain untested; no product branch write.

- **DEXI-DEXERION-237:** Verified the graphics restart fix landed exactly as reviewed on E-dev `b02460d`. Only the five reviewed files changed; the 87 offline checks apply. All 74 workflows and S-Release are unchanged. Native restart and live updater behavior remain untested.

- **DEXI-DEXERION-238:** The named-profile session recovery fix passed 62 independent offline checks. A transient startup read error no longer overwrites saved named-profile windows in the reviewed cases. Normal first-run and deliberate deletion still work. No native recovery test or product branch write.

- **DEXI-DEXERION-239:** Verified that the named-profile session recovery fix landed exactly as reviewed on E-dev `059d259`. Only the two reviewed files changed; the 62 offline checks apply. All 74 workflows and S-Release are unchanged. Installed recovery remains untested.

- **DEXI-DEXERION-240:** The tab-wake consent fix passed 11 independent offline checks. In the reviewed tests, only tabs covered by the one-time approval could be woken. No installed browser test or product branch write.

- **DEXI-DEXERION-241:** Verified the tab-wake consent fix landed exactly as reviewed on E-dev `7e73c38`. The three reviewed files match; the 11 offline checks apply. All 74 workflows and S-Release are unchanged. Installed browser behavior remains untested.

- **DEXI-DEXERION-242:** The graphics save confirmation fix passed 37 dedicated offline checks and 138 related regression checks. In the reviewed cases, failed saves no longer report success or trigger a restart, and a successful repair restores the control. Native restart and installation remain untested.

- **DEXI-DEXERION-243:** Verified the graphics save confirmation fix landed exactly as reviewed on E-dev `f99f895`. Three reviewed files changed; the 175 scoped offline checks apply. S-Release and workflows are unchanged. Native restart and installation remain untested.

- **DEXI-DEXERION-244:** The Downloads notification cleanup passed six independent offline checks. Open Downloads views still receive updates; the unused duplicate send was removed. No measurement of installed browser performance or behavior.

- **DEXI-DEXERION-245:** Verified the Downloads notification cleanup landed exactly as reviewed on E-dev `b39edc8`. Only the two reviewed files changed; the six offline checks apply. No installed performance claim.

- **DEXI-DEXERION-246:** The archived Report link fix passed 54 independent offline checks. An explicit link to a missing or non-Report message now shows the existing unavailable state instead of opening another report. Ordinary report selection, editing and Copy passed in fixtures; no installed browser test.

- **DEXI-DEXERION-247:** Verified the archived Report link fix landed exactly as reviewed on E-dev `25a7630`. Only the two reviewed files changed; the 54 offline checks apply. All workflows and S-Release are unchanged. No installed browser verification.

- **DEXI-DEXERION-248:** The Download location display fix passed 28 offline checks. Returning to Settings refreshes a clean field without overwriting a draft or starting another save. No actual download path or installed behavior was tested.

- **DEXI-DEXERION-249:** Verified the Download location display fix landed exactly as reviewed on E-dev `1bf8ed4`. Only the two reviewed files changed; the 28 offline checks apply. Workflows and S-Release are unchanged. Installed Settings behavior remains untested.

- **DEXI-DEXERION-250:** The sidebar repaint change passed 84 offline checks. When Dexi is closed, ordinary chat keeps receiving text without repainting intermediate output; reopening catches up without changing the final reply. Agent and Stop behavior passed in fixtures. Awaiting exact landing; no installed browser or performance measurement.

- **DEXI-DEXERION-251:** Verified the sidebar repaint fix landed exactly as reviewed on E-dev `cc2342f`. Both reviewed files match; the 84 scoped offline checks apply. S-Release and workflows are unchanged. Installed behavior and resource savings remain unverified.

- **DEXI-DEXERION-252:** Recently Closed’s partial restore message passed 124 offline checks. If a tab opens but its history entry can’t be removed, the page explains both outcomes and leaves Remove available without reopening the tab. Awaiting exact landing; installed browser behavior remains untested.

- **DEXI-DEXERION-253:** Verified the Recently Closed fix landed exactly as reviewed on E-dev `3668c8f`. Only the four reviewed files changed; the 124 scoped offline checks apply. S-Release and workflows are unchanged. Installed behavior remains untested.

- **DEXI-DEXERION-254:** The Linux Setup guidance patch passed 15 offline checks. If Setup can’t add a menu shortcut, it no longer tells users to open Dexerion from that menu. The patch is awaiting an exact branch landing. No installer was launched.

- **DEXI-DEXERION-255:** Verified the Linux Setup guidance fix landed exactly as reviewed on E-dev `58ef9d5`. Only the three reviewed files changed; the 15 scoped offline checks apply. S-Release and workflows are unchanged. Packaged installer and updater behavior remain untested.

- **DEXI-DEXERION-256:** The Tab Search and Command Palette patch passed ten offline checks. Search results, keyboard selection, and both drawer entry points matched expected behavior without repeatedly parsing URLs for an unchanged list. Awaiting exact landing; no installed performance gain was measured.

- **DEXI-DEXERION-257:** Verified the Tab Search and Command Palette patch landed exactly as reviewed on E-dev `e048226`. The three reviewed files match and the ten offline checks apply. S-Release and workflows are unchanged; no installed performance gain was measured.

- **DEXI-DEXERION-258:** The Bookmarks folder editing patch passed 79 offline checks. Separate rename and move edits from two windows are both preserved; conflicting changes to the same field are refused without discarding the draft. Awaiting exact landing; no installed-browser test ran.

- **DEXI-DEXERION-259:** Verified the Bookmarks folder edit fix landed exactly as reviewed on E-dev `552043b`. Only the four reviewed files changed; the 79 scoped offline checks apply. S-Release and workflows are unchanged; no installed browser test ran.

- **DEXI-DEXERION-260:** The New Tab task due-date patch passed 20 offline checks. Date and overdue labels matched the original across the tested time zones while reusing formatters during each refresh. Awaiting exact landing; installed speed remains unmeasured.

- **DEXI-DEXERION-261:** Verified the New Tab task due-date change landed exactly as reviewed on E-dev `1b9498a`. Both reviewed files match and the 20 offline checks apply. S-Release and workflows are unchanged; installed speed remains unmeasured.

- **DEXI-DEXERION-262:** The Saved Sessions rename patch passed 17 offline checks. It starts from the latest displayed name, refuses to overwrite a conflicting rename, and leaves the draft available to copy. Awaiting exact landing; installed behavior remains untested.

- **DEXI-DEXERION-263:** Verified the Saved Sessions rename fix landed exactly as reviewed on E-dev `1faa9f1`. The four reviewed files match and the 17 scoped offline checks apply. S-Release and workflows are unchanged; installed behavior remains untested.

- **DEXI-DEXERION-264:** The tab rail redraw patch passed 48 offline checks. Group disclosure and deferred drag updates behaved as expected, and a valid title/URL change with pipe characters no longer suppresses a redraw. Awaiting exact landing; no installed speed gain has been measured.

- **DEXI-DEXERION-265:** Verified the tab rail redraw patch landed exactly as reviewed on E-dev `f0d3d19`. Both reviewed files match and the 48 offline checks apply. S-Release and workflows are unchanged; native drag and installed performance remain untested.

- **DEXI-DEXERION-266:** The browser-label patch passed 47 offline checks. Repeated loading updates no longer rewrite unchanged labels in the fixture; real label changes, address-bar composition, and avatar recovery still worked. Awaiting exact landing; installed performance remains unmeasured.

- **DEXI-DEXERION-267:** Verified the browser-label patch landed exactly as reviewed on E-dev `6c331fb`. Both reviewed files match and the 47 offline checks apply. S-Release and workflows are unchanged; installed performance remains unmeasured.

- **DEXI-DEXERION-268:** The window-close cleanup passed 59 offline checks. Closed windows release their remaining tabs in the fixtures without affecting surviving windows, canceled closes, or session restore. Awaiting exact landing; no installed memory savings were measured.

- **DEXI-DEXERION-269:** Verified the window-close tab cleanup landed exactly as reviewed on E-dev `c71d4a4`. Both reviewed files match and the 59 scoped offline checks apply. S-Release and workflows are unchanged; installed memory use remains unmeasured.

- **DEXI-DEXERION-270:** The History title fix passed 34 offline checks. It corrects the original retained visit’s stored title without delaying pending saves or rewriting deleted visits. Awaiting exact landing; installed behavior and live refresh of an already open History page were not verified.

- **DEXI-DEXERION-271:** Verified that the History title fix landed exactly as reviewed on E-dev `3c3edce`. Only the two reviewed files changed, so the 34 offline checks apply. S-Release and workflows are unchanged; installed behavior remains unverified.

- **DEXI-DEXERION-274:** The unmerged Linux Setup folder-validation fix passed 14 offline checks. An edited path requires fresh validation, and a rejected Browse request no longer shows an error for the old path. Real installer behavior was not tested.
