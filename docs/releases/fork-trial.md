# The fork trial: from a core tag to a deployed instance, and one update

A throwaway project, `trial`, built on the core as an incremental fork (D80.6), taken from a core
release tag to a green pipeline of its own, an image, an install with the compose bundle, and one
core update with an in-place upgrade. Every step timed; every snag fixed in the core, or filed
(M82 T82.8, #1430; D82.9). It is the fork form of M78's T78.1, T78.2 and T78.5 (D82.12).

Every number on this page is measured: a line of the trial's timing log, a pipeline's job, or a
command's own output. The trial's repository is a scratch project on the company's GitLab
(GitLab project 710, private), which is archived when M82 closes; nothing of the trial's code is in
this repository.

**Where:** the lane's machine (12th-generation Intel Core i7-12700, 20 threads, 62 GB, Docker 28,
Compose 5.5.1) for everything local; the shared CI runner (#77, tag `international`) for the
pipelines; this machine's Docker, under a compose project of its own, as the throwaway host
(Q82.4).

## The brief

A memo service, invented for the trial. A signed-in person writes a short memo and pays its price
from their wallet; they list their own memos, newest first; an operator holding a capability lists
everyone's in the panel, reached by a navigation entry; the price is a setting an operator changes;
each memo has a URL slug made by a small library the project adds (`slugify`, MIT).

| Need                                                       | Rung of the ladder (D-002)                                                                            | Core seam missing                                                                                        |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| a table of the project's (`memos_entries`)                 | the project's own schema folder and migration (`db:migration --module`)                               | a foreign key to `users.id`: #1455, filed before the code, in rc.3; the trial kept `user_id` with no key |
| `POST /me/memos`, `GET /me/memos`                          | a route group of the module (`scope: "me"`)                                                           | none                                                                                                     |
| `GET /admin/memos` behind a capability, a navigation entry | contributions (`capabilities`, `navItems`)                                                            | none                                                                                                     |
| a price an operator sets                                   | reference data (`referenceData`, two settings)                                                        | none                                                                                                     |
| one charge to the wallet                                   | the wallet's public contract (`walletApi.charge`) and a ledger kind (a strategy in the wallet's slot) | none                                                                                                     |
| a refusal in two languages                                 | a catalogue per locale, the module's error keys                                                       | none                                                                                                     |
| a unique slug per writer                                   | a unique index; the answer on collision                                                               | the guard's answer lived in a core test: #1458, fixed                                                    |
| an npm dependency of its own                               | `dependencies` in `projects/project.json`, written by `project:deps`                                  | none on rc.2 (T82.5); refused on rc.1                                                                    |

## Step 1 — a fork of `v2.0.0-rc.1`, with that release's own tooling

`v2.0.0-rc.1` (`09b1fe5ff`) is the first signed release and carries none of M82: no
`projects/project.json`, no project document, no `project:deps`, no CI template. Step 1 measures
what a team forking the signed release met on the day.

