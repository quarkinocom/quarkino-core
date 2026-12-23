# The gate of a project built as a fork

A project is a fork that adds files and edits none of the core's (D80.6,
[`building-a-project.md`](building-a-project.md)). `npm run gate` is the core's gate: it holds this
repository to the first-party composition, and a fork with one module registered cannot pass it.
This page is what a fork runs instead, what it leaves out and why, and the measurement the list
was written from (#1380).

```bash
npm run project:gate                    # against `core` in projects/project.json
npm run project:gate -- --list          # what runs, what is left out, and why
npm run project:gate -- --step lint
npm run project:gate -- --group static  # one group: what one job of a fork's pipeline runs
npm run project:gate -- --base v2.0.0   # against another release; the flag wins over the file
```

The base is the core release the project is built on, written once as `core` in
`projects/project.json` (D82.2). The gate refuses a `core` that is not in the branch's history,
naming the fix, and one the clone does not have, saying to fetch it.

It answers two questions: **the project edited no core file**, and **the project's own code keeps
the rules the core's code keeps**. A green run says so in its last line, with the number of steps
and test files of the core's it did not run, so it is never read as the core's gate.

## What it runs

Defined once, in [`scripts/project/gate.ts`](../scripts/project/gate.ts), as the core's gate is in
`scripts/gate/definition.ts`.

| Step                    | Command                                  | What it holds                                                                                                                                               |
| ----------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project:check`         | `npm run project:check -- --base <tag>`  | no file outside the project's own folders is changed since the release                                                                                      |
| `typecheck`             | as the core runs it                      | the four configurations                                                                                                                                     |
| `lint`                  | as the core runs it                      | no warning                                                                                                                                                  |
| `build`                 | as the core runs it                      | the emit                                                                                                                                                    |
| `licences:check`        | as the core runs it                      | no copyleft licence among the dependencies an instance ships                                                                                                |
| `deps:check`            | `npm run deps:check -- --project`        | a file under `src/projects/` imports of another module only its `public/` folder, and reads no table of another module's                                    |
| `format:check`          | as the core runs it                      | Prettier                                                                                                                                                    |
| `gen:error-keys:check`  | as the core runs it                      | the project's list of error keys is current, each key has a message, the definition hands the list over                                                     |
| `project:openapi:check` | `npm run project:openapi:check`          | the project's own API document, `docs/projects/openapi.json`, is the instance's as `projects/project.json` composes it, and keeps the core's document rules |
| `project:client`        | `npm run project:client`                 | a typed client generates from the project's document and compiles under `strict` (`@hey-api/openapi-ts`, pinned); `-- --out <dir>` keeps it for a front end |
| `db:check`              | `npm run db:check -- --base <tag>`       | the project's migrations apply to an empty database and keep `docs/migrations.md`                                                                           |
| `test`                  | `npx vitest run <folders> --exclude <…>` | the core's guards in `test/unit`, `test/contract` and `test/endpoint/_meta`, and the project's tests in `src/projects` and `test/projects`                  |

The guards in those three folders build the app with every registered module, so they see a
project's routes, schemas and registry entries as they see the core's: input bounds, declared
statuses, closed schemas, list pagination, permissions, rate-limit tiers, key collisions. The
core's endpoint and integration suites (`test/endpoint/<area>`, `test/integration`) are not run.
They test the core's behaviour, and the first step shows the core unchanged.

Each step is in one **group**, the job of a fork's pipeline that runs it (`PROJECT_GROUPS`; the
column after the step in `--list`): `check` (`project:check`, alone and first), `static` (the steps
that read the tree, and `project:openapi:check`, which boots the app and opens Redis but no
database), `database` (`db:check`, with Postgres), `suite` (`test`, with Postgres and Redis) and
`contract` (`project:client`, whose output the pipeline keeps). Whatever follows a bare `--` goes to
the group's last step: `npm run project:gate -- --group contract -- --out client`.

## A fork's pipeline

A project's GitLab project reads its pipeline from `projects/ci/gitlab-ci.yml`, a copy of
[`ci/project-starter.gitlab-ci.yml`](../ci/project-starter.gitlab-ci.yml): the runner's tag and
the npm mirror, and an `include: local` of [`ci/project.gitlab-ci.yml`](../ci/project.gitlab-ci.yml),
the core's template (T82.7, D82.5). The template is a core file, so it moves with each rebase onto a
core release and always matches the core the fork carries; the core's own `.gitlab-ci.yml` is left
unedited and unused.

| Job                                          | Merge request | Default branch | `<name>-v…` tag | What it runs                                                                                                      |
| -------------------------------------------- | ------------- | -------------- | --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `check`                                      | yes           | yes            | yes             | `project:gate --group check`, with the whole history and `core`'s tag fetched; every other job waits for it       |
| `gate:static`, `gate:database`, `gate:suite` | yes           | yes            | —               | `project:gate --group <group>`, with the services the core's test job uses                                        |
| `contract`                                   | yes           | yes            | —               | on a merge request, `spec:diff` on `docs/projects/openapi.json` with the core's two labels; then the typed client |
| `ci_images`                                  | —             | yes            | yes             | the Docker-driving CI image, into the fork's own registry (`scripts/ci/images.sh docker`)                         |
| `image`                                      | —             | yes            | yes             | the project's image, `<core>+<name>.<pipeline IID>`, tagged `<core>_<name>.<n>` and `<name>-edge` (D82.6)         |
| `deploy`                                     | —             | manual         | —               | the compose bundle's backup and upgrade over SSH, pinning the digest; absent until `PROJECT_DEPLOY_HOST` is set   |

A core tag pushed to the fork's remote creates no pipeline, and a branch with no merge request none
either. Nothing in the template names the core's GitLab project, its registry or its variables:
a job token reaches its own project only, unless the core allow-lists every fork.
[`test/unit/release/project-ci-template.test.ts`](../test/unit/release/project-ci-template.test.ts)
evaluates the rules for each kind of ref with the evaluator the core's pipeline is held by, and holds
every group run by one job and every command to a script or file the core has.

## What it leaves out

Nothing is left out in silence. Every step of the core's gate has a decision in `CORE_STEPS`, and
every test file of the core's that a fork cannot pass is an entry in `LEFT_OUT_TESTS` with what it
pins. `npm run project:gate -- --list` prints both lists.
[`test/unit/project-gate.test.ts`](../test/unit/project-gate.test.ts) fails when a step of the
core's gate has no decision, when a decision names a step the gate no longer has, and when an entry
names a file that is gone or that no longer says what the entry says it holds.

**Steps** (twelve of the core's twenty-two):

| Core step                                                               | Why a fork does not run it                                                                                                                        |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `neutrality:check`                                                      | it holds the core free of every client's name; a project is a client's                                                                            |
| `gen:inventory:check`, `gen:bundles:check`                              | the endpoint inventory, the committed API document and the core's work bundles are core files a fork cannot regenerate                            |
| `gen:collection:check`                                                  | it reads the committed API document; in a fork it passes and says nothing of the project's routes                                                 |
| `gen:client:check`                                                      | it generates a client from the core's committed document; the project's own is `project:client`                                                   |
| `gen:modules:check`, `gen:extension-points:check`, `gen:realtime:check` | `docs/modules.md`, `docs/extension-points.md` and `docs/realtime-kinds.md` list every registered module, contribution and first-party stream kind |
| `gen:index:check`, `gen:data-contract:check`                            | the core's issue index, and a page read from the kernel's schema, which `project:check` shows unchanged                                           |
| `gen:admin-panel:check`                                                 | the admin panel's index of the core's own operations, read from the core's committed document                                                     |
| `journeys:check`                                                        | the user journeys tell the core's own operations, read from the core's committed document                                                         |

**Run on a merge request, on the project's document** (one of the core's steps): `spec:diff`.
`npm run spec:diff -- --file docs/projects/openapi.json --base $CI_MERGE_REQUEST_DIFF_BASE_SHA`
compares the project's document at the merge request's base with the branch's, and fails on a
breaking change unless the merge request is labelled `breaking-change` (or
`gate-override::spec-diff`, for a defect of the tool), as the core's does. It needs the merge
request's base, so the project's pipeline runs it (T82.7) and a local `project:gate` does not; a
core release that changes what the project's clients see shows here too, because the document is
the whole instance's.

**Test files** (eighteen: fourteen pins and four team files), the first fourteen each **a pin**: it states what the first-party composition is (the
routes per prefix, the tuple of capabilities, the list of catalogues, the four recipes, the number of reports, what
`QUARKINO_MODULES` resolves to). A fork changes each by existing. They stay the core's.

The list has a third kind, **a team file** (`kind: "team"`, #1460): a test that reads the core
team's own working files (`.claude/`, `.mcp.json`, `tools/`, `docs/milestones/`, `docs/mr/`,
`docs/ISSUES.md`: `TEAM_PATHS` in `scripts/project/gate.ts`), which a project's checkout does not
have and need not. It fails there for what the checkout lacks, not for anything the project did,
and it is green in the core and in a fork that still carries the files. Where only a case or two
of a file read them, the cases are moved into a file of their own and that file is the entry, so
the rest still runs in a project: `gate-definition-team-docs.test.ts` and
`handbook-team-paths.test.ts` are such halves. Whole files are listed only where the whole file
is about team files (`versions-adr`, `milestone-tracker-parity`). The core's `npm run gate` runs
all four.

The list has a second kind, **a guard**: a general rule a project should be held to and cannot be
yet. None is on it today. Eight were, and each now sees a project:

The five guards over the data registries (`model-slots`, `scoped-tables`, `personal-data`,
`retention-policy`, `currency-uses`) were on the list, and are not: the registries a test composes
are every registered unit's (`registeredComposition()` in `src/modules/first-party-units.ts`), so a
project's table is held to be declared, classified and, where it holds an amount in a currency,
checked by its unit, as a first-party table is. The lists those files compare with are the core's,
and each says so. `message-catalog` left with them: it compares the keys `src/` names with the
catalogues of the composition the test installs, which is every registered unit's, so a project's
key is held to the project's catalogue.

`history-writes`, `granted-capabilities`, `key-collision-answers`, `conditional-deletes` and `authored-url-fields` keep a
list of decisions inside the test: the files that write a history-tracked model and record it, the
ones that do not and why, the strings a test puts where a capability goes that are not grants, what
a write answers when it supplies a unique key somebody already holds, the single-row deletes
that must throw on a vanished row, and the `String` columns named like a location with what
validates each (#1461). The last two were met by the fork trial (T82.8): a project's
table with a unique `slug` could not pass the project gate without an entry in a core file. A project's decisions are in a file of its own,
`test/projects/guard-entries.ts` (its shape is `test/helpers/project-entries.ts`), which the core
never ships. Each guard reads the core's list and the project's together, by the same rules, and
refuses a project entry naming a file outside the project's folders, or a constraint the core
answers: a project decides about its own files and tables. `granted-capabilities` also takes the capabilities from every registered unit, and reads
a project's tests under `src/projects/` as well as `test/`. Each fails closed: without the file, or
with a list misspelled, a project's writer, grant, constraint or delete is unaccounted for and named.

## The measurement

Taken on 2026-10-13, on a fork of `dade90d56` with one module: the reference module
(`test/fixtures/modules/metered-lookup/`) copied to `src/projects/trial/lookups/` under ids of its
own, registered in `src/projects/index.ts`, with its table in `prisma/schema/trial_lookup/`, a
migration, the lock and a regenerated client, and its tests in `test/projects/trial/`. Each
command of the core's gate was run by itself, and the suite in pieces.

| Core step                    | In the fork | Why                                                                                                                                                                                                                          |
| ---------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `typecheck`, `lint`, `build` | green       |                                                                                                                                                                                                                              |
| `licences:check`             | green       |                                                                                                                                                                                                                              |
| `neutrality:check`           | green       | the trial names no client. A real project does, and the denylist is the core's                                                                                                                                               |
| `deps:check`                 | **red**     | the ratchet: three project files are newly in a runtime cycle and reach a composition root, through `skipWhenFeatureOff` (`src/services/features/scheduled-runs.ts`), which the core's ratchet already lists as reaching one |
| `format:check`               | green       |                                                                                                                                                                                                                              |
| `gen:inventory:check`        | **red**     | `INVENTORY.md`, the two graphs, `openapi.json` and `RATE-LIMITS.md` are out of date: four more routes                                                                                                                        |
| `gen:bundles:check`          | **red**     | four endpoints belong to no bundle                                                                                                                                                                                           |
| `gen:collection:check`       | green       | it reads the committed document, which did not move                                                                                                                                                                          |
| `gen:index:check`            | green       |                                                                                                                                                                                                                              |
| `gen:modules:check`          | **red**     | `docs/modules.md` and `docs/modules-inventory.md` are out of date                                                                                                                                                            |
| `gen:extension-points:check` | **red**     | first a rule (the slot's `contractTest` did not name the slot), then, with that put right, the two catalogue files out of date                                                                                               |
| `gen:data-contract:check`    | green       |                                                                                                                                                                                                                              |
| `gen:error-keys:check`       | green       | since #1381 the core's list is read from the core alone                                                                                                                                                                      |
| `spec:diff`                  | green       | "No contract changes": it compared the committed document with itself                                                                                                                                                        |
| `db:check`                   | green       | with the migration named as the kernel's; see below                                                                                                                                                                          |

**The suite.** `test/unit`: 10 of 254 files red (20 tests). `test/contract`, `test/endpoint/_meta`,
`test/harness`, `test/fixtures` and the tests under `src/`: 12 of 228 files red (30 tests). Those
22 files are the twenty-one entries of `LEFT_OUT_TESTS` and one more,
`test/contract/module-error-keys.test.ts`, which pinned the folders that hold a list of error keys;
it now reads the fixtures' folders alone and is not left out.

The suites the project gate does not run were measured too, to know what a fork would meet in
them. `test/integration`: 10 of 604 files red (14 tests). Nine pin a list of the first-party
composition (the modules, the features, the workers and schedules, the routes of each module, the
reference data an install writes, the recipes by name, the units a locales directory may name).
The tenth, `export-bundle.test.ts`, is a rule the trial broke: its model named an export section
no builder builds. `test/endpoint` outside `_meta`: 1 of 272 files red,
`admin/short-links.test.ts`, which holds that every top-level route segment is reserved against a
short link; a project's public prefix was not in the core's list, and a module could not reserve a
word. Put right since: the words are derived from what every known unit's route groups declare and
from every route the app registers (`routeSegments`), the core's list kept for its own words. `test/performance`: green.

**What the measurement found beside the gate**, each a defect of the guide's promise that a
project needs no core file changed:

- `npm run db:migration -- <name> --module <id>` refuses a project's module ("there is no module"),
  and `db:check` knows only the first-party modules as owners
  (`scripts/db-check/check.ts` reads `FIRST_PARTY_MODULES`). Step 3 of the guide cannot be followed
  as written; the trial's migration was drafted without `--module`. Put right since: both read every
  registered module, and the reference module's table carries its module's prefix, which it did
  not (`metered_lookup_lookups`).
- The reference module's worker calls `skipWhenFeatureOff`, as the guide teaches, and that import
  puts a project's files in a runtime cycle the core's ratchet may not grow for.
- A project's recipe, capability, catalogue and notification event each move a test that lists the
  core's.

## How others draw the line

Three platforms a downstream extends were read for how they check the downstream's code without
running, or failing on, the upstream's own inventory.

- **Moodle** ships `moodle-plugin-ci`: a set of commands (lint, the code checker, PHPUnit, Behat,
  Mustache and Grunt checks) that take a plugin's path and run "on plugins only". The plugin is
  found by its `version.php`. Core's suites are not part of it.
  <https://moodlehq.github.io/moodle-plugin-ci/>
- **Django**'s system check framework lets any app register its own checks, tag them, and be
  checked alone (`check -t <tag>`, the `app_configs` a check is handed). A warning is silenced only
  by its id, in a setting anyone can read (`SILENCED_SYSTEM_CHECKS`), never by a pattern.
  <https://docs.djangoproject.com/en/5.1/topics/checks/>
- **Odoo** selects tests by `--test-tags [-][tag][/module][:class][.method]`: `/sale` runs one
  module's tests, a leading `-` removes a selection, and a test tagged `-standard` is not run
  unless asked for. <https://www.odoo.com/documentation/17.0/developer/reference/backend/testing.html>

What the three share, and what is taken here: the downstream's check is **the upstream's general
rules run over the downstream's unit**, the upstream's own inventory is not in it, and an exception
is **a named entry somebody can read**. What is not taken: none of the three has a fork to hold
unedited; `project:check` is this repository's own first step, because D80.6 chose a fork over a
package until the third project.

The argument against, which is why the guards were listed as work and not as settled: a list of
excluded files is coarser than a tag on a test. One pinned assertion takes its whole file out of a
fork's run, with every general assertion beside it. The answer is to make the file read every
registered unit, or to split it, one file at a time; the list then shrinks, and the test over it
fails on each entry that is no longer needed.

## The proof

`npm run project:gate:prove` ([`scripts/project/prove-gate.ts`](../scripts/project/prove-gate.ts))
builds a fork in a git worktree of its own, from the commit that is checked out: the reference
module copied to `src/projects/trial/lookups/`, registered and committed. It then shows:

1. the project gate passes there, whole;
2. each pin and guard left out does fail there, so no entry excludes nothing; each team file
   passes there, and fails once the six team paths are removed from the fork's working tree; and the five guards over
   the data registries pass there, with the copy's table in the schema (drafted by
   `db:migration --module`), and go red when the table is not declared or its amount has no
   currency check; and the two guards with a list pass with the project's entries and go red
   without them;
3. `project:check` fails, naming the file, when the fork edits `src/app.ts`;
4. `deps:check` fails when the project imports the wallet's internals, `gen:error-keys:check`
   and `message-catalog` when it throws a key it has no message for (which passes with its own
   keys), and the suite, in the core's own guard
   (`test/contract/extension-point-catalogue.test.ts`), when the test that holds the project's
   slot stops naming it.

The first run of it found that last rule by failing on it: the reference module's test did not
name its slot, which nothing had noticed while the module was composed only by its own tests. The
test names it now.

It takes about half an hour and uses the checkout's databases, so it is run by hand, before a
change to the gate's lists, and not by the suite.

## What remains (#1380)

In the order a project meets them:

1. **`skipWhenFeatureOff` stops reaching a composition root**, which is the core's debt, and
   `deps:check --project` can then hold a project to "no new cycle" as well.
2. **A project's table that an organisation owns owes a row to the leakage matrix**, whose row
   factories are in `test/helpers/leakage/`, a core folder; `model-slots` refuses a scoped model
   with none. The trial's table is the instance's (`global_`) and does not meet it.

CI for a fork, the third item until M82, is the template above (T82.7).

**The pre-commit hook and `neutrality:check` in a fork** are left as they are, and that is a
decision, not an item of the list. Both hold the core free of every client's name, and a project is
a client's. The hook (`.githooks/pre-commit`) runs `neutrality:check --staged` against the core's
denylist; in a fork it passes until a commit names a client the denylist carries, and then refuses
it. What a fork does:

- Point git at a hooks folder of its own, under a folder that is the project's:
  `git config core.hooksPath projects/hooks`. `npm install` leaves a `core.hooksPath` that names
  another folder alone (`scripts/hooks/install.mjs`). Put there what the project wants checked
  before a commit; `npm run project:check` is quick and is the one rule a fork
  keeps.
- Not edit `.githooks/pre-commit` or `scripts/neutrality/`: they are core files, and
  `project:check` refuses the change. Not commit with `--no-verify` as a habit either; it skips
  every hook, the project's own included.
- Make a change meant for the core in the core's checkout, where the hook and the core's gate hold
  it, never by pushing the fork's history to the core. `project:gate` leaves `neutrality:check` out
  for that reason: the check belongs to the repository the name must not reach.
