# Milestone M71 — Data Lifecycle: reference data, bootstrap, recipes (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-09-28).** Epic #1188. No feature code written.
**Programme:** P1 Core Foundation — third milestone. Report phase 3 (the seed half).
**Standing rules:** `docs/milestones/lane-contract.md`. **Single lane** (`prisma/seed.ts`,
`test/helpers/db.ts`).

---

## Recap

**From:** one function installs everything. `seedInstance()` (`prisma/seed.ts:146`) runs about 45
steps in a fixed order and mixes four kinds of data that have nothing in common:

- **reference data** every instance needs: roles, the order workflow, numbering series, units,
  countries, notification events;
- **install identity**: the admin from `ADMIN_EMAIL`/`ADMIN_PASSWORD`, the developer tier;
- **demo content**: a demo customer, sample products, albums, a case type, UGC;
- **a client's storefront**, which M69 made neutral.

The same function is the install, the demo and a test fixture: **73 test files import seed
modules**. Some reference rows are not in the seed at all; they are INSERTed **by migrations**
(`role_capabilities` in 16 migrations, the root organisation, divisions, units, stock vocabulary).
And the one step that must never repeat, repeats: `seedAdmin()` upserts `passwordHash` on every run
(`prisma/seed.ts:~75`), so re-running the seed resets the admin's password to whatever `.env` says.

**To:** four layers with four lifecycles (D71.1):

- **Reference data** is owned by the kernel or a module, synced on **every install and every
  upgrade**. It converges what code owns and never overwrites what an operator changed.
- **Bootstrap** creates the instance's first identity **once**.
- **Recipes** are declarative JSON documents validated by a published schema, applied on request
  and **never** on upgrade. They write through the same domain services the API uses and record
  what they created, so they can be removed. The first four: `corporate-site`, `shop`, `showcase`,
  `demo-users`.
- **Test fixtures** belong to tests.

This is the owner's "general seeder", shaped so the later AI feature produces **recipes**, never
code.

**Owner's words (2026-09-28):** _«یک سیدر جنرال نیاز داریم ... که در زمان نصب یا آپدیت و آپگرید
بتونیم داده های اولیه ای رو در صورت لزوم بریزیم ... وقتی یه پروژه ساده ... میارم بالا ... یه چهارتا کاربر و
چند تا کانتنت تایپ ساده و منو ... حالا اگه فروشگاه هم فعال بشه یه چهارتا محصول الکی ... بعدا میخوام یه
ویژگی اضافه کنم که از هوش مصنوعی کمک بگیرم ... برای پروژه اختصاصی هم یا سیدرهارو اوررایت میکنم یا بهشون
اضافه میکنم»_.

**Effort:** XL — 12 tasks: 1 S · 8 M · 3 L. About 4–5 weeks.

**Depends on:** M70 (modules own reference data and recipes through `contributes`).
**Blocks:** M72 (it opens the remaining registries alongside these two), M73 (the squash drops
migration INSERTs only after T71.5 proves sync reproduces them), M74 (the CLI wraps
`installInstance`/`upgradeInstance`).

---

## Entry criteria

- [ ] Owner approval of this breakdown and of D71.1–D71.5.
- [ ] M70 merged (`defineModule`, `contributes`, `QUARKINO_MODULES`).
- [ ] M69 merged (the seed content is already neutral; this milestone **moves** it).

## Exit criteria (the milestone DoD)

1. `prisma/seed.ts` and `prisma/seed/*.ts` no longer exist as a monolith. `npm run prisma:seed` is
   a thin dev profile over `installInstance()` with the four first-party recipes.
2. Fresh DB → `migrate deploy` → `installInstance({ recipes: [] })` produces **exactly** the
   reference rows `seedInstance()` produced minus demo content, compared by natural key and value
   (T71.10 AC1).
3. Running `upgradeInstance()` twice changes nothing the second time; running it after an operator
   edit leaves the edit intact (T71.2 AC4–AC6).
4. Every recipe: applies on an empty instance, is idempotent, plans before it applies, and removes
   cleanly what it created and nobody touched (T71.8, T71.9).
5. `schemaVersion: 1` of the recipe JSON Schema is published at
   `src/recipes/recipe.schema.json`, and every first-party recipe validates against it in the gate.
6. 🔒 No recipe can run code, SQL or fetch a URL. A `demo` recipe refuses in production without
   `--allow-demo`. No install path ever writes a fixed password.
7. Full gate green; the test count equal or higher; no test lost the data it asserted on.

---

## Decisions (for approval)

### D71.1 — four layers, four lifecycles

| Layer                                            | Examples                                                                                                                                                                                                                                                 | When it runs                                                   | Rule                                                                                                                                                  |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Reference data** (owned by kernel or a module) | system roles and their grants, the notification event catalogue, countries and divisions, units and stock vocabulary, default order and claim workflows, numbering series, default customer group, default settings, layout presets, the onboarding tour | **every** install and **every** upgrade, automatically         | idempotent; converges code-owned fields; creates missing defaults once; never overwrites an operator's edit; never recreates what an operator deleted |
| **Bootstrap**                                    | the root organisation, the first owner (super-admin), the developer tier, the instance's name, default locale and base currency                                                                                                                          | **once**, at install                                           | generated one-time password shown once; re-running is a reported no-op; never resets an existing password                                             |
| **Recipe** (optional)                            | `corporate-site`: content types, menus, pages, a contact form. `shop`: a product type, brands, sample products, a shipping zone. `demo-users`                                                                                                            | on request, at install or any time after; **never** on upgrade | declarative, typed inputs, service-path writes, provenance recorded, removable when untouched                                                         |
| **Test fixtures**                                | anything a test asserts on                                                                                                                                                                                                                               | tests only                                                     | live under `test/`; never read by install                                                                                                             |

### D71.2 — two modes per reference-data field: `converge` and `default`

A reference-data definition names a **stable key** per row and splits the row's fields in two:

- **`converge`**: code owns the value, and every sync makes the row match the code. Examples: a
  system role's `level`, `isSystem` and **grants** (exactly what `seedSystemRoles` does today), a
  notification event's schema, a country's ISO fields.
- **`default`**: the value is a starting point the operator owns afterwards. On first sync it is
  written. On later syncs it is updated to a **newer** default **only if the row is untouched since
  the last sync**. Otherwise it is left alone and reported as `customised`.

"Untouched" is decided by a **hash of the last applied `default` fields**, kept in a ledger table
(`reference_data_ledger`: key, owner, hash, applied_version, applied_at). A row the operator
**deleted** stays deleted: the ledger remembers it was applied, and sync does not recreate it
unless the definition's key changes.

This is Quark's `ModularTableSeeder` rule ("override if `updated_by` is zero, neglect if not") made
exact: the hash replaces a column Quark had to add to every table.

### D71.3 — recipes are data, never code

- **Format:** JSON (`*.recipe.json`), validated by `src/recipes/recipe.schema.json` (JSON Schema
  2020-12, `schemaVersion: 1`, AJV, already a dependency).
- **Shape:** `id`, `version`, `title`, `description`, `demo` (boolean), `requires` (`modules[]`,
  `recipes[]`), `inputs` (typed: string, enum, integer, boolean, currency, locale, country; each
  with a default and a description), and `steps[]`.
- **Steps:** each step has a stable `key` and a `kind` from a closed set (T71.7). Inputs are
  interpolated **only** into string fields, by `{{inputs.name}}`, with no expressions and no
  conditionals.
