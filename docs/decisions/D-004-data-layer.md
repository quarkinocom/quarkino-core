# D-004 — The data layer: who owns a table, which way a key points, and how migrations change

- **Status:** accepted. D73.1–D73.5 were approved by the owner with the M73 breakdown on 2026-09-28.
  D73.6–D73.8 were taken at the M73 pre-check on 2026-09-29, on the owner's standing mandate to
  decide what the product and technical lenses can settle, and are read in the M73 merge request.
- **Author:** Quarkino Core maintainers
- **Date:** 2026-09-29
- **Issue:** #1202 · **Milestone:** M73, T73.1
- **Breakdown:** `docs/milestones/M73-data-layer-and-squash.md` keeps the options and the evidence
  each decision was taken on. This document keeps the decisions, their reasons, and the check that
  holds each one.

## The question

Since M72 every table has an owner: the kernel, or one of the modules (`modelOwner`,
`src/services/authz/scoped-tables.ts`). The owners share one database and one migration history.
So: how does a module add tables, and extend the kernel's, without the kernel coming to depend on
it? Which way may a foreign key point? How does the database, rather than a service, keep a row of
one organisation from joining a row of another? And how does a migration history that has grown
task by task become something an installed instance can be upgraded along?

Evidence is marked **[measured]** (this repository, with the command or test that measures it),
**[cited]** (a linked source), or **[inference]** (reasoning from those, nothing more).

## The schema today

**[measured]** at the commit this document lands in, by
`test/contract/data-layer-references.test.ts` (which reads the schema's relation fields through
`foreignKeysInSchema`, `src/data/models/references.ts`) and the owners T72.7 declared:

- 219 models: kernel 87, content 41, commerce 77, engagement 14.
- 319 foreign keys. By the owner of the table holding the key and the owner of the table it
  points at:

  | From ↓ / to → | kernel | content | commerce | engagement |
  | ------------- | -----: | ------: | -------: | ---------: |
  | kernel        |     91 |       1 |        1 |          0 |
  | content       |     13 |      45 |        2 |          0 |
  | commerce      |     35 |       6 |       96 |          0 |
  | engagement    |     17 |       3 |        0 |          9 |

- Modules point at four kernel tables, and no others: `User` (35 keys), `Organization` (24),
  `Asset` (5) and `SavedView` (1). Of these, only `Asset` belongs to an organisation; the other
  three are instance-global (`global_`).
- The kernel's models carry 65 back-relation fields naming module models. Prisma declares both
  sides of a relation; the side without `fields: [...]` holds no column and is not a key.
- The module dependency graph (`dependsOn` in each manifest): content depends on nothing, commerce
  and engagement each depend on content.

## The decisions

Each rule names the check that holds it and the task that builds the check. A rule with no check
is marked **review only**, and says why.

1. **One schema, split by owner (D73.1).** `prisma/schema/kernel/<domain>.prisma` and
   `prisma/schema/<module>/<domain>.prisma`. The split is physical only: one client, one migration
   history, relations crossing files freely, which is Prisma 7's model. _Enforced by T73.2: the
   config points at the folder, and `test/contract/model-slots.test.ts` fails unless the generated
   client, every `.prisma` file under `prisma/` (reached by the config or not) and the model
   registries name the same models, and unless each model sits in its owner's folder (the
   silent-ignore trap, prisma#28673). Every reader of the schema goes through
   `readSchemaSources()` (`src/data/models/schema-source.ts`)._
2. **A module's new tables carry its id as a prefix (D73.2 rule 1)**, `commerce_…`, from the
   squash on. The 219 existing tables keep their names: renaming them buys nothing and costs every
   open branch. _Enforced by T73.3, `db:check` invariant 8: a table a `<module>__` migration
   creates is named `<module>_…`._
