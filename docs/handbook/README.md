# The project handbook

For a team that builds a product on this core and has never opened it before. It says what to read,
in what order, and where each answer is. It links to the page that holds a detail instead of
repeating it, so when this handbook and that page disagree, that page is right, and this one has a
defect.

## What a project is

A project is a **fork of the core that adds files and edits none of the core's** (decision D80.6,
in [D-007](../decisions/D-007-services-for-app-back-ends.md)). Its modules live in
`src/projects/<name>/`, and `src/projects/index.ts` lists them. One file of its own,
`projects/project.json`, says which core release it is built on, which modules its instance runs,
and which npm packages it adds ([D-009](../decisions/D-009-starting-a-project.md), D82.2).

One command proves the rule on every commit:

```bash
npm run project:check
```

While it passes, taking the next core release is a rebase with nothing of yours to untangle. One
more command holds a project to everything the core's own code is held to:

```bash
npm run project:gate
```

What it runs, and what of the core's gate it leaves out and why, is
[`docs/project-gate.md`](../project-gate.md).

## Read in this order

1. **This page.**
2. **[Starting a project](start-a-project.md).** The whole path as a checklist, from the four
   decisions before the first commit to a running instance: the GitLab settings, every command,
   and for each kind of change (a table, an endpoint, a permission) where to read and what to run.
3. **[Where things live](where-things-live.md).** What in the tree is yours, what is the core's,
   what a command of yours rewrites, and which files are the core team's own working notes.
4. **[Building a project](../building-a-project.md).** The tutorial: sixteen steps from an empty
   folder to a deployed instance. Each step that writes code points at a file of the reference module,
   `test/fixtures/modules/metered-lookup/`, which the core's gate composes and tests on every
   commit.
5. **[The contracts](contracts.md).** What a project may build on, what a core release may change
   under it, and what it must never rely on. Read it before you design.
6. **[From a laptop to production](laptop-to-production.md).** The project's pipeline, its image
   and version, the front end's document and client, the first install, deploying from the
   pipeline.
7. **[Taking a core release](taking-a-core-release.md).** Reading the release, rebasing or
   merging, the three conflicts and their recipes, upgrading each instance.
8. **[Troubleshooting](troubleshooting.md).** Each refusal met on the way, its cause and its fix.

Before you design a module, read the two pages that decide what you will not have to build:
[`docs/modules.md`](../modules.md) (what the kernel and each module own) and
[`docs/extension-points.md`](../extension-points.md) (every place a module may add to the core or
change it, and how far each may be relied on).

## If your question is …

