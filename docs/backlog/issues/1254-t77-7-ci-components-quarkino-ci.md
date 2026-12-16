# T77.7 — CI components (`quarkino/ci`)

> Carried over from the previous tracker: issue 1254, opened 2026-09-28. Milestone: M77 — Packaging & Distribution for Custom Projects. Labels: area::api-contract, area::dx, area::ops, effort::M, persona::devops, persona::dx, type::task.

> **Milestone:** M77 — Packaging & Distribution for Custom Projects · **Breakdown:** [`docs/milestones/M77-packaging.md`](../blob/main/docs/milestones/M77-packaging.md)
> **Depends on:** T77.6

## Goal

A project's pipeline is about twenty lines of includes, versioned with the core.

**Personas:** ⚙️ DevOps · 👨‍💻 DX

## Target state

A `quarkino/ci` project publishing components: `build` (from `core-builder`),
`test` (project tests plus core contract tests), `migrate-check` (`db:check`), `deploy-compose`
(M74's bundle and `quarkino upgrade`), and `smoke`. Each is pinned by version.

## Acceptance Criteria

1. Given the sample project's `.gitlab-ci.yml` of includes only, then a pipeline builds, tests,
   checks and deploys it to a test host.
2. Given a component version bump, then Renovate (S6) opens the MR.

## Definition of Done

- [ ] ACs on a real pipeline.

---
