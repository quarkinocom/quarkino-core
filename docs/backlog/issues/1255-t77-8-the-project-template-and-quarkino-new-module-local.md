# T77.8 — The project template, and `quarkino new-module --local`

> Carried over from the previous tracker: issue 1255, opened 2026-09-28. Milestone: M77 — Packaging & Distribution for Custom Projects. Labels: area::api-contract, area::dx, area::ops, effort::L, persona::dx, persona::security, type::task.

> **Milestone:** M77 — Packaging & Distribution for Custom Projects · **Breakdown:** [`docs/milestones/M77-packaging.md`](../blob/main/docs/milestones/M77-packaging.md)
> **Depends on:** T77.5, T77.7

## Goal

Starting a custom project takes minutes. A new module is generated with every
registry entry it owes, so "nothing in the authoring path asks" stops being true
(`memory/new-model-registry-checklist.md`).

**Personas:** 👨‍💻 DX · 🔒 Security

## Target state

- A Copier template (D77.5) produces `quarkino.config.ts`, `modules/`, `recipes/`, `.gitlab-ci.yml`
  (includes), `renovate.json` (extends the org preset), `Dockerfile` (`FROM core-builder`),
  `.env.example` and a README.
- `quarkino new-module --local <id>` generates:
  - a manifest;
  - a schema fragment with a prefixed table carrying `organization_id` and a composite FK;
  - a migration folder with the naming and the `depends-on` header;
  - `contributes.models` classifications (scoping, personal data, retention, export) and a leakage
    row factory;
  - `en` and `fa` catalogues;
  - a capability;
  - a route with a rate-limit tier;
  - a contract-test skeleton.

## Acceptance Criteria

1. Given `copier copy` then `quarkino new-module --local sample`, then the project's pipeline passes
   with no hand edit.
2. Given the generated module with its `scoped-tables` classification deleted, then the project's
   gate fails (the M72 T72.7 guard runs in projects too).
3. Given `copier update` after a template change, then the project receives it with a three-way merge,
   and conflicts show inline.

## Definition of Done

- [ ] ACs; the template has its own CI (generate a project, run its pipeline).

---
