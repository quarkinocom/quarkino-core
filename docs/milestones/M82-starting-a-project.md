# Milestone M82 — Starting a Project on the Core (task breakdown)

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
- [x] M81 merged to `main` (!326, `dde09843`, 2026-10-14).
- [x] #1380's `project:gate` merged to `main` (!325, `e7ddb1c0`, 2026-10-14).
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

### T82.1 — Inventory, and ADR D-009 `effort:S` · deps: M81, #1380

**Goal / why:** Re-measure the recap's eight findings on the `main` of the day, answer the four
things this breakdown asserts without having run them, and write the decisions down once, where
the next reader looks for decisions.

**Personas:** 📊 Product · 👨‍💻 DX · ⚙️ DevOps · 🔒 Security

**Current state:** The findings were read from two unmerged branches (`p1/m81` at `fb8751138`,
`work/backlog-e` at `8f911d17b`). Not verified by running anything: (1) that a fork's pipeline,
left on `.gitlab-ci.yml`, runs `test_job`, `deploy_stage` and `release` as described; (2) that an
image built from a fork's default branch reports `0.0.0-development` at `/admin/system/info`;
(3) what `judgeUpgrade` (`src/cli/preflight/policy.ts:79`) does when the installed and target
versions are equal and the target has one more migration, which is every project build on one
core release; (4) how long each `project:gate` step takes, which sizes T82.7's jobs. The decisions
index reserves D-006 for M77 (`docs/decisions/README.md`); D-009 is free.

**Target state:** `docs/decisions/D-009-starting-a-project.md` records D82.1–D82.12, each finding
with a file and line on the current `main`, the four points answered by a measurement or a
characterisation test, and the sources of "What the wider practice says" re-read, the two marked
"from a search's summary" opened or their claims removed.

**Affected files (likely):** `docs/decisions/D-009-starting-a-project.md` (new),
`docs/decisions/README.md`, `test/unit/preflight-policy.test.ts` (a new case, a
characterisation test).

**Sub-tasks:**