3. **A module never `ALTER`s a kernel table (D73.2 rule 2).** It extends a kernel entity with a
   1:1 extension table or a link table with real foreign keys (templates below). _Enforced by
   T73.3, `db:check` invariant 8: a `<module>__` migration never alters a table `modelOwner` gives
   to the kernel._
4. **The kernel never holds a foreign key to a module's table (D73.2 rule 3).** The rule is about
   the direction of the key, not the relation: the 65 back-relations are not keys. Two such keys
   exist today and are recorded exceptions (below, D73.8). _Enforced by
   `test/contract/data-layer-references.test.ts` on the schema (this task), and by T73.3's
   `db:check` invariant 8 on the migrated database's catalogue. Both read one exception list,
   `REFERENCE_EXCEPTIONS`._
5. **A module references another module's table only along a `dependsOn` edge (D73.7)**, direct or
   through another module. Today nine keys do (commerce → content ×6, engagement → content ×3), and
   one pair runs against the edge: `DownloadGrant`, a content table, points at commerce's `Order`
   and `OrderLine`, while commerce depends on content. That pair is a recorded exception. The data
   contract (rule 7) stays the kernel's promise to modules; module-to-module references are
   governed by the dependency graph, not by `@contract`. _Enforced as rule 4._
6. **Disabling a module never drops a table (D73.2 rule 4).** Its tables and rows stay, so turning
   it back on loses nothing. _Held by structure: every module's migrations are in the one history
   (rule 1), which is applied whatever the selection, and no code path drops a table. **Review
   only** beyond that, because there is nothing a module could call to drop one._
7. **A tenant-scoped module table points at a tenant-scoped kernel row with a composite key (D73.2
   rule 5).** It carries `organization_id NOT NULL` and
   `FOREIGN KEY (organization_id, parent_id) REFERENCES <kernel table> (organization_id, id)`, so
   the database itself refuses a row that joins organisation A's record to organisation B's. The
   rule applies to tables created after the baseline (T73.6); the existing keys are held by the
   application, as "Composite keys: which kernel tables are targets" records. When the parent is instance-global (`users`,
   `organizations`, `saved_views`), it carries no `organization_id`, and the key is a plain one.
   _Enforced by T73.4: the data contract lists the kernel columns a module may reference
   (`/// @contract`, generated into `docs/data-contract.md`, `gen:data-contract:check`), the
   `UNIQUE (organization_id, id)` a composite key needs is added in one expand migration, and a
   test shows Postgres refusing a cross-organisation row (SQLSTATE 23503,
   `test/integration/data-contract-composite-key.test.ts`). A `REFERENCES` in a `<module>__`
   migration to a kernel column not marked `@contract` is a `db:check` warning before 1.0 and a
   failure once `RELEASED.lock` exists (invariant 8), and the generator refuses `@contract` on a
   model a module owns._
8. **No entity-attribute-value tables, and no `custom_fields jsonb` on kernel tables until a
   consumer needs one (D73.2 rule 6).** 1:1 extension tables are the sanctioned way to add columns
   to a kernel entity. The trigger for revisiting: _the second project that needs untyped per-row
   fields on a kernel entity_ (the rule of three). **Review only:** a column's type is not
   something a check can judge.
