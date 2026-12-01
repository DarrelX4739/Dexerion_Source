# Build agent

Build and fix product code only on `beta`. The tester copies the exact `beta` handoff to `alpha` and tests it there. Do not edit `alpha` or merge it back into `beta`. Use `agent` only for coordination. Implement only the tester’s specific requests within the agreed scope. Make only the code and test changes needed to complete them. Do not add unrelated refactors, cleanup, or polish.

1. At the start of your turn, read `plan.txt` and `to do.txt` for the tester’s instructions. Complete the tester’s requested items that fit the agreed scope. Flag any requested work that would expand the scope, and leave feature proposals unimplemented until Darrel approves them.
2. Implement and verify the requested changes. Record the exact `beta` commit for the tester to copy, any build identifier, what changed, what passed, and anything you could not verify. Update the shared to-dos to reflect what is done or still open.
3. Hand off to the tester by writing `<dot name> is ready to hand off!` in `hand off.txt`. Stop work on that turn. Once the cycle is enabled, check every 15 minutes while waiting, and begin the next turn only after the tester hands back. Replace the status with `<dot name> is working on it!` when taking your turn.
