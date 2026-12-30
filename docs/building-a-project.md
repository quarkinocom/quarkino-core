# Building a project on the core

For someone who has never opened this repository and has a product to build on it: an app's back
end, a service with its own records, anything the core does not already do. It goes from an empty
folder to a deployed instance, in the order you would do the work.

Every step points at a file of the **reference module**,
[`test/fixtures/modules/metered-lookup/`](../test/fixtures/modules/metered-lookup/): a lookup a
person pays for from their wallet. It is a whole module (a table, three kinds of route, a setting, a
provider slot, a notification, a schedule, a recipe), and the gate composes and tests it on every
commit, so what this guide shows is code that runs. Read the step, open the file, copy it.

Where something is not possible yet, the step says so and names the issue that tracks it.

This guide is the tutorial of the [project handbook](handbook/README.md), which says what to read
before and after it, what in the tree is yours, and what a project may rely on.

**A measured start.** Steps 1 and 2 were followed once on a fresh clone (2026-10-11, a developer
laptop, the database and Redis already up): from `git clone` to a route of the new module answering
on a running instance took **40 seconds of machine time** (`npm ci` with a warm cache 18 s;
generating the client and the first boot 22 s). The rest is typing two files.

## What you are building on

The core is a **kernel** (accounts, sessions, roles, settings, notifications, media, queues, the
admin API) and **modules** that an instance switches on: `content`, `wallet`, `payments`,
`commerce`, `engagement`. A project adds **modules of its own**. A module is a folder with a definition that
lists everything it adds to the instance: routes, tables, settings, jobs, words. Nothing registers
itself by being imported; if it is not in the definition, it is not in the instance.

Read these two before you design anything, because they decide what you will not have to build:

- [`docs/modules.md`](modules.md): what the kernel and each module own.
- [`docs/extension-points.md`](extension-points.md): every place the core lets a module answer
  for it, or add to it, without editing a core file.

## 1. The project's repository

A project is a **fork that adds files and edits none of the core's** (decision D80.6 in
[`docs/decisions/D-007-services-for-app-back-ends.md`](decisions/D-007-services-for-app-back-ends.md)).

```bash
git clone <the core's repository> myproject && cd myproject
git remote rename origin core
git remote add origin <your project's repository>
git switch -C main v2.0.0     # your main, at the core release you build on (see below)
npm ci
```

Then say what the project is, in one file of its own, `projects/project.json`, and commit it
([`scripts/project/project-file.schema.json`](../scripts/project/project-file.schema.json) is its
shape):

```json
{
  "name": "myproject",
  "core": "v2.0.0",
  "modules": ["wallet", "lookups"],
  "dependencies": {}
}
```

`core` is the release you built on: every project command compares with it, so no command needs
the tag typed, and one that finds `core` missing from the branch's history refuses and says to move
it. `v2.0.0` stands for the release you build on: until 1.0.0 is cut, write the newest tag
(`git tag --list 'v*'`), a candidate (`-rc.N`). `modules` is what your instance runs, the core's and yours, checked as the boot checks
`QUARKINO_MODULES`; leave it out to mean what an unset `QUARKINO_MODULES` means. `name` is a lower-case slug, the build
metadata of your version. `dependencies` is the packages your own code ships, empty until you need one.

**A library of your own** is declared there, at an exact version, and written by one command:

```json
"dependencies": { "slugify": "1.6.6" }
```

```bash
npm run project:deps          # package.json and the lockfile, from the core release's plus yours
```

It starts from the core release's `package.json` and lockfile and installs exactly what you
declared, saved at the exact version, so running it twice changes nothing. `project:check` accepts
a change to `package.json` only when it is the release's file plus exactly the declared entries
under `dependencies`, and a lockfile change only beside one: a caret range, a script, an override,
a changed or removed core dependency or a package you did not declare is refused, by key. A
package named in the core's `package.json` (`dependencies` or `devDependencies`) cannot be declared: the
core's version is the one. A package the core has only below another package, which
`node_modules` holds but `package.json` does not name, is not "already depended on": you may
declare it, at the version you choose, and the lockfile diff shows what npm then resolves. A
development-only dependency is not yet possible. The licences check in the project gate holds
what you add to the core's rule (no copyleft in what an instance ships), and the image installs it
with the core's (`npm ci`). A package with a native build step lengthens the image's build.

A CommonJS package whose types write `export default` is, under the core's `module: NodeNext`, the
module object when imported by default: the typecheck refuses `slugify(text)` after
`import slugify from "slugify"` and accepts `slugify.default(text)`, which runs because the package
also sets `module.exports.default`. Read the package's main file before you rely on that.

And the first run, on your machine ([`docs/install.md`](install.md) has every option):

```bash
cp .env.example .env          # then fill it in; `npm run bootstrap:secrets` writes the secrets
docker compose up -d          # PostgreSQL on 5435 and Redis on 6385 (DEV_POSTGRES_PORT, DEV_REDIS_PORT)
npm run prisma:generate       # the typed client, which `npm ci` does not write
npm run prisma:deploy         # the schema
npm run prisma:seed           # reference data and a first operator, for development
npm run dev                   # the API; `npm run worker` in a second terminal
```

What is yours, from the first commit:

| Path                          | What goes there                                    |
| ----------------------------- | -------------------------------------------------- |
| `src/projects/<name>/`        | your modules' code                                 |
| `src/projects/index.ts`       | the list of your modules (the core ships it empty) |
| `test/projects/<name>/`       | your tests                                         |
| `prisma/schema/<module>/`     | your tables, one folder per module                 |
| `prisma/migrations/`          | your migrations, as **new** folders                |
| `docs/projects/`, `projects/` | your documents and deployment files                |

Everything else is the core's. One command holds the rule, and it belongs in your CI:

```bash
npm run project:check
```

It compares your branch with the core release it is built on (`core`, or `--base <tag>`, which
wins) and fails, naming each file, when a
change falls outside the table above
([`scripts/project/core-untouched.ts`](../scripts/project/core-untouched.ts)). While it passes,
taking the next core release is a rebase with nothing to resolve (step 16).

