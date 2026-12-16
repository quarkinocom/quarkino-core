# T78.4 — The fleet list and the security fan-out

> Carried over from the previous tracker: issue 1264, opened 2026-09-28. Milestone: M78 — The First Custom Project on the New Model. Labels: area::dx, area::ops, area::white-label, effort::M, persona::devops, persona::notifications, persona::security, type::task.

> **Milestone:** M78 — The First Custom Project on the New Model · **Breakdown:** [`docs/milestones/M78-first-custom-project.md`](../blob/main/docs/milestones/M78-first-custom-project.md)
> **Depends on:** T78.3

## Goal

A fleet that has no list does not get patched; a security release must reach every
project, and the ones that lag must be visible.

**Personas:** 🔒 Security · ⚙️ DevOps · 🔔 Notifications

## Target state

- `fleet.yaml` in `quarkino/ci`: each project, its environments, its current core version (read from
  each instance's `/admin/system/info` by a scheduled job with a developer-tier token stored as a
  masked CI variable).
- A `fanout` job on core security releases triggers Renovate for every fleet project and lists the
  projects still behind after 24 hours.
- The core's release job runs the fleet projects' contract tests **before** cutting a release (the
  Beyoncé rule).

## Acceptance Criteria

1. Given a security release, then the fan-out report lists each project with its state (MR open,
   merged, deployed, behind), and anything still behind after 24 h is highlighted.
2. Given a core change that breaks a fleet project's contract test, then the core's release job fails
   **before** tagging.
3. 🔒 Given the scheduled version read, then the token has the minimum scope (developer-tier read of
   `/admin/system/info` only) and is masked.

## Definition of Done

- [ ] ACs; the fan-out ran once on a real or rehearsed security release, and its report is linked.

---
