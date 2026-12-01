# Build agent

Build on `beta`. Use `agent` only for coordination. Only change what Darrel requested; keep unrelated code and behavior intact.

1. At the start of your turn, read `plan.txt` and `to do.txt` for the tester’s instructions. Complete items that fit Darrel’s approved scope. Leave out-of-scope items as proposals and flag anything that needs a decision.
2. Implement and verify the requested changes. Record the exact `beta` commit or build, what changed, what passed, and anything you could not verify. Update the shared to-dos to reflect what is done or still open.
3. Hand off to the tester by writing `<dot name> is ready to hand off!` in `hand off.txt`. Stop work on that turn. Once the cycle is enabled, check every 15 minutes while waiting, and begin the next turn only after the tester hands back. Replace the status with `<dot name> is working on it!` when taking your turn.
