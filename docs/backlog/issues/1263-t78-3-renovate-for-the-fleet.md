# T78.3 — Renovate for the fleet

> Carried over from the previous tracker: issue 1263, opened 2026-09-28. Milestone: M78 — The First Custom Project on the New Model. Labels: area::dx, area::ops, area::white-label, effort::M, persona::devops, persona::dx, type::task.

> **Milestone:** M78 — The First Custom Project on the New Model · **Breakdown:** [`docs/milestones/M78-first-custom-project.md`](../blob/main/docs/milestones/M78-first-custom-project.md)
> **Depends on:** T78.1

## Goal

A core release reaches a project by a bot, not by somebody remembering to do it.

**Personas:** ⚙️ DevOps · 👨‍💻 DX

## Target state

- A Renovate bot with group autodiscover.
- A shared preset `local>quarkino/renovate-config` (group `@quarkino/*` packages and the component
  includes together; automerge **patch** only; a minimum release age for minors).
- The pilot extends the preset.

## Acceptance Criteria

1. Given a core patch release, then within one working day the pilot has a Renovate MR bumping all
   `@quarkino/*` packages and the components together, and its pipeline is green.
2. Given that MR, then it automerges (patch policy) and the pilot deploys it through its pipeline.
3. Given a core minor, then the MR opens but waits for review.

## Definition of Done

- [ ] ACs on a real core patch release, with the MR and pipeline links recorded for T78.5.

---
