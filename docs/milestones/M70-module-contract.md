# Milestone M70 — Module Contract & Composition (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-09-28).** Epic #1171. No feature code written.
**Programme:** P1 Core Foundation — second milestone. Report phase 1.
**Standing rules:** `docs/milestones/lane-contract.md`. **Single lane**: this milestone edits
`src/app.ts`, both route indexes and `src/worker.ts`.

---

## Recap

**From:** the core is one composition, fixed at compile time. `buildApp()` takes no arguments
(`src/app.ts:30`). It registers 61 route groups from `src/routes/index.ts` and 83 from
`src/routes/admin/index.ts`, and it starts two SEO flushers unconditionally (`src/app.ts:174-179`).
`src/worker.ts` is a script that runs itself: `main()` starts all 23 workers and installs all 18
schedules with no condition (`src/worker.ts:86-146`). "Turning off" commerce today means 32
runtime feature flags answering 404 per request. The routes, workers and schedules stay registered
and running.

**To:** a **module** is a declared unit with an id, dependencies, features, routes, workers,
schedules and lifecycle hooks. `buildApp({ modules })` and `startWorker({ modules })` compose the
app from manifests. **Which modules an instance has is decided at install time** by
`QUARKINO_MODULES`. A disabled module registers nothing and runs nothing. Its tables still exist
(OD5). With every module enabled, the app is **behaviourally identical** to today, and 560 test
files that call `buildApp()` do not change.

**Effort:** L — 10 tasks: 4 S · 5 M · 1 L. About 3 weeks.

**Depends on:** M69 T69.1 (the guard is live before code moves). **Blocks:** M71, M72.

---

## Entry criteria

- [ ] Owner approval of this breakdown and of D70.1 (the module map).
- [ ] M69 T69.1 merged.
- [ ] No other lane open on `src/app.ts`, `src/routes/**/index.ts` or `src/worker.ts`.

## Exit criteria (the milestone DoD)

1. With all modules enabled, the regenerated `docs/endpoints/openapi.json` is **semantically
   identical** to `main`'s: `spec:diff` reports no change, and a sorted-keys JSON comparison is
   byte-equal. `INVENTORY.md` lists the same rows.
2. The #1148 guard (T70.0) passes, and the pinned `(route, external)` pair count did not rise.
3. `QUARKINO_MODULES=content` boots an app with **no commerce or engagement route in `app.swagger()`**
   and a worker that starts **no** commerce or engagement worker. Both are asserted by tests.
4. A fixture module in the test tree adds a route, a worker and a schedule without editing one
   file under `src/`.
5. Full gate green. `buildApp()` with no arguments still means "every first-party module", and a
   test proves a developer's `.env` cannot silently narrow it in the suite.

---

## D70.1 — the module map (for approval)

**Kernel** is not a module. It cannot be disabled, and every module may depend on it. It is what
`core.features.ts` and `platform.features.ts` already call core and platform.

| Id           | Owns (logically; files move later)                                                                                                                                                                                                                 | Depends on                               | Features today                                                                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _(kernel)_   | identity & auth, users, organisations & authz, settings, i18n, media, notifications & channels, audit, fields, privacy / retention / history, reference (countries), reports, import/export, admin nav / search / bulk / views / dashboard, health | —                                        | `auth` `content`\* `media` `users` `settings` `notifications` · `two_factor` `admin_search` `saved_views` `bulk_actions` `dashboard_widgets` `scheduled_exports` `sms_notifications` `web_push_notifications` |
| `content`    | content engine, layouts, relations, taxonomy, menus, search, specs, albums, SEO (sitemap, redirects, short links), content automation, image description, engagement signals                                                                       | kernel                                   | `search` `menus` `specs` `content_automation` `image_description` `albums`                                                                                                                                    |
| `commerce`   | catalog, cart, checkout, orders & claims, payments, invoices, shipping, tax, currency, coupons, wallet, inventory, membership, downloads                                                                                                           | `content` (a product is a content entry) | `catalog` `cart` `shipping` `checkout` `coupons` `wallet`                                                                                                                                                     |
| `engagement` | forms & submissions, newsletter, cases, reviews, comments, public profiles (UGC)                                                                                                                                                                   | `content`                                | `forms` `newsletter` `cases` `reviews` `comments` `public_profiles`                                                                                                                                           |