| Your question                                                      | Read                                                                                                                                                                    |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which files are mine to change?                                    | [Where things live](where-things-live.md)                                                                                                                               |
| What may I rely on when the core releases again?                   | [The contracts](contracts.md)                                                                                                                                           |
| How do I write a module, a table, a route, a permission?           | [Building a project](../building-a-project.md), steps 2 to 13                                                                                                           |
| What does the core already do?                                     | [`docs/modules.md`](../modules.md)                                                                                                                                      |
| Where can my module plug in without editing a core file?           | [`docs/extension-points.md`](../extension-points.md): the override ladder, then the catalogue                                                                           |
| What goes in `projects/project.json`?                              | Step 1 of [the guide](../building-a-project.md#1-the-projects-repository), and its schema, [`project-file.schema.json`](../../scripts/project/project-file.schema.json) |
| What must my branch pass, and why is `npm run gate` red in a fork? | [`docs/project-gate.md`](../project-gate.md)                                                                                                                            |
| How must a migration be written?                                   | [`docs/migrations.md`](../migrations.md)                                                                                                                                |
| Which kernel columns may my table point at?                        | [`docs/data-contract.md`](../data-contract.md)                                                                                                                          |
| What counts as breaking my clients?                                | [`docs/api-versioning.md`](../api-versioning.md)                                                                                                                        |
| What may an import of mine reach?                                  | [`docs/module-boundaries.md`](../module-boundaries.md)                                                                                                                  |
| Which releases receive fixes, and for how long?                    | [`docs/support-policy.md`](../support-policy.md)                                                                                                                        |
| How is an instance installed, upgraded, backed up?                 | [`docs/install.md`](../install.md), [`docs/upgrade.md`](../upgrade.md), [`docs/production-checklist.md`](../production-checklist.md)                                    |
| What changed in a core release, and what must I do about it?       | The release's notes, and its upgrade notes ([how they are written](../upgrade-notes/README.md))                                                                         |
| Why is the core built this way?                                    | [The decisions](../decisions/README.md); for projects, [D-009](../decisions/D-009-starting-a-project.md)                                                                |
| The core lacks a seam my module needs.                             | [`docs/modules.md`, Rules](../modules.md#rules), then an issue from the Extension request template                                                                      |
| A command refused, or a check failed.                              | The message first: every project command names the file and the fix. Then [Troubleshooting](troubleshooting.md).                                                        |

## Not possible yet

Each with the issue that tracks it. A project that needs one of these asks for it on that issue;
it does not edit a core file to get there.

- **A table an organisation owns.** The leakage matrix proves one organisation cannot read
  another's rows, its row factories are a core folder (`test/helpers/leakage/`), and the project
  gate refuses a scoped table the matrix cannot build. Until then a project's table is the
  instance's (`global_`). #1380.
- **"No new import cycle" for a project's files.** `deps:check -- --project` holds a project to
  another module's `public/` folder, but not to the core's cycle ratchet: a project's worker that
  calls `skipWhenFeatureOff`, as the guide teaches, enters a cycle the core already carries. #1380.
- **A development-only npm package of the project's own** (a test library, a generator).
  `project:deps` writes runtime dependencies only. #1442.
- **A report gated on a permission of the project's own.** The permission catalogue is the
  kernel's list (`src/services/authz/catalog.ts`): a module's report names one of the kernel's
  permissions (guide, step 5). #1454.
- **A proven order for a release migration dated before a project's.** Not exercised yet; until
  it is, a release with a migration is tried on a copy of the production database first
  ([taking a core release](taking-a-core-release.md#4-conflicts)). #1249.

The trial ([`docs/releases/fork-trial.md`](../releases/fork-trial.md)) built a project from a core
tag to a deployed instance and through its core updates; every gap it met is on this list or was
fixed in the core.

## What it takes, measured

| Path                                                   | Time                                                                                            | Source                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| From `git clone` to a route of a new module answering  | 40 s of machine time, on a laptop with the database and Redis already running                   | [the guide](../building-a-project.md), "A measured start"          |
| `npm run project:gate`, once, on a developer machine   | about 7.5 minutes, half of it the test suite                                                    | [D-009](../decisions/D-009-starting-a-project.md), the gate's time |
| From `git clone` to a green pipeline of the fork's own | about 7 minutes to a first module with `project:check` green; then 30 to 36 minutes of pipeline | [the trial](../releases/fork-trial.md), steps 1 and 2              |
| From `git clone` to a running instance on a fresh host | the pipeline above, then about 90 seconds of install on the host                                | [the trial](../releases/fork-trial.md), "The install"              |
| From a core release to that instance upgraded          | 45 minutes, of which the pipeline 30 (rc.1 to rc.2)                                             | [the trial](../releases/fork-trial.md), step 2                     |
| One pipeline of the fork: runner time                  | 55 to 60 minutes of runner time, 30 to 36 of wall time                                          | [`docs/project-gate.md`](../project-gate.md#a-forks-pipeline)      |

## The pages of this handbook

- [`README.md`](README.md): this page.
- [`where-things-live.md`](where-things-live.md): the tree, whose each part is, and why.
- [`contracts.md`](contracts.md): what a project may rely on, and what not.
- [`start-a-project.md`](start-a-project.md): the whole path as a checklist.
- [`laptop-to-production.md`](laptop-to-production.md): from a developer's machine to an instance.
- [`taking-a-core-release.md`](taking-a-core-release.md): the update cycle.
- [`troubleshooting.md`](troubleshooting.md): each refusal, its cause and its fix.
- [`testing-the-handbook.md`](testing-the-handbook.md): how the Handbook itself is tested, and the
  brief each round builds.

Every file, heading, `npm run` command, release tag and decision these pages name is checked to
exist by `test/unit/handbook.test.ts`, and so is the map of the tree against `project:check`. A
page that names something gone fails the core's gate.
