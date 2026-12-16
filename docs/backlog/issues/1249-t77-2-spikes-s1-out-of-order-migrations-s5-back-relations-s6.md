# T77.2 — Spikes: S1 (out-of-order migrations), S5 (back-relations), S6 (Renovate)

> Carried over from the previous tracker: issue 1249, opened 2026-09-28. Milestone: M77 — Packaging & Distribution for Custom Projects. Labels: area::api-contract, area::dx, area::ops, effort::M, persona::data, persona::devops, type::task.

> **Milestone:** M77 — Packaging & Distribution for Custom Projects · **Breakdown:** [`docs/milestones/M77-packaging.md`](../blob/main/docs/milestones/M77-packaging.md)
> **Depends on:** T77.1 (draft)

## Goal

Three unknowns can each sink the approach. Answer them on throwaway branches first.

**Personas:** 🗄️ Data · ⚙️ DevOps

## Target state

A written report per spike, attached to the ADR:

- **S1:** a migration folder of core migrations plus fake module migrations with **interleaved
  timestamps**, including one **older than migrations already applied**. `migrate deploy` is run on
  a fresh database and on a previous-release database. Record the order, checksum and `migrate
status` behaviour. If out-of-order application is refused or silently skipped, adopt the Rails
  rule: rewrite timestamps on copy.
- **S5:** a project module relating to `User` in two ways. (a) `quarkino build` injects the
  back-relation field into the **copied** kernel schema only. (b) A scalar FK column plus an
  SQL-level constraint, with `db:check` taught to accept it. Measure generate and diff cleanliness.
- **S6:** Renovate on the self-hosted GitLab bumps a private `@quarkino/*` package from the group
  registry and a component include pinned to `$CI_SERVER_FQDN`, and runs `postUpgradeTasks`. Record
  a green MR with no human edit.

## Acceptance Criteria

1. Given S1, then the report states the rule the build adopts, with the observed behaviour quoted.
2. Given S5, then one option yields clean `generate` and `migrate diff --exit-code 0`, and it is
   chosen, or the milestone stops with the reason.
3. Given S6, then a Renovate MR on a sample project is green and merge-ready without edits.

## Definition of Done

- [ ] Three reports in `docs/decisions/D-006-packaging/spikes/`.

## Risks / edge cases

If S5 fails both ways, project modules cannot relate to kernel models through
Prisma relations. The fallback is ids plus service calls, recorded as a limitation. It is not a
blocker for modules that only add their own tables.

---
