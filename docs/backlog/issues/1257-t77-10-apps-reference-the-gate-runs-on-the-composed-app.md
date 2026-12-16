# T77.10 — `apps/reference`: the gate runs on the composed app

> Carried over from the previous tracker: issue 1257, opened 2026-09-28. Milestone: M77 — Packaging & Distribution for Custom Projects. Labels: area::api-contract, area::dx, area::ops, effort::M, persona::devops, persona::qa, type::task.

> **Milestone:** M77 — Packaging & Distribution for Custom Projects · **Breakdown:** [`docs/milestones/M77-packaging.md`](../blob/main/docs/milestones/M77-packaging.md)
> **Depends on:** T77.3

## Goal

The core's gate must test what projects get: the composed application, not the
packages one by one.

**Personas:** 🧪 QA · ⚙️ DevOps

## Target state

`apps/reference` composes every first-party package through the same build path a
project uses. The whole gate (typecheck, lint, the suite, generators, `spec:diff`, `db:check`,
`deps:check`, `neutrality:check`) runs from it.

## Acceptance Criteria

1. Given the gate, then its command list and results equal the pre-M77 gate's, run from
   `apps/reference`.
2. Given a package change that breaks the composed app but not the package's own tests, then the
   gate fails. A sabotage case is recorded.

## Definition of Done

- [ ] ACs; the gate's log `The gate passed` line comes from `apps/reference`, and the suite count is
      unchanged.

---

## 🔔 Notifications sweep

No product notifications. Renovate MRs and CI results notify through GitLab as usual.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-77.1: A fleet list** (`fleet.yaml`: project → version → environment) and a fan-out job that
  opens upgrade MRs in every project on a security release. · M78 · M
- **IDEA-77.2: Codemods** shipped with majors (`quarkino migrate-code <from> <to>`), the Churn rule
  in tooling. · first major after 1.0 · M

## Risks & open questions

1. **Q77.1** decides whether this runs now.
2. **Spike S5** can limit what project modules may relate to (T77.2 risk).
3. **CI cost** of packages and a composed reference app. It is measured per MR in T77.3.
