# Programme P1 — Core Foundation: from a codebase to a product (M69–M78)

**Status:** ✅ **APPROVED by the owner (2026-09-28).** No feature code written. Issues created the
same day, one per task: epics #1159 (M69) to #1268 (M78); #1148 is T70.0 and #1149 is M74's source
issue. The programme ideas IDEA-P1.1–P1.6 are backlog issues. · **built 2026-10-07 (#1269)**: `quarkino doctor`, `docs/data-lifecycle.md`
**Source:** the extension-strategy report
(`docs/research/reports/راهبرد گسترش هسته برای پروژه سفارشی.md`, main = `ef88f165`) and the owner's
reply of 2026-09-28 accepting every proposal except the admin-panel location.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## خلاصه برای مالک

این برنامه مسیر صفر تا صد را در ده milestone می‌چیند: از «پاک کردن ردپای مشتری‌ها» تا «اولین پروژه‌ی
سفارشی روی مدل جدید». شش milestone اول (M69 تا M74) هسته را برای نسخه‌ی 1.0 آماده می‌کنند:

- M69 ردپای مشتری اول و مشتری دوم را پاک می‌کند و یک گارد می‌گذارد که برنگردند.
- M70 قرارداد ماژول را می‌سازد (`defineModule`، `buildApp({ modules })`، روشن/خاموش کردن ماژول در زمان نصب).
- M71 همان seeder عمومی است که خواستی: داده‌ی مرجع برای هر ماژول، bootstrap نصب، و recipeهای
  declarative (شرکتی، فروشگاه، نمایشی، کاربران دمو) که بعداً AI هم می‌تواند تولیدشان کند.
- M72 رجیستری‌ها را برای ماژول‌ها باز می‌کند.
- M73 لایه‌ی داده را قاعده‌مند و ۲۸۷ مایگریشن را با اثبات هم‌ارزی ادغام می‌کند.
- M74 نسخه‌گذاری، نصب و ارتقای سبک GitLab را می‌سازد (#1149).

M75 دروازه‌ی انتشار 1.0.0 است و زمانش را خودت تعیین می‌کنی. M76 تا M78 کارهای بعد از 1.0‌اند:
درزهای دامنه، بسته‌بندی برای پروژه‌های سفارشی، و اولین پروژه‌ی واقعی. **پنل ادمین عمداً بیرون از
این برنامه است** و هیچ کاری در این برنامه جای آن را از پیش تعیین نمی‌کند.

---

## Why a programme, and why now

Nothing is installed anywhere. Every layer can still change without a migration path, without a
compatibility promise and without a customer to break. **That window closes at 1.0.0**, and the
owner has named it: _«الان بهترین موقع هست که تا قبل از شروع کار ادمین پنل همه چی رو درست و اصولی بچینیم»_.

The report measured what stands between the codebase and a product that many projects can be built
on without forking:

| Gap, measured at `ef88f165`                                                                                                                             | Where                                                                                       | Closed by |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------- |
| Client identity in the core: **127 files / 380 hits** outside the historical records (tests 97, `src` 12, seed 7, config and docs 11)                   | `git grep` with the M69 denylist                                                            | M69       |
| `buildApp()` takes no arguments; 61 + 83 hard-coded route registrations; `worker.ts` runs all 23 workers and 18 schedules unconditionally               | `src/app.ts:30`, `src/routes/index.ts`, `src/routes/admin/index.ts`, `src/worker.ts:86-146` | M70       |
| One `seedInstance()` runs ~45 steps that mix reference data, install accounts and demo/client content; 73 test files import seed modules                | `prisma/seed.ts:146`                                                                        | M71       |
| Reference rows are INSERTed **inside migrations** (`role_capabilities` in 16, the root organisation, divisions, units, stock vocabulary…)               | 58 data-bearing `migration.sql` files                                                       | M71 → M73 |
| 19 `define*` registries and 8 `register*` registries, all filled from hard-coded imports; 29 side-effect imports                                        | `src/services/**/define.ts`, `providers/index.ts`                                           | M72       |
| 287 migrations holding 14 functions, 14 triggers, 64 CHECKs, ~37 partial/expression indexes and 3 generated columns that Prisma's schema cannot express | `prisma/migrations/`                                                                        | M73       |
| No release, no version surface, no install or upgrade procedure; `package.json` already says `1.0.0`                                                    | #1149, `package.json`                                                                       | M74       |

---

## Owner decisions this programme is built on (2026-09-28)

All are locked. Each is written into an ADR in the milestone that implements it, with the research
behind it.

| #    | Decision                                                                                                                                                                                                                                                                                                              | ADR                      |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| OD1  | **The first and second clients leave the live tree completely.** Historical records (`docs/milestones`, `docs/mr`, `docs/research`, `tools/project-mcp/knowledge`) stay as history. A future public release is published from a **fresh history**, never from this one.                                               | M69                      |
| OD2  | **Four data layers, four lifecycles:** reference data (every install and every upgrade), bootstrap (once), recipes (optional, never on upgrade), test fixtures (tests only).                                                                                                                                          | D-003 (M71)              |
| OD3  | **Recipes are declarative JSON validated by a published JSON Schema**, composable, with typed inputs, and **no code or SQL steps**. That is what makes the later AI feature a generator of recipes, not of code. Custom projects extend or override recipes; they never edit core seeds.                              | D-003 (M71)              |
| OD4  | **Demo users exist only in a demo recipe**, with generated passwords, and are **refused in production** unless explicitly allowed.                                                                                                                                                                                    | D-003 (M71)              |
| OD5  | **One schema per version.** Every first-party module's tables exist in every install. Modules are **enabled at install time by configuration**; feature toggles (M23) stay as operator choices **inside** enabled modules.                                                                                            | D-002 (M70), D-004 (M73) |
| OD6  | **Squash the migrations before 1.0 with an equivalence proof**, once after the data-layer restructuring and once more at the 1.0 gate. After 1.0, migrations are append-only. The dev, test and perf databases are **recreated** at squash time (owner-approved exception to the "never touch `quarkino_core`" rule). | D-004 (M73)              |
| OD7  | **One version number for the whole product (lockstep)**, SemVer on a declared public surface, GitLab-style install and upgrade with required upgrade stops.                                                                                                                                                           | D-005 (M74)              |
| OD8  | **Prisma 7 for 1.0.** Prisma 8 (GA expected Oct 2026) lacks `$extends`, atomic `increment` and isolation levels in its RC; this code uses `increment`/`decrement` 35 times in 23 files.                                                                                                                               | D-004 (M73)              |
| OD9  | **Every new thing has tests; performance has budgets; nothing inherits Laravel's cost model**: no runtime discovery, no folder scanning at boot, no DI container.                                                                                                                                                     | every milestone          |
| OD10 | **Research, persona review and an ADR before code** for every one-way door.                                                                                                                                                                                                                                           | every milestone          |
| OD11 | **Admin panel: deferred.** Other sessions will work on it. Its location and shape are **not** decided here, and no task presumes either.                                                                                                                                                                              | —                        |

---

## The milestones

| M       | Name                                                     | Effort                        | Blocks 1.0? | Depends on                       |
| ------- | -------------------------------------------------------- | ----------------------------- | ----------- | -------------------------------- |
| **M69** | Clean Slate — client identity out, guard in              | M (7 tasks, ~1.5 wk)          | yes         | —                                |
| **M70** | Module Contract & Composition                            | L (10 tasks, ~3 wk)           | yes         | M69 T69.1                        |
| **M71** | Data Lifecycle — reference data, bootstrap, recipes      | XL (12 tasks, ~4–5 wk)        | yes         | M70                              |
| **M72** | Open Registries & Module-aware Guards                    | L (10 tasks, ~3–4 wk)         | yes         | M70, M71 T71.2                   |
| **M73** | Data-layer Conventions & Migration Squash                | L (8 tasks, ~3 wk)            | yes         | M71, M72 T72.7                   |
| **M74** | Release Engineering — versions, install, upgrade (#1149) | L (11 tasks, ~3–4 wk)         | yes         | M71; T74.1–T74.4 are independent |
| **M75** | The 1.0.0 Release Gate                                   | M (5 tasks, ~1 wk + RC soak)  | **is** 1.0  | M69–M74, owner's go              |
| **M76** | Domain Seams & Extension Points                          | XL (8 tasks, ~5–8 wk, spread) | no (1.x)    | M72                              |
| **M77** | Packaging & Distribution for Custom Projects             | XL (10 tasks, ~4–5 wk)        | no (1.x)    | M76 T76.1, T76.8                 |
| **M78** | The First Custom Project on the New Model                | L (5 tasks, ~2–3 wk)          | no (1.x)    | M77                              |

**Honest total.** M69–M74 are about **16–20 weeks of one lane**. M75 is a week plus a soak. M76–M78
are about 11–16 weeks more. These are estimates; nothing in this repository has built a module
system before, so they carry the report's own caveat.

### Where the programme stands (2026-10-10)

**1.0.0 is released** (`v1.0.0`, `a437f810`): M69 to M75 are done. What follows is the 1.x track,
and its order changed on the day of the release. The owner named the first custom project, which
is an app back end and not a shop, so **M80 — Services for App Back Ends**
([breakdown](M80-services-for-app-back-ends.md)) runs first: the wallet as its own module with a
contract for other modules, sign-in by a code sent to an email or a phone, token sessions, error
keys, and the guide for building a project on the core. M76 (domain seams) follows where a project
needs a seam it names. M77 (packaging) stays deferred until a third custom project is in sight,
and custom projects start as incremental forks (D80.6). M78's question, which project is the
pilot, is answered.

### Critical path and what can run beside it

```
M69 ──► M70 ──► M71 ──► M72 ──► M73 ──► M75 (1.0.0, owner's go)
                  │                ▲
                  └──► M74 ────────┘      M74 T74.1–T74.4 need nothing above and may run at any time
M72 ──► M76 ──► M77 ──► M78                (1.x)
```

- **M70, M71 and M72 must run in one lane, in order.** They edit the files every other lane is
  forbidden to touch (`src/app.ts`, the two route indexes, `src/worker.ts`, the registry barrels,
  `prisma/seed.ts`, `test/helpers/db.ts`). The report says this, and the lane contract agrees.
- **M74 T74.1–T74.4** (the ADR, the release pipeline, image tags, the version surface) touch CI and
  the health route only. They may run beside M70–M72.
- **M73 waits for M72 T72.7**, because the schema split moves the same model declarations the
  model-keyed registries are re-keyed on.

### Why this order, and not the report's phase order

The report ran decisions → module contract → registries → data layer → seams → packaging. Two
changes come from the owner's reply, and the reasons are recorded here.

1. **Clean Slate moves first and becomes its own milestone.** The client names are in the tests that
   every later milestone must keep green. Removing them first means the guard that keeps them out
   is live before any code is moved, so nothing re-imports them by accident during M70–M73.
2. **The data lifecycle moves before the registries (M71 before M72) and becomes its own
   milestone.** Reference data and recipes are _new_ registries. Built after the module contract,
   they are born module-aware and never need re-homing. Built after M72, they would be the
   only registries that M72 did not open.

---

## What "1.0.0" means here

1.0.0 is the **first supported release**. From that tag on, two promises hold:

- **Install and upgrade are supported procedures**, tested in CI on every release: install from
  nothing, and upgrade from the previous release, both through `quarkino install` and
  `quarkino upgrade`.
- **The public surface follows SemVer.** That surface is the HTTP API (`openapi.json` +
  `spec:diff`), environment variables, CLI commands and their exit codes, settings and feature
  keys, and the recipe schema. **The module API is `experimental` until M77** packages it for
  projects outside this repository. That keeps the one surface nobody consumes yet out of the
  promise, and it avoids locking in an API before a real consumer has used it.

**Whether the admin panel ships inside 1.0 is the owner's call** (OD11). M75 runs when the owner
declares the feature set complete. Nothing in M69–M74 depends on the answer.

---

## What the wider practice says (programme level)

Each milestone has its own section. These are the four findings that shape the whole programme.

1. **Platforms that kept upgrades cheap accept change only through declared, typed seams.** Vendure,
   Medusa v2, Backstage and Dynamics 365 after "sealing" all converged there. Microsoft states the
   cost plainly: intrusive customizations are the main obstacle to keeping the cost of continuous
   upgrades near zero ([MS Learn](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/extensibility/intrusive-customizations)).
   → M70, M72, M76.
2. **Forks do not come back.** Only 16 % of 15,306 forks ever synchronised with their upstream
   ([Businge et al. 2022](https://research.chalmers.se/publication/529213/file/529213_Fulltext.pdf)).
   → the programme's premise.
3. **Install and upgrade are one pipeline, run in a fixed order, with stops.** GitLab separates
   regular from post-deployment migrations and enforces required upgrade stops at `x.2`, `x.5`,
   `x.8` and `x.11` so that background migrations finish
   ([GitLab upgrade paths](https://docs.gitlab.com/update/upgrade_paths/),
   [post-deployment migrations](https://docs.gitlab.com/development/database/post_deployment_migrations/)).
   → M74.
4. **Reference data and sample data have different lifecycles, and mixing them is expensive to undo.**
   Odoo tracks every data-file record by external ID and distinguishes records re-applied on update
   from `noupdate` records created once
   ([Odoo data files](https://www.odoo.com/documentation/19.0/developer/reference/backend/data.html)).
   Removing Magento's sample-data modules does **not** remove the sample rows; you reinstall
   ([Magento](https://r-martins.github.io/m1docs/guides/v2.4/install-gde/install/cli/install-cli-sample-data-other.html)).
   → M71.

## What the Quark precedent actually shows (programme level)

From `memory/user-vision-quark-grievances.md` and the read-only study of `~/Projects/quark-mono`:

- **Kept:** the split between `database/seeds` (38 reference seeders) and `database/dummies`
  (29 dummy seeders). Also kept: `ModularTableSeeder`'s rule that a re-seed **overrides a row only
  while no human has edited it** (`updated_by` zero) and neglects it otherwise, with
  `truncate_first` flagged _"really dangerous"_
  (`quark-mono/app/Http/Abstracts/ModularTableSeeder.php`). M71 keeps that rule.
- **Fixed:** client modules inside the core (two legacy-platform clients) → M69's guard. Modules in separate
  repositories (grievance 6) → first-party modules stay in this repository (M70, M77). Operations
  through many artisan commands (grievance 3) → one `quarkino` CLI with a handful of verbs (M74).
  The cart nobody could extend (grievance 8) → the line-kind strategy (M76).
- **Dropped:** DB-per-project behind a hand-run Deployer control plane → versioned images, a fleet
  list and automated upgrades (M74, M78).

---

## Owner actions outside this repository

These are not tasks, because nobody here can do them. The milestones that need them say so.

1. **GitLab 18.9 is outside the security-maintenance window.** Backports go to the current release
   and the two before it, 19.2–19.4 at the time of the report
   ([GitLab maintenance](https://docs.gitlab.com/policy/maintenance/)). An upgrade is needed before
   M74 relies on protected container tags.
2. **The GitLab tier decides two M74 details.** Protected container tags and protected
   environments depend on it. Tell the M74 lane which tier the instance runs.
3. **#535** (a server, DNS and four CI variables for the Quarkino stage box) blocks the stage
   rehearsal in M75 T75.3.
4. **`.claude/` is owner-edited only.** Two tracked files under `.claude/` carry client names, and
   `compact-prep` calls `mcp__<old-server-name>__append_note`. See M69 Q69.1.

---

## Deferred on purpose

| Item                                                             | Why not now                                                                                                                                                   | Where it goes               |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Admin panel location and extension model                         | OD11                                                                                                                                                          | owner, later                |
| `custom_fields jsonb` on core tables                             | No consumer yet. The rule of three says a seam is built for the second consumer, not the first guess. 1:1 extension tables are the sanctioned path meanwhile. | M73 ADR records the trigger |
| Organisation-level feature flags and a shared "standard edition" | Only matters for multi-tenant hosting of small sites.                                                                                                         | Candidate IDEA-P1.3         |
| Process roles (`realtime`, `ai-worker`, `payouts-worker`)        | Needs a heavy module first (chat, AI jobs).                                                                                                                   | Candidate IDEA-P1.4         |
| Postgres RLS on module tables                                    | Needs a load test (spike S7).                                                                                                                                 | Candidate IDEA-P1.5         |
| Prisma 8 "contract spaces"                                       | RC; missing features the code uses.                                                                                                                           | Revisit at M77              |

## Candidate ideas (programme level — pending owner approval, NOT in scope)

- **IDEA-P1.1: `quarkino doctor`.** One command that checks an installed instance (versions,
  secrets, pending migrations, queues draining, schedulers of disabled modules). The preflight in
  M74 is its first half. · after M74 · S
- **IDEA-P1.2: Recipe authoring by AI.** A prompt plus the published recipe schema, with the
  output validated and dry-run planned before apply. This is the owner's stated goal. It becomes a
  small feature once M71 exists. · after M71 · M
- **IDEA-P1.3: Standard edition.** Organisation-scoped feature flags plus an organisation-aware
  worker, so many small sites share one deployment. · 1.x · L
- **IDEA-P1.4: Process roles** for heavy modules, via `startWorker({ roles })`. · with the first
  heavy module · M
- **IDEA-P1.5: RLS as defence in depth** on module tables, after spike S7. · 1.x · M
- **IDEA-P1.6: SBOM and image signing** for every release (CycloneDX + cosign). · M75 or 1.1 · S

## Risks (programme level)

1. **Scope is long, and the tail is where programmes die.** Mitigation: every milestone is
   independently valuable. Stopping after M72 still leaves a modular monolith. Stopping after M74
   leaves a releasable product. The report's "incremental fork" fallback exists if packaging
   (M77) never pays for itself.
2. **Churn in files every lane needs.** M70–M72 serialise. No parallel lane touches those files
   while they are open.
3. **Measurement drift.** Several ACs pin counts (routes, workers, models, registries). The repo's
   own rule applies: cross-check a count against an invariant the system already enforces, and
   pin the _members_, never only the number (`memory/measurement-cross-check.md`).
4. **The client denylist is itself a list of client names.** It is fine in a private repository. At
   a public release it moves to a CI variable or is deleted. That is recorded in M69 and is part of
   the fresh-history plan (OD1).
