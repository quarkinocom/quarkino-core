# Modules

This core is a **kernel** and a set of **modules**. This page is all a developer needs to
understand them and to add one. Why each rule is what it is lives in
[D-002](decisions/D-002-extension-model.md); following this page does not require reading it.

## The kernel and the modules

**The kernel** is what every instance has and cannot switch off: sign-in and identity, users,
organisations and permissions, settings, languages, media, notifications, audit, custom fields,
privacy, reference data, reports, import and export, and the back office itself (navigation,
search, bulk actions, saved views, the dashboard). It is not a module: it has no id an operator
can name, and it depends on nothing.

**A module** is one manifest, `src/modules/<id>/module.ts`, that lists everything it owns: its
features, its route groups, its workers and schedules, and its start and stop hooks. The API
registers routes from that list and the worker starts jobs from it. Nothing a module owns is
registered anywhere else, so the manifest is the whole answer to "what does this module add?".

The first-party modules:

- `content`: entries, layouts, relations, taxonomy, menus, search, SEO and content automation.
- `wallet`: a balance per customer and currency, with a ledger, holds and transfers. Needs nothing.
- `payments`: payment providers, methods, the ledger of attempts and their settlement. Needs `wallet`.
- `commerce`: catalogue, cart, checkout, orders, invoices, shipping, tax and downloads. Needs
  `content`, because a product is a content entry, and `wallet` and `payments`, which it pays with.
- `engagement`: forms, newsletter, cases, reviews, comments, public profiles. Needs `content`.

A module that is off is indistinguishable from one that was never installed: its routes answer
404 like any unknown path, its jobs and schedules do not run, and its features do not exist. Its
database tables stay.

**A module is not a feature.** A feature is a switch an operator flips at runtime, in the panel
(`/admin/features`). A module is chosen at install. A module brings features, and a feature exists
only where its module is installed.

## Choosing the modules of an instance

`QUARKINO_MODULES` is a comma-separated list of module ids. Unset or empty means every
first-party module but the opt-in ones, `helpdesk` and `chat_bots`.

```bash
QUARKINO_MODULES=content,commerce
```

- The kernel is never named.
- A dependency is never added for you. `QUARKINO_MODULES=commerce` refuses to boot and says to set
  `content,wallet,payments,commerce`. An unknown id, a list that names nothing (`,`), or `kernel` is refused the same way, and
  the message always carries the fix.
- The one exception is a dependency a module `brings`: one it gained after instances had named it.
  `content,commerce` still boots, with `wallet` and `payments` enabled by the dependency; the boot
  log and `quarkino doctor` say so.
- The API and the worker must carry the same value; both log `modules=[…]` at boot.
- To change the set: edit the variable and restart the API and the worker. The worker removes the
  schedules of every module that is off. From M74, `quarkino upgrade` also syncs what a newly
  enabled module needs; until then, the restart is the whole procedure.
- In code, `buildApp({ modules })` and `startWorker({ modules })` take `"all"` or a list of ids and
  module definitions. Tests never read a developer's `QUARKINO_MODULES`.

## What each module owns

Generated from the manifests by `npm run gen:modules`; the gate fails when it is stale.

<!-- BEGIN GENERATED MODULE TABLE: npm run gen:modules -->

| Unit         | Depends on                      | Features | Route groups | Workers | Schedules |
| ------------ | ------------------------------- | -------- | ------------ | ------- | --------- |
| `kernel`     | —                               | 17       | 85           | 18      | 13        |
| `content`    | —                               | 6        | 31           | 5       | 3         |
| `wallet`     | —                               | 1        | 5            | 0       | 3         |
| `payments`   | `wallet`                        | 1        | 6            | 0       | 1         |
| `commerce`   | `content`, `wallet`, `payments` | 5        | 38           | 6       | 14        |
| `engagement` | `content`                       | 6        | 19           | 0       | 0         |
| `chat_bots`  | `payments`                      | 1        | 2            | 1       | 0         |
| `helpdesk`   | —                               | 2        | 13           | 1       | 8         |
| **all**      |                                 | 39       | 199          | 31      | 42        |

Every route group, worker, schedule and feature, per unit: [the inventory](modules-inventory.md).

<!-- END GENERATED MODULE TABLE -->

## Adding a module in seven steps

**Building a product on the core?** Start with [the project guide](building-a-project.md): a
module of your own from an empty folder to a deployed instance, with a reference module to copy.

The template is [`test/fixtures/modules/sample/module.ts`](../test/fixtures/modules/sample/module.ts):
a module that lives outside `src/` and declares one of everything. Copy it and cut what you do not
need.

### 1. Write the manifest

