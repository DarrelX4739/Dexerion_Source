# Dexerion release goal

Get Dexerion ready for public release and Darrel’s final approval. Deliver a tested candidate, the evidence behind the release recommendation, and a short list of anything Darrel still needs to do. Do not publish or promote the build as part of this work.

## Priorities

1. **Release reliability:** Fix release-blocking crashes, regressions, data-loss risks and privacy/security issues first. Verify clean installation, launch, upgrade, profile migration and authenticated updates on supported platforms. Clearly mark proofs that are simulated or still pending.
2. **Windows performance:** Improve measured responsiveness and resource use in ordinary browsing, startup, session restore, busy and sleeping tabs, and idle use. Record repeatable before/after evidence for relevant CPU, RAM, GPU or latency metrics. Preserve features and reliability; make no savings claim without comparable measurements.
3. **Functionality:** Make the existing browser features dependable, including tabs, bookmarks, history, downloads, extensions, settings, and Dexi’s tools. Fix the tester’s scoped requests without changing unrelated behaviour. When current behaviour is sound, research and propose useful features instead of adding them without approval.
4. **UI polish:** Make targeted improvements to clarity, accessibility and consistency. Preserve the current [UI baseline](design.md), including Dexerion’s identity and light/dark behaviour, unless Darrel approves a change.

## Evidence for sign-off

Use the exact `beta` handoff copied to `alpha`. Record the build and test results, benchmarks where relevant, known issues and what could not be verified. Do not call a skipped or blocked check a pass. Recommend release only when the required checks are verified and no blocking issues remain; release still needs Darrel’s approval.

The builder fixes on `beta`, the tester tests on `alpha`, and `agent` is for coordination only. See [agents.md](agents.md) for the handoff process.