- [ ] Re-run each finding of the recap on `main`; record file, line and commit.
- [ ] In a scratch worktree (never `qc-wt*`, never a client's checkout): fork from `main`, copy the
      reference module to `src/projects/trial/`, and record what `project:check` says to an edit
      of `package.json`, what the image built from it reports, and each `project:gate` step's time.
- [ ] Evaluate the core's `workflow` and job `rules` for a fork's default branch and merge request
      with the existing rule evaluator (`test/unit/release/workflow-rules.test.ts`'s helper).
- [ ] Write the characterisation test for (3).
- [ ] Re-read the cited sources; write the ADR.

**Acceptance Criteria (AC):**

1. Given the ADR, then each of the eight findings names a file and a line on the current `main`, or
   says it no longer holds and which task shrinks or goes.
2. Given an installed version `X.Y.Z`, a target `X.Y.Z`, and one migration the target has and the
   database has not, then the test records whether `judgeUpgrade` allows it, and the ADR states
   which rule decided. T82.6's scope is corrected to match the same day.
3. Given the fork's default branch and a merge request in it, then the ADR lists which of the
   core's jobs would run, from the rule evaluator, not from reading the YAML by eye.
4. Given the scratch fork, then the ADR records `project:gate`'s total and per-step wall time, the
   machine it ran on, and the cache state.
5. Given the ADR, then it is linked from `docs/decisions/README.md`, names no client and no
   product, and every source it cites was opened on the date it gives.

**Definition of Done (DoD):**

- [ ] All ACs verified by the test, a recorded measurement, or the ADR's cited evidence.
- [ ] No feature code changed; typecheck, lint and the unit suite green.
- [ ] The scratch worktree removed; no client name in any command or log kept.
- [ ] No AI trace; style matches the neighbouring ADRs.

**Test notes:** The characterisation test asserts what happens today and is rewritten by T82.6 if
T82.6 changes it.

**Risks / edge cases:** If the project gate has not merged when M82 starts, T82.1 records the gap
and M82 waits: every later task builds on `project:gate`.

---

### T82.2 — `projects/project.json`, read by every project command `effort:S` · deps: T82.1

**Goal / why:** One versioned answer to "which core is this built on, and what does this instance
run", instead of a tag typed on every command and a module list nobody wrote down (D82.2).

**Personas:** 👨‍💻 DX · ⚙️ DevOps · 🧪 QA

**Current state:** `project:check` and `project:gate` need `--base <tag>` on every call
(`scripts/project/core-untouched.ts`, `main()`; `scripts/project/run-gate.ts:52`). Which modules a
project's instance runs exists only in each environment's `QUARKINO_MODULES`. No file under
`projects/` is read by anything in the core (`projects/` is a project folder to `project:check`,
and the core has none).

**Target state:** `projects/project.json`, shaped by `scripts/project/project-file.ts` (a reader and
its JSON schema):

```json
{
  "name": "trial",
  "core": "v2.0.0",
  "modules": ["wallet", "lookups"],
  "dependencies": {}
}
```

`project:check` and `project:gate` take `core` as the base when `--base` is absent; `--base` still
wins. Both refuse, naming the fix, when `core` is not an ancestor of `HEAD` (a rebase that did not
move it, or a typo). `modules` is checked against the registered units (a module the instance names
that does not exist; a dependency it forgot is reported as the boot reports it). `name` is a
lower-case slug of one to twenty characters.

**Affected files (likely):** `scripts/project/project-file.ts` (new),
`scripts/project/project-file.schema.json` (new), `scripts/project/core-untouched.ts`,
`scripts/project/run-gate.ts`, `test/unit/project-file.test.ts` (new),
`scripts/project/prove-gate.ts` (the proof writes the file), `docs/building-a-project.md` (step 1).

**Sub-tasks:**

- [ ] The reader and its schema; unknown keys refused.
- [ ] `--base` from the file in both commands; the ancestor check.
- [ ] The module list checked with the composition's own resolver, so the message is the boot's.
- [ ] The proof (`project:gate:prove`) writes and uses the file.

**Acceptance Criteria (AC):**

1. Given a fork with `projects/project.json` naming `v2.0.0` (or the candidate under test), when
   `npm run project:check` runs with no flag, then it compares with that tag.
2. Given `--base v1.0.1` and a file naming another tag, then the flag wins and the output says so.
3. Given a file whose `core` is not an ancestor of `HEAD`, then both commands exit non-zero and
   name the file, the tag, and "move `core` to the release you rebased onto".
4. Given a file with an unknown key, a `name` with an upper-case letter, or `modules` naming a
   module that is not registered, then the reader refuses with the field's path.
5. Given no file and no `--base`, then both commands keep today's message, plus one line naming the
   file.
6. Given the core's own checkout (no file), then nothing in the core's gate reads it.

**Definition of Done (DoD):**

- [ ] All ACs verified by unit tests on a temporary git repository.
- [ ] `project:gate:prove` green with the file.
- [ ] Step 1 of the guide shows the file; `test/unit/building-a-project.test.ts` green.
- [ ] No AI trace.

**Test notes:** The ancestor check is tested with a real `git` in a temporary directory, two
commits and a tag, not with a mocked `execFileSync`.

**Risks / edge cases:** A shallow clone in CI has no tag history; the template (T82.7) fetches the
tag named in the file before the check, and the check says "fetch the tag" when it is missing,
rather than "not an ancestor".

---

### T82.3 — The project's API document, and `spec:diff` that means something in a fork `effort:M` · deps: T82.2

**Goal / why:** #1380's first slice. A project's front end needs a document of the instance it
talks to, and a project's merge request needs to be told when it breaks that document (D82.3).

**Personas:** 🌐 API · 👨‍💻 DX · 🧪 QA · 🔒 Security

**Current state:** `npm run gen:inventory` boots `buildApp({ modules: "all" })` and writes
`docs/endpoints/openapi.json` with the inventory, graphs, rate limits and scenario scaffolds
(`scripts/gen-endpoint-inventory.ts`), all core files. `spec:diff` compares that file at a ref with
the tree (`scripts/spec-diff/run.ts`, `SPEC`), and accepts `--file`. The project gate leaves out
`gen:inventory:check`, `gen:collection:check` and `spec:diff` because in a fork they say nothing of
the project (`docs/project-gate.md`, "Steps"). The core validates its committed document with
`@readme/openapi-parser` (`test/endpoint/_meta/openapi-document-valid.test.ts`).

**Target state:**

- `npm run project:openapi` boots the app with the modules `projects/project.json` names and writes
  `docs/projects/openapi.json` with the same renderer the core uses (`renderOpenApi`,
  `scripts/endpoint-inventory/lib.ts`), so the two documents differ only in what is composed.
  `--check` fails when it is stale.
- The document is validated with the same parser and the same rules as the core's (no
  `nullable`, 3.1.0), by a check that runs in the project gate.
- `project:gate` gains `project:openapi:check`. On a merge request, the template (T82.7) runs
  `spec:diff --file docs/projects/openapi.json --base $CI_MERGE_REQUEST_DIFF_BASE_SHA`, honouring
  the same two labels the core honours (`breaking-change`, `gate-override::spec-diff`).
- The project gate's `--list` stops listing `spec:diff` as left out, and lists it as "run on the
  project's document".

**Affected files (likely):** `scripts/project/openapi.ts` (new), `scripts/project/gate.ts`,
`scripts/endpoint-inventory/lib.ts` (only if `renderOpenApi` needs its output path passed in),
`test/unit/project-openapi.test.ts` (new), `test/unit/project-gate.test.ts`,
`scripts/project/prove-gate.ts`, `docs/project-gate.md`, `package.json` (two scripts).

**Sub-tasks:**

- [ ] The generator and its `--check`, booting the composition the file names.
- [ ] The validation, shared with the core's `_meta` test rather than copied.
- [ ] The gate step and the `--list` entry; the core's `CORE_STEPS` decision for `spec:diff`
      reworded.
- [ ] The proof: add a route in the trial copy → `--check` red; regenerate → green; remove a
      response field → `spec:diff --file` reports a breaking change; with the label → passes.

**Acceptance Criteria (AC):**

1. Given a fork with the reference module registered and named in `projects/project.json`, when
   `npm run project:openapi` runs, then `docs/projects/openapi.json` contains the module's routes
   and the core's routes of the named modules, and no route of a module the file does not name.
2. Given the core's own checkout, then `project:openapi` refuses ("no `projects/project.json`")
   and writes nothing; `docs/endpoints/openapi.json` is unchanged by anything in this task.
3. Given a new route in the fork and no regeneration, then `project:openapi -- --check` exits
   non-zero, naming the operation.
4. Given a project document with a schema using `nullable`, then the project gate fails with the
   same message the core's test gives.
5. Given a branch that removes a field from a project route's 200 response, then
   `spec:diff --file docs/projects/openapi.json --base <merge-base>` exits non-zero and names the
   operation; with `--accepted-by=breaking-change` it passes and says why.
6. Given the document, then `x-error-keys` lists the project's keys beside the core's (as the live
   `/docs/json` does today), and its `info.version` is the build version of T82.6 where one is
   set, else `0.0.0-development`.
7. 🔒 Given the document, then it contains no setting value, no secret, and no example taken from
   the database: it is generated with the hermetic placeholder environment
   (`test/setup/hermetic-env.ts`), as `gen:inventory` is.
8. Given `project:gate -- --list`, then `spec:diff` appears as run on the project's document, and
   `test/unit/project-gate.test.ts` holds the decision.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the proof extended and green.
- [ ] `docs/project-gate.md`'s "What remains" loses item 1; #1380 receives a note.
- [ ] Full core gate green; `docs/endpoints/openapi.json` byte-identical.
- [ ] No AI trace.

**Test notes:** Unit tests compose with a fixture project module in memory; the proof runs the
real command in a worktree. Assert on the document's operations, not on its bytes.

**Risks / edge cases:** Booting the app needs the database up, as `gen:inventory` does; the
template provides it. A project that names no `modules` gets the document of every registered
module, and the command says so in one line.

---

### T82.4 — A typed client from the project's document `effort:M` · deps: T82.3

**Goal / why:** The document is only a contract if a client can be made from it. Prove it on every
pipeline, and hand the client to the front end (D82.4).

**Personas:** 🌐 API · 👨‍💻 DX · 🧪 QA · ⚙️ DevOps

**Current state:** No generator is installed (`package.json`). The M31 spike ran four generators by
hand outside the repository, chose `@hey-api/openapi-ts` with its fetch client, and recorded how to
re-run it (`docs/milestones/M31-typed-api-client-decision.md`, "Re-running the spike"). After #1131
"openapi-typescript, @hey-api/openapi-ts and orval each generate from it with no edit, and each
output typechecks under `strict`" (`docs/api-versioning.md:5849`), a claim nothing re-checks.

**Target state:**

- `@hey-api/openapi-ts` as an exact-pinned dev dependency (`new-dependency`), the version recorded
  with the date it was chosen.
- `npm run project:client` generates a TypeScript client (SDK functions per operation, the fetch
  client) from `docs/projects/openapi.json` into a temporary directory or `--out <dir>`, then
  typechecks it under `strict` with the repository's TypeScript.
- `npm run gen:client:check` does the same for the core's document, in the core gate's generators
  group, within a budget: if it costs more than 60 s on the CI runner it moves to the release
  pipeline, and the ADR says so.
- The CI template (T82.7) runs `project:client` and keeps the generated folder as an artifact.

**Affected files (likely):** `package.json`, `package-lock.json`, `scripts/project/client.ts` (new),
`scripts/gate/definition.ts` (the core's step), `scripts/project/gate.ts`,
`test/unit/project-client.test.ts` (new), `docs/dependency-licensing.md` if it lists dev tools.

**Sub-tasks:**

- [ ] Re-run the M31 harness on today's document with the current hey-api version; pin it.
- [ ] The command: generate, typecheck, exit with the compiler's first errors on failure.
- [ ] The core's check and its measured cost on the runner.
- [ ] The project gate step.

**Acceptance Criteria (AC):**

1. Given the core's committed document, when `npm run gen:client:check` runs, then the client
   generates and `tsc --strict --noEmit` over it exits 0.
2. Given a document in which an operation's response references a schema that does not exist,
   then the check exits non-zero and names the reference (a planted defect, restored with
   `git checkout --`).
3. Given a fork's `docs/projects/openapi.json`, then `npm run project:client -- --out <dir>` writes
   one SDK function per operation, named by its `operationId`, and the project's route is among
   them.
4. Given `package.json`, then `@hey-api/openapi-ts` is pinned without a range, and
   `licences:check` passes.
5. Given the core gate's generators group on the CI runner, then the check's wall time is recorded
   in the ADR, and it is in the group only if under 60 s.
6. Given no network, then the command works from the installed package alone (the CI mirror
   provides it; it fetches nothing at run time).

**Definition of Done (DoD):**

- [ ] All ACs verified; the sabotage of AC2 recorded.
- [ ] The Handbook's laptop-to-production page (T82.12) names the command and, for a non-TypeScript
      front end, OpenAPI Generator with one tested example command run once by hand and recorded.
- [ ] Full gate green; no AI trace.

**Test notes:** Unit-test the command's argument handling and failure reporting with a small
document; the full generation over the core's document is the gate step itself.

**Risks / edge cases:** hey-api is pre-1.0 and changes output between minors; the exact pin and a
reviewed bump are the defence. The generated folder must never be written into a tracked path of
the core.

---

### T82.5 — A project's own npm dependency `effort:M` · deps: T82.2

**Goal / why:** A project that needs a library must not have to fail its own first rule to get it
(D82.7). Without this, the Handbook has to say "a project cannot add a library".

**Personas:** 👨‍💻 DX · 🔒 Security · ⚙️ DevOps

**Current state:** `offence()` (`scripts/project/core-untouched.ts`) reports any change to
`package.json` or `package-lock.json` as "a core file". `SHARED_FILES` holds only
`prisma/migrations/RELEASED.lock`. `licences:check` reads what an instance ships
(`scripts/licences/`). The Dockerfile runs `npm ci` from the two files (`Dockerfile`, the `COPY
package.json package-lock.json` layer), so a dependency in them reaches the image.

**Target state:**

- `projects/project.json` `dependencies`: `{ "<package>": "<exact version>" }`, runtime only;
  a project's dev dependency is a later question (IDEA-82.5).
- `npm run project:deps` installs exactly those (`npm install --save-exact`) on top of the base
  release's `package.json`, so the two files are reproducible from the base and the declaration.
- `project:check` accepts a change to `package.json` only when it equals the base release's file
  plus exactly the declared entries under `dependencies`, and to `package-lock.json` only beside
  such a change; anything else (a script, an override, a changed or removed core dependency, an
  undeclared package) is refused, naming the key.
- A declared package that the core already depends on is refused: the core's version is the one.

**Affected files (likely):** `scripts/project/deps.ts` (new), `scripts/project/core-untouched.ts`,
`scripts/project/project-file.ts`, `test/unit/project-deps.test.ts` (new),
`test/unit/project-check.test.ts` (new or extended), `scripts/project/prove-gate.ts`.

**Sub-tasks:**

- [ ] The structural comparison of `package.json` against the base's, by key.
- [ ] The command, and its idempotence (a second run changes nothing).
- [ ] The rebase rehearsal in the proof: a core release that bumps a dependency, a fork that
      declared one; conflict resolved by taking the core's files and running `project:deps`.

**Acceptance Criteria (AC):**

1. Given a declared dependency and `npm run project:deps`, then `package.json` differs from the
   base release's by exactly that entry, and `project:check` passes.
2. Given the same change made by hand with a caret range, then `project:check` refuses, naming the
   entry and "exact version, declared in projects/project.json".
3. Given a change to a core dependency's version, a new `scripts` entry, or an `overrides` entry,
   then `project:check` refuses and names the key.
4. Given a declared package the core already lists, then `project:deps` refuses before installing.
5. Given a core release whose `package.json` changed and a fork with a declared dependency, when
   the rebase conflicts in the two files and the fork takes the core's files and runs
   `project:deps`, then `project:check` passes and `npm ci` succeeds.
6. 🔒 Given a declared dependency with a copyleft licence, then `licences:check` in the project gate
   fails, naming it.
7. Given the image built from the fork, then the declared package is present in it.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests on a temporary repository, and AC5 and AC7 in the proof.
- [ ] Step 1 and step 16 of the guide describe it; the Handbook's update page (T82.11) carries the
      conflict recipe.
- [ ] No AI trace.

**Test notes:** The comparison is a pure function over two parsed files; test it exhaustively.
The install path needs the npm mirror and is exercised in the proof, not the unit suite.

**Risks / edge cases:** npm may reorder or re-resolve unrelated lockfile entries when installing;
the check compares `package.json` structurally and accepts any lockfile that `npm ci` accepts with
it. A dependency with a native build step lengthens the image build; the Handbook says so.

---

### T82.6 — A project's build says which core it carries `effort:M` · deps: T82.2

**Goal / why:** A project's production instance must know which core release it runs, and the
upgrade's path rules must hold for it (D82.6).

**Personas:** ⚙️ DevOps · 🛡 Ops · 🧪 QA · 🔒 Security

**Current state:** `RELEASE = /^v?(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/` (`src/version.ts`) and its
twin `VERSION` in `scripts/release/image.ts` accept no build metadata. `planImage` builds
`0.0.0-development` for a default branch and refuses any tag that is not `vX.Y.Z[-rc.N]`.
`KEEP_TAGS` (the registry cleanup's keep pattern) matches only the core's tags. `judgeUpgrade`
treats a version it cannot parse as a development install (`src/cli/preflight/policy.ts:85`).
`GET /admin/system/info` answers `version` and `commit` from `buildInfo()`.

**Target state:**

- `parseRelease` accepts `X.Y.Z[-rc.N]+<name>.<n>`, keeps the metadata, and compares by the core
  part only; `formatRelease` writes it back unchanged.
- `scripts/release/image.ts` gains a project plan, used only when `projects/project.json` exists:
  on the project's default branch, `QUARKINO_VERSION = <core>+<name>.<CI_PIPELINE_IID>`, image tags
  `<core>_<name>.<n>` and `<name>-edge`; on a project tag `<name>-v<anything>`, the same version
  with the tag recorded in a label. A core tag in a fork's pipeline builds nothing (the fork
  carries the core's tags).
- `/admin/system/info` answers `version` (as baked), `core` (the core part) and `build` (the
  metadata, or null).
- `judgeUpgrade` with an equal core part follows T82.1's finding: a project build on the same core
  with new project migrations upgrades; a build older by core part is refused as a downgrade; a
  database holding a migration the image does not know is refused, as today.

**Affected files (likely):** `src/version.ts`, `src/cli/preflight/policy.ts`,
`scripts/release/image.ts`, `src/routes/admin/system.routes.ts` and
`src/controllers/admin/system.controller.ts` (`/admin/system/info`), `test/unit/version.test.ts`
(new), `test/unit/release/image.test.ts`, `test/unit/preflight-policy.test.ts`, `docs/upgrade.md`
(a paragraph),
`docs/decisions/D-005-versions-and-upgrades.md` (an addendum, or D-009 cross-referenced).

**Sub-tasks:**

- [ ] The parser and its two twins kept in step (a test already holds `image.ts` and `version.ts`
      to the same shape: extend it).
- [ ] The project plan in `image.ts`, and the cleanup pattern a fork's registry needs, printed for
      the project to set (the core's own `KEEP_TAGS` unchanged).
- [ ] The two new fields of `/admin/system/info`, additive (`spec:diff` additive).
- [ ] The policy cases, from T82.1's characterisation test.

**Acceptance Criteria (AC):**

1. Given `2.0.0+trial.7`, then `parseRelease` returns the core part `2.0.0` with build
   `trial.7`, and it compares equal to `2.0.0` and to `2.0.0+trial.3`.
2. Given an installed `1.9.4+trial.40`, a target `2.1.0+trial.52` and `requiredStops: ["1.9"]`
   satisfied, then the upgrade is allowed; with installed `1.4.0+trial.10`, it is refused naming
   `1.9` as the stop, exactly as for `1.4.0`.
3. Given an installed `2.1.0+trial.52` and a target `2.0.0+trial.60`, then the upgrade is refused
   as a downgrade, naming both versions.
4. Given an installed `2.0.0+trial.7`, a target `2.0.0+trial.9` with one project migration more,
   then the upgrade applies it (or, if T82.1 found otherwise, the task's corrected AC holds).
5. Given a fork's default-branch pipeline with `projects/project.json` naming `v2.0.0` and `trial`,
   then the image carries `QUARKINO_VERSION=2.0.0+trial.<IID>` and the tag `2.0.0_trial.<IID>`, and
   no tag of the core's shape is pushed.
6. Given the core's own pipelines, then every tag and version they produce is byte-identical to
   today's (the existing image tests unchanged and green).
7. Given `GET /admin/system/info` on that image, then it answers `version: "2.0.0+trial.<IID>"`,
   `core: "2.0.0"`, `build: "trial.<IID>"`; on a core image, `build: null`.
8. 🔒 Given a version string with characters outside `[0-9A-Za-z.-]` in its metadata, then it is not
   a release (SemVer §10's alphabet), and preflight treats it as a development build, saying so.

**Definition of Done (DoD):**

- [ ] All ACs verified by unit tests; AC5 and AC7 observed in T82.8's pipeline.
- [ ] `spec:diff` additive only; the upgrade-note `kind` this needs (none expected) checked by
      `release:hygiene`.
- [ ] `docs/upgrade.md` says how a project's version reads.
- [ ] No AI trace.

**Test notes:** The precedence tests are a table; include the candidate forms (`2.0.0-rc.2+trial.1`).

**Risks / edge cases:** The installed version is recorded in `instance_upgrades` and
`instance_bootstrap`; a project instance installed before this task holds `0.0.0-development` and
stays a development install until its first upgrade by a versioned build, which the upgrade must
record (D-005 §7's rule already does). A pipeline IID resets if the GitLab project is recreated;
the Handbook says to keep the project.

---

### T82.7 — The CI template for a fork `effort:L` · deps: T82.3, T82.4, T82.6

**Goal / why:** #1380's fourth slice. A fork's pipeline is a few lines of its own that include a
template the core ships, runs the project gate, proves the document and the client, and builds a
versioned image, without touching a core file or reaching into the core's GitLab project (D82.5).

**Personas:** ⚙️ DevOps · 👨‍💻 DX · 🧪 QA · 🔒 Security

**Current state:** `.gitlab-ci.yml` (793 lines) is the core's: `ci_images` builds two CI images into
`$CI_REGISTRY_IMAGE` with `scripts/ci/images.sh`; `test_job` runs `scripts/gate/run.ts --ci --group
<static|database|suite|generators|contract>` on two shards with Postgres 17 and Redis 7 services;
`build_and_push_job`, `deploy_stage`, `deploy_stage_tag` and the manual `release` follow. Jobs carry
`tags: [international]` and the npm mirror `NPM_CONFIG_REGISTRY: http://10.0.10.55:4873/`.
`project:gate` has `--step` and no `--group` (`scripts/project/run-gate.ts`). No file in the core is
a CI template for anyone else.

**Target state:**

- `ci/project.gitlab-ci.yml`, a core file, defines for a fork:
  - `prepare`: the fork's CI images from `ci/*.Dockerfile` into the fork's own registry, by the
    core's script (no internet otherwise, as today);
  - `check` (first, seconds): `project:check` with the base read from `projects/project.json`,
    after fetching that tag;
  - `gate:static`, `gate:database`, `gate:suite`: `project:gate --group <g>`, with the services the
    core uses;
  - `contract` (merge requests only): `spec:diff --file docs/projects/openapi.json` with the label
    rules, and `project:client`, its output an artifact;
  - `image` (default branch and project tags only): the image with T82.6's version, pushed to the
    fork's registry;
  - `deploy` (manual, optional, off unless the project sets its variables): the compose bundle's
    upgrade over SSH as the core's `.stage_deploy` does, or a Dokploy redeploy webhook.
- `ci/project-starter.gitlab-ci.yml`: what the project copies to `projects/ci/gitlab-ci.yml`
  (an `include: local`, the runner tag, the mirror, and nothing else).
- `project:gate --group`, with the groups defined once in `scripts/project/gate.ts`.
- Workflow rules as the core's: merge requests and the default branch; no branch pipelines.

**Affected files (likely):** `ci/project.gitlab-ci.yml` (new), `ci/project-starter.gitlab-ci.yml`
(new), `scripts/project/gate.ts`, `scripts/project/run-gate.ts`,
`test/unit/release/project-ci-template.test.ts` (new), `test/unit/release/workflow-rules.test.ts`
(its evaluator reused), `docs/project-gate.md`, `docs/building-a-project.md` (step 1).

**Sub-tasks:**

- [ ] `--group` for the project gate, each step in exactly one group, held by the existing test.
- [ ] The template and the starter; every job `interruptible`, retried on infrastructure only, as
      the core's are.
- [ ] A test that evaluates the template's rules for a fork's merge request, default branch, a
      project tag and a core tag, and that every script line names an npm script or file that
      exists.
- [ ] Validate both files with GitLab's lint API on the scratch project (`glab ci lint`), once,
      recorded.
- [ ] Measure: each job's wall time and the runner's disk before and after one pipeline; record
      both in `docs/project-gate.md`.

**Acceptance Criteria (AC):**

1. Given a fork whose GitLab project reads `projects/ci/gitlab-ci.yml`, when a merge request is
   opened, then `check`, the three gate groups and `contract` run, and `image` and `deploy` do not.
2. Given the default branch, then `check`, the gate groups and `image` run; `deploy` waits, manual.
3. Given a core tag pushed to the fork's remote, then no pipeline builds an image for it.
4. Given a merge request that edits `src/app.ts`, then `check` fails in under two minutes and the
   later jobs do not start.
5. Given a merge request whose `docs/projects/openapi.json` is stale, then `gate:static` fails,
   naming the command to run.
6. Given a merge request that removes a response field, then `contract` fails; with the
   `breaking-change` label it passes and says so in its first screen.
7. Given the template, then no job references the core's GitLab project, its registry or its
   variables; a test greps for the core project's path and the core's `STAGE_*` variables.
8. 🔒 Given `deploy`, then it uses only masked, protected variables the project sets, and the
   template prints no variable's value; with them unset the job is absent, not failing.
9. Given the core's own pipeline, then nothing in it changes (`.gitlab-ci.yml` untouched), and the
   template's test runs in the core's unit suite.
10. Given one full pipeline of the trial on the shared runner, then its total wall time and the
    disk it left behind are recorded, and the template states them in a comment at its top.

**Definition of Done (DoD):**

- [ ] All ACs verified: AC1–AC6 and AC10 on the scratch project's real pipelines (links in the
      ADR), AC7–AC9 by the unit test.
- [ ] `docs/project-gate.md`'s "What remains" loses item 4; #1380 receives a note.
- [ ] 🔒 security cleared: the deploy job's key and webhook handling reviewed.
- [ ] Full core gate green; no AI trace.

**Test notes:** Reuse the core's rule evaluator rather than a second YAML interpreter. The real
pipeline is the only test of the services and the registry; run it, do not simulate it.

**Risks / edge cases:** **The shared runner is short of disk.** The template adds no image to the
core's pipelines; in a fork it builds the same two CI images the core builds (same Dockerfiles, so
the same layers the runner already caches) and one project image on the default branch only. One
fork pipeline is expected to take 20–40 minutes of runner time (measured by AC10); the template
runs nothing on branch pushes without a merge request, as the core does. A fork's GitLab project may
not see the `international` runner; Q82.3.

---

### T82.8 — The trial: from a core tag to a deploy, and one update `effort:L` · deps: T82.5, T82.7

**Goal / why:** Run the whole path once, for real, on a throwaway project, and measure it: the
fork form of M78 T78.1, T78.2 and T78.5 (D82.12). Every snag is either fixed in the core, written
into the Handbook, or filed.

**Personas:** 📊 Product · ⚙️ DevOps · 👨‍💻 DX · 🔒 Security · 🧪 QA

**Current state:** The guide's steps 1 and 2 were timed once on a laptop ("40 seconds of machine
time", `docs/building-a-project.md`). The project gate's proof builds a fork in a worktree from the
checked-out commit and runs the gate there (`scripts/project/prove-gate.ts`, about half an hour,
run by hand). No fork has had a GitLab pipeline of its own, an image, an install, or a core update.

**Target state:** In a scratch GitLab project (Q82.3) and a temporary directory, never a client's
repository:

1. Fork from the newest core candidate or `main` commit (D82.9); write `projects/project.json`
   (`name: "trial"`).
2. One module of the trial's own, from a short brief written into the report (a table, a `/me`
   route, an admin list with a capability and a navigation entry, a setting, one charge to the
   wallet, one npm dependency); each need placed on the customisation ladder (D-002), each missing
   seam an issue named for the core concept.
3. The starter CI file and the GitLab setting; the pipeline green.
4. The image; installed on a fresh host with the compose bundle (Q82.4); the first operator signs
   in; the trial's route answers; `/admin/system/info` answers the trial's version.
5. A core update: rebase onto a newer core ref (the candidate → 2.0.0, or 2.0.0 → a later `main`
   commit), following the procedure T82.11 will write; resolve what conflicts; pipeline green; new
   image; `upgrade --backup-file` on the same instance; the trial's rows intact.
6. When the owner has cut 2.0.0 and it is not already the base: the path from step 1 once more from
   the tag, timed.

The report, `docs/releases/fork-trial.md` (neutral), records: time from `git clone` to a green
pipeline, to a running instance, and from the update's start to deployed; human edits on each path;
core edits (zero, by `project:check`); conflicts and how they were resolved; runner time and disk;
each issue raised with its state; what the next project should do differently.

**Affected files (likely):** `docs/releases/fork-trial.md` (new); fixes in any M82 file the trial
shows wrong; issues for anything else. Nothing of the trial's own code enters this repository.

**Sub-tasks:**

- [ ] The brief, neutral, in the report.
- [ ] Steps 1–4, with a log of every command and its wall time.
- [ ] Step 5, the update.
- [ ] Step 6 on the tag (owner-dependent).
- [ ] The report; the notes on #1261, #1262, #1265 (D82.12).
- [ ] The scratch project archived, the host's instance removed.

**Acceptance Criteria (AC):**

1. Given the trial's repository, then `project:check` against the base passes on every commit, and
   `git diff --stat <base>...HEAD` lists only the project's folders, `RELEASED.lock`, and the two
   dependency files changed by `project:deps`.
2. Given the trial's default-branch pipeline from the template, then every job is green, and the
   pipeline's link is in the report.
3. Given the image installed with the compose bundle on a fresh host, then `/health/ready` answers
   ok, the first operator signs in and changes the password, the trial's admin list answers 200 to
   a role with its capability and 403 to one without, and `/admin/system/info` answers the
   trial's version (T82.6 AC7).
4. Given a record written through the trial's route before the update, when the update is
   deployed with `upgrade --backup-file`, then the record is still there and the instance reports
   the new version.
5. Given the trial's need list, then each need names its rung of the ladder, and every need that
   reached "a new seam in the core" has a core issue opened before its code was written, named for
   the concept.
6. Given the report, then every number in it is measured (a log line or a pipeline link), none is
   estimated, and it names no client and no product (`neutrality:check` over the file).
7. Given the update, then the conflicts met are listed, each with the Handbook paragraph that now
   tells a project how to resolve it.
8. 🔒 Given the scratch host, then every secret of the trial's instance was generated on it
   (`docker compose run --rm secrets`), none is in the report or the pipeline log, and the instance
   is removed at the end.

**Definition of Done (DoD):**

- [ ] All ACs verified with links and logs in the report.
- [ ] The report read by the owner, who records whether the fork model is ready for the first
      project as it stands or needs a fix first (the decision T78.5 asked for).
- [ ] Every snag is fixed, in the Handbook, or an issue; none is left in the report alone.
- [ ] No AI trace in the report, the trial's commits, or the issues.

**Test notes:** This task is a measurement, not a test suite; its guards are T82.2–T82.7's tests,
and the report's numbers come from logs.

**Risks / edge cases:** The tag may not exist during M82: steps 1–5 run on a candidate or a
commit, and step 6 is the one part that waits for the owner. The runner may be busy with the
core's pipelines; trial pipelines are run when the core's queue is empty. A snag that needs a core
seam may not be fixable inside M82: it is filed, and the report says what the trial did instead.

---

### T82.9 — The Handbook: the entry point and where things live `effort:M` · deps: T82.1

**Goal / why:** A new team needs one place to start, and a map of the repository it has inherited
that says which parts are its own, which are the core's, what must never be edited, and why.

**Personas:** 📚 Docs · 👨‍💻 DX · 📊 Product · 🔒 Security

**Current state:** A new reader meets `README.md`, `docs/building-a-project.md`,
`docs/project-gate.md`, `docs/modules.md`, `docs/extension-points.md` and the ADRs, each written for
its own purpose; none says what to read first. The folder rule is a table in step 1 of the guide
and the code of `offence()`. Nothing tells a project what `.claude/`, `tools/project-mcp/`,
`docs/milestones/`, `docs/mr/` or `docs/ISSUES.md` are (the core team's own working files, carried
by every fork), nor that D80.6 says `projects/<name>/` where the code says `src/projects/<name>/`.

**Target state:**

- `docs/handbook/README.md`: who the Handbook is for; the reading order for a new team (this page,
  where things live, the guide, the contracts, laptop to production); a table "if your question is
  … read …" covering every page of the Handbook and the canonical pages it relies on; what is not
  possible yet, each with its issue (#1380 slices 2 and 3, #1419, and whatever T82.8 files).
- `docs/handbook/where-things-live.md`: every top-level folder and the files a project meets,
  classified as the project's, the core's, or shared and regenerated (`RELEASED.lock`, the two
  dependency files), each with why: D80.6 (the fork), D-002 (the ladder; never edit a core file),
  D-004 (who owns a table; a project's table carries its module's prefix), D-003 (reference data
  versus recipes), D-005 (versions). The core team's working files named as such: read if useful,
  never edited, never relied on. Where a project's own agent instructions, CI, documents and
  deployment files go.
- The classification is checked against `offence()`: a test fails when the page calls a folder the
  project's and `project:check` would refuse a file there, or the reverse.

**Affected files (likely):** `docs/handbook/README.md` (new), `docs/handbook/where-things-live.md`
(new), `test/unit/handbook.test.ts` (new, extending the path and command checks of
`test/unit/building-a-project.test.ts` to every Handbook page and adding tags), `README.md` (one
line pointing at the Handbook), `docs/building-a-project.md` (a pointer back).

**Sub-tasks:**

- [ ] The reading order and the question table.
- [ ] The folder map, generated from or checked against `offence()`.
- [ ] The handbook test, including: every `vX.Y.Z` named is a tag that exists or the one
      `projects/project.json` example uses; every linked ADR exists.
- [ ] A final pass after T82.8 with what the trial found.

**Acceptance Criteria (AC):**

1. Given `docs/handbook/README.md`, then every page of `docs/handbook/` is linked from it, and
   every row of its question table links to a page that exists.
2. Given the folder map, then every path it calls the project's is accepted by `offence()` for an
   added file, and every path it calls the core's is refused (the test calls the function).
3. Given the map, then `.claude/`, `tools/project-mcp/`, `docs/milestones/`, `docs/mr/` and
   `docs/ISSUES.md` are each described as the core team's working files.
4. Given any Handbook page, then every repository path, `npm run` command and release tag it names
   exists (the test), and it names no client and no product.
5. Given the inconsistency between D80.6's `projects/<name>/` and the code's `src/projects/<name>/`,
   then the map states which is which, and D-009 records the correction.
6. Given a reader who has only the root `README.md`, then one link takes them to the Handbook.

**Definition of Done (DoD):**

- [ ] All ACs verified by `test/unit/handbook.test.ts`.
- [ ] The owner has read both pages.
- [ ] No AI trace; plain declarative prose matching the guide.

**Test notes:** Reuse the guide test's helpers by moving them to `test/helpers/doc-paths.ts` (new) rather
than copying them.

**Risks / edge cases:** A map rots when a folder appears. The test against `offence()` catches the
rule moving; a new top-level folder is caught by a test that every top-level entry of the tree is
on the map.

---

### T82.10 — The Handbook: the contracts, from a project's side `effort:M` · deps: T82.1

**Goal / why:** A team must know what it may build on, what a core release may change under it, and
what it must never rely on, before it designs anything.

**Personas:** 📚 Docs · 🌐 API · 👨‍💻 DX · 🔒 Security

**Current state:** `docs/support-policy.md` lists what a version protects (the HTTP API, the
environment variables, the `quarkino` commands, settings and feature keys, the recipe schema, the
data contract) and says "the module API is experimental until M77 decides otherwise".
`docs/extension-points.md` marks each of 92 points `experimental`. `docs/data-contract.md` lists
the six kernel columns a module may point at. `docs/upgrade-notes/README.md` has `kind: module` for
a change a module author must follow. `docs/api-versioning.md` defines a breaking HTTP change.
Nothing says which of these a **project** meets, or what the test helpers a project's tests import
(`test/helpers/actors.ts`, `test/helpers/db.ts`) promise.

**Target state:** `docs/handbook/contracts.md`:

- **What is stable for a project**, with the page that defines each: the HTTP API (its own
  document's `spec:diff`), the environment, the commands, settings and feature keys, the recipe
  schema, the data contract.
- **What is experimental, and what that costs**: every extension point and the module API
  (`defineModule`, the `define*` functions, the `public/` folders), the project commands of M82,
  the test helpers. An experimental point may change in a minor, with a `kind: module` upgrade
  note; a project reads those notes at every rebase (T82.11).
- **What a breaking change means for a project**: a core major (the stop rule), a stable point
  deprecated for three minors, an experimental point changed in a minor; and what the project's
  pipeline shows for each (`spec:diff` on its document, a red typecheck, a red guard).
- **What a project may rely on, and what not**: another module's `public/` folder, never its
  internals or its tables (`deps:check --project`); the data contract's columns, never another
  kernel column; the documented commands, never a script's internals; the generated documents as
  outputs, never as inputs.
- **How to ask for what is missing**: the Extension request template, the lowest rung of the
  ladder, named for the concept.

Counts and lists are not copied into the page: it links to the generated catalogue and the policy,
so it cannot drift from them.

**Affected files (likely):** `docs/handbook/contracts.md` (new), `test/unit/handbook.test.ts`,
`docs/support-policy.md` (a link to the page).

**Sub-tasks:**

- [ ] The five sections, each sentence traced to the page or code that makes it true.
- [ ] A test that the page names no number the catalogue could change, and links the catalogue,
      the policy, the data contract and the upgrade-note rules.

**Acceptance Criteria (AC):**

1. Given the page, then each item of the support policy's "What a version promises" list appears,
   linked to the page that defines it.
2. Given the page, then it states that every extension point is experimental today by linking the
   catalogue's _Stability_ column, not by a count.
3. Given each "may not rely on" item, then the page names the check that refuses it
   (`deps:check --project`, `db:check`, `project:check`), and each named check exists.
4. Given the page, then it says what a project's pipeline shows when the core breaks each kind of
   contract, and each claim is true of T82.7's template.
5. Given the page, then it names no client and no product, and every path and command exists.

**Definition of Done (DoD):**

- [ ] All ACs verified by the handbook test and by review against the cited pages.
- [ ] The owner has read the page.
- [ ] No AI trace.

**Test notes:** The "no number" check looks for digits next to "points", "slots" or "experimental".

**Risks / edge cases:** The page describes a promise; if review finds the code promising less than
the support policy says, that is a finding for D-009 and an issue, not a softened sentence.

---

### T82.11 — The Handbook: taking a core release `effort:M` · deps: T82.8

**Goal / why:** The update cycle is where a fork lives or dies. Write it from what the trial did,
not from what it should have done.

**Personas:** 📚 Docs · ⚙️ DevOps · 👨‍💻 DX · 🛡 Ops

**Current state:** Step 16 of the guide is eleven lines: `git fetch core --tags`, `git rebase`,
`npm ci`, `prisma:generate`, `project:check`, typecheck and the project's tests, then
`quarkino upgrade` and the upgrade notes; one conflict recipe (`RELEASED.lock`). It names `v1.2.0`,
which does not exist. Release notes are the GitLab releases; upgrade notes are attached to them by
the release job (`docs/upgrade-notes/README.md`); crossing a major needs a stop at the previous
major's last minor (`docs/upgrade.md`).

**Target state:** `docs/handbook/taking-a-core-release.md`, in the order of the work:

1. Knowing a release exists (watching the core's releases; the support window; a security patch).
2. Reading what it asks: the release notes, the upgrade notes, which of them are for the project's
   developers (`kind: module`) and which for whoever runs its instances; a major's stop.
3. Rebasing (or merging, and why rebasing is the default here), with `projects/project.json`'s
   `core` moved in the same commit.
4. Conflicts, each with its recipe: `RELEASED.lock`; `package.json` and the lockfile
   (`project:deps`); `src/projects/index.ts` (never, and why); anything else (a sign a core file
   was edited: find it with `project:check` on the old base).
5. Regenerating: Prisma client, the project's document, its error keys; reading the project's
   `spec:diff` as "what the core changed for my clients".
6. The project gate, the pipeline, the image with its new version.
7. Upgrading each instance (`upgrade --backup-file`, or a Dokploy redeploy), and going back.

Each command is one the trial ran; the conflicts are the ones the trial met, and the ones the
proof rehearses.

**Affected files (likely):** `docs/handbook/taking-a-core-release.md` (new),
`docs/building-a-project.md` (step 16 shortened to a pointer, tags corrected),
`test/unit/handbook.test.ts`.

**Sub-tasks:**

- [ ] The page, from T82.8's log.
- [ ] Step 16 of the guide made a pointer; its tags corrected.
- [ ] A dry run of the page's commands against the trial's repository by someone other than its
      author (a second lane), with each divergence fixed.

**Acceptance Criteria (AC):**

1. Given the page, then every command in it appears in T82.8's log, or in the proof's script, with
   the same arguments.
2. Given each conflict the trial met, then the page gives its recipe, and following it on a
   reproduction leaves `project:check` green.
3. Given the page, then it says which upgrade notes are a project developer's and which an
   operator's, by their `kind`.
4. Given a core major between the project's base and the target, then the page says where to stop
   and why, linking `docs/upgrade.md`.
5. Given the page and step 16, then neither names a tag that does not exist (the handbook test).

**Definition of Done (DoD):**

- [ ] All ACs verified; the second lane's dry run recorded in the report of T82.8.
- [ ] No AI trace.

**Test notes:** The command check compares code blocks with the trial's log by hand; the tag and
path checks are automatic.

**Risks / edge cases:** If the trial's update met no conflict, the page's recipes come from the
proof's rehearsal (T82.5 AC5) and say so.

---

### T82.12 — The Handbook: from a laptop to production `effort:M` · deps: T82.8

**Goal / why:** `docs/install.md` installs the core's release image; a project installs its own
image, and gets there from a laptop. Say how, for a project.

**Personas:** 📚 Docs · ⚙️ DevOps · 🛡 Ops · 🔒 Security

**Current state:** `docs/install.md` and `docs/upgrade.md` assume `QUARKINO_IMAGE` is the core's
release (`<registry>/quarkino-core:1.0.0`). The guide's step 15 is six lines (install, Dokploy, the
production checklist, the same `QUARKINO_MODULES` on both processes). Local setup for a project is
in step 1. Nothing says how a project's front end gets the document and the client.

**Target state:** `docs/handbook/laptop-to-production.md`:

1. On a laptop: the fork, `projects/project.json`, `.env`, `docker compose up -d`, the schema, the
   seed, the API and the worker with the project's modules; the database a test uses.
2. The project's pipeline (T82.7): the GitLab setting, the starter file, what each job proves.
3. The API document and the client: where the front end takes them (the artifact; the live
   `/docs/json`), and how a non-TypeScript front end generates its own.
4. The image and its version (T82.6); the registry; what to pin.
5. A first install with the compose bundle or the Dokploy stack, with the project's image and its
   `QUARKINO_MODULES`; secrets generated per instance; the first operator.
6. Before real users: the production checklist, backups (and Dokploy's backup caveat), the ops
   address, upgrades.

The page links `install.md`, `upgrade.md`, `deploy/dokploy/README.md` and
`production-checklist.md` for every detail they already hold, and states only what differs for a
project.

**Affected files (likely):** `docs/handbook/laptop-to-production.md` (new),
`docs/building-a-project.md` (steps 14 and 15 become pointers), `docs/install.md` (one sentence:
a project installs its own image), `test/unit/handbook.test.ts`.

**Sub-tasks:**

- [ ] The page, from T82.8's log.
- [ ] Steps 14 and 15 of the guide made pointers.
- [ ] One command for a non-TypeScript client run once by hand and recorded (T82.4's DoD).

**Acceptance Criteria (AC):**

1. Given the page, then each step from a fresh clone to a running local instance is a command the
   trial ran, in that order.
2. Given the page, then it states what differs for a project from `install.md` (the image, the
   modules, the version) and links `install.md` for the rest, repeating none of its tables.
3. Given the page, then it says where the front end takes the document and the client, and the
   artifact name matches the template's.
4. 🔒 Given the page, then it says each instance generates its own secrets, none is shared between
   a project's environments, and none is put in the repository or a CI variable that is not masked.
5. Given the page, then every path, command and tag exists, and no client or product is named.

**Definition of Done (DoD):**

- [ ] All ACs verified by the handbook test and against T82.8's log.
- [ ] No AI trace.

**Test notes:** As T82.11.

**Risks / edge cases:** The Dokploy stack applies migrations with `--backup-confirmed`; the page
repeats that warning for a project's production instance and links "Before real data".

---

### T82.13 — The documentation test: the protocol, the brief, and the first round `effort:M` · deps: T82.9, T82.10, T82.11, T82.12

**Goal / why:** The Handbook is tested the only way documentation can be: somebody who does not
know the core builds a project from it, and every place they stop is a defect (D82.10).

**Personas:** 📚 Docs · 🧪 QA · 👨‍💻 DX · 📊 Product

**Current state:** The guide was timed once by its author on two steps. No reader without knowledge
of the core has used any of these documents. A fork carries the core team's agent files
(`.claude/`, `tools/project-mcp/`), which an agent would read by default and which would tell it
what the Handbook should.

**Target state:**

- **The protocol**, `docs/handbook/testing-the-handbook.md`: who the tester is (a fresh agent
  session with no memory, no skills and no instructions of this repository's, and no access to the
  issue tracker); what it may read (the Handbook, the pages it links to, the code; not
  `docs/milestones/`, `docs/mr/`, `docs/ISSUES.md`, `.claude/`, `tools/`, enforced by the agent's
  read permissions and checked in its transcript); what it is given (the brief, a fork at the
  trial's base, a database, the mirror); what it may not get (help: no question is answered); the
  friction-log format (each step: goal, page read, expectation, outcome, rating, time); what counts
  as a **blocking** defect (it could not continue without guessing) and a **minor** one.
- **The brief**: a neutral product different from the trial's (a person keeps a list of links; an
  operator sees everybody's; saving more than a free number costs from the wallet; a weekly digest;
  an outside metadata fetcher behind a slot; one npm dependency), with done-criteria the tester
  checks itself: the project gate green, its document generated, the client generated, its image
  built, an instance installed.
- **Round 1**, run, with its friction log committed as `docs/releases/handbook-test-round-1.md`,
  each defect classified and filed as a sub-task of T82.14 or a core issue.

**Affected files (likely):** `docs/handbook/testing-the-handbook.md` (new),
`docs/releases/handbook-test-round-1.md` (new).

**Sub-tasks:**

- [ ] The protocol and the brief; reviewed by the owner before the run.
- [ ] The environment: a fresh fork in a temporary directory, the agent's permissions, a check of
      its transcript for any denied read it attempted.
- [ ] The run, time-boxed (eight hours of agent time), and the log.
- [ ] The defect list.

**Acceptance Criteria (AC):**

1. Given the protocol, then it says what the tester may and may not read, and how both are
   enforced and checked.
2. Given round 1's transcript, then it shows no read of a forbidden path; an attempted read that
   was denied is recorded as a finding (the Handbook did not answer something the tester went
   looking for).
3. Given the friction log, then every step has a goal, the page read, what was expected, what
   happened, a rating and a time, and a reader can retrace it.
4. Given each defect, then it is classified blocking or minor, and each is either a sub-task of
   T82.14 with the page to change, or a core issue named for the concept.
5. Given the brief and the log, then neither names a client or a product.
6. Given the run, then whether each done-criterion of the brief was reached is recorded, with the
   evidence (command output, pipeline or log line).

**Definition of Done (DoD):**

- [ ] All ACs verified on the committed log and the transcript.
- [ ] The owner has read the defect list.
- [ ] No AI trace in the committed files.

**Test notes:** A test cannot judge the log's quality; the handbook test holds the protocol page's
paths and commands.

**Risks / edge cases:** An agent is a proxy for a new developer, not one: it reads faster, skips
less, and guesses differently. The protocol says so; a human reading of the Handbook by a team
member who has not worked on the core is IDEA-82.6. A tester that cannot build at all in round 1
(the brief needs something the core cannot do) is a finding about the core, filed, and the brief is
not changed to avoid it.

---

### T82.14 — The fixes, troubleshooting and questions, and the second round `effort:M` · deps: T82.13

**Goal / why:** Fix what round 1 found, collect what the trial and the test learned about failure
into the troubleshooting page, and run again until nothing blocks.

**Personas:** 📚 Docs · 🧪 QA · 👨‍💻 DX

**Current state:** After T82.13, a defect list; the trial's report (T82.8) with its snags; no
troubleshooting page. The guide's "Not possible yet" notes are scattered through its steps.

**Target state:**

- Each round-1 defect fixed in the page it names, or recorded as a core issue the page now links.
- `docs/handbook/troubleshooting.md`: symptom → cause → fix → link, for each failure the trial,
  the proof and round 1 met (a refused `project:check`, a stale document, a missing tag in a
  shallow clone, a boot that refuses a module list, a migration the upgrade refuses, an instance
  that is a development install, a lockfile conflict); and the questions a new team asks, each
  answered with a link (why a fork and not packages; when packages come; may I edit this file;
  how to ask for a seam).
- **Round 2**, a fresh tester on a fresh fork with the same brief, its log committed as
  `docs/releases/handbook-test-round-2.md`. If it finds a blocking defect, it is fixed and a third
  round is run; M82 does not close with a blocking defect open.

**Affected files (likely):** any `docs/handbook/*.md`, `docs/building-a-project.md`,
`docs/handbook/troubleshooting.md` (new), `docs/releases/handbook-test-round-2.md` (new),
`test/unit/handbook.test.ts`.

**Sub-tasks:**

- [ ] One commit per fixed defect, naming it.
- [ ] The troubleshooting page.
- [ ] Round 2 under the same protocol; round 3 only if needed.

**Acceptance Criteria (AC):**

1. Given round 1's defect list, then each blocking defect has a commit that fixes it or a linked
   core issue, and each minor one the same or a recorded reason to leave it.
2. Given the troubleshooting page, then each entry has a symptom a user would see (an error text,
   an exit code), its cause, its fix, and a link; each error text is copied from a real run.
3. Given round 2's log, then it records no blocking defect, or a round 3 follows and records none.
4. Given round 2, then the tester reached every done-criterion of the brief, or the one it could
   not is a filed core gap that the Handbook names as not possible yet.
5. Given the Handbook after this task, then the handbook test is green and every page is linked
   from the entry page.

**Definition of Done (DoD):**

- [ ] All ACs verified on the committed logs and commits.
- [ ] The final round's time to each done-criterion recorded beside round 1's.
- [ ] No AI trace.

**Test notes:** As T82.13.

**Risks / edge cases:** Fixing for one tester's path can over-fit; a fix is written as the general
answer, and round 2 uses a fresh agent, not the round-1 transcript.

---

### T82.15 — The Persian summary `effort:S` · deps: T82.14

**Goal / why:** The owner and the team read the Handbook's substance in Persian, without a Persian
file in an English repository (D82.8).

**Personas:** 📚 Docs · 📊 Product · 🌍 i18n

**Current state:** The repository is English by rule. Persian summaries have been delivered to the
owner outside it (morning reports, Persian notes).

**Target state:** A summary in Persian, two to four pages, of what the Handbook says: where to
start, what lives where and why, what a project may rely on, how a core release is taken, how a
project reaches production, and what the trial and the documentation test measured. Delivered where
Q82.6 decides, with a link to each English page it summarises at the commit it summarises.

**Affected files (likely):** none in this repository (Q82.6); a note on the M82 epic links it.

**Sub-tasks:**

- [ ] The summary, from the final Handbook.
- [ ] A check that every link resolves at the commit it names.

**Acceptance Criteria (AC):**

1. Given the summary, then it covers the six parts of the Handbook and the two measurements, each
   with a link to the English page at a fixed commit.
2. Given the summary, then it introduces no rule the English Handbook does not state.
3. Given the repository, then no Persian file was added (`git diff --stat` of the milestone).

**Definition of Done (DoD):**

- [ ] All ACs verified; the owner has received it.
- [ ] No AI trace.

**Test notes:** None automatic; AC3 is a diff.

**Risks / edge cases:** The summary drifts from the Handbook at the next change; it names the commit
it summarises so a reader can tell.

---

## 🔔 Notifications sweep

- **To a person:** none. M82 adds no record a person owns and no state a person sees change.
- **To ops:** none new. A project's upgrade already tells the ops address
  (`system.upgrade_completed`, `system.upgrade_failed`); T82.6 changes the version it reports, not
  the event.
- **Deliberately none:** a project pipeline's failure (GitLab tells the pipeline's author), a core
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
6. **Not verified by running anything:** the eight findings were read, none was exercised; T82.1's
   four points (the fork's pipeline, the fork's image version, the equal-version upgrade, the
   project gate's time) are the ones that can change a task's size. Also not verified: that the
   GitLab instance's CE version offers the custom CI configuration path to a project (it is in the
   free tier's documentation, the instance was not checked); that a fork's GitLab project sees the
   `international` runner and the npm mirror; the hey-api version current on the mirror.
