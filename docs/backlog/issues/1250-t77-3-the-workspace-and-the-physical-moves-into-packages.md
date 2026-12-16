# T77.3 — The workspace, and the physical moves into packages

> Carried over from the previous tracker: issue 1250, opened 2026-09-28. Milestone: M77 — Packaging & Distribution for Custom Projects. Labels: area::api-contract, area::dx, area::ops, effort::L, persona::dx, persona::qa, type::task.

> **Milestone:** M77 — Packaging & Distribution for Custom Projects · **Breakdown:** [`docs/milestones/M77-packaging.md`](../blob/main/docs/milestones/M77-packaging.md)
> **Depends on:** T77.1, T77.2

## Goal

Move files into the package layout D77.2 names, with behaviour unchanged, using the
path-guard list M70 T70.7 produced.

**Personas:** 👨‍💻 DX · 🧪 QA

## Current state

One package. Only `newsletter` has moved (`src/modules/engagement/newsletter/`,
M70 T70.7). That move produced the list of every path-based guard to update.

## Target state

`packages/{kernel,contracts,content,commerce,engagement,cli}` and `apps/reference`,
with pnpm (if D77.1), TypeScript project references, and the gate running from the root.

## Sub-tasks

- [ ] ST1 Workspace tooling and CI caching.
- [ ] ST2 Move packages one at a time (engagement → content → commerce → kernel), each its own MR
      with `openapi.json` byte-identical and the gate green.
- [ ] ST3 Path-based guards updated per M70 T70.7's list, each sabotage-checked on the new path.

## Acceptance Criteria

1. Given each move MR, then `openapi.json` is byte-identical, the test count is equal, and `git log
--follow` works on moved files.
2. Given each path-based guard, then it is sabotage-verified on the new layout (it still fails when
   its subject is broken).
3. Given the workspace, then a package importing another package's internal path fails `tsc`
   (project references plus `exports`, completed in T77.4).

## Definition of Done

- [ ] ACs per MR; CI time recorded before and after (moves must not cost more than the noise band).

---
