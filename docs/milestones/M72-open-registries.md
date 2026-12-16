# Milestone M72 — Open Registries & Module-aware Guards (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-09-28).** Epic #1201. No feature code written.
**Programme:** P1 Core Foundation — fourth milestone. Report phase 2.
**Standing rules:** `docs/milestones/lane-contract.md`. **Single lane** (every registry barrel).

---

## Recap

**From:** the codebase's largest asset is also its tightest lock. There are **19 `define*`
registries**: admin nav groups, admin search providers, bulk actions, dashboard widgets, reports,
exporters, importers, preferences, assist actions, notification events, field types, content
filters, sale panels, reminder scanners, sitemap contributors, order effects, claim effects, list
contracts and features. There are also **8 `register*` registries** (payment, shipping, generation,
vision and translation providers; coupon and shipping rules; catalogues). All of them are
validated and fail closed. All of them are filled by **hard-coded imports inside the core**. The
provider registries are filled by **29 side-effect imports** (`import "./providers/index.js"`),
and the capability list is one literal tuple of about 75 strings
(`src/services/authz/capabilities.ts:6`). Locales are a literal (`src/i18n/locales.ts:28`), and
catalogues are two explicit imports (`src/i18n/message-catalog.ts:4-5`). Seven model-keyed
registries (`scoped-tables`, `personal-data`, retention policy and registry, history, export
sections and records) are keyed by model name alone.

**To:** every registry accepts contributions from the **manifest** of an enabled module, is composed
once at boot, then **frozen**, and fails loudly on a duplicate key. Guards iterate what the enabled
modules contribute, so a module cannot ship a model the leakage matrix does not see. Adding a locale
is catalogues plus configuration, with no code change, which makes the product overview's §14.1
true.

**Effort:** L — 10 tasks: 1 S · 8 M · 1 L. About 3–4 weeks.

**Depends on:** M70 (manifests, `contributes`), M71 T71.2 (the pattern: `contributes.referenceData`
is the first slot, and this milestone generalises it). **Blocks:** M73 (T72.7 must land before the
schema split), M76.

---

## Entry criteria

- [ ] Owner approval.
- [ ] M70 merged; M71 T71.2 merged.
- [ ] The fixture module from M70 T70.8 exists; this milestone extends it.

## Exit criteria (the milestone DoD)

1. Every registry in the table below composes kernel + enabled-module contributions and is frozen
   at boot. `docs/extension-points.md` is **generated** from the registries and checked in the gate.
2. `git grep -E '^import "\.{1,2}/' -- src` returns **zero** registration-by-side-effect imports.
3. The fixture module contributes one entry to **every** slot, and the gate is green. Removing its
   `scoped-tables` classification turns the leakage guard red (sabotage-verified).
4. Disabling a module removes its contributions everywhere (nav, search, widgets, reports, events,
   providers). The **contract matrix** from M70 T70.8 AC3 stays green.
5. Adding a third locale needs **zero** edits under `src/`. A test adds `de` from a fixture catalogue
   and configuration.
6. The report's "worker, `notify()` and eight optional features ignore their toggle" gap is closed,
   or each remaining case carries a written reason in `docs/modules.md`.

---

## The registries this milestone opens

