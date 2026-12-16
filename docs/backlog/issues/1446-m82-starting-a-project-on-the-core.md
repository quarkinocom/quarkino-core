# M82 — Starting a Project on the Core

> Carried over from the previous tracker: issue 1446, opened 2026-10-14. Milestone: M82 — Starting a Project on the Core. Labels: area::api-contract, area::dx, area::ops, type::epic.

> **Milestone:** M82 — Starting a Project on the Core · **Breakdown:** [`docs/milestones/M82-starting-a-project.md`](../blob/main/docs/milestones/M82-starting-a-project.md)
> **Not started.**

**Status:** ✅ **APPROVED by the owner (2026-10-14)**, with the answers recorded under _Risks & open
questions_. Work starts after M81 merges. No code written.
**Programme:** P1 Core Foundation — 2.x track, after M81.
**Standing rules:** `docs/milestones/lane-contract.md`. **Re-verify before dispatch:** written
against `fb8751138` (the branch `p1/m81`: `main` plus M81, not yet merged) and `8f911d17b` (the
branch `work/backlog-e`, stacked on `work/backlog-c`, merge request !325, which carries #1380's
project gate and is not merged either). T82.1
re-measures every finding on the `main` of the day work starts.

---

## Recap

**From:** A project is an incremental fork of the core (D80.6). M80 wrote the guide
(`docs/building-a-project.md`, sixteen steps) and a reference module the gate tests
(`test/fixtures/modules/metered-lookup/`); #1380 is adding `npm run project:gate`, the fork's own
gate. Measured against the two commits above, a team that starts a project today stops in eight
places:

- **Its API document is the core's.** The instance serves a live document at `/docs/json`
  (`src/plugins/swagger.plugin.ts:460`), but the committed one that `spec:diff` compares is
  `docs/endpoints/openapi.json`, written by `gen:inventory` from `buildApp({ modules: "all" })`
  into core files (`scripts/gen-endpoint-inventory.ts:149`). In a fork it is out of date the moment
  a route is added, and `spec:diff` there "compared the committed document with itself"
  (`docs/project-gate.md`, the measurement). A project has no document of its own to diff, to
  hand to its front end, or to generate a client from.
- **No typed client is generated or proved anywhere.** The generator was chosen for the admin
  panel (`@hey-api/openapi-ts`, `docs/milestones/M31-typed-api-client-decision.md`), and the
  document is valid OpenAPI 3.1 (`test/endpoint/_meta/openapi-document-valid.test.ts`), but no
  generator is a dependency of this repository (`package.json` has only `@readme/openapi-parser`),
  and nothing fails when a change makes the document unusable to one.
- **A fork's CI is the core's CI.** `.gitlab-ci.yml` is a core file, so `project:check` refuses an
  edit to it (`scripts/project/core-untouched.ts`, `offence()`: everything outside
  `src/projects/`, `test/projects/`, `docs/projects/`, `projects/`, a project's schema folder, new
  migrations and `RELEASED.lock` is "a core file"). Left as it is, a fork's pipeline runs the core's
  four-way sharded suite (`test_job`, red in a fork by design), the core's stage deploy, and the
  manual `release` job, which would cut a release numbered from the project's commits. #1380's
  fourth slice ("CI for a fork") is open.
- **A project's build does not say which core it carries.** The image bakes `QUARKINO_VERSION`
  from a build argument (`Dockerfile:58`), which `scripts/release/image.ts` sets only for a core
  release tag; a default-branch build is `0.0.0-development` (`planImage`, `:107`). A release
  version is `X.Y.Z` or `X.Y.Z-rc.N` and nothing else (`src/version.ts`, `RELEASE`). So a project's
  production instance is a **development install** to the upgrade (D-005 §7): judged by its
  migration history only, with no required stop enforced across a core major, and
  `/admin/system/info` cannot say which core release it runs.
- **A project cannot add a library.** `package.json` and `package-lock.json` are core files to
  `project:check`. A project whose provider ships an SDK, or that needs a parser, either edits them
  and fails its own first rule, or vendors the code. The guide does not mention the case.
- **The guide names a release that does not exist.** It forks from `v1.1.0` and rebases to
  `v1.2.0` (`docs/building-a-project.md:43,649`); the tags are `v1.0.0`, `v1.0.1` and two
  candidates, and the next release is 2.0.0. `test/unit/building-a-project.test.ts` checks paths and
  commands, not tags.
- **What a project may rely on is said nowhere from a project's side.** The support policy says
  what a version protects (`docs/support-policy.md`); all 92 points of the extension catalogue are
  `experimental` (`docs/extension-points.json`, counted 2026-10-14); upgrade notes are written for
  an operator, with `kind: module` as the only marker of a change a module author must follow
  (`docs/upgrade-notes/README.md`). A new team has to assemble the picture from six pages.
- **A fork inherits the core team's own tooling without being told what it is.** `.claude/`
  (26 tracked files: the team's agent skills and commands) and `tools/project-mcp/` (27: the team's
  knowledge base, including topics a project has no use for) are core files in every fork. A
  project may not edit them and has no place for its own equivalents that the Handbook names.

**What already holds, and is not rebuilt** (verified in the code, T82.1 re-verifies):

- `npm run project:check -- --base <tag>` and `npm run project:gate -- --base <tag>` (`--list`,
  `--step`), with what the project gate leaves out named and tested
  (`scripts/project/gate.ts`, `test/unit/project-gate.test.ts`), and
  `npm run project:gate:prove`, which builds a fork in a worktree and shows the gate passing and
  each guard failing (`scripts/project/prove-gate.ts`). On `work/backlog-c` (!325), not on `main`.
- A project's module registered in `src/projects/index.ts`, composed as a first-party one is
  (`registeredComposition()`, `src/modules/first-party-units.ts:53`); its migrations named for its
  module; its error keys in a list of its own and in `x-error-keys` of the instance's document.
- The compose bundle (`deploy/compose/`) and the Dokploy stack (`deploy/dokploy/stack.yml`) run any
  image named by `QUARKINO_IMAGE`; nothing in them names a core module.
- `spec:diff` reads two files and takes `--file` (`scripts/spec-diff/run.ts`), so it can compare a
  document that is not the core's without being rewritten.
- The CI images the core's jobs run in are built by one script from two Dockerfiles that a fork
  also carries (`scripts/ci/images.sh`, `ci/node.Dockerfile`, `ci/docker.Dockerfile`).

**To:**

- A project **describes itself in one file**, `projects/project.json`: the core release it is
  built on, the modules its instance runs, and its own dependencies.
- A project has **its own API document**, `docs/projects/openapi.json`, of the instance it deploys;
  `spec:diff` compares it in the project's merge requests; a **TypeScript client** is generated
  from it, typechecked, and handed to the front end.
- A fork's **CI comes from a template the core ships**, included by a file of the project's, so
  the pipeline moves with the core release the fork carries.
- A project's **image says which core release it carries** (`2.0.0+trial.7`), and the upgrade
  policy reads the core part.
- A project **adds an npm dependency** without editing a core file by hand, and `project:check`
  still proves the core untouched.
- A throwaway **trial project** has gone from a core tag to a deployed instance and through one
  core update, with every step timed and every snag filed.
- A **Project Handbook** (`docs/handbook/`) is where a new team starts: what to read in which order,
  what lives where and why, the contracts from a project's side, taking a core release, laptop to
  production, and what to do when something fails. A **Persian summary** for the owner and the team
  lives outside the repository.
- An agent that has never seen the core has **built a project from the Handbook alone**, and every
  place it stopped has been fixed in the documents.

**Effort:** L — 15 tasks: 3 S · 10 M · 2 L. 95–190 lane-hours (see `estimate.md`); about two to
four weeks of wall time with two or three lanes, most of the spread in the trial and the
documentation test.

