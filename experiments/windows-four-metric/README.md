# Dexerion Windows resource benchmark

This is an isolated benchmark tool, not part of Dexerion or its installer.
The reviewed Actions job builds an exact stock source snapshot, admits signed
Microsoft Edge and Google Chrome versions by hash, and launches all three with
fresh disposable profiles. The fixture serves local inert pages. Windows
foreground, client geometry, captured pixels, and retention of all ten
documents must qualify. If the fixture, binary identities or cleanup fail the
job returns HOLD and does not report a partial result. Two runs per browser
are mirrored in order (Dexerion, Edge, Chrome, Chrome, Edge, Dexerion).

| Metric | What the runner reports |
|---|---|
| CPU | Owned Windows Job Object combined user/kernel CPU over a nominal 60-second monotonic bracket, including processes that exit during the window. One logical core equals 100%; the receipt uses thousandths of a percentage point and rounds outward. |
| RAM | Native private working-set bytes immediately after the CPU bracket, summed over one stable identified Job inventory. This does not mean total shared memory or peak usage. |
| GPU | A result needs a usable hardware adapter, verified process ownership for the whole observation, and a positive timed control. No software-rendered or guessed Task Manager percentage counts as hardware utilisation. Unsupported scope reports null. |
| Power | A real Windows Energy Metering Interface channel, where exposed and readable. The runner samples accumulated energy and meter time in a separate bounded helper. Reports joules and mean watts for that device channel only. No process or wall draw attribution, and no assumption that hardware meter and CPU endpoints share a clock. |

Use a disposable eligible Windows benchmark host. A standard hosted runner
may provide CPU and RAM but lack an eligible adapter and a physical power
meter. That is a missing measurement, not zero usage or a failed performance
comparison. Do not compare unlike hosts, extrapolate this specific multi-tab
workload to everyday use, or use the diagnostic to claim release readiness.
The two repeated trials are a sanity check, not a statistical ranking.

The source tests can run with Python on a non-Windows machine; this does not
verify native metering. The repository workflow is narrowly scoped to the
reviewed E-dev commit and runner image. To benchmark a different candidate,
review and pin its Git commit, tree, executable and app archive hashes,
preserve the workload and admission controls, and requalify the exact
Windows and vendor browser versions. Do not install or publish anything
from this benchmarking workflow.

Native API references:
- [Process Memory Counters EX2](https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters_ex2)
- [Energy Metering Interface](https://learn.microsoft.com/en-us/windows-hardware/drivers/powermeter/energy-meter-interface)
- [GPU metrics in Windows Task Manager](https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/)

### Standard host versus calibrated hardware

The default standard Windows job runs real DXGI discovery under a separate
timeout and reports a specific missing-GPU reason. The included optional
DXCore collector can query named hardware engines for the live job only
when an independent, reviewed, same-LUID D3D11 timing control supplies
the calibration. The standard job does not supply that calibration and
never calls its runtime counter path. GPU or power numbers are not
promised for a standard VM.
