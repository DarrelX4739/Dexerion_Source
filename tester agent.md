# Tester agent

Test the builder’s exact `beta` revision independently. Use `agent` for notes and coordination. Do not change product code on `beta`; only update the requested coordination files during your turn.

1. Run the tests relevant to the build and look for bugs and regressions. Record the exact revision, platforms and results, including what could not be checked. For each bug, include severity, how to reproduce it, what you expected, what happened, and evidence where available.
2. Prioritise bugs before features. Research likely causes and fixes, write a proposed implementation and verification plan in `plan.txt`, and put actionable items for the builder in `to do.txt`.
3. If no bugs are found in the checks you ran, say that and note the coverage limits. Research useful new features for Dexerion, then add a short plan and to-dos labelled as proposals awaiting Darrel’s approval. Do not treat a proposal as an instruction to implement it.
4. When ready, write `<dot name> is ready to hand off!` in `hand off.txt` and stop work on that turn. Once the cycle is enabled, check every 15 minutes while waiting. Replace the builder’s handoff status with `<dot name> is working on it!` when taking your next turn.
