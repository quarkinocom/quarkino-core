# The contracts, from a project's side

What a project may build on, what a core release may change under it, and what it must never rely
on. Read it before you design: a module that leans on something nobody promised will break in a
minor release, and nothing will have been wrong except the lean.

This page promises nothing itself. Each statement links to the page or the code that makes it
true, and where they disagree, they win. Counts and lists are not copied here, so this page cannot
fall behind them.

## What is stable

A release is numbered `MAJOR.MINOR.PATCH`. A minor or a patch keeps working with what the previous
release of its major offered, for these, and only for what is marked stable among them
([`docs/support-policy.md`](../support-policy.md), "What a version promises";
[D-005](../decisions/D-005-versions-and-upgrades.md) §1):

| What                                          | Defined by                                                                                             | What it means for a project                                                                                                                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The HTTP API                                  | [`docs/api-versioning.md`](../api-versioning.md), which says what counts as breaking                   | The core's routes your clients call keep their shape within a major. Your own document, `docs/projects/openapi.json`, holds them together with yours, so `spec:diff` on it shows anything a core release changes for your clients ([below](#your-api-document)). |
| The environment variables                     | `src/config/env.schema.ts`; [`docs/install.md`](../install.md) for the ones an operator sets           | An instance of yours is configured as the core's is. A project adds no variable: the schema is a core file.                                                                                                                                                      |
| The `quarkino` commands, flags and exit codes | `src/cli/run.ts`; [`docs/install.md`](../install.md), [`docs/upgrade.md`](../upgrade.md)               | Your instances are installed and upgraded with the same commands.                                                                                                                                                                                                |
| The settings keys and the feature keys        | [`docs/releases/1.0-surface-review.md`](../releases/1.0-surface-review.md), which marks the exceptions | A core key your module reads keeps its name within a major. Your own keys are your promise to your operators.                                                                                                                                                    |
| The recipe schema                             | `src/recipes/recipe.schema.json`                                                                       | A recipe of yours keeps loading.                                                                                                                                                                                                                                 |
| The data contract                             | [`docs/data-contract.md`](../data-contract.md)                                                         | The kernel columns your tables may point a foreign key at. They change only through a deprecation.                                                                                                                                                               |

