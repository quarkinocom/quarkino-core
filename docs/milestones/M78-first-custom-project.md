# Milestone M78 — The First Custom Project on the New Model (task breakdown)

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

### T78.1 — The pilot repository from the template `effort:S` · deps: M77

**Goal / why:** The first real project starts from the template, so the template is measured against
a real need rather than a sample.

**Personas:** 👨‍💻 DX · ⚙️ DevOps

**Target state:** `quarkino/projects/<pilot>` created with `copier copy`, with `quarkino.config.ts`
naming its modules, and its pipeline green on the first commit.

**Acceptance Criteria (AC):**

1. Given the new repository, then its first pipeline builds, tests and deploys to a test host with no
   hand edit to generated files.
2. Given `neutrality:check` in the **core**, then the pilot's name appears nowhere in the core
   repository (the client stays in its own repository).

**Definition of Done (DoD):**

- [ ] ACs; the first pipeline's link and the elapsed time are recorded for T78.5.

---

### T78.2 — The pilot's modules and recipes, with zero core edits `effort:L` · deps: T78.1

**Goal / why:** Prove the ladder: data first, then an existing seam, then a new core seam through
the request process, then a project module.

**Personas:** 👨‍💻 DX · 📊 Product · 🔒 Security

**Target state:** The pilot's needs are mapped onto the ladder in its README (which rung, and why the
lower rungs failed). Local modules are generated with `quarkino new-module --local`, and its recipes
extend `corporate-site` and/or `shop`.

**Acceptance Criteria (AC):**

1. Given each pilot need, then its README row names the rung. Any need that reached "new core seam"
   has a core issue opened **before** the pilot's code was written.
2. Given the pilot's repository, then no file imports a core internal (T77.4 makes that impossible),
   and `patches/` is empty.
3. Given the pilot's local module, then the core's leakage and registry guards run in the pilot's CI
   and pass.

**Definition of Done (DoD):**

- [ ] ACs; every core issue the pilot raised is named after the core concept, never the client.

---

### T78.3 — Renovate for the fleet `effort:M` · deps: T78.1

**Goal / why:** A core release reaches a project by a bot, not by somebody remembering to do it.

**Personas:** ⚙️ DevOps · 👨‍💻 DX

**Target state:**

- A Renovate bot with group autodiscover.
- A shared preset `local>quarkino/renovate-config` (group `@quarkino/*` packages and the component
  includes together; automerge **patch** only; a minimum release age for minors).
- The pilot extends the preset.

**Acceptance Criteria (AC):**

1. Given a core patch release, then within one working day the pilot has a Renovate MR bumping all
   `@quarkino/*` packages and the components together, and its pipeline is green.
2. Given that MR, then it automerges (patch policy) and the pilot deploys it through its pipeline.
3. Given a core minor, then the MR opens but waits for review.

**Definition of Done (DoD):**

- [ ] ACs on a real core patch release, with the MR and pipeline links recorded for T78.5.

---

### T78.4 — The fleet list and the security fan-out `effort:M` · deps: T78.3

**Goal / why:** A fleet that has no list does not get patched; a security release must reach every
project, and the ones that lag must be visible.

**Personas:** 🔒 Security · ⚙️ DevOps · 🔔 Notifications

**Target state:**

- `fleet.yaml` in `quarkino/ci`: each project, its environments, its current core version (read from
  each instance's `/admin/system/info` by a scheduled job with a developer-tier token stored as a
  masked CI variable).
- A `fanout` job on core security releases triggers Renovate for every fleet project and lists the
  projects still behind after 24 hours.
- The core's release job runs the fleet projects' contract tests **before** cutting a release (the
  Beyoncé rule).

**Acceptance Criteria (AC):**

1. Given a security release, then the fan-out report lists each project with its state (MR open,
   merged, deployed, behind), and anything still behind after 24 h is highlighted.
2. Given a core change that breaks a fleet project's contract test, then the core's release job fails
   **before** tagging.
3. 🔒 Given the scheduled version read, then the token has the minimum scope (developer-tier read of
   `/admin/system/info` only) and is masked.

**Definition of Done (DoD):**

- [ ] ACs; the fan-out ran once on a real or rehearsed security release, and its report is linked.

---

### T78.5 — Exit measurements `effort:S` · deps: T78.2–T78.4

**Goal / why:** Decide from numbers, not impressions, whether the model is ready for the next
project.

**Personas:** 📊 Product · ⚙️ DevOps

**Target state:** A short report `docs/releases/pilot-<name>.md` covering:

- time from `copier copy` to the first deploy;
- the patch-to-deployed time for one real core patch;
- the count of human edits in that path;
- the local patches on core (must be 0);
- the core issues the pilot raised and their state;
- what the next project should do differently.

**Acceptance Criteria (AC):**

1. Given the report, then each number is measured (links to pipelines and MRs), never estimated.
2. Given the report, then the owner decides from it whether the model is ready for the next project
   or needs a fix-up milestone first.

**Definition of Done (DoD):**

- [ ] The report is committed; the owner has read it and recorded the decision.

---

## 🔔 Notifications sweep

- **Ops (core):** the fan-out report (T78.4) is an ops notification, `system.fleet_behind`, sent when
  a project is still behind 24 h after a security release. It is a kernel event sent to the core
  instance's ops recipients.
- **Users:** none.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-78.1: A fleet dashboard** in the admin panel of a "control" instance. · with the panel
  (OD11) · M
- **IDEA-78.2: Rings** (canary projects get a release a day before the rest). · after three projects ·
  S

## Risks & open questions

1. **Q78.1**: the choice of pilot decides whether a process role (realtime) is needed first.
2. **The pilot's own deadlines** will pressure toward a core edit "just this once". The ladder and
   the empty-`patches/` check exist for that moment. A dated `patch` bridge (maximum one minor, linked
   to a core MR, checked by CI) is the only allowed escape.
