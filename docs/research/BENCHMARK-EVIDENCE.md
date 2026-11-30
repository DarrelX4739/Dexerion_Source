# Benchmark evidence and claim limits

Snapshot: 30 November 2026. The 20% target was a goal, not an achieved product claim. The results below concern their exact historical builds and test environments, not the current Beta or any release.

| Experiment | Verified outcome | What it does not prove |
|---|---|---|
| [Windows, packaged Dexerion versus Edge, before tab sleep](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46146940206) | Sixteen matched pairs across four synthetic workloads. Dexerion used roughly 29% more private resident RAM with one active tab, 18% more at single-tab idle, 15% more with nine distinct sites and a static foreground, and 21% more with nine sites and an animated foreground. | Not a performance finding for newer builds. Light-load CPU readings were too coarse for a general claim. |
| [Windows, exploratory long-idle Edge pair](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46171992350) | One serial nine-tab synthetic run reported 43% to 45% lower whole-browser private resident RAM for Dexerion after roughly 4.5 to 4.8 minutes. Dexerion slept eight background tabs. In the seeded wake check, Dexerion did not retain unsaved text; Edge did. Both retained the cookie and local storage fixtures. | One non-equivalent pair cannot substantiate “up to 40% lighter” or an everyday RAM advantage. |
| [Linux live-tab Chrome and Firefox matrix](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46192904743) | Chrome and Firefox each qualified in 16 of 16 trials, but Dexerion qualified in zero: its first fixture tab failed the load gate. | No matched Linux browser comparison can be computed from this run. |
| [Windows installed Firefox, Chrome and Edge matrix](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46193018057) | Initial hosted matrix did not qualify enough complete pairs because of setup and tracing failures. | No Windows ranking across those three competitors or against Dexerion. No qualified Dia comparison was recorded. |
| [C++ parity](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46104450961) | Pure experimental Memory Saver, Adaptive Power, Focus Timer, and Task policies passed parity checks. Boundary profiling found that crossings and marshalling could cost more than direct JS for these workloads. | Not evidence that porting the product would improve browser speed or memory. The shipping Electron browser still used its JS implementation in the experiment. |

Further scoped observations:

- An earlier [software-rendered Linux run](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46105995589) observed roughly 27% to 31% lower PSS than Chrome on selected fixtures. Different process counts, a virtual display, and a later non-qualifying matched harness make this inappropriate for a stock-browser marketing comparison.
- A [Windows renderer sensitivity experiment](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46131835156) measured about 40 MiB less site-renderer private resident RAM for nine tabs in a minimal stubbed fixture. It was not a product change, did not validate sign-in or full extension parity, and was not an Edge comparison.
- Saved generated-site revisions showed a retained heap reduction of about 12 MB at 32 sites in isolated account-load trials. Regular chat showed negligible change. One six-site load was slower, from about 11.2 ms to 13.7 ms. This is a targeted trade-off, not ordinary-browser RAM.
- [Windows title-change attribution](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46115837790) found avoidable full-state deliveries under an intentionally aggressive nine-tab title timer. The Windows diagnostic qualified; the Linux URL guard did not. Treat that as a specific hotspot, not a whole-product CPU estimate.
- One matched Linux unpacked package comparison measured the archive at about 53.7 MB before, 30.2 MB after. A roughly 44% smaller archive is a disk/packaging improvement, not a RAM, CPU or GPU reduction.

## Re-test requirements

1. Pin the browser revisions and run alternating paired trials with the same viewport, workload, visible readiness, live/background tab state, software/hardware rendering mode, and fresh or seeded profile conditions.
2. Measure the full owned process tree with generation-aware checks. Report private resident RAM or PSS explicitly; don't combine different measurements or compare across separate machines.
3. For sleep claims, verify real wake and retention of realistic state, including unsaved text, alongside RAM. Report exclusions and invalid trials.
4. Treat physical GPU, power, battery life and all-axis superiority as unverified until reproduced on suitable hardware. Do not extrapolate from hosted VM counters or microbenchmarks.

