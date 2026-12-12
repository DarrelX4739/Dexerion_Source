# Missing-view navigation history probe (E-dev experiment)

Default **off**. This is a source experiment on the exact S1.0.0 tree; it is not shipped or qualified. The shell still receives every full state, every field, and every live navigation-history query. With the trial enabled, only a known null/undefined WebContents skips the stock try/catch. It does not change readiness, tab sleep/restore, visible behavior, history storage, profile data, installer or updates.

Run `node experiments/missing-view-history/fdbb9377/paired-test.cjs` at the project root. It checks stock, default-off and test-only enabled using exact source excerpts and a simulated Electron window. Six paired cases cover ordinary load events and address changes, workspaces, pinned/split items, absent and failing views, and activation after restoration. For 30 modeled updates with 9 logical tabs and 1 live, all 30 back/forward attempts and the outgoing state stayed identical, while caught missing-view exceptions fell from 240 to 0. A fully live control kept all 270 back and 270 forward calls.

Opt in to this experiment only in a disposable test process by starting it with `DEX_E_DEV_SKIP_MISSING_NAV_HISTORY_PROBE=1`. This is not a user setting. Keep stock behavior by omitting it. A separate extracted-projection Node diagnostic saw about 65 microseconds per modeled state saved for the 9-logical/1-live fixture. Neither that diagnostic nor this replay estimates native Windows CPU, GPU, RAM, responsiveness, or performance versus Edge.

Do not activate by default before a neutral installed parity run and a separate randomized native A/A and stock A/B comparison, with the exact same effective task output and aged-tab, 9-live, and one-live workloads.