| Slot in `contributes`           | Registry (definition file)                                                                                                                                                                                       | Task  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `navGroups`                     | `defineNavGroup` (`src/services/admin-nav/define.ts`)                                                                                                                                                            | T72.2 |
| `adminSearch`                   | `defineAdminSearchProvider` (`src/services/admin-search/define.ts`)                                                                                                                                              | T72.2 |
| `bulkActions`                   | `defineBulkAction` (`src/services/admin-bulk/define.ts`)                                                                                                                                                         | T72.2 |
| `dashboardWidgets`              | `defineDashboardWidget` (`src/services/dashboard/widgets/define.ts`)                                                                                                                                             | T72.2 |
| `reports`                       | `defineReport` (`src/services/reports/define.ts`)                                                                                                                                                                | T72.2 |
| `exporters` / `importers`       | `defineExporter` / `defineImporter` (`src/services/{export,import}/define.ts`)                                                                                                                                   | T72.2 |
| `preferences`                   | `definePreference` (`src/services/account/preferences/define.ts`)                                                                                                                                                | T72.2 |
| `assistActions`                 | `defineAssistAction` (`src/services/assist/define.ts`)                                                                                                                                                           | T72.2 |
| `notificationEvents`            | `defineNotificationEvent` (`src/services/notifications/events/define.ts`)                                                                                                                                        | T72.3 |
| `fieldTypes`                    | `defineFieldType` (`src/services/fields/define.ts`)                                                                                                                                                              | T72.3 |
| `contentFilters`                | `defineFilter` (`src/services/content/filters/define.ts`)                                                                                                                                                        | T72.3 |
| `salePanels`                    | `defineSalePanel` (`src/services/commerce/sale-rules/define.ts`)                                                                                                                                                 | T72.3 |
| `reminderScanners`              | `defineReminderScanner` (`src/services/notifications/reminders/define.ts`)                                                                                                                                       | T72.3 |
| `sitemap`                       | `defineSitemapContributor` (`src/services/seo/sitemap/define.ts`)                                                                                                                                                | T72.3 |
| `orderEffects` / `claimEffects` | `defineOrderEffect` (`src/services/order/workflow/effect-registry.ts`) / `defineClaimEffect` (`src/services/order/claim/claim-effects.ts`)                                                                       | T72.3 |
| `providers.*`                   | `registerPaymentProvider`, `registerShippingProvider`, shipping `registerRule`, coupon `registerRule`, `registerGenerationProvider`, `registerVisionProvider`, `registerTranslationProvider`, `registerProvider` | T72.4 |
| `capabilities`                  | `CAPABILITIES` (`src/services/authz/capabilities.ts`)                                                                                                                                                            | T72.5 |
| `locales` / `messages`          | `KNOWN_LOCALES` / catalogues (`src/i18n/*`)                                                                                                                                                                      | T72.6 |
| `models`                        | `scoped-tables`, `personal-data`, `retention/{policy,registry}`, `history/registry`, `privacy/export-{sections,records}`                                                                                         | T72.7 |
| `referenceData` / `recipes`     | M71                                                                                                                                                                                                              | done  |

`defineListContract` (49 callers) is a **per-route** declaration, not an extension point, and stays
as it is. `defineFeature` was opened in M70 T70.6.

---

## What the wider practice says