| Command (2026-10-15, UTC)                                      |    Time | Result                                                                                                          |
| -------------------------------------------------------------- | ------: | --------------------------------------------------------------------------------------------------------------- |
| `git clone` (the core, over SSH)                               |   7.2 s |                                                                                                                 |
| `git checkout -b main v2.0.0-rc.1`, as the guide wrote it      |   0.0 s | **refused**: the clone has a `main` (#1456)                                                                     |
| `npm ci` (npm cache warm)                                      |   4.3 s |                                                                                                                 |
| `npm run bootstrap:secrets`                                    |   0.3 s |                                                                                                                 |
| `docker compose up -d`, as written                             |   1.0 s | **refused**: port 6385 taken by another stack; the ports were fixed in a core file (#1456)                      |
| the same with an override of the ports                         |   6.3 s |                                                                                                                 |
| `npm run prisma:deploy`                                        |   1.7 s |                                                                                                                 |
| `npm run prisma:seed`                                          |   0.3 s | **failed**: no generated client; the guide's first run had no `prisma:generate` (#1456)                         |
| `npm run prisma:generate`, then `prisma:seed`                  |  11.7 s |                                                                                                                 |
| `db:migration -- create_entries --module memos` (first)        |   1.6 s | refused, rightly: the table names a person and declared no merge decision; the message says so                  |
| the same, with `merge: "moves"`                                |   4.1 s |                                                                                                                 |
| `db:lock`, `prisma:deploy`, `prisma:generate`                  |   4.6 s |                                                                                                                 |
| `gen:error-keys`                                               |  17.9 s |                                                                                                                 |
| the module's 8 tests                                           |  10.8 s |                                                                                                                 |
| `project:check -- --base v2.0.0-rc.1`                          |   0.2 s | passed: 22 files, none the core's                                                                               |
| `npm install --save-exact slugify@1.6.6`, then `project:check` |   1.4 s | **refused**: `package.json: a core file` (T82.5 is what removes it)                                             |
| `project:gate -- --base v2.0.0-rc.1`                           | 372.2 s | every step green but the suite: 398 of 400 files; `key-collision-answers` and `conditional-deletes` red (#1458) |

From the clone to the module committed with `project:check` green: **6 min 51 s** of wall time,
with the module written by an agent from the guide and the reference module. The trial's bare
`delete` was rewritten to `deleteIfPresent`, which the guard recommends; the unique slug could not
be answered on rc.1 at all.

## Before the release: the CI template, dry, on the runner

T82.7's template had never run on a GitLab runner when `v2.0.0-rc.2` was cut from it. One dry
pipeline proved it first: the trial's module and the starter file on the commit that became rc.2's
CI (`cd12b127b`), pushed to project 710's `main`, the project's CI path set to
`projects/ci/gitlab-ci.yml`.

| What                                               | Measured                                                                                                                      |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| GitLab's lint of the template, before any pipeline | **refused**: a job named `image` is a global keyword; renamed `project_image`, with a test naming every keyword (`7d85ec4e3`) |
| the local `project:gate` on the dry branch         | 313.4 s, typecheck, lint and build red: the slug library's default import (below)                                             |
| the three, once the import was fixed               | 66.2 s, 61.7 s and 18.2 s, green                                                                                              |
| pipeline 8763 (project 710, `main`)                | **green**; 36 min of wall time, 3 560 s of runner time                                                                        |

Its jobs: `ci_images` 159 s, `check` 160 s, `gate:static` 1 375 s, `gate:database` 227 s,
`gate:suite` 922 s (407 files), `contract` 183 s (373 SDK functions), `project_image` 534 s. The
CI image `ci-docker` is 102 MB, the trial's image `trial-edge` 599 MB.

`check` at 160 s was over the template's own target (a core-file edit refused in under two
minutes): `project:check` loaded every module twice, once to check `modules` before it had read a
single changed file. Fixed in the core before rc.2 (`81b80c685`): the diff is read and refused
first, and the modules are loaded only when there is nothing to refuse.

## Step 2 — the core update by rebase, `v2.0.0-rc.1` → `v2.0.0-rc.2`

`v2.0.0-rc.2` (`7dc3eddf3`, 2026-10-15) carries M82 and the fixes of step 1. The trial's branch,
three commits on rc.1, moved onto it with the guide's section 16.

| Command (2026-10-15, UTC)                                                             |    Time | Result                                                                            |
| ------------------------------------------------------------------------------------- | ------: | --------------------------------------------------------------------------------- |
| `git fetch core --tags`                                                               |   1.2 s |                                                                                   |
| `git rebase --onto v2.0.0-rc.2 v2.0.0-rc.1 main`                                      |   0.1 s | stopped: a conflict in `prisma/migrations/RELEASED.lock`, the one the guide names |
| the guide's answer: the core's lock, `npm ci`, `prisma generate`, `db:lock`, continue |  11.2 s | the rebase finished; no other file conflicted                                     |
| `project:deps` (the slug library, declared in `projects/project.json`)                |  18.1 s | `package.json` and the lockfile: the release's plus one entry                     |
| `project:openapi`                                                                     |   5.7 s | `docs/projects/openapi.json`, 373 operations                                      |
| the module's tests                                                                    |  16.4 s | 8 passed                                                                          |
| `project:check`                                                                       |   2.7 s | passed, against `core` from `projects/project.json`                               |
| `git push -f` to project 710's `main`                                                 |   2.7 s | **refused**: `main` is protected, and a rebase rewrites the branch (below)        |
| `project:gate`                                                                        | 449.3 s | 12 of 12 steps green                                                              |
| push to a new default branch, `trial-main`                                            |   2.8 s |                                                                                   |
| pipeline 8777 (project 710, `trial-main`)                                             | 1 809 s | **green**                                                                         |

From the rebase's start to a branch the pipeline could take: **10 min 26 s**, of which the local
gate was 7 min 29 s. From the rebase's start to the running instance below: **45 min 6 s**.

Pipeline 8777's jobs: `ci_images` 45 s, `check` 144 s, `gate:static` 1 184 s, `gate:database`
236 s, `gate:suite` 966 s, `contract` 222 s, `project_image` 482 s; 3 279 s of runner time. The
image is `2.0.0-rc.2+trial.5`, tagged `2.0.0-rc.2_trial.5`, `trial-edge` and `cache` (T82.6).

## The install, on a fresh host

This machine's Docker under a compose project of its own (`qc-trial-host`), with the bundle of
`deploy/compose/`, the image pinned by digest, the trial's modules named
(`QUARKINO_MODULES=wallet,memos`).

| Command (2026-10-15, UTC)                |   Time | Result                                                                           |
| ---------------------------------------- | -----: | -------------------------------------------------------------------------------- |
| `docker compose pull`                    | 64.4 s |                                                                                  |
| `docker compose run --rm secrets`        |  5.5 s | every secret generated on the host, none typed or copied (AC8)                   |
| `docker compose run --rm install --json` | 11.8 s | migrated, reference data synced (the trial's settings included), the first owner |
| `docker compose up -d --wait`            |  8.6 s |                                                                                  |
| `GET /health/ready`                      |  0.0 s | ok                                                                               |

Then, through the API (AC3):

- The owner signed in (`POST /admin/auth/login`), and the first sign-in required the password
  change (`PATCH /admin/auth/me`) before anything else answered.
- `/admin/system/info` answered version `2.0.0-rc.2+trial.5`, core `2.0.0-rc.2`, build `trial.5`.
- `GET /admin/memos` answered 200 to the owner and 403 to an operator whose role holds only
  `audit:read`; the navigation offered the memos screen to the owner only.
- A person's memo, "Before the update", written through `POST /me/memos` and charged its price of
  100 from the person's wallet: the record step 3 must find again (AC4).

## Step 3 — an in-place upgrade to the next candidate

`v2.0.0-rc.3` is rc.2 with #1455 (a project's declared foreign key to a kernel column), the
Handbook, and documentation. The trial's branch carried the second project migration (a `pinned`
column with a constant default, written before the tag) and took #1455 as its first user: the
writer's key to `users.id`, on a table the instance already holds rows in. Following
[taking a core release](../handbook/taking-a-core-release.md), in its order:

| Command (2026-11-07, UTC)                                             |    Time | Result                                                                                       |
| --------------------------------------------------------------------- | ------: | -------------------------------------------------------------------------------------------- |
| `git fetch core --tags`                                               |   3.5 s |                                                                                              |
| `git rebase --onto v2.0.0-rc.3 v2.0.0-rc.2`                           |   0.2 s | four commits, **no conflict**: rc.3 adds no core migration, so `RELEASED.lock` merged clean  |
| `npm ci`                                                              |  15.3 s |                                                                                              |
| `core` moved to `v2.0.0-rc.3` in `projects/project.json`              |         |                                                                                              |
| `db:migration -- user_key --module memos`, twice                      |         | two **empty** migrations: the key changes nothing in `prisma/schema/` (a gap, below)         |
| the key `NOT VALID` in the first, `VALIDATE CONSTRAINT` in the second |         | declared under `foreignKeys` in `projects/project.json`, `ON DELETE CASCADE`                 |
| `db:lock`, `prisma:deploy`, `prisma:generate`                         |   4.5 s |                                                                                              |
| `db:check -- --base v2.0.0-rc.3`                                      |   4.1 s | passed; with the declared `onDelete` changed to `SET NULL`, **refused** at invariant 10      |
| the module's tests                                                    |  10.1 s | 9 passed                                                                                     |
| `project:openapi`                                                     |   4.8 s | the document changed only where rc.3 changed it: `info.version` 2.0.0 and its description    |
| `project:check`                                                       |   1.7 s | passed, 29 changed files, none of them the core's                                            |
| `project:gate`                                                        | 340.6 s | 12 of 12 steps green, 4 761 tests                                                            |
| push to `trial-main`                                                  |   4.0 s | pipeline 9153: **`check` failed**, the clone had no tag `v2.0.0-rc.3` (below)                |
| `git push origin v2.0.0-rc.3`                                         |   2.1 s | the check's fix; it also started **Auto DevOps** on the tag (pipeline 9154, canceled; below) |
| pipeline 9155 (project 710, `trial-main`)                             | 2 522 s | **green** after one retry: `gate:suite` first met `No space left on device` on the runner    |

From the rebase's start to a branch the pipeline could take: **7 min 44 s**, of which the local
gate was 5 min 41 s. Pipeline 9155's jobs: `ci_images` 27 s, `check` 210 s, `gate:static` 992 s,
`gate:database` 324 s, `gate:suite` 299 s to the disk error and 718 s on the retry, `contract`
298 s, `project_image` 601 s. The image is `2.0.0-rc.3+trial.8`, tagged `2.0.0-rc.3_trial.8`,
`trial-edge` and `cache`.

Then on the instance of step 2, with the bundle of rc.3 (the same file as rc.2's), as
[step 7](../handbook/taking-a-core-release.md#7-upgrading-each-instance) gives it:

| Command                                              |    Time | Result                                                                                                                       |
| ---------------------------------------------------- | ------: | ---------------------------------------------------------------------------------------------------------------------------- |
| `docker compose run --rm backup`                     |   1.1 s | the archive's path                                                                                                           |
| `QUARKINO_IMAGE` set to the new image, by digest     |         |                                                                                                                              |
| `docker compose pull`                                | 102.1 s |                                                                                                                              |
| `docker compose run --rm upgrade --backup-file <it>` |   8.6 s | preflight passed; **3 project migrations** applied (`add_pinned`, `user_key`, `validate_user_key`); reference data unchanged |
| `docker compose up -d --wait`                        |   8.2 s |                                                                                                                              |
| `GET /health/ready`                                  |   0.0 s | ok                                                                                                                           |

Read back through the API and the database (AC4):

- `/admin/system/info`: version `2.0.0-rc.3+trial.8`, core `2.0.0-rc.3`, build `trial.8`; before
  the upgrade it answered `2.0.0-rc.2+trial.5`.
- `GET /admin/memos`: the memo "Before the update", the same id, writer, price of 100 and time,
  now with `pinned: false`, the column's default for a row written before it.
- `pg_constraint`: `memos_entries_user_id_fkey`, validated, `ON DELETE CASCADE`.

Not exercised, and why: a project migration dated before a migration of the release it is rebased
onto. rc.3 adds no core migration, so the case does not arise here. A later core release that
carries a migration is where it shows (#1249).

## Snags, and where each one went

| Snag                                                                                                                   | Met in | Where it went                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------- |
| the guide's `git checkout -b main`; no `prisma:generate` before the seed; fixed ports; `.env.example` on 5432 and 6379 | step 1 | fixed with a test: #1456 (`dc3951dc1`)                                                        |
| the unique-slug and bare-delete guards kept their answers in core-only lists                                           | step 1 | fixed with a test: #1458 (`8e96c372c`); a project answers in `test/projects/guard-entries.ts` |
| the Extension request template named labels that do not exist                                                          | step 1 | fixed with a test: #1457 (`76a70afc9`)                                                        |
| a project's table cannot hold a foreign key to `users.id`                                                              | brief  | filed before the code: #1455, a declared key in `projects/project.json`, in rc.3              |
| an npm dependency was a core-file change                                                                               | step 1 | already T82.5's, in rc.2: `project:deps`                                                      |
| a job named `image` broke the whole template                                                                           | dry    | fixed with a test before rc.2 (`7d85ec4e3`)                                                   |
| `check` loaded the modules twice, 160 s on the runner                                                                  | dry    | fixed with a test before rc.2 (`81b80c685`)                                                   |
| two new tests that spawned a command timed out on the runner                                                           | MR     | fixed (`d40f3ec2c`), and the rule below                                                       |
| a CommonJS package's default import is the module object under `NodeNext`                                              | dry    | the guide, section 1 (`05976817a`)                                                            |
| the `wallet` feature is off on a new instance; a charge runs, but nobody can fill a wallet                             | step 2 | the guide, section 10, held by its test (`05976817a`)                                         |
| nothing reads `projects/project.json` at run time; the instance's modules are `QUARKINO_MODULES`'s                     | step 2 | the guide, section 15, held by its test (`05976817a`)                                         |
| a person signs in only with a code by mail; without a relay, a `me` route is tried by impersonation                    | step 2 | the guide, section 15 (`05976817a`)                                                           |
| a protected default branch refuses the push a rebase needs                                                             | step 2 | for T82.11 (#1433), which writes the procedure: rebase with a branch that allows it, or merge |
| a key to `users.id` on a table with rows: `db:migration` writes an empty migration, and the guide did not say so       | step 3 | the guide, section 3                                                                          |
| the pipeline fetches the core tag from the project's repository, and neither Handbook page said to push it             | step 3 | both pages, and troubleshooting                                                               |
| pushing the core tag runs Auto DevOps on it: the tag has no `projects/ci/gitlab-ci.yml`                                | step 3 | the settings table turns it off; the tag is pushed with `ci.skip`; the template's header      |
| the runner's disk filled during `gate:suite` (`No space left on device`)                                               | step 3 | retried green; the runner's disk is the owner's (below)                                       |

The protected branch is the one decision a team makes before its first core update: section 16
offers a rebase or a merge, and on GitLab's defaults only the merge can reach a protected default
branch. The trial moved its default branch to `trial-main`, unprotected, and left `main` as the
record of the dry run.

## What the runner taught

**A unit test spawns no command that loads the module registry.** The runner loads a cold `tsx`
module graph far slower than a laptop: two tests that ran `project:gate` and `project:check` as
child processes took 28.7 s and more than 30 s there, and timed the merge request's pipeline out.
The fix tests the decision as a function (`gateChecksModules`) and keeps a single spawned case whose
refusal comes before any module loads (about 1 s on the runner). A test that must spawn the CLI
belongs in the gate's own runs, not in the unit suite.

**A measured candidate, not done: split `gate:static`.** It is the longest job (1 375 s dry,
1 184 s in step 2) and on the pipeline's longest path: `check`, `gate:static`, `project_image`
add up to pipeline 8777's 1 809 s. Inside it, typecheck and lint took about 6 minutes each and the
format check 4.5 minutes in the dry pipeline's log. Split into jobs that run beside each other, the
path would be bounded by `gate:suite` (966 s) instead, for a repeated `npm ci` and
`prisma generate` in each new job. The coordinator's decision: not now.

**Runner disk** (the report's "runner time and disk"): step 3's `gate:suite` met `No space left on
device` while three other jobs of the same pipeline ran beside it, and passed on a retry once they
had finished. The runner's free space is waiting on the owner.

## What the next project should do differently

- Decide, before the first core update, whether the default branch takes a rebase (and so allows
  a force-push) or a merge.
- Declare a dependency with `project:deps` from the first day, and read a CommonJS package's main
  file before importing it by default.
- Write the instance's `QUARKINO_MODULES` from `projects/project.json`'s `modules`, and the
  features its modules need (the wallet's) into the project's install notes.
- Give the instance a mail relay before anyone tries a person's route.
- Push the core tag the project is on to its own repository, and turn Auto DevOps off, before the
  first pipeline.