A module of the core goes in `src/modules/<id>/module.ts`; a test's can live anywhere. The `id` is
one snake_case word, and it is the word an operator writes in `QUARKINO_MODULES`.

```ts
import { defineModule } from "../define.js";

export const notesModule = defineModule({
  id: "notes",
  label: "Notes",
  description: "Short notes an operator publishes.",
  dependsOn: ["content"], // every module it needs; never "kernel"
  features: [],
  routes: [],
});
```

`defineModule` checks the manifest when it is loaded and freezes it. Composing it then refuses a
duplicate id, an unknown or circular dependency, and a feature key, route plugin or queue that
another unit already owns. A mistake fails at boot, never on a request.

### 2. Declare its features

One `defineFeature({ key, label, description, group, defaultEnabled })` from
`src/services/features/define.js` per part an operator may switch off, its key snake_case and
unique across the core. Each gates something (a group, a schedule, an event, or `requireFeature` /
`isFeatureEnabled` in its code): `feature-gates.test.ts` refuses one that gates nothing.

### 3. Write the routes and declare the groups

Route plugins are ordinary Fastify plugins, written like the core's own. Every route's `schema`
has a `tags`, a `summary`, an `operationId`, and a `response` for each status it can answer
(errors use `errorRef` from `src/models/common.schemas.js`). A domain's files go in
`src/modules/<id>/<domain>/` under `routes`, `controllers`, `services`, `repositories` and
`schemas`: the gate's guards look for files in those five folders and nowhere else.

Then declare each plugin as a group:

| `scope`  | Registered                      | `prefix`                                           |
| -------- | ------------------------------- | -------------------------------------------------- |
| `public` | at the root                     | the whole path: `"/notes"`                         |
| `me`     | at the root                     | the whole path, under `/me`: `"/me/notes"`         |
| `admin`  | inside `/admin`, behind step-up | relative to `/admin`: `"/notes"` is `/admin/notes` |

- `feature: "<key>"` on a group makes every route in it answer 404 while that feature is off.
- An admin plugin starts with `fastify.addHook("onRequest", fastify.authenticateAdmin)` and guards
  each route with `fastify.requireCapability("<capability>")`; one it brings, step 6 declares.
- A `me` plugin authenticates with `fastify.authenticate`, the same way.
- Nothing declares a rate limit: each route's tier is derived from its path, its auth and its
  method.

### 4. Workers and schedules, if it has jobs

```ts
workers: [{ queue: "notes-digest", start: startNotesWorker }],
schedules: [{ key: "notes-digest", queue: "notes-digest", install: installNotesDigest }],
```

`start` returns a BullMQ `Worker`; `install` calls `upsertJobScheduler`, idempotent, at every
worker start. A schedule names the `feature` it serves (its processor returns first on
`skipWhenFeatureOff(job)`) or says in `alwaysRuns` why it runs regardless. A queue has one owner
and a Redis key for a name: never rename it. A core module adds it to `QueueName`. A job on another
unit's queue brings its handler, `jobs: [{ queue, name, run }]`, which that queue's worker runs.

### 5. Start and stop hooks, if it keeps state

`lifecycle: { onReady(app) {…}, onClose(app) {…} }`. They run only where the module is on, once
per app. `verify(composition)` is the third: what must hold where the module runs, checked before
the server listens and before the worker starts a job. Commerce's holds its stored order and claim
workflows to the effects and events the composition has, so a workflow naming an effect no enabled
module provides stops the boot instead of the first order that takes it.

### 6. Its data, if it ships any

`contributes: { referenceData: [...], recipes: [...] }`. **Reference data** is what every instance
running the module needs, synced on every install and upgrade (`defineReferenceData`, D-003).
**A recipe** is optional starter content an operator applies by name and can take back: a
`*.recipe.json` in `src/modules/<id>/recipes/`, imported into the manifest, requiring the module
in `requires.modules`; the step kinds that write the module's own rows are its `recipeStepKinds`
(D76.9). How to write each, field by field, is [`docs/data-lifecycle.md`](data-lifecycle.md).

