# T77.4 — `@quarkino/contracts` and `exports` maps that seal internals

> Carried over from the previous tracker: issue 1251, opened 2026-09-28. Milestone: M77 — Packaging & Distribution for Custom Projects. Labels: area::api-contract, area::dx, area::ops, effort::M, persona::api, persona::dx, persona::security, type::task.

> **Milestone:** M77 — Packaging & Distribution for Custom Projects · **Breakdown:** [`docs/milestones/M77-packaging.md`](../blob/main/docs/milestones/M77-packaging.md)
> **Depends on:** T77.3

## Goal

What a project may use is exported; everything else is unreachable. This is the
compiler enforcing Magento's rule 8.5 instead of review.

**Personas:** 👨‍💻 DX · 🔒 Security · 🌐 API

## Target state

- `@quarkino/contracts` exports extension-point ids and types, event and filter types, manifest and
  recipe types, and the data-contract types.
- Every package's `package.json` `exports` lists only its public entry points.
- A project's lint rule warns on any `@quarkino/*/…` deep path, then errors (the Dynamics 365
  soft-then-hard sealing).

## Acceptance Criteria

1. Given a project importing `@quarkino/commerce/src/services/…`, then resolution fails
   (`ERR_PACKAGE_PATH_NOT_EXPORTED`) at build.
2. Given `@quarkino/contracts`, then it has no runtime dependency on any other `@quarkino/*` package
   (a test on its `package.json` and its import graph).
3. Given the extension-point catalogue, then every `stable` point's types are exported from
   contracts.

## Definition of Done

- [ ] ACs.

---