**Depends on:** M81 merged; #1380's branch (`work/backlog-c`, !325) merged, for `project:gate`. The
2.0.0 tag is the owner's (the release job is manual): T82.8 starts on a release candidate or a
commit and finishes on the tag. **Changes:** #1380 (two of its four open slices land here, D82.11);
M78 (three of its five tasks are done here in their fork form, D82.12). **Does not re-plan M77.**

---

## Entry criteria

- [x] Owner approval of this breakdown, of D82.1–D82.12, and an answer to Q82.1–Q82.7 (2026-10-14).
- [ ] M81 merged to `main`.
- [ ] #1380's `project:gate` merged to `main` (the branch `work/backlog-c`, !325).
- [ ] For T82.7 and T82.8: a scratch GitLab project and a runner it may use (Q82.3).

## Exit criteria (the milestone DoD)

1. A throwaway project, forked from a core release tag (a candidate is accepted until 2.0.0
   exists, D82.9), with one module, one table and one npm dependency of its own, passes
   `project:gate` in a pipeline of its own GitLab project that comes from the core's template, and
   `project:check` reports no core file changed.
2. That pipeline builds an image whose `/admin/system/info` answers `2.0.0+trial.<n>` (or the
   candidate's version), installs it on a fresh host with the compose bundle, and, after a rebase
   onto a newer core ref, upgrades the same instance in place with the project's data intact.
3. The trial's `docs/projects/openapi.json` is current (`project:openapi --check` green), a merge
   request that removes a response field is refused by `spec:diff` unless labelled, and a
   TypeScript client generated from the document typechecks under `strict`.
4. `docs/handbook/` holds the six parts the owner named; `test/unit/handbook.test.ts` holds every
   path, command and tag it names to the tree.
5. A documentation-test round by an agent with no knowledge of the core ends with **no blocking
   defect**; every round's friction log is committed, and each defect it found is fixed or filed.
6. The Persian summary is delivered where the owner chose (Q82.6).
7. Full gate green on every merge request; the core's `spec:diff` unchanged (M82 adds no core
   route); no client or product name anywhere (`neutrality:check`).

---

## What the wider practice says

