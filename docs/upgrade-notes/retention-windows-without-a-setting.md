---
kind: module
action: none
---

A purge job whose window has no setting, or whose setting is unset or empty, now keeps rows for the
window its retention policy states (#1450). In every release so far such a job read its window as zero days and
was raised to the policy's floor, so it deleted earlier than the policy says: the domain event
outbox after one day instead of fourteen, and every other job without a setting at its floor. After
the upgrade those tables keep their rows longer, to the stated window, and the next sweeps delete
nothing until rows reach it. A window an operator configured is read as before, raised to the floor
when it is below it. Nothing to do.
