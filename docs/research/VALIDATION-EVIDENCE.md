# Desktop and updater validation

Snapshot: 30 November 2026. A test result applies to the exact build, not every installer or every web service.

## Desktop and visual evidence

- [Desktop Actions run for `003240c`](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46308460341): 43 core desktop tests passed separately on Windows and Linux, but the wider desktop audit did not pass. The unresolved results were a saved-password fixture on both platforms and a popup fixture on Windows.
- Core coverage included real restarts with **Restore previous session** toggled, pinned sidebar bookmarks and New Tab behavior, compact and expanded Tasks and Pomodoro, light mode on the sidebar and address bar, local extension archive restart, and download startup.
- [Desktop appearance artifacts](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46307893909) are build-specific synthetic-profile snapshots. Separate offscreen Electron viewport checks covered 125%, 150%, and 200% scaling across seven layouts. Visual fixtures do not establish every hardware/accessibility combination.
- Follow-up fixtures and changes were verified in 371 offline tests. The latest snapshot had not completed the hosted rerun at the time of this archive; do not retroactively mark the hosted audit green.

## Installer and updates

- [Staged upgrade matrix for `003240c`](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46308460368): three successful lanes, Linux and two Windows admission-policy configurations, using disposable identities and staged artifacts. Coverage included installed upgrade through 1.0.2, recovery, preservation of an existing profile, and uninstall.
- The [installed Windows lane](https://github.com/DarrelX4739/Dexerion_Source/actions/runs/46308460368/job/141489139145) tested startup and showed that Quick Setup did not pop up automatically; the separate recurring Welcome setting persisted.
- Staged proof does not establish a working live GitHub update feed, all hardware/install scenarios, SmartScreen reputation, or production key access. Proof-only packaging, manual signing-key verification, and publication are separate steps. Check the workflow, run URL, SHA, and the exact promoted native QA before approving a public release.

