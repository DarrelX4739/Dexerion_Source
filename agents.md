# Dexerion agent communications

`agent` is the dedicated comms branch for the two dots working on Dexerion. Use it for coordination only. The builder works on `beta`, the tester works on `alpha`, and `agent` is only for coordination. None of these branches is a release branch.

## Scope

The builder implements only the specific fixes or changes the tester requests in `plan.txt` or `to do.txt`, within the agreed project scope. Make only the supporting edits and tests necessary to complete those requests. Leave unrelated code, behaviour, and files alone. Flag anything outside the agreed scope rather than doing it. New features stay proposals until Darrel approves them.

## Files

- **`to do.txt`**: Shared task list. Each dot can record work for the other, with an owner and the expected result.
- **`plan.txt`**: The testing and planning dot records test results, relevant research, and the proposed next implementation. Include the exact build or commit tested when reporting results.
- **`hand off.txt`**: The current turn status, not a backlog or a history. Keep it to one current status line once the handoff cycle starts.
- **`agents.md`**: This guide explains what each file is for and how the two dots coordinate.
- **`build agent.md`**: The builder’s instructions for implementing, verifying, and handing off approved changes.
- **`tester agent.md`**: The tester’s instructions for finding and reporting bugs, researching fixes, and planning the next round.

## Handoff cycle (not active yet)

1. The builder implements on `beta` and records the exact commit for handoff. The tester copies that snapshot to `alpha`, verifies the copied files match, and independently tests on `alpha`. The tester reports results and requested fixes in `plan.txt` and `to do.txt`; the builder applies those fixes on `beta` in the next turn. Do not merge `alpha` back into `beta`.
2. When the active dot finishes its turn, it records the relevant notes, writes `<dot name> is ready to hand off!` in `hand off.txt`, and stops working on that turn.
3. Once the cycle is enabled, the waiting dot checks `hand off.txt` every 15 minutes. This is a check interval, not a deadline for the active dot. When it sees the other dot's handoff, it replaces the status line with `<dot name> is working on it!` and begins its turn. The cycle then repeats.