- **Writes** go through the **domain services** the admin API uses, as the `SYSTEM` actor
  (`src/services/actor/actor.ts`), inside a recipe-application context. The same validation, the
  same claims and the same audit trail apply. This removes the bypass `prisma/seed/field-claims.ts`
  exists to repair.
- **Forbidden:** code steps, SQL steps, fetching URLs, and reading files other than the recipe.
  A recipe will later come from an AI or a user upload. It must be safe to _read_ and to _plan_.
- **Composition:** `requires.recipes` applies dependencies first (topological, cycle-checked).
  A project **extends** a recipe by requiring it and adding steps. It **overrides** a step by
  declaring `overrides: "<recipe>#<stepKey>"` with the same kind. Overriding a step of a recipe it
  does not require is a validation error.
- **Provenance:** `recipe_applications` (id, recipe id, version, inputs without secrets, status,
  actor, started/finished) and `recipe_records` (application, step key, model, record id, content
  hash at creation). `remove` deletes only records whose hash is unchanged, and reports the rest.

### D71.4 — where things live

- Reference data sits next to the domain that owns it, as `src/services/<domain>/reference-data.ts`,
  and is contributed through the owning manifest's `contributes.referenceData`.
- First-party recipes sit with their module: `src/modules/<module>/recipes/<id>.recipe.json`.
  Kernel recipes (`demo-users`) are in `src/recipes/`.
- **Operator recipes** (Tier A, no repository) are applied from a file path through the CLI
  (M74). They are validated exactly like first-party ones.

### D71.5 — what bootstrap asks for

| Input                | Default         | Why it is an input                                                                                                                                                       |
| -------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `owner.email`        | none (required) | the first super-admin                                                                                                                                                    |
| `site.name`          | `"Quarkino"`    | appears in e-mails and SEO before anybody edits Settings                                                                                                                 |
| `site.defaultLocale` | `en`            | must be one of the known locales                                                                                                                                         |
| `site.baseCurrency`  | `EUR`           | today's seed hard-codes EUR ("the euro, the first client's transaction currency", `prisma/seed/currency.ts`). An Iranian instance needs IRR or IRT from the first order. |
| `developer.email`    | none (optional) | the withholdable owner tier (M26 T26.4), when it differs from the owner                                                                                                  |

The base currency is **bootstrap**, not a recipe input: money rows reference it from the first
order, and changing it later is not a data edit.

---

## What the wider practice says