9. **Migrations: squash freely before 1.0, append only after it (D73.3).**
   - Before 1.0 the history is squashed twice: here (T73.6) and at the 1.0 gate (M75 T75.2).
     _Enforced by T73.5: `npm run squash:build` writes the baseline only once it rebuilds the
     chain's database in every catalogue class, and `npm run squash:verify` proves it again from
     scratch: the catalogue by name and definition, a normalised `pg_dump`, and, after install, the
     same reference rows (`scripts/db/squash/`; `test/integration/squash.test.ts` names each object
     class a baseline can lose). The catalogue, not Prisma's diff, is the comparison: the diff does
     not see an enum's label order, NOT NULL on a list column, or `NULLS NOT DISTINCT`._
   - From 1.0 released migrations are immutable: `prisma/migrations/RELEASED.lock` lists each one's
     name and sha256. _Enforced by `db:check` invariant 5 (T73.3), with the lock created by M75
     T75.2._
   - A minor release carries expand-only migrations. A destructive statement (`DROP COLUMN` or
     `TABLE`, `RENAME`, `SET NOT NULL` on existing data, a type change) ships at least one release
     after the code stopped using the old shape, and carries `-- contract-of: <version>`.
     _Enforced by `db:check` invariant 6: a warning before 1.0, a failure after._
   - A migration that rewrites a table ends with `ANALYZE <table>`. _Enforced by `db:check`
     invariant 7._
   - After 1.0 a squash happens only at a major version, behind a required upgrade stop, so every
     instance has applied the squashed range before its files disappear. _Held by M74's upgrade
     paths (D74.4, [D-005](D-005-versions-and-upgrades.md) §4: crossing a major requires a stop
     at the previous major's last minor, and preflight reads the policy); **review only** for the squash itself, which is a deliberate
     act of the release._
10. **The squash recreates the databases that hold this history (D73.4).** Every database on port
    5435 is enumerated and accounted for, `quarkino_core` is dumped before it is dropped, and
    `ENCRYPTION_KEY` is rotated after the baseline is deployed and before anything is installed.
    _A one-time act: T73.6 AC7 and AC8._
11. **Prisma stays on 7 for 1.0 (D73.5)**, pinned to one exact version for all three packages.
    _Enforced by `test/unit/prisma-pin.test.ts` (T73.8), which also refuses a Prisma call through `npx` or `npm exec` without `--no`, the form that
    could fetch a version from the registry._ The revisit conditions are below.
12. **Tests of a squashed chain are converted or retired (D73.6).** A test whose subject survives
    the squash (a constraint, index, trigger, row or column that still exists) is converted to
    assert that property against the baseline or the catalogue. A test whose subject is a
    transformation the squash removes (an intermediate migration's backfill of rows a fresh install
    never has) is retired. _Held by T73.6 AC9: every retired case is listed, with its reason, in the
    merge request's record. **Review only** for the judgement between the two._

### The extension-table and link-table templates

A module adds columns to a kernel entity with a table it owns, keyed by the kernel row. In
`prisma/migrations/20261015120000_loyalty__member_ext/migration.sql`, whose first line is the
header `db:check` invariant 4 requires:

```sql
-- depends-on: 00000000000000_baseline
CREATE TABLE "loyalty_member_ext" (
  "user_id"    TEXT PRIMARY KEY REFERENCES "users" ("id") ON DELETE CASCADE,
  "tier"       TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

`users` is instance-global, so the key is a plain one. For a tenant-scoped kernel row the
extension carries the organisation and the composite key
(`20261015130000_gallery__asset_ext`):

```sql
-- depends-on: 00000000000000_baseline
CREATE TABLE "gallery_asset_ext" (
  "asset_id"        TEXT PRIMARY KEY,
  "organization_id" TEXT NOT NULL,
  "credit"          TEXT,
  FOREIGN KEY ("organization_id", "asset_id")
    REFERENCES "assets" ("organization_id", "id") ON DELETE CASCADE
);
```

A many-to-many between a module's table and a kernel one is a link table with a real foreign key
on each side, named for the module (`<module>_<a>_<b>`), and, when both sides are tenant-scoped,
the same composite key. **[measured]** An insert pairing organisation B with organisation A's
asset fails in Postgres with SQLSTATE 23503 (`test/integration/data-contract-composite-key.test.ts`,
T73.4), and without the `UNIQUE (organization_id, id)` the key cannot even be declared (42830).

## Recorded exceptions

The foreign keys that break rule 4 or rule 5 today. Each is frozen: `REFERENCE_EXCEPTIONS` in
`src/data/models/references.ts` holds exactly these, a new breach fails naming its key, and an
exception whose key has gone fails until it leaves the list. None is removed in M73: removing a
key without the inversion M76 designs would trade integrity for a rule, and M73's work is the
conventions and the squash (D73.8).

| Foreign key                                    | Direction          | Decision | Why it exists                                                                                                            | Removed by |
| ---------------------------------------------- | ------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------ | ---------- |
| `PendingErasure.legalDocument → LegalDocument` | kernel → commerce  | D73.8    | An erasure request a retention obligation postpones names the fiscal document holding it back (GDPR Art. 17(3)(b), M40). | M76 T76.2  |
| `DownloadGrant.order → Order`                  | content → commerce | D73.7    | A grant that was bought, rather than given through a lead form, names the order that issued it.                          | M76 T76.2  |
| `DownloadGrant.orderLine → OrderLine`          | content → commerce | D73.7    | And the order line, which keeps one grant per line, field and item.                                                      | M76 T76.2  |

**[inference]** The first is the kernel serving one module's data from a kernel feature
(erasure); M76 T76.2 turns it into a slot the module fills. The `DownloadGrant` pair is the
content module carrying a commerce concern, and moves to commerce, or to a link table commerce
owns, along the edge. **[measured]** A fourth, `TranslationJob.entry → Entry` (kernel → content,
D73.8), left the list at M76 T76.2 (#1288): machine translation of entries is content's, so
content declares the job and the key is within content.

## Composite keys: which kernel tables are targets

The kernel scopes 16 models to an organisation **[measured]** (`KERNEL_TABLE_SCOPE`; 20 at M73,
before M76 T76.2 gave machine translation's four to content). Six inherit their organisation
through a parent and carry no `organization_id`: `Attachment` (through `Asset`),
`ExportScheduleRun`, `ReportScheduleRecipient`, `ReportScheduleRun`, `TransferRowError` and
`TransferTouchedRecord`. A module table that needs one of them references its scoped parent, which
is where the organisation is. The other ten carry their own `organization_id NOT NULL`, and none
has `UNIQUE (organization_id, id)` today.

### The kernel's directly scoped tables

| Model                    | Composite-key target | Why                                                                                                                                                                                                                                                                                                                |
| ------------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Asset`                  | yes (T73.4)          | Tenant-scoped module tables point at it today: `UgcPost.attachment` and `CaseDocument.asset`. The application binds them (the upload intent, `assetReferenceRefusal`; a case document's asset is created in the case's organisation); rule 7 moves the guarantee into the database for the tables that come after. |
| `Department`             | yes (#182)           | The helpdesk's conversations route to one: `helpdesk_conversations (organization_id, department_id)` references `departments (organization_id, id)`, so the database refuses a conversation routed to another organisation's team.                                                                                 |
| `ExportDestination`      | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |
| `ExportSchedule`         | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |
| `Membership`             | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |
| `OrganizationInvitation` | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |
| `OrganizationSetting`    | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |
| `PersonIntroduction`     | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |
| `ReportSchedule`         | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |
| `StorefrontKey`          | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |
| `TransferJob`            | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |
| `UploadGrant`            | no                   | No module table points at it.                                                                                                                                                                                                                                                                                      |

A "no" is today's answer, not a refusal. The day a module's table needs one of them, the column is
marked `@contract` and the unique constraint is added in an expand migration, as T73.4 does for
`Asset`. The test fails if a tenant-scoped module table comes to point at a row marked "no".

## Prisma 7, and when to look at Prisma 8

**[cited]** Prisma 8 was announced in early access on 2026-05-22 with the words _"Prisma 8 is not
production-ready yet. Prisma 7 is still the right choice for production applications today"_
([Prisma blog](https://www.prisma.io/blog/prisma-next-early-access-write-your-contract-prompt-your-agent-ship-your-app)).
Its roadmap aimed at Postgres general availability in June–July 2026
([roadmap](https://www.prisma.io/blog/prisma-next-roadmap)); **[measured]** on 2026-09-27 npm's
`latest` tag pointed at `8.0.0-rc.17` (research notes of that date; T73.8 re-checks it).

Revisit at M77, or earlier when all of these hold:

1. Prisma calls Prisma 8 production-ready for PostgreSQL.
2. It supports, unchanged or with a documented replacement, what this code uses **[measured]** in
   `src/` (the generated client excluded): interactive transactions (`$transaction(async …)`, 119
   calls) and batched ones (`$transaction([…])`, 78); atomic `increment` and `decrement` updates
   (35 uses, in 20 files); raw SQL (`$queryRaw…` 85 and `$executeRaw…` 52 calls, in 67 files,
   with `Prisma.sql` 212 times); and the `@prisma/adapter-pg` driver adapter.
3. If per-module migration histories are wanted, its documentation says one application may have
   more than one "contract space" (the report found it silent on that).

The breakdown also named `$extends` and transaction isolation levels. **[measured]** Neither is used
in `src/` today, so neither is a condition; they become one the day the code uses them.

## What the wider practice says

- **Composite keys for tenancy.** Ecto's guide to multi-tenancy with foreign keys adds the
  organisation to the key so that _"comments point to posts which point to orgs, where all
  `org_id`s match"_, and notes that the referenced pair must be unique first
  ([Ecto](https://ecto.hexdocs.pm/multi-tenancy-with-foreign-keys.html)). → rule 7, and T73.4's
  unique constraints.
- **Foreign keys between modules, and the argument against them.** Writers on modular monoliths
  often advise against keys between modules' tables, so a module can later move to its own
  database; one notes that _"removing the foreign keys when extracting tables is not a problem"_
  ([Milan Jovanović](https://www.milanjovanovic.tech/blog/modular-monolith-data-isolation)). Here a
  module is a unit of composition, not of distribution (D-002 rule 1), and one transaction boundary
  is what the race discipline relies on. So keys stay, for the integrity they give, and rules 4 and
  5 constrain their **direction** instead: a key may point only where the code may depend. **[inference]**
  If a module ever does leave for its own database, the keys it must drop are exactly the ones
  across its boundary, which this document's rules keep few and one-directional.
- **Table prefixes for modules.** Rails engines namespace their tables (`blorgh_articles`)
  ([Rails](https://guides.rubyonrails.org/engines.html)). → rule 2.
- **Entity-attribute-value** is a named antipattern: it gives up types, constraints and keys for
  flexibility ([SQL Antipatterns](https://pragprog.com/titles/bksap1/sql-antipatterns-volume-1/),
  the chapter of that name). → rule 8, and the rule of three for its trigger
  ([rule of three](<https://en.wikipedia.org/wiki/Rule_of_three_(computer_programming)>)).
- **Squashing.** Prisma's own procedure regenerates one migration from the schema and warns that
  hand-written SQL is not retained
  ([Prisma](https://www.prisma.io/docs/orm/prisma-migrate/workflows/squashing-migrations)); Django
  deletes squashed migrations only once every installation has applied them
  ([Django](https://docs.djangoproject.com/en/5.2/topics/migrations/)). → rule 9, and why T73.5
  compares the catalogue rather than trusting the diff.
- **Destructive changes after the code moves on.** GitLab runs them as post-deployment migrations
  ([GitLab](https://docs.gitlab.com/development/database/post_deployment_migrations/)); rule 9
  gets the same guarantee from one release of delay, with no second runner.
- **Rewrites discard statistics.** PostgreSQL drops a column's statistics on `SET DATA TYPE`
  ([PostgreSQL 17](https://www.postgresql.org/docs/17/sql-altertable.html)), and this repository
  has been bitten by it. → rule 9's `ANALYZE`.

## What this document does not decide

- **How a project module's migrations get their timestamps**, when it lives outside this
  repository: spike S1 in M77.
- **Postgres schemas per module** (`commerce.*`): IDEA-73.1, not taken.
- **Where the three recorded exceptions go**: M76 T76.2 designs the inversion.