The same `contributes` extends the registries, one slot per registry: the preferences a person may
switch off; the back office's sidebar group, search providers, bulk actions, dashboard widgets,
reports, exporters and importers, and assistant actions; the notification events, field types,
filters, sale panels, reminder scanners, sitemap sections and workflow effects that stored data
names by key; the providers: payment gateways, carriers, shipping and coupon rule types, and
translation, generation and vision vendors; the capabilities its guards check, with the system roles
that hold each by default (`defineCapability`,
[`docs/authorization.md`](authorization.md#declaring-a-capability-m72-t725)); its words; and its
tables. **Nothing registers itself by being imported:** every entry is listed in a manifest, and a
test fails on a side-effect import anywhere in `src`. A first-party module keeps its back office in
`src/modules/<id>/back-office.ts`, its domain entries in `domain.ts`, its providers in
`providers.ts`, its tables in `models.ts` and the slots its own domain declares in `slots.ts`
(`declareSlot`), and spreads each into `contributes`. Each slot is composed at boot from the kernel
and the enabled modules; a key two units contribute stops the boot naming both, as do a contribution
to a slot no known unit declares, an importer whose exporter is not composed with it, a preference
whose event is not, and a provider short of its port (a gateway with mandates it cannot revoke).
Every slot, with its entries and owners, is [`docs/extension-points.md`](extension-points.md).

**A module's tables are classified where it declares them:** one `defineModel` per table,
contributed as `models`, holding every decision a new table owes (scope, personal data, retention,
and where those decide so its export section, purge job and history). The registries read the
models of every unit the process knows, **enabled or not**: a module that is off stays in a
person's export, on the sweep's clock and in the leakage matrix (`test/helpers/leakage/<id>.ts`).
A model the schema lacks, or one two units classify, stops the boot. A model whose `history` a
module declares also says who may read that history, with `visibleAmong(ids, organizationId)`
answered from the module's own tables (an order by its organisation, a claim item through its
claim's order). The kernel may not read a module's tables, so without it the history shows that
model to nobody, and the registry test refuses it.

**A module's words are its own:** its catalogues live in `src/modules/<id>/messages/<locale>/`,
merged per locale by `messages/index.ts` (`defineCatalogue`) and contributed as `messages`. `en` is
the baseline every other locale mirrors key for key, and a key's namespace (the part before its
first dot, `notes.not_found`) has one owner across every unit. A module disabled is a module whose
words are not loaded. A module may bring a language too (`contributes.locales`, `defineLocale`); an
operator adds one with files and no code, [`docs/locales.md`](locales.md).

**Data that names a disabled module's entries is kept, never deleted.** Stored rows name registry
entries by key: an order transition its effects, a reminder its scanner, a person's preferences,
a profile field its type. When the module is off, those rows stay as they are, a read that meets
one degrades rather than fails, and re-enabling the module finds everything where it was:

- its notification events keep their rows, routes and templates, unlisted in the catalogue;
- a person's answer to one of its preferences survives any other edit;
- a profile field of one of its types is `unavailable`: its value is read, only a write refused;
- its reminders are skipped without a warning.

Every install and upgrade prints what it keeps for each module that is off. A field type a module
contributes names the surfaces it is offered on (`surfaces`), and only a surface that stores a
field's type as text may be named: `profile`. Content, form and spec fields store an enum of the
kernel's types.

### 7. Compose it and test it

```ts
const app = await buildApp({ modules: ["content", notesModule] });
await app.ready();
const response = await app.inject({ method: "GET", url: "/notes" });
```

`startWorker({ modules: [...] })` does the same for its jobs. `test/contract/modules.test.ts` does
both for the sample.

To make it a module of the core, add it to `FIRST_PARTY_MODULES` in `src/modules/index.ts`, after
the modules it depends on, then regenerate and run the gate:

```bash
npm run gen:modules && npm run gen:inventory && npm run gen:scenarios && npm run gen:collection
npm run gate
```

The gate holds its routes to every rule the core's own routes keep: schemas, errors, permissions,
rate-limit tiers, a scenario test per endpoint, the route counts pinned in
`test/contract/boot-cost.test.ts`. A failing guard names the rule and the file.

## Rules

- **The kernel never imports a module** (`npm run deps:check`). A module imports only the public
  entry of a module it depends on, and reads only its tables ([boundaries](module-boundaries.md)).
- **A module never alters a kernel table.** Its extension or link table points only at the columns
  [`docs/data-contract.md`](data-contract.md) publishes (D-004 rule 7); see [migrations](migrations.md).
- **A project never edits a core file.** Which rung a module may use, and where each is open, is
  [the override ladder](extension-points.md#the-override-ladder) (D-002). A project that needs a
  point the core lacks opens an issue from the **Extension request** template: what it must do,
  the lowest rung that does it, why no open point does. The core adds the point, named for the
  concept and never for the customer, `experimental`, with its contract test.
- **A module depends on a point by its id**, as far as [the catalogue](extension-points.md#the-catalogue)
  says: `experimental`, `stable` or `deprecated`. Every point is experimental until M77.

## What is not possible yet

| To do this                                                      | Today                                                                                                           | Comes with |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------- |
| Build a module outside this repository, with its own migrations | a fork that adds files under `src/projects/` and edits no core file ([the guide](building-a-project.md), D80.6) | M77        |
