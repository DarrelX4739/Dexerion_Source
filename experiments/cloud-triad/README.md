# Dexerion cloud comparison kit

This kit is for a private, disposable Linux cloud VM with genuine Google Chrome Stable and Microsoft Edge Stable already present. Pin the exact Dexerion Linux executable and app archive, use one host and one isolated X11 display for all three browsers, and run each in a fresh test profile. No laptop or main-branch change is needed. No part is a measured result yet.

**Current result:** 25 test cases passed for the runner, fixture, matching pixels, binary gates and score rules. Another 29 checks passed for the collector and its inert process preflight. The local cloud actually attempted the smoke entry and refused before starting any browser: no usable display, delegated Linux accounting scope, input tool, installed Edge, or installed Chrome Stable. The included hosted workflow is an unsubmitted proposal. It must not run without approval, and it may fail the same gates on a different host.

## Run on a qualified cloud VM

1. Fill out a copy of `example.manifest.json` with the exact source, real absolute ELF paths (not shell launchers), browser versions, authentic package provenance and SHA-256s. Pin the actual built `resources/app.asar` too. The example contains deliberately unusable competitor placeholders, never a stand-in for the real packages. Separate source, installed Linux identity and Windows identity.
2. Have the approved disposable environment provide one authenticated local X11 display with a window manager, normal browser sandbox, `xdotool`, `xdpyinfo`, `xprop`, ImageMagick `import`, and an ordinary non-root account with an exclusive delegated cgroup-v2 parent. Use egress-isolated synthetic local data, no personal profile, not a live shared browser session. The script does not install apps or change protection settings.
3. Run these commands in order. Each output directory must be fresh. In any case of missing inputs or scope, retain the HOLD receipt and do not substitute Chromium or a remote/headless tab.

   ```sh
   python3 run_triad.py doctor --config /absolute/manifest.json
   python3 run_triad.py smoke --config /absolute/manifest.json \
     --out /absolute/fresh-smoke --confirm-isolated-display
   python3 run_triad.py run --config /absolute/manifest.json \
     --out /absolute/fresh-comparison --confirm-isolated-display
   ```

   Smoke proves real on-screen matched page output and real CPU/private RAM reads for each browser, not a resource result. Run the full lane only if smoke qualifies. Reports and any stop reasons are written to `receipt.json`. Do not call an early subprocess exit or an empty reading a near-zero mean.

## Measurement and interpretation

- This first scenario is one quiet foreground tab serving a read-only loopback fixture. Calibrate to the exact same 900×600 physical page viewport despite different address bars and sidebars. Inspect the content actually captured from the isolated display, with only the four predeclared 12×12 corner masks for Dexerion's rounded view. No substitute screenshot of the original HTML and no JS heartbeat. Match the visible pixels before and after the interval and monitor active-window changes. This does not claim animated frame or audio equivalence.
- The browser and its descendants enter an empty dedicated cgroup before exec. `cpu.stat` includes work from processes that start and stop within the interval. The suite verifies a short-lived process raises the counter before it starts a browser. A PID-generation-bracketed `smaps_rollup` sweep reports private resident memory (not PSS, commit, package file size, or anonymous-only bytes). No silent zeros or role reassignment if any read is unavailable. Display, window manager, fixture server and observers are outside the measured scope; no whole-system accounting claim.
- Match all browser arms on the same display/host/boot and maintain normal security policies. Same-build pairs set a predeclared observed noise floor; six order-balanced triads report every paired CPU/RAM delta and close comparisons as unresolved. No universal confidence or broad "faster" claim from one quiet workload. Startup services, real-media presentation, multi-tab behaviour and release feature parity are separate tasks.
- Hardware GPU is **unmeasured**, not zero, on this virtual-display lane. Linux software-display numbers do not prove Windows efficiency, hardware GPU parity or the target across 18 of 20 tasks.
- The local GitHub workflow proposal reuses the existing source-only build/display scaffold, pins beta commit/tree, targets E-dev only, stages official browser packages from the Ubuntu image and runs the measurement only if smoke qualifies. It publishes no app and has read-only repository permissions. If specifically approved, only the sanitized synthetic receipts go to the public job log; no stored GitHub artifact is created. Do not change main or use a paid/larger runner.

## Verify safely without a browser

```sh
python3 -m unittest -v test_score.py test_visual_preflight.py test_runner.py
(cd collectors && python3 test_linux_owned_cgroup.py)
```

References: [Linux kernel cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html), [X.Org Xvfb](https://xorg.freedesktop.org/releases/X11R6.8.2/doc/Xvfb.1.html), [systemd delegation](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html#DelegateSubgroup=), [GitHub-hosted Ubuntu browser inventory](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md), and [existing Dexerion build scaffold](https://github.com/DarrelX4739/Dexerion_Source/blob/a51b44ec4de6fc1bf5ff6c83a6cc8a810218a66b/.github/workflows/dexerion-linux-browser-benchmark.yml).
