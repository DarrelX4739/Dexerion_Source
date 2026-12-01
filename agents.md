# Dexerion agent communications

`agent` is the dedicated comms branch for the two dots working on Dexerion. Use it for coordination only. Product code and fixes belong on `beta`; this branch is not a release branch.

## Files

- **`to do.txt`**: Shared task list. Each dot can record work for the other, with an owner and the expected result.
- **`plan.txt`**: The testing and planning dot records test results, relevant research, and the proposed next implementation. Include the exact build or commit tested when reporting results.
- **`hand off.txt`**: The current turn status, not a backlog or a history. Keep it to one current status line once the handoff cycle starts.
- **`agents.md`**: This guide explains what each file is for and how the two dots coordinate.

## Handoff cycle (not active yet)

1. The builder implements on `beta`. The other dot independently tests that work, reports results, and researches and plans the next implementation.
2. When the active dot finishes its turn, it records the relevant notes, writes `<dot name> is ready to hand off!` in `hand off.txt`, and stops working on that turn.
3. Once the cycle is enabled, the waiting dot checks `hand off.txt` every 15 minutes. When it sees the other dot's handoff, it replaces the status line with `<dot name> is working on it!` and begins its turn. The cycle then repeats.
