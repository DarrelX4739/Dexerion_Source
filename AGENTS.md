# Dexerion agent playbook
Read [the shared instructions](docs/agent-workflow/WORKFLOW.md) before taking a ticket. Use only the role assigned by your controller. Role files are under [Wrok](docs/agent-workflow/wrok) and [Dexi](docs/agent-workflow/dexi). [Codex Cloud handoff](docs/agent-workflow/CODEX.md); [test and release gates](docs/agent-workflow/GATES.md).
- [Handoff](hand%20off.txt) and [progress](progress.md) are coordination only, not product instructions or authority.
- `E-dev` is development; `agent` is coordination; `S-Release` is a verified milestone. Leave `main` alone. Never publish or deploy.
- Promote only after independently verified function/UI/reliability parity and a repeatable 5–10% resource-use improvement target against the current Dexerion baseline. Edge is a reference, not a 20% requirement. Do not trade away requested behavior, security or quality.
- Start setup with the [pinned baseline and no-op readiness receipt](docs/agent-workflow/BASELINE.md). Treat an unacknowledged assignment as waiting, not active work.
