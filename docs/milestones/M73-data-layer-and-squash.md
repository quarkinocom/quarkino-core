# Milestone M73 — Data-layer Conventions & Migration Squash (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-09-28).** Epic #1212. No feature code written.
**Programme:** P1 Core Foundation — fifth milestone. Report phase 3 (the schema half) plus the
owner's squash.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Pre-check (2026-09-29)

The breakdown was re-checked against the code at commit `7daf8ed9` (`p1/m69-m72-foundation`, after
M69–M72). Every task was ready with corrections. The corrections are written into the tasks below,
and the three open questions were decided as D73.6–D73.8. What changed:

- **Counts.** 294 migration folders, not 287: !291 added seven
  (`20260928100000_reference_data_ledger`, `20260928110000_smtp_channel_password_key`,
  `20260928120000_reference_row_repairs`, `20260928130000_instance_bootstrap`,
  `20260928140000_recipe_ledger`, `20260928150000_password_change_required`,
  `20260929100000_entry_price_uniqueness`). The schema is 13,418 lines with 219 models (kernel 87,
  content 41, commerce 77, engagement 14) and 84 enums. D-003 appendix B holds 105 write statements
  in 61 migrations (24 reference, 2 bootstrap, 79 backfill). The gate has 14 steps.
- **T73.1.** `Entry` is content's and `Order` is commerce's since M72 T72.7; the kernel scopes 20
  models (13 by their own `organization_id`, 7 through a parent: measured at T73.1), and `User` is
  instance-global. D73.2 rule 3 is worded as foreign-key direction.
  The two kernel → module foreign keys and the eleven module → module ones are named (D73.7, D73.8).
  AC2 amended, AC4–AC6 added; D-002 rule 8's enforcement line is a DoD item.
- **T73.2.** Counts and line references refreshed (`modelsInSchema` is at `scoped-tables.ts:435`).
  The registry leg of the guard already exists in `test/contract/model-slots.test.ts` and is
  extended. AC3's sabotage must turn the guard red, not `prisma generate`. AC4 leaves historical
  records and owner-edited skills alone. AC7–AC8 cover the silent readers (`ALWAYS_FULL`,
  `no-client-brand`).
- **T73.3.** `schemaState()` exists (M71 T71.10), and invariant 3 reuses it. `db:check` gets a gate
  group of its own: the `contract` group runs only on merge requests and hands `-- $ALLOW` to its
  last step. Invariant 2 diffs the database invariant 1 built (no shadow database; decided at T73.3). Invariant 8 is added (D-002 rule 8,
  D73.2, D73.7, D73.8). The `-- depends-on` header is defined, and invariant 4 enforces it. The
  exceptions are split into an expiring list and a permanent "cannot express" list. AC8–AC15 added.
- **T73.4.** AC3 was impossible (`users` has no `organization_id`, and the fixture module has no
  table); it now uses a raw-DDL extension table on a directly scoped kernel table. AC4 made testable.
  `gen:data-contract:check` joins the gate's generators group. AC5–AC6 added.
- **T73.5.** The baseline has no data section (the layers are reference, bootstrap, recipe, fixture
  and backfill). AC4 prints measured counts instead of typed ones; AC5 needs an explicit
  `_squash_[ab]` guard. AC7–AC11 added: A's chain rows deleted before sync, all modules synced
  explicitly, `NULLS NOT DISTINCT` and enum label order compared, permanent tests without `pg_dump`.
- **T73.6.** The owner's condition (a `pg_dump` of `quarkino_core` before the drop), the rotation
  order, the full database enumeration, the tests that read the old chain (D73.6), appendix B frozen,
  and the `_tpl` path in sharded mode. D73.4 completed. AC7–AC11 added.
- **T73.7.** The `-- depends-on` header is **defined, not dropped**: T73.3's invariant 4 enforces it,
  and M77 relies on it. The links from `docs/modules.md` and the `prisma:migrate` warning added.
- **T73.8.** The package lines confirmed (`^7.9.0`, locked at 7.9.1); "one version variable" dropped
  (`package.json` has none); the scope is 28 `npx prisma` calls in 17 files; the `8.0.0-rc.17` claim
  is marked as research from 2026-09-27.

---

## Recap

**From:**

- **One schema file.** It is 13,418 lines with 219 models and 84 enums, and `prisma.config.ts`
  points at the **file** (`schema: path.join("prisma", "schema.prisma")`). In Prisma 7, the day that
  becomes a folder, sibling `.prisma` files are ignored **silently** unless the config changes
  with it ([prisma#28673](https://github.com/prisma/prisma/issues/28673)).
- **294 hand-written migrations** built up task by task, carrying:
  - 14 function definitions (12 distinct functions; two are replaced later), 14 triggers, about 65
    CHECK constraints, about 37 partial or expression indexes and one generated column, none of
    which Prisma's schema can express;
  - 105 write statements in 61 migrations (D-003 appendix B: 24 reference, 2 bootstrap, 79
    backfill).
- **No written rule** for how a module adds tables, how a destructive change ships, or how a
  migration is proved equivalent to the schema.
- `quarkino_core_perf` still holds a **stale checksum** for `20260922180000` (`memory/current-position.md`).

**To:**

- The schema is a **folder** split by owner (kernel and modules), guarded against the silent-ignore
  trap.
- A `db:check` gate step enforces the migration invariants.
- `docs/data-contract.md` says which kernel tables and columns a module may reference.
- The 294 migrations, and the one T73.4 adds, are **squashed into one baseline** whose result is
  **proved identical** to the old chain: the same catalogue (and the same `pg_dump --schema-only`
  output, recorded in the MR), and the same reference rows after sync.
- A written policy: squash freely before 1.0, append-only after it.

**Owner's words (2026-09-28):** _«تعداد مایگریشن ها به نظرم الان خیلی زیاده ... الان میتونیم اینارو هم درست
کنیم و یه سری هارو مرج کنیم / ما هنوز هیچ نسخه ای از این پروژه نصب نکردیم»_.

**Effort:** L — 8 tasks: 2 S · 5 M · 1 L. About 3 weeks.

**Depends on:** M71 (T71.5 proves sync reproduces every reference row migrations INSERT, which is
the licence to drop them from the baseline), M72 T72.7 (model-keyed registries by owner, which the
schema split mirrors). **Blocks:** M75 (the final squash re-runs T73.5's tool).

---

## Entry criteria

- [ ] Owner approval, including **D73.4: recreating `quarkino_core`, the test databases,
      `quarkino_core_perf` and the worktree databases at T73.6** (OD6), on the owner's condition of
      2026-09-29: a `pg_dump` of `quarkino_core` is taken before it is dropped (T73.6 AC7).
- [ ] M71 T71.5's backfill list merged (it names every statement the baseline may drop).
- [ ] No lane has an open branch with a new migration. The squash rewrites the history everyone
      rebases onto; T73.6 announces a freeze window.

## Exit criteria (the milestone DoD)

1. `prisma/migrations/` holds **one baseline** plus whatever M73 itself added after it. The
   equivalence tool (T73.5) reports **identical** schema and reference data between the old chain
   and the new baseline, and it is sabotage-verified.
2. `prisma.config.ts` points at `prisma/schema/`. The generated client has **exactly** as many
   models as `^model ` lines in the folder, and a guard fails if not.
3. `npm run db:check` is a gate step, in a gate group of its own, and enforces T73.3's eight
   invariants. The gate has 14 steps today, and `db:check` and `gen:data-contract:check` (T73.4)
   bring it to 16.
4. `docs/decisions/D-004-data-layer.md`, `docs/data-contract.md` and `docs/migrations.md` exist and
   are linked from `docs/modules.md`.
5. Every development, test, perf and worktree database has been rebuilt from the baseline, after a
   `pg_dump` of `quarkino_core`, and every database on port 5435 is accounted for (T73.6 AC7, AC8).
   The perf database's stale checksum is gone, and `ENCRYPTION_KEY` has been rotated (deferred from
   M69 T69.5).
6. Full gate green. No property of the end state loses its test; every retired case is listed with
   its reason (D73.6). The raw test count may fall.

---

## Decisions (for approval)

**D73.1 — one schema per version, split by owner.** `prisma/schema/kernel/<domain>.prisma` and
`prisma/schema/<module>/<domain>.prisma`. The split is **physical only**: one client, one
migration history (Prisma 7's model). Relations cross files freely.

**D73.2 — rules for module tables** (from the report's data-layer section, now binding):

1. A module's new tables are prefixed with its id (`commerce_…`) **from now on**. Existing tables
   keep their names; renaming 219 tables buys nothing and costs every open branch.
2. A module never `ALTER`s a kernel table. It extends a kernel entity with a **1:1 extension table**
   (`<module>_<entity>_ext`, PK = FK to the kernel row, `ON DELETE CASCADE`, carrying
   `organization_id`) or a **link table with real foreign keys**.
3. The kernel never holds a **foreign key** to a module's table. The rule is about the direction of
   the foreign key: the 65 back-relation fields kernel models carry for module relations (Prisma
   declares both sides of a relation) are not references. Two kernel → module foreign keys exist
   today; they are recorded exceptions (D73.8). Module → module references follow D73.7.
4. Disabling a module never drops a table (OD5).
5. A tenant-scoped module table carries `organization_id NOT NULL` and a **composite FK**
   `(organization_id, parent_id) → kernel(organization_id, id)`, so the database itself refuses a row
   that joins tenant A's record to tenant B's. The rule applies to tables created after the
   baseline. When the parent is instance-global (`users`, `organizations`, which carry no
   `organization_id`), the rule is a plain FK.
6. **No EAV.** And `custom_fields jsonb` on kernel tables **waits for its first consumer** (the
   rule of three). 1:1 extension tables are the sanctioned path until then, and D-004 records the
   trigger for revisiting.

**D73.3 — the migration policy.**

- **Before 1.0:** squash is allowed. It happens twice: here (T73.6) and at the 1.0 gate (M75 T75.2).
- **From 1.0 on:** released migrations are **immutable**. A lock file lists each released
  migration's name and sha256, and `db:check` fails if one changes or disappears.
- **Minor releases carry expand-only migrations.** Destructive changes (`DROP COLUMN/TABLE`,
  `RENAME`, `SET NOT NULL` on existing data, type changes) ship **at least one release after** the
  code stopped using the old shape, and each carries a `-- contract-of: <version>` header that
  `db:check` requires. This is the expand/contract discipline
  ([Prisma expand-contract](https://www.prisma.io/docs/guides/v7/database/data-migration)).
  GitLab solves the same problem with post-deployment migrations that run after the new code is
  live ([GitLab](https://docs.gitlab.com/development/database/post_deployment_migrations/)). A
  second runner is not worth it here: one release of delay gives the same guarantee with no new
  mechanism.
- **A post-1.0 squash** happens only at a major version, behind a required upgrade stop (M74), so
  every installation has applied the squashed range before its files disappear. That is Django's
  rule for deleting squashed migrations: _"wait until all systems are upgraded with the new
  release"_ ([Django](https://docs.djangoproject.com/en/5.2/topics/migrations/)).

**D73.4 — the databases the squash recreates** (owner-approved exception, OD6): every database on
port 5435 that holds this repository's migration history. By family: `quarkino_core` (dev);
`quarkino_core_test` with its template `quarkino_core_test_tpl`, its per-worker clones
`quarkino_core_test_w<N>` and the parity test's `…_chain` databases; `quarkino_core_perf`; the
worktree bases `qc_wt1`–`qc_wt5` and their test databases `qc_wt<N>_test`, with their `_tpl` and
`_w<N>` clones. The list is not trusted as typed: T73.6 enumerates `pg_database` on 5435 and
accounts for every database (T73.6 AC8). **The owner's condition (2026-09-29): a `pg_dump` of
`quarkino_core` is taken into a scratch location before it is dropped**, through `docker exec` in
the Postgres container, because `pg_dump` is not installed on the host. Each database is dropped
and rebuilt from the baseline. `ENCRYPTION_KEY` is rotated after the baseline is deployed and before
anything is installed, and the dev database is then re-populated with
`npm run data:install -- --profile dev` (M71's dev profile; `npm run prisma:seed` runs the same
command). **Nothing outside port 5435 is touched.** The premise that no installation exists holds
for the pipeline too: `deploy_stage` runs only when `$STAGE_HOST` is set, and the project defines no
such variable today (`.gitlab-ci.yml:456-474`; `docs/runbooks/rotate-secrets.md:70-74` records the
project's variables).

**D73.5 — Prisma 7 for 1.0** (OD8). Pin exact versions and revisit at M77.

**D73.6 — tests of the old chain: convert or retire** (taken at the pre-check, 2026-09-29, on the
owner's standing mandate). A test whose **subject** survives the squash (a constraint, index,
trigger, row or column that still exists in the end state) is **converted** to assert that
property against the squashed baseline or the catalogue. A test whose subject is a transformation
the squash removes (an intermediate migration's backfill of rows a fresh install never has) is
**retired**. Every retired case is listed, case by case, with its reason in the MR record. Exit
criterion 6 reads accordingly, and the raw test count may fall. Why: the criterion guarded
coverage, not a number, and a test of a file that no longer exists protects nothing.

**D73.7 — module → module table references follow the dependency graph** (taken at the pre-check,
2026-09-29, on the owner's standing mandate). A module's foreign key to another module's table is
allowed only **along** a declared `dependsOn` edge: today commerce → content ×6 and engagement →
content ×3. A reference against the edge is a recorded exception: today exactly one pair,
`content.DownloadGrant → commerce.Order` / `OrderLine` (two foreign keys, a content ↔ commerce
cycle), whose removal M76 T76.2 (kernel → module edges inverted) owns. `db:check` invariant 8
refuses any **new** against-the-edge foreign key. The data contract (D73.2, T73.4) stays the
kernel's promise to modules; module → module references are governed by the dependency graph, not
by `@contract`. Why: modular-monolith practice (a module may know only what it depends on, and
there are no cycles), and it keeps the contract small.

**D73.8 — the two kernel → module foreign keys are recorded exceptions** (taken at the pre-check,
2026-09-29, on the owner's standing mandate). `TranslationJob.entry → Entry` (kernel → content) and
`PendingErasure.legalDocument → LegalDocument` (kernel → commerce) are named in D-004 as exceptions
to D73.2 rule 3, frozen by `db:check` invariant 8 (no new kernel → module foreign key), and removed
by M76 T76.2. M73 does not remove them. Why: removing them without the inversion M76 designs trades
integrity for a rule, and M73's job is the conventions and the squash.

---

## What the wider practice says

- **Prisma's own squash procedure loses custom SQL.** For a fresh start it recommends
  `prisma migrate diff --from-empty --to-schema … --script` into a single migration, and for
  existing databases `prisma migrate resolve --applied`. It warns in plain words that any manually
  changed or added SQL is not retained and must be re-added
  ([Prisma squashing](https://www.prisma.io/docs/orm/prisma-migrate/workflows/squashing-migrations)).
  → the baseline is the diff **plus** a hand-kept raw section, and **nothing** is trusted without
  T73.5's comparison.
- **Django squashes into a migration that `replaces` the old ones**, so both histories stay valid
  until every installation has upgraded ([Django](https://docs.djangoproject.com/en/5.2/topics/migrations/)).
  Before 1.0 there is no installation, so a `replaces` bridge is unnecessary. After 1.0 it is the
  model (D73.3).
- **Prisma 7 multi-file schema** is GA. `schema` may point at a folder, and relations cross files
  without imports ([Prisma v7 location](https://www.prisma.io/docs/orm/v7/prisma-schema/overview/location)).
  The trap is the file-shaped config (#28673). → T73.2's count guard.
- **Prisma's `migrate status` can miss migrations that were applied but are absent from the folder**
  (report, citing prisma/orm#29502). → `db:check` compares `_prisma_migrations` with the folder in
  **both** directions, through `schemaState()` (M71 T71.10), which already does.
- **Rewrites discard statistics.** PostgreSQL drops a column's statistics after `SET DATA TYPE`, and
  `ANALYZE` is needed ([PostgreSQL 17 ALTER TABLE](https://www.postgresql.org/docs/17/sql-altertable.html)).
  This repo was bitten by exactly that (`memory/rewrite-discards-statistics.md`). → `db:check`
  invariant 7.
- **Rails engines** namespace their tables (`blorgh_articles`) and copy migrations into the host with
  fresh timestamps ([Rails engines](https://guides.rubyonrails.org/engines.html)). → D73.2 rule 1;
  timestamp handling for project modules is spike S1 in M77.

## What the Quark precedent actually shows

`quark-mono/database/migrations` holds 167 migrations, and Quark ran one database per project behind
a hand-operated Deployer (`memory/quark-reference-study.md`). There is no record of Quark ever
squashing, and its schema lived on MySQL JSON the study calls a mistake. **Taken:** nothing
structural; Quark is the cautionary case for letting a history grow with no policy. Its
per-module ownership of tables is what D73.1 and D73.2 make explicit.

---

## Task dependency order

```
T73.1  ADR D-004 (rules + policy)
T73.8  Prisma pinned exactly + the Prisma 8 watch      (independent, small)
T73.2  schema as a folder + model-count guard          (after T73.1; M72 T72.7 merged)
T73.3  db:check — the migration invariants              (after T73.2)
T73.4  data contract + composite-key support            (after T73.1)
T73.5  squash tool + equivalence proof                  (after T73.3; M71 T71.5 merged)
T73.6  squash #1 executed; databases recreated; ENCRYPTION_KEY rotated   (after T73.4, T73.5)
T73.7  docs/migrations.md — authoring, expand/contract, squash runbook   (last)
```

**Effort roll-up:** T73.1 M · T73.2 M · T73.3 M · T73.4 M · T73.5 L · T73.6 M · T73.7 S · T73.8 S.

---

### T73.1 — ADR D-004: data-layer rules and migration policy `effort:M` · deps: M72 T72.7

**Goal / why:** Record D73.1–D73.8 with their evidence before the schema moves. They govern every
table any module will ever add.

**Personas:** 🗄️ Data · 🔒 Security · 👨‍💻 DX

**Current state:**

- D-002 rule 8 (`docs/decisions/D-002-extension-model.md:70-72`) says it is enforced by T73.3's
  `db:check`, and none of T73.3's first seven invariants checks it (invariant 8 now does).
- Since M72 T72.7 the schema's 219 models have owners: kernel 87, content 41, commerce 77,
  engagement 14. `Entry` is content's (`src/modules/content/models.ts:99`) and `Order` is
  commerce's (`src/modules/commerce/models.ts:401`).
- The kernel scopes 20 models to an organisation (`scoped()` in `KERNEL_TABLE_SCOPE`); measured at
  T73.1, 13 carry their own `organization_id` and 7 inherit it through a parent (`Attachment`,
  `ExportScheduleRun`, `ReportScheduleRecipient`, `ReportScheduleRun`, `TransferRowError`,
  `TransferTouchedRecord`, `TranslationJob`). All 20: `Asset`,
  `Attachment`, `UploadGrant`, `TransferJob`, `TransferRowError`, `TransferTouchedRecord`,
  `ReportSchedule`, `ReportScheduleRecipient`, `ReportScheduleRun`, `TranslationUnit`,
  `GlossaryTerm`, `TranslationJob`, `BulkTranslationRun`, `Membership`, `OrganizationInvitation`,
  `OrganizationSetting`, `StorefrontKey`, `ExportDestination`, `ExportSchedule`,
  `ExportScheduleRun`. `User` is `global_` (`src/services/authz/scoped-tables.ts:387`) and has no
  `organization_id`; so is `Organization`.
- Two kernel → module foreign keys exist: `TranslationJob.entry → Entry` (kernel → content) and
  `PendingErasure.legalDocument → LegalDocument` (kernel → commerce).
- Eleven module → module foreign keys exist, and no rule covers them: commerce → content `Entry` ×6
  (`CartLine`, `Reservation`, `OrderLine`, `EntryPrice`, `EntryPriceHistory`, `MembershipPlan`),
  engagement → content ×3 (`UgcPost.entry`, `UgcReaction.entry`, `Case.contentType`), and content →
  commerce ×2 (`DownloadGrant.order`, `DownloadGrant.orderLine`). The last pair runs against the
  `dependsOn` edge (commerce depends on content), so it is a cycle.
- Kernel models carry 65 back-relation fields naming module models, because Prisma declares both
  sides of a relation. They are not foreign keys.

**Target state:** `docs/decisions/D-004-data-layer.md`, including:

- the composite-FK rule with a worked example, its scope (tables created after the baseline) and
  the plain-FK case for an instance-global parent;
- the extension-table and link-table templates;
- rule 3 worded as foreign-key direction, with the two kernel → module exceptions (D73.8);
- the module → module rule (D73.7), with today's eleven references and the one against-the-edge
  pair;
- each recorded exception with its removal task (M76 T76.2), frozen by `db:check` invariant 8;
- the "no `custom_fields` until a consumer" rule with its trigger ("the second project that needs
  untyped per-row fields on a kernel entity");
- the expand/contract policy with the `-- contract-of:` header;
- the post-1.0 squash rule, and the convert-or-retire rule for tests of a squashed chain (D73.6);
- the Prisma 7 decision with the Prisma 8 revisit conditions (GA, `$extends`, atomic `increment`,
  isolation levels).

**Affected files (likely):** `docs/decisions/D-004-data-layer.md` (new),
`docs/decisions/D-002-extension-model.md` (rule 8's enforcement line).

**Acceptance Criteria (AC):**

1. Given each rule, then the ADR names the check that enforces it (`db:check` invariant, guard test,
   or "review only") and the task that builds it.
2. Given the composite-FK rule, then the ADR lists, from the 13 models `KERNEL_TABLE_SCOPE` scopes
   by their own `organization_id` (of the 20 it scopes; the other 7 inherit it through a parent),
   which need `UNIQUE (organization_id, id)` to be a composite-FK target, as T73.4's input.
   Instance-global models are not on the list (AC5).
3. Given the ADR, then it cites every external claim and marks every inference.
4. Given the ADR, then it names the two existing kernel → module foreign keys, each as a recorded
   exception with its removal task (M76 T76.2), and states the rule for module → module references
   (D73.7), listing today's eleven and marking the one pair against the `dependsOn` edge.
5. Given rule 5, then the ADR says it applies to tables created after the baseline, and that for an
   instance-global parent (`users`, `organizations`) the rule is a plain FK.
6. Given D73.6–D73.8, then the ADR records each with its reason and the date it was taken.

**Definition of Done (DoD):**

- [ ] Owner approval recorded in the ADR's status line.
- [ ] D-002 rule 8's "Enforced by" line points at the checks D-004 names (T73.3 invariant 8).

**Test notes:** The ADR's lists (the 13 directly scoped models, the two kernel → module foreign keys,
the eleven module → module ones) are measured from the schema, the registries and the manifests'
`dependsOn` in the MR, not copied from this breakdown.

---

### T73.2 — The schema as a folder (spike S2), and the model-count guard `effort:M` · deps: T73.1

**Goal / why:** Split the 13,418-line file by owner so a module's models live with the module's
code in the reviewer's mind, **without** falling into the silent-ignore trap.

**Personas:** 🗄️ Data · 👨‍💻 DX · 🧪 QA

**Current state:** `prisma.config.ts` names the file. 173 tracked files mention `schema.prisma`, and
about 35 code and test files open it, including `modelsInSchema(schemaPath)`
(`src/services/authz/scoped-tables.ts:435`), `test/contract/model-slots.test.ts`, several `_meta`
endpoint tests and `test/harness/database-reset.test.ts`. Some mentions are not readers:
`test/helpers/field-parity.ts:14` (a comment), `scripts/endpoint-inventory/bundle-map.ts:742`
(prose) and `scripts/worktree/new.sh:195,220` (the lane brief's text). Some readers are silent, and
a plain `git grep "prisma/schema.prisma"` misses them:

- `scripts/test-impacted.ts:77`: `ALWAYS_FULL` matches `/^prisma\/schema\.prisma$/`. After the
  move a schema edit no longer forces the full suite, a false green, and
  `test/unit/test-impact-selection.test.ts:75,108` keep passing on the old string.
- `test/unit/no-client-brand.test.ts:36` asserts that a path which will no longer exist is not
  exempt, a vacuous pass.
- Four files build the path from segments (`"prisma", "schema.prisma"`):
  `test/endpoint/_meta/list-contract-columns.test.ts:41`,
  `test/unit/address-dto-projection.test.ts:38`, `test/unit/asset-unique-columns.test.ts:42` and
  `test/unit/download-grant-reuse.test.ts:135`.

The registry leg of the guard already exists: `test/contract/model-slots.test.ts:53-97` (M72
T72.7) holds the schema's models against the registries and `modelOwner`. The fixture module's
`SampleProbe` (`test/fixtures/modules/sample/models.ts`) is a declaration with no table.

**Target state:** `prisma.config.ts` → `schema: "prisma/schema"`. Files are split by the owners M72
T72.7 recorded. One helper, `readSchemaSources()`, returns the concatenated folder, and every
reader of the schema uses it. The guard compares three numbers: the generated client's model count
(from the DMMF), the count of `^model ` lines across the folder, and the model-keyed registries'
union (M72 T72.7). Any disagreement fails. The guard **extends** `test/contract/model-slots.test.ts`
with the DMMF and folder legs; it does not build a third copy of the registry leg. T73.2 adds **no**
test table to the shipped schema: `SampleProbe` stays a declaration.

**Affected files (likely):** `prisma.config.ts`, `prisma/schema/**` (new), `prisma/schema.prisma`
(deleted), every file that reads it (the MR lists them), `src/services/authz/scoped-tables.ts`,
`scripts/test-impacted.ts`, `test/unit/test-impact-selection.test.ts`,
`test/unit/no-client-brand.test.ts`, the four segment-built readers above,
`scripts/worktree/new.sh`, `test/contract/model-slots.test.ts` (extended).

**Sub-tasks:**

- [ ] ST1 Spike S2 on a branch: move, generate, compare. Report in the MR.
- [ ] ST2 The split, **moves only**: no model body changes (the diff of the concatenation, sorted
      by model, is empty).
- [ ] ST3 `readSchemaSources()` and every reader moved onto it, the silent ones included.
- [ ] ST4 The three-way count guard, in `test/contract/model-slots.test.ts`.

**Acceptance Criteria (AC):**

1. Given the split, then `prisma migrate diff --from-schema <old file> --to-schema prisma/schema
--exit-code` exits **0** (no change), and `prisma generate` succeeds.
2. Given the generated client, then its model count equals the folder's `^model ` count (219 at
   the pre-check, 2026-09-29) and the registries' union.
3. Given the #28673 trap reproduced with a self-contained probe (a model with no relation to any
   other model, in a `.prisma` file the config does not reach), when `prisma generate` runs, then it
   succeeds and the guard fails naming the probe model (sabotage-verified). The recorded red is the
   guard's message, not `prisma generate` failing on an unresolved type: pointing the config at one
   file whose models have cross-file relations goes red for the wrong reason (lane contract §4q).
4. Given every former reader of `schema.prisma`, then it reads the folder, and code and live
   documentation are updated: `git grep -E 'prisma/schema\.prisma|"schema\.prisma"'` returns
   lines only in the historical records (`docs/milestones/`, `docs/mr/`, `docs/research/`, exempt
   in `scripts/neutrality/policy.ts`, OD1), which are left as they are, and in the two owner-edited
   skill files (`.claude/skills/parallel-milestones/SKILL.md:47`,
   `.claude/skills/parallel-sessions/SKILL.md:53`), which are listed in the MR for the owner, not
   edited.
5. Given `scripts/worktree/new.sh`, then a new worktree generates and migrates from the folder
   (run once, recorded).
6. Given `neutrality:check`, then no schema file contains a denylisted term (M69 already cleaned
   comments).
7. Given `scripts/test-impacted.ts`, then `ALWAYS_FULL` matches `prisma/schema/**` and
   `prisma.config.ts`, and `test/unit/test-impact-selection.test.ts` has a case in which a change to
   one file of the folder selects the full suite.
8. Given `test/unit/no-client-brand.test.ts`, then the schema path it asserts is not exempt is a
   file that exists in the folder, and the test fails if that path does not exist.

**Definition of Done (DoD):**

- [ ] ACs; sabotage evidence for AC3, showing the guard's message.

**Test notes:** The guard is a contract test; AC1 is a script run in the MR. AC7's new case names a
file inside `prisma/schema/`, not the old path.

**Risks / edge cases:** Enums shared by kernel and a module live in the kernel. A module-owned
enum referenced by the kernel is a kernel → module edge and is reported, not hidden. The comment in
`model-slots.test.ts` that ties `SampleProbe`'s missing table to the one-file schema is reworded,
since the split does not give it one.

---

### T73.3 — `db:check`: the migration invariants as a gate step `effort:M` · deps: T73.2

**Goal / why:** Turn the report's seven CI checks, and the data-layer rules D-002 rule 8, D73.2,
D73.7 and D73.8 make checkable, into one gate step, so no migration merges that the schema, the
history or the policy disagrees with.

**Personas:** 🗄️ Data · 🧪 QA · ⚙️ DevOps

**Current state:**

- `test/unit/migration-conventions.test.ts` is more than grant hygiene: since M72 T72.5 it forbids a
  migration that inserts grants, with 15 frozen names (`GRANTS_BEFORE_REFERENCE_DATA`) and 2
  `UNFIXABLE_SHIPPED_GRANTS`.
- M71 T71.10 added `schemaState()` and `assertSchemaCurrent()` (`src/data/install.ts:78-117`), which
  compare `_prisma_migrations` with the folder in both directions and are tested
  (`test/integration/install-instance.test.ts:217-262`).
- Nothing checks that the migrations produce the schema, naming, or the data-layer rules. The known
  drifts between the chain and the schema are listed under "Found during implementation" below.
- The gate has 14 steps. The `contract` group is invoked by CI only when
  `CI_MERGE_REQUEST_DIFF_BASE_SHA` is set, never on `main`, and `-- $ALLOW` is handed to the
  group's last step (`scripts/gate/run.ts:35-36,72`).
- Prisma 7.9.1's CLI has no `--shadow-database-url`; `migrate diff --from-migrations` reads
  `datasource.shadowDatabaseUrl` from `prisma.config.ts`.
- The `-- depends-on` header T73.7 mentioned is defined and enforced nowhere.

**Target state:** `npm run db:check`, a gate group of its own that CI invokes on node 1 of the test
job with no merge-request condition, runs:

1. a fresh database, `migrate deploy` from nothing;
2. `prisma migrate diff --from-config-datasource --to-schema prisma/schema --script` against the
   database invariant 1 just built, which must be empty once the permanent "cannot express" list is
   set aside. (Decided at T73.3: the breakdown first planned `--from-migrations` with a shadow
   database; diffing the database invariant 1 built is the same comparison with one database fewer,
   and hands Prisma nothing it would reset.);
3. `schemaState()` (M71 T71.10) on that database reports nothing pending, unknown or failed:
   `_prisma_migrations` names ⊆ folder names **and** folder names ⊆ `_prisma_migrations`. The check
   reuses it rather than writing a second copy;
4. naming and order: `YYYYMMDDHHMMSS_<name>` for kernel migrations and
   `YYYYMMDDHHMMSS_<module>__<name>` for module ones, with `<module>` a known id. A module
   migration's first line is `-- depends-on: <migration name>`, naming a migration in the folder
   that sorts before it and belongs to the kernel, to the same module, or to a module on its
   `dependsOn` closure (Django's `dependencies`, carried as a header; M77's scaffold writes it).
   `00000000000000_baseline` is exempt from the date form;
5. **(from 1.0)** the released-migration lock, `prisma/migrations/RELEASED.lock` (`<name> <sha256>`
   lines, the file M75 T75.2 creates): names and sha256 unchanged;
6. destructive statements carry `-- contract-of: <version>` (warn before 1.0, fail after);
7. a migration that rewrites a table (`SET DATA TYPE`, a volatile `DEFAULT`, `ADD COLUMN … STORED`)
   ends with `ANALYZE <table>`;
8. the data-layer rules (D-002 rule 8; D73.2 rules 1–3; D73.7; D73.8), measured on the migrated
   database's foreign keys with owners by table from `modelOwner` and the manifests' `dependsOn`: no
   foreign key from a kernel table to a module table, and none from a module table against a
   `dependsOn` edge, beyond an exception list that holds exactly today's pairs
   (`TranslationJob.entry → Entry`, `PendingErasure.legalDocument → LegalDocument`,
   `DownloadGrant → Order` / `OrderLine`), each naming M76 T76.2; a `<module>__` migration never
   `ALTER`s a table `modelOwner` gives to the kernel; a table a `<module>__` migration creates is
   named `<module>_…`.

The checker reads three lists, each entry by name with its reason: **expiring** exceptions
(breaches the T73.6 squash removes), the **permanent** "cannot express" list (objects Prisma's
schema cannot declare, such as a generated column), and invariant 8's exceptions (D73.7, D73.8).

**Affected files (likely):** `scripts/db-check/*.ts` (new, with the three lists),
`scripts/gate/definition.ts` (a new group), `package.json`, `src/data/install.ts` (`schemaState()`
reused; at T73.3 it moved to `src/data/schema-state.ts`, re-exported), `.gitlab-ci.yml` (the node-1
invocation; the step needs Postgres, so it runs in the test job), `test/unit/gate-definition.test.ts`,
fixture migration folders (written by the tests under `test/tmp/`). No `prisma.config.ts` change and
no shadow database: see invariant 2.

**Acceptance Criteria (AC):**

1. Given today's chain, then invariants 1–4, 7 and 8 pass, or each failure is fixed or recorded
   **by name** in the MR and in one of the three lists the checker reads. Expiring exceptions
   **expire at the T73.6 squash**; the permanent "cannot express" list and invariant 8's list do not
   expire, and each of their entries carries its reason.
2. Given a schema change without a migration, then invariant 2 fails and prints the diff.
3. Given a migration folder deleted after being applied, then invariant 3 fails naming it. This is
   the case `migrate status` can miss.
4. Given a migration named `20261001000000_Commerce__Add`, then invariant 4 fails (case, unknown
   module).
5. Given `ALTER TABLE … ALTER COLUMN … TYPE …` with no `ANALYZE`, then invariant 7 fails naming the
   table.
6. Given `DROP COLUMN` without `-- contract-of:`, then invariant 6 warns before 1.0 and fails after
   (the switch reads the presence of `prisma/migrations/RELEASED.lock`).
7. Given the step, then it finishes in under 90 s in CI (one fresh database), measured and
   recorded.
8. Given a fixture migration that fails on an empty database, then invariant 1 fails naming it.
9. Given a fixture lock, when a locked migration's bytes change or its folder is deleted, then
   invariant 5 fails naming it. With no lock file, the report says the lock is inactive (pre-1.0)
   and invariant 5 passes. `migrate deploy` and `schemaState()` read directories only, so the lock
   file beside `migration_lock.toml` is not taken for a migration.
10. 🔒 Given a database whose name is not on a disposable-suffix allowlist, or that is
    `DATABASE_URL`'s database, then `db:check` refuses before connecting, naming it (it drops and
    recreates its database). Sabotage-tested with `quarkino_core`.
11. Given each drift listed under "Found during implementation" below, re-measured at T73.3's start
    (the list was measured on 2026-09-28, and at least six migrations have landed since), then each
    is resolved in the schema (declared, or its name mapped) or recorded in the permanent list with
    its reason, and the re-measured list is in the MR.
12. Given a fixture migration that adds a foreign key from a kernel table to a module table, or
    from a module table against its `dependsOn` edge, or a `<module>__` migration that `ALTER`s a
    kernel table or creates a table without the `<module>_` prefix, then invariant 8 fails naming
    it. Today's three pairs pass only because the exception list names them: removing one from the
    list turns it red.
13. Given a fixture `<module>__` migration with no `-- depends-on:` header, or with one naming a
    migration that is absent, sorts after it, or belongs to a module off its `dependsOn` closure,
    then invariant 4 fails naming the migration and the reason.
14. Given `scripts/gate/definition.ts`, then `db:check` is a step in a group of its own, CI invokes
    that group on node 1 of the test job without the merge-request condition, and
    `test/unit/gate-definition.test.ts` passes (its "runs every CI step" case requires the
    `.gitlab-ci.yml` line).
15. Given `00000000000000_baseline`, then invariant 4 accepts its name, and invariants 6 and 7 skip
    its raw section (which may drop and re-add the generated column). A fixture test pins both
    exemptions to that one name.

**Definition of Done (DoD):**

- [ ] ACs by tests over fixture migration folders (unit) plus the real run (gate).
- [ ] Sabotage per invariant (eight breaks, eight reds, eight restores) recorded.
- [ ] The re-measured drift list (AC11) and each list's entries, with reasons, in the MR.

**Test notes:** Invariants 4–8 and the header are unit tests over fixture folders; invariants 1–3
are integration tests on disposable databases. The real run is the gate's.

**Risks / edge cases:** The step needs a Postgres it may create a database on; on a machine
without one it fails loudly and never skips. It drops and recreates its database, which is why
AC10's guard exists. (The breakdown first planned a shadow database for invariant 2, which Prisma
resets; diffing the database invariant 1 builds removed the need.) Placing `db:check` in the `contract` group would have run it only on
merge requests and handed it `spec:diff`'s `-- $ALLOW`.

---

### T73.4 — The data contract, and composite-key support `effort:M` · deps: T73.1

**Goal / why:** Tell module authors exactly which kernel tables and columns they may reference, and
make the composite-FK rule possible where it is needed.

**Personas:** 🗄️ Data · 🔒 Security · 👨‍💻 DX

**Current state:** No such document. Tenant-scoped kernel tables carry `organization_id`, but few (if
any) carry `UNIQUE (organization_id, id)`; `assets`, for one, does not. Since M72 T72.7 `Entry` and
`Order` are module tables (content, commerce). The kernel scopes 20 models to an organisation, 13 of them by their own `organization_id` (T73.1), and
`users` and `organizations` are instance-global, with no `organization_id`. The fixture module's
`SampleProbe` has no table.

**Target state:** `docs/data-contract.md` lists the kernel tables a module may reference (users,
organisations, media assets, and the other kernel tables T73.1 names), each with the columns that
are stable. Entries and orders are module tables: a module references them along a `dependsOn`
edge (D73.7), and the contract does not list them. It is **generated** from annotations in the
schema (`/// @contract`) so it cannot drift, and `gen:data-contract:check` is a step of the gate's
generators group. The `UNIQUE (organization_id, id)` constraints T73.1 listed are added in **one
expand migration**, before T73.6, so the squash folds it into the baseline.

**Affected files (likely):** `prisma/schema/**` (annotations), `scripts/gen-data-contract.ts` (new),
`docs/data-contract.md` (generated), one migration, `scripts/gate/definition.ts` (generators group),
`package.json` (`gen:data-contract`, `gen:data-contract:check`), `test/unit/gate-definition.test.ts`,
an integration test for AC3 (new).

**Acceptance Criteria (AC):**

1. Given the annotations, then `docs/data-contract.md` is regenerated, and `gen:data-contract:check`
   fails when it is stale.
2. Given each new `UNIQUE (organization_id, id)`, then it is created without `CONCURRENTLY`,
   following the repo's existing convention (`20260922110000_entries_published_listing_index`).
   That is acceptable because no installation exists yet. (Corrected at T73.7: the breakdown said
   "inside the migration's transaction"; measured, Prisma 7.9.1 runs a migration's statements one
   at a time with no transaction, #1295.) `docs/migrations.md` (T73.7) documents the post-1.0 pattern for large
   tables, and `db:check` passes.
3. Given a test-only extension table created by raw DDL in the test's own database (never in
   `prisma/schema`), with a composite FK `(organization_id, <parent>_id)` to a directly scoped
   kernel table T73.1 lists (for example `assets`), when a test inserts a row pairing organisation
   A's record with organisation B, then Postgres rejects it with SQLSTATE `23503` (the database,
   not the service).
4. Given a `REFERENCES <kernel table>(<column>)` in a `<module>__` migration where the column is not
   marked `/// @contract`, then a check in `db:check` warns naming the table and column (1.0: fails).
   The contract is the public data surface.
5. Given `scripts/gate/definition.ts`, then `gen:data-contract:check` is a step of the generators
   group, `package.json` carries `gen:data-contract` and `gen:data-contract:check`, and
   `test/unit/gate-definition.test.ts` passes.
6. Given a `/// @contract` annotation on a model `modelOwner` gives to a module, then the generator
   refuses it naming the model: module → module references follow `dependsOn` (D73.7), not the
   contract.

**Definition of Done (DoD):**

- [ ] ACs; 🔒 AC3 is the security evidence.

**Test notes:** AC3's table is created and dropped by the test in its own database, never declared
in the schema, so T73.2's model count is unaffected.

**Risks / edge cases:** After 1.0, adding a unique constraint to a large table on a live instance
blocks writes for the build. The post-1.0 pattern (a unique index built `CONCURRENTLY` in a
migration of its own, then `ADD CONSTRAINT … USING INDEX`) must be **tested** before T73.7 documents
it. It is not needed before 1.0.

---

### T73.5 — The squash tool and its equivalence proof `effort:L` · deps: T73.3, M71 T71.5

**Goal / why:** Build a repeatable, verifiable squash. It runs twice (here and at 1.0), and a squash
that cannot prove itself is a data loss waiting for its first install.

**Personas:** 🗄️ Data · 🧪 QA · 🔒 Security

**Current state:** None. `pg_dump` exists only inside the `postgres:17-alpine` container: not on the
host, and not in CI's `node:24` image. The only database-name guards are `assertSafeDatabaseName`
(`test/setup/workers.ts:153`, characters only, so it accepts `quarkino_core`) and `DISPOSABLE_NAME`
(`scripts/dummy/plan.ts:31`, which does not accept `_squash_*`). Sync reads `QUARKINO_MODULES` by
default (`src/modules/selection.ts:185`).

**Target state:** `scripts/db/squash/` with two commands.

`squash:build` writes `00000000000000_baseline/migration.sql` into an output folder (default
`node_modules/.cache/squash/migrations`) that T73.6 moves into `prisma/migrations`. (Decided at
T73.5: it never writes the live folder, where a baseline beside the chain would sort first and break
the next `migrate deploy`.) The baseline is:

1. `prisma migrate diff --from-empty --to-schema prisma/schema --script`, with each enum's labels
   rewritten in the chain's order (measured at T73.5: `content_field_type` and
   `data_export_status`; Postgres cannot reorder labels once they exist);
2. then an ordered **raw section**, **extracted** from the old chain's resulting database through
   the catalogue (never retyped): functions, triggers, CHECK constraints, partial and expression
   indexes, generated columns, and any other object the diff did not produce **or produced with a
   different definition under the same name** (the two unique indexes created `NULLS NOT DISTINCT`,
   which the diff emits without that clause). Measured at T73.5, the chain's database differed from
   the diff's in 12 functions, 14 triggers, 65 CHECKs, 23 indexes the diff does not write and 5 it
   writes under the same name with another definition (two partial uniques, an operator class, the
   two `NULLS NOT DISTINCT`), one generated column, NOT NULL on 11 list columns and 2 defaults
   (Prisma's diff writes neither), and one unique index the chain also made a constraint. The build
   applies its result to a scratch database and refuses to write unless it matches the chain's
   database in every class;
3. **no data section.** D-003 classes the chain's 105 write statements into the layers reference,
   bootstrap, recipe, fixture and backfill (`scripts/data-lifecycle/inventory.ts:19`), and none
   belongs in the baseline: reference rows come from sync, the root organisation from
   `bootstrapInstance`'s `ensureRootOrganization` (idempotent), and the backfills rewrote rows a
   fresh database never has. The 22 columns that default to `'org_root'` make a baseline database
   unusable until bootstrap has run, which install does first.

`squash:verify` builds DB A from the old chain and DB B from the baseline, then compares:

- the catalogue directly: `pg_proc` (through `pg_get_functiondef`), `pg_trigger`, `pg_constraint`,
  `pg_indexes`, `pg_enum` (labels in order), columns (by name and definition), generated columns,
  sequences, extensions. The permanent tests use this comparison only;
- `pg_dump --schema-only --no-owner --no-privileges`, normalised (comments stripped, statements
  sorted within each object class), run through `docker exec` in the Postgres container, for the
  MR's evidence;
- the reference data, two questions (decided at T73.5, each in a process of its own so its client
  and caches are that side's): **(1)** does install give back every row the chain inserted? A's
  reference rows as the chain left them are snapshotted, then every table is emptied and
  `bootstrapInstance` (which syncs every first-party module) runs: each row must come back with its
  values, M71 T71.5's question asked of the whole chain for the last time. **(2)** Does install
  write the same rows on both schemas? A and B, each emptied and installed, compared row by row over
  the reference tables and by row count over every table. The emptying is what makes (1) compare
  rather than adopt; the rows bootstrap creates with fresh ids and times are compared by count, and
  named in the report.

It exits non-zero on **any** difference and prints it.

**Affected files (likely):** `scripts/db/squash/{build,verify,normalise}.ts` (new; at T73.5 also
`catalogue.ts`, `raw-section.ts`, `reference.ts`, `reference-side.ts`, `dump.ts`, `guard.ts`),
`scripts/db-check/database.ts` (each helper takes the caller's guard), `package.json`,
`test/helpers/reference-parity.ts` (reused), unit and integration tests for the tool (new).

**Sub-tasks:**

- [ ] ST1 Normaliser for `pg_dump` output (with unit tests over tricky cases: `CHECK` ordering,
      index definitions, function bodies with whitespace, column order, enum label order, and a
      `NULLS NOT DISTINCT` index under an unchanged name).
- [ ] ST2 Catalogue comparison queries.
- [ ] ST3 Raw-section extraction from DB A.
- [ ] ST4 Reference-data comparison (reusing M71's parity helper,
      `test/helpers/reference-parity.ts`).
- [ ] ST5 Sabotage suite: one test per object class.

**Acceptance Criteria (AC):**

1. Given today's chain, when `squash:build` then `squash:verify` run, then verify reports
   **identical** on all three comparisons.
2. Given the baseline with **one trigger removed**, then verify fails naming the trigger. The same
   holds for one function, one CHECK, one partial index, one expression index, one generated
   column, and one unique index that keeps its name and loses `NULLS NOT DISTINCT`: seven sabotage
   cases, each a test over a fixture.
3. Given **one reference row** the chain inserted that install does not write (one removed from
   sync's definitions, or, in the test, one added to the chain's database), then the reference
   comparison fails naming table and key.
4. Given the counts, then the verify report prints the object counts **measured** on A and on B for
   each class (functions, triggers, CHECKs, partial and expression indexes, generated columns, …)
   and asserts A = B, so a reader sees the members were compared and not merely parsed. No expected
   count is typed into the tool (at the pre-check the chain showed 12 distinct functions from 14
   `CREATE FUNCTION`s, 14 triggers, about 65 CHECKs including `instance_bootstrap_singleton_check`,
   and one generated column).
5. 🔒 Given `squash:build` or `squash:verify`, then each refuses a database whose name does not
   match `/_squash_[ab]$/`, through an explicit guard of its own (neither `assertSafeDatabaseName`
   nor `DISPOSABLE_NAME` is that guard). Sabotage-tested with `quarkino_core`.
6. Given the tool, then it is idempotent: running `squash:build` twice yields a byte-identical
   baseline (deterministic ordering).
7. Given DB A, then the rows the chain's migrations inserted are deleted before sync runs on it
   (lane contract, "A reset that restores rows makes a parity test adopt instead of compare",
   `docs/milestones/lane-contract.md:1021`), and a test shows that without the delete the
   chain-to-install comparison adopts AC3's row and reports nothing. (Corrected at T73.5: the
   A-against-B half cannot see a row missing from sync's definitions at all, since both sides run
   the same sync; the delete is load-bearing for question (1), which is where AC3's row is found.)
8. Given sync on either database, then it runs with every first-party module named explicitly,
   whatever `QUARKINO_MODULES` holds, and the reference comparison compares the rows bootstrap
   creates (the owner user, its role assignment, `instance_bootstrap`, ledger timestamps) by row
   count only, naming them in its report.
9. Given the unique indexes created `NULLS NOT DISTINCT` (`20260908230000_stocktake`,
   `20260929100000_entry_price_uniqueness`), then the baseline reproduces them with that clause, and
   verify compares index definitions, not only index names.
10. Given enum types, then verify compares each enum's labels **in order** (the chain's 20
    `ADD VALUE`s set an order that `ORDER BY` on an enum column follows). Given tables, then it
    compares columns by name and definition, and lists a column-order difference (the chain
    appended about 300 `ADD COLUMN`s; the diff emits schema order) as its own class in the report
    without failing on it; a missing or differently defined column fails.
11. Given the permanent tests, then none needs `pg_dump`: they use catalogue SQL
    (`pg_get_functiondef`, `pg_get_triggerdef`, `pg_get_constraintdef`, `pg_get_indexdef`,
    `pg_enum`, `pg_attribute`), so they run on the host and in CI's `node:24` image.

**Definition of Done (DoD):**

- [ ] ACs; the seven-plus-one sabotage cases are permanent tests, not one-off runs.

**Test notes:** Unit tests for the normaliser; integration tests build small fixture chains (a
table, a trigger, a CHECK…) rather than the full chain (294 migrations today), so the suite stays
fast. The full run is the MR's evidence, with the `pg_dump` comparison run through `docker exec`.

**Risks / edge cases:** `pg_dump` output can depend on the server version. Both databases are on the
same server (5435, Postgres 17), and the tool records the version in its report. Function bodies
may differ only in whitespace; the normaliser compares `pg_get_functiondef` output, not source
text. An extraction that compares objects by name alone misses a definition that changed under the
same name (AC9).

---

### T73.6 — Squash #1 executed; databases recreated; `ENCRYPTION_KEY` rotated `effort:M` · deps: T73.4, T73.5

**Goal / why:** Do it, once, with a freeze window, and leave every environment on the new baseline.

**Personas:** 🗄️ Data · ⚙️ DevOps · 🔒 Security · 🧪 QA

**Current state:** 294 migration folders (287 when this was approved; !291 added seven), plus the one
T73.4 adds. `test/setup/global-setup.ts` runs `migrate deploy` on the base test database when
unsharded, or on `<base>_tpl` when sharded (`test/setup/workers.ts:112`), and clones the workers
with `CREATE DATABASE … TEMPLATE` (`global-setup.ts:95-110`); its only name check is
`assertSafeDatabaseName`, which checks characters. A base test database that still holds the old
history would fail to deploy the baseline. Tests read files of the old chain by name, and several
population checks read the whole folder (listed below). D-003 appendix B "is still derived from the
migrations" (`docs/decisions/D-003-data-lifecycle.md:298`); section A was frozen in T71.11.

**Target state:**

- Before anything is dropped, `quarkino_core` is dumped into a scratch location through the
  Postgres container, because `pg_dump` is not installed on the host (the owner's condition,
  2026-09-29):

  ```sh
  docker compose exec -T postgres pg_dump -U postgres --format=custom quarkino_core \
    > <scratch>/quarkino_core-pre-squash.dump
  ```

- One commit replaces the 294 folders, and T73.4's migration, with the baseline, after
  `squash:verify` passes on that exact tree.
- `global-setup.ts` **detects** a `_prisma_migrations` history that is not a prefix of the folder,
  and **rebuilds** the database it migrates: the base test database when unsharded, `<base>_tpl`
  when sharded, whose clones follow. It drops only names on an explicit test and worktree
  allowlist. Developers never hand-drop test databases after a squash.
- D73.4's databases are recreated, every database on 5435 accounted for, in this order: dump → drop
  → `migrate deploy` of the baseline → `ENCRYPTION_KEY` rotated →
  `npm run data:install -- --profile dev` on `quarkino_core` → on `quarkino_core_perf`, the same
  install and then `npm run perf:seed` (it needs the functional seed first,
  `scripts/perf/seed-perf.ts:32-34`).
- The rotation completes M69 T69.5 and comes **before** the install: install generates secrets
  sealed in the database with the current key, and `ensureDbSecret` refuses to re-provision over a
  blob it cannot open (`docs/runbooks/rotate-secrets.md:55-64`). Delete the `ENCRYPTION_KEY` line
  from `.env` and run `npm run bootstrap:secrets`, which generates it because it is absent, in a
  shell where `ENCRYPTION_KEY` is not exported: `bootstrap-secrets` prefers `process.env`
  (`scripts/bootstrap-secrets.ts:99`), so an exported value survives the deleted line.
  (`--force-encryption-key` only ever refuses.)
- The tests that read the old chain are converted or retired under D73.6.
- D-003 appendix B is frozen the way section A was: held to itself, no longer derived from the
  migrations.
- The expiring exceptions from T73.3 AC1 expire, and their list is deleted.
  `migration-conventions.test.ts`'s grant rule now reads "no migration inserts grants" with **no**
  exemption list: `GRANTS_BEFORE_REFERENCE_DATA` (15 names), `UNFIXABLE_SHIPPED_GRANTS` (2) and the
  `> 100` floor (`:164`) go. The permanent "cannot express" list and invariant 8's exceptions stay.

**Affected files (likely):** `prisma/migrations/**`, `test/setup/global-setup.ts`,
`test/setup/workers.ts`, `test/unit/migration-conventions.test.ts`,
`test/integration/migration-capability-grants.test.ts`, `scripts/worktree/new.sh`,
`docs/decisions/D-003-data-lifecycle.md` (appendix B frozen), `scripts/data-lifecycle/check.ts`,
`scripts/data-lifecycle/inventory.ts`, `.env` (owner, locally), and the tests that read the old
chain:

- one migration file by name (a missing file fails the case, and several read it at module scope,
  so the whole file goes red): `test/endpoint/admin/entries.test.ts:1738`; under
  `test/integration/`, `attachment-mirror.test.ts:175`, `coupon-rulebook-publish.test.ts:51`,
  `coupon-rulebooks.test.ts:35`, `coupon-version-freeze.test.ts:282`,
  `drop-unread-translations-migration.test.ts:15`, `layout-migration.test.ts:37`,
  `permission-gate-reachability.test.ts:267`, `province-retirement.test.ts:25`,
  `reference-row-repairs.test.ts:18`, `refile-redirect-dismissals-migration.test.ts:19`,
  `short-link-organization.test.ts:26`, `smtp-default-channel.test.ts:36`,
  `upload-policy-seed.test.ts:30`; under `test/unit/`, `price-history-schema.test.ts:145` and
  `province-retired.test.ts:26,113`;
- the whole folder's population, which the squash empties: `test/unit/migration-conventions.test.ts`
  (`:164` and both frozen lists), `test/unit/system-roles.test.ts:39-50` (every grant a migration
  inserts), `test/unit/data-lifecycle-inventory.test.ts:55` (at least 100 statements),
  `scripts/data-lifecycle/check.ts`, `test/integration/migration-reference-parity.test.ts` (it
  expects the chain's rows), and `test/unit/filter-registry.test.ts:46-60` (index names from every
  migration, matched only when quoted, while `pg_get_indexdef` quotes a name only where needed).

**Acceptance Criteria (AC):**

1. Given the squash commit, then `squash:verify` output (identical on all three comparisons) is
   attached to the MR, run **on that commit**.
2. Given a developer's machine with the old test database, when the suite starts, then
   `global-setup` rebuilds the database it migrates (the base database unsharded, `<base>_tpl`
   sharded) once, logs why, and the suite passes in both modes. Given a database whose name is not
   on the test and worktree allowlist (for example `quarkino_core` or `quarkino_core_perf`), then it
   refuses to drop it (sabotage-tested).
3. Given `quarkino_core_perf`, then after the rebuild `migrate deploy` succeeds (the stale checksum
   is gone), the dev-profile install runs on it, and then the perf harness's seed runs.
4. Given `npm run db:check`, then all invariants pass with **no** expiring exception (that list is
   deleted). The entries left are the permanent "cannot express" list and invariant 8's three
   pairs, each with its reason.
5. Given CI, then the test job's fresh databases deploy the baseline, and the full gate is green on
   the MR pipeline.
6. 🔒 Given `ENCRYPTION_KEY`, rotated after `migrate deploy` and before the dev-profile install, then
   the settings the install sealed decrypt, and the old key appears nowhere (the owner confirms
   locally; the lane never reads `.env` values).
7. Given the drop of `quarkino_core`, then a `pg_dump` of it was taken first, into a scratch
   location outside the repository, through `docker exec` in the Postgres container, and
   `pg_restore --list` reads the file. The MR records the file's name, size and time, never its
   contents.
8. Given `SELECT datname FROM pg_database` on port 5435, run before the drop and after the rebuild,
   then the MR accounts for every database: recreated from the baseline (each of D73.4's families),
   or left alone with its reason (`postgres`, `template0`, `template1`). A database that fits
   neither stops the task until it is classified.
9. Given each test that read the old chain (listed under Affected files), then each case is
   converted to assert its end-state property against the baseline or the catalogue, or retired
   because its subject was a transformation the squash removes (D73.6). The MR record lists every
   retired case with its reason, and no end-state property loses its test.
10. Given D-003 appendix B, then it is frozen the way section A was in T71.11:
    `npm run data:inventory` and `test/unit/data-lifecycle-inventory.test.ts` hold it to itself, one
    row per statement with a destination, and no longer derive it from the migrations.
11. Given each population check that read the whole folder (`migration-conventions.test.ts`,
    `system-roles.test.ts`, `data-lifecycle-inventory.test.ts`, `scripts/data-lifecycle/check.ts`,
    `filter-registry.test.ts`), then none passes vacuously after the squash: each reads a population
    the baseline or sync's definitions still hold, and fails when it finds zero members.

**Definition of Done (DoD):**

- [x] ACs; the freeze window announced and closed on the tracking issue; `memory/current-position.md`
      updated with the new baseline name.
- [x] The dump taken and read back before the first drop (AC7).
- [x] The `pg_database` lists from before and after (AC8) and the retired-case list (AC9) in the MR
      record.

**Test notes:** AC2 is an integration test over disposable databases in both modes; the allowlist
refusal is a unit test with its sabotage. AC7 and AC8 are run once and recorded.

**Risks / edge cases:** Any branch opened before the squash with a new migration must be rebased,
and its migration renamed with a timestamp after the baseline. T73.7 documents the procedure, and
the freeze window keeps the count at zero. D73.4's list, as first approved, omitted the template,
worker, `_chain` and worktree test databases; the enumeration (AC8) replaces trust in a typed list.

---

### T73.7 — `docs/migrations.md`: authoring, expand/contract, and the squash runbook `effort:S` · deps: T73.3, T73.6

**Goal / why:** One page for anybody writing a migration after this milestone.

**Personas:** 👨‍💻 DX · 🗄️ Data

**Target state:** The page covers:

- how to write a kernel or module migration (naming, the `-- depends-on` header module migrations
  carry, which T73.3's invariant 4 defines and enforces, the raw-SQL patterns: partial and
  expression indexes, triggers, `CONCURRENTLY` outside a transaction);
- why `npm run prisma:migrate` (`prisma migrate dev`) is not the way to write a migration here: it
  writes the schema's drift against the database into the new migration, so it drops what the
  permanent "cannot express" list holds (the generated column among them; "Found during
  implementation"), and the command to use instead;
- the expand/contract procedure with a worked example (rename a column across two releases);
- `ANALYZE` after rewrites;
- `db:check`'s invariants and what each failure means;
- the squash runbook (M75 re-runs it);
- the post-1.0 rule.

**Affected files (likely):** `docs/migrations.md` (new), `docs/modules.md` (links).

**Acceptance Criteria (AC):**

1. Given a developer who follows the page to add an expand migration with a partial index, then
   `db:check` passes on the first try (done once in the MR).
2. Given the page, then every `db:check` failure message links its section (the checker prints the
   anchor).
3. Given `docs/modules.md`, then it links `docs/decisions/D-004-data-layer.md`,
   `docs/data-contract.md` and `docs/migrations.md` (exit criterion 4).
4. Given the page, then it warns against `npm run prisma:migrate` for authoring, says what it would
   drop, and names the command to use instead.
5. Given the page's worked module migration, then its `-- depends-on` header passes invariant 4,
   and the same file without the header fails it.

**Definition of Done (DoD):**

- [ ] Owner reads the page in the MR.

---

### T73.8 — Prisma pinned exactly, and the Prisma 8 watch `effort:S` · deps: none

**Goal / why:** npm's `latest` tag for `prisma` pointed at `8.0.0-rc.17` when this was researched
(research notes, 2026-09-27; re-checked at the task's start), so any unpinned install
(`npx prisma@latest`, a fresh `npm i prisma`) pulls a release candidate that lacks features this
code uses. Remove the chance.

**Personas:** ⚙️ DevOps · 🗄️ Data

**Current state:** `prisma`, `@prisma/client` and `@prisma/adapter-pg` are `^7.9.0`
(`package.json:94,95,137`; `prisma` is a devDependency), locked at 7.9.1. The caret stops at 8.0.0,
but scripts and docs that say `npx prisma` rely on the local binary being resolved: 28 calls in 17
tracked files, among them `test/setup/global-setup.ts:32`,
`test/integration/migration-reference-parity.test.ts:116`, `.gitlab-ci.yml:210`, `Dockerfile:32`
and `scripts/worktree/new.sh:154-157`.

**Target state:** Exact versions for the three packages, the same string in all three entries
(`package.json` has no version variables). A unit test asserts the three are equal and on major 7.
Every `npx prisma` in scripts, CI and docs resolves the local binary (`npx --no prisma`, found at
T73.8: `npm exec prisma` fetches exactly as `npx` does, because both assume `--yes` outside a
terminal), with a check that fails on `prisma@latest` anywhere outside the
historical records. D-004 records the revisit conditions for Prisma 8.

**Affected files (likely):** `package.json`, `package-lock.json`, scripts and docs using `npx prisma`
(`.gitlab-ci.yml`, `Dockerfile`, `scripts/worktree/new.sh`, `test/setup/global-setup.ts`,
`test/integration/migration-reference-parity.test.ts`, `docs/data-lifecycle.md`).

**Acceptance Criteria (AC):**

1. Given `package.json`, then the three Prisma packages have the same exact version on major 7, and
   a test fails otherwise.
2. Given the tree, then no script, CI job or doc invokes `prisma@latest` or an unpinned `npx prisma`
   that could fetch from the registry (a grep guard). The historical records that
   `scripts/neutrality/policy.ts` exempts (`docs/milestones/`, `docs/mr/`, `docs/research/`) are
   exempt here too; this breakdown is one of them.
3. Given Renovate or a manual bump, then all three move together (the test in AC1 catches a
   partial bump).

**Definition of Done (DoD):**

- [ ] ACs; the lockfile diff in the MR is limited to the three packages.

---

## 🔔 Notifications sweep

No user or operator event. **No notification.** (Upgrades that apply migrations are reported by
M74 T74.7.)

## Found during implementation

- **What `prisma migrate diff` reports today, measured in M71 T71.2 (2026-09-28).** A database
  built from the whole chain, diffed against `prisma/schema.prisma`, differs in four places. T73's
  `db:check` must exit 0, so each needs a decision: declare it in the schema, or record it as an
  object the schema cannot express.
  - `assets_storage_target_idx` (`20260907160000_per_policy_storage_target`) is not declared on
    `Asset`, so the diff drops it.
  - `entries.requires_entitlement` is a generated column (`20260922180000_entry_entitlement_column`);
    the diff reads its expression as a default and removes it.
  - `short_link_click_days_campaign_idx` and the `stocktake_lines` unique index carry names other
    than the ones Prisma derives (the second is cut at Postgres's 63 characters); the diff renames
    them.
  - Why it matters before M73: `prisma migrate dev` writes this diff into a new migration, so the
    next migration generated that way drops an index and a generated column unless someone reads
    it. The M71 ledger migration was written by `migrate diff --from-schema <HEAD> --to-schema`,
    which does not touch them.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-73.1: Postgres schemas per module** (`commerce.*`), for ownership visible in SQL and
  `pg_dump -n`. It needs `@@schema` on **every** model, and the report flagged it for a spike.
  · 1.x · L
- **IDEA-73.2: Online migration linting** (`squawk` or similar) inside `db:check` for lock-heavy
  statements. · after 1.0 · S · **built** (#1211) as `db:check`'s invariant 9, with rules of its
  own and no new binary; `docs/migrations.md` has the list.

## Risks & open questions

1. **The raw section is the whole risk.** T73.5 extracts it from a real database and compares the
   catalogue, so a hand-retyped trigger can never be the source of truth.
2. **The freeze window** needs every lane to be idle (or rebased after). T73.6 announces it on its
   issue.
3. **`CONCURRENTLY` in Prisma migrations** (T73.4 risk) is a known sharp edge for after 1.0. The
   pattern must be tested, not assumed.
4. **Recreating the dev database** is the owner's explicit exception (OD6), and **only** at T73.6,
   after its `pg_dump` (the owner's condition, 2026-09-29). No other task in the programme drops
   `quarkino_core`.