- **An extension point is declared, typed, versioned and tested where it is owned.** Backstage names
  them `<plugin>.<point>` and initialises every extending module before the plugin that owns the
  point ([Backstage](https://backstage.io/docs/backend-system/architecture/extension-points)). The
  failure every ecosystem reports is not a conflict at install; it is **silent drift**, where the
  core stops calling what you hooked, unit tests stay green, and the only guard is an integration
  test _at the extension point_ ([Super Good Software on Solidus](https://supergood.software/making-solidus-customizations-more-resilient/)).
  → a contract test per slot (T72.1) and a generated catalogue.
- **Duplicate registrations must fail, never "last writer wins".** Drupal ranks whole-service
  replacement as the least compatible option: when several modules replace one service, which one
  wins depends on container build order and cannot be relied on ([Drupal services](https://www.drupal.org/docs/drupal-apis/services-and-dependency-injection/altering-existing-services-providing-dynamic-services)).
  Vendure silently **discards** a dashboard extension route that collides with a built-in one
  ([vendure#5200](https://github.com/vendurehq/vendure/issues/5200)). That is the failure mode to
  refuse. → T72.1 AC3.
- **Registration by import is registration by accident.** A side-effect import registers whatever
  happens to be imported first. The order is invisible, and a tree-shaker or a lazy import can
  drop it. The Node platforms reviewed all register through an explicit list (Medusa `modules`,
  Vendure `plugins`, Backstage `backend.add`). → T72.4.
- **Locales as data.** Quark kept catalogues per module (`Resources/lang/{locale}/…`) and nothing
  hard-coded (`memory/i18n-qa-admin-program.md`). → T72.6.

## What the Quark precedent actually shows

Quark's **hooks** layer was the clean part (report, Quark table): modules extended the system at
defined points. What went wrong was around it: separate repositories, and a publish-models hack.
This milestone keeps the idea (declared points) and replaces the delivery (a manifest in one
repository, validated at boot). Quark's per-module translation catalogues are the model for
T72.6.

---

## Task dependency order

```
T72.1  contribution protocol + compose/freeze + generated catalogue ── first
  ├── T72.2  back-office registries
  ├── T72.3  domain registries
  ├── T72.4  provider registries (side-effect imports removed)
  ├── T72.5  capabilities
  ├── T72.6  i18n
  └── T72.7  model-keyed registries (M73 waits for this one)
T72.8  pinned counts → kernel counts + membership   (after T72.2–T72.7)
T72.9  toggles honoured by worker, notify() and service-only gates
T72.10 fixture module contributes to every slot      (last)
```

**Effort roll-up:** T72.1 M · T72.2 M · T72.3 M · T72.4 M · T72.5 M · T72.6 M · T72.7 L · T72.8 S ·
T72.9 M · T72.10 M.

---

### T72.1 — The contribution protocol: slots, compose, freeze, and a generated catalogue `effort:M` · deps: M70, M71 T71.2

**Goal / why:** One mechanism for every registry, so opening the nineteenth works the same way as
opening the first, and a reviewer reads one file to know how contributions compose.

**Personas:** 👨‍💻 DX · 🧪 QA · 🌐 API

**Current state:** Each registry has its own barrel that imports its built-ins and validates them.
Their shapes differ: some are maps, some arrays, some keyed by `key`, some by `id`.

**Target state:**

- `src/modules/contributions.ts` defines a typed `Contributions` interface: one optional readonly
  array per slot.
- `composeRegistry(slot, kernelEntries, modules)` validates keys with the registry's own
  `define*`, rejects duplicates **naming both owners**, orders by declaration (kernel first, then
  modules in topological order), and returns a frozen result.
- Every registry's barrel becomes `composeRegistry(...)` over its kernel list.
- `scripts/gen-extension-points.ts` writes `docs/extension-points.md`: slot, owner, entry type, the
  current entries with owners, and the contract test file. `gen:extension-points:check` joins the
  gate's generators group.

**Affected files (likely):** `src/modules/{contributions,compose-registry}.ts` (new),
`scripts/gen-extension-points.ts` (new), `scripts/gate/definition.ts`.

**Acceptance Criteria (AC):**

1. Given a slot with kernel entries and two modules' entries, then the composed registry holds all
   of them, in kernel-then-topological order, and is frozen (mutation throws).
2. Given an entry that fails its registry's own `define*` validation, then boot fails naming the
   module, the slot and the key.
3. Given two owners contributing the same key to one slot (kernel vs module, or module vs module),
   then boot fails naming **both**. There is no override by position (the vendure#5200 failure).
4. Given a disabled module, then its contributions are absent from every composed registry.
5. Given `docs/extension-points.md`, then it lists every slot in the table above with its
   entries' owners, and `gen:extension-points:check` fails when it is stale.
6. Given composition, then it runs once per process at boot. A test counts calls to
   `composeRegistry` per slot across `buildApp()` + `startWorker()`: one per process each.

**Definition of Done (DoD):**

- [ ] ACs by unit tests; one slot (the smallest, `preferences`) migrated to prove the shape.
- [ ] Sabotage: make compose accept duplicates → AC3 red → restore.

**Test notes:** Unit tests with fake slots; the real slots follow in T72.2–T72.7.

**Risks / edge cases:** Registries that are read at **module import time** (a constant built from
the barrel at top level) would read before composition. T72.1 inventories them, and each is
converted to a lazy getter in the task that opens it.

---

### T72.2 — Back-office registries open `effort:M` · deps: T72.1

**Goal / why:** A module brings its own admin nav group, search provider, bulk actions, dashboard
widgets, reports, exporters, importers, preferences and assist actions, and takes them away when
disabled. The kernel stops knowing about commerce screens.

**Personas:** 🌐 API · 📊 Product · 🔒 Security

**Current state:** Each registry's barrel imports built-ins across domains. For example, dashboard
widgets for sales and orders live next to content widgets, and M70 T70.8 AC3 may have found kernel
screens that assume commerce exists.

**Target state:** Built-ins are split by owner: kernel entries stay in the barrels, and module
entries move to their manifests' `contributes`.

**Affected files (likely):** the nine `define.ts` barrels (table above), module manifests.

**Acceptance Criteria (AC):**

1. Given all modules, then each of the nine registries holds exactly today's entries (members
   compared, not counts), and the admin endpoints that list them (nav, search, bulk, widgets,
   reports, export/import, preferences, assist) return byte-identical bodies.
2. Given `QUARKINO_MODULES=content`, then the admin nav, the admin search providers, the dashboard
   widget catalogue and the report list contain **no** commerce or engagement entry (members
   enumerated from the manifests).
3. Given a saved dashboard layout that references a widget of a now-disabled module, then the
   dashboard renders without it and reports it as `unavailable`. It never answers 5xx, and the
   saved layout is not rewritten (the operator's data survives a re-enable).
4. Given a scheduled export (`scheduled_exports`) of a disabled module's exporter, then its run is
   skipped and reported, not failed repeatedly.
5. 🔒 Given a contributed admin search provider, then its results still pass through the same
   capability filter the kernel providers do (a test with a user lacking the provider's capability).

**Definition of Done (DoD):**

- [ ] ACs by integration tests; the M70 T70.8 contract matrix green.

**Test notes:** Reuse each registry's existing tests with explicit module selections.

**Risks / edge cases:** Kernel widgets that aggregate across modules (for example a "today" widget
counting orders and submissions) split into one widget per module. The layout keys are kept stable
via an alias in the widget registry for one release.

---

### T72.3 — Domain registries open `effort:M` · deps: T72.1

**Goal / why:** Open the registries that stored data **references by key**: notification events,
field types, content filters, sale panels, reminder scanners, sitemap contributors, order and claim
effects. These are the ones where disabling a module can leave data pointing at nothing, so they
need a rule.

**Personas:** 🗄️ Data · 🔔 Notifications · 🌐 API · 🔒 Security

**Current state:** Workflows store effect keys (`OrderTransition`), field definitions store field
type keys, notification preferences and templates store event keys, and reminders store scanner
keys. All of these are validated against registries that are complete today because nothing is
ever disabled.

**Target state:** Contributions by manifest, as in T72.2, plus one rule: **a key stored in data
that belongs to a disabled module is kept, never deleted, and reported**. The owning feature path
cannot run anyway (its routes and workers are gone, M70). Reads that meet such a key degrade to
"unavailable" instead of throwing. `syncReferenceData` (M71) reports these keys in its run summary.

**Affected files (likely):** the eight definition files, module manifests,
`src/services/content/field-validation.ts` (unknown-type read path),
`src/services/notifications/events/*`.

**Acceptance Criteria (AC):**

1. Given all modules, then each registry holds exactly today's entries (members compared), and
   `syncNotificationEvents` produces the same catalogue.
2. Given commerce disabled, then the notification event catalogue shown to operators has no
   commerce event, and **stored** preferences for commerce events are untouched (rows compared
   before and after).
3. Given commerce disabled and a content entry whose field uses a commerce-contributed field type
   (if any exists; T72.3 inventories them first), then reading the entry returns the stored value
   with the field marked `unavailable` instead of a 500, and writing that field is refused with a
   clear error.
4. Given the order workflow data referencing an effect key, when commerce is enabled, then boot
   validates every stored effect key against the composed registry. An unknown key **fails boot**
   (as today), because commerce is enabled and the key should exist.
5. 🔔 Given a module-contributed notification event, then it appears in `notify()`'s allowed keys,
   gets locale templates through the same fallback chain, and is subject to user notification
   preferences like any kernel event.

**Definition of Done (DoD):**

- [ ] ACs by integration tests; the inventory of "stored keys per registry" attached to the MR.

**Test notes:** AC2 and AC3 are the "disable and re-enable without losing data" tests.

**Risks / edge cases:** Field types are the riskiest (content data). If no module contributes a
field type today, AC3 is tested with the fixture module only, and the rule is written in
`docs/modules.md` before anyone needs it.

---

### T72.4 — Provider registries by manifest, not by side-effect import `effort:M` · deps: T72.1

**Goal / why:** Replace 29 registrations-by-import with explicit manifest entries, so the set of
payment gateways, carriers, rules and AI providers is visible in one place and depends on nothing
being imported first.

**Personas:** 👨‍💻 DX · 🔒 Security · 🌐 API

**Current state:** 29 side-effect imports, for example `src/services/payments/payment-method.service.ts:15`,
`src/services/coupon/engine.ts:2`, `src/services/shipping/quote.ts:1`, the `providers/index.ts`
files importing `stripe`, `offline` and `zarinpal`, `src/services/automation/providers/index.ts`
importing six providers, and `src/controllers/webhooks/*.controller.ts` importing provider indexes
so that a webhook can find its provider.

**Target state:** `contributes.providers.{payment,shipping,shippingRules,couponRules,generation,vision,translation}`.
The built-ins are listed in the commerce and kernel manifests. The `register*` functions become
internal to composition and are **not exported**, so nobody can register from anywhere else. The 29
imports are deleted.

**Affected files (likely):** the provider index files, the 29 importing files, manifests.

**Acceptance Criteria (AC):**

1. Given the tree, then `git grep -E '^import "\.{1,2}/' -- src` returns nothing, and a unit test
   pins that (a guard, not a one-off grep).
2. Given all modules, then each provider registry holds exactly today's providers, and payment,
   shipping and coupon integration tests pass unchanged.
3. Given a webhook for provider `zarinpal` with commerce enabled, then the controller resolves the
   provider from the composed registry **without** importing the provider index (the import is
   gone, and the test still passes).
4. Given a module contributing a payment provider with the key `stripe`, then boot fails naming both
   owners.
5. Given `register*` functions, then they are not exported from their modules (a type-level test:
   importing one fails `tsc`).
6. 🔒 Given a contributed payment provider, then it must implement the full port, including
   `supportsCurrency` (M62b found that nobody called it). Composition calls a port-conformance check
   per provider at boot.

**Definition of Done (DoD):**

- [ ] ACs; sabotage: re-add one side-effect import → AC1 red → restore.

**Test notes:** Existing provider suites are the regression net.

**Risks / edge cases:** Some tests import a provider index for its side effect. They move to
building the app with the module (or to composing the registry explicitly in the test).

---

### T72.5 — Capabilities: kernel plus module-declared, grants as reference data `effort:M` · deps: T72.1, M71 T71.3

**Goal / why:** A module declares the capabilities it checks, and system roles receive them through
reference data. Neither step needs a migration.

**Personas:** 🔒 Security · 🗄️ Data · 👨‍💻 DX

**Current state:** `CAPABILITIES` is one literal tuple (about 75 entries), and TypeScript derives a
union type from it. System role grants come from `capabilitiesFor()` in
`src/services/authz/system-roles.ts`. Since M71 they are synced as reference data; before M71 they
were also INSERTed by 16 migrations, guarded by `test/unit/migration-conventions.test.ts:145`.

**Target state:** The kernel keeps its tuple. Modules declare `contributes.capabilities` as
`{ key, grantedTo: SystemRoleKey[] }`. The composed set is validated at boot (format, no duplicate
across owners). The capability **type** becomes a branded string checked at registration, with a
generated `.d.ts` union for the first-party set, so first-party code keeps compile-time checking.
`migration-conventions.test.ts` changes its rule to **migrations must not insert capability grants
at all** (grants are reference data since M71).

**Affected files (likely):** `src/services/authz/{capabilities,system-roles}.ts`, a generated
`src/services/authz/capability-keys.generated.ts`, module manifests,
`test/unit/migration-conventions.test.ts`.

**Acceptance Criteria (AC):**

1. Given all modules, then the composed capability set equals today's tuple (members compared), and
   every system role's synced grants equal `capabilitiesFor()` today.
2. Given a module declaring `commerce.refund` granted to `super_admin`, when the instance upgrades,
   then super-admins hold it with no migration written.
3. Given a route guard checking a capability no enabled owner declares, then boot fails naming the
   route and the key (a typo in a guard must never become "nobody can ever pass").
4. Given commerce disabled, then its capabilities are absent from the role editor's catalogue, and
   the stored grants stay in the database (re-enable restores them).
5. Given a **new** migration that inserts into `role_capabilities`, then `migration-conventions.test.ts`
   fails. The existing ones are exempt by name until the M73 squash removes them.
6. 🔒 Given a custom (non-system) role, then sync never adds or removes its grants.

**Definition of Done (DoD):**

- [ ] ACs by unit and integration tests; 🔒 review.

**Test notes:** `system-roles.test.ts` and `roles-as-data.test.ts` are the regression net.

**Risks / edge cases:** Changing the capability type from a literal union to a branded string risks
losing compile-time checks. The generated union for first-party code keeps them, and `typecheck`
proves it.

---

### T72.6 — i18n: locales and catalogues from kernel, modules and configuration `effort:M` · deps: T72.1

**Goal / why:** Make the product overview's promise true: a new language is catalogue files plus
configuration, with no code.

**Personas:** 🌐 API · 👨‍💻 DX · 📊 Product

**Current state:** `KNOWN_LOCALES` is a literal `{ en, fa }` (`src/i18n/locales.ts:28`).
`src/i18n/message-catalog.ts:4-5` imports `enCatalog` and `faCatalog` explicitly. Catalogues live in
`src/i18n/messages/{en,fa}/*`, and an en ⇄ fa parity test exists (M27).

**Target state:** Locale metadata (code, direction, calendar, native name) is a registry fed by the
kernel (`en`, `fa`) plus `contributes.locales` plus an optional `QUARKINO_LOCALES_DIR` of
operator-supplied catalogues. Message catalogues are per owner: kernel messages stay where they
are, and each module's messages move under its tree. The parity test runs **per owner** for every
active locale.

**Affected files (likely):** `src/i18n/{locales,message-catalog,merge-catalog}.ts`,
`src/i18n/messages/**` (split by owner), module manifests, the parity test.

**Acceptance Criteria (AC):**

1. Given all modules and today's locales, then every message resolves exactly as today (the parity
   test plus the pseudo-locale `en-XA` QA net stay green).
2. Given a fixture directory with `de` catalogues for kernel and all modules, and configuration
   naming `de`, then `GET …?locale=de` answers in German, and **no file under `src/` changed**
   (the test builds the app with the fixture directory).
3. Given a `de` catalogue missing one key for the commerce module, then parity fails naming the
   module, the locale and the key, and runtime falls back through the existing chain rather than
   printing a key.
4. Given commerce disabled, then its message keys are not loaded (memory and lookup), and no kernel
   message references a commerce key (asserted).
5. Given a locale directory entry with an invalid code or direction, then boot fails naming it.

**Definition of Done (DoD):**

- [ ] ACs by integration tests; `docs/QUARKINO-CORE-PRODUCT-OVERVIEW.md` §14.1 updated to the true
      procedure (it was corrected to "not yet" in M69 T69.6).

**Test notes:** A `de` fixture catalogue lives in `test/fixtures/locales/de/`.

**Risks / edge cases:** Catalogue splits by owner are mechanical but wide. Do them per module, each
its own commit with the parity test green.

---

### T72.7 — Model-keyed registries keyed by (module, model) `effort:L` · deps: T72.1

**Goal / why:** A module that adds a table must classify it in the same registries every kernel
model is classified in (tenant scoping, personal data, retention, history, export), and the guards
must **see** module models. Otherwise a module can ship a table the leakage matrix never tests.
This is the most important guard in the programme, and the one M73 depends on.

**Personas:** 🔒 Security · 🗄️ Data · 🧪 QA

**Current state:** `src/services/authz/scoped-tables.ts` (with `modelsInSchema` parsing
`prisma/schema.prisma`), `src/services/privacy/{personal-data,export-sections,export-records}.ts`,
`src/services/retention/{policy,registry}.ts` and `src/services/history/registry.ts` are keyed by
model name. `test/integration/organization-leakage-matrix.test.ts` needs a row **factory** per
scoped model (`memory/scoped-model-leakage-matrix.md`). The new-model checklist lists nine files a
new model owes (`memory/new-model-registry-checklist.md`), and "nothing in the authoring path
asks".

**Target state:**

- `contributes.models`: for each model a module owns, its scoping classification, personal-data
  fields, retention policy, history participation and export section.
- Kernel classifications stay in today's files.
- Every guard iterates **kernel + all first-party modules** (not only enabled ones: a disabled
  module's tables still exist and still hold personal data) and compares against the schema's full
  model list, **failing on any model classified nowhere or classified twice**.
- The leakage matrix takes factories from `contributes.testing.rowFactories`, colocated with the
  module's test helpers.

**Affected files (likely):** the seven registry files, the leakage matrix test,
`test/helpers/*factories*`, module manifests, `docs/modules.md` (the new-model section).

**Sub-tasks:**

- [ ] ST1 Registry shapes accept `(owner, model)`; kernel entries tagged `kernel`.
- [ ] ST2 Guards compare the union with `modelsInSchema` (still one file until M73).
- [ ] ST3 Move module-owned classifications into manifests, domain by domain.
- [ ] ST4 The leakage matrix reads factories from contributions.

**Acceptance Criteria (AC):**

1. Given all first-party code, then every model in `prisma/schema.prisma` (215 today) is classified
   exactly once in each registry that must classify it, with the owner recorded.
2. Given a disabled module, then its models are **still** guarded (retention runs over them,
   personal-data export includes them, and the leakage matrix covers them). Disabled means "not
   serving", never "not governed".
3. Given the fixture module with one scoped model, when its `scoped-tables` classification is
   removed, then the guard fails naming the model and the owner (sabotage-verified: remove → red →
   `git checkout --` → green, hash confirmed).
4. Given the fixture module's model without a leakage row factory, then the matrix fails naming it.
5. Given a data-export request for a user with rows in a module table, then the export bundle
   contains that module's section (integration test via the fixture module).
6. Given retention, then a module model's policy is applied by the same sweep, and the dry-run
   reports it under its owner.

**Definition of Done (DoD):**

- [ ] ACs by integration tests; sabotage evidence for AC3 and AC4.
- [ ] `memory/new-model-registry-checklist.md`'s nine files are all reachable from a module's
      `contributes.models`, and `docs/modules.md` says so. The checklist becomes a type.

**Test notes:** The leakage matrix is the slowest suite here. Keep its per-model cost unchanged;
factories are pure functions.

**Risks / edge cases:** Guards iterating **enabled** modules would pass by construction when a module
is disabled. That is a guard green for the wrong reason, the exact class in
`docs/milestones/lane-contract.md`. AC2 exists to forbid it.

---

### T72.8 — Pinned counts become kernel counts plus membership `effort:S` · deps: T72.2–T72.7

**Goal / why:** Tests that pin a registry's length with `toHaveLength(N)` break whenever a module
contributes one entry, and they pass when one entry is swapped for another. Replace both failure
modes with a membership check.

**Personas:** 🧪 QA · 👨‍💻 DX

**Current state:** `toHaveLength(N)` with N ≥ 10 appears on about 60 lines across `test/` and `src/`
(the report counted 74 `toHaveLength` pins over registries; T72.8 produces the exact list).
`memory/m62b-lane-outcome.md` records that a pinned count must record its **members**.

**Target state:** Each registry pin asserts (a) the kernel's members exactly, and (b) that every
first-party module's contributions are present, **by key**. A helper `expectRegistry(registry,
{ kernel, modules })` makes this one line.

**Affected files (likely):** the pinned tests; `test/helpers/registry-expect.ts` (new).

**Acceptance Criteria (AC):**

1. Given the fixture module contributing one entry to a slot, then no pinned test outside the
   fixture's own tests fails.
2. Given one kernel entry replaced by another with the same count, then the pin fails naming both
   keys.
3. Given the tree, then no registry test uses a bare `toHaveLength` on a composed registry (a lint
   rule or a grep-based guard test).

**Definition of Done (DoD):**

- [ ] ACs; the list of converted pins in the MR.

---

### T72.9 — Toggles honoured everywhere: the worker, `notify()`, and the service-only gates `effort:M` · deps: T72.3

**Goal / why:** Close the gap the report measured: feature toggles are honoured by routes, but the
worker, `notify()` and eight optional features gated only inside services ignore them in places.

**Personas:** 🔔 Notifications · ⚙️ DevOps · 🔒 Security

**Current state:** The report (side findings) found that the worker's sweeps run regardless of
toggles, `notify()` sends events of disabled features, and eight optional features are enforced
only in their service layer, not at their routes. It did not list the eight; this task starts by
listing them.

**Target state:**

- Each schedule declares the feature it serves, and the job **returns early** (cheaply, before any
  query) when that feature is off.
- `notify()` drops events whose owning feature is off, and counts them in a metric/log line.
- Each of the eight features is either gated at its route (`featureGated`) or carries a written
  reason in `docs/modules.md` (for example: "gating the route would leak existence differently").

**Affected files (likely):** the schedule definitions, `src/services/notifications/notify.ts`, the
eight features' routes.

**Acceptance Criteria (AC):**

1. Given `checkout` off, when the order-close sweep, reservation release and commerce ops alerts
   fire, then each returns without querying orders (query spy: zero order queries).
2. Given `reviews` off, when a review event would be notified, then no delivery job is enqueued, and
   the drop is logged with the event key.
3. Given each of the eight service-only features off, then its routes answer as disabled (the M23 D3
   contract), or the documented reason is present and a test pins the current behaviour.
4. Given a feature re-enabled, then the next scheduled run does its work (no state lost).

**Definition of Done (DoD):**

- [ ] ACs by integration tests; the list of eight with outcomes in the MR.

**Risks / edge cases:** Some sweeps protect money (reservations hold stock). Turning `checkout` off
while carts hold reservations must not leak stock forever. The reservation release keeps running
while **any** reservation exists, and the task documents that exception.

---

### T72.10 — The fixture module contributes to every slot `effort:M` · deps: T72.1–T72.9

**Goal / why:** The proof, from outside `src/`, that a module can use every extension slot. This
is the test M77 later runs against a real project.

**Personas:** 🧪 QA · 👨‍💻 DX

**Current state:** The fixture module from M70 T70.8 has routes, a worker, a schedule and a feature.

**Target state:** It gains one entry in every slot of the table above, plus a model with every
classification, a capability, a message catalogue in `en` and `fa`, one reference-data definition
and one recipe. `test/contract/extension-slots.test.ts` asserts each is live.

**Affected files (likely):** `test/fixtures/modules/sample/**`, `test/contract/extension-slots.test.ts`
(new).

**Acceptance Criteria (AC):**

1. Given the sample module enabled, then each slot's contract test observes the sample entry **at
   the point of use**: the nav shows it, search returns it, a report runs, a notification is
   delivered, an effect fires on a transition, a provider is selectable, the capability guards a
   route, and its catalogue string resolves in `en` and `fa`.
2. Given the sample module disabled, then every one of those observations is absent, and the
   model-keyed guards still cover its model (T72.7 AC2).
3. Given `docs/extension-points.md`, then every slot links the contract test that proves it.

**Definition of Done (DoD):**

- [ ] ACs; the report's exit criterion for phase 2 met ("a fixture module registers in every kind
      of registry and the gate is green; removing its `scoped-tables` classification turns the
      guard red").

---

## 🔔 Notifications sweep

- T72.3 AC5: module-contributed events join the same notification machinery (templates, locale
  fallback, preferences). No separate path.
- T72.9 AC2: events of a disabled feature are **dropped and logged**, never sent. That is a change
  from today, and it is the correct one (M23 D3: disabled means as if never installed).
- No new user-facing notifications.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-72.1: `GET /admin/extension-points`**, the generated catalogue served to developers of
  project modules, behind the developer tier. · with M77 · S
  **Outcome (2026-09-29, #1199): folded into M74 T74.5.** The endpoint's one question, what this
  instance composed, is T74.5's question ("what is this instance running?"), and T74.5 builds the
  `/admin/system/*` surface and settles its gate. Built now, it would need that gate settled early and
  elsewhere: a composition is fingerprinting detail, and Spring Boot's actuator exposes only `health`
  by default because "Endpoints may contain sensitive information, you should carefully consider when
  to expose them" ([Spring Boot, Endpoints](https://docs.spring.io/spring-boot/reference/actuator/endpoints.html)).
  Until M77 lets a module from outside the core be composed, the live list also differs from
  `docs/extension-points.md` only by the modules switched off. T74.5 now serves
  `GET /admin/system/extension-points` behind the same gate, with an AC of its own.
- **IDEA-72.2: Deprecation metadata per slot** (`since`, `deprecatedIn`, a runtime warning counter),
  per the report's rule 5 (WordPress `apply_filters_deprecated`, Kubernetes deprecation metrics). ·
  with M76 T76.7 · S
  **Outcome (2026-09-29, #1200): closed, already M76 T76.7 (#1243).** T76.7 gives every point
  `stability`, `since`, `deprecatedIn` and `replacement`, and a deprecated point a warning per boot and
  a counter in `/admin/system/info` (its AC2). Doing it here would come first for nothing: `since`
  needs the version scheme M74 introduces, and no slot is deprecated yet, so a counter would have
  nothing to count.
- **IDEA-72.3: A module places a sidebar item in another unit's group** (#1287), a `navItems` slot
  beside `navGroups`, and where the kernel's media item lives, which today sits in content's group.
  Found in T72.2. · unscheduled · S
- **IDEA-72.4: Content's and engagement's surfaces leave the kernel, and their capabilities with
  them** (#1288). Field metadata for the content, form and spec surfaces, field sets, and the content
  translation screens are kernel routes gated on content's and engagement's permissions, so the
  kernel owns `content:*`, `forms:manage` and `specs:manage`. Found in T72.5. · unscheduled · M

## Risks & open questions

1. **T72.7 is the milestone's reason to exist and its biggest risk.** A guard that iterates enabled
   modules only would go green for the wrong reason. AC2 plus the sabotage in AC3 are mandatory,
   not optional polish.
2. **Registries read at import time** (T72.1 risk) may be more numerous than expected. Each becomes a
   lazy getter in the task that opens it; none may be opened by "moving the import earlier".
3. **Field types contributed by modules** (T72.3 AC3) are a data-safety question. If no first-party
   module contributes one, the rule is still written and tested on the fixture, so M77 does not
   discover it in a customer project.