- **A downstream that owns a generated starting point records which upstream release it is on, in
  a file, and takes releases by a documented procedure.** Backstage keeps the adopter's version in
  `backstage.json`, bumps every upstream package together with one command, and is explicit that
  the adopter's own app "won't automatically get these template updates": the changelog and an
  upgrade helper that diffs two versions are how an adopter applies them by hand
  ([Backstage, _Keeping Backstage Updated_](https://backstage.io/docs/getting-started/keeping-backstage-updated/),
  read 2026-10-14). → D82.2: `projects/project.json` records the core release; T82.11 is the
  procedure. A Backstage-style helper that shows what changed between two core releases in the
  files a project meets is IDEA-82.2.
- **A long-lived fork marks its builds as itself on top of the upstream version.** glitch-soc, the
  best-known Mastodon fork, carries a `+glitch` suffix on the upstream version, and merges upstream
  through a branch of its own whose merge commits list each conflicted file and how it was
  resolved; its recurring conflicts are where it had edited upstream files (theming, a feature
  upstream later restructured) and the dependency files beside a fork-only dependency (from a
  search's summary of its merge commits, 2026-10-14; no maintainers' guide was found, the commits
  were not opened). → D82.6: a project's build is `X.Y.Z+<project>.<n>`. And the conflict list is
  the argument for D80.6's rule: a fork that edits no upstream file has only the dependency files
  left, which T82.5 makes mechanical.
- **SemVer build metadata is ignored for precedence.** "Build metadata MUST be ignored when
  determining version precedence. Thus two versions that differ only in the build metadata, have
  the same precedence" ([SemVer 2.0.0 §10](https://semver.org/spec/v2.0.0.html#spec-item-10)). →
  D82.6: the upgrade policy compares a project's build by its core part without a rule of its own.
  The argument against: an OCI image tag may not contain `+`, so the tag and the version differ in
  one character; Helm, which met the same limit for chart versions in OCI registries, writes `_`
  for `+` in the tag (recalled, not re-read; T82.6 opens the Helm registry page and records it).
- **GitLab lets a project read its pipeline from a file other than `.gitlab-ci.yml`.** Settings →
  CI/CD → General pipelines → _CI/CD configuration file_ takes a path relative to the repository
  root (`my/path/.gitlab-ci.yml`), a file in another project (`<path>@<group>/<project>[:ref]`),
  or a URL
  ([GitLab, _CI/CD pipeline settings_](https://docs.gitlab.com/ci/pipelines/settings/), read
  2026-10-14). → D82.5: the fork points it at `projects/ci/gitlab-ci.yml`, a file of its own, which
  includes the core's template with `include: local`. The core's `.gitlab-ci.yml` stays unedited
  and unused in a fork.
- **A job reaching another private project needs that project's allow-list.** "By default, the
  allowlist of any project only includes itself", and adding a project grants its members no more
  than they already have; the registry a job token authenticates with is its own project's
  ([GitLab, _CI/CD job token_](https://docs.gitlab.com/ci/jobs/ci_job_token/), read 2026-10-14). →
  Against `include: project` from the core repository and against pulling the core's CI images: both
  need the core project to allow-list every fork. The template builds the fork's CI images into the
  fork's own registry from the Dockerfiles the fork already carries (T82.7).
- **A downstream check is the upstream's general rules run over the downstream's unit.** Moodle's
  `moodle-plugin-ci` runs lint, code checks and tests "on plugins only"; Django lets an app's checks
  be run by tag; Odoo selects tests by module (all three read for #1380, cited in
  `docs/project-gate.md`). → The template runs `project:gate`, nothing of the core's own inventory.
- **A typed client is generated from the document, by a tool pinned to an exact version.** The
  generator for this repository's document was chosen by spike #13: `@hey-api/openapi-ts`, whose own
  documentation says "This package is in initial development" and "Please pin an exact version so
  you can safely upgrade when you're ready"
  ([Hey API, _Get started_](https://heyapi.dev/openapi-ts/get-started), read 2026-10-14). orval is
  the runner-up; the `openapi-fetch` runtime is in maintenance mode (M31 decision, discussion #2559
  cited there). → D82.4. The argument against generating in the back end at all: the client
  belongs to the front end, which may not be TypeScript. The answer is that the back end proves the
  document generates, and hands over the document; a TypeScript client is the proof and a
  convenience, not the only consumer.
- **Documentation is four kinds, each for one need.** Tutorials are oriented to learning ("a
  tutorial is a lesson"), how-to guides to a goal, reference to information, explanation to
  understanding ([Diátaxis, _Start here_](https://diataxis.fr/start-here/), read 2026-10-14). →
  D82.8: `building-a-project.md` stays the tutorial; the Handbook's pages are how-to (taking a
  release, laptop to production), reference (where things live, the contracts) and explanation
  (why, by the ADRs), and an entry page that sends each reader to the right kind.
- **Documentation is tested by somebody doing a real task with it and logging every snag.** A
  friction log records each step in order, what was expected and what happened, and is most useful
  from someone without insider knowledge; the practice is described in _Docs for Developers_ and
  used for onboarding at Stripe and Resend
  ([VMware Open Source blog, part 2](https://blogs.vmware.com/opensource/2022/05/03/building-better-documentation-practices-for-developers-part-2/);
  [Resend, _How we use friction logs_](https://resend.com/blog/how-we-use-friction-logs-to-improve-the-product);
  both from a search's summary on 2026-10-14, not opened: T82.14 opens them). → D82.10: the
  documentation test is a friction log by an agent with no knowledge of the core, and each stop is a
  defect of the documents.

## What the Quark precedent actually shows

Not studied again for this breakdown; `memory/user-vision-quark-grievances.md` is the record. Two
things bear on M82. The vision asks for "a sanctioned extension mechanism for a project's unique
needs **without forking the core**", and Quark's projects were edited copies. D80.6 is a fork, and
that tension is real: what makes it not Quark's fork is that the project edits no core file and a
check proves it on every commit, so the core's updates still arrive. M82 keeps that rule and closes
the two holes in it a real project would hit first (CI, a dependency). And grievance 6, modules on
separate repositories, is why M77's packages stay deferred and nothing here splits the core.

---

## Decisions (approved by the owner, 2026-10-14; recorded in ADR D-009 by T82.1)

- **D82.1 — M82 plans on the incremental fork, and builds nothing of M77.** No package, no builder
  image, no template tool, no component catalogue. What M82 adds is chosen so that M77 can take it
  over unchanged when it starts: `projects/project.json` is what `quarkino.config.ts` would hold, and
  the CI template's jobs are what M77's components would wrap.
- **D82.2 — A project describes itself in one versioned file, `projects/project.json`.** It names
  the core release the project is built on (`core`), the modules its instance runs (`modules`),
  the project's slug (`name`, used in its build version), and its own npm dependencies
  (`dependencies`, D82.7). `project:check`, `project:gate`, `project:openapi` and the CI template
  read it, so `--base` is no longer typed on every command (it stays as an override), and a rebase
  that forgets to move `core` fails loudly (T82.2). _Rejected:_ a CI variable (not versioned, not
  reviewed, not seen by a local run); a flag on every command (the guide repeats the tag four
  times, and two of them are wrong today).
- **D82.3 — A project's API document is the whole document of the instance it deploys**, core
  routes included, for the modules `projects/project.json` names, committed at
  `docs/projects/openapi.json`. A front end calls `/auth`, `/me` and the wallet as much as the
  project's routes, so a document of the project's routes alone would not generate a usable
  client; and a core release that changes what the project's clients see then shows up in the
  project's own `spec:diff`. _Rejected:_ the project's routes only (above); the core's committed
  document (it says nothing of the project); the live `/docs/json` only (nothing to diff in a
  merge request).
- **D82.4 — The typed client is `@hey-api/openapi-ts`, pinned exactly, generated and not
  committed in the back end.** The back end proves that the document generates a client that
  typechecks under `strict`, on every project pipeline, and hands the client over as a pipeline
  artifact. The core runs the same proof on its own document, so a change that makes the document
  unusable to a generator fails where it is made (budget in T82.4). A client in another language
  (a native app) is generated by the front end's team from the document; the Handbook names the
  tool (OpenAPI Generator) and how, and CI does not run it (a JVM image on a runner short of disk,
  for a language the core cannot typecheck). _Rejected:_ committing the generated client in the
  fork (a 1–3 MB diff on every route change, in the back end's history); publishing it to a package
  registry (IDEA-82.3: useful, and a second publishing pipeline before anyone asks for it).
- **D82.5 — A fork's CI comes from a template the core ships, included by a file of the
  project's.** The core ships `ci/project.gitlab-ci.yml`; the project copies a starter of a few
  lines to `projects/ci/gitlab-ci.yml` (`include: local` of the template, plus variables) and sets
  its GitLab project's _CI/CD configuration file_ to that path, once. The template is a core file
  in the fork, so it moves with each rebase and always matches the core the fork carries.
  _Rejected:_ editing `.gitlab-ci.yml` (refused by `project:check`, and a conflict on every core
  release that touches it); `include: project` from the core repository (the core must allow-list
  every fork, and the template's version would float free of the core the fork carries); GitLab
  CI/CD components in a catalogue project (M77 T77.7, deferred with M77: a separately versioned
  project to publish and maintain).
- **D82.6 — A project's build carries the core's version with build metadata:
  `X.Y.Z+<name>.<n>`.** `<name>` is `projects/project.json`'s slug, `<n>` the project's own build
  counter (the pipeline's IID by default). The upgrade policy reads the core part (SemVer §10), so
  required stops and the downgrade rule hold for a project as for the core; `/admin/system/info`
  answers both parts. The image's tag writes `_` for `+`. _Rejected:_ `0.0.0-development` for ever
  (a production instance with no path policy and no answer to "which core?"); the project's own
  version alone (the policy file is the core's and speaks of core versions); the core's version
  unchanged (two different builds would claim one version, and the core's immutable-tag rule is
  then meaningless).
- **D82.7 — A project's npm dependency is declared in `projects/project.json` and applied by a
  command.** `npm run project:deps` writes the declared dependencies into `package.json` and the
  lockfile; `project:check` accepts a change to those two files only when `package.json` equals the
  base release's plus exactly the declared entries, and no core entry is changed or removed. A
  rebase that conflicts there is resolved by taking the core's two files and running
  `project:deps` again, as `RELEASED.lock` is resolved by `db:lock`. `licences:check` already
  covers what an instance ships. _Rejected:_ an npm workspace under `projects/` (the lockfile is
  still the root's, so the root file changes anyway, and the core's `package.json` must declare the
  workspace); vendoring (no updates, no licence check).
- **D82.8 — The Handbook is a folder of short pages by question, `docs/handbook/`, that links to
  the canonical page rather than repeating it.** An entry page, then: where things live and why;
  the contracts; taking a core release; laptop to production; troubleshooting and questions.
  `docs/building-a-project.md` stays the tutorial and is the Handbook's second stop, corrected
  where the trial shows it wrong. English, neutral, tested for paths, commands and tags. The Persian
  summary lives outside the repository (Q82.6), because the repository is English.
- **D82.9 — The end-to-end trial is throwaway and neutral.** Its module and its name (`trial`)
  are invented for it; it lives in a scratch GitLab project and a temporary directory, never in a
  client's repository, and the scratch project is archived when M82 closes. It starts from a
  release candidate or a `main` commit where the tag does not exist yet, and its last run is from
  the 2.0.0 tag once the owner has cut it.
- **D82.10 — The documentation test is a friction log by an agent that does not know the core.**
  A fresh agent, with none of this repository's memory, skills or milestones, builds a product from
  a written brief, reading the Handbook and what it links to. Each place it stops, guesses or goes
  wrong is a defect of the documents: it is fixed in the documents, or filed as a core issue when
  the document was right that the core cannot do it. The agent is never coached.
- **D82.11 — #1380's four open slices.** The project's API document (slice 1) is T82.3, and CI for
  a fork (slice 4) is T82.7: both are in the approved scope. `skipWhenFeatureOff` reaching a
  composition root (slice 2) stays on #1380: it is the core's debt, the project gate's proof passes
  with it (`docs/project-gate.md`), and the Handbook names it. The leakage-matrix row for an
  organisation-owned project table (slice 3) stays on #1380 unless Q82.5 says the first project
  needs one in its first release; the Handbook says a project table is the instance's until then.
- **D82.12 — What M82 takes from M78.** M78 is written for packages (a Copier template, Renovate,
  `@quarkino/*`), and stays deferred with M77. In its fork form:
  - **T78.1** (the first repository, its first pipeline green, the time recorded) → **T82.8**, on
    the trial instead of the pilot.
  - **T78.2** (modules with zero core edits, each need placed on the customisation ladder) →
    **T82.8**, for the trial's brief: `project:check` green, each need's rung recorded, each
    missing seam an issue named for the core concept.
  - **T78.5** (exit measurements) → **T82.8**'s report: time from tag to first deploy, time from
    a core update to deployed, human edits on that path, core edits (zero), issues raised.
  - **T78.3** (Renovate for the fleet) → not taken. Under the fork model a core release reaches a
    project by the rebase T82.11 documents and T82.8 rehearses; a scheduled job that opens the
    rebase as a merge request is IDEA-82.1.
  - **T78.4** (the fleet list and the security fan-out) → not taken. One project is not a fleet.
    The real pilot is never touched. #1261, #1262 and #1265 receive a note saying which part M82
    did; their labels stay `status::backlog`, and the epic #1268 stays deferred with M77.

## Out of scope, and why

- **Packages, a builder image, a project template tool, a component catalogue** (M77, deferred by
  the owner until a third project or a source delivery).
- **The first project's code and repository.** It lives in its own repository; nothing here reads
  it or writes to it.
- **A front end, and clients in languages other than TypeScript** (D82.4).
- **#1380's slices 2 and 3** (D82.11), and **#1419** (a module's error keys handed to a core throw
  site as data): the Handbook names each as "not possible yet" with its issue.
- **Promoting extension points to `stable`.** All 92 are experimental; the Handbook says what that
  means for a project. Choosing which to promote is IDEA-82.4.
- **Notifications.** M82 adds no state-changing product feature, so no notification event: an
  explicit "no notification" decision (see the sweep at the end).

---

## Task dependency order

```
T82.1   inventory + ADR D-009                                 (after M81, #1380 merged)
-- the tooling a project needs -------------------------------------------------------
T82.2   projects/project.json, read by every project command  (after T82.1)
T82.3   the project's API document; spec:diff in a fork       (after T82.2)
T82.4   a typed client from that document                     (after T82.3)
T82.5   a project's own npm dependency                        (after T82.2)
T82.6   a project's build says which core it carries          (after T82.2)
T82.7   the CI template for a fork                            (after T82.3, T82.4, T82.6; T82.5 for its deps job)
-- the trial -------------------------------------------------------------------------
T82.8   the trial: from a core tag to a deploy, and one update (after T82.5, T82.7; the tag: owner)
-- the Handbook ----------------------------------------------------------------------
T82.9   the entry point and where things live                 (after T82.1; final pass after T82.8)
T82.10  the contracts, from a project's side                  (after T82.1)
T82.11  taking a core release                                 (after T82.8)
T82.12  from a laptop to production                           (after T82.8)
-- the documentation test ------------------------------------------------------------
T82.13  the protocol, the brief, and the first round          (after T82.9–T82.12)
T82.14  the fixes, troubleshooting and questions, the second round (after T82.13)
-- for the owner ---------------------------------------------------------------------
T82.15  the Persian summary                                   (after T82.14)
```

T82.9 and T82.10 can be written beside the tooling. T82.4, T82.5 and T82.6 are independent of
each other. The critical path is T82.1 → T82.2 → T82.3 → T82.4 → T82.7 → T82.8 → T82.11/T82.12 →
T82.13 → T82.14 → T82.15.

**Effort roll-up:** T82.1 S · T82.2 S · T82.3 M · T82.4 M · T82.5 M · T82.6 M · T82.7 L ·
T82.8 L · T82.9 M · T82.10 M · T82.11 M · T82.12 M · T82.13 M · T82.14 M · T82.15 S.

---

## Tasks

- [ ] #1423 — T82.1 Inventory, and ADR D-009
- [ ] #1424 — T82.2 `projects/project.json`, read by every project command
- [ ] #1425 — T82.3 The project's API document, and `spec:diff` that means something in a fork
- [ ] #1426 — T82.4 A typed client from the project's document
- [ ] #1427 — T82.5 A project's own npm dependency
- [ ] #1428 — T82.6 A project's build says which core it carries
- [ ] #1429 — T82.7 The CI template for a fork
- [ ] #1430 — T82.8 The trial: from a core tag to a deploy, and one update
- [ ] #1431 — T82.9 The Handbook: the entry point and where things live
- [ ] #1432 — T82.10 The Handbook: the contracts, from a project's side
- [ ] #1433 — T82.11 The Handbook: taking a core release
- [ ] #1434 — T82.12 The Handbook: from a laptop to production
- [ ] #1435 — T82.13 The documentation test: the protocol, the brief, and the first round
- [ ] #1436 — T82.14 The fixes, troubleshooting and questions, and the second round
- [ ] #1437 — T82.15 The Persian summary
