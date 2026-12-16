# IDEA-74.4 — Background migrations (batched data migrations that run after the deploy, with a "must…

> Carried over from the previous tracker: issue 1227, opened 2026-09-28. Milestone: M74 — Release Engineering: versions, install, upgrade. Labels: area::api-contract, area::dx, area::ops, type::idea.

> **Raised during:** M74 — Release Engineering: versions, install, upgrade · **Breakdown:** [`docs/milestones/M74-release-engineering.md`](../blob/main/docs/milestones/M74-release-engineering.md)

## The idea

Background migrations** (batched data migrations that run after the deploy, with a "must finish before the next stop" rule, as GitLab does). Only needed when a table is too large for an in-transaction backfill. · when needed · L

## Decision

- [ ] Approved into a milestone — target:
- [x] Deferred — revisit after: a migration first needs a backfill over a table of about a million rows (owner, 2026-10-07)
- [ ] Declined — reason:
