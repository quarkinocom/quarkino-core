# Migrations

How to write a migration in this repository, what `npm run db:check` holds it to, and how the
history is squashed. The rules are [D-004](decisions/D-004-data-layer.md)'s; this page is how to
follow them. A module's tables may point only at the kernel columns
[`docs/data-contract.md`](data-contract.md) lists.

The SQL in the blocks marked as examples is read and run by `test/unit/migrations-page.test.ts`
and `test/integration/migration-patterns.test.ts`, so what this page shows is what passes.

## Writing a migration

### Draft it with `npm run db:migration`

```sh
npm run db:migration -- add_loyalty_points                     # a kernel migration
npm run db:migration -- loyalty_points --module commerce       # a module's
```

It builds the folder into a disposable database (`<db>_dbcheck_draft`), asks Prisma what would take
that database to `prisma/schema/`, sets aside what the schema cannot express (the list `db:check`
keeps), and writes the rest into `prisma/migrations/<timestamp>_[<module>__]<name>/migration.sql`.
It applies nothing, and it adds the draft's line to `prisma/migrations/RELEASED.lock`. Then:

1. change `prisma/schema/` first, if the migration changes what it declares, and draft after;
2. add what the schema cannot declare (below) to the draft, by hand;
3. `npm run db:lock` once the SQL is final, which writes the migration's sha256 into the lock, and
   `npm run db:check`, which must pass before the commit;
4. `npm run prisma:generate`, and `npm run prisma:deploy` to apply it to your development database;
5. add an upgrade note of `kind: migration` (docs/upgrade-notes/README.md): `release:hygiene` fails
   a merge request that adds a migration without one.

The timestamp is the current UTC time, or one second after the folder's last migration when that
sorts later: a new migration must run after every migration already there, whatever the clock says.
A module's draft starts with its `-- depends-on:` header.

### Why not `npm run prisma:migrate`

`npm run prisma:migrate` is `prisma migrate dev`. Do not use it to write a migration here:

- It writes **every** statement Prisma's diff holds into the new migration, and that includes the
  ones that undo what the schema cannot express. Today the diff always holds
  `ALTER TABLE "entries" ALTER COLUMN "requires_entitlement" DROP DEFAULT`, and the same for
  `early_access_until`: Prisma reads a generated column's expression as a default the schema does not
  declare. It also holds `DROP COLUMN "search_text"`, a generated column the schema leaves out because
  only raw SQL compares it. The statement would
  land in every migration `migrate dev` writes, and Postgres refuses it on a generated column.
  `db:check` keeps the list of such objects (`CANNOT_EXPRESS` in `scripts/db-check/lists.ts`); the
  draft tool sets it aside.
- It names the migration by the clock. A name that sorts before the folder's last one runs out of
  order on every fresh database.
- It needs a shadow database, and when it finds drift it offers to **reset** the database it
  points at.

The command to use instead is `npm run db:migration`, above.

### A kernel migration

`YYYYMMDDHHMMSS_<name>`, the timestamp a real UTC time, the name lower case. It may create or
change any kernel table. It never creates a table with a module's prefix.

### A module migration

`YYYYMMDDHHMMSS_<module>__<name>`, with `<module>` a module's id. Its first line is
`-- depends-on: <migration>`, naming a migration that sorts before it and belongs to the kernel,
to the same module, or to a module on its `dependsOn` closure. Every table it creates is named
`<module>_…`. It never alters a kernel table: to add columns to a kernel entity, it creates an
extension table keyed by the kernel row (D-004's templates). Its foreign keys point only at kernel
columns in the data contract, or along a `dependsOn` edge.

A worked example, a table of loyalty points for the commerce module:

<!-- example: module-migration 20261102090000_commerce__loyalty_points -->

```sql
-- depends-on: 00000000000000_baseline
CREATE TABLE "commerce_loyalty_points" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "commerce_loyalty_points_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "commerce_loyalty_points_points_check" CHECK ("points" >= 0)
);

ALTER TABLE "commerce_loyalty_points" ADD CONSTRAINT "commerce_loyalty_points_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE;

ALTER TABLE "commerce_loyalty_points" ADD CONSTRAINT "commerce_loyalty_points_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;

CREATE INDEX "commerce_loyalty_points_holders_idx" ON "commerce_loyalty_points" ("user_id")
    WHERE "points" > 0;
```

Without its first line the same file fails invariant 4.

### What the schema cannot declare

Write these in the migration, and only there. Prisma's diff does not see them, so neither the
schema nor a draft carries them, and the squash (below) reads them back out of the database.

- **A partial or expression index.** `CREATE INDEX … WHERE …`, or an index on `(data ->> 'key')`.
  Name it explicitly.
- **A CHECK constraint.** `ALTER TABLE … ADD CONSTRAINT <table>_<rule>_check CHECK (…)`.
- **A function and its trigger.** `CREATE FUNCTION`, then `CREATE TRIGGER`. A trigger that guards
  a table (append-only ledgers, the root organisation) is part of the data model; document it in
  the migration's comment.
- **A generated column.** `ADD COLUMN … GENERATED ALWAYS AS (…) STORED` rewrites the table
  (invariant 7). The schema declares the field so the client can read it, and `db:check`'s
  permanent list names it, because Prisma reads its expression as a default.
- **NOT NULL on a list column.** Prisma declares `String[]` nullable; `SET NOT NULL` it in the
  migration.
- **A project's foreign key to a kernel column.** `ALTER TABLE … ADD CONSTRAINT <table>_<column>_fkey
FOREIGN KEY …`, declared in `projects/project.json` as well (invariant 10).
- **An enum value in a particular place.** `ALTER TYPE … ADD VALUE 'X' BEFORE 'Y'` sets the order
  `ORDER BY` follows; the schema's order is not the database's.

A partial index, the most common of them:

<!-- example: partial-index -->

```sql
CREATE INDEX "widgets_open_idx" ON "widgets" ("organization_id", "created_at")
    WHERE "closed_at" IS NULL;
```

### An index on a large table, after 1.0

Before 1.0 no instance is installed, and an index is built without `CONCURRENTLY` (as
`20260922110000_entries_published_listing_index` and `20260929120000_assets_organization_key`
are). After 1.0, building one that way on a large table blocks writes to it for the build. The
pattern:

1. **`CREATE INDEX CONCURRENTLY`, alone in a migration of its own.** Postgres refuses
   `CONCURRENTLY` inside a transaction block. Prisma 7.9.1 sends each statement of a file on its own
   (below), so the statement runs outside one either way; alone in its file, it also survives a
   Prisma that runs a file as one transaction, as earlier versions did, and a decision to wrap
   migrations in `BEGIN`/`COMMIT` (#1295). A comment above it is fine.
2. **A unique constraint on that index, in the next migration**, when a constraint is what is
   wanted (a composite foreign key's target, for one): `ADD CONSTRAINT … USING INDEX` takes the
   built index without a second scan.

<!-- example: concurrently-index -->

```sql
CREATE UNIQUE INDEX CONCURRENTLY "widgets_organization_id_code_key" ON "widgets" ("organization_id", "code");
```

<!-- example: concurrently-constraint -->

```sql
ALTER TABLE "widgets" ADD CONSTRAINT "widgets_organization_id_code_key" UNIQUE USING INDEX "widgets_organization_id_code_key";
```

If the build fails (a duplicate, a deadlock), Postgres leaves an **invalid** index and Prisma
marks the migration failed. `DROP INDEX` the invalid index, fix the cause, and mark the migration
rolled back (`npx --no prisma migrate resolve --rolled-back <name>`) before deploying again.

### A migration is applied statement by statement

**[measured]** Prisma 7.9.1's `migrate deploy` sends a migration's statements one at a time, and
each commits on its own. A migration that fails halfway leaves the statements before the failure
applied and is marked failed, and `migrate deploy` refuses to go on until it is resolved: undo what
applied (or finish what did not) by hand, then
`npx --no prisma migrate resolve --rolled-back <name>` (or `--applied <name>`), and deploy again.

- Order the statements so an early failure leaves the least to undo: create before you fill, fill
  before you constrain.
- **Do not wrap a migration in `BEGIN;` … `COMMIT;`** (#1295, decided with the upgrade runner, M74
  T74.8). Wrapped, a failure rolls back whole, but Prisma then reports only "current transaction is
  aborted" and leaves the migration's `logs` empty **[measured]**: the database's reason for the
  failure is gone. Unwrapped, `logs` keeps it (`ERROR: division by zero`), and `quarkino upgrade`
  records it on the run's row and in the notice to ops. The half-applied state is the price, paid
  back by the backup preflight requires before any migration runs, and by the recovery above.

`test/integration/migration-patterns.test.ts` pins both behaviours and both `logs`, so a Prisma
upgrade that changes either fails a test, which is the moment to revisit #1295.

**Recovering a failed upgrade.** `quarkino upgrade` stops at the failed migration, names it with
the database's error, and syncs nothing. Either finish or undo what applied before the failure,
resolve the migration (`--applied` or `--rolled-back`, above), and run `quarkino upgrade` again; or
restore the backup taken before it and run the previous image, which the boot check starts on a
database it matches.

## Expand and contract

A change that would break the code of the release before (a rename, a column made required, a
type change, a drop) ships in two halves, a release apart. D-004 rule 9 calls the second half
destructive; `db:check` invariant 6 holds it to a header naming the release whose code stopped
using the old shape.

A worked example: `widgets.label` becomes `widgets.display_name`.

**Release 1.4.0, expand.** The new column, filled from the old. The code writes both and reads
the new one, falling back to the old; the schema declares both.

<!-- example: expand 20261102090000_widgets_display_name -->

```sql
ALTER TABLE "widgets" ADD COLUMN "display_name" TEXT;

UPDATE "widgets" SET "display_name" = "label" WHERE "display_name" IS NULL;

ANALYZE "widgets";
```

**Release 1.5.0.** The code stops reading and writing `label`. No migration. A column or a table on
its way out can be marked `@ignore` or `@@ignore` in the schema here: the database keeps it and
`db:check` still compares it, while the client no longer has it, so no code can ask for it.

**Release 1.6.0, contract.** The old column goes, and the new one becomes required.

<!-- example: contract 20261201090000_widgets_drop_label -->

```sql
-- contract-of: 1.5.0
-- lock-ok: the validated check below already proves it, so Postgres skips the scan
ALTER TABLE "widgets" ALTER COLUMN "display_name" SET NOT NULL;

ALTER TABLE "widgets" DROP COLUMN "label";
```

On a large table, `SET NOT NULL` scans it under an exclusive lock. Postgres skips the scan when a
validated `CHECK ("display_name" IS NOT NULL)` already proves it: add the check `NOT VALID` in
one migration, `VALIDATE CONSTRAINT` in the next (which does not block writes), then
`SET NOT NULL` and drop the check. The `-- lock-ok:` line says that is what happened here
(invariant 9).

`db:check` reads the header; CI runs the release itself. `rollback_test` (M74 T74.10,
`scripts/ci/bundle-test.ts`) installs the previous release, upgrades it with the branch's image,
then starts the previous release's API and worker on the upgraded database and runs the smoke
reads against it (D-005 §6). A contract shipped in the same release as its expand fails there,
and only there: at T74.10 a migration that filled `users.family_name` and dropped `last_name` in
one step passed `upgrade_test` whole, and `rollback_test` failed on the owner's sign-in, a 500
with Prisma's `P2022` ("column `users.last_name` does not exist") in the previous release's log.

## ANALYZE after a rewrite

A statement that rewrites a table (`ALTER COLUMN … TYPE`, `ADD COLUMN … GENERATED … STORED`, a
column with a volatile default) leaves it without statistics, and the planner guesses until
autovacuum analyses it. The migration that rewrites ends with `ANALYZE "<table>"`. Invariant 7
checks those three shapes. After a large backfill (`UPDATE` of every row), end with `ANALYZE` as
well: nothing checks that, and the plans suffer the same way.

The old chain had exceptions, `20260922180000_entry_entitlement_column` among them: it added a
stored generated column to `entries` and left its `ANALYZE` to the migration after it.
`db:check` excused each by name until the squash removed it (M73 T73.6); none is excused now.

## db:check: the invariants, and what a failure means

`npm run db:check` builds the folder into a disposable database (`<db>_dbcheck`) and checks ten
invariants. It is a step of the gate, and CI runs it on every pipeline. Each failure it prints
names the section below.

### Invariant 1: the chain applies to an empty database

`migrate deploy` from nothing, into an empty database. The failure names the migration that did
not apply and prints Postgres's error. The usual cause is a migration that assumes a row, a table
or a column a fresh database does not have; a migration never assumes data.

### Invariant 2: the chain builds what the schema says

Prisma's diff between the database the chain built and `prisma/schema/` must be empty, once the
permanent "cannot express" list is set aside. The failure prints the SQL that would close the gap:
either the schema changed without a migration (draft one), or a migration changed something the
schema does not declare (declare it, or, if the schema cannot, add it to the permanent list with
its reason).

### Invariant 3: the database and the folder agree

Every migration in the folder is applied, and every applied migration is in the folder. The second
half is the one `migrate status` misses: a migration deleted after it was applied.

### Invariant 4: names, order and the depends-on header

`YYYYMMDDHHMMSS_<name>` or `YYYYMMDDHHMMSS_<module>__<name>`, lower case, the timestamp a real UTC
time that no other migration shares, `<module>` a module that exists, and a module migration's
`-- depends-on:` first line naming an earlier migration of the kernel, the module or its
`dependsOn` closure. `00000000000000_baseline` is exempt from the date form. Rename the folder, or
fix the header; `npm run db:migration` writes both right.

### Invariant 5: a released migration never changes

`prisma/migrations/RELEASED.lock` lists every migration in the folder with its sha256, one line
each. `db:check` holds three things:

- every migration has a line, and every line a folder;
- each line's sha256 is its file's;
- every line the **merge base** holds is still there, unchanged (`--base <commit>`, which the gate
  passes).

A migration is locked **when it is written**, not when a release is cut. `npm run db:migration`
adds the draft's line, and `npm run db:lock` writes the final sha256 once you have finished the
SQL; run it again after every edit, until the merge. From the merge on, the migration is main's:
`db:lock` refuses to lock it again, and `db:check` fails a merge request that changes it, removes
it, or rewrites its line. Write a new migration instead.

"Released" here means "reached `main`". The stage box follows `main`, so a merged migration has
run on a database, and editing it would leave that database on a history the folder no longer
describes. It is also why the lock is not written at release time: the release job writes nothing
back to git (D-005 §2), and a step that only a person remembers is the one that is forgotten.
Atlas keeps `atlas.sum` the same way, updated when a migration is written and validated in CI;
Flyway and sqlx hold the same rule from the database's side, by refusing a file whose checksum no
longer matches what was applied (#1355).

The third rule is the one that matters. An edit to a merged migration followed by `npm run db:lock`
would satisfy the first two; only the merge base's own line shows that the file was already
locked. Where there is no merge base to read (a pipeline on `main`, a clone too shallow to reach
it), the report says the lock was not held to one.

### Invariant 6: a destructive statement names its release

`DROP COLUMN`, `DROP TABLE`, a `RENAME`, `SET NOT NULL` or a type change carries
`-- contract-of: <version>`, the release whose code stopped using the old shape (expand and
contract, above). A failure since the lock exists (it was a warning before).

### Invariant 7: a rewrite ends with ANALYZE

A migration that rewrites a table ends with `ANALYZE "<table>"` (above). Add it.

### Invariant 8: where keys point, and what a module's migration may touch

Read off the migrated database's foreign keys: no key points from the kernel into a module, and
none from a module against its `dependsOn` edge, bar the exceptions D-004 records with their
reasons. And in a `<module>__` migration: no `ALTER` of a kernel table, every table it creates
carries the module's prefix, and every `REFERENCES` to a kernel table names a column in the data
contract (a failure since the lock exists). To reference another kernel column, the kernel
adds it to the contract first (`/// @contract`, `npm run gen:data-contract`).

### Invariant 9: a statement that blocks writes says why

Some statements hold a lock that blocks every write to a table for as long as the table is large.
On a table that already exists (one the same migration creates is empty, and is left alone),
`db:check` names each of these, with the online form to write instead:

| The statement                                               | The online form                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `CREATE [UNIQUE] INDEX` without `CONCURRENTLY`              | `CREATE INDEX CONCURRENTLY`, alone in its migration (above)                          |
| `ADD … FOREIGN KEY` or `ADD … CHECK` without `NOT VALID`    | add it `NOT VALID`, then `VALIDATE CONSTRAINT` in the next migration                 |
| `ADD … UNIQUE` or `ADD … PRIMARY KEY` without `USING INDEX` | build the index `CONCURRENTLY`, then `ADD CONSTRAINT … USING INDEX` (above)          |
| `ALTER COLUMN … SET NOT NULL`                               | prove it with a validated `CHECK (… IS NOT NULL)` first (expand and contract, above) |
| `ALTER COLUMN … TYPE`                                       | a new column, a backfill, and a contract a release later                             |

When the plain form is right (the table is small by nature, or the validated check is already
there and Postgres skips the scan), say so above the statement, and the finding goes:

```sql
-- lock-ok: widgets_display_name_present is validated, so Postgres skips the scan
ALTER TABLE "widgets" ALTER COLUMN "display_name" SET NOT NULL;
```

The comment covers the one statement under it. A failure since the lock exists; it was a warning
before. Every migration but the baseline is read on every run: one on `main` was held to this
when it was merged. The rules are `db:check`'s own, read off the file like invariants 6 and
7, and cover the statements this codebase's migrations write; a linter that parses SQL (squawk)
knows more of them, at the price of a binary the gate would have to carry (#1211).

### Invariant 10: a project's declared foreign keys hold

A project cannot declare a foreign key to a kernel table the way a first-party module does: Prisma
wants a back-relation field on `model User`, and that file is the core's. So the project writes the
constraint in its own migration and declares it in `projects/project.json`:

```json
{ "foreignKeys": [{ "from": "memos_entries.user_id", "to": "users.id", "onDelete": "CASCADE" }] }
```

```sql
ALTER TABLE "memos_entries" ADD CONSTRAINT "memos_entries_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;
```

The constraint's name is fixed: `<table>_<column>_fkey`, Prisma's own. The declaration does two
things. Invariant 2's drift comparison, which finds a key the schema does not hold and wants it
dropped, explains the `DROP CONSTRAINT` of exactly a declared key (and Prisma's `-- DropForeignKey`
comment line before it), and nothing else; `npm run db:migration` leaves the same statement out of
the next draft, so a project's next migration does not drop its own key. And, after the chain is
applied to the empty database, each declaration is checked. It fails when:

- `to` is not a column `docs/data-contract.md` publishes (`/// @contract`);
- `from` is not a table of the project's own module: a table of the kernel or of a first-party
  module is refused, so a key never runs from the kernel to a project (D-004 rule 4);
- the database has no constraint of that name on that table, or it points elsewhere, or its
  `ON DELETE` is not the declared one.

A key on a table the same migration creates needs no `NOT VALID`: the table is empty. On a table
that already has rows, the key is added `NOT VALID` and validated in a later migration, as any
foreign key is (invariant 9). The typed client has no relation field for such a key: the project
joins by id.

## The squash runbook

Before 1.0 the history was squashed into one migration, `00000000000000_baseline`, twice: at M73
T73.6, and at the 1.0 gate (M75 T75.2, 2026-10-08), which re-ran these steps and then wrote
`RELEASED.lock`. With the lock in place the steps below are a record, and the next squash is a
major version's (After 1.0, below).

1. **Freeze.** Announce the window on the tracking issue: no branch adds a migration until it
   closes.
2. **Build.** `npm run squash:build` writes the baseline into
   `node_modules/.cache/squash/migrations`, never into the live folder. It refuses to write one that
   does not rebuild the chain's database in every catalogue class.
3. **Verify.** `npm run squash:verify -- --dump`: the chain's database and the baseline's compared
   by catalogue, by normalised `pg_dump`, and by the rows an install writes. It must say
   `IDENTICAL`.
4. **Replace.** One commit: `git rm -r` every migration folder, move the baseline's folder in, keep
   `migration_lock.toml`. Then verify **on that commit**, against the chain it removed:
   `git archive <the commit before> prisma/migrations | tar -x -C <scratch>`, and
   `npm run squash:verify -- --chain <scratch>/prisma/migrations --baseline prisma/migrations --dump`.
5. **`npm run db:check`.** The expiring exceptions name migrations that are gone, and fail until
   their list is deleted; delete it.
6. **Recreate the databases,** every one on the development server accounted for
   (`SELECT datname FROM pg_database`), in this order: `pg_dump` of the development database
   through the Postgres container, into a location outside the repository; drop; `npm run
prisma:deploy`; rotate `ENCRYPTION_KEY` (`docs/runbooks/rotate-secrets.md`); `npm run
data:install -- --profile dev`; the performance database likewise, then `npm run perf:seed`.
   The suite's own databases rebuild themselves when their history is not a prefix of the folder
   (T73.6).
7. **Unfreeze.** A branch opened before the squash rebases, and its migration is renamed after the
   baseline: re-draft it with `npm run db:migration`, or rename the folder with a new timestamp,
   then `npm run db:check`.

## After 1.0

- Released migrations are immutable (invariant 5).
- A minor release carries expand-only migrations; a destructive statement ships at least one
  release after the code stopped using the old shape, with its `-- contract-of:` header
  (invariant 6).
- An index on a large table is built `CONCURRENTLY`, alone in its migration, and every other
  statement that blocks writes is in its online form or says why not (invariant 9).
- A squash happens only at a major version, behind a required upgrade stop, so every instance has
  applied the squashed range before its files disappear (D-004 rule 9, M74's upgrade paths).

## What the wider practice says

- **`CONCURRENTLY` and transactions.** Postgres's documentation: a regular `CREATE INDEX` may run
  in a transaction block, `CREATE INDEX CONCURRENTLY` may not, and a failed concurrent build leaves
  an invalid index behind that must be dropped
  ([CREATE INDEX](https://www.postgresql.org/docs/17/sql-createindex.html#SQL-CREATEINDEX-CONCURRENTLY)).
  Prisma has no switch to run a migration outside a transaction
  ([prisma#14456](https://github.com/prisma/orm/issues/14456)), and a report on its semantics
  describes a multi-statement file run as one implicit transaction
  ([prisma#22922](https://github.com/prisma/prisma/issues/22922)). **[measured]** Prisma 7.9.1
  does not: it sends each statement on its own. That is why a migration here is not atomic, and why
  this page puts `CONCURRENTLY` alone in its file, the one form that works under both behaviours.
- **Wrapping a migration in a transaction.** The common tools wrap by default on Postgres, whose
  DDL is transactional: Rails wraps every migration unless it calls `disable_ddl_transaction!`
  ([Active Record Migration](https://api.rubyonrails.org/classes/ActiveRecord/Migration.html)),
  Django every migration unless `atomic = False`
  ([Writing migrations](https://docs.djangoproject.com/en/5.2/howto/writing-migrations/#non-atomic-migrations)),
  Flyway each migration unless `executeInTransaction=false`
  ([Migration transaction handling](https://documentation.red-gate.com/fd/migration-transaction-handling-273973399.html)),
  and Liquibase each changeset unless `runInTransaction="false"`, warning that a multi-statement
  changeset that fails unwrapped leaves its changelog "in an invalid state"
  ([runInTransaction](https://docs.liquibase.com/reference-guide/changelog-attributes/runintransaction)).
  That is the argument against this page, and it is sound for those tools: each reports the
  statement that failed. Prisma 7.9.1 wrapped does not **[measured]**, and a failure an upgrade
  cannot explain costs more than one it has to clean up after a backup. #1295 keeps migrations
  unwrapped for that reason alone, and the pin above says when the reason is gone.
- **A constraint from an existing index.** `ALTER TABLE … ADD CONSTRAINT … USING INDEX` makes a
  unique index a constraint without rebuilding it; the index may not be partial or on
  expressions. `SET NOT NULL` skips its scan when a valid CHECK proves the column has no nulls
  ([ALTER TABLE](https://www.postgresql.org/docs/17/sql-altertable.html)).
- **Expand and contract.** Prisma's guide walks the same halves (add alongside, write both,
  migrate the data, switch reads, remove the old)
  ([Prisma](https://www.prisma.io/docs/guides/database/data-migration)); the pattern is Fowler's
  "parallel change" ([ParallelChange](https://martinfowler.com/bliki/ParallelChange.html)).
  Rails' `strong_migrations` refuses the unsafe forms at authoring time rather than in review
  ([strong_migrations](https://github.com/ankane/strong_migrations)); `db:check` is this
  repository's equivalent, and IDEA-73.2 proposes a lock-aware linter beside it.
- **`ANALYZE`.** Postgres advises running it after major changes to a table's contents
  ([ANALYZE](https://www.postgresql.org/docs/17/sql-analyze.html)).
