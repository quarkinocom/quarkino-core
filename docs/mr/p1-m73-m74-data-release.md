# P1 — M73 and M74: data-layer conventions, the squash, and release engineering

Branch `p1/m73-m74-data-release`, cut from `p1/m69-m72-foundation` at `7daf8ed9` (!291) while
that merge request waited for the owner, and rebased onto `main` once it is merged. One branch for
two milestones, one commit per task, by the owner's instruction of 2026-09-29. T73.6, the squash,
does not start until !291 is on `main`: it rewrites the history every branch rebases onto.

**Baseline before the first task:** !291's final gate, 13/14 (`spec:diff` failing by design on its
eight recorded breaking changes): 16 385 tests passed, 11 skipped, 1 225 files.

## Progress

| Task      | Issue | Commit                           | State                           |
| --------- | ----- | -------------------------------- | ------------------------------- |
| Pre-check | —     | `c439e217` `6176855e`            | done                            |
| T73.1     | #1202 | `6986d319`                       | done                            |
| T73.8     | #1209 | `da316b2c`                       | done                            |
| T73.2     | #1203 | `be51c276`                       | done                            |
| T73.3     | #1204 | `129f0a27`                       | done                            |
| T73.4     | #1205 | `d6863e6d` `ba9833ed`            | done                            |
| T73.5     | #1206 | `ec6f5dd3`                       | done                            |
| T73.7     | #1208 | `22145fd9`                       | done                            |
| T74.1     | #1213 | `7242307f`                       | done                            |
| T74.2     | #1214 | `342dea18` `e5d2dff7`            | AC5 waits for the owner's token |
| T74.3     | #1215 | `a80c959b`                       | done                            |
| T74.4     | #1216 | `e9f323a3` `2c7fc077`            | done; dated items in #1296      |
| T74.5     | #1217 | `d74fbcbf` `263f8203` `d16bc53b` | done                            |
| T74.6     | #1218 | `ff33a648`                       | done                            |
| T74.7     | #1219 | `2df6ebd8`                       | done                            |
| T74.8     | #1220 | `494ac271`                       | done                            |
| #1295     | #1295 | `ee092b3b`                       | done: decided with T74.8        |
| Guards    | —     | `29a87c58` `7104fb54`            | done: T74.5's and T74.6's       |
| T74.9     | #1221 | `1130897b`                       | done; CI run is T74.10's        |
| Found     | —     | `248dca75` `a8584810` `1c8d5fa3` | done: found writing T74.10      |
| T74.10    | #1222 | `38dbd88c` `3bc08786`            | done; runner evidence at the MR |
| Found     | —     | `0897fc6e`; #1298 filed          | done: found walking T74.11      |
| T74.11    | #1223 | `b3399007`                       | done; the owner's walk pending  |
| Mirror    | —     | `494dc8ad`                       | done: parity red since 38dbd88c |
| #1283     | #1283 | `586747a3`                       | done                            |
| Gate      | —     | `705591c9`                       | run before T73.6; see below     |
| T73.6     | #1207 | … `5e078ae4` (7), `9f0b0ce0`     | done: the squash landed         |

## Pre-check (2026-09-29)

Both breakdowns were re-checked against the code at `7daf8ed9` and GitLab 18.9 CE before the first
edit. Every task was ready with corrections; each is written into its task, and each breakdown
has a "Pre-check (2026-09-29)" section. Decisions taken on the owner's standing mandate: D73.6–D73.8
and D74.6–D74.9. The owner answered three more on 2026-09-29: the GitLab protection settings are
applied at T74.2's start through the API; the release token is created by the owner when T74.2
asks for it; registry garbage collection on the GitLab instance is unknown, and T74.1's decision
record says so. M75 T75.3 gains AC5 (the rc-to-rc upgrade moved from T74.11) and M76 T76.2 gains
AC4 (the recorded foreign-key exceptions). The issues of M73–M76 were refreshed from the documents,
and `ac-drift` reports no drift.

## T73.1 — ADR D-004, and the reference rules held against the schema (#1202)

- `docs/decisions/D-004-data-layer.md`, in D-002's shape: twelve rules (D73.1–D73.8), each naming
  the check that holds it and the task that builds the check, or saying why it is review only; the
  extension-table and link-table templates; the recorded exceptions; the composite-key targets;
  the Prisma 8 revisit conditions; the wider practice, every external claim linked and every
  inference marked (AC1–AC6).
- **Measured, not copied** (Test notes): 219 models (kernel 87, content 41, commerce 77,
  engagement 14); 319 foreign keys, tabulated by owner; modules point at four kernel tables
  (`User` 35, `Organization` 24, `Asset` 5, `SavedView` 1), and only `Asset` is organisation-scoped.
  🔴 **The breakdown's "the kernel scopes 20 models directly" was wrong:** 13 carry their own
  `organization_id`, and 7 inherit it through a parent (`Attachment`, `ExportScheduleRun`,
  `ReportScheduleRecipient`, `ReportScheduleRun`, `TransferRowError`, `TransferTouchedRecord`,
  `TranslationJob`). The composite-key list is the 13; AC2 and T73.4's current state are
  corrected, and #1202 synced (`ac-drift M73 --fix`, mirror regenerated). The pre-check's "65
  back-relations" held.
- **The rules as code:** `src/data/models/references.ts`, pure functions (`foreignKeysInSchema`,
  `classifyReference`, `ruleBreakingReferences`) and `REFERENCE_EXCEPTIONS`, the four keys D73.7
  and D73.8 record, each with its reason and M76 T76.2. The caller supplies owners and the
  dependency graph, so T73.3's `db:check` invariant 8 reads the same list from the database's
  catalogue rather than keeping a second copy. A module may reference along its `dependsOn`
  closure, not only a direct edge.
- **`test/contract/data-layer-references.test.ts`** (9 tests): no rule-breaking key but the
  excused ones, and no excuse without its key (both directions); each exception classified under
  its decision; D-004's exceptions table equal to the list; D-004's directly scoped table equal to
  the measurement, and its "yes" rows equal to the kernel tables a tenant-scoped module table
  points at today; the classifier and the parser on fixtures.
- **Prisma 8 conditions**, measured in `src/`: interactive transactions 119, batched 78,
  `increment`/`decrement` 35 in 20 files, raw SQL 137 calls in 67 files. The breakdown's
  `$extends` and isolation levels are used nowhere, so they are not conditions.
- D-002 rule 8's "Enforced by" line points at D-004's checks (DoD).
- **Checked in passing:** the two existing organisation-scoped module keys into `assets`
  (`UgcPost.attachment`, `CaseDocument.asset`) are held by the application: the upload intent
  (`assetReferenceRefusal`), and a case document's asset created in the case's organisation. No
  defect; rule 7 moves the guarantee into the database for the tables that come after.
- **Sabotage, on the committed code** (restored with `git checkout --`, `sha256sum -c` OK):

  | Break                                                | Caught by                                   |
  | ---------------------------------------------------- | ------------------------------------------- |
  | the `PendingErasure` exception deleted from the list | breaks-a-rule + the D-004 table             |
  | a new `Asset.probeEntry → Entry` key in the schema   | breaks-a-rule                               |
  | `Asset` marked "no" in D-004                         | the composite-target rows                   |
  | `dependsOn` read as direct edges only                | the classifier (gamma → alpha through beta) |
  | back-relations read as keys                          | the parser + breaks-a-rule                  |

- **Verification:** the new test 9/9; the static suites (`test/unit`, `test/endpoint/_meta`,
  `test/contract`) 312 files, 3 279 tests, whose one failure was `milestone-tracker-parity` on the
  corrected AC2 until the issue was synced; typecheck, lint and format clean.
- DoD "owner approval recorded in the status line": D73.1–D73.5 were approved with the breakdown
  (2026-09-28); D73.6–D73.8 were taken on the owner's standing mandate, and the status line says
  so. The text itself is for the owner's read in this merge request.

## T73.8 — Prisma pinned exactly, and no call can fetch it (#1209)

- `prisma`, `@prisma/client` and `@prisma/adapter-pg` are `7.9.1`, exactly; the lock's diff is the
  three specifiers (DoD).
- 🔴 **Why `npx` itself was the hazard**, not only the caret: _"When standard input is not a TTY or a
  CI environment is detected, `--yes` is assumed"_
  ([npm-exec](https://docs.npmjs.com/cli/v10/commands/npm-exec)). An `npx prisma` that runs where
  the local CLI is missing installs whatever `latest` is that day, an 8.0 release candidate when
  the research was done, and migrates with it. Every call is now `npx --no prisma`: CI, the
  Dockerfile, the stage compose `migrate` service, `scripts/worktree/new.sh`, the test harness and
  the parity test. The breakdown's alternative, `npm exec prisma`, fetches the same way; it is
  corrected.
- `test/unit/prisma-pin.test.ts` (4 tests): one exact version on major 7, equal in `package.json`
  **and** the lock (AC1, AC3); no tracked file outside the records `neutrality:check` exempts (the
  historical docs, the internal knowledge, the owner's `.claude/`, read from its own list) calls
  Prisma through `npx` or `npm exec` without `--no`, in shell or compose-array form, or names
  `prisma@<version>` (AC2); the matcher on the forms that would and would not fetch.
- **The guard caught its author:** D-004's first wording of rule 11 said the forbidden form in
  prose, and the scan named it. Reworded.
- **Found in passing:** the README's setup step said `npm run prisma:migrate` is
  `prisma migrate deploy` "in CI and production". It is `prisma migrate dev`, which offers to reset
  a database that has drifted. A `prisma:deploy` script is added, and the README and
  `docs/data-lifecycle.md` use it. T73.7 writes the rule for `prisma:migrate`.
- **Sabotage, on the committed code** (restored, `sha256sum -c` OK): `@prisma/client` at 7.9.0; a
  caret back on `prisma`; the lock's adapter at 7.10.0; the Dockerfile without `--no`; the compose
  array without `"--no"`. Each failed, the last two naming the file.

## T73.2 — The schema as a folder, split by owner (#1203)

- **Spike S2 was the task itself**, on this branch: the split was scripted (a one-time tool kept out
  of the tree), dry-run, then written. 305 blocks (219 models, 84 enums, the generator and the
  datasource) into 37 files: `prisma/schema/schema.prisma` (generator and datasource only) and 36
  domain files under `kernel/` (14), `content/` (7), `commerce/` (12) and `engagement/` (3). The
  domains are the task's own map, one list per owner, and the tool refused a model mapped twice,
  unmapped, or under an owner `modelOwner` disagrees with.
- **Moves only (ST2):** the old file's non-blank lines and the folder's are the same multiset, 11
  367 each. The one edit is the generator's `output`, which is relative to the file that declares
  it (`../` became `../../`). A banner's comment moves with the block after it, and a "— END"
  banner with the block before it, so M46's range is intact in `content/layout.prisma`.
- **Enums:** each goes to the file of the first model that uses it. The rule for an enum shared
  between owners (the kernel, or the module the others depend on) was written and not needed: no
  enum is shared. The breakdown's risk ("a module-owned enum referenced by the kernel") does not
  occur.
- **AC1:** `prisma migrate diff --from-schema <old file> --to-schema prisma/schema --exit-code` →
  exit 0, _"No difference detected."_ `prisma generate` writes to `src/generated/prisma` as
  before; the generated client differs only in declaration order.
- **ST3:** `readSchemaSources()` and `SCHEMA_DIR` in `src/data/models/schema-source.ts`, root file
  first and then by path. `modelsInSchema`, `modelsPointingAtEntry` and `modelsAddedByM46` default
  to the folder (only tests call them; nothing at runtime reads the schema). 35 test readers use
  it. 🔴 The first pass left seven reads as `readFileSync(<the folder>)`: a replacement that
  matched `"prisma/schema.prisma"` missed `"../../prisma/schema.prisma"`, and a second rule then
  turned the path into the folder. Seven tests failed with `EISDIR`, which is the loud way; the
  same slip on a reader that caught its own error would have been silent. Fixed, and the eight
  directories and files that read the schema were run again.
- **The silent readers (AC7, AC8):** `ALWAYS_FULL` matches `prisma/schema/` and `prisma.config.ts`,
  with cases on a folder file, the root file and the config. `no-client-brand` names
  `prisma/schema/kernel/identity.prisma` and requires that it exists.
- **AC2, the guard,** in `test/contract/model-slots.test.ts`: the generated client
  (`Prisma.ModelName`), every `.prisma` file under `prisma/` (reached by the config or not), and the
  registries' union name the same models; each model sits in its owner's folder, and the root file
  holds none. It extends the registry leg T72.7 wrote rather than copying it.
- **AC4:** `git grep -E 'prisma/schema\.prisma|"schema\.prisma"'` returns lines only in the
  historical records, and in places left on purpose:
  - **for the owner** (owner-edited, not touched): `.claude/skills/parallel-milestones/SKILL.md:47`
    and `.claude/skills/parallel-sessions/SKILL.md:53` still name `prisma/schema.prisma`;
  - `tools/project-mcp/knowledge/` (internal knowledge, exempt as in `neutrality:check`);
  - the SQL comments of four migrations: a migration's text is its checksum, and T73.6's squash
    removes them;
  - `docs/ISSUES.md`, which quotes #660's title from the tracker.
- **AC5 is not shown yet:** `scripts/worktree/new.sh` cuts a worktree from `origin/main`, which does
  not have the folder until this merge request merges. The two commands it runs were exercised
  from the folder here (`npx --no prisma generate`, and `migrate deploy` in the test harness's
  global setup). **After the merge:** run `scripts/worktree/new.sh` once and record it.
- **AC6:** `neutrality:check` with the 38 new files staged: 5 418 files read, no hit.
- **Sabotage, on the committed code** (restored, `sha256sum -c` OK):

  | Break                                                                     | Caught by                                                                       |
  | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
  | **AC3:** `model SilentProbe` in `prisma/probe.prisma`, outside the folder | `prisma generate` succeeded without it; the guard: `onlyFirst: ["SilentProbe"]` |
  | `commerce/wallet.prisma` moved to `kernel/`                               | the owner-folder leg, naming the four models                                    |
  | `ALWAYS_FULL` back on the old file's name                                 | two `test-impact-selection` cases                                               |
  | `no-client-brand` naming a path that does not exist                       | the existence check                                                             |

- **Verification:** the static suites and every integration and endpoint file that reads the
  schema, 327 files and 3 661 tests: 320 files green, the seven `EISDIR` files red; after the fix
  those seven again, 234 tests green. Typecheck, lint, format clean. The full suite runs at the
  milestone's gate.

## T73.3 — `db:check`, the migration invariants as a gate step (#1204)

- `scripts/db-check/`: `migrations.ts` (invariants 4–7 and 8's two file rules, pure, over any
  folder), `database.ts` (the disposable database, `migrate deploy`, the diff, the catalogue's
  foreign keys), `lists.ts` (the expiring and permanent lists), `check.ts` (the run and the report).
  `npm run db:check`; the gate's new `database` group, which CI runs on node 1 of every pipeline.
  The `contract` group would have run it on merge requests only and handed it `spec:diff`'s
  `--accepted-by` (AC14, `gate-definition.test.ts` green).
- **One database, not two.** The breakdown planned `migrate diff --from-migrations` against a
  shadow database, which Prisma resets. Invariant 2 instead diffs the database invariant 1 has just
  built (`--from-config-datasource`): the same comparison, one database fewer, and nothing handed to
  Prisma to reset. The breakdown, AC7 and AC10 are corrected, and #1204 synced.
- 🔒 **The database it touches** is `<TEST_DATABASE_URL's or DATABASE_URL's database>_dbcheck`
  (CI: `quarkino_core_test_dbcheck`), or `DB_CHECK_DATABASE_URL`. It refuses, before connecting, a
  name that does not end in `_dbcheck` or that is `DATABASE_URL`'s (AC10).
- `schemaState()` moved to `src/data/schema-state.ts`, re-exported by `install.ts`: invariant 3 asks
  install's question without loading install, and its client parameter is only `$queryRaw`.
- **AC11, the drift list re-measured:** the same four as M71 measured, after the seven migrations
  since. Three are resolved in the schema by naming the index as the migration did:
  `assets_storage_target_idx` (never declared), `short_link_click_days_campaign_idx` (Prisma derives
  `…_campaign_day_idx`), and the `stocktake_lines` unique, whose 66-character name Postgres cut at
  63 and Prisma cuts elsewhere. One is permanent: `entries.requires_entitlement`, a generated column
  Prisma reads as a default.
- **AC1, today's chain:** invariants 1–4, 7 and 8 pass with the lists applied. The expiring list has
  47 entries, each removed by T73.6's squash: 44 hand-picked timestamps that are not real times
  (`20260831016000` is 01:60), 3 timestamps two lanes shared, and one rewrite whose `ANALYZE`
  shipped in the next migration (`20260922180000`). Invariant 6 warns on 18 destructive statements
  without a header; after 1.0 they would fail. Invariant 8's list is `REFERENCE_EXCEPTIONS`, shared
  with T73.1's schema check. An expiring entry whose migration has gone fails until it is removed,
  so the list empties itself at the squash.
- **The `-- depends-on:` header** is defined here (invariant 4, AC13): a module migration's first
  line names an earlier migration of the kernel, the module, or its `dependsOn` closure.
- **Tests:** `test/unit/db-check.test.ts` (25: invariants 4–8 and the header over fixtures, the
  baseline exemptions, the lists, the guard); `test/integration/db-check.test.ts` (3: invariant 1
  naming the migration that fails, invariant 3 naming one deleted after being applied, invariant 2
  printing a field added without a migration). **AC7:** the real run is 294 migrations in 3.5 s
  locally; the CI figure is recorded when the pipeline runs.
- **Sabotage, on the committed code** (each restored, `sha256sum -c` OK, the four folders I added
  removed):

  | Invariant | Break                                                       | Red                                                              |
  | --------- | ----------------------------------------------------------- | ---------------------------------------------------------------- |
  | 1         | a migration altering a table that does not exist            | `[1] 20261001000000_broken does not apply to an empty database`  |
  | 2         | a field in `kernel/settings.prisma` with no migration       | `[2] the migrations and prisma/schema/ differ`, with the SQL     |
  | 3         | `schemaState()` reading one direction                       | the integration case: the deleted migration is not named         |
  | 4         | `20261001000000_Bad_Name`                                   | `[4] … is not YYYYMMDDHHMMSS_<name> …, lower case`               |
  | 5         | `RELEASED.lock` with one wrong hash                         | `[5] 20260929100000_entry_price_uniqueness … changed`            |
  | 6         | the same lock, now active                                   | the 18 warnings became failures                                  |
  | 7         | `ALTER COLUMN … TYPE` on `feature_flags` with no `ANALYZE`  | `[7] … rewrites "feature_flags" …`                               |
  | 8         | `PendingErasure.legalDocument` taken off the exception list | `[8] pending_erasures_legal_document_id_fkey … kernel-to-module` |
  | AC10      | `DB_CHECK_DATABASE_URL` naming `quarkino_core`              | refused before connecting                                        |

- **Verification:** the static suites, the install and parity integration files and the new ones,
  317 files and 3 410 tests green; typecheck, lint and format clean.

## T73.4 — The data contract, and the composite key a module row points at (#1205)

- `docs/data-contract.md` is generated from `/// @contract` annotations in `prisma/schema/`
  (`scripts/data-contract/contract.ts`, `scripts/gen-data-contract.ts`; `npm run gen:data-contract`).
  `gen:data-contract:check` is a step of the gate's generators group, not chained: it reads the
  schema, not another generator's output (AC1, AC5; `gate-definition.test.ts` green). The gate is
  16 steps.
- **Five columns:** `users.id`, `organizations.id`, `saved_views.id`, `assets.id` and
  `assets.organization_id`. That is every kernel column a module relation points at today, measured
  from the relations (65 of them: 35 to `User`, 24 to `Organization`, 5 to `Asset`, 1 to
  `SavedView`, each to `id`), and a unit test holds it: a new module relation to a kernel
  column outside the contract fails before any migration is written.
- **AC6:** `@contract` on a model a module owns is refused by the generator, naming `Model.field`.
- **AC2:** `assets` gets `UNIQUE (organization_id, id)` in one expand migration,
  `20260929120000_assets_organization_key`, inside the transaction, as `20260922110000` was: no
  instance exists before 1.0. T73.6's squash folds it into the baseline. `db:check` passes with it
  (295 migrations, 4.3 s). T73.1's table names `Asset` as the only kernel table that needs the
  constraint now; a "no" row gains one the day a module table points at it.
- 🔒 **AC3:** `test/integration/data-contract-composite-key.test.ts` creates an extension table by
  raw DDL in the worker's database, with `FOREIGN KEY (organization_id, asset_id) REFERENCES
assets (organization_id, id)`, and drops it after. A row in the asset's organisation is accepted;
  one pairing organisation B with organisation A's asset fails with SQLSTATE `23503` naming the
  constraint; and the same key to `memberships`, which has no such constraint, cannot be declared
  (`42830`). D-004's claim moved from **[inference]** to **[measured]**.
- **AC4:** `db:check` invariant 8 names a `REFERENCES` in a `<module>__` migration to a kernel
  column outside the contract: a warning before 1.0, a failure once `RELEASED.lock` exists. No
  migration is a module's yet, so today's run has no such finding.
- `docs/modules.md` links the contract from its "A module never alters a kernel table" rule, and
  D-004 rule 7's "Enforced by" names the test and the warning/failure split.
- **Tests:** `test/unit/data-contract.test.ts` (8: the reader, the composite-target rule, the
  refusal, the page, and the schema held to the relations); `test/unit/db-check.test.ts` 25 → 28
  (AC4 before and after the lock, and a kernel migration left alone); the integration file (3).
- **Sabotage, on the committed code** (each restored, `sha256sum -c` OK):

  | AC  | Break                                                             | Red                                                                       |
  | --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
  | 1   | an annotation's reason edited, the page not regenerated           | `docs/data-contract.md is stale`, exit 1                                  |
  | 6   | `/// @contract` on `Cart.id` (commerce)                           | the generator: `on a model a module owns: Cart.id`, exit 1; the unit test |
  | 4   | invariant 8's severity fixed at `warn`                            | `fails once the release lock exists`                                      |
  | 4   | the `REFERENCES` rule removed                                     | both AC4 cases                                                            |
  | 3   | the extension table's key made a plain `(asset_id) → assets (id)` | `refuses a row pairing organisation B with organisation A's asset`        |
  | —   | `SavedView.id` taken out of the contract                          | the cross-check: `CouponRulebook.draftAudienceView → SavedView.id`        |

- **Verification:** the seven targeted files (93 tests), then the schema-sensitive ones after
  `prisma generate` (field-contract snapshot, model slots, the media integration files: 88 passed,
  8 skipped, the live-provider suite); typecheck (three configs), lint and format clean;
  `neutrality:check` on the staged files.

## T73.5 — The squash tool, and the proof that a baseline is the chain (#1206)

- `scripts/db/squash/`: `build.ts` (`npm run squash:build`), `verify.ts` (`npm run squash:verify`),
  `catalogue.ts` (the schema as Postgres describes it), `raw-section.ts` (what the baseline adds to
  the diff), `normalise.ts` (`pg_dump` output, ST1), `dump.ts` (`pg_dump` through `docker exec`),
  `reference.ts` and `reference-side.ts` (the reference comparison), `guard.ts`.
  `scripts/db-check/database.ts`'s helpers now take the caller's guard, so the two tools share the
  plumbing and each keeps its own refusal.
- **The build** deploys the chain into `<db>_squash_a`, runs `prisma migrate diff --from-empty`,
  applies it to `<db>_squash_b`, then adds in two passes what B lacks or holds with another
  definition, each read from A's catalogue: columns first (a generated column is dropped and re-added,
  which drops the diff's indexes on it), then functions, indexes, constraints and triggers. It writes
  nothing until B matches A in every class, and nothing it cannot reproduce is skipped: an unhandled
  difference refuses the build. The output is a folder for T73.6 to move into `prisma/migrations`,
  never the live folder, where a baseline would sort first and break the next `migrate deploy`.
- **Measured on today's chain** (the breakdown's list, plus three it did not have): 12 functions, 14
  triggers, 65 CHECKs, 23 partial or expression indexes, and 5 indexes the diff writes under the
  same name with another definition (two partial uniques, the `text_pattern_ops` on
  `entries_path_prefix_idx`, the two `NULLS NOT DISTINCT`), one generated column; then
  **NOT NULL on 11 list columns and 2 defaults** (Prisma's diff writes neither, and `db:check`
  invariant 2 cannot see them for the same reason), **the label order of two enums**
  (`content_field_type`, `data_export_status`: rewritten in the diff's `CREATE TYPE`, since Postgres
  cannot reorder labels), and **one unique index the chain also made a constraint**
  (`spec_groups_id_form_id_key`, `ADD CONSTRAINT … USING INDEX`). 70 tables hold their columns in
  another order: reported, not a difference (AC10).
- **The verify** builds A from the chain and B from the baseline through `migrate deploy` and
  compares three ways, exiting non-zero on any difference: the catalogue by name and definition,
  19 classes, each count measured on both sides and printed (AC4); with `--dump`, `pg_dump
--schema-only` of both run in the Postgres container and normalised; and the reference data.
- **The reference comparison, corrected at T73.5.** As written, AC3 and AC7 could not both hold:
  with A emptied before sync, an A-against-B comparison cannot see a row missing from sync's
  definitions, since both sides run the same sync. The comparison therefore asks two questions:
  (1) does install give back every row the chain inserted (A's rows snapshotted, every table
  truncated, bootstrap run); (2) does install write the same rows on both schemas (row by row over
  the reference tables, by count over every table). The emptying is load-bearing for (1), which is
  where AC3's row is found. Each side runs in a process of its own with that side's `DATABASE_URL`:
  bootstrap reads settings through the process's client, and one side's caches must not reach the
  other. AC3, AC7 and AC8 are reworded in the breakdown and #1206 synced.
- **AC1, the real chain** (295 migrations, Postgres 17.10): build 4.7 s; verify 11 s, identical on
  all three: tables 219, columns 2 466, functions 12, triggers 14, checks 65, indexes 791 (21
  partial, 7 expression), foreign keys 319, enums 84, generated columns 1, the same on both sides;
  `pg_dump` 1 439 statements a side, identical once normalised; 15 reference rows the chain
  inserted, all given back, and 2 363 rows after install on each side over 31 reference tables, row
  counts equal over 219 tables.
- 🔒 **AC5:** `guard.ts` refuses, before connecting, any database not named `…_squash_a` or
  `…_squash_b`, and `DATABASE_URL`'s. The reference child checks it against the parent's
  `DATABASE_URL`, since its own is the side's. It truncates every table, so it guards first.
- **Tests:** `test/unit/squash-normalise.test.ts` (8, ST1's cases), `test/unit/squash-raw-section.test.ts`
  (11: the enum rewrite, both passes, the comparison, the guard), `test/integration/squash.test.ts`
  (12, a three-migration fixture with one of every object: the build, the same bytes twice (AC6),
  verify identical with column order reported, the seven lost-object cases (AC2), the enum order,
  and the guard on a port nothing listens on), `test/integration/squash-reference.test.ts` (3, on
  the real chain: AC3, AC7, AC8). None needs `pg_dump` (AC11).
- **Sabotage, on the committed code** (each restored, `sha256sum -c` OK, no squash database left):

  | AC   | Break                                        | Red                                                                |
  | ---- | -------------------------------------------- | ------------------------------------------------------------------ |
  | 9    | the catalogue compares names only            | the generated column, `NULLS NOT DISTINCT` and enum-order cases    |
  | 5    | the guard accepts any name                   | the unit guard case, and the integration one (it tried to connect) |
  | 3, 7 | the chain's rows never emptied               | AC3: the probe row is adopted and nothing is named                 |
  | 8    | install follows `QUARKINO_MODULES`           | AC8: no commerce rows under `QUARKINO_MODULES=content`             |
  | 6    | a timestamp in the header                    | `writes the same bytes twice`                                      |
  | 10   | the enum labels left in the schema's order   | the build refuses: `enums: squash_probe_state differs`             |
  | ST1  | the normaliser sorts every statement's lines | the CHECK, function-body and enum-order cases                      |

- **Verification:** the six squash, db-check and data-contract files together on three workers (40
  tests, no collision); the scripts meta suites (148 tests); typecheck (three configs), lint and
  format clean.

## T73.7 — `docs/migrations.md`: how to write a migration here (#1208)

- **The page** covers:
  - drafting a migration;
  - the kernel's and a module's, with a worked `-- depends-on:` example;
  - what the schema cannot declare;
  - an index on a large table after 1.0;
  - expand and contract, with a worked rename across three releases;
  - `ANALYZE` after a rewrite;
  - a section per `db:check` invariant;
  - the squash runbook (T73.6's order);
  - the post-1.0 rules;
  - the wider practice, cited: the Postgres `CREATE INDEX`, `ALTER TABLE` and `ANALYZE` pages,
    prisma#14456 and prisma#22922, Prisma's expand-and-contract guide, Fowler's ParallelChange,
    and `strong_migrations`.

  It is written ahead of T73.6, which depends on it and will correct the runbook if its run
  differs. The owner reads the page in this MR (the task's DoD).

- **AC4 — `npm run db:migration -- <name> [--module <id>]`,** the command the page names instead of
  `prisma migrate dev` (`scripts/db-check/new-migration.ts`). It:
  1. builds the folder into `<db>_dbcheck_draft`;
  2. takes Prisma's diff against `prisma/schema/`;
  3. sets aside what `db:check`'s permanent list holds;
  4. names the folder with the current UTC time, or one second after the folder's last migration
     when that sorts later;
  5. heads a module's draft with the last migration it may build on.

  `migrate dev` would write `ALTER TABLE "entries" ALTER COLUMN "requires_entitlement" DROP DEFAULT`
  into every migration, and Postgres refuses that on a generated column (measured: "column … is a
  generated column").

- **AC2:** `db:check` prints each invariant's findings under a line naming its section,
  `docs/migrations.md#invariant-N-…` (`INVARIANTS` in `scripts/db-check/migrations.ts`,
  `renderFindings` in `check.ts`). A test holds every anchor to a heading, slugged as GitHub and
  GitLab slug them.
- **AC1, once:** `npm run db:migration -- orders_open_probe_index` drafted
  `20260929145043_orders_open_probe_index`, with 0 statements from the schema. The page's partial
  index went into it, and `npm run db:check` passed on the first run (296 migrations, 3.6 s,
  0 failures). The folder was then removed; it was never committed.
- **AC3:** `docs/modules.md` links D-004, `docs/data-contract.md` and `docs/migrations.md`.
- **AC5, and the examples as tests.** The page's SQL blocks are marked
  (`<!-- example: <id> [<name>] -->`) and read by `test/helpers/migrations-page.ts`:
  - the worked module migration passes invariants 4 and 8 (its keys point at contract columns),
    and fails 4 without its first line;
  - the contract half passes invariant 6, and fails it without `-- contract-of:`;
  - the concurrent index, the constraint that adopts it, the partial index, and both halves of
    expand and contract deploy through `migrate deploy` in
    `test/integration/migration-patterns.test.ts`. That is T73.4's condition, met: the post-1.0
    pattern is tested before the page documents it.
- 🔴 **Found and measured: Prisma 7.9.1 does not apply a migration atomically.** It sends a file's
  statements one at a time, each committing alone, so a file that fails on its third statement
  leaves the first two applied. `CONCURRENTLY` beside another statement is therefore accepted, the
  opposite of what prisma#22922 describes for earlier versions, and of what this page first said.
  `BEGIN; … COMMIT;` makes a file atomic, but Prisma then reports only "current transaction is
  aborted", losing the cause. The integration test pins both behaviours, so a Prisma upgrade that
  changes either goes red.

  Whether to wrap is a convention for every future migration, so it is filed as **#1295**
  (spike, M74) and linked to T74.8 (#1220), where a half-applied upgrade matters. The page says
  what was measured and how to recover. The breakdown's T73.4 AC2 and that migration's comment
  both said "inside the migration's transaction", and both are corrected; the comment edit
  changes a pre-1.0 checksum that T73.6 folds into the baseline.

- 🔴 **Fixed: `deploy()` could deploy nothing and report success.** The generated Prisma config
  resolved a relative migrations path from its own directory, and Prisma deploys a folder it
  cannot find as "no migration found", exit 0. A probe passing a relative path got a green run
  with nothing applied. `configFor` now resolves the path and refuses a folder that holds no
  migration, and `test/integration/db-check.test.ts` has the case.
- 🔴 **Fixed before it shipped: `db:migration`'s argument parsing.** With no `--module`, it
  skipped index 0, which is the name. AC1's run found it; `parseArguments` is now tested.
- **Tests:**
  - `test/unit/migrations-page.test.ts` (7);
  - `test/unit/new-migration.test.ts` (6);
  - `test/integration/migration-patterns.test.ts` (5);
  - `test/integration/db-check.test.ts`, from 3 to 4.
- **Sabotage, on the committed code** (each restored, `sha256sum -c` OK, no database left):

  | AC  | Break                                                          | Red                                                          |
  | --- | -------------------------------------------------------------- | ------------------------------------------------------------ |
  | 2   | invariant 6's anchor made one the page has no heading for      | `has a heading on the page for each of the eight invariants` |
  | 5   | the worked module migration's header deleted from the page     | the invariant 4 case                                         |
  | 4   | the warning no longer names the statement `migrate dev` writes | `names every object it would undo`                           |
  | —   | the contract example's `-- contract-of:` deleted               | the invariant 6 case                                         |
  | —   | `deploy()` back to the unresolved, unchecked path              | `refuses a folder it cannot find`                            |
  | —   | the draft named by the clock alone                             | `sorts after the folder's last migration`                    |
  | —   | the page's `CONCURRENTLY` example wrapped in `BEGIN`/`COMMIT`  | the deploy of the page's patterns                            |

- **Verification:** 19 targeted files, 191 tests, including the db-check, squash, data-contract,
  gate-definition, parity and meta suites. Typecheck (three configs), lint and format are clean.

## T74.1 — ADR D-005: versions, support window and upgrade paths (#1213)

- `docs/decisions/D-005-versions-and-upgrades.md`: D74.1–D74.9 as eight decisions:
  - what SemVer protects;
  - one lockstep version;
  - the tags, and the digest a deploy pins;
  - upgrade paths and `release-policy.json`;
  - the support window;
  - no downgrade, and what rollback means;
  - the development version;
  - retention.

  Then a table mapping #1149's D1–D7 and AC1–AC8 to their tasks, the wider practice, cited, and
  inferences marked. T74.1 runs beside M73 as the breakdown allows ("T74.1–T74.7 do not need
  M73"), while T73.6 waits for !291.

- **AC1:** every one of #1149's fifteen IDs maps to a task, or to one of the three deviations and
  no other: the `package.json` write-back (D74.2), `instance:manage` without super_admin (D74.7),
  releases kept for good (D74.9).
- **AC2:** "experimental" means no SemVer promise. A break in the module API is a minor, with an
  upgrade note, until M77.
- **AC3:** the ADR cites GitLab's upgrade paths, maintenance policy and registry administration,
  Conventional Commits, `semantic-release/gitlab`, the semantic-release FAQ (checked: it recommends
  `0.0.0-development`) and SemVer §11. One claim carried over from the breakdown without a source
  (GitLab shows its version only to signed-in users) is dropped rather than stated.
- **AC4:** deleting a tag frees no disk without registry garbage collection. On the company's GitLab it
  is recorded as unconfirmed: the owner did not know, 2026-09-29.
- **AC5, the development version.** `0.0.0-development` has no place in the release order.
  - SemVer precedence would make any release a legal upgrade from any development install,
    including one a squash has replaced.
  - The installed version is the newest **release** an instance has recorded, so development rows
    are skipped.
  - An instance with none is a development install, judged by its migration history: no `unknown`
    migration, or refused.
  - This gives stage, which alternates between releases and `edge`, a coherent history. T74.7 AC6
    tests it.
- **DoD:** the approvals are recorded in the ADR's status (D74.1–D74.5 by the owner on 2026-09-28;
  D74.6–D74.9 on the standing mandate). #1149's description now ends with a link to the ADR, its
  text otherwise unchanged. D-004 rule 9 links D-005 §4.
- **Tests:** `test/contract/versions-adr.test.ts` (7):
  - the table has exactly #1149's fifteen rows;
  - every task it names exists, and so does every AC it cites, counted from the breakdown;
  - exactly the approved deviations;
  - AC2 to AC5's statements are present.
- **Sabotage** (restored, `sha256sum -c` OK):
  - the AC8 row deleted → `has one row for each of D1–D7 and AC1–AC8`;
  - `T74.4 AC14` cited → `names, in every row, a task that exists, with criteria it has`;
  - a fourth deviation → `names exactly the three deviations`.

## T74.2 — The release job: semantic-release on GitLab, manual, with an rc channel (#1214)

- `.releaserc.json`:
  - the commit analyzer and the notes generator, both on `preset: "conventionalcommits"`, and
    `@semantic-release/gitlab`;
  - no `npm` publish and no `git` write-back;
  - branches: `main`, `next` as `rc`, and `+([0-9]).+([0-9]).x` for D74.5's backports;
  - `tagFormat: "v${version}"`.
- `package.json` is `0.0.0-development`. Three exact development dependencies: `semantic-release`
  25.0.9, `@semantic-release/gitlab` 13.3.3 and `conventional-changelog-conventionalcommits` 9.3.1.
- **The preset is 9.3.1, not the newest 10.4.0 (measured).** Preset 10 needs
  `conventional-changelog-writer` 9. The newest notes generator, 14.1.1, which semantic-release
  25.0.9 brings, ships writer 8. With 10.4.0 every notes run failed with "Missing helper … requires
  conventional-changelog-writer@9 or newer". The fixture test found it and fails if the two drift
  apart again.
- `.gitlab-ci.yml`:
  - **Workflow rules.** Beside the two it had (merge requests, the default branch), it admits a
    `v*` tag (`^v\d+\.\d+\.\d+(-rc\.\d+)?$`), `next` and `N.N.x`, and nothing else.
  - **A `release` stage and job**, on `node:24` (semantic-release 25 needs Node ≥ 22.14).
    - `GIT_DEPTH: "0"`, since the analyzer needs every tag and commit since the last release.
    - `interruptible: false`: a cancelled run could leave a tag without its release.
    - `needs: [test_job]`.
    - Manual on `main`, `next` and `N.N.x`, never on a merge request.
    - The script: `npm ci --ignore-scripts`, then the stable guard, then
      `npx --no semantic-release`.
- `scripts/release/stable-guard.ts` (AC8): on the default branch, it refuses unless `v1.0.0` exists
  or `RELEASE_STABLE_ENABLED=true`. The refusal names the variable and exits 1 before
  semantic-release runs. semantic-release's first stable release is `1.0.0`, and one stray click
  must not cut it before M75.
- **GitLab (CE 18.9), applied through the API at the task's start, per the owner.** The before and
  after states were read back from `protected_branches` and `protected_tags`:

  | Protected ref | Before                               | After                                                |
  | ------------- | ------------------------------------ | ---------------------------------------------------- |
  | `main`        | push Maintainers · merge Maintainers | push **No one** · merge Maintainers · force-push off |
  | `next`        | —                                    | push **No one** · merge Maintainers · force-push off |
  | `*.*.x`       | —                                    | push **No one** · merge Maintainers · force-push off |
  | tag `v*`      | — (no protected tag)                 | create **Maintainers**                               |

  CE accepts a `PATCH` of a protected branch's access levels and changes nothing, so `main` was
  unprotected and protected again at once. Nothing was pushed in between.

- **AC5 waits for the owner.** The settings half is done. The token is not created yet:
  - a project access token, role Maintainer, scopes `api` + `write_repository`;
  - stored as the masked, protected CI/CD variable `GITLAB_TOKEN`.

  The refused push to `main` with it, and its role and scopes, are recorded here once it exists.
  #1214 stays open until then.

- **Tests.** Three files, 20 tests:
  - `test/unit/release/semantic-release.test.ts` (10) runs semantic-release itself (`dryRun`,
    `ci: false`) with the repository's configuration minus the GitLab plugin. Each case uses a
    fixture history in a temporary `git init` with a local bare remote, so it sees real tags and
    nothing reaches GitLab. It replaces an MR dry run (AC6).

    | History                            | Next version                                 |
    | ---------------------------------- | -------------------------------------------- |
    | only `fix:`                        | `1.0.1`, and the notes name both fixes (AC1) |
    | `feat:`                            | `1.1.0` (AC2)                                |
    | `BREAKING CHANGE:`                 | `2.0.0` (AC2)                                |
    | `feat!:`, no footer                | `2.0.0` (AC7)                                |
    | `next`                             | `1.1.0-rc.1` (AC3)                           |
    | `docs`/`chore`/`test` only         | no release (AC4)                             |
    | a `fix:` on `1.1.x` after `v1.3.0` | `1.1.1` (AC9)                                |
    | no tag at all                      | `1.0.0`, why AC8's guard exists              |

    Loading the configuration also checks the presets, the three plugins, and that the GitLab
    plugin resolves with its `verifyConditions` and `publish`.

  - `test/unit/release/workflow-rules.test.ts` (6) evaluates the workflow rules and the job's rules
    for each ref (AC10), through `test/helpers/gitlab-rules.ts`:
    - a pipeline for `v1.2.3`, `v1.0.0-rc.1`, `next`, `1.1.x`, `12.34.x`, a merge request and
      `main`;
    - none for the branches `feature/x`, `1.x`, `1.1.x-old`, `next-thing`, `x.1.x` or this one,
      nor for the tags `v1.2`, `1.2.3`, `v1.2.3-beta.1`, `v1.2.3-rc`, `release-1` or `v1.2.3.4`;
    - the job manual on `main`, `next` and `1.1.x`, and absent from merge requests, tags and
      feature branches.
  - `test/unit/release/stable-guard.test.ts` (4) covers AC8.
- **Checks.** Typecheck, lint, `licences:check` (303 shipped packages; the new ones are development
  only), `neutrality:check`, `gate-definition` and `prisma-pin`: green.
- **Sabotage** (on the commit, restored, `sha256sum -c` OK):

  | Sabotage                                      | Tests that failed                            |
  | --------------------------------------------- | -------------------------------------------- |
  | the analyzer on the default preset            | the preset check, and `feat!:` → major (AC7) |
  | `next` dropped from `branches`                | the branches check, and the rc case (AC3)    |
  | the `N.N.x` workflow rule widened to `/\.x$/` | "for no other branch push" (AC10)            |
  | the guard taking any value of the variable    | "when the variable says so" (AC8)            |

- **No tag is cut in M74 (D74.6).** The job has not run in a pipeline, and it cannot run on this
  branch's merge request. Its first real run is M75 T75.3's `v1.0.0-rc.1`.
- **Fixed in `e5d2dff7`, found during T74.3.** The project's one online runner (77) takes only jobs
  tagged `international` (`run_untagged: false`, read from the API). The `release` job was
  committed without the tag, so it would have waited in `pending` until it timed out. It carries
  the tag now. `test/unit/ci-runner-tags.test.ts` holds every job to it, reading a job's own tags
  or those of the template it extends. Sabotage: the tag removed → `release runs on a runner
tagged international`.

## T74.3 — Release hygiene: the breaking marker and upgrade notes (#1215)

- **`release:hygiene`**, a job in the test stage on every merge request (`needs: []`, tagged
  `international`), runs `scripts/release/hygiene.ts` over `$CI_MERGE_REQUEST_DIFF_BASE_SHA..HEAD`
  and `$CI_MERGE_REQUEST_LABELS`. Locally:

  ```sh
  npx tsx scripts/release/hygiene.ts --base <rev> [--labels a,b]
  ```

- **The label and the marker (AC1).** Whether the range is breaking is asked of the release's own
  commit analyzer, with `.releaserc.json`'s preset. So a marker the check accepts is one the release
  reads, `!` and footer alike.
  - Commits go newest first, as semantic-release passes them. Its revert filter drops a reverted
    commit only when it meets the revert first. I had them oldest first, and a reverted `feat!:`
    still read as breaking; the test found it.
  - A marker with no label names each marked commit. A label with no marker names the label and
    the commit count.
- **Upgrade notes (AC2–AC4).** `docs/upgrade-notes/<name>.md`, with front matter `kind`
  (`migration` | `env` | `module`), `action` (`required` | `none`) and a body. A range that does one
  of these must add a note of that kind:
  - adds a migration (a renamed migration folder counts, since it is new to Prisma);
  - changes `src/config/env.schema.ts`;
  - changes a module's `id` or `dependsOn`. These are read statically from `defineModule({...})` at
    both ends of the range; `dependsOn` is compared as a set, and an added or removed module
    counts.

  A malformed note fails whether or not a trigger asked for it, and so does an unknown front-matter
  key (a misspelt `action` is refused, not ignored). A renamed note answers no trigger.

- **The range, however deep the clone (AC6).** A clone that does not reach the base is unshallowed
  once. One that still does not reach it fails, rather than checking part of the range.
- **The release notes (AC5, AC7).** A local plugin in `.releaserc.json`,
  `./scripts/release/upgrade-notes.mjs`, appends the notes **added** between the previous release
  and this one, read from git.
  - It groups them `Action required` first, then `No action needed`.
  - The `.mjs` is a shim that loads the TypeScript through tsx's `tsImport`, because semantic-release
    loads a plugin with a bare `import()`.
  - A malformed note fails the release rather than vanishing from it.
- **Docs.**
  - `docs/upgrade-notes/README.md` is the convention.
  - The first note, `assets-organization-key.md`, covers T73.4's migration: `action: none`, and why.
  - `docs/migrations.md` step 5 and `db:migration`'s closing line point at the convention.
  - `docs/api-versioning.md` says the label needs its marker, and that CI reads labels when the
    pipeline is created.
- **This merge request's own range** passes the check unlabelled (T73.4's migration, with its note).
  With `breaking-change` it would fail: none of its commits carries a marker. The squash (T73.6)
  adds a migration and will need its own note.
- **Tests.** 50 in `test/unit/release/`, 30 of them new:
  - `hygiene.test.ts` (17), over fixture ranges in a real repository. The AC6 case is a 20-deep
    clone of 25 commits whose only marker is the first; it also checks that a base which is not an
    ancestor is refused.
  - `upgrade-notes.test.ts` (9) covers parsing and rendering.
  - `semantic-release.test.ts` (+3): AC5, AC7, and a malformed note failing the release.
  - `workflow-rules.test.ts` (+1): the job runs on merge requests only.
  - `test/helpers/git-fixture.ts` is shared with T74.2's test.
- **Sabotage** (on the commit, restored, `sha256sum -c` OK):

  | Sabotage                                    | Tests that failed                                                 |
  | ------------------------------------------- | ----------------------------------------------------------------- |
  | the analyzer's preset dropped               | the `!` marker, "a label with its marker", and the 25-commit case |
  | commits oldest first                        | the revert case, and the marked commits' order                    |
  | no unshallow                                | the 25-commit case                                                |
  | `--diff-filter=AM` in the notes             | AC7, a note released twice                                        |
  | `dependsOn` left out of a module's identity | the module trigger                                                |

- **DoD, "one real MR shows the job":** this branch's merge request, once opened. Its pipeline is
  the first to run `release:hygiene`.

## T74.4 — Image tags, OCI labels, and a cleanup policy that keeps releases (#1216)

- **A defect found first, fixed in its own commit (`e9f323a3`).** M69's `1771d339` made `npm ci`
  run `prepare` (`node scripts/hooks/install.mjs`). The `Dockerfile` ran `npm ci` with only the
  package files copied in, so the image build failed:

  ```text
  Error: Cannot find module '/app/scripts/hooks/install.mjs'
  ```

  - No merge-request pipeline builds the image, so !291's pipeline was green. Once merged, `main`
    goes red at `build_and_push_job` until this branch lands.
  - Reproduced with a local `docker build` on 2026-09-29. The defect, with the fix and the
    cherry-pick option, is noted on !291.
  - The hook file is now copied in before `npm ci`. It sees no `.git` and does nothing, and
    dependencies' install scripts run as before.
  - `test/unit/release/dockerfile.test.ts` holds every file a root lifecycle script runs to a
    `COPY` above `npm ci`.

- **`scripts/release/image.ts`** decides every tag and runs in `build_and_push_job`
  (`docker:28-cli`). The image has Alpine 3.22, buildx 0.29 and, after `apk add`, Node 22.23,
  which strips the types itself. So the file imports only Node's built-ins.
  - **`main`** pushes `edge` and points `cache` at its digest. `latest` is stable releases only:
    the first such build deletes the `latest` older builds pushed (AC7), given `GITLAB_TOKEN`;
    without it, it says so.
  - **A `v` tag** pushes `X.Y.Z` (or `X.Y.Z-rc.N`). It then moves each rolling tag the release
    is the newest stable of its line for (`X.Y`, `X`, `latest`), decided from the protected git
    tags. A backport moves only its own line (AC6); an rc moves nothing.
  - **Immutability (AC2).** Before building it reads `X.Y.Z` from the registry.
    - Absent: build and push.
    - Built from this commit (its `org.opencontainers.image.revision` label): no build, no push,
      and the rolling tags still move.
    - Built from another commit: the job fails before building. On Free/CE this is the only
      immutability there is.
  - **The digest (AC8).** The release records it as an `image` link to
    `https://<registry>/v2/<path>/manifests/<digest>`.
    - The job waits for the release the release job creates, up to 5 minutes.
    - It records the link once, and refuses a release that records another digest.
    - It fails without `GITLAB_TOKEN`; a re-run does not push again.
  - The pushed digest goes to `image.env` (`IMAGE_DIGEST_REF`) for the deploy.
- **The deploys pin a digest (AC5).** `.stage_deploy` runs `image.ts deploy-target`:
  - `deploy_stage` takes the digest its pipeline's build pushed;
  - `deploy_stage_tag` (`TAG=1.2.3`) resolves the tag to its digest, and refuses unless the
    release records the same one;
  - neither takes `edge` or `latest`.

  Both run only once `$STAGE_HOST` is set (#535), so they are shown by their definitions and by
  `deploy-target` run in the CI image (below).

- **CI.**
  - `build_and_push_job` runs on the default branch and on release tags, with
    `needs: test_job` optional so a tag pipeline creates it (AC10).
  - `LATEST_TAG` and `CACHE_TAG` are gone.
  - The interim 🔴 comments ("nothing to roll back to") are replaced by what happens now (#1149
    DoD 1).
- **Dockerfile (AC1, AC9).** `QUARKINO_VERSION`, `QUARKINO_COMMIT` and `QUARKINO_BUILD_DATE` are
  build args below the last `RUN`, baked into `ENV` and the OCI `version`/`revision`/`created`
  labels.
  - Built twice locally, changing only the commit, with nothing else touched: all eight steps
    `CACHED`, and the image carries the new commit in its label and its `ENV`.
  - An earlier attempt re-ran `COPY . .` because a test file changed between builds: the build
    context includes `test/`.
- **The push, rehearsed** in `docker:28-cli` exactly as the job runs it, against the scratch
  repository `…/quarkino-core/rehearsal-push` with rehearsal versions (`--released`,
  `--no-record`, a `FROM scratch` image). What the registry held afterwards:

  | Step                                      | Result                                                                            |
  | ----------------------------------------- | --------------------------------------------------------------------------------- |
  | R1 `v1.3.0`                               | `1.3.0`, `1.3`, `1`, `latest` → `sha256:56dcbca2…`                                |
  | R2 backport `v1.1.5`                      | `1.1.5`, `1.1` → `sha256:e20413f3…`; `1` and `latest` stayed on 1.3.0             |
  | R3 `v1.3.0` re-run, same commit           | "1.3.0 exists, built from 1111…: not pushed again"; rolling tags re-pointed       |
  | R4 `v1.3.0` from commit 3333…             | refused before building: "…a release image is never overwritten"                  |
  | R5 `v2.0.0-rc.1`                          | `2.0.0-rc.1` only                                                                 |
  | R6 `edge`                                 | `edge`, `cache` → `sha256:2caa5ce1…`; `latest` (a stable release there) untouched |
  | D1 `deploy-target`, edge digest           | prints `…@sha256:2caa5ce1…`                                                       |
  | D2 `deploy-target`, `…:edge`              | refused: "A deploy pins a digest, never edge or latest"                           |
  | D3 `deploy-target`, `TAG=1.3.0`, no token | refused (the release's record cannot be read)                                     |

- **The cleanup policy (D74.9), applied through the API on 2026-09-29.**

  |         | Before                         | After                                                                |
  | ------- | ------------------------------ | -------------------------------------------------------------------- |
  | keep    | none                           | `^(latest\|edge\|cache\|v?\d+\.\d+\.\d+(-rc\.\d+)?\|\d+\.\d+\|\d+)$` |
  | remove  | `.*` older than 90d, keeping 5 | `.*` older than **14d**, `keep_n` none                               |
  | cadence | 7d, next 2026-10-03            | 7d, next **2026-10-06 19:24**                                        |

  `KEEP_TAGS` in `image.ts` is the same regex, with a test that every tag the job can push
  matches it.

- **AC4, demonstrated.** GitLab runs the policy's rules on a schedule and gives no way to run them now,
  so the same rules were run through the bulk tag-delete API on a scratch repository
  (`…/rehearsal`, registry repository 138): `name_regex_delete=.*`, `name_regex_keep` the regex
  above, and `older_than=1h`. The repository was seeded at 19:08 with 18 tags, and the delete ran at
  20:13 (202, asynchronous). Kept, exactly the nine the regex names: `latest`, `edge`, `cache`,
  `1.2.3`, `v1.2.3`, `1.0.0-rc.1`, `1.2`, `1`, `10.20.30`. Removed, exactly the other nine:
  `throwaway`, `1.2.3-beta.1`, `sha-abc123`, `1.2.3.4`, `mr-42`, `v1.2`, `latest-old`, `1.2.x`,
  `rc`. What the scheduled run does with `older_than=14d` on the real repository is #1296's to
  record.
- **Dated items (DoD), filed as #1296:** the policy's first run on 2026-10-06, and `latest`'s
  retirement by the first `main` build after this merges. `latest` still names a `main` build from
  2026-09-23.
- **Tests.** `image.test.ts` (30), `dockerfile.test.ts` (6), and `workflow-rules.test.ts` (+4):
  - the tag decisions (AC1, AC6) and `pushDecision` (AC2);
  - `publish` on `main` and on tags against an in-memory registry and GitLab: the half-push
    re-run, the refusal before any build, the wait for the release, the single record, a registry
    error not mistaken for a missing tag;
  - `deployTarget` (AC5, AC8);
  - the policy regex;
  - the job rules (AC10).
- **Sabotage** (on the commits, restored, `sha256sum -c` OK):

  | Sabotage                          | Tests that failed                         |
  | --------------------------------- | ----------------------------------------- |
  | the hook's `COPY` removed         | "every file a root lifecycle script runs" |
  | a `RUN` below the version args    | "below the last RUN" (AC9)                |
  | `latest` moved for any release    | 4: the backport and no-move-back cases    |
  | `X.Y.Z` always pushed             | 5: AC2 and the release record             |
  | any `IMAGE_DIGEST_REF` accepted   | "refuses a name" (AC5)                    |
  | `needs: test_job` not optional    | AC10                                      |
  | `X.Y` dropped from the keep regex | "keeps every tag this job can push"       |

- Left on this machine: the local images `quarkino-core:t744-a`, `-b` and `-c` (only `docker image
prune -a` is approved for clean-up). The scratch registry repositories `…/rehearsal` (138) and `…/rehearsal-push` (139)
  were deleted after AC4 (both `delete_scheduled`); the real repository (105) was not touched.

## T74.5 — The version surface (#1217)

- **`src/version.ts`** reads what the image carries: `QUARKINO_VERSION`, `QUARKINO_COMMIT` and
  `QUARKINO_BUILD_DATE`.
  - Absent, it answers `0.0.0-development` with the checkout's commit (git, asked once), and
    never fails.
  - It is the only reader in `src/` (AC9). Install, the reference sync and the bootstrap stamp
    its version.
- **`GET /admin/system/info`** is gated on `instance:manage` alone (D74.7). It returns:
  - the version, commit, build date and Node version;
  - the newest applied migration, with the `pending`, `unknown` and `failed` counts;
  - the kernel and each enabled module with the feature keys it brings (IDEA-70.1, #1169).

  The upgrade history joins it in T74.8.

- **`GET /admin/system/extension-points`**, behind the same gate, lists every slot of
  `SLOT_CATALOGUE`. For each open one it gives what this app composed, with its owner. Reference
  data and recipes come from their own registries (IDEA-72.1, #1199). `buildApp` decorates the
  app with its selection for these routes.
- **`/health`** adds `version` only when `EXPOSE_VERSION=true` (a new boolean, default false), and
  never the commit. `/docs/json` carries neither: `info.version` stays the contract's.
- **One boot line** for the API and the worker: `version=… commit=… modules=[…]`.
- **The contract (AC5).**
  - `spec:diff` against the previous commit reports three additive changes: two new paths and
    `/health`'s optional `version`. No breaking change.
  - The policy walk gives both routes `authenticated-read`.
  - No capability is added.
  - Scenario docs are under `docs/endpoints/scenarios/admin-system/`, with bundle `T30.206`.
  - Inventory, collection, modules, and the M30 bundle sections are regenerated. `boot-cost` pins
    `/admin/system: 2` and kernel 307.
- **Tests.**
  - `test/endpoint/admin/system-info.test.ts` (6):
    - AC1 with a baked `7.31.59` and commit;
    - AC2 for a guest, an admin and a `super_admin`;
    - AC4 against `git rev-parse HEAD`;
    - AC3 with a second app built with `EXPOSE_VERSION=true`;
    - AC7;
    - AC9 as a walk of `src/`.

    The values are chosen so no schema or example holds them: the first draft's `0123456` prefix
    was already in `/docs/json`.

  - `system-extension-points.test.ts` (3) runs an app of every module and one of `content`
    alone. `commerce` and `engagement` appear in the first and in no entry of the second (AC6).
  - The boot line in `module-selection` and `worker-start` (AC8).
- **Found on the way.** `docs/modules.md` had grown past its one-page limit (251 lines, held under
  250 by `gen-modules.test.ts`) in T73.4 and T73.7. I had not run that test then. It is trimmed
  back in `d74fbcbf`.
- **Sabotage** (on the commit, restored, `sha256sum -c` OK):

  | Sabotage                                    | Tests that failed                         |
  | ------------------------------------------- | ----------------------------------------- |
  | gated on `settings:manage`                  | the `super_admin` refusal, both endpoints |
  | `/health` always names the version          | the liveness S4 and AC3                   |
  | `/health` names the commit, schema included | AC3                                       |
  | reference data read from every module       | AC6                                       |
  | the baked version ignored                   | AC1, AC3                                  |

  An earlier try added the commit to the controller alone. The response schema dropped it, so AC3
  stayed green: the schema is a second line.

## T74.6 — The `quarkino` CLI (#1218)

- **One tool.** `src/cli.ts` compiles to `dist/cli.js`, named by `package.json`'s `bin`. It reads
  its arguments with `util.parseArgs`, so there is no new dependency. The commands:
  - `install`: migrate, then `installInstance`, with `--recipe`, `--profile dev`, `--input` and
    `--allow-demo`;
  - `data:sync`;
  - `recipe list|plan|apply|remove`, where a path reads an operator's file;
  - `version`, which reports what T74.5 does;
  - `secrets:bootstrap`.

  `upgrade` and `preflight` are T74.8's and T74.7's.

- **The exit codes and `--json`** are its public surface: 0 done, 1 failed, 2 refused by
  preflight, and 3 for a command line it does not read, printed with the usage. `--json` on any
  command writes one document to stdout, which `src/cli/output.schema.json` describes
  (`additionalProperties: false`), and the text to stderr.
- **Passwords.** A generated password (the owner's, the developer's, or one a recipe minted) goes
  through `Reporter.secret` and nowhere else. It is shown once, framed, on stderr; under `--json`
  it appears once in `credentials[]`. The document's `result` never holds one.
- **The migration runner** is `npx --no prisma migrate deploy`, from the package root. It uses
  the local Prisma CLI that T73.8 pinned, and a missing one fails rather than fetching one.
- **Bootstrap's inputs.** The flags win over the environment; a password comes only from the
  environment. The install runs inside `runInComposition(composeUnits(unitsWithLocalesDirectory(…)))`,
  so an operator's language is a default locale bootstrap accepts (AC8).
- **The report printers** move from `scripts/data-lifecycle/` into `src/cli/describe.ts`, inside
  the build's `rootDir`. What changes around them:
  - `scripts/data-lifecycle/{install,sync,recipe,bootstrap}.ts` and
    `scripts/bootstrap-secrets.ts` are deleted.
  - `data:install`, `data:sync`, `data:recipe`, `prisma:seed`, the seed hook and
    `bootstrap:secrets` run the CLI, and `npm run quarkino -- <command>` runs it bare.
  - `data:bootstrap` is removed, with a note in `docs/data-lifecycle.md`: bootstrap is the
    install's first phase.
  - `data:upgrade` stays a script until T74.8.
- **Two decisions the task text did not make.**
  - _Commands load when they run._ The static graph of `run.ts` read `.env` (through
    `config/load-env.ts`) before any command ran, so `secrets:bootstrap` counted a value only the
    file held as one the environment set. Loading on demand also means `version` and
    `secrets:bootstrap` never load the database layer. `.env` is read, quietly, for the three
    commands that use the database.
  - _A command ends its process._ The first spawned install of `demo-users` finished its work
    and then never exited: the notification queue's Redis connection kept it alive, and a deploy
    step would have hung the same way. The recipe commands also left the database pool open for
    pg's idle timeout. Neither the server nor the worker closes these, since both run until
    stopped. Now every connection `createRedisConnection()` makes, and the database's client,
    registers in `src/lib/open-connections.ts` (which imports nothing), and the entry closes
    them. If anything is still open five seconds later, it is named on stderr and the process
    exits anyway.
- **Tests.**
  - `test/unit/cli.test.ts` (39):
    - parsing and exit 3 for 14 command lines;
    - `--help`;
    - `--json` for ten invocations, each validated by the schema, and the schema refusing four
      documents the reporter never writes;
    - where a password goes;
    - AC4 for `recipe apply`, `recipe plan` and `install --recipe`, each naming the file and the
      step's path inside it;
    - AC7, which walks every runtime import reachable from `src/cli.ts`, dynamic ones included,
      and finds only Node, runtime `dependencies` and `src/`.
  - `test/integration/cli.test.ts` (14) spawns the real process from a directory with no `.env`,
    against an empty database of its own (`<worker>_cli`):
    - AC1: 295 migrations, the ledger, the owner, both recipes applied, and three generated
      passwords, each once on stderr;
    - AC2: `alreadyInstalled`, `migrated: []`, and an unchanged fingerprint;
    - AC6: twelve more runs of every command with fake env secrets, a fake developer password
      and a fake database password, none of which appears on either stream;
    - that no process needed the five-second exit.

    In process, it also covers `--json` credentials (four, each once on stdout, none on stderr)
    and AC8 both ways.

  - `test/unit/open-connections.test.ts` (3).
  - The tests that called the old run functions now call `cli()` (`test/helpers/cli.ts`):
    `install-instance`, `install-seed`, `bootstrap`, `recipe-engine`, `recipe-demo-users`,
    `reference-data-sync`, `data-lifecycle-page` (which also checks every `quarkino <command>`
    the page names) and `env-provision`, which spawns `src/cli.ts secrets:bootstrap`. A key
    `--rotate` does not rotate is now a usage error, exit 3; it was 1.
- **The built CLI.** Compiled to a scratch directory and run with `node`: `version`, `--help`,
  `nope --json` (exit 3) and `recipe list`.
- **DoD, and `docs/install.md`.** That page does not exist yet. T74.11 writes it, from CLI
  commands only. `docs/data-lifecycle.md` names the CLI, and its page test passes.
- **Found on the way.**
  - `asset-unique-columns.test.ts` has failed since T73.4. The data contract's
    `@@unique([organizationId, id])` is a second uniqueness on `Asset`, which the test forbids
    because `createAssetDeduped` reads any P2002 as the bytes collision. A uniqueness that holds
    the primary key collides only where the key does, so the premise stands, and the test now
    says so (`ba9833ed`, sabotaged with a real second one).
  - `attachment-metadata.test.ts` has failed since T74.5. The extension-points service imported
    `buildRecipeRegistry` from `recipes/first-party.ts`, which imports the module registry. The
    kernel's manifest mounts that route, so loading the manifest first read the kernel while it
    was undefined. `buildRecipeRegistry` moved to `recipes/registry.ts` (`d16bc53b`).
  - `milestone-tracker-parity` has failed since T74.5 too: T30.206 had no issue. #1297 is minted
    from the document, and `d16bc53b` closes it.

  All three surfaced when the unit and contract suites ran whole, and each was bisected from the
  merge base. Each task since T73.4 had run only its targeted tests.

- **Sabotage** (on the commit, restored, `sha256sum -c` OK):

  | Sabotage                                | Tests that failed                                  |
  | --------------------------------------- | -------------------------------------------------- |
  | a password also written to stdout       | 2 of `cli.test.ts`                                 |
  | an unknown command exits 1              | 2 of `cli.test.ts`: no command, and an unknown one |
  | `secrets:bootstrap` reads `.env`        | 2 of `env-provision.test.ts`                       |
  | `version` imports a test helper         | AC7                                                |
  | a stray field in the document           | 11 of the `--json` cases                           |
  | install outside the locales composition | AC8, accepted                                      |
  | the entry closes nothing                | "ended every process when its command did"         |

## T74.7 — Preflight: what an install or upgrade must find before it writes (#1219)

- **`quarkino preflight install|upgrade`** runs the checks alone. `install` runs them first,
  and `upgrade` will too (T74.8). Each check prints what it found; a refusal also prints its fix,
  and a check that needs a failed one is skipped, saying which. Exit 0 prints the plan: the
  migrations to apply and the reference-data definitions to sync. Exit 2 names every refusal.
  `--json` carries the whole report.
- **The checks, in order:**
  1. The environment, through `env-schema` with `env.schema.ts`, which is what `@fastify/env`
     runs for the API, plus the storage that production demands. `env-schema` becomes a direct
     dependency at the 7.0.0 already installed under `@fastify/env`.
  2. The four generated secrets, whose fix is `quarkino secrets:bootstrap`. A secret that is
     unset or empty is reported here only, not a second time by the schema.
  3. `QUARKINO_MODULES`.
  4. Postgres (`server_version_num` ≥ 170000) and Redis (≥ 7). Each gets a connection of its
     own, bounded to five seconds. Postgres is read inside `BEGIN READ ONLY`, rolled back after.
     Messages carry `host:port/db`; the URL's password is taken out of any error text.
  5. For an install: an empty database, one migrated but not yet installed, or one already
     installed (reported, not refused). A database with tables and no history, or with only
     another application's history, is refused. For an upgrade: an instance, on a path that
     `release-policy.json` allows (D-005 §4, §6, §7).
  6. `schemaState`: pending migrations are listed; failed and unknown ones are refused.
  7. `QUARKINO_LOCALES_DIR`, composed.
  8. For an upgrade with pending migrations: `--backup-confirmed`, or a `--backup-file` that
     exists, is not empty, starts with `PGDMP`, and was written after the install. With nothing
     pending, no backup is asked for (AC8).
- **`release-policy.json`** starts at `{"minUpgradeFrom": "1.0.0-rc.1", "requiredStops": []}`.
  `1.0.0-rc.1` is the first release (M75 T75.3), so every release qualifies. A test holds
  `.dockerignore` from ever excluding the file: the target image's policy is the one that decides.
- **The release order.** `src/version.ts` gains `parseRelease` and `compareReleases`.
  `scripts/release/image.ts` stays self-contained, so a test holds the two to the same parse and
  the same order over rc and final versions.
- **Two decisions the task text left open.**
  - _The installed version reads `instance_bootstrap` only._ D-005 §7 says the newest release row
    of `instance_upgrades` wins, but that table is T74.8's, and so is extending the lookup. The
    backup's date is likewise held to the install until upgrades are recorded.
  - _Preflight opens its own connections, to the URLs in the command's environment._ It does not
    use the app's client. So an unreachable server is a check that refuses, not a crash, and
    the probes can be replaced in a test.
- **Tests.**
  - `test/unit/preflight-policy.test.ts` (21):
    - the file, and five malformed ones;
    - AC2, and six paths around the stop;
    - AC3, and the same release;
    - `minUpgradeFrom`;
    - AC6 both ways, plus an unrecorded version and a development target;
    - the order's parity with the release job;
    - the `.dockerignore` guard.
  - `test/unit/preflight-backup.test.ts` (7) covers AC7: missing, a directory, empty, plain SQL,
    older than the install, and valid.
  - `test/integration/preflight.test.ts` (24):
    - AC1's conditions against the worker's database, each exiting 2 and naming its check, its
      message and its fix; Postgres 16 (AC5) and Redis 6 come from stubbed probes, and the
      fingerprint is unchanged afterwards;
    - three scratch databases: empty, foreign, and a hand-written history read against a
      two-migration folder. Against these: failed, unknown, AC2, AC3, AC6, backup refused,
      confirmed, valid, stale and missing, AC8, and an upgrade with no instance;
    - AC4, with the plan for an empty database and for this instance;
    - `install` refused by its preflight writes no row, and with preflight met it installs.
  - The T74.6 spawned installs now run preflight too, and pass it.
- **Sabotage** (on the commit, restored, `sha256sum -c` OK):

  | Sabotage                                  | Tests that failed                                                  |
  | ----------------------------------------- | ------------------------------------------------------------------ |
  | a `CREATE TABLE` inside the probe         | 14: the server refused it, and every check needing Postgres failed |
  | required stops never crossed              | 4                                                                  |
  | no downgrade refusal                      | 2                                                                  |
  | a development install ignores its history | 3                                                                  |
  | no `PGDMP` check                          | 1                                                                  |
  | a backup asked for with nothing pending   | 3                                                                  |
  | Postgres 16 accepted                      | 1                                                                  |
  | install skips preflight                   | 2                                                                  |
  | `.dockerignore` excludes `*.json`         | 1                                                                  |
  | the environment never validated           | 1                                                                  |

## Found at T74.8: the guards T74.5 and T74.6 moved (`29a87c58`, `7104fb54`)

The targeted run for T74.8 took in `test/endpoint/_meta/`, which no task since T74.4 had run, and
four guards failed on code already committed:

- **Two ratchets on inline handlers** (operator reach 47 > 45, thrown statuses 70 > 68). T74.5 gave
  `/admin/system/info` and `/admin/system/extension-points` inline handlers, which both rules count
  as routes they cannot read. The handlers are named now, in
  `src/controllers/admin/system.controller.ts`, and both rules read them. The ceilings are unchanged.
- **The bundle map's under-floor list.** T30.206 is two endpoints by design, as its own definition
  says, and the pinned list now names it with the reason.
- **Role grants with no actor, reachable from outside the install tooling.** T74.6 moved the
  `quarkino` command from `scripts/` into `src/cli/`, where the walk sees bootstrap's grants
  importable from it. The command is install tooling that no request reaches, so `src/cli.ts` and
  `src/cli/` join `src/data/` and `src/recipes/`. The walk goes on through the tooling, so a route
  that imported the command would still be named.
- **A blind spot the sabotage of that claim found (`7104fb54`).** A route importing the command
  by name was named; the same route with a bare `import "../../cli/upgrade.js"` was not. The
  walk's pattern, from M71 T71.6, read `from "…"` and `import("…")` only. It reads the bare form
  now, as the credentials guard's pattern already did.

  | Sabotage (on the commits, restored, `sha256sum -c` OK) | Tests that failed                      |
  | ------------------------------------------------------ | -------------------------------------- |
  | a route imports the command by name                    | 1, naming the route                    |
  | a route imports the command with a bare import         | none on `29a87c58`; 1 after `7104fb54` |
  | one system handler inline again                        | 2: both ratchets                       |

## T74.8 — Upgrade orchestration: lock, history, notification, and the boot check (#1220)

- **`quarkino upgrade [--backup-file <path>] [--backup-confirmed]`** replaces
  `scripts/data-lifecycle/upgrade.ts`; `npm run data:upgrade` runs it. In order:
  1. **The lock.** `pg_try_advisory_lock(4400874)`, on a `pg` connection of its own
     (`application_name` `quarkino upgrade`), not the Prisma pool. The key is not Prisma Migrate's
     `72707369`, and not `SALT_MINT_LOCK`. A second run exits 1 with "Another upgrade is running.
     This one did nothing." and writes nothing. The lock dies with its connection, so a run killed
     with SIGKILL frees it.
  2. **Preflight** (T74.7). A refusal exits 2, having written nothing.
  3. **The record.** A row in `instance_upgrades`, `RUNNING`. A `RUNNING` row a dead run left is
     marked `INTERRUPTED` first, and the run says so. On a database from before the table, the
     row is written once the migrations have created it.
  4. **`migrate deploy`.** A failed migration ends the run: the row is `FAILED` with phase
     `migrate`, the migration, the migrations applied before it, and the database's own error from
     `_prisma_migrations.logs` (the password taken out, one line, 300 characters at most). The
     reference data is not synced onto a schema that is not this build's.
  5. **`upgradeInstance`**: adoption if owed, the reference sync, the secrets. A failure here is
     `FAILED` with its phase.
  6. **The row completed**, with the migrations applied and the sync's counts, and **ops told**.
- **The history.** `InstanceUpgrade` (`instance_upgrades`) and `InstanceUpgradeStatus`
  (`RUNNING`, `COMPLETED`, `FAILED`, `INTERRUPTED`), in `prisma/schema/kernel/lifecycle.prisma`.
  Migration `20260929173922_instance_upgrades` was drafted with `npm run db:migration`, then
  finished by hand, as `docs/migrations.md` says:
  - `migrations_applied` made NOT NULL;
  - a CHECK that only a `RUNNING` row lacks `finished_at`;
  - a CHECK that only a `FAILED` row has a phase;
  - a partial unique index allowing one `RUNNING` row.

  It has an upgrade note (`docs/upgrade-notes/instance-upgrades.md`, `kind: migration`), and it
  walked the new-model registries: personal data `none`, scope global, retention `retained`.

- **#1283's record is reserved.** `InstalledScheduler` (`installed_schedulers`: queue, key, module,
  `installed_at`, primary key `(queue, key)`) is created empty. The worker writes it in #1283,
  which removes the schedulers of a module the build no longer contains; nothing writes it yet.
  #1283 has a note with the shape.
- **Ops are told, with no worker.** Two kernel events in `ops.events.ts`,
  `system.upgrade_completed` (from, to, the duration, the number of migrations) and
  `system.upgrade_failed` (from, to, the phase, the migration, the error), go to
  `ops_notification_emails`. `notify()` only enqueues, and the worker waits for a successful
  upgrade (T74.9), so a queued failure notice would never leave. `notifyNow`
  (`src/services/notifications/deliver-now.ts`) enqueues through `notify()` as always, then runs
  the worker's own `processNotificationDelivery` on those jobs, here, and removes the jobs it
  delivered. A delivery that has to be retried stays queued for the worker. The CLI and the row
  say `notification: delivered|queued|skipped|failed`, also under `--json`. With no ops inbox, the
  notice is `skipped` and the log says why.
- **The boot check.** `checkSchemaAtBoot` in `src/data/schema-state.ts` runs in `buildApp` (asked
  for by `src/server.ts`) and in `startWorker` (on unless turned off), right after the module
  selection is logged and before `verifyStoredData` reads anything. It reuses `schemaState()`: by
  name, both ways, one query.
  - Pending or failed: `SchemaBehindError`, "the database is behind this image: run `quarkino
upgrade`", with each migration named. The server exits 1.
  - Unknown only: the process starts, and logs `schema ahead of code by N (rollback mode)` with
    the names (D-005 §6, #1149 AC8).

  `assertSchemaCurrent`'s advice for pending migrations now reads "Run `quarkino upgrade`, which
  applies them.", and T71.10's test with it.

- **What it costs (AC7).** One query, counted through a spying client. Measured against a test
  database with 297 migration folders:

  | Call                                         | Time          |
  | -------------------------------------------- | ------------- |
  | the pool's first query (`SELECT 1`)          | 79–83 ms      |
  | the check, first call, once the pool is open | 3.3–5.0 ms    |
  | the check, warm (20 calls)                   | 1.6 ms median |

  The 80 ms is the pool opening, paid by whichever query comes first; before T74.8 that was
  `verifyStoredData`. The test asserts one query, and the best of five under 50 ms.

- **`/admin/system/info` adds `lastUpgrade`**: the newest run, from, to, status, when it started
  and finished, where a failed one stopped (phase and migration), and `notification`. The error
  text stays in the CLI and the row. `spec:diff` against the previous commit: additive,
  `response-property-added`. Scenario S7 is new.
- **Preflight reads the history now.** The installed version is the newest completed upgrade to a
  release, else the install's, which is D-005 §7 in full (T74.7 deferred it). A backup must be
  newer than the last upgrade, else the install.
- **#1295 decided (`ee092b3b`): migrations stay unwrapped.** Wrapped, a failing migration leaves
  `_prisma_migrations.logs` empty, and Prisma prints only "current transaction is aborted". The
  upgrade record and the notice would say a migration failed and never why. Unwrapped, `logs`
  keeps `ERROR: division by zero`.
  - `docs/migrations.md` states the decision, how to recover a failed upgrade, and the wider
    practice against it: Rails, Django, Flyway and Liquibase all wrap by default, with sources.
    Their runners report the statement that failed; Prisma 7.9.1 wrapped does not.
  - `migration-patterns` pins both `logs` values, so a Prisma that changes either fails a test.
- **Regenerated:** the reference-data pin (`kernel.json`: the two events, their routes and
  templates, 54 lines added and none removed), `docs/extension-points.md` (the two events),
  `docs/endpoints/openapi.json` and `INVENTORY.md`.
- **Tests.**
  - `test/integration/upgrade.test.ts` (4), run in-process against the worker's database, with
    the mail provider replaced so what reaches ops is read where it is handed over, and no worker
    started:
    - AC2: completed, the sync ran (a flipped `converge` field is back), one mail to ops naming
      from, to and the duration, one `SENT` delivery;
    - AC3 and AC8: a migration that divides by zero after a table, so `FAILED` names it with
      "division by zero", the one before it is applied, the sync did not run, and the failure
      notice was delivered;
    - AC6: no ops inbox, so the upgrade completes, the notice is `skipped` with its log line, and
      `systemInfo` shows the run;
    - AC1 and AC9: a second process holds the lock with a `RUNNING` row. `pg_locks` shows it on a
      connection named `quarkino upgrade`. A second run exits 1 and writes nothing. SIGKILL the
      holder, and the next run takes the lock, completes, and marks the dead row `INTERRUPTED`.
  - `test/integration/schema-boot-check.test.ts` (6):
    - AC4, in-process and as `src/server.ts` spawned: exit 1, never listening, the newest
      migration named;
    - AC5, spawned: `/health/ready` and `/seo/site` answer 200, and the log says rollback mode;
    - AC10: a failed migration is named instead of the stored workflow's missing effect, so the
      schema is read first;
    - AC7: the cost, and the rollback line.
  - `test/integration/worker-start.test.ts` (+2): AC10 for the worker (no worker started) and its
    rollback line.
  - `test/endpoint/admin/system-info.test.ts` S7; `install-instance`'s advice and its upgrade
    runs, now through the command; `migration-patterns`' two `logs` pins.
- **A test harness finding.** `node_modules/.bin/tsx` runs a script in a child process of its own,
  so a SIGKILL to it left the lock holder running and holding the lock. The first AC9 run failed
  on exactly that. The holder is spawned as `node --import tsx` now, so the process killed is the
  one holding the connection.
- **Sabotage** (on the commit, restored, `sha256sum -c` OK):

  | Sabotage                                              | Tests that failed                                                                                   |
  | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
  | the API's boot check removed                          | 4: the refusal in-process, the server's exit 1, its rollback line, the failed migration named first |
  | the worker's boot check turned off                    | 2                                                                                                   |
  | an unknown migration refused like a pending one       | 2: the rollback server, the rollback line                                                           |
  | the lock under Prisma Migrate's key                   | 3: `migrate deploy` then waits on the run's own lock, and the lock case                             |
  | no lock taken                                         | 1                                                                                                   |
  | a failed migration falls through to the sync          | 1                                                                                                   |
  | the notice's jobs never processed here                | 2                                                                                                   |
  | a dead run never marked interrupted                   | 1                                                                                                   |
  | the error read from Prisma's output instead of `logs` | 1                                                                                                   |
  | the error text served at `/admin/system/info`         | 1                                                                                                   |

## T74.9 — The compose bundle for installs (#1221)

- **`deploy/compose/`** is one directory an operator copies to a host. It holds
  `docker-compose.yml`, `.env.example`, a `README.md` with the five commands, and
  `docker-compose.stage.yml`, the stage's override. The services:

  | Service    | Runs                                                              | When                                |
  | ---------- | ----------------------------------------------------------------- | ----------------------------------- |
  | `postgres` | `postgres:17-alpine`, published nowhere                           | always                              |
  | `redis`    | `redis:7-alpine`, AOF and `noeviction`, published nowhere         | always                              |
  | `upgrade`  | `node dist/cli.js upgrade`; `run` arguments are appended          | every `up`; `api` and `worker` wait |
  | `api`      | the image's server, on `${QUARKINO_BIND_ADDRESS:-127.0.0.1}:4000` | after `upgrade` exits 0             |
  | `worker`   | `node dist/worker.js`                                             | after `upgrade` exits 0             |
  | `install`  | `node dist/cli.js install`                                        | `docker compose run --rm install`   |
  | `secrets`  | `secrets:bootstrap --postgres-password`, no network               | `docker compose run --rm secrets`   |
  | `backup`   | `pg_dump --format=custom` under umask 077, into `backups`         | `docker compose run --rm backup`    |

- **Decisions, with the practice behind them.**
  - _`upgrade` has no profile._ Compose refuses a dependency on a service behind an inactive
    profile (the pre-check's finding), so the one the API waits for runs on every `up`.
  - _Loopback by default._ Docker publishes a port on every interface unless told otherwise, and
    calls that "insecure by default"; a host firewall such as ufw does not see Docker's rules
    ([port publishing](https://docs.docker.com/engine/network/port-publishing/),
    [Docker and ufw](https://docs.docker.com/engine/network/packet-filtering-firewalls/)).
  - _Redis: AOF and `noeviction`._ BullMQ calls `noeviction` "the only setting that guarantees
    the correct behavior of the queues", and recommends AOF
    ([going to production](https://docs.bullmq.io/guide/going-to-production)).
  - _`POSTGRES_PASSWORD` is generated once and never rotated by the command._ The image reads it
    only when the data directory is empty ([postgres image](https://hub.docker.com/_/postgres)).
    It is URL-safe (`base64url`), because the bundle writes it into `DATABASE_URL` as it is.
  - _One Postgres image family for the life of a volume._ Alpine's and Debian's collations differ.
    Alpine is kept, as the old stage compose and the development compose use.
  - _Secrets stay environment variables._ Docker recommends secrets as files over environment
    variables ([Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/)). The app
    reads its secrets from the environment, and a `_FILE` convention would be a change to every
    reader. `.env` is mode 0600, and `secrets` runs with no network.
  - _In-process media on a shared volume._ A production boot refuses to start without storage
    (M60 T60.7), and a clean host has no bucket. S3 stays one `.env` change away.
  - _Logs rotate_ (json-file, 10 MB × 5), since the driver keeps every line otherwise.
- **A run with nothing to upgrade records nothing (a T74.8 refinement, found here).** The bundle
  runs `upgrade` on every `up`. Before this, every restart wrote a history row and mailed ops
  "upgraded from 1.2.0 to 1.2.0". A run whose installed version is already this build's, with no
  migration pending or failed, now:
  - still syncs the reference data, since a module or a locale may have been switched on;
  - still marks a dead run `INTERRUPTED`;
  - records no run, tells nobody, and reports `status: "current"`.

  A failure in such a run is still recorded and reported.

- **`secrets:bootstrap --postgres-password`** adds the database password, generate-if-absent, to
  the four app secrets. `--rotate POSTGRES_PASSWORD` is refused, saying why. `POSTGRES_PASSWORD`
  stays out of `ENV_SECRET_KEYS`, which the app's schema decides.
- **The stage deploys the bundle.** `deploy_stage` copies the two compose files to `STAGE_PATH`,
  then on the box:
  1. pulls by digest;
  2. takes a backup;
  3. runs `upgrade --backup-file` with it;
  4. runs `up -d`.

  The root `docker-compose.stage.yml` is gone. The job has not run since the stage box moved to
  the client's repository: the newest `main` pipeline has no `deploy_stage`, because `STAGE_HOST`
  is unset. So nothing live changes with it. `DEPLOY-STAGE.md` is rewritten for the bundle, and
  T74.11 folds it into `docs/install.md`.

- **A leak found on the way: `.dockerignore`.** Its `.env` pattern matched the root only. A probe
  build with the old rules copied `deploy/compose/.env`, `sub/.env` and `sub/.env.local` into the
  build context. So a bundle run from a checkout, followed by a `docker build` there, would have
  baked the instance's secrets into the image. The rules are `**/.env`, `**/.env.*` and
  `!**/.env.example` now, and `deploy/` is excluded. The same probe with the new rules copies no
  `.env`.
- **Run end to end on this machine**: project `qc-t749`, image `quarkino-core:t749` built from the
  working tree, port 4799. Torn down afterwards with `down -v`.

  | AC  | What ran                                                                      | Result                                                                                                    |
  | --- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
  | 6   | `cp .env.example .env`, `run --rm secrets`                                    | five keys filled, names printed and never values, `.env` 0600 and still the operator's, no container left |
  | 1   | `run --rm install`, `up -d`                                                   | `/health/ready` `{"db":true,"redis":true}`; the owner signs in (200)                                      |
  | 7   | every container log of the project searched for the one-time password         | absent; no `install` container left                                                                       |
  | 5   | `up -d` on the installed instance                                             | `upgrade` exits 0, "Nothing to upgrade", no backup asked; `api` and `worker` start                        |
  | 4   | `docker compose ps`                                                           | only `127.0.0.1:4799->4000`; Postgres and Redis unpublished                                               |
  | 3   | the newest migration rolled back by hand, `api` and `worker` stopped, `up -d` | `upgrade` exits 2 asking for a backup; `api` and `worker` stay down                                       |
  | 3   | `run --rm --no-deps api`                                                      | exits 1: "the database is behind this image", naming the migration                                        |
  | 2   | `run --rm backup`, then `run --rm upgrade --backup-file <it>`                 | a 0600 `PGDMP` archive; accepted; the migration applied; one `COMPLETED` row; `up -d` ready               |

- **The README's restore was wrong, and the run found it.** `pg_restore --clean --if-exists` drops
  only what the archive holds. Restoring the pre-upgrade backup left the upgrade's tables in place
  without their migration row, and the next upgrade would fail on them. The README now drops and
  recreates the database first, which restored exactly (no upgrade tables, no row) and let the
  upgrade apply again. A test pins the form.
- **Tests.** `test/unit/compose-bundle.test.ts` (16) reads the bundle as YAML:
  - what is published;
  - what waits for what;
  - the profiles;
  - the image and stores of every app service;
  - Redis's flags;
  - the shared media volume;
  - `.env.example` holding no secret value;
  - the README's commands and its restore;
  - the stage override;
  - `.dockerignore`.

  `env-provision` (+2) covers the flag and the refusal; `upgrade` (+1) the run with nothing to do;
  and `workflow-rules` (+1) the deploy's order. CI runs the bundle itself in T74.10.

- **Stated limits.**
  - AC1 names a clean host; this was a clean project on a developer machine. T74.10 runs it on
    the runner.
  - Old backups are not pruned: one per stage deploy stays in the volume.
  - The local image `quarkino-core:t749` is left in place, as the T74.4 ones were.
- **Sabotage** (on the commit, restored, `sha256sum -c` OK):

  | Sabotage                                          | Tests that failed |
  | ------------------------------------------------- | ----------------- |
  | Postgres published on 5432                        | 1                 |
  | the API's default bind `0.0.0.0`                  | 1                 |
  | `upgrade` behind a profile                        | 1                 |
  | the API not waiting for `upgrade`                 | 1                 |
  | `secrets` without `--postgres-password`           | 1                 |
  | the backup without `umask 077`                    | 1                 |
  | a value in `.env.example`'s `JWT_SECRET`          | 1                 |
  | the README's restore back to `pg_restore --clean` | 1                 |
  | `.dockerignore` back to root-only `.env`          | 1                 |
  | the database password as `base64`                 | 1                 |
  | `--rotate POSTGRES_PASSWORD` let through          | 1                 |
  | a run with nothing to upgrade recorded            | 1                 |
  | that run not marking a dead one interrupted       | 1                 |
  | the stage deploy's `up` before its `upgrade`      | 1                 |

## Found writing T74.10 (`248dca75`, `a8584810`, `1c8d5fa3`)

- **Rollback could not be done the way the README said** (`248dca75`). The bundle's `upgrade` runs
  on every `up`, and on a database newer than its image it refuses, since a downgrade is refused.
  So "the previous release also starts on the newer database" did not hold under `up -d`: the API
  waited on an `upgrade` that exited 2. The way into rollback mode (D-005 §6) is to start the two
  processes alone, `docker compose up -d --no-deps api worker`. The README gives that command
  now, and so do preflight's refusals for a downgrade and for migrations the build does not have.
  `a8584810` repairs a test of that commit that read `verdict.fix` through a union: the tests had
  passed, and the typecheck had not been run.
- **`quarkino upgrade --json` printed a log line beside its document** (`1c8d5fa3`, T74.8's code).
  When the upgrade told ops about the run, `notifyNow()` logged the skipped notice, and the logger
  wrote to stdout, as the worker's does. The first rollback run whose upgrade applied a migration
  could not parse the result. The runs before had applied nothing and told nobody, so they printed
  no log line. `src/cli.ts` now sets `QUARKINO_LOG_TO=stderr` before a command loads, and the
  logger picks its stream when it is built. The worker and the server still log to stdout.
  - Why no test saw it: the CLI tests run the command in their own process, and the logger writes
    to file descriptor 1, which there is the runner's. `upgrade.test.ts` now runs `src/cli.ts` as
    a process of its own and parses all of stdout, and `logger-stream.test.ts` (3) pins the stream.
  - The lane contract has the entry: _a command tested in the test's own process has not been
    tested on its stdout_.
  - Sabotage (on the commit, restored, `sha256sum -c` OK):

    | Sabotage                                   | Tests that failed |
    | ------------------------------------------ | ----------------- |
    | the logger back on stdout for the CLI      | 3                 |
    | `src/cli.ts` no longer marking its process | 1                 |

## T74.10 — Install, upgrade and rollback tested in CI (#1222)

- **Three jobs, one definition.** `install_test`, `upgrade_test` and `rollback_test` extend
  `.bundle_test` and differ only in `BUNDLE_TEST`. Each runs `scripts/ci/bundle-test.ts` in
  `docker:28-cli`, with Alpine's Node, so the scripts import nothing but Node's own modules.

  | Job             | What it runs                                                                                                                                                            |
  | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `install_test`  | the image under test installs three ways (no recipe; `corporate-site`; both), and each serves the smoke checks                                                          |
  | `upgrade_test`  | the previous release installs with both recipes; data goes in through the API; a backup; `upgrade --backup-file` to the image under test; the data reads back unchanged |
  | `rollback_test` | the same install and upgrade, then the previous release's API and worker start alone on the upgraded database (`up -d --no-deps api worker`) and serve the smoke reads  |

  Every job ends with the API and the worker checked: running, and restarted zero times. The
  bundle restarts a process that dies, so a worker that crashes on the schema would otherwise pass
  as "running", and the smoke checks reach the API only.

- **The smoke checks** (`scripts/ci/smoke.ts`) are HTTP only, over the compose network, from a
  `smoke` service in `scripts/ci/docker-compose.ci.yml` that runs the image under test.
  - The checks: readiness with the database and Redis; the owner's sign-in and account; a
    published page; six products; a guest's checkout quote to Germany.
  - `upgrade_test` writes three things before the upgrade and reads them back after it: a guest
    order (a tote to Berlin, with `checkout_guest_enabled` switched on), a contact-form
    submission, and an edited setting.
  - What the checks had to learn, each from a failed run:
    - the password change `passwordChangeRequired` forces revokes every session, so the owner
      signs in again after it;
    - an admin write needs the `step_up` cookie that sign-in sets;
    - cookies are `Secure` in production, so the jar is kept by hand over plain HTTP;
    - a guest and an admin keep separate jars;
    - a product is ordered once per job.
- **The previous release (D74.6, amended in the breakdown on 2026-09-29).** The newest `v*` tag's
  image when an instance at it can upgrade here. Before any release, a stand-in built in the job:
  the oldest commit that carries the compose bundle and comes after the last commit that removed
  a migration file. The first commit carrying the CLI, which the breakdown named, cannot run the
  bundle: it has no `upgrade`, no backup service and no generated database password. A squash
  recreates the databases (D-004 rules 9 and 10), so no upgrade crosses one, and a tag from
  before it is not a previous release either. `scripts/ci/previous-release.ts` finds the commit
  from the history on every run. It is never pinned, because a rebase or T73.6's squash moves it.
  - **The stand-in today is `1130897b` (T74.9).** After the squash it becomes the squash commit.
  - The job log and the JUnit report (the pipeline's test summary) name it: _"the previous
    release: a stand-in, commit 1130897b4ebc — no release to start from (there is no v\* tag yet;
    this is the first commit that carries the compose bundle)"_.
  - `test/unit/previous-release.test.ts` (9) runs the rule on a fixture repository:
    - no bundle at all (refused);
    - no tag;
    - a bundle taken out and put back (still the first commit: the job runs this commit's bundle
      with the stand-in's image, so the oldest image that has what it runs is the answer);
    - a release tag;
    - a squash after a tag;
    - a squash before the bundle;
    - a tag the commit does not carry.

    Two more cases cover version order: a final after its candidates, and parity with
    `scripts/release/image.ts`'s order.
- **Triggers (AC1).** The jobs run on a merge request that changes `prisma/migrations`,
  `src/data`, `src/cli`, `src/recipes`, `src/modules`, a `reference-data.ts`, `deploy/`,
  `scripts/ci/`, the `Dockerfile` or `package-lock.json`, and always on `main` and on a release
  tag. `test/helpers/gitlab-rules.ts` now evaluates `changes`, matching globs the way GitLab does
  (Ruby's `File.fnmatch` with `FNM_PATHNAME | FNM_DOTMATCH | FNM_EXTGLOB`), and
  `workflow-rules.test.ts` (+6) holds the lists both ways. A `changes` rule evaluated with no list
  of changed paths throws, so no test can pass it by leaving the list out.
- 🔒 **Isolation on the shared daemon (AC6).** Each job is its own Compose project,
  `qc-$CI_JOB_ID`. The CI override resets the API's ports (`!reset []`), so nothing is published
  on the host. `after_script` runs `bundle-test.ts clean` whatever happened: `down -v`, the job's
  two image tags removed, `git worktree prune`, and the work directory deleted. The secrets are
  generated by `secrets:bootstrap --postgres-password` in a container with no network, fed the
  `.env` on stdin. The bundle's `secrets` service bind-mounts its directory, and on a shared
  daemon that path would be the host's.
- 🔒 **No password in a log (AC7).** Every line the job prints passes through one function.
  - The owner's generated password, the one the smoke checks choose, and the five secrets are
    registered as they appear.
  - A line that holds one is printed without it, and the job fails.
  - At the end of every run, a failed one too, every container log of the project is searched for
    them. The first version searched only after a passing run, so a failed job's logs were never
    read. The AC2 sabotage below showed it.
- **The budget, enforced (AC5).** Each job's script stops at 12 minutes
  (`RUNNER_SCRIPT_TIMEOUT`), and the job's timeout is 16. A job that reaches the job timeout skips
  `after_script` and would leave its stack on the shared daemon, so the clean-up keeps 3 minutes
  inside the job's time. GitLab's runner documentation requires that the two fit; the runner is
  19.3.0. A timeout is not retried, because a retry that happens to run faster would hide an
  overrun. The budget is in `docs/performance-budget.md`. The runner's own timings come from the
  first pipeline of this merge request.
- **Run on this machine**, images given unless said otherwise, each project torn down by `clean`
  and nothing left behind (`docker ps -a`, `docker volume ls`):

  | Run                                                                                                                                              | Result                   |
  | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
  | `install`, current `t7410b` (this branch, `1c8d5fa3` and the tree)                                                                               | passed, 27 checks, 74 s  |
  | `upgrade`, `t749` → `t7410b`                                                                                                                     | passed, 26 checks, 33 s  |
  | `rollback`, `t749` → `t7410b`                                                                                                                    | passed, 24 checks, 45 s  |
  | `rollback` with nothing given, as in CI: both images built, the stand-in through `previous-release.ts` and a worktree (before the running check) | passed, 23 checks, 128 s |

  `t749` was built from T74.9's working tree before its commit, `1130897b`. The last row built
  `1130897b` itself, the stand-in `previous-release.ts` names.

- **Sabotage AC2**, the rule of D73.3 and `docs/migrations.md` ("Expand and contract"): an image
  built from this branch in a scratch worktree, with one migration that adds
  `users.family_name`, fills it from `last_name` and drops `last_name` in the same release, and
  the schema's `lastName` mapped to the new column. Previous release `t749`.

  | Job        | Result                                                                                                                                                  |
  | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `upgrade`  | **passed**, 25 checks: the migration applied, and every read of the new release is fine                                                                 |
  | `rollback` | **failed** on one check: _"rolled back: … the owner signs in"_, a 500; the previous release's log says `P2022`, column `users.last_name` does not exist |

  `upgrade_test` alone cannot see a contract shipped a release early; `rollback_test` fails on it,
  and only on the read that touches the column.

- **Sabotage of the guards** (on `38dbd88c`, each restored with `git checkout --`, `sha256sum -c`
  OK). The first run of this table missed one: with `--reverse` gone, the rule picks the newest
  commit that added the bundle, and the fixture added it once, so newest and oldest were the same
  commit. The case of the bundle taken out and put back was added, and it fails.

  | Sabotage                                                         | Failed                                                      |
  | ---------------------------------------------------------------- | ----------------------------------------------------------- |
  | `src/modules/**/*` out of the merge request's `changes`          | 1 test                                                      |
  | `scripts/ci/**/*` out of the merge request's `changes`           | 1 test                                                      |
  | the script's limit at 14 minutes, past the job's 16 with 3 after | 1 test                                                      |
  | `stuck_or_timeout_failure` retried                               | 1 test                                                      |
  | no `after_script`                                                | 1 test                                                      |
  | one project name for every job                                   | 1 test                                                      |
  | `**/` in a glob matching at least one directory                  | 2 tests                                                     |
  | the squash rule gone                                             | 1 test                                                      |
  | the newest commit that added the bundle, not the oldest          | 0, then 1 with the new case                                 |
  | every `v*` tag, not only those HEAD carries                      | 1 test                                                      |
  | a worker that exits after 2 s (live, `upgrade`)                  | the job: _"worker running 2"_, restarted twice              |
  | the driver printing the owner's password (live)                  | the job: the line printed as `[secret]`, and the run failed |
  | a container echoing `JWT_SECRET` (live)                          | the job: _"1 of 7 found in the logs"_                       |

- **Stated limits.**
  - The runner has not run the jobs yet: the branch opens its merge request at the end of the
    run. AC4's stand-in on the runner, AC5's timings and AC7's search of a real job log are
    recorded from that pipeline, as the DoD asks.
  - One previous release is tested, not every release the support window allows (D-005).
  - The running check sees a worker that dies within the job. One that dies later is not seen.
  - The smoke checks send no mail and take no payment: the guest order is placed and read back.
  - Local images `quarkino-core:t7410`, `t7410b` and `t7410-ac2` (the AC2 image) are left in
    place, as the T74.4 and T74.9 ones were.

## T74.11 — Install, upgrade and support documents (#1223)

- **Three pages.**
  - `docs/install.md` takes a clean host to a running instance: what the host needs, with the
    idle memory measured; the bundle; `.env`; the secrets; the install and its recipes; the start;
    the owner's first sign-in and the ops inbox; the reverse proxy; and what to back up, with how
    to copy it off the host. Its last section is the stage's runbook, so `DEPLOY-STAGE.md` is
    retired.
  - `docs/upgrade.md` covers the path rules, the new release, the backup, and a check that writes
    nothing. Then the upgrade and its exit codes, the history, and what to do when it fails. Going
    back is either rollback mode or a restore. #1283's section comes with #1283.
  - `docs/support-policy.md` says what a version promises, and gives the support window (D74.5)
    and D74.10.
  - `docs/production-checklist.md`, `README.md`, the bundle's README and the MCP deployment page
    now point at them.
- **D74.10, decided here, with its sources in the breakdown and the page.** A surface SemVer
  protects is removed only in a major, after at least three minors or three months deprecated,
  whichever is longer.
  - SemVer's FAQ asks for at least one minor carrying the deprecation.
  - Kubernetes keeps a deprecated beta API for nine months or three minors.
  - Three minors is this project's support window, so every instance on a supported release has
    run a release that announced the deprecation.
  - A vulnerability is reported in a confidential issue. The fix ships on every supported line
    the same day and is announced in each patch's GitLab release, as GitLab announces its own
    patch releases.
- **AC3, executable: `test/unit/operator-pages.test.ts` (13).**
  - Every command in the two pages' `bash` blocks is a Compose command, apart from the copy of
    `.env` and the readiness `curl`.
  - No raw `prisma`, `npm` or `tsx` appears anywhere on the pages, and `node` only as the CLI.
  - Every service, CLI command, flag and recipe a command names exists, and the recipe table lists
    every first-party recipe.
  - The restore recreates the database before `pg_restore`.
  - Every link on the pages an operator follows resolves, to a file and to a heading.
  - No page links to `DEPLOY-STAGE.md`.
- **The walkthrough** (AC1 and AC2, done by the author; the owner's own walk is DoD and pending).
  The bundle at HEAD, whose two files are the same as at `1130897b`, in a fresh project. The
  install was `t749` (T74.9's tree); the upgrade target was this branch plus one additive
  migration, a nullable column on `users`, as a minor ships one.

  | Page step                                       | What happened                                                                                             |
  | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
  | install 2–3: `.env`, `run --rm secrets`         | five names printed, no value; `.env` 0600; no container left                                              |
  | install 4: `run --rm install --recipe …` (both) | exit 0 in 29 s; the password shown once; the warning to remove `ADMIN_EMAIL` (removed)                    |
  | install 5: `up -d`, `curl`, `ps --all`          | ready; `upgrade` exited 0; only `127.0.0.1:4000` published                                                |
  | install 6: first sign-in, the ops inbox         | `passwordChangeRequired: true`; changed; signed in again; the inbox set and read back                     |
  | install: memory                                 | API 401 MiB, worker 239, Postgres 62, Redis 6: about 700 when idle, now on the page                       |
  | install: back up, copy off                      | a `PGDMP` archive streamed out by `run --rm -T backup cat`; the media by `exec -T api tar`                |
  | upgrade 1: `.env`, `pull`                       | the image is local, so `pull` failed for it; it also fetched Postgres and Redis patches (now on the page) |
  | upgrade 2–3: backup, the check                  | the check listed the page's checks and "1 to apply", exit 0                                               |
  | upgrade 4–5: the upgrade, `up -d`               | exit 0, the migration applied; `up` found nothing to upgrade; `lastUpgrade` `COMPLETED`                   |
  | going back: rollback mode                       | `up -d --no-deps api worker` on `t749`: both logged rollback mode; sign-in, page and catalogue read       |
  | forward again, then restore                     | forward: "Nothing to upgrade"; restore: the migration row and its column gone, ready on `t749`            |

- **What the walkthrough found.**
  - **#1298, BUG-AUTH-02** (filed, `persona::security`). An admin's own password change ends the
    session that made it, although #805 meant to keep it. The refresh cookie is scoped to
    `Path=/auth`, and a browser never sends it to `/admin/auth/me`. Reproduced with a client that
    honours cookie paths: 401 on the next request. The endpoint tests send every cookie
    everywhere. The failure is in the safe direction, so it is filed rather than fixed here, and
    `install.md` states today's behaviour.
  - **`0897fc6e`: the skipped ops notice named the wrong cause.** With the inbox set and no mail
    relay, the log said no recipient was configured. It now gives each skipped delivery's own
    reason. Sabotaged back to the generic message, the new case fails.
  - The page now says that the notices need the relay as well as the address, and that `pull`
    updates Postgres and Redis.
- **Sabotage** (on `b3399007`, restored, `sha256sum -c` OK), 9 of 9 caught:

  | Sabotage                                         | Tests that failed |
  | ------------------------------------------------ | ----------------- |
  | `--recipe shopping`                              | 1                 |
  | an `npx prisma migrate deploy` step              | 2                 |
  | the restore back to `pg_restore --clean`         | 1                 |
  | `upgrade --backup`, a flag it does not have      | 1                 |
  | `dist/cli.js preflite`                           | 1                 |
  | `run --rm secret`, a service that does not exist | 1                 |
  | a link to `support-policy.md#nowhere`            | 1                 |
  | the `demo-users` row gone from the recipe table  | 1                 |
  | the README linking `DEPLOY-STAGE.md` again       | 1                 |

- **Stated limits.**
  - **The owner's walkthrough.** AC1 asks for someone who did not write the pages. That is the
    owner's to do. Notes from it are fixed in this merge request.
  - The reverse proxy, TLS and the mail relay were not exercised: no domain and no relay on a
    workstation.
  - `pull` of the application image was not exercised; the images were local.
  - #1149 is closed after the merge, with its closing comment naming the two demonstrations D74.6
    moved to M75 T75.3.

## The issue mirror (`494dc8ad`)

`milestone-tracker-parity` failed on #1222 and #1223 from `38dbd88c` to `494dc8ad`. D74.6's
amendment changed T74.10's AC4, and T74.11 added D74.10. The live issues were synced each time
with `create-issues.mjs --update`, but the generated mirror the test reads (`docs/ISSUES.md`,
`docs/issue-criteria.json`) was not regenerated. It was found by the first run of the unit suite
after T74.10, which is later than it should have been: T74.10's targeted tests did not include the
parity test, although T74.10 edited the breakdown.

## #1283 — Remove the job schedulers of a module the build no longer contains

- **What was missing.** The worker removed a disabled module's schedulers by its manifest (M70
  T70.5). A module gone from the build, or a key a release renamed, has no manifest left to name
  it, and its scheduler would keep enqueuing onto a queue nothing consumes.
- **The record.** The worker writes each scheduler it installs from a manifest into
  `installed_schedulers` (reserved by T74.8), under the unit that declares it. It uses
  `createMany` with `skipDuplicates`, then brings the unit up to date, so two workers starting at
  once never read and then write.
- **The removal.** It runs at the worker's start, and in `quarkino upgrade` after the sync. A
  recorded scheduler that no enabled unit declares is removed from Redis, then from the record.
  - One that Redis no longer has is dropped from the record all the same (AC4).
  - The upgrade names each one, and its JSON result carries `schedulersRemoved`, an additive
    field.
  - Removal is by the record, never by absence, so a scheduler created at runtime is never
    touched (AC3).
- **A failure in the upgrade's removal is a warning.** The upgrade's work is done by then, and
  the worker removes the same schedulers at its next start. The test makes Redis fail during the
  removal: the upgrade exits 0 and warns, the record is kept, and the next worker start finishes
  the removal.
- **Documented.** `docs/upgrade.md` gains "The scheduled jobs of a module that is gone".
  `data-lifecycle.md`'s "never deletes a row" now names its one exception, the record's own row.
- **Tests: `test/integration/installed-schedulers.test.ts` (9)**, on the suite's Redis:
  - the record, and a second start that writes it again cleanly;
  - AC1 by the upgrade and by the worker;
  - AC2, a renamed key;
  - AC3, runtime schedulers on a core queue and on the sample's;
  - AC4, through the upgrade and directly;
  - Redis failing mid-way.

  `worker-start`, `modules` and `upgrade` still pass (41 with the new file).

- **Found on the way:** the test first opened its queues through `createRedisConnection`. The
  `test-doubles` guard read that as a hand-rolled Redis double. The file now opens a plain
  `ioredis` connection on the per-worker `REDIS_URL`, as `worker-start.test.ts` does.
- **Sabotage** (on `586747a3`, restored, `sha256sum -c` OK). The first run of two rows proved
  nothing: `[] && await …` still calls the function, since an empty array is truthy, and a
  pattern written before formatting did not match. Both were rerun as real breaks.

  | Sabotage                                            | Tests that failed |
  | --------------------------------------------------- | ----------------- |
  | the worker no longer removes what the record holds  | 3                 |
  | the worker no longer records what it installs       | 6                 |
  | the record dropped, the scheduler left in Redis     | 5                 |
  | a second start's rows collide (no `skipDuplicates`) | 5                 |
  | the upgrade no longer removes them                  | 3                 |
  | a Redis failure fails the upgrade                   | 1                 |

- **Stated limits.**
  - A module removed before this release has no record, so its schedulers are not removed this
    way. The page says so.
  - Two builds' workers running side by side, as in a rolling deploy, could each remove what the
    other declares until the old one stops. The bundle runs one worker.

## The full gate before T73.6 (on `40b69ab8`, 2026-09-30)

`TEST_WORKERS=5 npm run gate`: _"The gate failed at: format:check, spec:diff, test"_.

| Step           | Result                                                                                                                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format:check` | One file: `tools/project-mcp/knowledge/99-notes.md`, the local notes this branch never commits. The committed tree is formatted.                                                                                                        |
| `spec:diff`    | Against `ef88f165`, `main` before !291: the same eight breaking changes !291 recorded, none of them this branch's. What M73–M74 adds is additive (`/admin/system/*`, `version` on `/health`). Re-measured after the rebase onto `main`. |
| `test`         | 16 797 passed, 11 skipped, **1 failed** of 16 809, in 1 262 files. The failure was T74.5's, fixed in `705591c9`.                                                                                                                        |

- **The failure.** `demo-instance.test.ts` walks every admin list surface as the demo's admin, a
  super_admin. `/admin/system/info` and `/admin/system/extension-points` answered 403, because
  D74.7 gates them on `instance:manage` alone. The 403 is the design. Both are now listed with
  that reason, under a category of their own.
- **The ratchet's other half guards D74.7.** Sabotaged by gating the routes on `settings:manage`,
  a capability a super_admin holds, the list fails for claiming they are empty. Restored,
  `sha256sum -c` OK.
- **Why T74.5 missed it.** Its targeted set had the `/admin/system` endpoint tests and `_meta`,
  but not the integration walks over every admin route. A route T74.5 added reached a census it
  never ran.
- Every other step passed: typecheck, lint, build, `licences:check`, `neutrality:check`, the seven
  generator checks and `db:check`.

## T73.6 — Squash #1: the half that is not a deletion (#1207)

!291 merged on 2026-09-30 (`1228bf03`; `closes-audit` 61 of 61). The branch was rebased onto it:
57 commits, the tree byte-identical. The freeze window was announced on #1207, with no merge
request open against `main`.

**What stands between this and the squash commit.** The squash deletes 296 migration folders, and
the auto-mode classifier refuses every file deletion in the checkout (`git rm -r`, and `git rm` of
single test files). Everything that is not a deletion landed first, in commits that hold before the
squash and after it. The rest is one step, prepared:

- `git rm -r prisma/migrations/2*`, and the baseline built by `npm run squash:build` moved in;
- six test files retired whole (listed below);
- a patch of the edits that are only true once the chain is gone (db:check's expiring list deleted,
  `migration-conventions` with no exemption, `province-retired`'s allowlist entry and its `down.sql`
  case, `docs/migrations.md`);
- then `squash:verify` on that commit against the chain it removed (AC1), `db:check` (AC4), and
  the databases rebuilt (AC3, AC6, AC8).

**The baseline, built and verified on the chain (before the commit).** `npm run squash:build`: 296
migrations up to `20260929173922_instance_upgrades`; raw section 15 columns, 12 functions, 34
indexes, 68 constraints, 14 triggers; two enums in the chain's order; 70 tables in another column
order (reported, not a difference). `npm run squash:verify -- --dump`: **IDENTICAL**, every
catalogue class equal (221 tables, 2 482 columns, 795 indexes, 319 foreign keys …), `pg_dump`
identical once normalised (1 446 statements a side), and the reference data identical (15 rows the
chain inserted, 2 369 after install on each side, over 31 reference tables).

| Commit     | What                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `7f759e15` | `global-setup` rebuilds the database it migrates when its history is not a prefix of the folder, by name **and** checksum; only `quarkino_core_test` / `qc_wt<N>_test` and their `_tpl` / `_w<N>` are ever dropped (AC2). |
| `efa847aa` | The cases that read a migration of the old chain: converted to the catalogue or the install, or retired (AC9).                                                                                                            |
| `bbad6910` | `system-roles`: the grants an install writes, read from the `authz.system-roles` sync rows, not from every migration (AC11).                                                                                              |
| `bcb7f8e8` | `filter-registry`: index names quoted or not, and a floor (AC11).                                                                                                                                                         |
| `95162a83` | D-003 appendix B frozen at 105 rows, held to itself (AC10, AC11).                                                                                                                                                         |
| `f42ba8fc` | `new.sh` drops what an earlier worktree left before creating its databases.                                                                                                                                               |
| `5e078ae4` | The `_meta` exemption the retired grant case held, dropped.                                                                                                                                                               |

**AC2, found by its first run.** The checkout's template still held the first version of
`20260929120000_assets_organization_key`, edited after it was applied: `migrate deploy` compares
names only. The first run with the check rebuilt it and said why. Sabotaged three ways (the
allowlist's anchor, the checksum comparison, the guard call before the drop): each red, restored,
`sha256sum -c` OK.

**AC9 — converted** (each sabotaged through the migration it reads, which the rebuild then
reached: red, restored):

- `coupon-rulebook-publish`: the unique index on `(rulebook_id, version)`, from `pg_indexes`.
- `coupon-version-freeze`: `ON DELETE RESTRICT` on the order's key and `SET NULL` on the cart's,
  from `pg_get_constraintdef`.
- `coupon-rulebooks`: `coupons.rules` still exists, from the catalogue only.
- `price-history-schema`: the table references `Entry` and `Currency` and nothing else, from the
  schema's relations.
- `entries` S3: the price definitions carry `{ integer, max 999 999 999 }` as an install writes
  them. No other test asserted that for a fresh install.

**AC9 — retired**, each a transformation of rows a fresh install never has:

| File                                                                           | Cases   | Why                                                                                          |
| ------------------------------------------------------------------------------ | ------- | -------------------------------------------------------------------------------------------- |
| `entries` S3 (its upgrade half)                                                | 1       | the migration updated definitions that predated the option                                   |
| `attachment-mirror` AC3                                                        | 2       | the backfill of attachment rows for existing entries; the mirror on write stays tested       |
| `coupon-rulebooks` backfill                                                    | 6       | every existing coupon given a rulebook; a new coupon gets one on create (AC5 cases)          |
| `coupon-rulebooks` statement order, "drops nothing"                            | 2       | properties of the migration's text                                                           |
| `permission-gate-reachability` AC5                                             | 2       | the grant migration run on an existing database; grants are sync's now (`system-roles`)      |
| `short-link-organization` backfill                                             | 5       | existing links given an organisation; the create path is tested                              |
| `smtp-default-channel` repair                                                  | 1       | channels written with the old key; the seeded key is tested                                  |
| `upload-policy-seed` AC7                                                       | 2       | the policy derived from an old instance's settings; the seed's derivation is AC1             |
| `price-history-schema` AC8                                                     | 2       | the migration's timestamp block and "alters nothing else": lane hygiene for a merge          |
| `layout-migration` AC2, AC4, AC5, round trip                                   | 4       | the backfill of flat compositions; the golden master (AC1) stays                             |
| At the squash: `drop-unread-translations-migration`                            | 1       | a repair of translations of types that left the registry                                     |
| At the squash: `refile-redirect-dismissals-migration`                          | 2       | a repair of audit rows                                                                       |
| At the squash: `reference-row-repairs`                                         | all     | reference rows the code moved; sync writes them                                              |
| At the squash: `province-retirement`, and `province-retired`'s `down.sql` case | all + 1 | the retirement and its reversal; the table's absence stays tested                            |
| At the squash: `migration-reference-parity`                                    | all     | sync against the chain while it existed; `squash:verify` compares the rows an install writes |
| At the squash: `migration-capability-grants`                                   | all     | grant migrations against an empty `roles`; no migration grants now                           |

**AC7 — the dump**, taken before anything was dropped, through the container
(`docker exec … pg_dump --format=custom quarkino_core`): `quarkino_core-pre-squash.dump`, 434 791
bytes, 2026-09-30 02:08 (+03:30), in the session's scratch directory outside the repository.
`pg_restore --list` reads it: 707 entries, `pg_dump` 17.10. `quarkino_core` itself had stopped at
85 migrations (2026-08-24, 103 tables); `quarkino_core_perf` at 287 (216 tables).

**AC8 — `pg_database` on 5435, before:** `postgres`, `template0`, `template1` (left alone: the
server's own); `quarkino_core` (dev); `quarkino_core_perf`; `quarkino_core_test`, `_tpl`, `_w1` …
`_w6` (the suite's; rebuilt by `global-setup`); `quarkino_shadow_diff` — **left alone**: it has no
`_prisma_migrations`, so it holds no history the squash invalidates, and nothing in the repository
or its history names it (a leftover scratch schema of a manual `migrate diff`). No worktree
database exists. The list after the rebuild is recorded when the squash lands.

**The full gate on `f42ba8fc`** (before the squash): `spec:diff` passed after the rebase (the eight
breaking changes were !291's), `db:check` passed, and 16 804 of 16 816 tests passed with 11 skipped.
The one failure was the `_meta` exemption above, fixed in `5e078ae4`. `format:check` flagged only
the local `99-notes.md`.

## T73.6 — Squash #1: the commit, and the databases rebuilt (#1207, 2026-10-04)

`9f0b0ce0`. The owner ran the two `git rm` steps by hand (the 296 folders and the six retired test
files), since the session's permission policy refuses them. The rest followed as prepared: the
baseline from `npm run squash:build` moved in, byte-identical to the one built on 2026-09-30, and
the patch of the edits that are only true once the chain is gone.

**AC1 — `squash:verify` on the commit's tree**, against the chain it removed
(`git archive 62c5b941 prisma/migrations`), `--dump` through the Postgres container, Postgres
17.10: **IDENTICAL**.

- Catalogue: every class equal. 221 tables, 2 482 columns, 1 generated column, 85 enums, 12
  functions, 14 triggers, 221 primary keys, 1 unique constraint, 319 foreign keys, 67 checks, 795
  indexes (22 partial, 7 on expressions), 1 extension.
- `pg_dump --schema-only`, normalised: identical, 1 446 statements a side.
- Reference data: identical. 15 rows the chain inserted, 2 369 after install on each side, over 31
  reference tables.
- 70 tables hold the same columns in another order, reported and not a difference (AC10 of T73.5).

**AC4.** `db:check`: 1 migration, 0 failures, 0 warnings, 1 object the schema cannot express. The
expiring list is deleted.

**AC2, seen again.** The checkout's template still held the chain: "its migration history is not a
prefix of the folder (it applied 296 migrations and the folder holds 1), so it is rebuilt".

**AC7 — the dump, taken again before the drop** (the database had not changed since the first):
`quarkino_core-pre-squash-2026-10-04.dump`, 434 791 bytes, 2026-10-04 17:45 (+03:30), outside the
repository. `pg_restore --list` reads it: 703 entries.

**AC3, AC6 — the databases, in D73.4's order.**

1. `quarkino_core` dropped and created empty.
2. 🔒 `ENCRYPTION_KEY` rotated: its line deleted from `.env`, then `npm run bootstrap:secrets` in a
   shell where it was not exported, which provisioned it because it was absent. The value was
   never printed; the line's digest before and after differs. The owner allowed the edit of `.env`
   for this, in the development environment.
3. `npm run prisma:seed` (`install --profile dev`) on `quarkino_core`: the baseline deployed, the
   instance bootstrapped, the reference data synced, the four recipes applied. The secret the
   install sealed (`address_hash_key`) opens with the new key.
4. `quarkino_core_perf` dropped and created empty, the same install, then `npm run perf:seed`
   (500 entries, 200 users). `migrate deploy` succeeds: the stale checksum went with the chain.

**AC8 — `pg_database` on 5435, after.** Each holds `00000000000000_baseline` alone and 221 tables:
`quarkino_core`, `quarkino_core_perf`, `quarkino_core_test_tpl` (the suite's `_test` and `_w1` …
`_w6` follow it). Left alone, each with its reason: `postgres`, `template0`, `template1` (the
server's own); `quarkino_shadow_diff` (no `_prisma_migrations`, named nowhere). New since the
"before" list: `qc_wt1`, `qc_wt1_test`, `_tpl`, `_w1` … `_w5`, the databases of the worktree that
holds M76. They still hold the chain, because that branch does until it takes this commit; its test
databases then rebuild themselves, and its development one is recreated as the upgrade note says.

**Release hygiene.** The squash adds a migration, so it carries its note,
`docs/upgrade-notes/baseline.md` (`action: required`: a development database on the old chain is
recreated). It carries no breaking marker: no release was cut from the old chain, so no released
contract changes. `release:hygiene` passes on the range unlabelled.

**Also changed:** `docs/authorization.md` named the folder of a deleted migration as the place a
rule is enforced; it names the trigger in the baseline.
