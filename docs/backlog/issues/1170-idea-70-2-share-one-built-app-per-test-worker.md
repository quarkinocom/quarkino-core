# IDEA-70.2 — Share one built app per test worker

> Carried over from the previous tracker: issue 1170, opened 2026-09-28. Milestone: M70 — Module Contract & Composition. Labels: area::dx, area::ops, area::testing-perf, type::idea.

> **Raised during:** M70 — Module Contract & Composition · **Breakdown:** [`docs/milestones/M70-module-contract.md`](../blob/main/docs/milestones/M70-module-contract.md)

## The idea

Share one built app per test worker.** #1148 names it as the largest CI win available. Module composition makes it easier, since apps with the same selection are interchangeable. · after M70 · M

## Decision

- [ ] Approved into a milestone — target:
- [x] Deferred — revisit after: the in-process caches have one registry with a reset; approved 2026-10-07, tried the same day and measured unsafe as planned (see the note of that date)
- [ ] Declined — reason:
