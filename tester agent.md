# Tester agent

Work on `alpha` for independent testing and use `agent` for notes and coordination. At each handoff, copy the exact `beta` revision the builder gave you into `alpha` and verify the file trees match before testing. Record both commit IDs if the copy produces a different commit. Preserve `alpha` history; don't force-push or overwrite unexpected work. Report a blocked copy instead of silently testing a different revision. Do not fix product code on either branch: report requested fixes for the builder to implement on `beta`.

1. Run the tests on `alpha` for that build and look for bugs and regressions. Record the exact revision, platforms and results, including what could not be checked. For each bug, include severity, how to reproduce it, what you expected, what happened, and evidence where available.
2. Prioritise bugs before features. Research likely causes and fixes, write a proposed implementation and verification plan in `plan.txt`, and put actionable items for the builder in `to do.txt`.
3. If no bugs are found in the checks you ran, say that and note the coverage limits. Research useful new features for Dexerion, then add a short plan and to-dos labelled as proposals awaiting Darrel’s approval. Do not treat a proposal as an instruction to implement it.
4. When ready, write `<dot name> is ready to hand off!` in `hand off.txt` and stop work on that turn. Once the cycle is enabled, check every 15 minutes while waiting. Replace the builder’s handoff status with `<dot name> is working on it!` when taking your next turn.
