# T82.15 — The Persian summary

> Carried over from the previous tracker: issue 1437, opened 2026-10-14. Milestone: M82 — Starting a Project on the Core. Labels: area::api-contract, area::dx, area::ops, effort::S, persona::docs, persona::i18n, persona::product, type::task.

> **Milestone:** M82 — Starting a Project on the Core · **Breakdown:** [`docs/milestones/M82-starting-a-project.md`](../blob/main/docs/milestones/M82-starting-a-project.md)
> **Depends on:** T82.14

## Goal

The owner and the team read the Handbook's substance in Persian, without a Persian
file in an English repository (D82.8).

**Personas:** 📚 Docs · 📊 Product · 🌍 i18n

## Current state

The repository is English by rule. Persian summaries have been delivered to the
owner outside it (morning reports, Persian notes).

## Target state

A summary in Persian, two to four pages, of what the Handbook says: where to
start, what lives where and why, what a project may rely on, how a core release is taken, how a
project reaches production, and what the trial and the documentation test measured. Delivered where
Q82.6 decides, with a link to each English page it summarises at the commit it summarises.

## Affected files (likely)

None in this repository (Q82.6); a note on the M82 epic links it.

## Sub-tasks

- [ ] The summary, from the final Handbook.
- [ ] A check that every link resolves at the commit it names.

## Acceptance Criteria

1. Given the summary, then it covers the six parts of the Handbook and the two measurements, each
   with a link to the English page at a fixed commit.
2. Given the summary, then it introduces no rule the English Handbook does not state.
3. Given the repository, then no Persian file was added (`git diff --stat` of the milestone).

## Definition of Done

- [ ] All ACs verified; the owner has received it.
- [ ] No AI trace.

## Test notes

None automatic; AC3 is a diff.

## Risks / edge cases

The summary drifts from the Handbook at the next change; it names the commit
it summarises so a reader can tell.

---

## 🔔 Notifications sweep

-

**To a person:** none. M82 adds no record a person owns and no state a person sees change.
-

**To ops:** none new. A project's upgrade already tells the ops address
(`system.upgrade_completed`, `system.upgrade_failed`); T82.6 changes the version it reports, not
the event.
-

**Deliberately none:** a project pipeline's failure (GitLab tells the pipeline's author), a core
release a project has not taken (the support policy's "watch the releases"; a scheduled rebase
merge request is IDEA-82.1).

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-82.1: A scheduled rebase merge request in a fork** — a job in the template that, when the
  core publishes a release, rebases a branch onto it, runs the project gate and opens a merge
  request, the fork's version of M78 T78.3's Renovate MR · after the first project has taken two
  core releases by hand · M
- **IDEA-82.2: What changed between two core releases, for a project** — a command that lists, for
  `core` → a target, the upgrade notes of `kind: module`, the extension points whose contract
  changed, and the core files a project's code imports that changed, Backstage's upgrade helper in
  this repository's terms · after 2.1 · M
- **IDEA-82.3: The project's TypeScript client as a package in the project's registry** — so a
  TypeScript front end installs a version instead of downloading an artifact · when a project has
  a TypeScript front end that asks · S
- **IDEA-82.4: Choose the extension points a project may treat as stable** — the ones the first
  project and the reference module actually use, promoted to `stable` with their deprecation
  promise · after the first project's first release · M
- **IDEA-82.5: A project's own dev dependencies** — a test library or a code generator of the
  project's, by the same declaration as T82.5 · when a project asks · S
- **IDEA-82.6: A human reading of the Handbook** — a team member who has not worked on the core
  follows it on a real machine, with a friction log, to check what an agent cannot · before the
  second project · S
- **IDEA-82.7: The core team's working files leave the tree a fork inherits** — `.claude/`,
  `tools/project-mcp/`, `docs/milestones/`, `docs/mr/`, `docs/ISSUES.md` moved out of what a project
  receives (a separate repository, or excluded from a source delivery), so a fork carries the
  product and not its makers' notes; the Handbook names them meanwhile (T82.9) · with M77 or a
  first source delivery · M
- **IDEA-82.8: `audience` on an upgrade note** — `operator`, `module-author` or both, so a
  project's developers read their notes without reading every operator's · with IDEA-82.2 · S

## Risks & open questions

**Questions for the owner.** The owner approved the breakdown as written to its recommendations
(2026-10-14); each answer is recorded after its question.

- **Q82.1 — Is a project's own npm dependency in M82 (T82.5)?** Recommendation: **yes.** Without
  it the Handbook must say a project cannot add a library, or a project fails `project:check` on
  its first SDK. Changes if no: T82.5 becomes an issue; the Handbook says "not possible yet"; the
  trial's brief drops its dependency; about 6–12 lane-hours saved.

