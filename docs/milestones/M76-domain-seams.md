# Milestone M76 — Domain Seams & Extension Points (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-09-28).** Epic #1247. No feature code written.
**Programme:** P1 Core Foundation — first milestone of the **1.x track**. Report phase 4.
**Standing rules:** `docs/milestones/lane-contract.md`. **Re-verify before dispatch:** this
breakdown was written against `ef88f165`. Its counts are re-measured by T76.1 before any task
starts (`memory/planning-run-2026-09-05.md`: an issue's premise goes stale; read the code first).

---

## Recap

**From:** after M72, every registry is open. That is **infrastructure** variety: payment gateways,
carriers, AI providers, report types. **Domain** variety is still closed:

- a fourth kind of thing to sell hits a closed union: `SupplyKind` in
  `src/services/commerce/tax/place-of-supply.ts:26` allows only `PHYSICAL`, `DIGITAL` and `SERVICE`,
  and `ProductKind` in `src/services/catalog/product-kind.ts:21` is an alias of it;
- there is no domain event a module can listen to (`notify()` is the nearest vocabulary: 866 lines
  and 135 call sites, built for notifications);
- there is no named point where a module can adjust a price or veto a cart line;
- search has one implementation (`src/services/search/search.service.ts`).

And the report measured **43 of 59 service domains in one import cycle**. Nothing stops a module
from importing another's internals (M70 said so honestly: composition is not isolation).

**To:**

- Import boundaries are **enforced** by dependency-cruiser in the gate, with a ratchet that only
  goes down, and the kernel imports no module.
- Typed, after-commit domain events exist beside `notify()`.
- Value filters sit at three named points.
- The **order-line kind** is a strategy registry (Quark grievance 8, the cart nobody could extend).
- Search has a provider slot.
- Every extension point has an id, a stability label, a `since` version and a contract test.

A fixture module adds a **booking** line kind without editing one commerce file.

**Effort:** XL — 8 tasks: 1 S · 3 M · 4 L. About 5–8 weeks, spread across other work.

**Depends on:** M72 (registries open), M75 (this is 1.x work; seams are additive, so they are minor
releases). **Blocks:** M77 (packages need the kernel → module rule to hold).

---

## Entry criteria

- [ ] Owner approval.
- [ ] 1.0.0 released (M75), or the owner decides to pull this earlier. The seams are additive, so
      order relative to 1.0 changes no task.
- [ ] T76.1's measurement re-run on the current `main`.

## Exit criteria (the milestone DoD)

1. `deps:check` (dependency-cruiser) is a gate step. The kernel → module edge count is **zero**,
   and the cycle-size ratchet has not grown since T76.1.
2. A fixture module adds a `BOOKING` line kind (no shipping, a service place of supply, a calendar
   grant) with **no** edit under `src/services/{commerce,order,catalog,cart,checkout}`.
3. Every extension point has a contract test, and `docs/extension-points.md` shows id, kind,
   stability and `since`.
4. Full gate green; `spec:diff` additive only.

---

## What the wider practice says

- **Only declared seams survive upgrades.** Dynamics 365 moved from soft-sealing (warnings) to hard
  sealing (errors). From release 8.0 only extension-based customisation is supported, and a missing
  seam is requested from Microsoft through a process
  ([MS extensibility requests](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/extensibility/extensibility-requests)).
  → T76.7's catalogue and the report's extension-request process (rule 6).
- **The override ladder** ranks mechanisms from safest to most fragile: notify-only event, pure
  filter, strategy slot, decoration, interception, replacement. Patching internals is forbidden.
  Magento's own guidelines forbid observers from modifying event data and reserve `around` plugins
  for true replacement ([AdobeDocs technical guidelines](https://github.com/AdobeDocs/commerce-php/blob/main/src/pages/coding-standards/technical-guidelines.md)).
  WordPress filters _"should never have side effects"_
  ([WordPress hooks](https://developer.wordpress.org/plugins/hooks/)). → T76.3 (events are
  notify-only), T76.4 (filters are pure), T76.5 (strategy).
- **Medusa allows one handler per workflow hook**, which removes ordering ambiguity but lets only one
  plugin use each hook ([Medusa workflow hooks](https://docs.medusajs.com/learn/fundamentals/workflows/workflow-hooks)).
  → T76.4: several handlers, **explicitly ordered**, frozen at boot. That keeps Medusa's
  determinism without its limit.
- **Django warns that signals inside one codebase are implicit calls**, and that explicit calls are
  clearer ([Django signals](https://docs.djangoproject.com/en/dev/topics/signals/)). → events are
  for **modules** reacting to the kernel, never for the kernel calling itself.
- **dependency-cruiser** separates type-only from value imports (`tsPreCompilationDeps`,
  `dependencyTypesNot: ["type-only"]`), which matters because TypeScript erases type imports
  ([rules reference](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md)).
  → T76.1 measures runtime cycles, not type cycles.
- **dependency-cruiser's own ratchet is a list, not a count.** `--baseline` writes every known
  violation to a file and `--ignore-known` sets exactly those aside, so a new violation fails by
  name ([CLI reference](https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md)).
  → T76.1's ratchet records members. It is its own file rather than the tool's baseline, because
  the kernel → module rule needs an ownership the tool's path rules cannot express (D76.1).
- **The ESLint route is the slow one at this size.** `import/no-cycle` resolves every file per run
  and is often the first check dropped from CI in a large repository; one measurement puts it at
  148 s on 5 000 files ([eslint-plugin-import vs import-next](https://ofriperetz.dev/articles/eslint-plugin-import-vs-eslint-plugin-import-next-up-to-100x-faster)).
  A per-file ESLint wrapper around dependency-cruiser is slow for the same reason
  ([Xebia](https://xebia.com/blog/taking-frontend-architecture-serious-with-dependency-cruiser/)).
  What ESLint has, and a gate step does not, is the red line in the editor
  (`eslint-plugin-boundaries`, [javierbrea](https://github.com/javierbrea/eslint-plugin-boundaries)).
  → one whole-graph run in the gate (3 s measured), no editor rule for now.

## What the Quark precedent actually shows

**Grievance 8**, in the owner's words: adding "file selling" to Quark's cart meant logic nobody
could trace, and nobody dared touch the cart again. The line-kind strategy (T76.5) is the direct
answer. Quark's hooks were the clean part. T76.3 and T76.4 keep them, typed, versioned, and split
into "tell" (events) and "adjust" (filters).

---

## Task dependency order

```
T76.1  dependency-cruiser + ratchet (spike S4)  ── first: the measurement every other task reads
T76.2  kernel → module edges inverted            ── spread; ratchet goes down each MR
T76.3  typed domain events (after-commit)        ── independent of T76.2
T76.4  value filters at three named points
T76.5  order-line kind strategy                  ── after T76.4 (uses the cart-line filter)
T76.6  search provider slot + declared decoration
T76.7  extension-point contract + catalogue      ── after T76.3–T76.6
T76.8  the kernel imports no module (ratchet → 0, rule hard)   ── last
```

**Effort roll-up:** T76.1 M · T76.2 L · T76.3 L · T76.4 M · T76.5 L · T76.6 M · T76.7 L · T76.8 S.

---

### T76.1 — dependency-cruiser in the gate, with a ratchet (spike S4) `effort:M` · deps: none

**Goal / why:** Measure the real runtime cycle and every kernel → module edge. Then stop both from
growing, so each later MR can only improve them.

**Personas:** 👨‍💻 DX · 🧪 QA

**Current state:** No boundary tooling (no dependency-cruiser, madge, knip or boundary rule in
`package.json`). The report's 43/59 figure includes type-only imports, so the runtime cycle is
probably smaller. Candidate kernel → module edges named by the report: settings → commerce
(confirmed: `src/services/settings/commerce-settings.ts`), i18n → content and notifications →
commerce (to confirm).

**Target state:**

- `.dependency-cruiser.cjs` with rules:
  - `no-kernel-to-module`: the kernel may not import `src/modules/**` or module-owned domains (from
    the manifests);
  - `no-module-internals`: a module may import another module only through its `public/` entry,
    **warn first**;
  - `no-circular` on value imports.
- `npm run deps:check` compares the measured counts (runtime SCC size, kernel → module edges, module
  → module-internal edges) with `scripts/deps/ratchet.json` and fails if any **rose**.
- `--tighten` writes the lower numbers.

**Affected files (likely):** `.dependency-cruiser.cjs` (new), `scripts/deps/{check,ratchet}.ts` +
`ratchet.json` (new), `scripts/gate/definition.ts`, `package.json`.

**Acceptance Criteria (AC):**

1. Given today's tree, then the run reports the runtime SCC size and members, and the kernel →
   module edge list. They are written to `docs/modules.md`'s boundary section (generated).
2. Given a new value import from the kernel into commerce, then `deps:check` fails naming the edge.
3. Given a new **type-only** import that closes a cycle, then the SCC ratchet is unaffected (runtime
   only), and a test pins that distinction.
4. Given `--tighten` after an MR removed edges, then the ratchet file only ever decreases, and a
   test refuses an increase written by hand.
5. Given the gate, then `deps:check` runs in under 20 s.

**Definition of Done (DoD):**

- [ ] ACs; sabotage (add one kernel → commerce import → red → restore).

---

### T76.2 — Kernel → module edges inverted `effort:L` · deps: T76.1

**Goal / why:** Pay the ratchet down to zero for kernel → module, one edge family per MR, with the
same pattern each time: the kernel declares a slot, and the module fills it.

**Personas:** 👨‍💻 DX · 🌐 API

**Current state:** The T76.1 list. The confirmed example: `src/services/settings/commerce-settings.ts`
lives in the kernel's settings domain and imports commerce.

**Target state:** For each edge family, the kernel code moves to the module and is contributed back
through an existing slot (a settings group, a notification event, a widget). Where no slot fits, a
new one is added (and declared per T76.7). Each MR lowers the ratchet.

**Acceptance Criteria (AC):**

1. Given each merged MR, then `ratchet.json`'s kernel → module count is strictly lower, and the gate
   is green.
2. Given `commerce-settings.ts`, then it lives under the commerce module, its settings group is
   contributed, and the settings API bodies are byte-identical with commerce enabled and without
   the group when commerce is disabled.
3. Given each moved file, then `git log --follow` shows continuous history (moves are their own
   commits).
4. Given the table references M73 recorded as exceptions (D-004; db:check invariant 8), then none is
   left: the kernel → module foreign keys `TranslationJob.entry → Entry` and
   `PendingErasure.legalDocument → LegalDocument`, and the reference against the dependency graph
   `DownloadGrant → Order` / `OrderLine` (content → commerce, while commerce depends on content).
   Each is inverted, or re-homed along a `dependsOn` edge, and removed from the exception list.

**Definition of Done (DoD):**

- [x] Ratchet at zero for kernel → module (T76.8 hardens the rule).
- [ ] db:check invariant 8's exception list is empty (added at the M73 pre-check, 2026-09-29).

**Risks / edge cases:** Some edges are genuine kernel needs (a kernel report counting orders). Those
become module-contributed reports (M72 T72.2), never kernel imports.

---

### T76.3 — Typed domain events: after-commit, notify-only, beside `notify()` `effort:L` · deps: none

**Goal / why:** Give modules a safe way to react to the kernel and to each other (rung 1 of the
override ladder) without editing the emitter. `notify()` stays what it is: a notification router.

**Personas:** 🌐 API · 🗄️ Data · 🔔 Notifications · 🔒 Security

**Current state:** No domain event bus. `notify(eventKey, context)` (`src/services/notifications/notify.ts`,
866 lines, 135 call sites) carries notification semantics: audiences, channels, templates and
preferences.

**Target state:**

- `defineDomainEvent<T>({ key, owner, schema, since })`, with keys like `commerce.order.placed` and
  `content.entry.published`.
- `emit(tx, event, payload)` records the event **inside the emitter's transaction**, in an outbox
  table (`domain_event_outbox`), and delivery happens **after commit** through a BullMQ queue.
  Handlers therefore never see an event whose data rolled back.
- Handlers are declared through `contributes.eventHandlers`, run with at-least-once semantics, and
  must be idempotent (a delivery id is provided).
- Handlers **cannot** change the emitter's result; they only react.
- The first five events are emitted where `notify()` already fires for the same facts (order
  placed, order state changed, entry published, form submitted, user registered).

**Affected files (likely):** `src/services/events/**` (new), the outbox model + migration + the
registry walk, `src/worker/start.ts` (dispatcher), five emitters.

**Acceptance Criteria (AC):**

1. Given an order placed in a transaction that then **rolls back**, then no handler runs. Given it
   commits, then each handler runs once.
2. Given a handler that throws, then it is retried with backoff, other handlers are unaffected, and
   after the retry limit the delivery is dead-lettered and visible to ops.
3. Given the same delivery twice (a worker crash after handling, before ack), then an idempotent
   handler produces one effect (the delivery id is the key). A test simulates the crash.
4. Given a payload that fails its event schema at emit, then the **emitter's** transaction fails.
   Events are contracts, not free-form bags.
5. Given a disabled module, then its handlers do not run, and events it owns are not emitted.
6. 🔒 Given an event payload, then it carries ids and the minimum fields, never secrets or full
   personal records. The event schema test asserts the PII fields from `personal-data.ts` are
   absent.
7. Given the outbox, then processed rows are pruned by the retention sweep (a policy is declared
   for the new model).

**Definition of Done (DoD):**

- [x] ACs; the ADR section (outbox vs BullMQ-only) with the reason: the outbox gives atomicity with
      the write, which the check-then-act discipline in this repo relies on.

**Risks / edge cases:** Outbox throughput. The dispatcher claims rows with `FOR UPDATE SKIP LOCKED`
(a raw query, the report's Kysely-or-raw escape hatch), and the perf harness measures it under load.

---

### T76.4 — Value filters at three named points `effort:M` · deps: T76.1

**Goal / why:** Let a module **adjust** a value where the kernel decides it (rung 2), with a pure,
typed, ordered contract. The first three points are the ones projects are known to need.

**Personas:** 🌐 API · 🧪 QA · 🔒 Security

**Target state:** `defineFilterPoint<T, C>({ id, owner, since })` and handlers contributed with an
explicit `order`. Handlers are **pure**: `(value: T, ctx: Readonly<C>) => T`, same type in and out,
no I/O (enforced by giving them no Prisma handle and a frozen context). The first three points:

1. `commerce.price.adjust`, after `resolvePrice` (price list → campaign → coupon), before tax;
2. `commerce.cartLine.validate`, returning refusals with message keys;
3. `content.entry.beforePublish`, returning refusals with message keys.

**Acceptance Criteria (AC):**

1. Given two handlers with orders 10 and 20, then they compose in that order, and the result is
   deterministic across runs.
2. Given a handler returning a different type (for example `null` for a price), then composition
   throws at the point naming the handler, and in tests the contract test catches it.
3. Given `commerce.price.adjust`, then the adjusted price flows into tax, the order snapshot
   (`rulesSnapshot`) and the invoice, so invoice and checkout never disagree (the M29 invariant).
4. Given a refusal from `cartLine.validate`, then the cart endpoint answers with the refusal's
   message key, localised through the catalogue.
5. Given no handlers, then each point is a no-op with no measurable cost (one array length check;
   the price path's perf record is unchanged).

**Definition of Done (DoD):**

- [ ] ACs; a contract test per point in the point owner's tests (the Solidus lesson).

---

### T76.5 — The order-line kind strategy `effort:L` · deps: T76.4

**Goal / why:** Close Quark grievance 8 for good. A new kind of thing to sell is a strategy a module
contributes, not an edit to a closed union across cart, checkout, tax, shipping, fulfilment and the
buyer's library.

**Personas:** 🌐 API · 🗄️ Data · 📊 Product · 🔒 Security

**Current state:** `SupplyKind = "PHYSICAL" | "DIGITAL" | "SERVICE"`
(`src/services/commerce/tax/place-of-supply.ts:26`, `SUPPLY_KINDS` at line 28), `ProductKind =
SupplyKind` (`src/services/catalog/product-kind.ts:21`), default `PHYSICAL` (line 26). Behaviour per
kind is spread across services (`product-kind.ts:52`: "Only physical goods hold stock").

**Target state:** `defineLineKind({ key, owner, requiresShipping, holdsStock, placeOfSupply(ctx),
fulfil(line, tx), grants(line) })`. The three built-ins are registered by commerce. Every `switch`
over the union becomes a strategy call. The stored value stays a string. The union type becomes the
registry's key type (a branded string, like capabilities in M72 T72.5).

**Affected files (likely):** `src/services/catalog/product-kind.ts`,
`src/services/commerce/tax/place-of-supply.ts`, cart, checkout, shipping quote, fulfilment and
download-grant services (T76.5 inventories every branch on the union first).

**Sub-tasks:**

- [ ] ST1 Inventory every branch on `SupplyKind`/`ProductKind` (a script lists them; the count goes
      in the MR).
- [ ] ST2 Strategy type and the three built-ins, behaviour-identical.
- [ ] ST3 Replace each branch with a strategy call, one domain per commit.
- [ ] ST4 The fixture `BOOKING` kind.

**Acceptance Criteria (AC):**

1. Given the three built-ins, then every commerce, tax, shipping and download test passes unchanged,
   and the invoice golden masters (`one-of-one-golden-master.test.ts`) are byte-identical.
2. Given the fixture module's `BOOKING` kind (no shipping, no stock, service place of supply, a grant
   that records a slot), then a product of that kind can be carted, quoted, taxed, ordered and
   fulfilled through the public API, and **no file** under
   `src/services/{commerce,order,catalog,cart,checkout,shipping}` changed in the fixture's commit.
3. Given a stored line with a kind whose module is disabled, then reading the order shows the line
   with `kind: unavailable`, and state transitions that need its strategy are refused with a clear
   error, never a 500 (the M72 T72.3 rule).
4. Given ST1's inventory, then after the task a grep for branches on the union returns zero outside
   the registry (a guard test).
5. 🔒 Given a contributed kind's `grants`, then grants go through the existing entitlement service,
   so a kind cannot grant access outside the buyer's organisation (a leakage test with two orgs).

**Definition of Done (DoD):**

- [ ] ACs; the report's phase-4 exit criterion met.

---

### T76.6 — The search provider slot, and declared decoration `effort:M` · deps: T76.1

**Goal / why:** Search is the first single-implementation service a project will want to replace
(an external engine). Add the **strategy slot** (rung 3). Also add the **decoration** mechanism
(rung 4) for services the core explicitly declares decoratable, with one first user, so the rung
exists before someone reaches for replacement.

**Personas:** 🌐 API · 👨‍💻 DX

**Current state:** `src/services/search/search.service.ts` is the only implementation. There is no
decoration mechanism.

**Target state:** `contributes.providers.search` with the existing implementation as the default,
selected by a setting. `defineDecoratable(id, defaultImpl)` plus `contributes.decorators[id]`: a
decorator receives the inner implementation and must call it (a contract test asserts that the
inner implementation is called). Replacement stays forbidden unless a service is declared
`replaceable` (none in this milestone).

**Acceptance Criteria (AC):**

1. Given the default provider, then search results are identical to today (existing search tests).
2. Given the fixture module's provider selected by setting, then search queries reach it, and
   disabling the module falls back to the default with a logged warning.
3. Given a decorator that never calls the inner implementation, then its contract test fails.
4. Given two decorators, then they wrap in declared order, deterministically.

**Definition of Done (DoD):**

- [ ] ACs; `docs/modules.md` shows where each rung is allowed.

---

### T76.7 — The extension-point contract: ids, stability, `since`, deprecation, contract tests `effort:L` · deps: T76.3–T76.6

**Goal / why:** Turn every slot, event, filter point, strategy and decoratable service into a
**catalogued contract**, so a project module knows what it may depend on, and the core knows what it
must not silently break.

**Personas:** 👨‍💻 DX · 🌐 API · 📊 Product

**Target state:**

- Every point has `id` (`<owner>.<point>`), `kind` (slot / event / filter / strategy / decoratable),
  `stability` (`stable` / `experimental` / `deprecated`), `since`, and an optional `deprecatedIn` and
  `replacement`.
- Deprecated points keep working, route to their replacement where possible, and increment a
  counter shown in `/admin/system/info` (Kubernetes-style deprecation metrics). This is also
  IDEA-72.2 (#1200), closed into this task.
- `docs/extension-points.md` (M72 T72.1) gains these columns.
- **A point without a contract test fails the catalogue generator.**
- The report's **extension-request process** (rule 6) is written into `docs/modules.md`, with an
  issue template labelled with an existing label.

**Acceptance Criteria (AC):**

1. Given the catalogue, then every point has all fields, and the generator fails listing any point
   missing a contract test.
2. Given a point marked deprecated, then using it logs one warning per boot and increments its
   counter, and its replacement receives the call.
3. Given a `stable` point removed without a major bump, then the release hygiene check (M74 T74.3)
   fails. The catalogue is diffed like `openapi.json`.
4. Given the module API, then this task is where it can stop being `experimental`. The ADR records
   which points become `stable` at the next minor, and D74.1's surface list is updated.

**Definition of Done (DoD):**

- [x] ACs; the extension-request template exists.

---

### T76.8 — The kernel imports no module: the rule made hard `effort:S` · deps: T76.2

**Goal / why:** Lock the result.

**Personas:** 👨‍💻 DX · 🧪 QA

**Target state:** `no-kernel-to-module` switches from ratchet to hard rule (zero, no baseline), and
`no-module-internals` switches from warn to error.

**Acceptance Criteria (AC):**

1. Given the tree, then `deps:check` passes with a kernel → module count of zero and no baseline
   entry for it.
2. Given a module importing another module's internals, then `deps:check` fails (sabotage-verified).

**Definition of Done (DoD):**

- [x] ACs; the report's phase-4 criterion "kernel has no import from commerce or content" met.

---

## Decisions taken during the milestone

**D76.1 — who owns a file, for the boundary rules** (taken at T76.1, 2026-09-30, on the owner's
standing mandate). Nothing in the product declares it: the manifests list routes, workers and
contributions, and the files still sit in the layer folders, kernel and module side by side. So
`scripts/deps/owners.ts` decides it in three steps: `src/modules/<id>/` is that unit's; a layer
folder named for a domain in D70.1's table is that module's (`src/<layer>/<domain>/`); and a file
only one module's manifest imports is that module's contribution, wherever it lives, while a file
in a folder that holds every unit's files (`routes/admin`, the workers, …) that no manifest imports
takes the one owner of its importers. Everything else is the kernel's, including a file the
kernel's manifest shares with a module's. Why: inferring ownership from imports alone misfiles
`services/content` (the kernel imports it too), and a path list alone misfiles `coupons.bulk.ts` in
`services/admin-bulk/`. The domains D70.1 names by concept are placed by folder: `search` and
`assist` to content, `workflow` and `numbering` to commerce.

**D76.2 — the ratchet is by member, and only goes down** (taken at T76.1). `scripts/deps/ratchet.json`
lists every runtime cycle's files, every kernel → module import and every module → module-internal
import. `deps:check` fails on anything new, on a member the tree no longer has (`--tighten` writes
it down, and refuses to write anything up), and, given the merge base, on a member the ratchet did
not hold there: an entry added by hand. Why: a count lets one removed edge pay for an added one.
The page is `docs/module-boundaries.md`, not a section of `docs/modules.md`, which a test keeps
under 250 lines.

**Measured at T76.1** (the M73–M74 tree, `375138ff`): 10 runtime cycles over 45 files, the largest
10 (144 files if `import type` counted); 205 kernel → module imports; 88 module → module-internal
imports. The report's 43 of 59 was a domain-level figure; the file-level runtime graph is what the
ratchet holds. Two of the 205 were the measurement's own: the mixed-folder step left the kernel's
importers out of its vote (they have no owner until the last step), so
`repositories/admin/saved-view.repository.ts`, shared by the kernel's export filters and
commerce's coupon rulebook, was filed under commerce. Fixed at T76.2 (`7d345ce0`).

**D76.3 — T76.2 goes by family, and most families are designs, not moves** (taken at T76.2,
2026-09-30). The 202 kernel → module imports left after the first family, grouped by what inverts
them:

| Family                                                                                                         | Imports | The inversion                                                                                                                                                                                                                                                   | State                                                         |
| -------------------------------------------------------------------------------------------------------------- | ------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| A module's settings readers filed in the kernel (`settings/commerce-settings.ts`)                              |       1 | Split by the owner of each key (`settingOwner`: the `legal` group is the kernel's), then a pure move                                                                                                                                                            | done: `e295a0ea`, `dafff8d5`                                  |
| The registries' first-party lists: 20 `registry.ts` files, `data/models/first-party.ts`, the message catalogue |      62 | D76.4                                                                                                                                                                                                                                                           | done (T76.2)                                                  |
| The recipe step kinds (`recipes/handlers/*`, `recipes/records.ts`)                                             |      33 | A module contributes its step kinds (schema fragment, handler, record models). This reopens D71.3, whose union of kinds is closed on purpose, so it is decided with its own research                                                                            | D76.9, in progress                                            |
| The slot contracts that live in module folders (`modules/composition.ts`, `modules/contributions.ts`)          |      30 | The module owning an extension point declares it: its entry type by module augmentation of `Contributions` (how a Fastify plugin types its decorators, [Fastify TypeScript](https://fastify.dev/docs/latest/Reference/TypeScript/)), and its `SlotSpec` with it | done: `a6b9fc83` (D76.8)                                      |
| Kernel features over content's internals (i18n's entry translation, field metadata, the media mirror)          |      30 | By file: a file that is content's feature moves into content; one the kernel needs reads through a slot content fills                                                                                                                                           | 7 done (`6ecad3ba`–`c8d533ff`); the rest D76.10, in progress  |
| The kernel calling commerce (a wallet at sign-up, currencies in `/config`, spend conversion for metered use)   |      19 | A slot per need. The wallet at sign-up is a reaction, so it waits for T76.3's events, which wait for the squash (no migration before it)                                                                                                                        | 5 done (`63c4df20`–`339c35c2`); the rest D76.10, in progress  |
| One-offs (controllers, `models/shared.schemas.ts`, the 404 handler's redirects, nav badges, …)                 |      28 | Each on its own. `repositories/case/user-notification.repository.ts` is the kernel's inbox filed in engagement's `case` folder: a move                                                                                                                          | 11 done (`627f2ee9`–`aad091ae`); the rest D76.10, in progress |

**D76.4 — where "every first-party entry" lives, and a registry's order** (decided at T76.2, to be
implemented registry by registry). Measured on the tree after `dafff8d5`: 26 registries compose
through `composedMap` or `composedDerived`, each with an `ALL_*` list the kernel builds by importing
every module's definition files. In each of the 24 a probe could read, the full first-party
composition holds exactly the list's members, none missing and none extra. So the list adds no
entry. It adds two things: the answer where nothing is composed (a script or a unit test calling a
service), and an order, since 11 of the 24 answer in an order that is not composition order.

- **The answer where nothing is composed is the entry point's to install, not the registry's to
  import.** `buildApp` and `startWorker` install theirs today. The test setup, and every script
  that reads a registry, install the first-party composition, which the composition root builds
  from each unit's light contribution file (no routes, no workers). A read with nothing installed
  throws, naming the rule.
- **Order is declared on the entry where a response shows it** (an `order` number), and is
  composition order (the kernel, then each module after its dependencies) where no response shows
  it. Which of the 11 is which is decided slot by slot, with T72.2's byte-identical tests as the
  judge.
- **Why:** a registry that imports the list of first-party modules is the kernel knowing every
  module, whichever file holds the list, so moving the list into a file the ratchet exempts would
  lower the number and change nothing. Django fills its app registry only from `INSTALLED_APPS`;
  a script that reads it before `django.setup()` gets `AppRegistryNotReady`, not a guess
  ([Django applications](https://docs.djangoproject.com/en/5.1/ref/applications/)). A composition
  root is "(preferably) unique", placed "as close as possible to the application's entry point"
  ([Seemann](https://blog.ploeh.dk/2011/07/28/CompositionRoot/)). VS Code orders contributed
  content by provenance (core first, then built-in extensions, then the rest), and a menu item
  within its group by the contributor's own `@<number>`
  ([contribution points](https://code.visualstudio.com/api/references/contribution-points)).
- **The risk to find first:** a registry read at module load (a `defined()` lookup inside a
  `define*`) runs before any entry point can install anything. Those reads move behind first use
  before any list goes.

**D76.4, measured before any list goes** (T76.2, 2026-09-30). The decision said the test setup
installs the first-party composition. Measured, it cannot, and the mechanism changes; the rule does
not.

- **What was built first**, and stays: each unit's light half (`src/modules/<id>/unit.ts`, which the
  manifest spreads) and a second composition root, `src/modules/first-party-units.ts`, whose
  `firstPartyComposition()` composes the same entries in the same order as the manifests (a contract
  test holds them equal, slot by slot and object by object). And `deps:check` now holds what reaches a
  composition root (`rootReach`, 16 files), so a registry cannot move its list behind a root and
  lower the count for nothing.
- **Installed by a setup file, it costs a second a file.** A `setupFiles` entry cannot import it at
  its top (the file's `vi.mock` calls are not registered yet, so every module it pulls in would be the
  real one); installed in a setup `beforeAll`, every file evaluates the whole service layer the
  definitions import (0.9 s measured for the light root alone, 1.6 s for the app). On the 314 fast
  files of `test/unit` and `src/`: 39 s → 99 s wall, 74 s → 372 s of test time. On the full suite the
  summed test time rose 4 319 s → 5 600 s, and the runner is four to five times slower. One file
  broke outright: the sale-rule registry's test forbids the database on purpose.
- **So nothing is installed where nothing asked.** Vitest's own guidance is not to import the whole
  application in a setup file, since it runs before every test file
  ([setupFiles](https://vitest.dev/config/setupfiles),
  [Improving performance](https://vitest.dev/guide/improving-performance)); NestJS gives a unit test a
  module holding only the providers it needs (`Test.createTestingModule`,
  [Testing](https://docs.nestjs.com/fundamentals/testing)); Django raises `AppRegistryNotReady` rather
  than guess. A converted registry read where nothing is composed throws, naming the rule, and a test
  that reads one outside an app composes it: the first-party composition through a helper, or a
  narrower one of its own.
- **Measured how many would**: with the six back-office slots (reports, exporters, importers, bulk
  actions, admin search, dashboard widgets) refusing where nothing is composed and no setup install,
  19 of the suite's 1 273 files failed (77 tests): the dashboard and report integration tests that
  call a service directly, and five registry unit tests. Those compose; the other 1 254 pay nothing.
- **The mechanism**: `composedMap(slot, build)` and `composedDerived(slot, build)`, the forms with no
  list, answer from the composition where they are read, in composition order, and throw
  `NothingComposedError` naming the slot where nothing is; they have no `every`, so no `defined()`.
  `test/helpers/composition.ts`'s `composeFirstParty()` is the test's install, awaited at the top of
  the file after its mocks.
- **The pervasive five are a different problem, measured.** Notification events (10 imports), the
  message catalogue (3), features (3), the first-party models (3) and the reminder scanners (1) are
  read by `notify()`, `t()`, the feature gate, retention and governance. With the first four
  refusing where nothing is composed, 921 of 1 274 files failed, 898 of them at load, on one read:
  the sale-rule registry builds its every-panel list at module load and asks `hasFeature`. The
  preference registry does the same with the notification events. The rest (about 60 failures) are
  tests that call a field validator, the invoice renderer or the error catalogue with no app.
- **What they need first is the set of units the process knows.** Each of the five also answers a
  second question, "every entry the core defines, running here or not": `everyNotificationEvent`
  and `eventKeysNotComposed` (the reference mirror of a disabled module's templates),
  `isDefinedScanner`, `firstPartyMessages`, the full feature list, and the models a disabled module
  still has tables for (`FIRST_PARTY_MODELS`, which retention and governance read on purpose). Today
  a kernel list answers it. Measured by trying: moving the two load-time builds behind first use,
  with nothing else changed, made the preference registry check its every-preference list against
  whichever composition was current at the first read (commerce disabled), and refuse commerce's
  own preference. So the order of work is: the entry point installs the known units beside the
  composed ones (`buildApp` knows every unit it was given, enabled or not; the test helper and the
  scripts install the first-party units as both); `every` and `defined()` read the known units; the
  two load-time builds move behind first use; then the five lists go, and what answers where nothing
  is composed is decided by a fresh measurement.
- **Four of the five, done (2026-09-30).** The known units are `ModuleSelection.known` and
  `Composition.known`, composed by every entry point through `composeSelection` (about 3 ms a
  composition; with every module on, nothing is composed twice). The two load-time builds did not
  move behind first use after all: each was a check of one contribution against another (a
  preference against the events it silences, a sale panel against its feature), and both now run
  where the two are composed, in the slot's validation, at boot. That is sounder than a lazy build,
  which would still check against whichever composition happened to be current. Features became
  the composition's (`Composition.features`), which retired the second, parallel install of which
  features exist per request and per process. **What answers where nothing is composed** was
  measured list by list and stays the refusal: 22, 26 and 53 of about 1 275 files failed for the
  events, the messages and the features, each a test calling services with no app, and each now
  composes. A message is refused rather than resolved to its key, since a key on a screen hides the
  caller. The measurement also found two callers in production code that ran outside any
  composition and had leaned on the lists: `quarkino upgrade`'s notice to ops, and every script
  that calls services (`quarkino recipe`, `dummy`, the backfills and audits). Both now compose
  (`src/cli/instance-composition.ts`).
- **The fifth, the models, is not the same move.** `data/models/first-party.ts` feeds five data
  registries that are constants built at module load (`TABLE_SCOPE`, the export sections, personal
  data, history, retention's `PURGE_JOBS` with its boot guard), and `defineExporter` reads
  `TABLE_SCOPE` as each exporter file loads. They govern tables, and a disabled module's tables
  still exist, so the answer they need is the known units' models, never the running ones. Moving
  them turns constants the tenancy and privacy code read everywhere into reads of a composition;
  it is taken as its own step, measured the same way, with the tenancy guard's tests as the ones
  that must not move.
- **The fifth, done (2026-09-30, `c338acc2`, 144 → 141).** The six registries read the models the
  known units declare (`knownModels()`), built once per set of them; the kernel's models stay in
  each registry's file. The checks between them run in the models slot at boot, and a declaration
  whose model the schema lacks is refused there, which replaces the refusal of any model outside
  the list: a module from outside the core is now governed as the one that declares it. Four
  definition factories had read the registries as they loaded (an exporter's scope and personal
  columns, a report's personal columns, an importer's tracked model, the assist boundary): 750 files
  failed at load until those rules moved into their slots, where a check now receives the known
  units. The known units, not the running ones, because commerce's customer export reads
  engagement's table without depending on engagement (#1310). Then 81 files: 71 compose, two
  scripts that never composed were defects (`db:check`, the squash's reference side), and four
  tests of commands that compose for themselves scope only their setup, since composing the
  process hid the upgrade's own omission (measured; lane contract). Every list of D76.4 is gone.

**D76.5 — how a value filter is declared, ordered and held** (taken at T76.4, 2026-09-30).

- **A point is contributed, not only defined** (`contributes.filterPoints`). The unit whose id the
  point carries declares it, and a handler's point must be composed with the handler, so a mistyped
  id stops the boot rather than never running. The kernel lists no point and ships no handler, so
  the mechanism adds no kernel → module import (D76.4's lesson, applied from the start).
- **Order is declared and unique per point.** Two handlers at one order stop the boot, naming both:
  the result can never depend on the order modules are listed in. This keeps Medusa's determinism
  without its limit of one handler per hook.
- **A refusal point may only grow.** Its value is the refusals so far; a handler's answer must begin
  with the list it was handed, so no module can switch off another's rule.
- **The price handler sees the amounts, not the price.** Its value is `{ amountMinor, compareAtMinor }`;
  the currency, the source and the campaign are context. A handler cannot change what currency a
  sale is in, and the resolver recomputes `onSale` from what it returns.
- **The publish refusal lives in `publishEntry`**, beside the template refusal and for the same
  reason (M52 T52.8): it is the one place an entry becomes published, and the editor and the
  schedule both pass it. A refused schedule is skipped and the operator told, like content's own
  refusals.
- **The points' contracts are the modules' first public entries** (`src/modules/<id>/public/`), the
  one place `deps:check` lets another module import from. The layer rule admits `public/` beside
  `recipes/` and `messages/`.
- **Measured:** with no handler composed, a price pays one map lookup, about 12 ns against the
  resolver's 280 ns on this machine; the perf harness was not re-run.

**D76.6 — strategies and decoration are kernel mechanisms a module declares into** (taken at T76.6,
2026-09-30).

- **The breakdown's `contributes.providers.search` became `content.search.provider`**, a strategy slot
  content declares, rather than a search-specific key in the kernel's `Contributions`: a port typed in
  the kernel would be a kernel → module import (D76.3's slot-contracts family), which the ratchet
  refuses. The kernel knows ports, implementations, calls and wrappers; content knows search.
- **The owner ships its default and falls back to it itself.** A slot names its default key, the
  composition refuses an owner that does not contribute it, and content answers with its own engine
  without asking the registry, so a script or a test with nothing composed still searches.
- **The setting is read on every search** (`search_provider`, one primary-key read): skipping it when
  no other engine is composed would also skip the warning AC2 asks for when the chosen engine's
  module is off. The warning is logged once per process per key.
- **An engine is handed the reader's entitlement keys and the storefront**, not a SQL fragment, so
  an outside engine can narrow as the built-in one does. Trusting it to is a stated limit: the core
  cannot check an outside engine's answer against visibility without reading every hit back.
- **The lower order is the outer wrapper**, whose change is made first; `decorated` returns the call
  itself where no decorator is composed.

**D76.7 — a line's kind is a strategy commerce declares; the tax rule it names stays closed** (taken
at T76.5, 2026-09-30).

- **`commerce.order.lineKind` is a strategy slot** (D76.6's mechanism), keyed per record rather than
  per instance: the product's `product_kind` names the kind, the order line keeps the name it was sold
  under, and commerce looks it up. A new composition slot would have been a kernel → module import in
  `SLOT_SPECS`. The stored name stays upper case (`PHYSICAL`); a kind's key is that name in lower
  case, like every strategy key.
- **A kind answers questions; it is not asked for its name.** `requiresShipping`, `holdsStock`,
  `needsAccount` (the shop's `require_account` rule), `deliversDownloads` (commerce's own grants of the
  product's files), `supply`, and three optional hooks: `grants` (membership plan keys), `fulfil`
  (after the paid move commits, idempotent) and `revoke` (inside the reversing move). The hooks ride
  the effects that already exist (`post.grant_downloads`, `effect.revoke_downloads`,
  `effect.activate_subscription`), so no stored workflow changes. Magento's product types are the same
  shape: a module declares one in `etc/product_types.xml` with a model that "must inherit from"
  `AbstractType` ([Classy Llama](https://classyllama.com/articles/custom-product-types-magento-2/)),
  and the model answers `isVirtual($product)` and `hasWeight()` for the rest of the platform
  ([`AbstractType.php`](https://github.com/magento/magento2/blob/2.4-develop/app/code/Magento/Catalog/Model/Product/Type/AbstractType.php)).
- **The breakdown's `placeOfSupply(ctx)` became `supply`, a name from the tax layer's closed
  vocabulary.** The place-of-supply rules are the law's, and there are few of them: goods where they
  are delivered (Directive 2006/112/EC Arts. 31–32), B2C services where the supplier is (Art. 45),
  electronic services where the customer is (Art. 58). A kind says which rule it falls under; it does
  not compute an address, which would also skip the evidence `resolvePlaceOfSupply` records for an
  auditor. `SupplyKind` stays a union, and branching on it inside the tax layer is the tax rule, not a
  branch on the kind.
- **Behaviour-identical, including a known inconsistency.** In an order only `DIGITAL` is taxed
  apart; a `SERVICE` line shares the goods context, while the tax preview treats `SERVICE` like
  digital. Kept as it is (AC1) and filed: #1301. Money still groups lines by supply, so a module's
  `SERVICE`-supply kind is taxed with the built-in services.
- **A name no enabled module answers to is kept, and refused where it is needed.** The catalogue read
  no longer turns an unknown name into `PHYSICAL`: that was the safe answer when the only kinds were
  the core's, and with modules it sells a booking as a parcel. The cart drops such a line as
  `removed`, and adding one, composing an order with one, or a move whose effects need its kind
  answers **503** `order.line_kind_unavailable` — a stored reference this instance cannot resolve,
  per `docs/api-contract-standards.md` §1, which is also "never a 500". The one test that pinned the
  old fallback now pins the new rule.
- **An order line keeps its stored kind and says whether it is available**, rather than showing
  `kind: "unavailable"` as the breakdown's AC3 words it: the field registry's `unavailable` flag
  (M72 T72.3) set the precedent, and replacing the name would hide which module to turn back on.
- **A kind grants only through the membership machinery, in the order's organisation.** `grants`
  returns plan keys; each is looked up with the order's `organizationId` (plan keys are unique per
  organisation) and activated as a purchased membership, idempotent per order and plan. A key another
  organisation owns grants nothing and is logged.
- **An operator's free line and edit line name any kind composed here.** The two request enums that
  listed the built-ins go; a name nobody answers to is a 422 naming `kind`, the named side of §1, and
  is refused before anything is written.
- **Stated limit:** the `product_kind` field's options are the shop recipe's three, so a module's kind
  cannot yet be chosen in the panel (IDEA-76.3, #1303).

**D76.8 — a module declares the slots of its own domain** (taken at T76.2, 2026-09-30, `a6b9fc83`,
141 → 111). D76.3's slot-contracts family: `SLOT_SPECS` and `Contributions` named the entry type and
the validator of ten slots that are content's and commerce's (the assistant's actions, content
filters, the sitemap, sale panels, order and claim effects, and the payment, carrier, shipping-rule
and coupon-rule providers), so the kernel imported thirty files of its modules to describe them.

- **A unit declares its domain's slots as a contribution** (`contributes.slots`, `declareSlot`): the
  key, the validation, the check against the other slots, and its row in the catalogue. The entry's
  type is added to `Contributions` by module augmentation in the module's own `slots.ts`, and the
  kernel's half is `KernelContributions`. Fastify types a plugin's decorators the same way, by
  declaration merging into its interfaces from the plugin's file
  ([Fastify TypeScript](https://fastify.dev/docs/latest/Reference/TypeScript/)); Backstage's
  extension points are created and exported by the plugin that owns them and registered into by
  modules that depend on it, never by the framework
  ([Backstage extension points](https://backstage.io/docs/backend-system/architecture/extension-points)).
- **A declared slot is composed after every kernel slot, where its unit is composed; where its unit
  is known and off, it holds nothing.** A contribution to it is left out, as a disabled module's
  entries are everywhere. A module that fills another's slot depends on it (commerce fills
  content's `contentFilters`, and depends on content), so in practice the case is a known unit that
  does not depend on the owner.
- **A contribution to a slot no known unit declares stops the boot**, naming the unit and the slot.
  `defineModule` no longer checks keys against the kernel's list (it cannot know a module's slots);
  it refuses only a contribution that is not a list. One slot has one owner: a slot declared twice,
  or under a kernel slot's name, is refused, including by a unit that is known and off, whose
  declarations never reach the kernel slot's own check.
- **The catalogue is the kernel's rows, then each declared slot with the unit that declares it**
  (`slotCatalogue()`), in declaration order. `docs/extension-points.md` and
  `/admin/system/extension-points` read it, with a "Declared by" column; `slotSpecOf()` is the one
  lookup of how a slot's entries are keyed, for the kernel's slots and the declared ones alike.
- **The argument against, and its limit.** Augmentation is global at compile time: a file that
  imports a module's `slots.ts`, even indirectly, sees its slot in `Contributions` whether that
  module runs or not, so the type system cannot refuse a contribution to a module that is off. The
  runtime does: the refusal above, and the empty slot. The type only helps an author spell an entry;
  what is composed is the composition's to decide, as with the rest of `contributes`.

**D76.9 — a recipe's step kinds are contributed by the unit that owns them; the envelope stays the
kernel's** (taken at T76.2, 2026-09-30; reopens D71.3). D76.3's recipe family: 33 imports, 19 in
`src/recipes/handlers/*` and 14 in `src/recipes/records.ts`. The ratchet does not see the rest of the
same knowledge: `refs.ts` reads content's and engagement's tables, `recipe.schema.json` holds
content's vocabulary (`entryRef`, `termRef`, `fieldAttachment`, `menuItem`), and `types.ts` names all
17 kinds.

- **Three kernel slots, filled by every unit.** `recipeSchemaDefs` (shared vocabulary, keyed
  `<unit>.<name>`), `recipeRecords` (how a recipe's row is read back and taken back, keyed by model,
  from the unit that declares the model) and `recipeStepKinds` (a kind's data schema, its fields, the
  models it creates and changes, `find` and `apply`). `recipes` becomes a composed slot after them. The
  kernel runs recipes, so these are the kernel's slots (D76.8), and their entry types are the
  kernel's.
- **D71.3's reasons for a closed union survive composition, checked one by one.** A recipe is still
  data (kinds come from installed code, never from a document); it is still validated before anything
  runs, because the schema is composed from every unit the process knows, enabled or not, before any
  recipe is read (D76.4); plan, apply and remove stay symmetric, now as a boot refusal (a created model
  without `remove`, a changed one without `restore`) instead of four `?.` calls that would report a
  row removed and remove nothing. Drupal cannot validate first, because its recipes install the
  modules that bring the schema ([drupal#3401925](https://www.drupal.org/project/drupal/issues/3401925));
  here the modules are chosen at install and never by a recipe.
- **Records outlive their kinds.** The ledger was always keyed by model, never by kind, so a kind can
  be renamed or retired without stranding a row. A row whose model no known unit declares makes the
  whole removal refuse before touching anything, naming the model: Terraform's "re-add the provider
  configuration to destroy" ([terraform#25908](https://github.com/hashicorp/terraform/issues/25908)).
- **Every fragment is held to the kernel's rules at composition:** closed objects, bounded strings and
  arrays, `pattern` only beside `maxLength` (Ajv's ReDoS advice, [Ajv security](https://ajv.js.org/security.html)),
  the forbidden property names, `$ref` only to the kernel's defs or along `dependsOn`, and a dotted
  kind id whose prefix is its unit. CloudFormation admits a third-party resource type only through its
  contract tests ([handler contract](https://docs.aws.amazon.com/cloudformation-cli/latest/userguide/resource-type-test-contract.html));
  the contract test here runs every composed kind through plan, apply, a second plan and remove.
- **Rejected:** a closed union with handlers behind a slot (the count reaches zero and the kernel still
  names every module's kinds, which D76.4 refused), a generic `record` kind (the same registry behind
  a second dispatch), and steps as admin API calls (ids instead of natural keys, no plan, no undo, and
  every admin route open to a document).
- **The four questions, answered.** `fieldDefinition`'s form pool becomes engagement's `formField`
  now, before 1.0.0 fixes schema 1 (7 first-party steps change, 61 do not; a `fieldDefinition` with
  `pool: form` is refused with the sentence naming `formField`). An `optional` step of a kind no known
  unit contributes is skipped and its data never reaches code, since "a module that is off is
  indistinguishable from one that was never installed" (`docs/modules.md`); a non-optional one is
  refused by name. Removal keeps going through a known module's specs while that module is off, as
  retention and export do. `requires.core` and a kind's deprecation and tombstone belong to T76.7's
  release hygiene (#1243).
- **The argument against, kept open.** The core stops reviewing what every kind does; the rules above
  check shape, not behaviour. Backstage treats a template as trusted input and has two advisories to
  show for it ([GHSA-wg6p-jmpc-xjmr](https://github.com/backstage/backstage/security/advisories/GHSA-wg6p-jmpc-xjmr)).
  So the untrusted path of IDEA-71.2 (#1185), a recipe uploaded or generated, will accept only an
  operator's allow-list of kinds, defaulting to the kernel's and the first-party ones.

**D76.10 — the needs the one-off, content and commerce families left, one point each** (taken at
T76.2, 2026-09-30, from the lanes' classification of every edge; the proposals and their sources
are in the merge request's record). A need is answered by an existing point where one fits, a move
where the file is a module's feature, and a new point only where neither does.

- **Moves.** The entry translation jobs and screens, field sets and the field metadata go with their
  routes to content and engagement (#1288, taken into M76): the kernel run without the owning module
  answers 404 on those prefixes, which is the module rule, and no first-party selection runs without
  content. `TranslationJob` and `BulkTranslationRun` become content's. The onboarding tour becomes
  content's: D-003 made it the kernel's because "content types are the kernel's data model", and
  T72.7 made them content's.
- **New kernel slots:** `translatables` (a record type the unified translation surface serves,
  #1318); shared JSON schemas each unit contributes (`models/shared.schemas.ts`); the steps an
  organization's deletion runs inside its transaction, read from the known units; and D76.9's
  recipe slots.
- **Currencies and exchange rates are the kernel's** (owner, 2026-09-30, IDEA-76.4 #1315, amending
  D70.1): the `Currency` and `ExchangeRate` models, the currency service and repository, the spend
  converter, the base currency, the rate refresh and `/admin/currencies` move to the kernel, so the
  six kernel → commerce imports for metered spend and `/config` become kernel → kernel and no port
  is built. An instance without commerce converts metered spend too, which is the point. Odoo keeps
  `res.currency` and its rates in `base` ([res_currency.py](https://github.com/odoo/odoo/blob/14.0/odoo/addons/base/models/res_currency.py)).
  No stored data changes: no migration and no renamed key.
- **Kernel-declared ports and decoratables:** consent to marketing (fails closed: no consent where
  engagement is off); a stored form reference (503 where engagement is off,
  `docs/api-contract-standards.md` §1); and the not-found answer, which content decorates with its
  redirects and its 404 collector (Django's redirects app acts on the 404 "as a last resort",
  [redirects](https://docs.djangoproject.com/en/5.1/ref/contrib/redirects/)).
- **The cache bust an asset or a setting causes stays synchronous** (#1319, option 2): their
  page-dependency kinds move beside the kernel's index, and the menu cache records the assets it
  rendered. An event after commit would serve a dead URL for the delivery delay.
- **Commerce's jobs on the kernel's reminder queue** are handlers commerce contributes in its heavy
  half, dispatched by job name as BullMQ's named-processor pattern does
  ([named processor](https://docs.bullmq.io/patterns/named-processor)); the claim ageing sweep becomes
  commerce's own schedule, which also stops it consuming alerts while commerce is off (#1314).
- **Waiting for T76.3:** the visit merge at sign-in and the wallet at sign-up are reactions, so they
  are events.

**D76.11 — a domain event is a row in an outbox, relayed by a polling dispatcher to one job per
handler** (taken at T76.3, 2026-10-05, on the owner's standing instruction to decide and record).

- **An outbox, not a queue write.** `emit(tx, event, payload)` inserts into `domain_event_outbox` on
  the emitter's transaction, so the event exists exactly when its data committed. Adding a BullMQ
  job from the service is the dual write the pattern exists to remove: a job added before the commit
  can be delivered for data that rolled back, and one added after it is lost when the process dies
  between the two ([transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html)).
  This repository's check-then-act discipline already relies on "it committed with the write"
  (`order_effect_runs`, the change capture), and an event is held to the same thing.
- **A polling publisher, every five seconds** (`DOMAIN_EVENT_DISPATCH_INTERVAL_MS`), as a scheduler
  on the `domain-events` queue. The alternative, tailing the write-ahead log, needs a replication
  slot and an operator who watches it, which a white-label install on one Postgres does not have
  ([polling publisher](https://microservices.io/patterns/data/polling-publisher.html)). The cost is
  a delivery delay of up to the interval, and that is the reason below for what stays synchronous.
  The dispatcher claims rows with `FOR UPDATE SKIP LOCKED`, so two workers never wait on each other
  and never claim the same row, and stamps `dispatched_at` in the transaction that holds the claim.
- **At least once, and the delivery id is the key.** A crash between the enqueue and the stamp
  claims the row again. The job id is `<outbox id>/<handler key>`, and BullMQ ignores a job added
  under an id the queue still holds ([job ids](https://docs.bullmq.io/guide/jobs/job-ids)), so the
  second pass usually adds nothing. It is not a guarantee: a completed delivery is removed, and its
  id is then free. So a handler is handed the same id on every try and must leave one effect by it,
  which the pattern requires of any consumer.
- **One job per handler.** A handler that throws is retried alone, five times with exponential
  backoff from five seconds; the others have their own jobs. Past the last try the job stays in the
  queue's failed set and ops are told once (`system.event_delivery_failed`), by event, handler and
  delivery id. 🔒 Neither the notification nor the queue's failure reason carries the payload.
- **A payload is a closed schema of ids.** It is validated at `emit`, in the emitter's transaction,
  so a wrong payload fails the write that stated it. The definition refuses a credential or a
  person's field by name, and the contract test holds every composed event to the personal columns
  of `personal-data.ts`. A handler reads what it needs by id, and so reads what it may at that time.
- **Two kernel slots**, `domainEvents` and `eventHandlers`. An event is keyed for the unit that
  declares it, and a handler may react only to an event of a unit its own reaches (itself, the
  kernel, what it depends on), as a recipe kind's `$ref` does (D76.9). An event of a module that is
  off is not written, silently: the emitter is usually the kernel or another module, which must not
  have to ask. Its handlers do not run, including for a delivery enqueued before it was turned off.
- **Retention:** a dispatched row is removed fourteen days after its dispatch; an undispatched row
  is never removed, whatever its age.
- **What does not become an event, and this amends D76.10's last line.** The wallet at sign-up and
  the visit merge at sign-in stay the decorations T76.2 made them (`ACCOUNT_PROVISION`,
  `SIGN_IN_COMPLETE`). The first must be done before the door answers (M29 T29.17: the liability
  widget and the personal-data export read the wallet rows as they are); the second is handed the
  request's address, which is never stored and so cannot sit in an outbox row. `kernel.user.registered`
  is emitted beside them for reactions that can wait.
- **No first-party handler ships.** The five events are emitted and nothing in the core reacts to
  them yet: `notify()` keeps its 135 call sites. Moving a notification behind a handler would delay
  it by the dispatch interval and change who sends it, for no reader. The first consumer is a
  project's module.

**D76.12 — an extension point is a catalogued contract, and a deprecated one is routed and
counted** (taken at T76.7, 2026-10-05, on the owner's standing instruction to decide and record;
the reasons and their sources are in D-002, "The extension-point contract").

- **One catalogue of five kinds.** A slot's id is `<declaring unit>.<its key in contributes>`; an
  event's, a filter point's, a strategy slot's and a decoratable's is the id it already had. The
  lifecycle fields (`stability`, `deprecatedIn`, `replacement`, `contractTest`) are one type every
  kind's definition carries, so no kind can grow its own.
- **The contract test is named where the point is defined**, and the generator refuses to write
  the page while a first-party point has none, its file is gone, or the file never names the
  point. A fixture or a project's module is not held to it by the core's generator.
- **Routing is at composition.** A slot spec may say how an entry is held (`route`): an entry
  that names a deprecated point is held naming its replacement, so the registries that read the
  slot need no rule of their own, and the replacement's own checks (an order taken twice, a port
  not implemented) still have the last word. A deprecated slot's entries are fed to the slot
  that replaces it. A replacement is of the same kind, composed, and not deprecated in turn.
- **The count is per boot, by contribution**, the owner's own entries aside. `/admin/system/info`
  gains `deprecatedExtensionPoints`, and `/admin/system/extension-points` gains `points`. Both are
  additions.
- **`release:hygiene` reads `docs/extension-points.json`.** A stable or deprecated point removed,
  or changed in kind, or a stable one made experimental, needs a breaking marker. An experimental
  one removed needs an upgrade note of kind `module` (D-005 §1). A base with no catalogue is not
  compared.
- **Nothing is marked stable yet** (AC4). D-005 §1 keeps the module API experimental until M77
  and no release is cut. D-002 names the eleven slots proposed first, and the rule that chose
  them: opened before M76, filled by at least three units, filled by the fixture from outside.
- **IDEA-72.2 (#1200) is closed into this**: its deprecation counter is the one above.

## 🔔 Notifications sweep

- T76.3: domain events are **not** notifications. `notify()` keeps its call sites. A module that
  wants to notify on an event uses `notify()` inside its handler, with its own contributed event
  key (M72 T72.3).
- Dead-lettered deliveries (T76.3 AC2) surface to ops through the existing ops channel as
  `system.event_delivery_failed`, a new kernel notification event. That is the one new notification.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-76.1: An event replay tool** for ops (re-deliver a dead-lettered event after a fix). · with · **built 2026-10-07 (#1245)**: `quarkino events dead | retry`, `docs/runbooks/dead-event-deliveries.md`; the ops notice already existed
  T76.3 or later · S
- **IDEA-76.2: Webhook subscriptions** to domain events for external systems (signed, retried). ·
  1.x · M
- **IDEA-76.3: The product kind field offers every kind composed on the instance** (options read from
  `commerce.order.lineKind`), so a module's kind can be chosen in the panel. · after T76.5 · M · #1303
- **IDEA-76.4: Currencies and exchange rates are the kernel's** (amends D70.1) — approved by the
  owner, 2026-09-30, and taken into M76 (T76.2, D76.10). · #1315
- **IDEA-76.5: A translatable record type is contributed by its module** — taken into M76 (T76.2,
  D76.10). · #1318
- **IDEA-76.6: An asset's deletion reaches content's caches without the media service naming them**
  — taken into M76 (T76.2, D76.10, option 2). · #1319
- **IDEA-76.7: A service supplied in person is taxed by its own place-of-supply rule** — approved by
  the owner, 2026-09-30, to the standard (Directive 2006/112/EC Arts 44, 45, 47, 53–56; IT art.
  7-ter to 7-quinquies), and taken into M76; the design is on the issue. · #1322

## Risks & open questions

1. **T76.2 is open-ended** until T76.1 measures it. The estimate is a range for that reason.
2. **The outbox (T76.3) is a new write on hot paths.** Its cost is measured before the first emitter
   ships, and the perf records must stay in budget.
3. **Stable module API timing (T76.7 AC4).** Promising stability too early is the lock-in the owner
   warned against. The default is to stay `experimental` until M78 has used the points in a real
   project.
