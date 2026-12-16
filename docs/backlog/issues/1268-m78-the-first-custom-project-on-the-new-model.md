# M78 — The First Custom Project on the New Model

> Carried over from the previous tracker: issue 1268, opened 2026-09-28. Milestone: M78 — The First Custom Project on the New Model. Labels: area::dx, area::ops, area::white-label, type::epic.

> **Milestone:** M78 — The First Custom Project on the New Model · **Breakdown:** [`docs/milestones/M78-first-custom-project.md`](../blob/main/docs/milestones/M78-first-custom-project.md)
> **Not started.**

**Status:** ✅ **APPROVED by the owner (2026-09-28); waits on Q78.1** (which project is the
pilot). Epic #1268. No feature code written.
**Programme:** P1 Core Foundation — 1.x track. Report phase 6. **The second client is no longer the pilot**
(owner, 2026-09-28): the pilot is whichever custom project the owner starts first (Q78.1).
**Standing rules:** `docs/milestones/lane-contract.md`. **Re-verify before dispatch.**

---

## Recap

**From:** after M77 the machinery exists: packages, a builder image, a template, components,
Renovate proven on a sample. Nothing has run a **real** project through it.

**To:** one real custom project lives in its own repository, built from the template.

- It carries its own module(s) and recipes, with **zero edits to the core**.
- It runs in production on a pinned core version.
- It receives a core patch release **within a day, with no human edit**, through a Renovate MR.
- The core's security releases fan out to every project in a fleet list.

**Effort:** L — 5 tasks: 2 S · 2 M · 1 L. About 2–3 weeks, excluding the pilot's own product
work.

**Depends on:** M77 (or, under Q77.1's deferral, the incremental-fork procedure; this milestone then
measures that instead).

---

## Entry criteria

- [ ] Owner approval and **Q78.1** answered (which project is the pilot).
- [ ] M77 merged, or Q77.1 answered "incremental fork" (then T78.1 creates `projects/<name>/` in a
      fork and T78.3 is replaced by a scheduled rebase job).

## Exit criteria (the milestone DoD)

1. The pilot runs in production on `core X.Y.Z`, reported by its `/admin/system/info`.
2. A core **patch** release reaches the pilot as a green Renovate MR within one working day, merged
   without a human code edit.
3. The pilot has **no local patch** on any `@quarkino/*` package (`patches/` is empty, and a CI check
   proves it).
4. "Time to a new project" is measured from `copier copy` to the first deploy, and recorded.
5. Every need the pilot hit that the core did not cover is an issue in the core, named after the
   **core concept**, not after the client (the report's extension-request rule).

---

## Q78.1 — for the owner: which project is the pilot?

The best pilot has **real** custom needs (at least one local module with a table) and a tolerant
timeline. A dating app with chat is heavy (realtime, a process role, IDEA-P1.4). A digital-download
shop or a marketplace fits the existing modules plus one local module. **Recommendation:** the
first project that needs one local module and no new process role.

---

## What the wider practice says

- **Renovate on self-hosted GitLab** discovers repositories in a group, extends a shared preset, and
  can automerge by update type ([Renovate GitLab](https://docs.renovatebot.com/modules/platform/gitlab/)).
  → T78.3, with patch automerge and minor/major by review.
- **The Beyoncé rule**, from Google's _Software Engineering at Google_: if you liked it, you should
  have put a test on it. A project's contract tests belong in the core's pre-release fan-out
  ([SWE at Google, ch. 1](https://abseil.io/resources/swe-book/html/ch01.html)). → T78.4.
- **Fleet visibility**: a fleet that has no list does not get patched (report, observability
  section). → T78.4's `fleet.yaml`.

## What the Quark precedent actually shows

Quark served 100+ projects, each a database behind a hand-run Deployer. Updates reached projects by
hand, when somebody did them. **This milestone is the counter-measurement:** one project, updated by
a bot, with the time and the human edits counted.

---

## Task dependency order

```
T78.1  the pilot repository from the template
T78.2  the pilot's modules and recipes; zero core edits
T78.3  Renovate for the fleet
T78.4  fleet list + security fan-out
T78.5  exit measurements
```

**Effort roll-up:** T78.1 S · T78.2 L · T78.3 M · T78.4 M · T78.5 S.

---

## Tasks

- [ ] #1261 — T78.1 The pilot repository from the template
- [ ] #1262 — T78.2 The pilot's modules and recipes, with zero core edits
- [ ] #1263 — T78.3 Renovate for the fleet
- [ ] #1264 — T78.4 The fleet list and the security fan-out
- [ ] #1265 — T78.5 Exit measurements