- **Odoo** tracks every record created by a data file through an external ID in `ir.model.data`.
  Records in a `noupdate="1"` block are created on install and never touched by an update; others
  are refreshed on every module update
  ([Odoo data files](https://www.odoo.com/documentation/19.0/developer/reference/backend/data.html)).
  → D71.2's `converge` and `default` are those two behaviours, chosen per field rather than per
  file, because `seedSystemRoles` already needs both on one row.
- **Kubernetes server-side apply** records which manager owns which field, and a manager that
  re-applies does not silently overwrite a field another manager changed
  ([Server-Side Apply](https://kubernetes.io/docs/reference/using-api/server-side-apply/)).
  → the "untouched since last apply" rule is a small, single-manager version of the same idea.
- **Drupal recipes** are _applied, not installed_, compose by requiring other recipes, and accept
  typed **inputs** with defaults and prompts
  ([Drupal Recipes](https://www.drupal.org/docs/extending-drupal/drupal-recipes),
  [recipe inputs](https://www.drupal.org/node/3470507)). → D71.3's composition and inputs.
- **WordPress Playground Blueprints** are JSON with a public JSON Schema, which is why editors and
  generators can produce them
  ([Blueprint data format](https://developer.wordpress.org/playground/blueprints/data-format/)).
  **The argument against:** Blueprints also allow `runPHP` and `runSql` steps. A format that runs
  code cannot be safely accepted from an AI or a stranger. → D71.3 forbids both.
- **Magento**: removing the sample-data modules does **not** remove the sample rows; you reinstall
  ([Magento sample data](https://r-martins.github.io/m1docs/guides/v2.4/install-gde/install/cli/install-cli-sample-data-other.html)).
  → provenance and `remove` are in scope from day one, not a later nicety.
- **Medusa** runs _migration scripts_ once each, tracked in a `script_migrations` table under a
  lock ([Medusa migrations](https://docs.medusajs.com/learn/fundamentals/data-models/write-migration)).
  It also shipped a bug where `db:migrate` **exited 0 when a script failed**
  ([medusa#17033](https://github.com/medusajs/medusa/issues/17033)). → every sync, bootstrap and
  recipe failure exits non-zero, and a test proves it.
- **Default credentials** are CWE-1392: _"the product uses default credentials … for potentially
  critical functionality"_ ([CWE-1392](https://cwe.mitre.org/data/definitions/1392.html)). GitLab
  generates the initial root password and deletes the file holding it _"in the first container
  restart after 24 hours"_ ([GitLab Docker install](https://docs.gitlab.com/install/docker/installation/)).
  → D71.5 and T71.6: generated, shown once, never stored in plaintext; demo users only in a demo
  recipe that production refuses.

## What the Quark precedent actually shows

Read from `~/Projects/quark-mono` (read-only):

- Quark **already separated** reference seeders (`database/seeds`, 38 files, per module:
  `CartDatabaseSeeder`, `RolesTableSeeder`, `CurrenciesTableSeeder` …) from demo data
  (`database/dummies`, 29 `*DummySeeder` files). **Kept**: the layers.
- `ModularTableSeeder` seeded by a unique field (`slug`) and **overrode a row only while no human had
  edited it** (`updated_by` zero). **Kept, made exact** by D71.2's hash, with no audit column
  needed on every table.
- The same base class offered `truncate_first`, commented _"CAUTION: It's really dangerous!"_.
  **Dropped**: nothing here truncates. `remove` deletes only records it created and nobody touched.
- Seeders ran through artisan commands (grievance 3). **Fixed**: one pipeline, `installInstance`/
  `upgradeInstance`, wrapped by one CLI in M74.

---

## Task dependency order

```
T71.1  ADR D-003 + seed inventory (every seed step and every data-bearing migration classified)
T71.2  reference-data registry + sync + ledger         (after T71.1)
  ├── T71.3  kernel reference data ported
  ├── T71.4  content + commerce + engagement reference data ported
  └── T71.5  rows inserted by migrations are reproduced by sync     (after T71.3, T71.4)
T71.6  bootstrap                                        (after T71.2)
T71.7  recipe format + JSON Schema                      (after T71.1)
T71.8  recipe engine: plan / apply / remove / ledger    (after T71.7)
T71.9  first-party recipes                              (after T71.8; content moved from M69's neutral seed)
T71.10 installInstance / upgradeInstance replace seedInstance   (after T71.3–T71.6, T71.9)
T71.11 tests re-homed                                   (after T71.10)
T71.12 legacy seed removed + docs/data-lifecycle.md     (last)
```

**Effort roll-up:** T71.1 M · T71.2 M · T71.3 M · T71.4 M · T71.5 M · T71.6 M · T71.7 M · T71.8 L ·
T71.9 L · T71.10 M · T71.11 L · T71.12 S.

---

### T71.1 — ADR D-003 and the seed inventory `effort:M` · deps: M70

**Goal / why:** Classify every piece of data the install writes today before anything moves. The
classification is the migration plan, and the parity checks in later tasks compare against it.

**Personas:** 🗄️ Data · 📊 Product · 🔒 Security

**Current state:** 35 files under `prisma/seed/` plus inline steps in `prisma/seed.ts` (admin,
developer, demo customer, forms). 58 `migration.sql` files contain `INSERT` or `UPDATE` statements
(99 statements).

**Target state:** `docs/decisions/D-003-data-lifecycle.md` records D71.1–D71.5, and its appendix is a
table with **one row per seed function and per data-bearing migration statement**. Each row gets a
layer (reference / bootstrap / recipe / fixture / **backfill**, meaning a migration statement that
only rewrote existing rows and has nothing to reproduce on a fresh database), an owner (kernel or
module), a D71.2 mode per field group, and a destination file.

**Affected files (likely):** `docs/decisions/D-003-data-lifecycle.md` (new).

**Sub-tasks:**

- [ ] ST1 Seed functions classified (≈45 steps).
- [ ] ST2 Migration statements classified (101 statements across 59 files), by a script that lists
      them so none is skipped by reading.
- [ ] ST3 Owner review of the edge cases: `settings.ts` mixes defaults with brand values;
      `media.ts` placeholder assets are referenced by settings; `onboarding.ts` is content but
      kernel-owned.

**Acceptance Criteria (AC):**

1. Given the appendix, then every exported function of `prisma/seed/*.ts` and every inline step of
   `seedInstance()` appears exactly once. A script cross-checks the list against the files, and the
   MR attaches its output.
2. Given the appendix, then every statement in `prisma/migrations/**/migration.sql` that writes rows
   (`INSERT`, `UPDATE`, `DELETE`, and a `DO` or `WITH` whose body writes) appears exactly once with
   a layer. The script's statement count (101, estimated at 99 when this was written) equals the
   table's row count.
3. Given any row marked `reference`, then it names its stable key (the natural key the sync will
   upsert on) and which fields are `converge` and which `default`.
4. Given the ADR, then the "not decided here" list includes the admin-panel UI for recipes (OD11)
   and AI authoring (IDEA-P1.2).

**Definition of Done (DoD):**

- [ ] Owner approves D-003 (status line).

**Test notes:** The cross-check script is kept under `scripts/data-lifecycle/` and reused by T71.5.

**Risks / edge cases:** A few "reference" rows today carry demo intent (the `order-workflow` seed
is a _parity artefact_ of the old enum and must stay reference; `dashboard.ts` is per-admin and
belongs to bootstrap). The table is where these arguments are settled, once.

---

### T71.2 — The reference-data registry, `syncReferenceData`, and its ledger `effort:M` · deps: T71.1

**Goal / why:** One mechanism that every install and every upgrade runs, which modules contribute
to, and which obeys D71.2 exactly.

**Personas:** 🗄️ Data · 🌐 API · 🧪 QA · 🔒 Security

**Current state:** Reference data is written by ad-hoc seed functions. Each decides its own
idempotency ("upsert leaves any admin edit intact", "skips a menu that already exists", "only
applied when the admin has no saved layout yet"). `syncNotificationEvents`
(`src/services/notifications/events/sync.ts`) is the one sync that already behaves like reference
data.

**Target state:**

- `defineReferenceData({ key, owner, dependsOn, rows(ctx), converge, default, since })` in
  `src/data/reference/define.ts`. `rows(ctx)` returns rows keyed by a stable natural key; `ctx`
  carries the bootstrap inputs (base currency, default locale).
- A registry fed by kernel plus the enabled modules' `contributes.referenceData`, validated at load
  (duplicate key, unknown dependency, cycle).
- `syncReferenceData(prisma, { modules, only? })` applies definitions in topological order, **one
  transaction per definition**, and returns a report: `created`, `converged`, `defaultUpdated`,
  `customised` (left alone), `deletedByOperator` (not recreated), `unchanged`.
- A new model `ReferenceDataLedger` (`reference_data_ledger`) with the columns in D71.2.

**Affected files (likely):** `src/data/reference/{define,registry,sync,ledger}.ts` (new),
`prisma/schema.prisma` + a migration (new model), the new-model registry files
(`memory/new-model-registry-checklist.md`: scoped-tables, personal-data, retention, export
sections, the leakage matrix), `src/modules/define.ts` (`contributes.referenceData`).

**Sub-tasks:**

- [ ] ST1 Definition type, registry, topological order.
- [ ] ST2 Sync engine with the two field modes and the ledger hash.
- [ ] ST3 The ledger model, its migration, and the nine-file registry walk for a new model.
- [ ] ST4 `npm run data:sync` (a script until M74's CLI).

**Acceptance Criteria (AC):**

1. Given an empty database, when sync runs, then every row of every enabled definition is created,
   and the report's `created` equals the row count.
2. Given a second run, then the report is all `unchanged`, and **no** `UPDATE` statement is issued
   (asserted with a Prisma query-event spy).
3. Given a `converge` field changed in code (a system role gains a grant), then the next sync
   updates it on every instance regardless of operator edits to that row's `default` fields.
4. Given an operator renamed a system role (a `default` field), when a newer default name ships,
   then sync leaves the operator's name and reports `customised`.
5. Given a `default` field **untouched** since the last sync, when a newer default ships, then sync
   updates it and records the new hash.
6. Given an operator **deleted** a `default`-mode row, then sync does not recreate it and reports
   `deletedByOperator`. Given a code change that introduces a **new key**, then that row is
   created once.
7. Given definitions `a` and `b` where `b.dependsOn = ["a"]`, then `a` runs first. Given a cycle,
   then the registry throws with the path.
8. Given a definition that throws mid-way, then its transaction rolls back, the other definitions'
   results stand, **and the command exits non-zero** (the Medusa #17033 lesson).
9. Given a module disabled, then its definitions do not run. Given it is enabled later, then the
   next sync creates its rows. This is the "enable the shop later" path.
10. 🔒 Given the ledger, then it stores hashes and keys only, never field values, so a secret held
    in a default setting is not copied into a second table.

**Definition of Done (DoD):**

- [ ] ACs by integration tests on the test database.
- [ ] The new-model checklist walked in full; the leakage matrix has a factory if
      `scopingColumns()` yields the ledger.
- [ ] Sabotage: make `converge` ignore one field → AC3 red → restore.

**Test notes:** Integration tests with two tiny fixture definitions, independent of the real
reference data, so the engine is tested apart from what it syncs.

**Risks / edge cases:** Hashing must be over a **canonical** serialisation (sorted keys, dates as
ISO strings, Decimal as string), or the same values hash differently between runs and every row
reads `customised`.

---

### T71.3 — Kernel reference data ported `effort:M` · deps: T71.2

**Goal / why:** Move every kernel-owned reference seed into definitions, behaviour unchanged.

**Personas:** 🗄️ Data · 🔔 Notifications · 🔒 Security

**Current state (per T71.1's inventory):** `roles.ts` (`seedSystemRoles`), `security.ts`,
`settings.ts` (the non-brand defaults), `notifications.ts` (default SMTP channel from env, ops
recipients/locale settings, export quotas, translations), `syncNotificationEvents`, `reminders.ts`
(four reminders, all off), `reference.ts` + `divisions.ts` + `geo-source.ts` (countries, division
tree), `media.ts` (placeholder assets, upload policies, attachment field sets), `layout-templates.ts`,
`onboarding.ts` (the first-run tour as content).

**Target state:** One `reference-data.ts` per owning domain, contributed by the kernel manifest,
each with its D71.2 split taken from the T71.1 table. The old functions remain as thin wrappers
until T71.12 deletes them, so the 73 importing test files keep compiling while T71.11 moves them.

**Affected files (likely):** `src/services/{authz,security,settings,notifications,reference,media,content/layout,onboarding}/reference-data.ts` (new), kernel manifest.

**Acceptance Criteria (AC):**

1. Given a fresh database, when the old functions run into DB A and the new sync runs into DB B,
   then the kernel reference tables are equal by natural key and every column except generated ids
   and timestamps (a comparison helper reused by T71.5 and T71.10).
2. Given `seedSystemRoles`'s behaviour (grants converge, the name is kept, `isSystem` reasserted),
   then the new definition reproduces it, and `system-roles.test.ts` passes unchanged.
3. Given the default SMTP channel, then it is still created from `SMTP_*`/`EMAIL_FROM` env only when
   present, and its secret is stored through secret-box exactly as today.
4. 🔔 Given the notification event catalogue, then it is `converge` (events are code), and
   translations are `default` (operators edit wording).
5. Given `layout-templates.ts`'s rule that _"a seed is a starting point, not a fixture"_ (the owner
   may rename or delete a preset), then presets are `default` mode and a deleted preset is not
   recreated (T71.2 AC6).

**Definition of Done (DoD):**

- [ ] AC1's parity comparison is green for every kernel definition, and its output is in the MR.

**Test notes:** Parity tests build two databases from the same migration chain (the per-worker
test database and one extra schema), never the dev database.

**Risks / edge cases:** `settings.ts` (765 lines) mixes defaults with brand copy. Brand values move
to the `corporate-site` recipe (T71.9), and only true defaults stay reference.

**Found during implementation:** `reminders.ts` is commerce's, not the kernel's: all four reminders
fire on commerce state (a hold, an unpaid order, an abandoned cart, a customer with no recent
order), so it moved to T71.4 and D-003's row says so. The old seed functions stay whole rather than
becoming wrappers until T71.12, because AC1 compares two implementations; their data now comes from
the definitions' modules, so there is one copy of it. The old source-parsing checks
(`setting-overrides`, `public-settings-allowlist`, `sale-rules-instance-only`) read the shipped
rows now, and see two security keys (`sign_in_risk_admin`, `sign_in_risk_customer`) the regex
never reached.

---

### T71.4 — Content, commerce and engagement reference data ported `effort:M` · deps: T71.2

**Goal / why:** The same for module-owned data, so that disabling a module also stops its reference
data, and enabling it later brings the data in on the next upgrade.

**Personas:** 🗄️ Data · 📊 Product

**Current state (per T71.1):**

- commerce: `currency.ts` (EUR only), `customer-group.ts` (`default`), `order-workflow.ts` (eight
  states, 452 lines), `claims.ts` (the return process), `numbering.ts` (INV/CN/RET series),
  `inventory.ts` (units, stock reasons, stock locations).
- content: whatever T71.1 marks reference, at least the `product` content type's **minimum** that
  commerce needs to function.
- engagement: T71.1 decides (candidates: form field pool defaults, UGC moderation defaults).
- commerce, moved here from T71.3: `reminders.ts` (the four reminders, every one off).

**Target state:** Module-owned `reference-data.ts` files, contributed by their manifests. The base
currency comes from the bootstrap input (D71.5), **not** from a literal.

**Affected files (likely):** `src/services/{currency,commerce,order,order/claim,numbering,inventory,catalog}/reference-data.ts` (new), module manifests.

**Acceptance Criteria (AC):**

1. Given parity as in T71.3 AC1, then every commerce reference table matches the old seed with
   base currency `EUR`.
2. Given bootstrap input `baseCurrency: "IRR"`, then the default currency row is IRR, with IRR's
   minor unit and rounding (whatever `currency.ts`'s registry says for IRR), and no EUR row exists.
3. Given `QUARKINO_MODULES=content`, when sync runs, then no commerce reference table gains a row.
4. Given commerce enabled later and `upgradeInstance()` run, then the commerce reference rows exist,
   and an order can be placed through the API once a product exists (integration test).
5. Given the order workflow, then states and transitions are `default` mode (operators edit
   workflows, M29 T29.13), and the effect keys they reference are validated against the effect
   registry at sync time, failing loudly on an unknown effect.

**Definition of Done (DoD):**

- [ ] Parity green; AC2–AC4 as integration tests.

**Test notes:** AC4 is the programme's "turn the shop on later" story end to end.

**Risks / edge cases:** Numbering series must not be recreated after an operator deleted one, or an
instance could restart an invoice sequence (a fiscal defect). T71.2 AC6 covers it, and this task
adds a specific test for numbering.

**Found during implementation:** AC4 drives `syncReferenceData`, which `upgradeInstance()` (T71.10)
runs; T71.10 points `reference-data-modules.test.ts` at it. The claim workflow's split is the
seed's own, converge for its structure, gates and rules, because nothing but the code writes it;
D-003's row says so. A sync that changed a system role's grants left its holders' cached
capabilities stale, so stores gained `afterCommit` and the roles store busts them after the commit.

---

### T71.5 — Rows inserted by migrations are reproduced by sync `effort:M` · deps: T71.3, T71.4

**Goal / why:** The M73 squash can drop every `INSERT` from the baseline **only if** sync or
bootstrap reproduces the same rows. Prove that here, while the old chain still exists to compare
against.

**Personas:** 🗄️ Data · 🧪 QA · 🔒 Security

**Current state:** Migration `INSERT`s by target table (T71.1 lists all 101 statements that write rows):
`role_capabilities` ×16, `attachments` ×5, `upload_policies` ×4, `memberships` ×3,
`stock_movements` ×2, `role_assignments` ×2, `divisions` ×2, and one each into `organizations`
(`org_root`), `roles`, `units_of_measure`, `stock_reasons`, `stock_locations`, `product_units`,
`inventory_costing_policies`, `inventory_items`, `user_relations`, `organization_key_claims`,
`entry_rows`, `entry_columns`, `entry_field_claims`. `test/unit/migration-conventions.test.ts:145`
requires every grant to go through a JOIN against `roles`.

**Target state:** Every statement T71.1 classed `reference` is reproduced by a definition, and every
statement classed `bootstrap` (the root organisation) is reproduced by T71.6. A test proves it by
**deleting** those rows from a fresh chain-built database and syncing them back.

**Affected files (likely):** `test/integration/migration-reference-parity.test.ts` (new),
`scripts/data-lifecycle/*` (reused from T71.1).

**Acceptance Criteria (AC):**

1. Given a database built from the full migration chain, when every table that received a
   `reference` INSERT is snapshotted, then those rows are deleted (FK order), `bootstrapInstance`
   and `syncReferenceData` run, and the tables equal the snapshot by natural key and value.
2. Given a `backfill` statement, then T71.1 records **why** a fresh database needs nothing from it,
   and the test lists it as skipped by name. A skip is **reported**, never silent
   (`memory/measurement-cross-check.md`).
3. Given `role_capabilities`, then the synced grants equal the 16 migrations' grants **and**
   `capabilitiesFor()` for every system role. If those two disagree today, the disagreement is a
   defect and is fixed in this task, not papered over.
4. Given this task, then no migration file is edited (checksums unchanged; `git diff --stat
prisma/migrations` is empty).

**Definition of Done (DoD):**

- [ ] AC1 green; the list of backfills with reasons attached to the MR. This list is M73's licence
      to drop them.

**Test notes:** Integration test; it builds its own schema from the chain, so it runs in the
ordinary suite.

**Risks / edge cases:** Deleting reference rows cascades into dependants on a real database. Here
the database is fresh, and the test asserts it holds no non-reference rows before deleting.

---

### T71.6 — Bootstrap: the instance's first identity, once `effort:M` · deps: T71.2

**Goal / why:** Create the root organisation and the first people who can log in, exactly once,
with no default credentials. Fix the password reset hidden in today's seed.

**Personas:** 🔒 Security · ⚙️ DevOps · 📊 Product

**Current state:** `seedAdmin()` (`prisma/seed.ts`) upserts the admin with
`update: { role: "ADMIN", passwordHash }`, which **resets the password on every run**.
`ensureDeveloperAccount` (`prisma/seed/developer.ts`) generates a password when none is given and
prints it once. `dashboard.ts` gives the admin a starter dashboard "only when the admin has no saved
layout yet". The root organisation is INSERTed by migration `20260824150000`.

**Target state:** `bootstrapInstance(prisma, inputs)` in `src/data/bootstrap/`:

1. ensures `org_root`;
2. writes the bootstrap inputs (D71.5) as settings;
3. creates the owner as `super_admin`, with the password generated if none is supplied, shown once
   and never stored in plaintext;
4. creates the developer tier when asked;
5. gives the owner the starter dashboard;
6. records `instance_bootstrap` (who, when, inputs without secrets).

A second call is a **reported no-op**: it never touches an existing user's password, role or
e-mail.

**Affected files (likely):** `src/data/bootstrap/*` (new), `prisma/seed/developer.ts` (logic moved),
a small `InstanceBootstrap` model + migration (or a settings row; T71.1 decides), the new-model
registries if a model.

**Acceptance Criteria (AC):**

1. Given an empty database and `owner.email` only, then the root organisation, the owner
   (`super_admin`, argon2id hash, e-mail verified) and the starter dashboard exist, and the
   generated password is returned **once** to the caller.
2. Given a second call with a **different** password, then nothing changes, and the result says
   `alreadyBootstrapped` with the original date. **This is the regression test for today's reset
   defect.**
3. Given `ADMIN_EMAIL`/`ADMIN_PASSWORD` set (the automation path), then they are used **only** at
   first bootstrap, and a warning says the variable can now be removed from the environment.
4. Given `developer.email` equal to `owner.email`, then bootstrap refuses, as
   `ensureDeveloperAccount` does today (the tier-collision rule).
5. Given invalid inputs (unknown locale, unknown currency, malformed e-mail), then nothing is
   written (one transaction) and the command exits non-zero naming the input.
6. 🔒 Given any run, then the generated password never reaches the logger, the ledger or
   `instance_bootstrap`, and it meets the password policy the auth service enforces.
7. 🔒 Given no `owner.email`, then bootstrap refuses. There is no default account, ever (CWE-1392).

**Definition of Done (DoD):**

- [ ] ACs by integration tests; 🔒 review in the MR; `install-seed.test.ts`'s assertions (usable
      argon2id hash, rejects a wrong password) carried over.

**Test notes:** Reuse `install-seed.test.ts`'s approach: verify the stored hash against the returned
password.

**Risks / edge cases:** "Show once" differs per surface. The CLI prints it (M74), the library
returns it, and nothing else ever holds it. A forced change on first login is **IDEA-71.1**, not
in scope.

**Found during implementation:**

- **The install tier always exists.** Without `developer.email`, the owner holds `developer` too:
  otherwise `instance:manage` and `locales:manage` belong to nobody, and no role below the tier can
  grant it. D71.5 already reads that way ("when it differs from the owner").
- **The site inputs are the sync's context**, not settings bootstrap writes beside it, and every
  later sync reads them back from `instance_bootstrap` (`installedContext`). Without that, the
  first upgrade would have moved `site_title` from the install's name back to "Quarkino".
- **A second default currency.** Reference data synced before bootstrap chose `IRR` left `EUR` the
  default, and the sync then created `IRR` as a second one. The currency store now lets a new base
  currency take over only from a default the sync wrote and nobody touched (the ledger says which).
- **`currencyDefaults` moved to `src/lib/money/`.** Bootstrap is the kernel and validates the base
  currency before any module's data is written; M76 forbids the kernel importing a module.
- **The first actor-less role assignment.** `role-lookups` required a rank guard on every role
  write; bootstrap has no actor to rank. It gained a `NO_ACTOR` category whose exemption is
  checked, not trusted: nothing outside `src/data/` may import the file, directly or transitively.
- **A lapsed grant.** An existing account holding a lapsed `super_admin` would have kept the
  lapsed row. Bootstrap makes the grant permanent, and records it.
- **`.env.example` shipped `ADMIN_PASSWORD=change-me-to-a-strong-passphrase`**, uncommented. It is
  commented out now, and bootstrap refuses that value.

---

### T71.7 — The recipe format: JSON Schema, inputs, step kinds `effort:M` · deps: T71.1

**Goal / why:** Publish the contract the four first-party recipes, operators and later an AI all
write to. It is versioned from day one, because it is a public surface at 1.0 (P1, "What 1.0.0
means").

**Personas:** 👨‍💻 DX · 🔒 Security · 📊 Product · 🌐 API

**Current state:** None.

**Target state:**

- `src/recipes/recipe.schema.json` (JSON Schema 2020-12) and TypeScript types generated from it (or
  the reverse, with a check that the two agree).
- `validateRecipe(json)` returns path-precise errors.
- The v1 step kinds are exactly what the four first-party recipes need, and nothing speculative:
  `setting`, `feature`, `fieldDefinition`, `contentType`, `entry`, `menu`, `taxonomy`, `term`,
  `form`, `productType` (commerce), `product` (commerce: an entry plus prices), `shippingZone`
  (commerce), `taxPreset` (commerce), `user` (only in `demo: true` recipes).
- Each kind has its own sub-schema, a service handler (T71.8) and fixtures.

**Affected files (likely):** `src/recipes/{recipe.schema.json,validate.ts,types.ts}` (new),
`src/recipes/kinds/*.schema.json` (new).

**Acceptance Criteria (AC):**

1. Given each first-party recipe, then it validates. Given the schema file, then
   `ajv compile` succeeds in the gate (a unit test).
2. Given a recipe with `kind: "sql"`, `"code"`, `"http"` or any unknown kind, then validation fails
   naming the step key.
3. Given `{{inputs.x}}` where `x` is undeclared, or placed in a non-string field, or containing an
   expression (`{{inputs.a + 1}}`), then validation fails.
4. Given a `user` step in a recipe without `demo: true`, then validation fails.
5. Given two steps with the same `key`, then validation fails.
6. Given `overrides: "shop#sample-products"` in a recipe that does not require `shop`, then
   validation fails.
7. Given a 5 MB recipe, then validation refuses it before parsing (size limit), and a recipe
   nesting deeper than a fixed limit is refused. 🔒 This is untrusted-input hygiene for the AI path.
8. Given `schemaVersion: 2` (unknown), then validation refuses with "this instance supports recipe
   schema 1".

**Definition of Done (DoD):**

- [ ] ACs by unit tests; the schema is documented field by field in `docs/data-lifecycle.md`
      (T71.12).

**Test notes:** Table-driven unit tests over valid and invalid recipe fixtures.

**Risks / edge cases:** Keeping the kinds minimal is a deliberate constraint. A kind is added later
with its handler and tests, as a minor version of the schema, never by loosening a sub-schema.

**Found during implementation:**

- **One file, not `kinds/*.schema.json`.** Each kind is `$defs/kind-<name>` in
  `src/recipes/recipe.schema.json`: one file is what an editor, a generator or an AI prompt takes
  whole, as WordPress publishes its Blueprint schema.
- **A tagged union in portable 2020-12.** `kind` dispatches to its data schema with `if`/`then` on
  a `const`. JSON Schema has no discriminator keyword; AJV's is OpenAPI's, and a schema that needs
  it validates nowhere else.
- **Fifteen kinds: `shippingMethod` added.** A rate names a method, and one method serves several
  zones, so a method nested in a zone would have no single step to belong to.
- **Where an input may stand.** Inside free text, as text. As a whole value, only in a field the
  schema offers a placeholder to (a country, a currency, a locale, a percent, an amount), where it
  takes the input's type: `"percent": "{{inputs.vatRate}}"` is the number 22. Validation resolves
  every input at its default and validates again, so a country in a percent is refused before
  anything is planned.
- **Limits.** 1 MiB and 32 levels, both checked before `JSON.parse`, the depth by a scan that
  builds nothing.
- **What the survey of the admin services found for T71.8:** a shipping zone and a tax rate have no
  natural key (the step's key, through `recipe_records`, is how a recipe finds its own again); a
  menu item links by `href`, never to an entry; a content type's `config` is only settable by an
  update; the API creates an entry as a draft and publishes it in a second call.
- **For T71.9:** with no loops or conditions, an input cannot change how many steps run. So
  `demo-users`' `count` and `shop`'s `freeShippingRegion: none` need a shape the schema can say
  (fixed users; a zone the input fills), decided there.

---

### T71.8 — The recipe engine: plan, apply, remove, and the ledger `effort:L` · deps: T71.7

**Goal / why:** Apply recipes safely and reversibly, through the same services the API uses, so a
recipe can never create data the API would have refused.

**Personas:** 🗄️ Data · 🔒 Security · 🧪 QA · 🌐 API

**Current state:** Seeds write with `prisma.*.create/upsert` directly and repair the missed write
path afterwards (`prisma/seed/field-claims.ts`). The demo guard exists: `assertDemoTarget` and
`ALLOW_DEMO_SEED` (`scripts/dummy/plan.ts:136,179`), and `isReservedEmail` (`plan.ts:160`).

**Target state:** `src/recipes/engine.ts`:

- `planRecipe(prisma, recipe, inputs)` returns, per step, `create`, `exists` (same key already
  applied), `conflict` (a record with that natural key exists but was not created by this recipe),
  or `blocked` (a required module is disabled). It writes nothing.
- `applyRecipe(...)` runs `requires.recipes` first, then each step through its kind's service
  handler as `SYSTEM`, recording `recipe_records`. It is idempotent by step key, and a failed run
  can be resumed.
- `removeRecipe(prisma, applicationId)` deletes, in reverse order, only records whose content hash
  is unchanged, and reports the rest as `kept (modified)`.
- New models `RecipeApplication` and `RecipeRecord`, with their migrations and the full new-model
  registry walk.

**Affected files (likely):** `src/recipes/{engine,plan,remove}.ts`, `src/recipes/handlers/*.ts`
(one per kind), `prisma/schema.prisma` + a migration, the new-model registries.

**Sub-tasks:**

- [ ] ST1 Plan (pure reads) and its report type.
- [ ] ST2 Apply with handlers; the `SYSTEM` actor and a `recipeApplicationId` in the request context,
      so the audit trail names the recipe.
- [ ] ST3 Remove with hash checks, in reverse dependency order.
- [ ] ST4 The demo guard reused from `scripts/dummy/plan.ts` (moved to `src/recipes/guard.ts`).
- [ ] ST5 Ledger models and their registry entries.

**Acceptance Criteria (AC):**

1. Given an empty instance, when `planRecipe(corporate-site)` runs, then every step is `create`,
   and **no row is written** (the query spy sees reads only).
2. Given `applyRecipe`, then every created record is listed in `recipe_records` with its model and
   id, and the audit/history rows name actor `SYSTEM` and the application id.
3. Given a second `applyRecipe` of the same recipe and inputs, then nothing is written, and every
   step reports `exists`.
4. Given a step that fails (a service refuses its input), then earlier steps stay recorded, the
   application is `failed` with the step key and the service's message, the command exits non-zero,
   and a re-run continues from the failed step.
5. Given a record the recipe created and an operator then edited, when `removeRecipe` runs, then
   that record is kept and reported `kept (modified)`, and the untouched ones are deleted.
6. Given a recipe whose `requires.modules` includes a disabled module, then plan reports `blocked`,
   and apply refuses before writing anything.
7. 🔒 Given `demo: true` and `NODE_ENV=production`, then apply refuses unless `allowDemo` is passed.
   Given `allowDemo`, then every created user's e-mail satisfies `isReservedEmail`
   (`@example.test`), and every password is generated and returned once.
8. 🔒 Given a recipe whose `entry` step carries HTML in a rich-text field, then it is sanitised by
   the same path the admin API uses. The engine never writes around validation.
9. Given a `conflict` (a menu with the same slug exists, created by hand), then apply stops before
   the step unless the recipe declares `onConflict: "skip"` for it. The default is to stop.
10. Given `removeRecipe` on an application that other applications `require`, then it refuses and
    names the dependants.

**Definition of Done (DoD):**

- [ ] ACs by integration tests; the new models walk the full registry checklist, including leakage
      matrix factories.
- [ ] Sabotage: bypass the hash check in `remove` → AC5 red → restore.

**Test notes:** Test recipes under `test/fixtures/recipes/`, independent of the first-party ones.

**Risks / edge cases:** Some admin services require an HTTP request context. Handlers call the
**service layer**, not controllers (grievance 1: domain logic in callable services). Any service
that cannot be called without a request is a finding to fix in its own commit.

**Found during implementation:**

- **#1285:** rich text was stored raw. AC8's premise that the admin path sanitised was false (M1
  IDEA-1.1 was never built), and it is now sanitised on write, in the field registry.
- **Removal needs services the API never had:** content types, tax zones and rates had no delete
  service, and an entry is only ever soft-deleted, which a type's `Restrict` key never lets go of.
  `removeContentType`, `removeTaxZone`, `removeTaxRate` and `purgeDeletedEntry` were added. The
  last refuses while a review, a sale or a download grant hangs off the entry.
- **One run at a time:** a shipping zone has no natural key, so nothing but an engine-wide
  advisory lock stops two runs from each creating one.
- **`declared-status-reach` read comments as calls:** it hid a 422 that `POST /admin/content-types`
  declared and could not answer. The walker blanks comments now, and the declaration is removed
  (breaking to `spec:diff` only).

---

### T71.9 — The first-party recipes: `corporate-site`, `shop`, `showcase`, `demo-users` `effort:L` · deps: T71.8

**Goal / why:** Deliver what the owner asked for: a plain site with users, content types and menus,
and a shop with a few sample products. Move M69's neutral seed content into recipes, where it
belongs.

**Personas:** 📊 Product · 🗄️ Data · 🔒 Security

**Current state:** The neutral content from M69 lives in `content.ts`, `menus.ts`, `taxonomy.ts`,
`catalog.ts`, `catalog-data.ts`, `shipping.ts`, `tax.ts`, `albums.ts`, `cases.ts`, `relations.ts`,
`specs.ts`, `ugc.ts`, `i18n.ts` and the form and customer parts of `seed.ts`.

**Target state:**

| Recipe           | Module                                                | Inputs                                                                  | Content                                                                                                                                                                |
| ---------------- | ----------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `corporate-site` | content (+ engagement for the contact form, optional) | `siteName`, `locales`                                                   | page, article and author types; header and footer menus; home, about and contact pages; a contact form; a blog category tree                                           |
| `shop`           | commerce; requires `corporate-site`                   | `country`, `vatRate` (default 22), `freeShippingRegion` (`eu` / `none`) | product type minimum, brands and collections, **six** sample products (four physical, two digital), one shipping zone and rate, a tax preset from the inputs           |
| `showcase`       | content + engagement; requires `corporate-site`       | —                                                                       | the engine demonstrations: inheritance + reverse relations, specs, albums (public, members, lead-gated), a service-request case type, reviews and comments, fa sisters |
| `demo-users`     | kernel; `demo: true`                                  | `count` (default 4)                                                     | an editor, a moderator and two customers, `@example.test`, generated passwords                                                                                         |

The EU-free-shipping and 22 % defaults become **inputs with defaults**, so today's behaviour is
still one command away, and an Iranian shop is another.

**Affected files (likely):** `src/modules/content/recipes/{corporate-site,showcase}.recipe.json`,
`src/modules/commerce/recipes/shop.recipe.json`, `src/recipes/demo-users.recipe.json`, handler
additions.

**Acceptance Criteria (AC):**

1. Given an empty instance with all modules, when `corporate-site` then `shop` then `showcase` then
   `demo-users` apply, then the structure summary from M69 T69.2 AC3 matches the old seed's, minus
   the items the table deliberately drops, which are listed in the MR.
2. Given `shop` with defaults, then the checkout test from M69 T69.2 AC5 yields **the same totals**
   (EUR, 22 % inclusive, EU free).
3. Given `shop` with `country: IR, vatRate: 10, freeShippingRegion: none`, then a checkout of the
   same basket applies 10 % and charges the zone rate (integration test), and the base currency
   comes from bootstrap, not from the recipe.
4. Given `QUARKINO_MODULES=content`, then `shop` plans `blocked`, and `corporate-site` applies with
   its contact-form step skipped as optional (engagement disabled) and reported as such.
5. Given each recipe applied twice, then nothing changes the second time.
6. Given each recipe applied then removed with no edits, then the instance's rows equal the
   pre-apply snapshot for every table the recipe touched.
7. 🔒 Given `demo-users` in production without `allowDemo`, then it refuses.
8. Given `neutrality:check`, then no recipe contains a denylisted term (the guard already reads
   `src/`).

**Definition of Done (DoD):**

- [ ] ACs by integration tests; each recipe has its own test file.
- [ ] The owner opens a demo instance built from the four recipes (T71.10's dev profile) and
      confirms it is what they asked for.

**Test notes:** Recipe tests assert **structure and behaviour**, never marketing copy. Copy is free
to change without touching a test (D71.1: tests use fixtures).

**Risks / edge cases:** Digital products need a file asset. The recipe references a placeholder
asset key (kernel reference data), and no bytes are fetched (D71.3).

**Found during implementation:**

- **`count` is dropped.** The format has no loops, by design (T71.7), so `demo-users` makes its
  four accounts, and the moderator is a `support` account: the system roles have no moderator.
- **`freeShippingRegion` needed a condition.** A step gained `when: { input, equals }`: equality
  with a declared input, never an expression. A step whose condition fails plans `skipped`, naming
  the input. The EU zone applies for `eu`, the home-country zone for `none`: a country zone
  outranks the union zone, so both at once would charge an EU home country.
- **Two new kinds**, `specForm` and `ugcPost` (demo recipes only), and `specs` on an entry: the
  showcase's specs and reviews had no other way in.
- **The base currency is not an input.** Prices are the base currency's minor units, which
  bootstrap chose; `locales` is not an input either: pages are written in the default locale.
- **Where they live.** A module ships its recipes in its manifest (`contributes.recipes`), read by
  `src/recipes/first-party.ts`. `recipes/` is a module folder, not a domain: the layer guards skip
  it, and `source-layers.test.ts` holds it to recipe documents only.
- **The seed wrote what the services refuse**, five times: a GROUP as an object, an entry value a
  type did not declare (FAQ and announcement bodies, a campus and an author), a spec value on a key
  it also disabled, a form slug the API refuses, and a product form in no particular order. The
  recipes write what the services accept; AC1's declared differences say where that shows.

---

### T71.10 — `installInstance()` and `upgradeInstance()` replace `seedInstance()` `effort:M` · deps: T71.3–T71.6, T71.9

**Goal / why:** Two library entry points with a fixed order, which M74's CLI wraps. Install is
"upgrade from nothing, plus bootstrap".

**Personas:** ⚙️ DevOps · 🗄️ Data · 🧪 QA

**Current state:** `seedInstance()` is the only entry point. `scripts/dummy/demo.ts`
`seedDemoInstance` calls it with the operator variables removed (`withoutInstallOperators`).
`prisma.config.ts` sets `seed: "tsx prisma/seed.ts"`.

**Target state:** `src/data/install.ts`:

- `installInstance({ bootstrap, recipes?, modules })` = assert the schema is current →
  `syncReferenceData` → `bootstrapInstance` → the recipes in order. It returns one report.
- `upgradeInstance({ modules })` = assert the schema is current → `syncReferenceData`. It never runs
  bootstrap or recipes.

The demo instance uses `installInstance` with `showcase` and `demo-users` and then the dummy volume
generator. `npm run prisma:seed` is the dev profile: all four recipes, and a developer login printed
once.

**Affected files (likely):** `src/data/install.ts` (new), `prisma.config.ts`, `prisma/seed.ts`
(reduced to the dev profile), `scripts/dummy/demo.ts`.

**Acceptance Criteria (AC):**

1. Given a fresh database, when `installInstance({ recipes: [] })` runs, then the reference tables
   equal the old `seedInstance()` output **minus** everything D-003 classed recipe or fixture
   (parity helper from T71.3).
2. Given migrations **not** yet applied, then both entry points refuse with "run migrations first"
   and exit non-zero. They never apply migrations themselves; M74 orders that.
3. Given `upgradeInstance()` on an instance with operator edits, then T71.2 AC4–AC6 hold end to end.
4. Given `upgradeInstance()`, then no recipe runs and no user is created or changed (asserted).
5. Given `npm run demo`, then the demo instance builds, and `demo-instance.test.ts` (which walks
   every admin list over a demo) passes.
6. Given each step's failure, then the report names the failing phase, and the process exits
   non-zero.

**Definition of Done (DoD):**

- [ ] ACs by integration tests; `install-seed.test.ts` rewritten against `installInstance`.

**Test notes:** The parity helper compares two databases; never the dev database.

**Risks / edge cases:** "Schema is current" needs a cheap check. Compare the migration folder's
names with `_prisma_migrations` (both directions, `memory/`'s lesson that `migrate status` can miss
applied-but-absent migrations). M73 turns the same check into a gate step.

**Found during T71.6:** `bootstrapInstance` already runs the root organisation and
`syncReferenceData` itself, told the bootstrap inputs, so `installInstance` is the schema check,
then `bootstrapInstance`, then the recipes; a separate sync before it would only write D71.5's
defaults for bootstrap to move. And `upgradeInstance` owes one step this task did not foresee:
**adopting an instance installed before `instance_bootstrap` existed** (every seed install). With
no record, a sync uses D71.5's defaults, so an instance whose operator deleted `EUR` for `IRT` would
get `EUR` back (beside the default, not as it: T71.6's single-default rule). Adoption records the
context the instance actually has (its `site_title`, its `i18n_default_locale`, its default
currency) and its oldest super-admin as the owner, once, before the first sync.

**Found during implementation (T71.10):**

- **The install never provisioned the instance's secrets.** Only the seed's `seedSettings` called
  `provisionInstanceSecrets`; bootstrap did not, so an instance installed without the seed had no
  preview or webhook secret. Both entry points now run a `secrets` phase.
- **`prisma/seed.ts` is not the dev profile.** Importing the install into it pulled the app into
  `tsconfig.seed.json`, which does not carry the Fastify augmentations; `prisma:seed` and Prisma's
  seed hook run `scripts/data-lifecycle/install.ts --profile dev` instead, and `seedInstance()`
  stays only as the legacy the parity checks compare with, until T71.12.
- **`corporate-site` owed the brand settings.** AC1's end-to-end comparison showed the settings
  D-003 gives the recipe (logo, favicon, share image, tagline, contact address, copyright, social
  links) still unset by it; they are set now. The legal identity and the telephone number are left
  to the operator: they are printed on invoices, and a recipe must not invent them.
- **The demo's operator is the install's owner**, generated by bootstrap; the demo installs every
  first-party recipe with `allowDemo`, and adds a public profile to moderate.
- **The stage box** was installed by the seed: its next `data:upgrade` adopts it.

---

### T71.11 — Tests re-homed onto reference data and fixtures `effort:L` · deps: T71.10

**Goal / why:** Stop tests from depending on install content. A test that needs data owns it, as a
fixture or through the reference-data API. Recipe copy can then change without breaking tests.

**Personas:** 🧪 QA · 👨‍💻 DX

**Current state:** 73 test files import `prisma/seed/**`, many dynamically. The heaviest users:
`shipping` (15 imports), `catalog` (10), `roles` (8), `currency` (7). `test/helpers/db.ts` calls
`seedUnitsOfMeasure`, `seedStockReasons`, `seedNumbering`, `seedStockLocations`, `seedOrderWorkflow`
and `seedClaimWorkflow` inside its reset. 19 files assert strings from seeded content.

**Target state:**

- `test/helpers/db.ts` calls `syncReferenceData({ only: [...] })`.
- Tests that relied on **demo** content (shipping rules, catalog products) use named fixtures
  under `test/fixtures/` that state exactly the data the test needs.
- Recipe behaviour is tested only in recipe tests.
- No test imports `prisma/seed`.

**Affected files (likely):** the 73 files; `test/helpers/db.ts`; `test/fixtures/**` (new).

**Sub-tasks:**

- [ ] ST1 `test/helpers/db.ts` and the six reference helpers.
- [ ] ST2 Shipping and catalog fixtures (the 25 heaviest imports).
- [ ] ST3 The remaining files, in batches of about 15, each batch its own commit with its test
      counts.

**Acceptance Criteria (AC):**

1. Given the suite, then `git grep "prisma/seed" -- test` returns nothing.
2. Given each batch commit, then every touched file's test count is equal before and after
   (vitest JSON), as in M69 D69.3.
3. Given a fixture that replaced seed data a test asserted on (for example "the EU ships free"),
   then the fixture carries the same values, and the MR table maps test → fixture.
4. Given a copy change in `corporate-site` (say, the home page title), then no test outside the
   recipe's own test fails (sabotage-verified once).
5. Given the suite's wall time, then it is not worse than before by more than the noise band in
   `docs/performance-budget.md`. Fixtures are smaller than the old full seed, so it should improve.

**Definition of Done (DoD):**

- [ ] ACs verified; per-batch count tables in the MR.

**Test notes:** This task is tests. Use `scripts/test-impacted.ts` per batch, then the full gate.

**Risks / edge cases:** Dynamic imports (`await import("../../prisma/seed/…")`) do not show in a
naive grep of `import … from`. AC1's grep is on the path string, which catches both.

---

### T71.12 — Legacy seed removed; `docs/data-lifecycle.md` `effort:S` · deps: T71.11

**Goal / why:** Delete the monolith so there is one way to put data in, and document that way on
one page.

**Personas:** 👨‍💻 DX · 📊 Product

**Current state:** After T71.11, `prisma/seed/*.ts` only wraps the new code.

**Target state:** `prisma/seed/` is deleted, except `data/geo.json` and `geo-source.ts`, which move
with the reference data that uses them. `scripts/dummy/plan.ts` stops reading the old client-prefixed dummy order number
prefix (M69 T69.4 ST2). `docs/data-lifecycle.md` explains:

- the four layers;
- how to add reference data;
- how to write a recipe, field by field against the schema;
- how an operator applies a file recipe;
- what never happens on upgrade.

**Acceptance Criteria (AC):**

1. Given the tree, then `prisma/seed/` does not exist (except moved data files at their new paths),
   and `tsconfig.seed.json`'s include list is updated or the config removed, with `typecheck`
   green.
2. Given `docs/data-lifecycle.md`, then a developer writes a new recipe with one `contentType` and
   one `menu` from the page alone, and it validates (done once in the MR).
3. Given the dummy generator, then `--clean` removes only `DEMO-DUMMY-` orders.

**Definition of Done (DoD):**

- [ ] Owner reads the page in the MR.

---

## 🔔 Notifications sweep

- Reference sync, bootstrap and recipes run from install and upgrade commands, not from a user
  action. **No user notification.**
- **Ops:** the upgrade that runs sync is reported by M74 T74.7 (`system.upgrade_completed` /
  `system.upgrade_failed`), which includes the sync report's `customised` count. Nothing
  additional here.
- **Recipe applied or removed:** audit and history rows (actor `SYSTEM`, application id); no
  notification. **Recorded decision.**

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-71.1: Forced password change on first login** for bootstrap-created accounts. Hardening
  beyond CWE-1392's minimum. · with M74 or the panel · S
- **IDEA-71.2: `GET/POST /admin/recipes`**: plan and apply from the panel, including an uploaded or
  AI-generated recipe (the owner's AI goal). The engine is already the right shape. · with the
  panel (OD11) · M
- **IDEA-71.3: Recipe export**: turn an instance's content types, menus and settings into a
  recipe. It is the natural input for "clone this site's structure into a new project". · 1.x · M
- **IDEA-71.4: Recipe diff**: plan a newer version of an applied recipe against the instance. · 1.x · M

## Risks & open questions

1. **D71.1–D71.5 need the owner.** D71.2 (converge vs default) and D71.5 (base currency at
   bootstrap) are the two with lasting consequences.
2. **Service handlers may reveal services that need an HTTP request** (T71.8 risk). Each such
   service is fixed where found. That is grievance 1 paying back.
3. **Test re-homing is the long pole** (T71.11, 73 files). It is batched, so it can pause between
   batches without leaving the tree broken.
4. **The ledger hash must be canonical** (T71.2 risk). A wrong hash makes every row read
   `customised`, which is safe (nothing is overwritten) but useless. A test pins the serialisation.
