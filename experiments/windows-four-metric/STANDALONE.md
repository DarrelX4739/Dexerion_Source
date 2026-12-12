# Dexerion's local Windows test runner

No GitHub account, Actions minutes, Python packages, internet access, or paid
meter integration are needed for the runner itself. Run it in an **already
available, disposable, offline Windows lab** with x64 Python 3.12 and the
reviewed exact browser packages staged locally. The runner does not provision
Windows, a meter, or an accelerator. It has not run an admitted Windows
trial yet. A Linux invocation safely returns `hold`.

## Run

Keep the ZIP's `experiments` directory layout. In your disposable x64 Windows
VM, stage this exact structure on a local fixed drive:

    C:\DexerionResourceLab\
      asset-lock.json
      assets\
        dexerion\dexerion.exe
        dexerion\resources\app.asar
        edge\msedge.exe
        chrome\chrome.exe

Include **all** runtime files for each unchanged staged tree, not just those
shown. Do not link to an installation, stage a browser profile, configure a
personal account, substitute new versions, or run on a personal machine.
Use a separate, clean, interactive single-screen lab with external networking
disabled (loopback available). 96 DPI is required, with enough physical work
area for the initial 960×680 window. The controlling actual page geometry is
890×615 physical pixels. The Windows qualifier will hold if the actual native
window cannot meet that geometry or maintain foreground/rendered/retained page
evidence, rather than accepting another workload.

Copy the complete `asset-lock.json` from the reviewed staging step. If
you are the reviewer and already have the exact trusted Windows runtime
trees staged, build the lock once with the included helper:

    py -3.12 .\experiments\cloud-triad-windows\stage_standalone_lock.py `
      --lab-root C:\DexerionResourceLab --confirm-reviewed-stage exact-reviewed-stage

The helper prints the SHA-256 to keep with the custody record. The lock
does not manufacture trust in files supplied by an unknown source. It has:
- `format`: `dexerion-disposable-windows-reviewed-lab-lock-v2`
- `source` and `sourceTree`: the immutable reviewed stock Beta pair or the
  exact Adaptive + restart package pair on E-dev.
- `assets`: keys `dexerion`, `edge`, `chrome`, each mapping every relative
  POSIX-format file path under that staged role directory to its lowercase
  SHA-256. No links, ADS, case collisions, profile pointers, or absolute paths.

The runner independently checks the pinned exact executable hashes, the app
ASAR hash and source/tree identifiers, and checks all locked runtime files
before and after the experiment. It does not look up installed personal
browsers, download anything, or certify a lock generated from arbitrary files.
Only use a lock whose own SHA-256 arrived separately through the reviewed
asset-stage provenance. Source-revision strings alone are not proof of those
files' origin. Use `--reviewed-build adaptive-restart-review` at lock creation for the
reviewed E-dev package, whose mode and restart behavior passed native Windows
checks. Stock is the default. Staging a different executable, archive or
source/tree pair cannot qualify. A future browser version needs a new
reviewed pin and native fit check; no arbitrary executable mode is supplied.

    py -3.12 .\experiments\cloud-triad-windows\run_standalone_lab.py `
      --lab-root C:\DexerionResourceLab `
      --reviewed-lock-sha256 <64-hex digest> `
      --confirm-disposable-lab disposable-offline-lab

The final receipt is printed and exclusively created as
`C:\DexerionResourceLab\receipt.json` only when fully admitted. It is not
uploaded or published. Use a newly provisioned lab root for repetitions.
A refused run prints a fixed, sanitized hold; no partial metrics or private
runtime details are exported. A caller's lab attestation is not a hardware
or VM proof; custody must be established externally.

Use the exact same command with only `--check-hardware` (no lab paths) to preflight hardware.
It does not open a browser or report benchmark success.

The full runner **requires measured GPU and physical energy on every arm**.
It cannot fall back to a CPU/RAM pass. It first qualifies a single matching
hardware WDDM adapter with a bounded Direct3D 11 idle/active/idle control
and a WARP negative, and opens a real Windows EMI device channel. It then
requires matching timed engine bounds for the whole owned browser Job and
metered device energy on all six arms. Missing or contradictory data hold
the run before a result is admitted. The timed result covers the qualified
engine, not every driver engine or whole-device GPU percentage. Watts are
for the declared EMI device channel, not browser-only energy or the Power
usage label shown in Task Manager.

A separate post-window Windows performance-provider file can add owned
engine activity and dedicated/shared video-memory details where the driver
exposes them. These are distinct from timed results, have no raw PIDs or
paths, and video allocations can overlap across processes. Neither the timed
Direct3D hardware route nor the video-memory provider has passed an actual
hardware-enabled lab run here. A normal cloud VM without those Windows
counters cannot pass this full benchmark. Existing earlier CPU/RAM results
were deliberately scoped diagnostics, not passed four-metric benchmarks.

[Microsoft on GPU statistics in Task Manager](https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/) and
[Microsoft on Windows Performance Counters](https://learn.microsoft.com/en-us/windows/desktop/perfctrs/about-performance-counters).

## Native qualification checklist

1. First prove owned Job Object lifetime and memory controls on the exact
   offline disposable Windows host. Run the existing inert born-and-exited
   child and the unrelated/owned same-image memory controls before browser
   arms. Reject if any consume unowned processes, fail to preserve exited
   child CPU, or cannot use real forward physical desktop captures. No
   Microsoft/network services are needed for those controls.
2. As a separate role API check, launch a benign local helper and child
   **inside** the reviewed owned Job Object with an exact inert test
   `--type=renderer` argument on the same staged image. Verify the expected
   allowlisted type is observed from the held Windows handle. Check two
   contradictory type switches, an unowned same-image test process, and a
   different owned executable: no positive role attribution for those
   inputs; nothing from the unowned handle is read by the snapshot.
3. Run stock with identical visible payload and valid ten-document
   retention on all six admitted fresh-profile arms. Do not use CDP,
   weaken sandbox settings, lower the GPU mode, ignore lost processes, or
   substitute estimated values. To test the role API separately from the
   owned CPU bracket, process metadata is read only after the last timed
   and optional-device endpoint.
4. Verify root count one and all fixed-role live memory and cumulative
   process-time totals reconcile; zero is valid for a measured empty
   role bucket, never for an unavailable per-process metric. If a
   vendor version refuses the optional command-line ABI or uses
   noncanonical switches, retain RAM/CPU under unclassified. Compare
   snapshot time/readings separately from whole-bracket Job CPU and
   endpoint RAM. These projections are not instantaneous Task Manager
   rates and do not measure named tabs or background-session ancestry.