Within each of these, a part may be marked **experimental**: an operation carrying
`x-stability: experimental` in the API document, and the variables, commands and keys the
[surface review](../releases/1.0-surface-review.md) names. An experimental part may change or go in
a minor release, with an upgrade note ([`docs/api-versioning.md`](../api-versioning.md#after-10-what-a-release-promises)).

A stable part is removed only in a major, after being deprecated for at least three minor releases
or three months, whichever is longer ([support policy](../support-policy.md#deprecation)).

## What is experimental, and what that costs

**The module API is experimental** until M77 decides otherwise
([support policy](../support-policy.md); [D-002](../decisions/D-002-extension-model.md), rule 9).
That is everything a module is written against:

- `defineModule` and the `define*` functions a module calls, and what each accepts;
- every extension point: each slot, event, filter point, strategy slot and decoratable call. Each
  carries its own stability in [the catalogue](../extension-points.md#the-catalogue), and today
  the _Stability_ column says `experimental` on every row
  ([`docs/extension-points.json`](../extension-points.json) is the same list for a machine);
- what another module exports from its `public/` folder;
- the kernel's files a module imports (the guide's `resolveSettingValues`, `app-error.ts`,
  `cursor.ts`). The boundary lets a module import anything of the kernel's
  ([module boundaries](../module-boundaries.md)), and none of it is promised: services,
  repositories and file layout are internal ([D-002](../decisions/D-002-extension-model.md),
  rule 9).

So are the things this core gives a project to work with, none of which is on the support policy's
list:

- the project commands (`npm run project:check`, `project:gate`, `project:openapi`,
  `project:client`, `project:deps`) and the shape of `projects/project.json`;
- the test helpers your tests import, `test/helpers/actors.ts` and `test/helpers/db.ts` among them,
  and the core's guards the project gate runs over your code.

**What experimental costs.** It may change in any minor release. What you are told:

- `release:hygiene` refuses a core merge request that adds or removes a module, changes a module's
  `id` or `dependsOn`, or removes an experimental extension point, unless it adds an upgrade note
  of `kind: module` (`scripts/release/hygiene.ts`;
  [upgrade notes](../upgrade-notes/README.md)).
- A change to what a point or a `define*` function accepts is not something the check can see. Its
  note is written by its author, by rule and not by check
  ([upgrade notes](../upgrade-notes/README.md), "The file").
- So at every rebase, read the notes of `kind: module` between the release you are on and the one
  you take. They are listed in each release's notes under **Upgrade notes**, and the files are the
  ones added to `docs/upgrade-notes/` in that range.

What you see when you did not read them: your typecheck fails where a type changed, your tests fail
where a behaviour changed, and a core guard fails in the project gate where a rule tightened.
[D-009](../decisions/D-009-starting-a-project.md) records an example: a release added a decision
every table that points at a user owes, and a copy of the reference module failed the project gate
until it made it.

**`since`.** Every extension point records the release it was opened in (the catalogue's _Since_
column). A point newer than the release in your `core` is not in your fork: you meet it at the
rebase that brings it.

**Stable points.** A point marked `stable` is covered by the version, and goes only in a major after
a deprecation. A `deprecated` point still works, hands what you contribute to its replacement where
it names one, and says so once per boot and at `/admin/system/info`
([the catalogue](../extension-points.md#the-catalogue)). Which points a project may treat as stable
is IDEA-82.4 (#1441).

## When the core breaks something, what your pipeline shows

Each row is what a project sees after rebasing onto a release that does it.

| What the release does                                                     | When it may                                                         | What you see                                                                                                                                                                                                            |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Changes a route your instance composes                                    | any release                                                         | `npm run project:openapi:check` fails, naming each operation, until you regenerate `docs/projects/openapi.json` and commit it.                                                                                          |
| Breaks a stable operation, or removes an error key                        | a major only                                                        | `spec:diff` on your document fails your merge request, naming the operation or the key, until the merge request is labelled `breaking-change` ([api-versioning](../api-versioning.md#the-three-things-to-do-in-order)). |
| Changes an experimental operation                                         | any minor                                                           | `spec:diff` on your document lists it with "(experimental: allowed in a minor release)" and passes. Read it: your clients still see the change.                                                                         |
| Changes an experimental point, a `define*` function or a `public/` export | any minor                                                           | `typecheck` or your tests fail in the project gate, where your code uses what changed; an upgrade note of `kind: module` says what to change.                                                                           |
| Tightens a rule the core's guards hold every module to                    | any minor                                                           | A core guard fails in the project gate, naming your file.                                                                                                                                                               |
| Deprecates a stable point                                                 | a minor; it keeps working for at least three minors or three months | Nothing fails. The boot says it once, and `/admin/system/info` counts it.                                                                                                                                               |
| Changes its own dependencies, where you declared one                      | any release                                                         | The rebase conflicts in `package.json` and the lockfile. Take the core's two files and run `npm run project:deps` again ([guide](../building-a-project.md), step 16).                                                   |
| Adds a migration                                                          | any release                                                         | The rebase may conflict in `prisma/migrations/RELEASED.lock`. Take the core's file and run `npm run db:lock` again.                                                                                                     |
| Requires a stop on the way to a major                                     | a major                                                             | Nothing in the pipeline. The upgrade refuses to skip it, and says where to stop ([`docs/upgrade.md`](../upgrade.md)).                                                                                                   |

`spec:diff` on your document needs the merge request's base, so your pipeline runs it, in its
`contract` job, and a local `project:gate` does not. The other commands above run in the `check`
and `gate:*` jobs of the template a fork includes ([project gate](../project-gate.md#a-forks-pipeline)).

## What you may rely on, and what refuses the rest

| Rely on                                                                                                    | Never on                                                                   | What refuses it                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Your own files, and the folders [where things live](where-things-live.md) calls yours                      | an edit to a core file                                                     | `npm run project:check`, the project gate's first step.                                                                                         |
| Another module's `public/` folder                                                                          | its internals, or its tables                                               | `npm run deps:check -- --project`, a step of the project gate ([module boundaries](../module-boundaries.md)).                                   |
| The columns the [data contract](../data-contract.md) publishes                                             | any other kernel column, and an `ALTER` of a kernel table                  | `npm run db:check`, a step of the project gate ([D-004](../decisions/D-004-data-layer.md), rules 3 and 7).                                      |
| The core's version of a package it depends on                                                              | a version of your own of the same package                                  | `npm run project:deps` refuses to declare it; `project:check` refuses a changed core entry.                                                     |
| The commands the guide and the [project gate](../project-gate.md) name                                     | a script's internals, imported or copied                                   | No check: review only. A script is a core file, and its inside changes in any release.                                                          |
| Your generated API document as an output                                                                   | an edit to it by hand                                                      | `npm run project:openapi:check`, a step of the project gate.                                                                                    |
| The core's generated pages (`docs/endpoints/`, `docs/modules.md`, `docs/extension-points.json`) as reading | any of them as an input to your code, or as a description of your instance | No check: review only. In a fork they describe the core's own composition, not yours. Your instance's document is `docs/projects/openapi.json`. |
| The core team's working files, as reading                                                                  | any of them as a rule or an input                                          | No check: review only ([where things live](where-things-live.md#the-core-teams-working-files)).                                                 |

## What the project's own tooling gives you

Each is experimental, as above, and each is described where it is defined.

### `projects/project.json`

It says which core release the project is built on (`core`), which modules its instance runs, its
slug and its own dependencies (D82.2). Its shape is
[`scripts/project/project-file.schema.json`](../../scripts/project/project-file.schema.json): an
unknown key, a name that is not a lower-case slug, or a module that is not registered is refused at
its field. Every project command reads `core`, and refuses one that is not in the branch's history
([guide](../building-a-project.md), step 1).

### `project:check` and `project:gate`

They answer two questions: the project edited no core file, and its code keeps the rules the core's
code keeps. A green project gate is not the core's gate: it says in its last line what of the core's
it did not run, and why each is left out is `npm run project:gate -- --list` ([project
gate](../project-gate.md)).

### Your API document

`docs/projects/openapi.json` is the whole document of the instance you deploy, the core's routes of
the modules you run with yours (D82.3). `spec:diff` compares it with the merge request's base, with
the core's two labels: `breaking-change` for a decision, `gate-override::spec-diff` for a defect of
the tool ([api-versioning](../api-versioning.md)). Its `info.version` is the API contract's version,
as in the core's document, not your build's.

### Your error keys

They are a list of your module's own, written by `npm run gen:error-keys` beside its `module.ts` and
held current by `npm run gen:error-keys:check` (guide, step 7). Your instance's document publishes
them with the core's, in `x-error-keys`. From 1.0.0 a key is contract: removing or renaming one is
breaking, and adding one is not
([api-versioning](../api-versioning.md#an-error-key-is-contract-from-100)). That holds for your keys
in your document as for the core's.

### The typed client

`npm run project:client` proves the document generates a TypeScript client that compiles under
`strict`, and `-- --out <dir>` keeps it for a front end. The generator, `@hey-api/openapi-ts`, is
the core's development dependency at an exact version
([D-009](../decisions/D-009-starting-a-project.md), "The client generator"); it is in initial
development, so a core release that moves it may change the code it writes. The client is never
committed (D82.4). A front end in another language generates its own from the document.

### Your own dependencies

They are declared in `projects/project.json` at exact versions and written by
`npm run project:deps`; `project:check` reads `package.json` key by key against the core release's
(D82.7; guide, step 1). Runtime dependencies only: a development-only one is not possible yet
(#1442). What you add is held to the core's licence rule by `licences:check` in the project gate.

### Your build version

It is the core release with your build as metadata, `2.0.0+<name>.7` (D82.6). The upgrade's rules
read the core part, so the required stops and the downgrade rule hold for your instances as for the
core's, and `GET /admin/system/info` answers the whole version, the `core` it carries and the
`build` ([`docs/upgrade.md`](../upgrade.md)). A fork whose `core` is a commit rather than a tag
carries no release, and its build is a development one until `core` names a tag.

The trial read this back on a real image: `/admin/system/info` answered version
`2.0.0-rc.2+trial.5`, core `2.0.0-rc.2`, build `trial.5`, and the image carried the trial's one
declared dependency, installed with the core's. The typed client a front end takes is the
pipeline's `contract` artifact ([the trial](../releases/fork-trial.md)).

## Your tables in a person's copy of their data

A person may ask for everything the instance holds about them (`GET /me/data-export`). The core
writes the sections for its own tables; a module writes the section for its own, and hands the core
a builder through `exportSectionBuilders` ([the slot](../extension-points.md#exportsectionbuilders)).
The core never reads your tables. Your models name the same section in `exportSection`, which is how
the gate knows a table that holds personal data is exported somewhere.

```ts
// src/projects/<your module>/export.ts
import { defineExportSectionBuilder } from "../../modules/kernel/public/accounts.js";
import { findLoyaltyCardsOf } from "./repositories/loyalty-card.repository.js";

export const loyaltySection = defineExportSectionBuilder({
  section: "loyaltyCards",
  description: "The person's loyalty cards and their points.",
  async build(subject) {
    const cards = await findLoyaltyCardsOf(subject.id);
    // Pick every field by hand: a spread of a row is how a secret reaches a download.
    return cards.map((card) => ({ number: card.number, points: card.points }));
  },
});

// In the module's manifest: contributes: { exportSectionBuilders: [loyaltySection], ... }
```

Every module the instance knows runs its builder, switched on or not: a module that is off still has
its tables, and the person's rows in them are still theirs. A builder that throws fails the whole
export, so a copy is never handed out with a section silently missing. A section the core already
writes is refused.

## When the core lacks what you need

Do not edit a core file to get it. That is the one thing a project gives up by being a fork, and
`project:check` will refuse it anyway.

1. Look for the lowest rung of [the override ladder](../extension-points.md#the-override-ladder)
   that does it: react to an event, adjust a value, answer instead, wrap a call.
2. If no open point does, open an issue from the **Extension request** template
   (`.gitlab/issue_templates/Extension request.md`): what the module must do, where the core
   decides it today, the lowest rung that would do it, and why no open point does
   ([`docs/modules.md`, Rules](../modules.md#rules)).
3. The core adds the point, named for the concept and never for the customer, `experimental`, with
   a contract test, in a minor release. Your module then uses it by its id.