**Answer:** yes, T82.5 is in M82.

- **Q82.2 — Is a project's build version in M82 (T82.6)?** Recommendation: **yes.** Without it
  every project instance in production is a development install: no required stop across a core
  major, and `/admin/system/info` cannot say which core it runs. Changes if no: T82.6 becomes an
  issue; the Handbook documents the development-install behaviour; exit criterion 2 drops the
  version.

**Answer:** yes, T82.6 is in M82.

- **Q82.3 — Where does the trial's pipeline run?** It needs a scratch GitLab project (private, a
  neutral name, archived at the end) that the owner creates or allows to be created, and a runner
  it may use. Recommendation: a project under a scratch group, using the shared runner with trial
  pipelines run only when the core's queue is empty, or the remote gate machine if the owner says
  it is ready (`memory/remote-gate-machine.md`). Changes: none to the plan; the runner decides the
  wall time.

**Answer:** a scratch GitLab project under a scratch group, on the shared runner when the core's queue is empty, or on the remote gate machine once the owner says it is ready. The project itself is asked of the owner when T82.7 starts.

- **Q82.4 — Where is the trial deployed?** Recommendation: **a throwaway host with the compose
  bundle** (a VM or a Docker host the owner names, or the runner host itself for the length of the
  test), because it needs no domain, registry credential or Dokploy project, and the bundle's
  install/upgrade path is the one with a backup step. A Dokploy stack on the stage server is the
  alternative, closer to how the first project will run, and needs a registry credential for the
  scratch project, a domain, and a stack slot. Changes: T82.8 step 4 and the Handbook's emphasis.

**Answer:** a throwaway host with the compose bundle; the host is asked of the owner when T82.8 reaches step 4.

- **Q82.5 — Does the first project need an organisation-owned table in its first release?**
  Recommendation: answer from the project's design. If **yes**, #1380's third slice (the
  leakage-matrix row for a project's scoped table) moves into M82 as one more M task after T82.1;
  if **no**, it stays on #1380 and the Handbook says a project table is the instance's until then.

**Answer:** open until the first project's design says; until then the third slice stays on #1380 and the Handbook says a project table is the instance's.

- **Q82.6 — Where does the Persian summary live?** Recommendation: **outside the repository**, as
  a document the owner chooses (the owner's shared documents, or a note on the M82 epic), because
  the repository is English by rule. Changes: T82.15's delivery only.

**Answer:** outside the repository; T82.15 links it from the M82 epic.

- **Q82.7 — May a release candidate of 2.0.0 be cut once M81 has merged?** Recommendation:
  **yes**, from `next` as the release job allows, so that the trial starts on a real tag
  (`v2.0.0-rc.1`), its update step is the rehearsal candidate → final, and the final run waits only
  for the owner's 2.0.0. Changes if no: the trial forks from a `main` commit, and its version reads
  `0.0.0-development` until the tag (T82.6 is exercised only in step 6).

**Answer:** yes, `v2.0.0-rc.1` is cut once M81 has merged.

**Risks.**

1. **"Small" is three parts, and the trial and the test are open-ended.** The tooling (T82.2–T82.7)
   is bounded; the trial and the documentation test find what they find. Each has a time box and
   the rule that a snag beyond M82 is filed, not chased.
2. **The project gate is not merged yet.** M82 builds on `work/backlog-c` (!325). If that lane's design
   changes on review, T82.2, T82.3 and T82.7 change with it.
3. **The shared runner.** Every trial pipeline is 20–40 minutes on a machine short of disk (to be
   measured). The core's pipelines are not slowed by M82 (the template runs in the fork), except by
   `gen:client:check`, which has a 60-second budget or moves out.
4. **The documentation test measures an agent, not a person** (T82.13's risk; IDEA-82.6).
5. **The fork model's own limit.** Everything here assumes a project edits no core file. A seam a
   project needs urgently will tempt an edit; the trial's rule (an issue before the code) is the
   rehearsal of saying no.
6.

**Not verified by running anything:** the eight findings were read, none was exercised; T82.1's
four points (the fork's pipeline, the fork's image version, the equal-version upgrade, the
project gate's time) are the ones that can change a task's size. Also not verified: that the
GitLab instance's CE version offers the custom CI configuration path to a project (it is in the
free tier's documentation, the instance was not checked); that a fork's GitLab project sees the
`international` runner and the npm mirror; the hey-api version current on the mirror.