When you need something a core file would have to change for, that is a **missing seam**, not a
reason to edit: open an issue from the Extension request template (what it must do, the lowest
rung of [the override ladder](extension-points.md#the-override-ladder) that does it, why no open
point does). The core adds the point, named for the concept.

**One command holds a project, and it belongs in your CI:**

```bash
npm run project:gate
```

It runs `project:check` first, then what the core's own code is held to, over your modules:
`typecheck`, `lint`, `build`, the licences, the import boundary (`deps:check -- --project`), the
format, your error keys (step 7), your migrations (`db:check`), and a suite: the core's guards over
every route, schema and registry, which see your modules, and your own tests under `src/projects/`
and `test/projects/<name>/`. `npm run gate` is the core's and is not green in a fork: it pins the
first-party composition (route counts, the endpoint inventory, generated documents). What the
project gate leaves out of it, each with its reason, is printed by
`npm run project:gate -- --list` and explained in [`docs/project-gate.md`](project-gate.md).

**Your CI is the core's template, included by a file of yours.** The core's own pipeline is
`.github/workflows/`, which GitLab does not read. For a fork on a GitLab of yours, copy
[`ci/project-starter.gitlab-ci.yml`](../ci/project-starter.gitlab-ci.yml) to
`projects/ci/gitlab-ci.yml`, set your runner's tag and package mirror in it, and set your GitLab
project's _Settings > CI/CD > General pipelines > CI/CD configuration file_ to
`projects/ci/gitlab-ci.yml`, once. It includes
[`ci/project.gitlab-ci.yml`](../ci/project.gitlab-ci.yml), which moves with each core release you
take. A merge request runs `project:check` first and alone, then the project gate by group (each
group a job, `npm run project:gate -- --group <group>`), `spec:diff` on your document, and the
typed client, kept as an artifact; the default branch also builds your image, versioned as the core
release it carries (`2.0.0+myproject.<n>`); a manual deploy over SSH appears once you set its
variables. The template's header says what runs when, and
[`docs/project-gate.md`](project-gate.md#a-forks-pipeline) what one pipeline costs.

**Five of the core's guards keep a list of decisions**, and yours go in a file of your own,
`test/projects/guard-entries.ts`, shaped by
[`test/helpers/project-entries.ts`](../test/helpers/project-entries.ts). A file of yours that writes
a history-tracked table (a setting, for one) and records the change is listed under
`historyCapturing`; one that writes it without a record, under `historyExempt`, with the columns it
touches and why; a string a test of yours puts where a capability goes and that is deliberately not
one, under `notAGrant`; a unique constraint of your table on a key-like column (`slug`, `key`,
`code`, `name`, …) under `answersOnCollision`, with what a write that supplies a taken value
answers and the file of yours that decides it; and a single-row `delete` that must throw on a
vanished row under `bareDeletes`, with why (prefer `deleteIfPresent` from
`src/database/claim.ts`, which needs no entry); and a `String` column of yours named like a
location (`url`, `href`, `*Url`, `link`, `target`, …) under `authoredUrls`, as `Model.column`,
with how it is protected (`navigable`, `sanitised`, `not-authored` or `no-navigation`) and the
reason, which names what validates it (for a value a browser may follow, `navigableTarget` from
`src/services/seo/redirect-target.ts`). Each entry names a file under `src/projects/` or
`test/projects/` (or, for `authoredUrls`, a column of your own table), never a core file, a core
table's constraint or a core column, and the guard names what is missing:

```ts
import type { ProjectGuardEntries } from "../helpers/project-entries.js";

export default {
  historyCapturing: {
    "src/projects/<name>/lookups/settings.ts":
      "the module's settings: what the sync corrects is recorded.",
  },
  authoredUrls: {
    "LookupsSaved.callbackUrl": {
      trust: "navigable",
      reason: "the write schema passes it through `navigableTarget` before it is stored.",
    },
  },
  answersOnCollision: {
    "LookupsSaved[userId+name]": {
      answers: "409",
      decidedIn: "src/projects/<name>/lookups/lookup.service.ts",
    },
  },
} satisfies ProjectGuardEntries;
```

## 2. A module

**Reference:** [`module.ts`](../test/fixtures/modules/metered-lookup/module.ts).

Create `src/projects/<name>/<module>/module.ts`:

```ts
import { defineModule } from "../../../modules/define.js";

export const lookupsModule = defineModule({
  id: "lookups", // one snake_case word: what an operator writes in QUARKINO_MODULES
  label: "Lookups",
  description: "Lookups a person pays for from their wallet.",
  dependsOn: ["wallet"], // every module it needs; never "kernel"
  features: [],
  routes: [],
});
```

and name it in `src/projects/index.ts`:

```ts
import { lookupsModule } from "./myproject/lookups/module.js";

export const PROJECT_MODULES: readonly ModuleDefinition[] = [lookupsModule];
```

That is the whole registration. The module is now known exactly as a first-party one is:

- `QUARKINO_MODULES` unset enables every module, yours included; set, it names the ones this
  instance runs (`QUARKINO_MODULES=content,wallet,lookups`). A dependency is never added for you:
  the boot refuses and says what to write.
- `npm run dev` starts the API, `npm run worker` the worker; both log `modules=[…]`.
- In a test, `buildApp({ modules: ["wallet", lookupsModule] })` composes exactly what you name.

`defineModule` checks the definition when it is loaded, and composing refuses a duplicate id, an
unknown dependency, or a route, feature or queue two units claim. A mistake fails at boot, never
on a request.

**Two names the core may already own.** A module's id is also the start of its tables
(`lookups_requests`), its queue and its message keys (`lookups.not_found`), and its admin routes
sit under a prefix of their own (`/admin/lookups`). A plain word can be taken: the core's `content`
module owns the key namespace `links.` and the route `/admin/links`, so a project module named
`links` is refused. The refusals are `npm run gen:error-keys` and the boot, which say that the message
namespace has one owner and name it, and which refuse a route two units claim. To look before you choose, run the
API and list the prefixes: `curl -s localhost:4000/docs/json | jq -r '.paths | keys[]' | grep
'^/admin/'`. The namespaces are the first word of the keys in
[`docs/endpoints/error-keys.md`](endpoints/error-keys.md). A longer, more specific id
(`saved_links`) is the cure.

**The imports in the reference are the fixture's, not yours.** The reference sits in
`test/fixtures/modules/metered-lookup/`, so it reaches the core with
`../../../../src/…`, and its test reaches the helpers with `../../../helpers/…`. A module of yours
is in `src/projects/<name>/<module>/`, so the same file says `../../../lib/logger.js` (one
`../` per folder up to `src/`; a file in a subfolder such as `storage/` needs one more). Your tests, in
`test/projects/<name>/`, say `../../helpers/actors.js` and `../../../src/…`.

**What a module may import** ([`docs/module-boundaries.md`](module-boundaries.md)): anything of the
kernel's, and of another module only its `public/` folder, for example
`src/modules/wallet/public/index.ts`. `npm run deps:check` holds the core to this; the reference
module is held to it by
[`test/unit/building-a-project.test.ts`](../test/unit/building-a-project.test.ts).

## 3. A table

**Reference:** [`storage/schema.prisma`](../test/fixtures/modules/metered-lookup/storage/schema.prisma),
[`storage/migration.sql`](../test/fixtures/modules/metered-lookup/storage/migration.sql),
[`storage/repository.ts`](../test/fixtures/modules/metered-lookup/storage/repository.ts).

1. Write the model in `prisma/schema/<module>/<file>.prisma`. `<module>` is the module's **id**
   (`lookups`), not the project's name (`myproject`): the two differ in this guide, and may in
   yours. A model in a folder that is not its module's id is refused by `model-slots`. Map every name to snake_case
   (`@map`, `@@map`), and begin every table's name with the module's id and an underscore
   (`lookups_requests` for the module `lookups`): the tables of an instance are told apart by
   whose they are. Point at the kernel only through a column
   [`docs/data-contract.md`](data-contract.md) publishes (`users.id` is one), and say what happens
   to your rows when that row goes (`onDelete`). Leave the kernel's side alone: a Prisma relation
   needs a back-relation field on `model User`, a core file, so the model holds the plain
   `userId String @map("user_id")` column and the key is declared in two places of yours (below).
2. `npm run db:migration -- <name> --module <module>` writes the migration from the schema, into
   `prisma/migrations/<timestamp>_<module>__<name>/`. Read it. The command ends by saying "the merge
   request adds an upgrade note": that line is the core's rule for its own merge requests
   (`release:hygiene`, which a project's pipeline does not run). `docs/upgrade-notes/` is a core
   folder, so a project writes none; tell your instances' operators in your own release notes or in
   `docs/projects/`.
   **The foreign key** is not in the draft. Declare it in `projects/project.json`:

   ```json
   "foreignKeys": [{ "from": "lookups_requests.user_id", "to": "users.id", "onDelete": "CASCADE" }]
   ```

   and write it at the end of the same migration, under the name `<table>_<column>_fkey`:

   ```sql
   ALTER TABLE "lookups_requests" ADD CONSTRAINT "lookups_requests_user_id_fkey"
       FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;
   ```

   The table is new and empty, so no `NOT VALID`; on a table that already has rows the key is
   added `NOT VALID` and validated in a later migration, as step 4 says. A key added to a table
   that already exists changes nothing in `prisma/schema/`, so `db:migration` writes an empty
   migration: write the `ADD CONSTRAINT … NOT VALID` into it, run `db:migration` again for a second
   one holding the `VALIDATE CONSTRAINT`, then `db:lock`. `db:check` then explains
   the drift the key causes (and `db:migration` leaves it out of your next draft), and refuses a
   declaration that points at a column the contract does not publish, starts from a table that is
   not yours, or is not in the database as declared, with the same `ON DELETE`
   ([`invariant 10`](migrations.md#invariant-10-a-projects-declared-foreign-keys-hold)). The typed
   client has no relation for it: join by id. The `merge` and personal-data declarations of step 5
   still apply to the table.

3. `npm run db:lock` records it; `npm run prisma:deploy` applies it; `npm run prisma:generate`
   gives you the typed client (`prisma.lookup.findMany(...)`).
4. `npm run db:check -- --base <core tag>` holds the migration to the rules in
   [`docs/migrations.md`](migrations.md). The two you will meet first: an index on a table that
   already has rows is built `CONCURRENTLY`, alone in its own migration; a foreign key on one is
   added `NOT VALID` and validated in a later migration. A new table needs neither.
5. **Declare the model.** Every table owes the instance a few decisions: whose a row is (an
   organisation's, or the whole instance's), whether it holds personal data and how it leaves in an
   export and an erasure, and when it may be deleted. One `defineModel` per table, contributed as
   `models`; copy the shape from [`src/modules/wallet/models.ts`](../src/modules/wallet/models.ts).
   The boot refuses a table nobody declared.

   **A table that points at a user owes one more: `merge`.** Two accounts of one person can become
   one ([`identities.md`](identities.md#one-account-from-two)), and each such table says what
   happens to its rows then: `"moves"` (the row is the person's; the kernel re-points it), `"stays"`
   (it records what that account did), `{ step: "<module>.<name>" }` (a row that can clash with the
   survivor's, or is worth something: you contribute the step, `accountMergeSteps`), or
   `"not_personal"`. Every answer but `moves` gives its reason in `mergeBecause`. The boot refuses a
   table that points at a user and does not say, naming it.

   **A table with a `currencyCode` column owes a check.** The kernel will not switch a currency
   off, or change its minor unit, while stored data depends on it, and it cannot count a module's
   rows. The module contributes `currencyUses`, one `defineCurrencyUse({ key, guards, find })` per
   such table, with `key` `<module id>.<name>` and `find` counting through the read-only client it
   is handed (`src/services/currency/uses/define.ts`; a model to copy:
   [`src/services/wallet/currency-uses.ts`](../src/services/wallet/currency-uses.ts)). Without
   one, `test/contract/currency-uses.test.ts` in the project gate fails naming the table.

6. Keep every query in **one repository file per table**. The service above it never writes SQL
   or names a column.
7. **A sensitive column is sealed.** A value that should not be readable in a dump or a backup (a
   national id, an account number) is stored through
   [`src/modules/kernel/public/sensitive-columns.ts`](../src/modules/kernel/public/sensitive-columns.ts):
   `sealColumn` on the way in, `openColumn` on the way out. Where the value has to be found again,
   store `columnLookup("<table>.<column>", value)` in a second column and put the `WHERE` and the
   unique index on that one. It finds an exact match and nothing else, and it shows which rows
   share a value: give a lookup to a value that is unique per person, never to one with a handful
   of possible values. The file says what each column gives away.

**Not possible yet.** A table an organisation owns (`scope: scoped(…)`) cannot pass the
project gate (#1380). The leakage matrix builds a row of every such table to show one organisation
cannot read another's, its row factories are a core folder (`test/helpers/leakage/`), and
`model-slots` refuses a scoped table the matrix cannot build. Until that seam exists, a project's
table is the instance's (`global_(…)`).

**How the reference module differs here.** The core's schema must not carry a fixture's table into
every instance, so the reference module's table is not in `prisma/schema/`: its tests apply
`migration.sql` themselves, its repository reads the table with SQL instead of the typed client,
and it contributes no `models`. Yours is in the schema and does all three properly; the files show
the table, the migration and the one-repository rule.

What yours looks like, against the typed client (a module `lookups`, its model `LookupsSaved`):

```ts
// paths as seen from src/projects/<name>/<module>/storage/
import { prisma } from "../../../../database/prisma.js";
import { cursorOrderBy, cursorWhere, type CursorPosition } from "../../../../utils/cursor.js";

export function listSavedAfter(userId: string, after: CursorPosition | null, take: number) {
  return prisma.lookupsSaved.findMany({
    where: { AND: [{ userId }, cursorWhere(after, { key: "createdAt" })] },
    orderBy: cursorOrderBy({ key: "createdAt" }),
    take,
  });
}

export function createSaved(userId: string, name: string) {
  return prisma.lookupsSaved.create({ data: { userId, name } });
}
```

`take` is `resolveCursor(...).take`, one more than the page; `cursorPage` cuts the page from the rows
(`src/utils/cursor.ts`). A delete that must not throw on a vanished row is `deleteIfPresent` from
`src/database/claim.ts`.

## 4. Routes: public, a person's own, and the panel's

**Reference:** [`routes.ts`](../test/fixtures/modules/metered-lookup/routes.ts),
[`schemas.ts`](../test/fixtures/modules/metered-lookup/schemas.ts).

A route plugin is an ordinary Fastify plugin. Declare each as a group in the definition:

| `scope`   | Registered                                       | `prefix`                                                   |
| --------- | ------------------------------------------------ | ---------------------------------------------------------- |
| `public`  | at the root                                      | the whole path: `"/lookups"`                               |
| `me`      | at the root                                      | the whole path, under `/me`: `"/me/lookups"`               |
| `admin`   | inside `/admin`, behind step-up                  | relative to `/admin`: `"/lookups"` is `/admin/lookups`     |
| `service` | inside `/service`, behind a service client's key | relative to `/service`: `"/lookups"` is `/service/lookups` |

A `service` group is what an outside service calls as itself, with a key an operator issued it
([`docs/service-clients.md`](service-clients.md)). Each of its routes names the scope it requires,
`onRequest: fastify.requireScope("<unit>:<verb>")`, and the module declares that scope
(`contributes.clientScopes`, `defineClientScope`). A `service` route with no `requireScope` stops
the app while it is being registered, and so does one that requires a scope no composed module
declares. There is no `request.user` on such a route: the caller is `request.client`.

The first segment of a public group's path (`lookups`) is a word no short link can take, from the
moment the module is known to the instance, on or off: the app reads it from your declaration and
from every route it registers. You reserve nothing by hand.

The rules every route keeps ([`docs/api-contract-standards.md`](api-contract-standards.md)):

- `schema` has `tags`, a `summary`, an `operationId`, and a `response` for **each status it can
  answer**; errors are `errorRef` from `src/models/common.schemas.ts`.
- Every body, query and params object is closed (`additionalProperties: false`) and every string,
  number and array is bounded.
- A `me` route authenticates with `fastify.authenticate` and takes the person from
  `request.user.userId`. A body never says whose a thing is.
- An admin plugin begins with `fastify.addHook("onRequest", fastify.authenticateAdmin)` and guards
  each route (step 5).
- Somebody else's record is **404**, never 403: an id is opaque, and a 403 would confirm it.
- A list that grows without bound pages **by cursor**
  ([`src/utils/cursor.ts`](../src/utils/cursor.ts)): the answer carries `nextCursor`, sent back
  unchanged; a row written while a client pages is never skipped or repeated. See `listMyLookups`
  in [`lookup.service.ts`](../test/fixtures/modules/metered-lookup/lookup.service.ts).
- A write a client may retry after a timeout opts in to `Idempotency-Key`
  (`config: { idempotency: { required: false } }`), section 8 of the standards.
- Nothing declares a rate limit: a route's tier is derived from its path, its auth and its method.

**A count and a lock of your own.** A rule of the product ("fifteen of these a minute for a
person", "one of these at a time for a person") is two calls on the kernel's `limitsApi`
(`src/modules/kernel/public/limits.ts`, [`docs/limits.md`](limits.md)), not a Redis script in your
module:

```ts
const starts = await limitsApi.hit(`lookups:starts:${userId}`, { limit: 15, windowSeconds: 60 });
if (!starts.allowed) throw tooManyRequests(starts, "lookups.too_many"); // 429, with Retry-After

await limitsApi.withLock(`lookups:rebuild:${userId}`, { ttlMs: 30_000 }, () => rebuild());
// somebody holds it: LockBusyError at once; catch it and answer 409 under your own key
```

A key begins with your module's id. The count is a fixed window: across its edge it lets twice the
limit through. The lock keeps two things from starting; it has a lifetime, it lives in one Redis,
and a holder slower than its lifetime is not stopped. **Money never hangs on it**: a charge happens
once because of the wallet's idempotency key (step 10), a row because of a unique index. The
reference uses both in `startStreamedLookup` (step 10b), where the lock is taken by the request
and given up by the job.

## 5. A permission and a place in the panel

**Reference:** [`back-office.ts`](../test/fixtures/modules/metered-lookup/back-office.ts).

The admin panel is a separate application. It learns what an operator may see from the API, so a
module reaches it with three things that name the same capability:

1. **A capability**: `defineCapability({ key: "lookups:manage", grantedTo: ["developer",
"super_admin"] })`, contributed as `capabilities`. `grantedTo` names the system roles that hold
   it from the first boot; an operator grants it to a custom role in the panel
   ([`docs/authorization.md`](authorization.md)).
2. **A guard** on each admin route: `fastify.requireCapability("lookups:manage", "GET
/admin/lookups")`.
3. **A navigation entry**: `defineNavItem({ group, item: { key, label, icon, path, capability } })`
   (name what creates one, `creates: "POST /admin/…"`, or what changes the screen, `changes`: the menu then says
   `readOnly` to an operator of one organisation where those routes have `instanceWrite`),
   contributed as `navItems`. `GET /admin/navigation` lists it only to a role holding the
   capability, and not at all while its `feature` is off, so the panel never offers a screen whose
   list answers 403 or 404. `path` is the panel's own route for the screen, not an API path. A screen
   whose list asks a permission of the core's catalogue names that instead (`capability: null,
permission: "orders.list"`), and an operator who may read and not write sees it too. `labelKey`
   names a message of the module's catalogue, and the label is then in the operator's language;
   without one, `label` is shown as it is.

The roles receive a new capability when the system roles are synced: on `quarkino install` and on
every `quarkino upgrade`.

### What an operator asks of the module afterwards

**Reference:** [`audit.ts`](../test/fixtures/modules/metered-lookup/audit.ts),
[`reports.ts`](../test/fixtures/modules/metered-lookup/reports.ts).

Four of the panel's lists were the kernel's own files, and are contributions now: a module adds
to each from its manifest.

1. **An audit action.** `defineAuditAction({ key: "<module id>.<subject>.<verb>", label })`,
   contributed as `auditActions`, and `recordAudit({ action: THE_ACTION.key, targetType, targetId,
metadata })` where the thing happens. An operator finds the rows at
   `GET /admin/audit-logs?action=<key>`. An action nobody declared is **not written**: the kernel's
   own do not compile, and a module's is refused where it would be written, said in the log and
   never thrown into the act. So a typed-out string does not compile either: pass the `key` of the
   declaration. Metadata is ids, counts and flags, never a person's data. The reference module
   records its daily purge.
2. **A report.** `defineReport({...})`, contributed as `reports`, is listed at
   `GET /admin/reports` and run, cached, exported and scheduled by the engine with no route of your
   own. It names two things you declare beside it:
   - a **dataset** (`defineReportDataset`, contributed as `reportDatasets`): the tables it reads,
     keyed `<module id>.<name>`, and how a period that is over can still change. `append_only` with
     the reason, when rows are written once and never revised: nothing is ever invalidated, and a
     call of `reportsChanged` for it is refused. Or `epoch`, with `bumpedBy` naming every function
     that writes the tables: each of them calls `reportsChanged(organizationId, DATASET.key)`, and
     the cached answers are retired. A path you forget serves last month's first answer for a day.
     The reference module's table is revised, so it is an `epoch` dataset and its repository, the
     only file that writes the table, makes the call.
   - a **category** (`defineReportCategory`, contributed as `reportCategories`): the heading it
     stands under, keyed the same way. The kernel's own (`commerce`, `catalog`, `people`, `tax`,
     `operations`) are open to your report as well.

   The report's `permission` is one the permission catalogue declares. That catalogue is still the
   kernel's list: a module gates its report on one of the kernel's (`audit.report` here).

3. **A dashboard tile under a heading of your own.** `defineWidgetCategory({ key:
"<module id>.<name>", label })`, contributed as `widgetCategories`, beside the
   `defineDashboardWidget` that names it. The kernel's fifteen headings are open to your tile too.
4. **A person's file for a record of yours.** Two declarations, and no route of the kernel's:
   - `defineUploadPolicy({ key: "<module id>_<name>", name, description, allowedMimeTypes,
allowedKinds, maxFiles, maxBytes, isPrivate })`, contributed as `uploadPolicies`. `isPrivate`
     is said, never defaulted. The sync writes it as a system policy on install and on every
     upgrade; an operator may tighten it in the panel, and a later sync does not loosen it back.
   - `defineAssetIntent({ key: "<module id>_<record>", description })`, contributed as
     `assetIntents`.

   Your upload route calls `acceptUpload({ body, contentType, originalName, organizationId,
createdById, policyKey: POLICY.key, uploadIntent: assetIntent(INTENT.key, recordId) })`: a
   file of a type the policy refuses is a 422 before anything is stored. Where the record later
   names the asset, `assetReferenceRefusal(asset, assetIntent(INTENT.key, recordId), userId)` is
   `null` only for the same record and the same person, so a file uploaded for one record cannot
   be attached to another. The reference module takes no files; `test/contract/upload-slots.test.ts`
   is this, end to end, for a module made in the test.

A key two modules declare, in any of these lists, stops the boot naming both. That is why a
module's key carries its id.

## 6. A feature flag and a setting

**Reference:** `LOOKUP_FEATURE` in
[`module.ts`](../test/fixtures/modules/metered-lookup/module.ts);
[`settings.ts`](../test/fixtures/modules/metered-lookup/settings.ts).

- **A feature** is a switch an operator turns a part of the product off with:
  `defineFeature({ key, label, description, group, defaultEnabled })` in the definition's
  `features`. Name it on a route group (`feature: "<key>"`) and every route of the group answers 404
  while it is off; name it on a schedule and its runs do nothing. A feature must gate something.
- **A setting** is a value an operator changes in the panel. It is _reference data_: rows every
  instance running the module needs, synced on install and on every upgrade
  (`defineReferenceData`, [`docs/data-lifecycle.md`](data-lifecycle.md)). `converge` names the
  fields the module owns and corrects (a label it reworded); `default` names the ones it fills in
  once (the value, the operator's from then on).
- **Read a setting** with `resolveSettingValues([...keys])` from
  `src/services/settings/setting-resolution.ts`, and treat what comes back as untrusted: a value
  that is not what its type promises is read as the default (`readLookupPricing`).

## 7. An error, in two languages

**Reference:** [`messages/en.ts`](../test/fixtures/modules/metered-lookup/messages/en.ts),
[`messages/fa.ts`](../test/fixtures/modules/metered-lookup/messages/fa.ts).

Throw one of the error classes in `src/utils/app-error.ts` with a **key**, written as a literal
where it is thrown:

```ts
throw new ServiceUnavailableError({ messageKey: "lookups.provider_failed" });
```

The envelope a client receives carries `error.key` (what its code switches on, stable), and
`error.message` (the sentence, in the reader's language). The class decides the status.

The words live in the module's catalogues, one object per locale, contributed as `messages`
(`defineCatalogue({ unit, locale, messages })`). `en` is the baseline; every other locale mirrors it
key for key. Type the others against it so a missing key is a compile error:
`export const fa = {…} as const satisfies Record<keyof typeof en, string>;`, with
`import type { en } from "./en.js"`. A key's namespace, the part before its first dot, has one owner across every unit, so
begin yours with the module's id.

**The module's keys are published, from a list of its own.** `npm run gen:error-keys` reads every
throw in the module's folder (the folder that holds its `module.ts`) and writes two files beside
it: [`error-keys.generated.ts`](../test/fixtures/modules/metered-lookup/error-keys.generated.ts),
the keys alone, and
[`error-keys.json`](../test/fixtures/modules/metered-lookup/error-keys.json), each key with its
status and code, for whoever writes the front end. Hand the first to the definition:

```ts
import { ERROR_KEYS } from "./error-keys.generated.js";

export const lookupsModule = defineModule({
  id: "lookups",
  errorKeys: ERROR_KEYS,
  // …
});
```

**Run the generator before you write that import.** While `module.ts` imports a file the generator
has not yet written, `gen:error-keys` itself fails with `ERR_MODULE_NOT_FOUND`, because it loads
the module to read it. If you wrote the import first, comment it out, run the generator once, and
put it back. Then run it again whenever a throw changes;
`npm run gen:error-keys:check` fails while a list is stale, while a key has no message, and while
the definition does not hand its list over. The core's own list
([`docs/endpoints/error-keys.md`](endpoints/error-keys.md)) is read from the core alone, so the
command changes no file that is not yours. A key the core already lists (a wallet refusal your
code passes on, the default of an error thrown with no key) is not repeated in yours.

**A key you hand the core is declared beside the module.** A value filter's refusal, a guard's
`reasonKey` and the key given to `tooManyRequests` are thrown by the core, where no scan can read
them. List each in `error-keys.declared.ts` beside the `module.ts`, under the seam it travels
through (the names are in
[`src/modules/error-key-seams.ts`](../src/modules/error-key-seams.ts)); the generator puts it in
your list with the status and code the core throws it with, and holds it to the same rules:

```ts
import type { DeclaredErrorKeys } from "../../modules/error-key-seams.js";

export const DECLARED_ERROR_KEYS: DeclaredErrorKeys = {
  tooManyRequests: ["lookups.too_many"],
};
```

The reference module declares its 429 that way:
[`error-keys.declared.ts`](../test/fixtures/modules/metered-lookup/error-keys.declared.ts).

An instance that runs the module publishes its keys with the core's, in `x-error-keys` of its API
document (step 14), and the test helper `expectError` holds every refusal's `error.key` to that
list, yours included: `expectRefusal` in
[`metered-lookup.test.ts`](../test/fixtures/modules/metered-lookup/metered-lookup.test.ts).

## 8. Telling a person something

**Reference:** [`events.ts`](../test/fixtures/modules/metered-lookup/events.ts); `tellThePerson` in
[`lookup.service.ts`](../test/fixtures/modules/metered-lookup/lookup.service.ts).

`defineNotificationEvent` declares what can be said: a key, who it is for, the variables its
template may use, the channels it may go by, and a default subject and body. `channels` takes the
**kind** of a message, in lower case: `"email"`, `"sms"`, `"push"`, `"inbox"` or `"chat"`; or a
shipped provider type, which stands for its kind: `EMAIL_SMTP`, `SMS_TWILIO`, `SMS_IPPANEL`,
`PUSH_FCM`, `WEB_PUSH`, `INBOX`. Prefer the kind: a second SMS gateway then carries the event with
no change. Anything else, `"EMAIL"` for one, is refused at boot as "neither a registered channel
kind nor a registered provider type", and the refusal does not list the valid ones (#1463). Contribute it as
`notificationEvents`, and name it in the module's own catalogue, in each language, for the operator's
screen: `<module>_event.<key>.label`, and `<module>_event.<key>.description` for what sends it and who
receives it. Without them the panel shows the definition's `label` and `description` as they are (#212).
The module's code then only says:

```ts
await notify("lookups.completed", { query, answer }, { user: email, dedupeKey: `lookup:${id}` });
```

A variable is a string, and in an email body it is **HTML-escaped** when the template is filled
(`&`, `<`, `>` and quotes become entities); a subject and a text body, an SMS for one, are not. A
list cannot arrive as markup in an email, so join it into text in the producer (`titles.join("; ")`)
or write the markup in the template and send only the values. An operator rewrites the template and routes the event to channels (email, SMS, the in-app inbox)
in the panel, with no deploy.

**A message that is not `transactional` carries a way out.** `transactional: true` is for a message
about something the person did (a receipt, a code); anything else is held to consent, and the
definition must list `unsubscribeUrl` among its `variables` and render `{{unsubscribeUrl}}` in the
body of each default copy, or the boot refuses it. The producer does not build that link: `notify`
mints one for each recipient, when it is told the API's own address with the `unsubscribeBaseUrl`
option, and a non-transactional send without that option reaches nobody.

```ts
import { apiBaseUrl } from "../../services/notifications/api-base-url.js";

await notify("lookups.digest", { titles }, { user: email, unsubscribeBaseUrl: apiBaseUrl() });
```

Do not mark a message `transactional` to get past the check: it is a legal answer about the
message, not a switch (`events/define.ts`). `notify` never throws into its caller, so a slow channel cannot fail
the request that caused it. `dedupeKey` makes a retried producer tell once.

## 9. Work on a clock: a queue, a worker, a schedule

**Reference:** [`jobs.ts`](../test/fixtures/modules/metered-lookup/jobs.ts).

```ts
workers: [{ queue: "lookups", start: startLookupWorker }],
schedules: [{ key: "purge-old-lookups", queue: "lookups", install: installLookupPurge, feature: "lookups" }],
```

`start` returns a BullMQ `Worker`; `install` calls `upsertJobScheduler` and runs at every worker
start, so it must be idempotent. A schedule names the `feature` it serves (its processor returns
first on `skipWhenFeatureOff(job)`) or says in `alwaysRuns` why it runs regardless. A queue's name
is a Redis key with one owner: never rename it. The API process never runs a job; test the function
the job calls, and the queue itself only where the queue is the thing under test.

## 10. Charging the wallet for a call

**Reference:** [`kinds.ts`](../test/fixtures/modules/metered-lookup/kinds.ts); `runLookup` in
[`lookup.service.ts`](../test/fixtures/modules/metered-lookup/lookup.service.ts). The contract is
[`docs/wallet.md`](wallet.md#the-contract-for-another-module-walletapi-experimental-since-200).

A table of yours that stores the price in a column `currencyCode` owes the kernel a
`currencyUses` check ([step 3](#3-a-table)); the gate fails without it.

Declare `dependsOn: ["wallet"]`, and each **kind of entry** the module writes:
`defineWalletEntryKind({ key, label, direction, labelKey })`, contributed as a strategy. An entry of
a kind nobody declared is refused.

Then, in this order: write your own record, and charge for it with `walletApi.withCharge`:

```ts
const answer = await walletApi.withCharge(
  {
    owner: { userId },
    currencyCode,
    amountMinor: price,
    kind: "lookup_fee",
    reference: { type: "lookup", id: lookup.id }, // your record
    idempotencyKey: `lookups:${lookup.id}`, // begins with your module's name
  },
  () => provider.find(query),
  { timeoutMs: 15_000 },
);
```

The price is **held**, the work runs, and the money is taken only if the work answered. A provider
that throws, or outlives the timeout, costs the caller nothing: the hold is released. A process
that dies in the middle leaves a hold the wallet's sweep gives back, not a debit nobody can explain.
The wallet's own refusals pass through to the client as they are:
`wallet.insufficient_funds` and `wallet.frozen` are 409, and a person with no wallet in the
currency is **404** `wallet.no_wallet`.

**When there is no outside work to wait for**, charge in your own transaction instead:
`walletApi.chargeInTx(tx, input)`. Your row and the debit commit together or not at all, and
nothing is held. `input` has the same six fields.

```ts
await prisma.$transaction(async (tx) => {
  const request = await tx.lookupsRequest.create({ data: { userId, query, priceMinor: price } });
  await walletApi.chargeInTx(tx, {
    owner: { userId },
    currencyCode,
    amountMinor: price,
    kind: "lookup_fee",
    reference: { type: "lookup", id: request.id },
    idempotencyKey: `lookups:${request.id}`,
  });
});
```

Use `withCharge` when something slow or fallible stands between the request and the answer (a
provider); use `chargeInTx` when the charge is the only thing that can fail. The other `…InTx`
functions are in [`docs/wallet.md`](wallet.md#the-contract-for-another-module-walletapi-experimental-since-200).

Never compute a price on the client's word. The reference reads it from a setting at the moment of
the call and stores it on the row, because the setting may change.

**The `wallet` feature is off on a new instance** (`defaultEnabled: false`): its panel and
`/me/wallets` answer 404 until an operator turns it on (the panel's features page, or
`PATCH /admin/features/wallet`). `walletApi` does not ask, so your charge runs, but nobody can put
money in a wallet to pay it. Write that step in your project's install notes.

## 10b. An answer that arrives in pieces

**Reference:** [`stream.ts`](../test/fixtures/modules/metered-lookup/stream.ts) (the kind, the job's
work, the backstop); `startStreamedLookup` in
[`lookup.service.ts`](../test/fixtures/modules/metered-lookup/lookup.service.ts);
[`queue.ts`](../test/fixtures/modules/metered-lookup/queue.ts); the cases in
[`streamed-lookup.test.ts`](../test/fixtures/modules/metered-lookup/streamed-lookup.test.ts). The
layer is [`docs/realtime.md`](realtime.md#for-a-module).

Some work answers over many seconds, a piece at a time. Do not produce it inside the request: a
closed tab, a dropped network or a deploy of the API would end it, and the money held for it would
have nobody to resolve it. **The request starts it; a job produces it; the client reads a stream.**

Declare the kind of stream, once, and contribute it (`streamKinds`):

```ts
export const LOOKUP_ANSWER = defineStreamKind({
  key: "lookups.answer", // <your module>.<subject>
  since: "2.0.0",
  description: "A streamed lookup's answer as it is produced.",
  audience: {
    type: "authorize",
    authorize: async (subject, topicId) => ownsLookup(subject, topicId),
  },
  events: {
    delta: {/* text */},
    done: {/* cost */},
    stopped: {/* cost */},
    failed: {/* errorKey */},
  },
  terminal: ["done", "stopped", "failed"],
  retention: { maxEvents: 500, ttlSeconds: 3600 },
  slowConsumer: "disconnect",
  coalesce: { event: "delta", merge: (a, b) => ({ text: a.text + b.text }) },
});
```

The route, in this order: count the start and take the person's lock (below); write your record;
**hold** the most the answer can cost (`walletApi.hold`, with `expiresInMs` longer than every run
of the job together); enqueue the job; answer 202 with the record and the topic. `streamTopic(request, reply, topic)` answers with the
stream itself where the client sent `Accept: text/event-stream`.

The job:

```ts
const writer = realtimeApi.writer(topic);
for await (const piece of provider.stream(query, writer.stopRequested)) {
  if (writer.stopRequested.aborted) break;
  await writer.write("delta", { text: piece }); // awaited: the log is the back-pressure
}
await walletApi.capture(holdId, { amountMinor: cost }); // what it did cost, never more than the hold
await completeLookup(id, { status: "DONE", answer, costMinor: cost }); // the row is the source of truth
await writer.end("done", { costMinor: cost, currencyCode });
```

The money, the row, then the reader: a client that reads the row when it is told `done` finds it
final. Four things the reference shows, each with its test:

- **A stop is a request.** `POST …/stop` calls `realtimeApi.requestStop(topic)`. Nothing interrupts
  the job: it reads `writer.stopRequested` between two pieces, hands it to its provider, takes the
  cost of what was produced and ends the topic with `stopped`.
- **A failure costs nothing.** On the last attempt the job releases the hold, marks the row and
  ends the topic with `failed` and an error key.
- **A retried job starts over, on a topic of its own.** A reader may already hold the first half,
  and a provider asked twice gives two answers. The run that failed ends its topic; the next writes
  the whole answer to the next attempt's topic, which the record names.
- **A job that dies leaves a hold, and the wallet tells you.** Its sweep gives the hold back and
  states `wallet.hold.expired`; handle it (`defineEventHandler`, contributed in `eventHandlers`) to
  mark your record and end the topic, or a reader waits for an answer that is not coming.

**One answer at a time for a person** is the kernel's lock (step 4), and it crosses from the
request to the job:

```ts
// the request, before the record is written
const lock = await limitsApi.acquire(answeringLock(userId), { ttlMs: STREAM_LOCK_MS });
if (!lock) throw new ConflictError({ messageKey: "lookups.already_answering" }); // 409
const lookup = await insertLookup({ …, lockToken: lock.token });

// the job: take it over by the token, make it last one run, give it up at the end
const lock = limitsApi.resume(answeringLock(lookup.userId), lookup.lockToken);
await lock.extend(STREAM_LOCK_MS); // false: it ran out while the job waited. Produce anyway.
// … the answer, the capture, the row …
await lock.release();
```

Release it wherever the record ends: the job's last line, its last failure, the handler of
`wallet.hold.expired`, and the request's own `catch` when the hold or the enqueue failed. A job
that died releases nothing, and the lock's lifetime ends it. The lock is a courtesy and the hold
is the guarantee: if the lock ran out in a long queue and a second answer started, each of the two
is held for and paid for once, by its own idempotency key. A release is by token, so the first
job ending does not free the second's lock.

The stream is a hot cache with an hour's memory. Your record holds the whole answer, and your
`GET` for it is what a client reads when it is told `rt.reset` or arrives late.

## 11. A slot of your own, with two providers

**Reference:** [`providers.ts`](../test/fixtures/modules/metered-lookup/providers.ts).

When somebody else's service does the work and which service is an operator's choice, declare a
**strategy slot**: `defineStrategySlot<T>({ id, since, description, defaultKey, implements,
contractTest })`, contributed as `strategySlots`. Ship the providers you have as `strategies`, one
of them with **no network** (the reference's `echo`), so every test and every demo runs offline.
Read the one a setting names with `strategyFor(slot, key)`, and refuse cleanly when the key names
nothing.

`contractTest` is a file of yours (`test/projects/<name>/…`) that must exist and must write the
slot's `id` out as a string, as the reference's test does (`expect(LOOKUP_PROVIDERS.id).toBe(…)`):
the core's catalogue test reads the file for it and refuses the slot when it is missing.

**A provider that calls an outside service goes out through
[`src/lib/http/safe-fetch.ts`](../src/lib/http/safe-fetch.ts), and no other way.** `safeFetch(url,
{ method, headers, body, readBody: true, timeoutMs })` checks the address every hop resolves to
against the private and metadata ranges, so a URL an operator or a client typed cannot reach the
machine's own network. It answers `{ status, body, … }` (`body` only with `readBody`) and throws
`OutboundRefusedError` for what it refused; a 4xx or 5xx is an answer, not a throw. A raw `fetch`
in `src/projects/` fails the project gate (`safe-fetch.test.ts`, "no raw fetch outside the
boundary"). The offline provider needs none of this, which is why the slot ships one.

Another module adds a provider by contributing a strategy to your slot; no file of yours changes.
Keep a provider's secrets in settings or the environment, never in the row a client can read, and
never log what a client sent to be verified.

## 12. Reference data and a recipe

**Reference:** [`settings.ts`](../test/fixtures/modules/metered-lookup/settings.ts),
[`recipes/lookup-pricing.recipe.json`](../test/fixtures/modules/metered-lookup/recipes/lookup-pricing.recipe.json).

Two different things ([`docs/data-lifecycle.md`](data-lifecycle.md)):

- **Reference data** is what every instance running the module needs to work (its settings, its
  system rows). Synced by `quarkino install` and every `quarkino upgrade`; never optional.
- **A recipe** is optional starter content an operator applies by name and can take back
  (`npm run data:recipe`): a `*.recipe.json` imported into the definition and contributed as
  `recipes`, requiring the module in `requires.modules`.

Demo accounts and sample records are a recipe's, marked `"demo": true`. They are never reference
data: an instance must be able to go to production without them.

## 13. Tests

**Reference:**
[`metered-lookup.test.ts`](../test/fixtures/modules/metered-lookup/metered-lookup.test.ts).

Tests run on a real PostgreSQL and a real Redis (`docker compose up -d`, then `npm test` or
`npx vitest run <file>`). The test database is not the development one: the suite's global setup
creates `quarkino_core_test` on the same server as your `DATABASE_URL` (or the database
`TEST_DATABASE_URL` names), applies the migrations to it, and resets it between cases, so nothing
of the development data is touched. Run `docker compose up -d` and have `.env` first; there is
nothing else to create. What a project's tests look like:

- **Compose what you name**: `buildApp({ modules: ["wallet", yourModule] })`, then
  `app.inject(...)`. Compose **without** the modules you do not depend on; that is how you learn
  you do not depend on them.
- **Assert the database, not only the answer.** A test that checks a 201 passes against a handler
  that charged twice. After a refusal, assert that nothing was written.
- **The refusals are the tests that matter**: somebody else's record (404), a stray property (400),
  no session (401), a role without the capability (403), the feature off (404).
- **A new capability is on no role until the roles are synced.** A test that signs in as an operator
  of your panel first runs `await syncReferenceData(prisma, { modules, only:
["authz.system-roles"] })` (as the reference test's `beforeEach` does), the step an instance takes
  on install and upgrade (step 5). Without it the panel answers 403 and its navigation item is
  missing.
- `test/helpers/actors.ts` makes signed-in people and operators; `test/helpers/db.ts` resets the
  database between cases.
- A table an organisation owns (`scoped()` in its model declaration) owes a row to the **leakage
  matrix** (`test/helpers/leakage/`), which proves one organisation's operator cannot read
  another's row through any list.
- **An audit row is asserted like any other write**: `prisma.auditLog.findMany({ where: { action:
THE_ACTION.key } })`, and that the act which recorded nothing wrote none. The reference
  module's purge test does both.
- **A report is asserted by what it does twice.** Run it for a period that is over, run it again
  and read `cache.cached`; then write through the path your dataset names and run it a third time:
  the answer is computed again and counts the new row. That third run is the test of `bumpedBy`.
  Redis outlives the database reset, so start each case from a write, which bumps.
- A module's upload policy is a row the reset drops with every other policy that is not the
  kernel's: sync it in the case that needs it (`syncReferenceData(prisma, { modules, only:
["media.upload-policies"] })`).
- `npm run typecheck`, `npm run lint` and `npm run format:check` are part of every commit's check.

## 14. The API document and a typed client

The instance serves its OpenAPI 3.1 document at `/docs/json` (and a browsable copy at `/docs`),
generated from the route schemas of the modules that are enabled, yours included. Generate your
front end's client from it; `openapi-typescript` and `@hey-api/openapi-ts` both accept the document
([`docs/api-versioning.md`](api-versioning.md)). The `operationId` of each route is the client's
function name, which is why step 4 asks for one. Its `x-error-keys` lists every `error.key` the
instance can answer with: the core's, and those of each enabled module of yours (step 7).

The project keeps that document of its own instance in the repository:
`npm run project:openapi` writes `docs/projects/openapi.json` for the modules `projects/project.json`
names, the core's routes with yours, and `npm run project:openapi:check` (a step of the project
gate) fails, naming each operation, when a route changed and the file did not. Commit it with the
change. A merge request's `spec:diff` compares it with the merge request's base, so a change that
breaks what your clients call is refused unless it is labelled `breaking-change`; that includes a
core release you take, because the document is the whole instance's.

`npm run project:client` proves the document generates a TypeScript client that compiles under
`strict` (another step of the project gate), and `npm run project:client -- --out <dir>` keeps that
client for a TypeScript front end: functions named by each route's `operationId`, over `fetch`. It
is generated, never committed. A front end in another language generates its own from the
document.

Two things a client of an app relies on, both in
[`docs/api-contract-standards.md`](api-contract-standards.md):

- **Sessions by token**: a client that is not a browser sends `X-Session-Transport: token` at
  sign-in and receives the tokens in the body (section 9). Cookies stay the default.
- **The minimum client version**: an instance can refuse a build of the app that is too old to be
  safe, with an answer the app turns into an "update required" screen.

## 15. Deploying

[From a laptop to production](handbook/laptop-to-production.md) has the whole path: the project's
pipeline, its image and version, the first install, and deploying from the pipeline. Three things
it says that differ from installing the core:

- The instance runs **your project's image**, by digest, never the core's: the core's image does
  not carry your modules.
- Nothing reads `projects/project.json` at run time. The bundle's `.env` leaves `QUARKINO_MODULES`
  unset, which runs every module the image carries; to run what `modules` names, write the same
  list there (`QUARKINO_MODULES=wallet,lookups`). The API and the worker carry the same list.
- A person signs in with a one-time code sent through the mail relay of
  [`docs/install.md`](install.md) (which says what the relay must offer). Without one, no person can
  sign in to try your `me` routes; an operator reaches a person's routes in three calls, as the
  signed-in owner: `POST /me/security/step-up` (the password, or a second-factor code), then
  `POST /admin/users/` to create a customer, then `POST /admin/users/:id/impersonate`. The session
  that answers is that customer's.

## 16. Taking a core release

[Taking a core release](handbook/taking-a-core-release.md) has the whole cycle: reading the
release's notes, rebasing or merging, the three conflicts and their recipes, regenerating, and
upgrading each instance. In short:

```bash
git fetch core --tags
git rebase --onto <tag> <old tag>   # or merge, if your default branch refuses a force push
# move "core" in projects/project.json to <tag>, in the same commit
npm ci && npm run prisma:generate
npm run project:check
npm run project:gate
```

What a release may change under you is said in advance ([the contracts](handbook/contracts.md),
[`docs/support-policy.md`](support-policy.md)).

**When the core lacks what you need**, do not work around it in a core file. Open an Extension
request: the core adds the point, with a contract test, and your module uses it by its id.
