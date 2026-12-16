# T77.6 — Publishing: the GitLab npm registry, and builder and runtime images

> Carried over from the previous tracker: issue 1253, opened 2026-09-28. Milestone: M77 — Packaging & Distribution for Custom Projects. Labels: area::api-contract, area::dx, area::ops, effort::M, persona::devops, persona::security, type::task.

> **Milestone:** M77 — Packaging & Distribution for Custom Projects · **Breakdown:** [`docs/milestones/M77-packaging.md`](../blob/main/docs/milestones/M77-packaging.md)
> **Depends on:** T77.3

## Goal

Every release produces what projects consume.

**Personas:** ⚙️ DevOps · 🔒 Security

## Target state

Tag pipelines publish all `@quarkino/*` packages at the release version to the
group registry, and build `core-builder:X.Y.Z` and `core-runtime:X.Y.Z` with M74's tag scheme and
OCI labels. Provenance: the image labels carry the package versions.

## Acceptance Criteria

1. Given a release, then every package exists at exactly that version, and a sample project installs
   them with the group registry token.
2. Given a republish of the same version, then it fails (registries refuse; the job treats that as
   an error, never a skip).
3. Given `core-runtime`, then `QUARKINO_MODULES=content` works exactly as the M74 image did (Tier A
   is unchanged).

## Definition of Done

- [ ] ACs on the real registry.

---
