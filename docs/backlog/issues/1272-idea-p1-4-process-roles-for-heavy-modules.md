# IDEA-P1.4 — Process roles for heavy modules

> Carried over from the previous tracker: issue 1272, opened 2026-09-28. Milestone: Backlog & Tech-Debt. Labels: area::dx, area::ops, effort::M, persona::devops, persona::dx, type::idea.

> **Raised during:** P1 Core Foundation (programme) · **Breakdown:** [`docs/milestones/P1-core-foundation.md`](../blob/main/docs/milestones/P1-core-foundation.md)

## The idea

Process roles (`realtime`, `ai-worker`, `payouts-worker`) via `startWorker({ roles })`, so a heavy module runs in its own process. It needs a heavy module first (chat, AI jobs).

**Suggested timing:** with the first heavy module

## Decision

- [ ] Approved into a milestone — target:
- [x] Deferred — revisit after: the first module whose jobs must not share a process (owner, 2026-10-07)
- [ ] Declined — reason:
