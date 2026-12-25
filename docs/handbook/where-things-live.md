# Where things live

A fork carries the whole core. This page says, for every part of the tree, whose it is and why,
and where a project puts each thing of its own. It is a map; what to do with each part is on the
page it links to.

## The rule

A project **adds files and edits none of the core's** (D80.6, in
[D-007](../decisions/D-007-services-for-app-back-ends.md)). While that holds, a core release
reaches the project as a rebase in which nothing of the project's conflicts with anything of the
core's. A project that edits a core file meets its own edit again at every release that touches
that file, and the core's checks no longer describe the code it runs.

The rule is code, not a convention: `offence()` in
[`scripts/project/core-untouched.ts`](../../scripts/project/core-untouched.ts), run by
`npm run project:check` against the core release `projects/project.json` names. It fails, naming
each file, when a change falls outside what this page calls yours or shared.

This page is held to it: `test/unit/handbook.test.ts` fails when the map calls a path yours and
`project:check` would refuse a file there, or calls it the core's and `project:check` would let
it through, and when an entry at the top of the tree has no row.

**A correction to D80.6.** D80.6 says a project's code lives in `projects/<name>/`. The code says
otherwise, and the code is right ([D-009](../decisions/D-009-starting-a-project.md), "A correction
for the Handbook"):

- a project's **modules** are in `src/projects/<name>/`, because a module is TypeScript the build
  compiles, and the build compiles `src/` (`tsconfig.build.json`);
- `projects/` is for the project's **other files**: `projects/project.json` first, then its CI
  file, its hooks, its deployment files.

## Four kinds of owner

| Whose         | What it means for a project                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **yours**     | Add, change and remove anything there. The core ships these folders absent, or with an empty list (`src/projects/index.ts`), and does not change them.                                                        |
| **new only**  | Add new entries; never change one that is there. Today this is a migration: a released one has run somewhere, so a change to it is a new migration ([D-004](../decisions/D-004-data-layer.md), rule 9).       |
| **shared**    | A core file that a command of yours rewrites. You never edit it by hand. On a rebase conflict, take the core's file and run the command again.                                                                |
| **core**      | The core's. Never edited in a project: `project:check` refuses the change. When you need it changed, that is a missing seam: ask for it ([the Extension request](../modules.md#rules)).                       |
| **core team** | The core's too, to `project:check`, but written for the core team's own way of working, not for a project. Read them if useful, never edit them, never rely on them ([below](#the-core-teams-working-files)). |

## The map

Every entry at the top of the tree, and the folders inside it a project meets.

| Path                                                                                                                                                                                            | Whose     | What it holds, and why                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/projects/`                                                                                                                                                                                 | yours     | Your modules, `src/projects/<name>/<module>/`, and `src/projects/index.ts`, which lists them. The core ships the list empty and never changes it again, so a core release never conflicts there.                                                        |
| `test/projects/`                                                                                                                                                                                | yours     | Your tests, `test/projects/<name>/`, and `test/projects/guard-entries.ts`: your decisions for the two core guards that keep a list ([project gate](../project-gate.md#what-it-leaves-out)).                                                             |
| `docs/projects/`                                                                                                                                                                                | yours     | Your documents, and your instance's API document, `docs/projects/openapi.json`, written by `npm run project:openapi` (D82.3).                                                                                                                           |
| `projects/`                                                                                                                                                                                     | yours     | `projects/project.json` (D82.2), and the rest of what is the project's and is not code: [below](#where-your-own-things-go).                                                                                                                             |
| `prisma/schema/<module>/`                                                                                                                                                                       | yours     | Your tables, one folder per module of yours. Any folder here that is not a core module's is yours.                                                                                                                                                      |
| `prisma/migrations/<timestamp>_<module>__<name>/`                                                                                                                                               | new only  | Your migrations, each a new folder, written by `npm run db:migration -- <name> --module <module>`.                                                                                                                                                      |
| `prisma/migrations/RELEASED.lock`                                                                                                                                                               | shared    | Every migration with its checksum. `npm run db:lock` rewrites it after you add one.                                                                                                                                                                     |
| `package.json`, `package-lock.json`                                                                                                                                                             | shared    | The core's dependencies plus exactly the ones `projects/project.json` declares, written by `npm run project:deps` (D82.7). `project:check` reads `package.json` key by key and refuses anything else.                                                   |
| `src/`                                                                                                                                                                                          | core      | The core's code, except `src/projects/`. [Inside `src/`](#inside-src) says where things are.                                                                                                                                                            |
| `test/`                                                                                                                                                                                         | core      | The core's tests and guards, except `test/projects/`. The project gate runs the guards in `test/unit`, `test/contract` and `test/endpoint/_meta` over your modules too. The reference module is `test/fixtures/modules/metered-lookup/`.                |
| `prisma/`                                                                                                                                                                                       | core      | Except the two rows above: the core modules' schema folders (`prisma/schema/kernel/` and one per core module), `prisma/schema/schema.prisma`, `prisma/factories/`, and every migration already there.                                                   |
| `prisma.config.ts`                                                                                                                                                                              | core      | Where Prisma reads the schema folder and the migrations ([D-004](../decisions/D-004-data-layer.md), rule 1: one schema, split by owner).                                                                                                                |
| `scripts/`                                                                                                                                                                                      | core      | What `npm run …` runs. `scripts/project/` holds the project commands (`project:check`, `project:gate`, `project:openapi`, `project:client`, `project:deps`).                                                                                            |
| `docs/`                                                                                                                                                                                         | core      | The core's documentation, except `docs/projects/`. [Inside `docs/`](#inside-docs) says which pages are for you.                                                                                                                                         |
| `docker/`                                                                                                                                                                                       | core      | What the image runs first: `entrypoint.sh` hands the media volume to the unprivileged user and becomes it.                                                                                                                                              |
| `deploy/`                                                                                                                                                                                       | core      | How an instance runs: the compose bundle (`deploy/compose/`) and the Dokploy stack (`deploy/dokploy/`). Both run whatever image `QUARKINO_IMAGE` names, yours included, and name no core module.                                                        |
| `ci/`                                                                                                                                                                                           | core      | The Dockerfiles of the images CI jobs run in. It also holds the template a fork's pipeline includes, `ci/project.gitlab-ci.yml`, and its starter.                                                                                                       |
| `Dockerfile`                                                                                                                                                                                    | core      | Builds an instance's image. A project builds its own image with it, from its fork ([guide](../building-a-project.md), step 15).                                                                                                                         |
| `docker-compose.yml`                                                                                                                                                                            | core      | PostgreSQL and Redis for development and tests on your machine (`docker compose up -d`).                                                                                                                                                                |
| `.gitlab-ci.yml`                                                                                                                                                                                | core      | The core's pipeline. A fork leaves it unedited and does not use it: its GitLab project reads a file of the project's instead (D82.5). Left in use, it runs the core's jobs in the fork ([D-009](../decisions/D-009-starting-a-project.md) lists which). |
| `.gitlab/`                                                                                                                                                                                      | core      | Issue templates. The Extension request template is how a project asks the core for a seam.                                                                                                                                                              |
| `.githooks/`                                                                                                                                                                                    | core      | The core's pre-commit hook, which holds the core free of any client's name. A fork points git at a hooks folder of its own ([project gate](../project-gate.md#what-remains-1380)).                                                                      |
| `release-policy.json`, `.releaserc.json`, `cosign.pub`                                                                                                                                          | core      | The core's releases: which versions an instance may upgrade from, how a release is cut, and the key its images are signed with ([D-005](../decisions/D-005-versions-and-upgrades.md)).                                                                  |
| `tsconfig.json`, `tsconfig.build.json`, `tsconfig.scripts.json`, `tsconfig.test.json`, `eslint.config.js`, `.prettierrc.json`, `.prettierignore`, `vitest.config.ts`, `.dependency-cruiser.cjs` | core      | The toolchain's settings. The project gate runs the same tools, with the same settings, over your files.                                                                                                                                                |
| `.nvmrc`, `.npmrc`                                                                                                                                                                              | core      | The Node version (24) and npm's settings.                                                                                                                                                                                                               |
| `.env.example`                                                                                                                                                                                  | core      | The template of an instance's environment. Your `.env` is never in git.                                                                                                                                                                                 |
| `.gitignore`, `.dockerignore`, `README.md`                                                                                                                                                      | core      | The core's.                                                                                                                                                                                                                                             |
| `LICENSE`, `NOTICE`, `CONTRIBUTING.md`, `SECURITY.md`                                                                                                                                           | core      | The licence (Apache-2.0) and its notice, how to contribute, and how to report a vulnerability.                                                                                                                                                          |
| `AGENTS.md`                                                                                                                                                                                     | core      | How a person or an agent works on the core. A project gives its own agent instructions of its own.                                                                                                                                                      |
| `.github/`                                                                                                                                                                                      | core      | The core's GitHub workflows: CI and releases. A fork disables them or replaces them with its own.                                                                                                                                                       |
| `.claude/`                                                                                                                                                                                      | core team | The core team's agent skills and commands.                                                                                                                                                                                                              |
| `tools/`                                                                                                                                                                                        | core team | `tools/project-mcp/`: the core team's local knowledge server and its notes.                                                                                                                                                                             |
| `.mcp.json`                                                                                                                                                                                     | core team | Points an agent at that knowledge server.                                                                                                                                                                                                               |

Not in git, and so not on the map: `node_modules/`, `dist/` (the build), `src/generated/` (the
Prisma client, written by `npm run prisma:generate`), `.env`, and `vendor/` (binaries a script
downloads and verifies).

### Inside `src/`

The core's code is layered: a route calls a controller, a controller a service, a service a
repository, and only a repository touches the database (the root `README.md`, "Architecture"). It
is grouped into modules by each module's definition, not by folder: `src/modules/<id>/module.ts`
names the routes, jobs and contributions that belong to it, wherever they are.

| Path                                                                    | What it is                                                                                                                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/modules/`                                                          | How a module is defined and composed (`src/modules/define.ts`), and each core module's definition: `kernel`, `content`, `wallet`, `payments`, `commerce`, `engagement`, `chat_bots`. |
| `src/modules/<id>/public/`                                              | What another module may import of that module, and nothing else ([module boundaries](../module-boundaries.md)).                                                                      |
| `src/routes/`, `src/controllers/`, `src/services/`, `src/repositories/` | The layers.                                                                                                                                                                          |
| `src/models/`                                                           | Request and response schemas; `src/models/common.schemas.ts` holds the error envelope a route refers to.                                                                             |
| `src/config/`                                                           | The environment's schema, a core file: a project adds no variable to it. A module's own configuration is a setting (guide, step 6).                                                  |
| `src/server.ts`, `src/worker.ts`, `src/cli.ts`                          | The API process, the worker process, and the `quarkino` command.                                                                                                                     |
| `src/projects/`                                                         | Yours.                                                                                                                                                                               |

### Inside `docs/`

| Path                  | Whose     | What it is                                                                                                                                        |
| --------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/handbook/`      | core      | This handbook.                                                                                                                                    |
| `docs/admin-panel/`   | core      | How an admin panel is built on the core's API, screen by screen.                                                                                  |
| `docs/backlog/`       | core      | Open issues carried over from the previous tracker, until they are opened on GitHub.                                                              |
| `docs/journeys/`      | core      | Every operation told as part of a user journey, and what was found on the way (`FINDINGS.md`).                                                    |
| `docs/decisions/`     | core      | The decisions (ADRs): why the core is built as it is. [D-009](../decisions/D-009-starting-a-project.md) is the one about projects.                |
| `docs/endpoints/`     | core      | The core's generated endpoint inventory, error keys and API document. Your instance's document is `docs/projects/openapi.json`, not the one here. |
| `docs/helpdesk/`      | core      | For a site embedding the helpdesk's chat widget: how its signed-in users are named to it (`widget-identity.md`) and a page that does it.          |
| `docs/upgrade-notes/` | core      | One note per change an upgrade must know about. A note of `kind: module` is for you ([the contracts](contracts.md)).                              |
| `docs/releases/`      | core      | Reviews of a release's surface and security; `docs/releases/1.0-surface-review.md` names which operations are experimental.                       |
| `docs/runbooks/`      | core      | What an operator does when a named thing goes wrong on an instance.                                                                               |
| `docs/imports/`       | core      | Sample files for the importers, and notes for migrating from an older system (the places import's, today).                                        |
| `docs/milestones/`    | core team | One breakdown per milestone of the core: its options, decisions in progress and task lists.                                                       |
| `docs/mr/`            | core team | The record of each of the core's merge requests, written as the work was done.                                                                    |
| `docs/proposals/`     | core team | A reviewed design kept beside the ADR that decided it, for the work that builds it; history once built.                                           |
| `docs/projects/`      | yours     | Absent in the core; your documents.                                                                                                               |

Two more files in `docs/` are the core team's: `docs/ISSUES.md`, a generated mirror of the core's
issue tracker, and `docs/issue-criteria.json`, which the tooling of that tracker reads. So are two
folders of `scripts/`: `scripts/gitlab/`, the tooling for the core's tracker, and
`scripts/worktree/`, which gives each of the core team's parallel sessions its own databases.

## The core team's working files

`.claude/`, `tools/project-mcp/`, `docs/milestones/`, `docs/mr/` and `docs/ISSUES.md`, with the
few files named beside them above, are the core team's own working notes, and every fork carries
them because a fork carries the whole tree.

- **Read them if useful.** A milestone's breakdown explains why a feature has the shape it has,
  and a merge request's record says what was measured on the way.
- **Never edit them.** To `project:check` they are core files like any other.
- **Never rely on them.** They are not part of any promise
  ([the contracts](contracts.md)), and a core release may change, move or remove any of them.
- **Do not let an agent take them as yours.** An agent working in your fork reads `.claude/` by
  default, and those instructions are written for the core's repository: its tracker, its
  milestones, its merge requests. Give your agent instructions of your own (below), and tell it
  that the core team's files are not its rules.

Moving them out of what a fork receives is IDEA-82.7 (#1444). Until then this page names them.

## Where your own things go

| Your …                           | Goes in                                                            | How                                                                                                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| modules                          | `src/projects/<name>/<module>/`                                    | Listed in `src/projects/index.ts` ([guide](../building-a-project.md), step 2).                                                                                                                   |
| tables                           | `prisma/schema/<module>/`                                          | Each table's name begins with the module's id and an underscore ([D-004](../decisions/D-004-data-layer.md), rule 2; `db:check` holds it).                                                        |
| migrations                       | a new folder in `prisma/migrations/`                               | `npm run db:migration -- <name> --module <module>`, then `npm run db:lock` (guide, step 3).                                                                                                      |
| tests                            | `test/projects/<name>/`, or beside the code under `src/projects/`  | The project gate runs both.                                                                                                                                                                      |
| decisions for the core's guards  | `test/projects/guard-entries.ts`                                   | Shaped by [`test/helpers/project-entries.ts`](../../test/helpers/project-entries.ts) (guide, step 1).                                                                                            |
| settings and system rows         | the module's definition, as reference data (`defineReferenceData`) | Synced on every install and every upgrade; never optional ([D-003](../decisions/D-003-data-lifecycle.md); guide, steps 6 and 12).                                                                |
| demo accounts and sample records | a recipe (`*.recipe.json`), contributed by the module              | Applied by an operator, by name, and never on upgrade: an instance goes to production without them (D-003; guide, step 12).                                                                      |
| npm dependencies                 | `projects/project.json`, under `dependencies`                      | `npm run project:deps` writes `package.json` and the lockfile (guide, step 1).                                                                                                                   |
| API document                     | `docs/projects/openapi.json`                                       | `npm run project:openapi`; `npm run project:openapi:check` holds it current (guide, step 14).                                                                                                    |
| documents                        | `docs/projects/`                                                   |                                                                                                                                                                                                  |
| pipeline                         | `projects/ci/gitlab-ci.yml`                                        | A few lines that include the core's template, and the GitLab project set to read this file (D82.5). Copied from `ci/project-starter.gitlab-ci.yml`.                                              |
| git hooks                        | a folder under `projects/`, such as `projects/hooks/`              | `git config core.hooksPath projects/hooks` ([project gate](../project-gate.md#what-remains-1380)).                                                                                               |
| agent instructions               | a folder under `projects/`, such as `projects/agents/`             | A file at the root that a tool reads by default (an `AGENTS.md`, say) is a core path to `project:check`. Point your tool at your folder.                                                         |
| deployment files                 | a folder under `projects/`, such as `projects/deploy/`             | The core's bundle and stack take your image and module list from the environment; what is specific to your instances goes here. [From a laptop to production](laptop-to-production.md) says how. |
| secrets                          | nowhere in git                                                     | Each instance generates its own ([`docs/install.md`](../install.md), "The secrets"; `npm run bootstrap:secrets` on a laptop).                                                                    |

What a real project's tree holds, measured on the trial: `git diff --stat` between its core release
and its last commit names 26 files, every one a path this page calls yours. Its module's code under
`src/projects/trial/`, its table in a schema folder of its module, one migration folder, its tests and
`test/projects/guard-entries.ts`, `projects/project.json`, `projects/ci/gitlab-ci.yml`, the shared
`src/projects/index.ts`, `RELEASED.lock`, `package.json` and the lockfile (one declared
dependency), and `docs/projects/openapi.json`, the largest by far (the whole instance's document).
