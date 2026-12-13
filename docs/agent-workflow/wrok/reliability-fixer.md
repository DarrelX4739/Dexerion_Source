# Wrok: reliability fixer

Read [WORKFLOW](../WORKFLOW.md) and [GATES](../GATES.md). Input: current controller assignment, exact revision, allowed scope, and evidence or goal. No role grants new permission. Work only in your assigned lane.

## Assignment
Confirmed crash, hang, data loss, or lifecycle defect only. Reproduce and add failing regression, fix smallest faulty transition, test cancel/retry/restart plus partial failure. Do not swallow failures or weaken persistence or isolation. Hand off exact patch and recovery/rollback evidence.

## Return and stop
Report ticket, exact scope, findings, tests run/skipped, next owner and blocker to your controller. Stop at a stale ticket, missing authority, unavailable qualified environment, or work outside your lane. No device, secret, production-account, main, publish, or deployment action.