\* The `content` **feature** key is core today (`core.features.ts`). It stays a kernel feature
(entries are the kernel's data model). The `content` **module** owns the engine's routes and jobs.
T70.1 records this naming collision explicitly so nobody "fixes" it by accident.

**Why coarse modules.** Three modules match how a buyer describes an instance ("a site", "a shop",
"a community") and the feature files that already exist. A finer cut (say, `coupons` as a module)
would give operators nothing the M23 toggles do not already give, and it would multiply the
combinations M74's install tests must cover. Splitting a module later is additive. Merging two
later breaks every project that named one.

**The exact route, worker and schedule assignment is produced by T70.2** as a generated table in
`docs/modules.md` and reviewed in that MR. The table above is the principle, not the inventory.

## D70.2 — install-time binding through one environment variable

`QUARKINO_MODULES` is a comma-separated list of module ids. Unset means every first-party module.
It is validated by the env schema: an unknown id or a missing dependency **refuses to boot** with a
message naming the id and the fix. Dependencies are never added silently. Changing the set is an
operator act: edit the variable, restart the API and the worker, and run `quarkino upgrade`
(M74). The upgrade syncs the newly enabled module's reference data (M71).

Configuration in the environment is the Twelve-Factor rule ([12factor.net/config](https://12factor.net/config)),
and it is the one channel that the compose bundle, CI and a Kubernetes manifest all share. A config
file was considered and rejected **for 1.0**: a Tier A install has no repository to keep one in.
Project repositories (M77) pass modules in code instead: `buildApp({ modules: [...] })`.

---

## What the wider practice says

- **Declared units composed at startup, then frozen.** Backstage guarantees that every module
  extending a plugin is fully initialised before the plugin itself, so the owner of an extension
  point sees a complete, frozen view
  ([Backstage extension points](https://backstage.io/docs/backend-system/architecture/extension-points)).
  Vendure plugins declare a `compatibility` range that is checked **at bootstrap**
  ([Vendure plugin metadata](https://docs.vendure.io/reference/typescript-api/plugin/vendure-plugin-metadata/)).
  Medusa composes modules from `defineConfig({ modules })`. → `defineModule` is validated and frozen
  before the first route is registered.
- **Fastify already has the isolation unit: the encapsulation context.** A child context's hooks
  and decorators are invisible to siblings, and _"fastify-plugin breaks encapsulation only for the
  plugin it wraps"_ ([Fastify encapsulation](https://fastify.dev/docs/latest/Reference/Encapsulation/)).
  → each module's routes register in their own context, exactly as route groups do today. No new
  mechanism.
- **Binding time is a design decision, not an implementation detail.** Svahnberg's taxonomy
  separates compile-, link-, install-, startup- and runtime binding. The later the binding, the
  higher the runtime cost and the test-combination cost (report, governance section). → modules at
  install time, toggles at runtime, each for what it is good at.
- **The argument against, stated honestly.** Composition is not isolation. Shopify built Packwerk
  because folder conventions alone did not keep a modular monolith's boundaries
  ([Shopify Engineering](https://shopify.engineering/shopify-monolith)). M70 gives **composition**.
  M76 gives **enforcement** (dependency-cruiser in the gate). Until then a module can still import
  another module's internals, and the docs say so.
- **Against a DI container.** NestJS offers no production override for a provider of an imported
  module ([nest#13494](https://github.com/nestjs/nest/issues/13494)), and container-built graphs
  are the Laravel cost model the owner has ruled out (OD9). Manifests here are plain objects and
  plain imports.

## What the Quark precedent actually shows

Quark kept modules in **separate repositories** (57 of them), and the owner later merged them back
into one because it was a disaster (grievance 6). Models were "published" into the app with an
artisan command, which the study calls a hack. **The lesson taken:** modules are a **composition
unit inside one repository**, not a distribution unit. Distribution comes later (M77) and is built
from the same source. Quark's hooks layer was clean and is the idea M72 and M76 keep.

---

## Task dependency order

```
T70.0  boot cost counted (#1148) ── first: the net under every later task
T70.1  ADR D-002 + spike S3 ── decides the manifest shape with evidence
T70.2  defineModule + registry + generated module table
T70.3  QUARKINO_MODULES, validated          (after T70.2)
T70.4  buildApp({ modules }) — routes + lifecycle     (after T70.2, T70.3)
T70.5  startWorker({ modules }) — workers + schedules (after T70.2, T70.3)
T70.6  features owned by modules            (after T70.2)
T70.7  proof move: newsletter → src/modules/engagement/newsletter/   (after T70.4, T70.5)
T70.8  fixture module + disabled-module contract tests               (after T70.4–T70.6)
T70.9  docs/modules.md — the one page       (last)
```

**Effort roll-up:** T70.0 M · T70.1 M · T70.2 M · T70.3 S · T70.4 L · T70.5 M · T70.6 S · T70.7 S ·
T70.8 M · T70.9 S.

---

### T70.0 — Boot cost is counted before composition changes `effort:M` · deps: none

**Goal / why:** This milestone rewrites how the app is assembled, and the last change to app
assembly (#1133) doubled `buildApp()` time on a green gate. Land the counted guard **first**.
This task **is** #1148 and closes it. Its ACs are that issue's ACs, plus one for modules.

**Personas:** 🧪 QA · ⚙️ DevOps · 🌐 API

**Current state:** No test fails when app construction gets slower. `buildNarrowedSerializer`
(`src/lib/schema/serializer-externals.ts`) brought the pair count from 18,216 to about 49, and
nothing pins it.

**Target state:** A test builds the app once and asserts the total `(route, external schema)` pairs
handed to serializer compilation against a pin that records its **members** (route → externals),
with the date. It also pins the **number of routes registered per module**, so a module that
starts registering twice (a real risk in T70.4) fails loudly.

**Affected files (likely):** `test/contract/boot-cost.test.ts` (new),
`src/lib/schema/serializer-externals.ts` (an optional counting hook, test-only),
`docs/performance-budget.md`.

**Sub-tasks:**

- [ ] ST1 Count pairs through a counting wrapper around `buildNarrowedSerializer`, enabled only in
      the test.
- [ ] ST2 Pin members and total; failure message names the count, the pin and the usual cause.
- [ ] ST3 Route count per module (per route prefix until T70.2 exists, per module after).

**Acceptance Criteria (AC):** (1–5 are #1148's, verbatim)

1. Given the app as it is on `main`, when the guard runs, then it passes and records the pair count.
2. Given `buildSerializer` is removed from the Fastify options, when the guard runs, then it fails
   and the message names the observed count against the pin.
3. Given a shared schema is added to `SHARED_SCHEMAS` and referenced by no route, when the guard
   runs, then it still passes — a registry that cries wolf on the legitimate case is one that gets
   its pin raised without being read.
4. Given a route gains a `$ref` to an existing component, when the guard runs, then it passes, and
   the pin is not within one route's share of failing.
5. The guard runs inside the ordinary suite; it needs no separate command and no timing.
6. Given a route plugin registered twice by mistake, when the guard runs, then it fails and names
   the duplicated prefix. Fastify's own duplicate-route error does not fire for two different
   prefixes, which is why this is asserted separately.
7. Given the guard runs, then it adds under 3 s to the suite (it builds one app).

**Definition of Done (DoD):**

- [ ] #1148's DoD, including sabotage after committing (remove `buildSerializer` → red → restore,
      hash confirmed).
- [ ] `docs/performance-budget.md` links the guard.

**Test notes:** Contract test; no timing assertions (#1148 is explicit: counted, never timed).

**Risks / edge cases:** Pinning members makes legitimate changes touch the pin file. That is the
point, and the message tells the author exactly which line to change.

---

### T70.1 — ADR D-002: the extension model, the module map, and spike S3 `effort:M` · deps: none

**Goal / why:** Record the one-way doors before code: what a module is, what the kernel is, how
modules are selected, what is public and what is internal, and the override ladder. Prove the
manifest shape on a throwaway branch (spike S3) before the real tasks depend on it.

**Personas:** 👨‍💻 DX · 📊 Product · 🔒 Security · 🌐 API

**Current state:** `docs/decisions/` holds one ADR (`D-001-sparse-fieldsets.md`). The extension
model exists only in the research report.

**Target state:** `docs/decisions/D-002-extension-model.md` records:

- D70.1 and D70.2;
- the **customisation ladder** (data → existing seam → new core seam → project module);
- the **override ladder** (event → filter → strategy → decoration → interception → replacement,
  and patching internals is forbidden), with the rungs allowed per layer;
- the **public/internal boundary** (the module API is `experimental` until M77);
- the kernel ↔ module rules (kernel never imports a module after M76; a module never ALTERs a
  kernel table);
- the evidence, with citations.

The spike S3 result is attached: one leaf domain composed through a manifest on a branch, the
`openapi.json` comparison, and the measured boot cost.

**Affected files (likely):** `docs/decisions/D-002-extension-model.md` (new); the spike branch is
not merged.

**Sub-tasks:**

- [x] ST1 Spike S3 on a throwaway branch: `newsletter` via a hand-written manifest
      (`spike/s3-newsletter-manifest`, not merged; results in D-002).
- [x] ST2 ADR written in the D-001 format; owner reads it in the MR.

**Acceptance Criteria (AC):**

1. Given the ADR, then it states each rule as testable (for example "a module never imports
   another module's `internal/`" is enforced in M76, and the ADR names the task).
2. Given spike S3, then its report shows the regenerated `openapi.json` compared with sorted keys,
   and the #1148 pair count with and without the manifest path.
3. Given the ADR, then it lists what is **not** decided here (admin panel, OD11; packaging, M77)
   so no later task reads a decision into its silence.
4. Given the ADR, then every external claim carries a link, and every inference is marked as one.

**Definition of Done (DoD):**

- [ ] Owner approval of D-002 recorded in the ADR's status line.

**Test notes:** Documentation plus a discarded spike; the spike's numbers go in the ADR.

**Risks / edge cases:** The ADR could grow into a second copy of the report. Keep it to decisions
and their reasons; link the report for the survey.

---

### T70.2 — `defineModule`, the module registry, and the generated module table `effort:M` · deps: T70.1

**Goal / why:** Give modules a typed, validated, frozen manifest, reusing the feature registry's
guards instead of writing new ones.

**Personas:** 👨‍💻 DX · 🌐 API · 🧪 QA

**Current state:** `defineFeature` (`src/services/features/define.ts`) validates key shape, label,
capability and core-default. `src/services/features/registry.ts:25-61` rejects duplicate keys,
unknown `dependsOn` and cycles at load time. There is no `src/modules/`.

**Target state:**

- `src/modules/define.ts` exports `defineModule(def): ModuleDefinition` with `id` (snake_case),
  `label`, `description`, `dependsOn: ModuleId[]`, `features: FeatureDefinition[]`,
  `routes: { scope: "public" | "me" | "admin"; plugin; prefix; feature?: string }[]`,
  `workers: { queue; start }[]`, `schedules: { key; install; remove }[]`,
  `lifecycle?: { onReady?(app); onClose?() }`, and `contributes: {}`. `contributes` is empty here;
  M71 adds `referenceData` and `recipes`, M72 the registries.
- `src/modules/registry.ts` validates the set with the same three guards, generalised from the
  feature registry (duplicate id, unknown dependency, cycle), plus: a feature key owned by two
  modules, a route plugin claimed twice, and a queue claimed twice.
- `src/modules/index.ts` exports `KERNEL` and `FIRST_PARTY_MODULES`.
- `npm run gen:modules` writes the module table into `docs/modules.md`, and `gen:modules:check`
  joins the generators group of the gate.

**Affected files (likely):** `src/modules/{define,registry,index}.ts` (new),
`src/modules/{content,commerce,engagement}/module.ts` (new, lists only; files do not move),
`src/services/features/registry.ts` (guards extracted to a shared helper), `scripts/gen-modules.ts`
(new), `scripts/gate/definition.ts`.

**Sub-tasks:**

- [ ] ST1 Types and `defineModule` validation.
- [ ] ST2 Registry guards shared with features (one implementation, two callers).
- [ ] ST3 The three module manifests, filled from today's `routes/index.ts`, `admin/index.ts`,
      `worker.ts` and the feature files (still referenced from there until T70.4/T70.5).
- [ ] ST4 The generator and its `--check`.

**Acceptance Criteria (AC):**

1. Given two modules with the same id, when the registry loads, then it throws naming both.
2. Given a module whose `dependsOn` names an unknown id, then it throws naming the module and the
   id. Given a cycle, then it throws with the path (`a → b → a`), the same message shape as
   `features/registry.ts`.
3. Given a feature key present in two modules' `features`, or a route plugin, or a queue name, then
   it throws naming both owners. (Written first as "a route prefix". A prefix is shared
   legitimately today — `/me` by the kernel, commerce and engagement, `/content` by content and
   engagement, `/webhooks` by the kernel and commerce — so the registry refuses one **plugin** in
   two groups, which is the same routes registered twice. Changed in T70.2.)
4. Given the three manifests plus kernel, then **every** route group in `routes/index.ts` (61) and
   `admin/index.ts` (83), every worker (23), every schedule (18) and every feature (32) is owned
   **exactly once**. The test enumerates the members, not only the counts (cross-checked against
   the lists in those files).
5. Given the manifests, then `docs/modules.md` is regenerated, and `gen:modules:check` fails if it
   is stale.
6. Given a frozen registry, then mutating a manifest after load throws (`Object.freeze`, asserted).

**Definition of Done (DoD):**

- [ ] ACs by unit tests; the generated table reviewed in the MR (it **is** D70.1's inventory).
- [ ] Sabotage: drop one worker from a manifest → AC4 red → restore.

**Test notes:** Unit tests for the registry; one test compares manifest ownership with the three
source lists by parsing them, so a route added to `routes/index.ts` without an owner fails until
T70.4 removes those lists.

**Risks / edge cases:** Some route groups are shared by two features (`checkout` wraps
`myOrderRoutes` and `myClaimRoutes`). Ownership is by **module**; the per-route `feature` field
keeps the M23 gate. Admin routes for a module's data belong to that module, not to the kernel.

---

### T70.3 — Module selection: `QUARKINO_MODULES`, validated at boot `effort:S` · deps: T70.2

**Goal / why:** One validated switch that decides what an instance is, read identically by the API
and the worker, and impossible to leak into the test suite by accident.

**Personas:** ⚙️ DevOps · 🔒 Security · 🧪 QA

**Current state:** No such setting. `vitest.config.ts` loads `.env` (`import "dotenv/config"`), so
any variable in a developer's `.env` reaches every test.

**Target state:** `src/config/env.schema.ts` gains `QUARKINO_MODULES` (optional string). A pure
`resolveModuleSelection(raw)` returns the enabled set or throws with a fix-it message. The test
setup removes the variable, so `buildApp()` in tests is always "all modules" unless a test passes a
set explicitly.

**Affected files (likely):** `src/config/env.schema.ts`, `src/modules/selection.ts` (new),
`test/setup/*.ts`, `.env.example`.

**Acceptance Criteria (AC):**

1. Given the variable unset, then the selection is every first-party module.
2. Given `content,commerce`, then the selection is exactly those two (kernel implicit).
3. Given `commerce` alone, then boot fails with: `commerce requires content — set
QUARKINO_MODULES=content,commerce`. Dependencies are **never** added silently.
4. Given `content,shop`, then boot fails listing the known ids.
5. Given whitespace, duplicates or letter-case variants (`" Content , content "`), then they
   normalise to one lower-case id, and the result is identical to `content`.
6. Given a developer `.env` with `QUARKINO_MODULES=content`, when the test suite starts, then a
   setup assertion proves the variable is absent inside tests (test for the setup itself).
7. Given the API and the worker, then both call the same `resolveModuleSelection` and both log
   `modules=[…]` at boot (asserted on the logger).

**Definition of Done (DoD):**

- [ ] Unit tests for the resolver; setup test; `.env.example` documents the variable and the
      restart + `quarkino upgrade` rule.

**Test notes:** Pure unit tests; one integration test boots with an explicit set.

**Risks / edge cases:** An API and a worker started with **different** sets would enqueue jobs no
worker consumes. M74's preflight compares them (T74.6). Here the log line makes it visible.

---

### T70.4 — `buildApp({ modules })`: routes and app lifecycle composed from manifests `effort:L` · deps: T70.2, T70.3

**Goal / why:** Make the app's composition data. The kernel registers its plugins and routes; each
enabled module registers its route groups in its own encapsulation context and runs its lifecycle
hooks. Remove the hard-coded lists.

**Personas:** 🌐 API · 👨‍💻 DX · 🧪 QA · 🔒 Security

**Current state:** `src/app.ts:30` `buildApp()`: plugins, then `app.register(registerRoutes)`
(`src/routes/index.ts`, which itself registers `src/routes/admin/index.ts`), then
`startRedirectHitFlusher()` and `startShortLinkClickFlusher()` (SEO, i.e. `content`,
`src/app.ts:174-179`) with their `onClose`. `featureGated(feature, routes)` (`src/plugins/require-feature.ts`) wraps optional
features. `scripts/gen-endpoint-inventory.ts:147` writes `app.swagger()` in **registration order**.

**Target state:** `buildApp(options: { modules?: ModuleSelection } = {})`. The default is the env
selection, which is "all" in tests. The kernel's route list moves out of `routes/index.ts` into the
kernel manifest. Module manifests carry their groups, with `feature` still wrapping through
`featureGated`. `lifecycle.onReady` and `onClose` replace the two flusher lines (content module).
The inventory generator **sorts paths** before writing, so module order can never reorder the spec
again. `routes/index.ts` and `admin/index.ts` shrink to the composition loop, or are deleted.

**Affected files (likely):** `src/app.ts`, `src/routes/index.ts`, `src/routes/admin/index.ts`,
`src/modules/*/module.ts`, `src/modules/compose.ts` (new), `scripts/gen-endpoint-inventory.ts`,
`scripts/gen-bundles.ts`, `docs/endpoints/openapi.json` (regenerated once).

**Sub-tasks:**

- [x] ST1 `composeRoutes(app, selection)`: kernel groups, then modules in topological order.
- [x] ST2 Move public and `/me` groups (61), then admin groups (83), in two commits, each with the
      spec comparison.
- [x] ST3 Module lifecycle hooks; the SEO flushers move into `content`.
- [x] ST4 Generators and scripts call `buildApp({ modules: "all" })` explicitly, so a set in `.env`
      can never shrink `openapi.json`.
- [x] ST5 Path sorting in the inventory writer. **Already true** (found by spike S3, T70.1):
      `scripts/endpoint-inventory/lib.ts` writes the spec with every key sorted, recursively, so a
      moved group changes no byte of `openapi.json`.

**Acceptance Criteria (AC):**

1. Given all modules, when the inventory is regenerated, then `spec:diff` reports **no** change,
   and `openapi.json` is byte-equal to `main`'s (the writer sorts every key, so there is no
   ordering diff either — spike S3).
2. Given `modules: ["content"]`, then `app.swagger()` contains **no** path from a commerce or
   engagement group (members enumerated from the manifests), and every kernel and content path is
   present.
3. Given a disabled module's path (for example `GET /cart`), then the response is **identical to
   an unknown path's** (same status, headers and body shape from the not-found handler). A test
   compares both responses field by field. A disabled module is indistinguishable from one that
   was never installed, as M23 D3 already requires for features.
4. Given `modules: ["content"]`, when the app closes, then the content flushers stop (the existing
   `onClose` behaviour, now owned by the module), and with content disabled they never start.
5. Given the #1148 guard, then the pair count and the per-module route counts equal the pins.
6. Given `buildApp()` with no argument in the suite, then the full gate passes with no test file
   edited for this reason (the 560 `buildApp()` callers are untouched; grep shows no edit).
7. Given `.env` sets `QUARKINO_MODULES=content`, when `npm run gen:inventory` runs, then
   `openapi.json` still contains every module's paths (generators pin "all").
8. 🔒 Given a disabled module, then none of its `onRequest` hooks, decorators or rate-limit tiers
   are registered (asserted via `app.printPlugins()` / `hasRoute`), so a disabled module adds no
   attack surface.
9. Given plugin registration order (validation → env → security → cors → rate-limit → abuse gate →
   multipart → auth → locale → websocket → swagger → error handler → impersonation denylist →
   storefront → response probe), then it is unchanged; modules register strictly after it.
10. 🔒 Given any route whose URL starts with `/admin/`, then it is declared inside the kernel's
    `/admin` context: the context it was declared in carries the step-up guard as a `preHandler`,
    asserted for every such route from the declaring context itself. Added by T70.1: spike S3
    composed the newsletter's admin group beside that context instead, and `openapi.json`, the
    #1148 pair count and the per-prefix route counts were all unchanged while two routes lost the
    wall (D-002, decision 6). Only a check on where a route was declared can see it.

**Definition of Done (DoD):**

- [ ] ACs verified; the gate green after each of the two ST2 commits, not only at the end.
- [ ] Sabotage: register one admin group twice → T70.0 red → restore.
- [ ] 🔒 AC8 evidence in the MR.

**Test notes:** Integration tests build apps with explicit selections (`content` only, `content,
commerce`, all). The byte-equal spec comparison is a script run in the MR, and AC2 is a test.

**Risks / edge cases:** Some admin groups mix module data (the dashboard reads commerce and
content). Such groups belong to the **kernel**, and their commerce-dependent widgets become M72
registry contributions. Until then they must not 500 when commerce is off. That is AC3 of T70.8.

---

### T70.5 — `startWorker({ modules })`: workers, queues and schedules from manifests `effort:M` · deps: T70.2, T70.3

**Goal / why:** Stop running what an instance does not have. Today a site with no shop still sweeps
reservations, refreshes exchange rates, closes orders and renders invoices every hour.

**Personas:** ⚙️ DevOps · 🗄️ Data · 🧪 QA

**Current state:** `src/worker.ts` `main()` runs itself on import, starts 23 workers, installs 18
schedules with `void schedule…()`, and closes all workers on SIGINT/SIGTERM.
`src/lib/queue/queue-names.ts` is one flat `QueueName` object of 23 names. BullMQ job schedulers
**persist in Redis**, so a schedule installed once keeps producing jobs after its worker is gone.

**Target state:** `src/worker/start.ts` exports `startWorker({ modules })`, returning a handle with
`close()`. `src/worker.ts` becomes a ten-line `main`. Each worker and schedule is owned by a
manifest (D70.1). On start, the worker **removes** the job schedulers of every **disabled** module,
so none keep enqueuing. Queue names stay one exported object (their string values are unchanged,
since they are Redis keys), each annotated with its owner.

**Affected files (likely):** `src/worker.ts`, `src/worker/start.ts` (new), `src/modules/*/module.ts`,
`src/lib/queue/queue-names.ts` (comments and ownership only), each `schedule*` helper (gains a
`remove` counterpart).

**Sub-tasks:**

- [x] ST1 Extract `startWorker`; `main` becomes a caller.
- [x] ST2 Every `schedule*` gets a matching `unschedule*` (BullMQ `removeJobScheduler`).
      **Delivered as one `unscheduleJob(queue, key)`**: the manifest already names both halves of
      a scheduler's identity, and `module-manifests.test.ts` holds each entry to the key and queue
      its `install` really writes, so eighteen near-identical functions would add nothing.
- [x] ST3 Ownership of the 23 workers and 18 schedules moved into manifests.

**Acceptance Criteria (AC):**

1. Given all modules, then `startWorker` starts exactly the 23 workers and installs exactly the 18
   schedules started today (members compared by name, not by count).
2. Given `modules: ["content"]`, then no commerce or engagement worker starts, **and** the
   schedulers owned by commerce and engagement are removed from Redis (asserted against the
   Redis double: present before, absent after).
3. Given a restart with commerce re-enabled, then its schedulers are re-installed (idempotent
   upsert, as today).
4. Given `SIGTERM`, then every started worker closes, and none that was not started is touched.
5. Given `import "./worker.js"` in a test, then nothing starts: the side effect is only in `main`,
   and a test imports the module to prove it.
6. Given queue names, then every Redis key string is byte-identical to today (a unit test pins the
   23 values), so no in-flight job is orphaned by the refactor.

**Definition of Done (DoD):**

- [ ] ACs by integration tests against the Redis double.
- [ ] `docs/modules.md` lists each module's workers and schedules (generated).

**Test notes:** The Redis double (`test/helpers/redis-double.ts`) already backs queue tests; extend
it with job-scheduler listing if it lacks it.

**Risks / edge cases:** `notification-reminder` carries two extra jobs (price sampling, watchlist
alerts) on its own queue (`worker.ts` M55 comments). Those two jobs belong to commerce while the
queue is kernel. Ownership is per **schedule**, not per queue.

---

### T70.6 — Features owned by modules; a disabled module's features vanish `effort:S` · deps: T70.2

**Goal / why:** The operator's toggle list must only show what the instance has.

**Personas:** 📊 Product · 🌐 API · 🔒 Security

**Current state:** Five feature files register 32 features into one registry;
`assertFeatureEnabled` (`src/services/features/feature-flags.service.ts`) reads flags per request.

**Target state:** Each feature is registered by its module's manifest (kernel features by the
kernel). For a disabled module, its features are **absent** from every feature list and read, and
`assertFeatureEnabled` answers as for a disabled feature. The `FeatureFlag` rows stay in the
database untouched (OD5): re-enabling the module restores the operator's previous choices.

**Affected files (likely):** `src/services/features/{index,registry,feature-flags.service}.ts`,
the feature files (imported by manifests), the admin feature routes.

**Acceptance Criteria (AC):**

1. Given `modules: ["content"]`, when an admin lists features, then no `catalog`, `cart`,
   `shipping`, `checkout`, `coupons`, `wallet`, `forms`, `newsletter`, `cases`, `reviews`,
   `comments` or `public_profiles` appears.
2. Given the same, when an admin tries to toggle `checkout`, then the response is the same as for
   an unknown feature key.
3. Given commerce disabled and then re-enabled, then a feature the operator had turned off before
   is still off (rows untouched).
4. Given a kernel code path that calls `assertFeatureEnabled("checkout")` while commerce is
   disabled, then it behaves as "disabled", never as a 500.

**Definition of Done (DoD):**

- [ ] Integration tests for AC1–AC4.

**Test notes:** Reuse the M23 feature tests with an explicit module selection.

**Risks / edge cases:** Feature `dependsOn` across modules (a kernel feature depending on a
commerce one) is a design smell. T70.2's registry reports any such edge, and the ADR records the
decision for each one found.

---

### T70.7 — Proof move: `newsletter` into `src/modules/engagement/newsletter/` `effort:S` · deps: T70.4, T70.5

**Goal / why:** Prove the physical layout on the smallest leaf domain before anybody moves anything
large. Mass moves are **not** in this programme until M77 needs package boundaries.

**Personas:** 👨‍💻 DX · 🧪 QA

**Current state:** Newsletter is 10 files and 817 lines across `src/routes`, `src/controllers`,
`src/services`, `src/models` and `src/repositories`. Nothing else imports it (one of the report's
12 leaf domains).

**Target state:** `src/modules/engagement/newsletter/{routes,controllers,services,schemas,repositories}`
with the same exports. Every registry that names newsletter files is updated: `scoped-tables`,
`personal-data`, retention, the export sections, the endpoint inventory's bundle map, and the
colocated tests.

**Affected files (likely):** the newsletter files; `scripts/endpoint-inventory/bundle-map.ts`;
whichever guard lists them.

**Acceptance Criteria (AC):**

1. Given the move, then `openapi.json` is byte-identical, and every newsletter test passes
   unchanged apart from import paths.
2. Given the move, then every file-path-based guard (anything that globs `src/services/**` or lists
   service paths) still **finds** the newsletter files. At
   least one guard is sabotaged by pointing it at the old path, to prove it reads the new one.
3. Given `git log --follow` on a moved file, then its history is continuous (`git mv`, one commit,
   no content change in the same commit).

**Definition of Done (DoD):**

- [ ] ACs verified; the MR lists every path-based guard that needed an update. That list is the
      input M77 needs for mass moves.

**Test notes:** Existing tests; the sabotage is the new evidence.

**Risks / edge cases:** Guards that glob `src/services/**` would silently **stop seeing** moved
files and pass. That is precisely the "registry blinded by its own refactor" incident class in
`memory/m60-lane-outcome.md`, and AC2 exists for it.

---

### T70.8 — A fixture module, and the disabled-module contract tests `effort:M` · deps: T70.4, T70.5, T70.6

**Goal / why:** Prove from the outside that a module can be **added** without editing `src/`, and
that disabling a real module leaves nothing half-alive.

**Personas:** 🧪 QA · 🔒 Security · 🌐 API

**Current state:** No test builds an app with a module that is not in `src/`.

**Target state:** `test/fixtures/modules/sample/module.ts` defines a module with one public route,
one admin route, one worker, one schedule, one feature and an `onReady` hook.
`test/contract/modules.test.ts` covers composition, and a matrix covers each first-party module
disabled on its own.

**Affected files (likely):** `test/fixtures/modules/sample/*` (new),
`test/contract/modules.test.ts` (new).

**Acceptance Criteria (AC):**

1. Given `buildApp({ modules: [...FIRST_PARTY, sample] })`, then the sample's routes appear in
   `app.swagger()`, answer, and carry their declared rate-limit tier and auth.
2. Given `startWorker({ modules: [..., sample] })`, then the sample worker consumes a job the test
   enqueues, and its schedule is installed.
3. Given each first-party module disabled in turn, then (a) every kernel route in the admin
   dashboard, search, bulk and nav answers without a 5xx, (b) the worker starts, and (c) the #1148
   pin for the remaining modules holds. This is a matrix of three test cases.
4. Given the sample module composed in, when the rate-limit policy walk
   (`test/endpoint/_meta/rate-limit-policy.test.ts`, which derives every endpoint's tier from the
   live surface via `src/config/rate-limit-tiers.ts`) runs over that app, then every sample route
   lands in a derived tier. A sample route whose tier cannot be derived fails the walk, naming it.
   Modules cannot bypass the rule by living outside `src/`.
5. Given the sample module disabled, then none of its hooks run (a spy on `onReady` is not called).

**Definition of Done (DoD):**

- [ ] ACs verified; sabotage: give a sample route a shape the tier derivation cannot place → AC4 red.

**Test notes:** Contract tests, not integration of business behaviour.

**Risks / edge cases:** AC3(a) may expose kernel screens that assume commerce exists. Each such
finding is either fixed here (a guard returning an empty widget) or filed for M72 T72.2 with its
exact endpoint. It is never left as an unexplained 500.

---

### T70.9 — `docs/modules.md`: the one page `effort:S` · deps: T70.2–T70.8

**Goal / why:** The owner's condition: _«نمیخوام آنقدری همه چی رو پیچیده کنیم که هیچ دولوپری نفهمه
چیکار کردیم»_. One page must be enough for a developer to understand modules and add one.

**Personas:** 👨‍💻 DX · 📊 Product

**Target state:** `docs/modules.md` covers:

- what a module is, and what the kernel is;
- how an instance chooses modules (`QUARKINO_MODULES`, restart, upgrade);
- the generated ownership table;
- **how to add a module in six steps**, pointing at the sample fixture;
- what is not yet possible (registries → M72; reference data and recipes → M71; enforced
  boundaries → M76).

**Acceptance Criteria (AC):**

1. Given a developer who follows the six steps with the sample fixture as template, then the
   resulting module boots in a test with no other doc read. Verified by doing it once in the MR,
   and the diff is attached.
2. Given the page, then it is under 250 lines, and the generated table sits between markers that
   `gen:modules:check` owns.

**Definition of Done (DoD):**

- [ ] Owner reads the page in the MR.

---

## 🔔 Notifications sweep

Enabling or disabling a module is a configuration change applied at restart; there is no
in-product event to notify about. **No notification here.** M74 T74.7 records upgrades (which is
when a newly enabled module is synced) in the upgrade history and notifies ops.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-70.1: `GET /admin/system/modules`** for the panel: enabled modules and their features.
  Belongs with the version surface (M74 T74.4) or with the panel work (OD11). · M74 or panel · S
  **Outcome (2026-09-28, #1169): folded into M74 T74.5.** That task already plans
  `GET /admin/system/info` with the enabled modules, behind the developer tier; its AC1 now also
  lists each module's feature keys. A second endpoint for the same fact would either duplicate it
  or settle, early and elsewhere, the fingerprinting question T74.5 exists to answer. An operator's
  view of features needs nothing new: since T70.6, `GET /admin/features` lists only the installed
  modules' features.
- **IDEA-70.2: Share one built app per test worker.** #1148 names it as the largest CI win
  available. Module composition makes it easier, since apps with the same selection are
  interchangeable. · after M70 · M
  **Outcome (2026-09-28, #1170): deferred, with its precondition measured.** The selection is not
  what stands in the way. Vitest isolates each test file's module graph, and sharing an app across
  files means `isolate: false`, where "files in the same worker share the environment and module
  state" ([Vitest, Improving performance](https://vitest.dev/guide/improving-performance)). Of the
  575 test files that build an app, 539 call `vi.mock`, nearly all on a module the app imports
  (`queues.js` in 531, `notify.js` in 245), and a shared app built under another file's mocks would make those mocks
  silently not apply: tests green without testing what they claim. The precondition is to move the
  two dominant doubles into a global setup, so files stop differing by mock, then to run the
  mock-free app-building files as their own Vitest project with `isolate: false`. Revisit after M72,
  whose registries change what those mocks stand in for. The prize, from T70.0: one build is about
  2 s, paid once per app-building file.

## Risks & open questions

1. **D70.1 needs the owner.** The module map is the most expensive thing here to change later.
2. **Kernel screens that assume commerce** (T70.8 AC3) may be more than a handful. Mitigation:
   each gets an empty-state guard or an M72 ticket, never a silent 500.
3. **Test suite size.** 560 files call `buildApp()`. The default must never change for them (T70.4
   AC6). Any edit to those files for this milestone is a smell that the default moved.
