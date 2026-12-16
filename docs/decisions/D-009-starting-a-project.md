# D-009 — Starting a project on the core

- **Status:** accepted. D82.1–D82.12 were approved by the owner with the M82 breakdown on 2026-10-14.
- **Author:** Quarkino Core maintainers
- **Date:** 2026-10-15
- **Issue:** #1423 · **Milestone:** M82, T82.1
- **Breakdown:** `docs/milestones/M82-starting-a-project.md` keeps the options, the sources and the
  task list. This document keeps the decisions, the evidence on the day work started, and the task
  that implements each.

## The question

A project is an incremental fork of the core that adds files and edits none of the core's (D80.6,
in [D-007](D-007-services-for-app-back-ends.md)). M80 wrote the guide and a reference module;
#1380 added the fork's own gate. What does a team still meet, between a core release tag and a
deployed instance that takes the next release, and what does the core owe it?

Evidence is marked **[measured]** (this repository at `b104cc762`, `main` after M81, #1380's
project gate, the webhooks and the `v2.0.0-rc.1` candidate), **[cited]** (a linked source), or
**[inference]**. The breakdown was written against `fb8751138` and `8f911d17b`, two branches not
yet merged, from reading; nothing in it had been run.

## Findings, re-measured

| #   | Finding                                                  | Evidence **[measured]**                                                                                                                                                                                                                                                                                                                                       | Still holds                               | Removed by    |
| --- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------- |
| 1   | A project's API document is the core's                   | the live document is served under `routePrefix: "/docs"` (`src/plugins/swagger.plugin.ts:513`, was `:460`); the committed one is written by `buildApp({ modules: "all" })` (`scripts/gen-endpoint-inventory.ts:149`) to `docs/endpoints/openapi.json` (`:50`); `spec:diff` reads that file by default (`scripts/spec-diff/run.ts`, `SPEC`) and takes `--file` | yes                                       | T82.3         |
| 2   | No typed client is generated or proved anywhere          | the only OpenAPI tool in `package.json` is `@readme/openapi-parser` (`package.json:144`), a validator                                                                                                                                                                                                                                                         | yes                                       | T82.4         |
| 3   | A fork's CI is the core's CI                             | `.gitlab-ci.yml` is a core file to `offence()` (`scripts/project/core-untouched.ts:45`); the suite is now two shards (`parallel: 2`, `:166`) running `scripts/gate/run.ts --ci --group …`, not four. What runs in a fork is below, from the rule evaluator                                                                                                    | yes, and wider than written: see below    | T82.7         |
| 4   | A project's build does not say which core it carries     | `ARG QUARKINO_VERSION=0.0.0-development` (`Dockerfile:58`); `planImage` returns `{ kind: "edge", version: "0.0.0-development" }` for a default branch (`scripts/release/image.ts:108`) and refuses any tag that is not `vX.Y.Z[-rc.N]`; `RELEASE` accepts no build metadata (`src/version.ts:73`)                                                             | yes                                       | T82.6         |
| 5   | A project cannot add a library                           | `package.json` and `package-lock.json` fall to `offence()`'s last line, "a core file" (`scripts/project/core-untouched.ts:59`); `SHARED_FILES` holds `RELEASED.lock` alone (`:36`)                                                                                                                                                                            | yes                                       | T82.5         |
| 6   | The guide names a release that does not exist            | step 1 now names `v2.0.0` (`docs/building-a-project.md:43`, `:71`, `:87`), which is the next release and is not tagged; step 16 still names `v1.2.0` (`:707`, `:709`). The tags are `v1.0.0-rc.1`, `v1.0.0-rc.2`, `v1.0.0`, `v1.0.1` and `v2.0.0-rc.1`                                                                                                        | narrower: step 16 only, and a tag to come | T82.2, T82.11 |
| 7   | What a project may rely on is said nowhere from its side | "The module API is experimental" (`docs/support-policy.md:32`); all 92 points of `docs/extension-points.json` are `experimental`; `kind: module` is the only marker of a change a module author follows (`docs/upgrade-notes/README.md:36`)                                                                                                                   | yes                                       | T82.10        |
| 8   | A fork inherits the core team's tooling unannounced      | `git ls-files .claude` 26 files, `git ls-files tools/project-mcp` 27                                                                                                                                                                                                                                                                                          | yes                                       | T82.9         |

Two facts the breakdown did not have:

- **`v2.0.0-rc.1` is not on `main`.** It was cut from `next` (`09b1fe5ff`, "Merge branch 'main' into
  'next'"), and `git merge-base --is-ancestor v2.0.0-rc.1 main` is false. A fork made from the
  candidate is built on `next`'s history, and its first rebase onto a later `main` commit is a
  rebase across the merge `next` carries. T82.8 meets it; T82.2's history check is written so that
  a fork built on either answers correctly.
- **The project gate's proof was red on `main`.** `npm run project:gate:prove` failed with eleven
  claims. Every cause was something M81 changed in the reference module or a guard, met only when
  the module is copied into a project's folder, and nobody had run the proof since: it is run by
  hand. Three rules hold a file under `src/` and not the same file under `test/fixtures/` (a
  type-checked lint, the audit-subject guard of #947, the `merge` decision a table pointing at a
  user owes); the proof copied the module's two test files to one path; two tests pinned the
  core's report list over every registered unit; and the core's error-key scan read a project's
  key, handed to `tooManyRequests`, as the core's. Filed as #1452 and #1453 and fixed before this
  measurement (`33f8ae7e8`, `632394a6d`, `bf9417c88`, `944c95c95`).

### What a fork's pipeline runs, left on `.gitlab-ci.yml`

The core's `workflow` and each job's `rules`, evaluated with the repository's own evaluator
(`test/helpers/gitlab-rules.ts`) for a fork named `scratch/fork`, default branch `main`, and none of
the core's CI variables set. A merge request's changed files were taken as a project's
(`src/projects/…`, `package.json`). **[measured]**

| Job                                                             | Fork merge request | Fork default branch | A core tag pushed to the fork |
| --------------------------------------------------------------- | ------------------ | ------------------- | ----------------------------- |
| `ci_images`                                                     | runs               | runs                | runs                          |
| `test_job` (the core's suite, two shards)                       | runs               | runs                | —                             |
| `release:hygiene`, `sbom`, `spec:release`                       | run                | —                   | —                             |
| `bundle_image`, `install_test`, `upgrade_test`, `rollback_test` | —                  | run                 | run                           |
| `bundle_image_release`                                          | —                  | runs                | runs                          |
| `build_and_push_job`                                            | —                  | runs                | runs                          |
| `sign_image`                                                    | —                  | —                   | runs                          |
| `deploy_stage`, `deploy_stage_tag`                              | —                  | —                   | —                             |
| `release`                                                       | —                  | manual              | —                             |

A branch push without a merge request creates no pipeline. The stage deploys need `STAGE_HOST`,
which a fork does not have, so they are absent rather than failing. The breakdown's finding was
narrower than the truth in one place: **a core tag pushed to a fork's remote builds, signs and
publishes the core's release image into the fork's registry** (`planImage` returns
`{ kind: "release", version: "2.0.0-rc.1" }` for it), and a fork carries every core tag. T82.6's
"a core tag in a fork's pipeline builds nothing" and T82.7's AC3 are what stop it. The manual
`release` job on a fork's default branch would number a release from the project's commits.

### The four points the breakdown had not run

**The image a fork's default branch builds [measured, by characterisation].** No image was built:
a lane runs no `docker` command. `planImage({ branch: "main", defaultBranch: "main" })` returns
`{ kind: "edge", version: "0.0.0-development" }`, the build passes that as `QUARKINO_VERSION`, and
`buildInfo` answers it as `version` to `GET /admin/system/info`. A project tag (`trial-v1`) is
refused by `planImage` ("not a release tag") and creates no pipeline in the core's workflow. So a
project's production instance is a development install to the upgrade (D-005 §7), as the breakdown
said. T82.8 observes it on a real image.

**An equal version with one more migration [measured].** `judgeUpgrade` compares versions only.
An installed `2.0.0` and a target `2.0.0` are "the same release", allowed by the **release** rule;
the migration the target has more is `pending`, which the policy is not asked about, and preflight
applies it. A database holding a migration the build does not have is allowed by the policy too:
the refusal comes from preflight's migrations check (`state.unknown`, `src/cli/preflight/run.ts`),
not from `judgeUpgrade`. A version with build metadata (`2.0.0+trial.7`) is no release today, so the
**development** rule decides, and a downgrade by core part (`2.1.0+trial.52` → `2.0.0+trial.60`) is
allowed when the history permits. `test/unit/preflight-policy.test.ts` holds all four. **T82.6's
scope stands**: a project build on the same core with new project migrations upgrades with no
change to the policy; what T82.6 adds is reading the core part, so the downgrade and the required
stops hold for a project.

**`project:gate`'s time [measured].** Seven and a half minutes on this machine; see _The project
gate's time_ below, with what `project:check` says to an edit of `package.json`.

## The project gate's time

Measured on 2026-10-15 **[measured]**, in the fork `npm run project:gate:prove -- --keep` built
from `bf9417c88` (this `main` plus the fixes of #1452 and #1453, and `944c95c95`'s test copied in
uncommitted, so that the suite was green): the reference module as `src/projects/trial/lookups/`,
its table, migration, lock and client, and its tests. Each step run alone, one after another, by
`npm run project:gate -- --base bf9417c88 --step <id>`, on the lane's machine: a 12th-generation
Intel Core i7-12700, 20 threads, 62 GB, the lane's own PostgreSQL and Redis. The cache was warm:
`node_modules` installed (linked from the checkout), the Prisma client generated, and every step had
already run once in that fork during the proof.

| Step                   |   Wall time |                                                                                        |
| ---------------------- | ----------: | -------------------------------------------------------------------------------------- |
| `project:check`        |       0.5 s |                                                                                        |
| `typecheck`            |      61.5 s | the four configurations                                                                |
| `lint`                 |      58.3 s |                                                                                        |
| `build`                |      16.4 s |                                                                                        |
| `licences:check`       |       0.5 s |                                                                                        |
| `deps:check`           |       3.8 s | `--project`                                                                            |
| `format:check`         |      49.0 s |                                                                                        |
| `gen:error-keys:check` |      16.4 s |                                                                                        |
| `db:check`             |       4.4 s |                                                                                        |
| `test`                 |     238.9 s | 401 files, 4 626 tests, `TEST_WORKERS=2`; 124.0 s with the checkout's own worker count |
| **Total**              | **449.7 s** | about seven and a half minutes                                                         |

The suite is half of it, and the three static steps that read the whole tree (`typecheck`, `lint`,
`format:check`) are most of the rest. On the CI runner, which this repository measures at about
three times slower than this machine, the gate is of the order of twenty to twenty-five minutes in
one job; T82.7 splits it by group, as the core's pipeline does, and measures it there (its AC10).
**[inference]** for the runner figure.

**What `project:check` says to an edit of `package.json` [measured].** In the same fork, a commit
adding `"left-pad": "1.3.0"` to `dependencies` by hand:

```
project:check: 1 change(s) outside the project's own files:

  package.json: a core file. Add files under src/projects/ (or ask the core for the seam).
```

exit 1. As the breakdown said: T82.5's scope stands.

## The client generator (T82.4)

**The version [measured, 2026-10-15].** `@hey-api/openapi-ts` 0.99.0, the `latest` dist-tag on the
npm registry, published 2026-06-22 and the newest of fourteen releases since 0.90.0 (2026-01-02);
MIT, Node `>=22.18.0`, TypeScript `>=5.5.3 || >=6.0.0` as a peer (this repository has 6.0.3). The
CI mirror answers nothing from the lane's machine, so the registry was
read through npmjs, which the mirror proxies. It is a dev dependency, pinned without a range
(`npm install -D -E`), because the gate runs it offline on every pipeline: `npx` would fetch at run
time, at a version nobody reviewed. It brings 23 packages, all MIT or ISC, none shipped.

**What it proved [measured].** The core's committed document (860 operations) generates 860 SDK
functions, one per `operationId`, and the client compiles under `strict` with the repository's
TypeScript. The M31 harness was run again in this form; no edit to the document was needed.

**What it does not prove [measured].** A response that names a schema that does not exist still
generates, and the client compiles: the generator reads past an unresolved reference. So the
command validates the document first, with the core's own rules, and names the reference.

**Its cost [measured].** `npm run gen:client:check`: 3.8 s wall on the lane's machine (validation,
generation, and 1.4 s of compile over 75 files and 72 888 lines). On the runner, about three times
slower, of the order of 11 s **[inference]**: inside the 60 s the breakdown allowed, so it runs in
the core gate's generators group, and nothing moves to the release pipeline. T82.7 measures it on
the runner.

## The decisions

| #      | Decision                                                                                                                     | Implemented by       |
| ------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| D82.1  | M82 plans on the incremental fork and builds nothing of M77; what it adds is what M77 would take over unchanged              | (all)                |
| D82.2  | A project describes itself in one versioned file, `projects/project.json`: `name`, `core`, `modules`, `dependencies`         | T82.2                |
| D82.3  | A project's API document is the whole document of the instance it deploys, committed at `docs/projects/openapi.json`         | T82.3                |
| D82.4  | The typed client is `@hey-api/openapi-ts`, pinned exactly, generated and not committed; the core proves its own document too | T82.4                |
| D82.5  | A fork's CI comes from a template the core ships, included by a file of the project's                                        | T82.7                |
| D82.6  | A project's build is `X.Y.Z+<name>.<n>`; the upgrade policy reads the core part; the image tag writes `_` for `+`            | T82.6                |
| D82.7  | A project's npm dependency is declared in `projects/project.json` and applied by `project:deps`                              | T82.5                |
| D82.8  | The Handbook is a folder of short pages by question, `docs/handbook/`, linking to the canonical page                         | T82.9–T82.12, T82.14 |
| D82.9  | The end-to-end trial is throwaway and neutral (`trial`), in a scratch project, from a candidate until 2.0.0 is cut           | T82.8                |
| D82.10 | The documentation test is a friction log by an agent that does not know the core, never coached                              | T82.13, T82.14       |
| D82.11 | #1380's slices 1 and 4 are M82's (T82.3, T82.7); slices 2 and 3 stay on #1380, named by the Handbook                         | T82.3, T82.7         |
| D82.12 | M78's T78.1, T78.2 and T78.5 are done in their fork form by T82.8; T78.3 and T78.4 are not taken                             | T82.8                |

The reasons, the options rejected and the owner's answers to Q82.1–Q82.7 are in the breakdown and
are not restated. Where a candidate is accepted for "a core tag", it is `v2.0.0-rc.1` (Q82.7).

**A correction for the Handbook (T82.9).** D80.6 says a project's code is in `projects/<name>/`;
the code says `src/projects/<name>/` for modules and keeps `projects/` for a project's other files
(`PROJECT_FOLDERS`, `scripts/project/core-untouched.ts:29`). The code is right: a module is
TypeScript the build compiles, and `projects/` is outside `src/`. `projects/project.json` (D82.2)
lives in the second.

## The sources, re-read

Re-read on 2026-10-15 **[cited]**. Two were in the breakdown from a search's summary only; both
were opened, and one claim is withdrawn.

- **glitch-soc**, the Mastodon fork, which the breakdown had from a search's summary. Its
  `config/mastodon.yml` sets `version.metadata` to `glitch`, joined with any
  `MASTODON_VERSION_METADATA` by a dot
  (<https://github.com/glitch-soc/mastodon/blob/main/config/mastodon.yml>), and
  `lib/mastodon/version.rb` appends the metadata as SemVer build metadata. So its builds read
  `4.x.y+glitch`: the precedent for D82.6 holds. **Withdrawn:** that its upstream merge commits list
  each conflicted file and how it was resolved. No merge commit was opened, so the claim is not
  relied on. The argument it supported (a fork that edits no upstream file has only its dependency
  files left to conflict) stands on D80.6 alone.
- **Friction logs**, which the breakdown had from a search's summary. The VMware Open Source blog
  calls a friction log "a play-by-play account of a user's experience with a new tool", each step
  rated, and cites _Docs for Developers_ for comparing the expected behaviour with the observed;
  it says new hires make good loggers because they lack "the curse of knowledge"
  (<https://blogs.vmware.com/opensource/2022/05/03/building-better-documentation-practices-for-developers-part-2/>).
  Resend has each new hire write one in their first days, unscripted, and present it
  (<https://resend.com/blog/how-we-use-friction-logs-to-improve-the-product>). The VMware page
  quotes a Stripe engineer on new contributors fixing docs; it does not describe Stripe's
  onboarding, so "used for onboarding at Stripe" is narrowed to Resend. D82.10 stands.
- **SemVer 2.0.0 §10** (<https://semver.org/spec/v2.0.0.html>): build identifiers are
  `[0-9A-Za-z-]`, and "Build metadata MUST be ignored when determining version precedence." T82.6
  AC8 is that alphabet.
- **Helm**, recalled in the breakdown. The registries page says only that the tag "is inferred from
  the chart's semantic version" (<https://helm.sh/docs/topics/registries/>); the rule is in Helm
  3.8.0's release notes: "OCI registries don't support `+` as a tag character", so "Helm translates
  the `+` to `_` when stored as a tag" (<https://github.com/helm/helm/releases/tag/v3.8.0>). D82.6's
  `_` stands, on that source.
- **GitLab, _CI/CD pipeline settings_** (<https://docs.gitlab.com/ci/pipelines/settings/>): the
  custom configuration file takes a path relative to the root, a file in another project after `@`,
  or a URL ending in `.yml`. The page is marked "Tier: Free, Premium, Ultimate" and "GitLab
  Self-Managed"; the section carries no narrower tier. Whether this instance offers it is checked on
  the scratch project in T82.7.
- **GitLab, _CI/CD job token_** (<https://docs.gitlab.com/ci/jobs/ci_job_token/>): "the allowlist
  of any project only includes itself", and the token "can authenticate only with the container
  registry associated with the job's project". D82.5's reasons against `include: project` stand.
- **Backstage, _Keeping Backstage Updated_**
  (<https://backstage.io/docs/getting-started/keeping-backstage-updated/>): `backstage.json` records
  the installed version; the adopter's own packages "won't automatically get these template
  updates". As quoted.
- **Hey API, _Get started_** (<https://heyapi.dev/openapi-ts/get-started>): "This package is in
  initial development" and "Please pin an exact version so you can safely upgrade when you're
  ready"; it installs with `-D -E`. As quoted. The version is chosen in T82.4.
- **Diátaxis, _Start here_** (<https://diataxis.fr/start-here/>): "A tutorial is a lesson"; a how-to
  "addresses a real-world goal or problem"; reference "contain[s] the technical description";
  explanation "provide[s] context and background". As quoted.
