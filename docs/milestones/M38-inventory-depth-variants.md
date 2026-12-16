# Milestone M38 — Inventory Depth & Product Variants (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 22 of 22 issues closed. Gaps found after closing, on 2026-09-28: the waitlist is never triggered (#1278, fixed 2026-09-29), thresholds cannot be set (#1280, fixed 2026-09-29), no path creates a variant (#1281). The status line below is the one this document carried while the milestone was built.
>
> Status: **COMPLETE AND MERGED.** Every task shipped — thresholds, unit components, the waitlist
> and serial verification all have migrations and integration tests on `main`. The line below was
> written mid-lane on 2026-08-29 and never updated; it is kept because the resume instructions in it
> are the record of how the lane was wound down and picked back up. T38.1a-d and T38.3a-b were done and green in MR !92
> (branch `feat/m38-inventory-depth`, worktree `qc-wt1`); the lane was wound down by the coordinator
> for a resource decision, not a blocker. **Resume at T38.3c**, then T38.2a/b, T38.4a, T38.5a/b,
> T38.6a. Three things in this document turned out to be stale or wrong when met in the real code —
> see `## Corrections from the build` at the end before trusting a task preamble.
>
> Every open question is answered in `## Decisions taken` and folded into the task it affects as a
> numbered acceptance criterion.
>
> Issues #59–#65 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T38.<n><letter>`.

## Recap — goal (from → to)

- **From:** a product **is** a content `Entry`; availability is a state on it (`in_stock → reserved →
sold`) moved by guarded conditional updates, with `Reservation` enforcing at most one active hold
  through a partial unique index. Exactly right for a one-of-one piece; insufficient for a size, a
  serial, a countable quantity or a gift set.
- **To:** a sellable unit beneath the product, serial-tracked physical items, an append-only movement
  ledger with operator-definable reasons, thresholds and alerts, composites, and a back-in-stock
  waitlist — **without taking away the simplicity.** A one-of-one shop should not be able to tell
  this milestone shipped.

**Effort:** XL. **Deps:** M35 T35.1 (option definitions come from the shared field registry), M33
T33.3 (movements are actor-attributed and scope-aware), M37 T37.5 (the ledger is retained data).
**Needed by:** M39 (pick a specific unit), M40 (put a specific unit back), M42 (a stock column that
means something), M43 (movement data to report on).

## What the Quark precedent actually shows

Its inventory model is the closest available reference and it is worth following **in substance**.
Read directly, `Modules/Market` gives four things to take and two to refuse.

**Take:**

| Finding                                                                                                 | Table                             | Why it matters                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A unit-of-measure table with conversion ratios** — `concept` (e.g. weight), `slug` (kg), `ratio(9,4)` | `market_units`                    | 🔑 **Our plan does not have this at all.** #59 says "sellable units beneath a product" meaning variants, and never mentions units of measure. A shop selling by weight, length or volume needs both, and they are different concepts. |
| **`fee_unit`** — "Price for how-much? Ex. each 1000 gr => $123"                                         | `market_wares`                    | Price-per-quantity as a first-class field. Without it, selling by 100g means faking the price.                                                                                                                                        |
| **Reasons as rows**, referenced by `reason_id` from every movement                                      | `market_inventory_change_reasons` | Confirms #61's "operator-definable reasons" is proven, not speculative.                                                                                                                                                               |
| **Dependencies with a ratio** — `ware_id`, `dependent_id`, `ratio(15,2)`                                | `market_inventory_dependencies`   | A bill of materials, which is what #63's composite availability needs.                                                                                                                                                                |

Also worth noting: `market_wares` carries `height/width/length/mass`, `breakable` and `size` — the
physical facts shipping needs — and an `organization_id`, i.e. Quark already scopes stock per
organisation, which is the M33 T33.5 direction.

**Refuse:**

| Anti-pattern                                | Evidence                                                                                                                                        | Our rule                                                                                                                                                                                                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴 **Quantity and money in floating point** | `market_inventory_logs.alter` is `float(15,2)`; `fee`, `price` and `equivalent_fee` are all `float(15,2)`; `market_units.ratio` is `float(9,4)` | This repo already settled it: money is **integer minor units**. A stock ledger whose balance is a sum of floats cannot reconcile exactly, which defeats the ledger's entire purpose. Quantities are integers in a declared unit; money stays minor units. |
| 🔴 **A serial item is a boolean**           | `market_inventory_uniques` is `ware_id`, `code`, `used(bool)` and nothing else                                                                  | No state machine, no order link, no acquisition data, no provenance. #60 wants condition, state, acquisition and certificate documents — the precedent is the floor to clear, not the model to copy.                                                      |

## Entry criteria

- [ ] M35 T35.1 merged — option definitions must not become a bespoke attribute system.
- [ ] **Owner decision before T38.1a:** does this product need variants and quantities now? The
      current one-of-one model is deliberate and correct for the original domain. This is the
      milestone that changes it.
- [ ] Owner approves this breakdown.

## Exit criteria — the milestone DoD

1. Every existing product gets exactly one implicit unit carrying today's values, and **every existing
   endpoint, cart line, order line and reservation behaves identically** — proved by the pre-existing
   suite passing unmodified.
2. A physical item is a row, with its serial, state and provenance; an order line records which one.
3. No path changes stock without writing a movement — enforced by a single write point, not review.
4. The derived figure reconciles against the ledger exactly, with a command that reports drift.
5. Thresholds warn and stop, and an alert fires once rather than on every order.
6. Green gate on every commit; no AI trace.

## Task dependency order

```
T38.1a ─→ T38.1b ─→ T38.1c ─→ T38.1d
             │
             ├─→ T38.3a ─→ T38.3b ─→ T38.3c
             │                │
             │                ├─→ T38.2a ─→ T38.2b
             │                ├─→ T38.4a
             │                └─→ T38.5a ─→ T38.5b
             └─→ T38.6a
```

## Effort roll-up

| Group                 | Sub-tasks | Effort |
| --------------------- | --------- | ------ |
| T38.1 sellable units  | 4         | XL     |
| T38.2 serial items    | 2         | M      |
| T38.3 movement ledger | 3         | L      |
| T38.4 thresholds      | 1         | S      |
| T38.5 composites      | 2         | L      |
| T38.6 waitlist        | 1         | M      |
| **Total**             | **13**    | **XL** |

---

### T38.1a — Units of measure `effort:S` · deps: none

**Goal / why:** Before variants, the vocabulary. Selling by weight, length or volume needs a declared
unit with a conversion ratio — the thing `market_units` has and our plan omitted entirely.

**Personas:** 🗄️ Data · 💰 Finance · 📊 Product

**Current state:** Nothing. Quantity is implicitly "one piece", and there is no quantity column
anywhere in commerce — `OrderLine` and `CartLine` both lack one, as D38.1 says correctly. (An
earlier draft of this line claimed `OrderLine.quantity` already existed; it never did. Corrected by
the owner, 2026-08-30.)

**Target state:** `UnitOfMeasure(concept, key, name, ratioToBase, decimals)` — `concept` groups units
that convert (weight: g, kg, lb), `ratioToBase` as an **exact decimal, not a float**, and `decimals`
declaring how many fractional places are meaningful. Seeded with `piece` as the base so existing
behaviour is the default.

**Affected files (likely):** `prisma/schema.prisma` + migration, `prisma/seed/commerce.ts`.

**Sub-tasks:**

- [ ] Model + seed (`piece`, plus a weight concept as the worked example).
- [ ] Conversion helper within a concept; refusing cross-concept conversion.
- [ ] `ratioToBase` as `Decimal`, never `Float`.

**Acceptance Criteria (AC):**

1. Given two units of one concept, then conversion is exact — asserted with a value that a float would
   round (e.g. 0.1 kg + 0.2 kg).
2. Given units of different concepts, then conversion is refused with a keyed error.
3. Given the schema, then no quantity or ratio field is a `Float` — asserted by a schema test.
4. Given the seed, then `piece` exists with ratio 1 and is the default for every existing product.
5. Given `decimals`, then a quantity with more precision than declared is refused at write time.
6. Given any quantity column in the schema, then its type is `Int` and it counts the unit's smallest
   declared increment (D38.1) — asserted by the same schema test that forbids `Float`. `Decimal` is
   permitted for `ratioToBase` and forbidden for quantities.
7. Given a conversion within a concept, then the result lands exactly on an integer in the target
   unit's increment, or the conversion is refused with a keyed error naming both units — a
   conversion that would round is a refusal, never a rounded answer.
8. Given `piece` (`decimals = 0`), then a fractional quantity is refused, so a one-of-one instance
   behaves exactly as it does today with no configuration.

**Definition of Done (DoD):**

- [ ] All ACs verified; the schema test present
- [ ] Green gate; no AI trace

**Test notes:** AC1 and AC3 exist specifically to prevent the precedent's float choice. Write them first.

**Risks / edge cases:** decimal quantities interact with price-per-quantity (T38.1c). Decide rounding
once, here.

---

### T38.1b — The ProductUnit model and the implicit unit `effort:L` · deps: T38.1a

**Goal / why:** Separate "the thing you browse" from "the thing you buy" — while guaranteeing a
one-of-one shop cannot tell the difference.

**Personas:** 🗄️ Data (the widest blast radius in commerce) · 📊 Product · 💰 Finance

**Current state:** A product is a content `Entry` of a product-kind type; commerce attributes resolve
through the M29 sale-rules panels (`general.panel.ts`, `inventory.panel.ts`, `product-code.panel.ts`,
`digital.panel.ts`). Identity is `Entry.reference`, unique per shop. Price is `EntryPrice` layered by
`price-resolver.ts`. Availability is a state on the entry with `Reservation` holding it.

**Target state:** `ProductUnit(entryId, code, optionValues, unitOfMeasureId, dimensions, weight,
availability, quantity?)`. **Every existing product gets exactly one implicit unit** carrying today's
values; the entry stays the editorial and SEO surface.

**Affected files (likely):** `prisma/schema.prisma` + a wide migration, `src/services/catalog/*`,
`src/repositories/catalog/*`.

**Sub-tasks:**

- [ ] Model + migration creating one unit per existing product entry from its current values.
- [ ] Physical facts on the unit: height, width, length, weight, plus a `fragile` flag
      (the precedent's `breakable` — shipping needs it).
- [ ] `Entry.reference` becomes the unit's default code. Uniqueness does **not** move to the unit:
      #533 already moved it into `EntryFieldClaim`, keyed per translation group, and duplicating it
      on the unit would make a product carrying a code untranslatable again. Corrected by the owner,
      2026-08-30; see D38.5.
- [ ] Keep the sale-rules panels as the editing surface; they now write to the unit.

**Acceptance Criteria (AC):**

1. Given the migration on an existing shop, then every product has exactly one unit carrying its
   current code, price basis, dimensions and availability, and **the pre-existing suite passes
   unmodified**.
2. Given a one-of-one shop after this task, then no public payload changes — asserted by a
   byte-identical snapshot of the catalog and product-detail responses.
3. Given a product with three units, then each carries its own code and availability.
4. Given a unit code, then it is unique per shop **through `EntryFieldClaim`, which already
   guarantees it** — the unit adds no unique index of its own, and the old `Entry.reference`
   uniqueness is not duplicated (D38.5).
5. Given `inventory_one_of_one`, then it continues to behave exactly as it does today.
6. Given a unit deleted while referenced by an order line, then it is refused.
7. **Before the first schema change**, capture the byte-identical payload snapshot from `main` and
   commit it as a fixture (D38.4). A golden master captured after the change proves nothing. Any diff
   in it thereafter is a defect in this milestone, never an expected consequence of it.

**Definition of Done (DoD):**

- [ ] All ACs verified; AC1 and AC2 are the upgrade-safety proof
- [ ] Migration proved on a copy of the dev database
- [ ] Green gate; no AI trace

**Test notes:** AC2's byte-identical snapshot is the strongest available proof that a one-of-one shop
is unaffected. Capture it before the migration.

**Risks / edge cases:** this is the widest migration in commerce. Every consumer of `Entry.reference`
must be found before the uniqueness moves.

---

### T38.1c — Options, price-per-quantity and resolution `effort:L` · deps: T38.1b

**Goal / why:** What distinguishes one unit from another, and how it is priced — including the
per-quantity case the precedent's `fee_unit` solves.

**Personas:** 📊 Product · 💰 Finance · 🌐 API

**Current state:** `EntryPrice` + `PriceList` + `CustomerGroup` + `Campaign` resolved by
`src/services/catalog/price-resolver.ts`. No option concept exists.

**Target state:** Option definitions **from the M35 field registry** — not a bespoke attribute system.
`priceQuantity` on the unit (price per N of the declared unit, i.e. `fee_unit`). The price resolver
resolves against the unit, keeping the existing layering.

**Affected files (likely):** `src/services/catalog/price-resolver.ts`, `src/services/fields/`,
`src/models/catalog/*.schemas.ts`.

**Sub-tasks:**

- [ ] Option definitions per product-kind content type, drawn from the registry.
- [ ] `priceQuantity` + `unitOfMeasureId`; display price derived, not stored twice.
- [ ] Price resolution against the unit, preserving list/group/campaign layering.
- [ ] Rounding rule for per-quantity prices, decided once and documented.

**Acceptance Criteria (AC):**

1. Given a unit priced at 12.00 per 1000 g, when 250 g is added, then the line total is exactly 3.00 —
   computed in minor units with the documented rounding, asserted to the minor unit.
2. Given the existing price layering, then a unit resolves the same price the entry does today for a
   one-unit product.
3. Given options from the registry, then no bespoke attribute table exists — asserted by a schema test.
4. Given two units differing only by option values, then each resolves its own price override.
5. Given a rounding boundary, then the documented rule applies and is asserted at the half-unit.

**Definition of Done (DoD):**

- [ ] All ACs verified; rounding documented
- [ ] Green gate; 💰 finance lens applied; no AI trace

**Test notes:** AC1 is the one that catches a float creeping back in.

**Risks / edge cases:** per-quantity pricing plus tax plus a discount is where rounding errors
compound. Round once, at the documented point.

---

### T38.1d — Carts, reservations and order lines on the unit `effort:L` · deps: T38.1c

**Goal / why:** Carry the unit through the purchase path, keeping the current guarantees intact.

**Personas:** 🗄️ Data · 💰 Finance · 🔒 Security

**Current state:** `Reservation.productEntryId → Entry`, with a partial unique index enforcing at most
one active hold per product. Cart lines and `OrderLine` reference the product entry and snapshot the
reference at sale time.

**Target state:** All three reference the unit. The one-of-one guarantee is preserved as the natural
special case — a product with one unit behaves exactly as now.

**Affected files (likely):** `prisma/schema.prisma` + migration, `src/services/cart/*`,
`src/services/checkout/checkout.service.ts`, `src/repositories/order/order.repository.ts`.

**Sub-tasks:**

- [ ] Migrate `Reservation`, cart lines and `OrderLine` to reference the unit; backfill to the implicit unit.
- [ ] Keep the partial unique index semantics for one-of-one units.
- [ ] Preserve the existing order-line snapshot fields.

**Acceptance Criteria (AC):**

1. Given a one-of-one unit, then at most one active reservation exists — the current partial unique
   index guarantee, asserted by a concurrent-reserve test.
2. Given the migration, then existing carts, reservations and orders resolve to the implicit unit and
   the pre-existing suite passes unmodified.
3. Given a quantity-bearing unit, then several reservations may coexist up to the available quantity.
4. Given a reservation, then it holds a specific unit, and for a serial-tracked unit a specific item
   (T38.2b).
5. Given an order line, then its existing snapshot fields are unchanged and a unit id is added
   alongside.
6. Given a cart, then a product may appear once with a quantity rather than once per unit — the
   existing `@@unique([cartId, productEntryId])` is REPLACED, not dropped, and the replacement keeps
   a product from occupying two lines of the same cart (D38.1).

**Definition of Done (DoD):**

- [ ] All ACs verified; AC1 exercised concurrently, per the BUG-WALLET-02 lesson
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 must be a real concurrency test with forced ordering — BUG-WALLET-02 showed a
probabilistic test proves nothing.

**Risks / edge cases:** the check-then-act pattern that produced BUG-WALLET-02 lives in this exact
area. Reserve inside a lock, never read-then-decide.

---

### T38.3a — The movement vocabulary and reasons `effort:S` · deps: T38.1b

**Goal / why:** Decide the kinds and let an operator define reasons beneath them — the precedent's
`market_inventory_change_reasons`, proven over years.

**Personas:** 💰 Finance · 📊 Product · 🗄️ Data

**Current state:** Nothing. Availability moves by guarded conditional update and the transition is not
recorded.

**Target state:** A declared kind vocabulary — `stock_in`, `sold_out`, `returned_in`,
`returned_to_supplier`, `written_off`, `adjustment` — plus `StockReason(kind, key, name)` rows an
operator manages, so "damaged" and "lost" are distinguishable without a deploy.

**Affected files (likely):** `prisma/schema.prisma`, new `src/services/inventory/movement-kinds.ts`,
`prisma/seed/commerce.ts`.

**Sub-tasks:**

- [ ] Kind vocabulary as a typed constant; each kind declares its sign (in / out / either).
- [ ] `StockReason` rows with admin CRUD, seeded with sensible defaults.
- [ ] Document each kind's meaning so a seventh is not invented casually.

**Acceptance Criteria (AC):**

1. Given a kind, then its sign is declared and a movement contradicting it is refused.
2. Given a reason, then it belongs to exactly one kind, and using it under another is refused.
3. Given a seeded reason set, then an operator may add to it without a deploy.
4. Given a reason in use, then deleting it is refused with a keyed 409.
5. Given the vocabulary, then it is a typed constant — an unknown kind is a compile error.
6. Given the movement vocabulary, then every reason is declared in one registry with the milestone
   that added it, and a movement written with an undeclared reason is refused at the write rather
   than stored and filtered later.

**Definition of Done (DoD):**

- [ ] All ACs verified
- [ ] Green gate; no AI trace

**Test notes:** AC1 is what stops a "written off" movement quietly increasing stock.

**Risks / edge cases:** an unbounded kind vocabulary makes reporting meaningless. Kinds are code;
reasons are data.

---

### T38.3b — The append-only ledger and the single write point `effort:L` · deps: T38.3a

**Goal / why:** Make the current figure a total that reconciles rather than a number someone edited.
The rule that gives it force is that **no path may change stock without a movement**.

**Personas:** 💰 Finance (stock is an asset; movements are its journal) · 🗄️ Data · 🔒 Security

**Current state:** `Reservation` rows persist with `status` and `releasedAt`, so holds have a partial
history; `OrderEvent` records order-side facts. Neither is a stock ledger.

**Target state:** `StockMovement(unitId, itemId?, quantity, kind, reasonId, actorId, documentType,
documentId, unitCostMinor?, note, occurredAt)` — append-only, **integer quantities in the declared
unit and money in minor units**. One `recordMovement()` write point; the cached figure on the unit is
derived.

**Affected files (likely):** `prisma/schema.prisma` + migration, new `src/services/inventory/ledger.ts`,
every path that changes availability.

**Sub-tasks:**

- [ ] Model + indexes on `(unitId, occurredAt)`; immutability enforced (no update, no delete).
- [ ] `recordMovement()` as the only writer, inside the same transaction as the state change.
- [ ] Route every existing availability change through it: reserve, sale, release, expiry,
      cancellation, refund, manual edit, import.
- [ ] A meta-test: no code changes availability without going through it.

**Acceptance Criteria (AC):**

1. Given any movement, then it is immutable — update and delete are refused at the service and the
   row has no mutable path, asserted directly.
2. Given a correction, then it is a **compensating entry**, never an edit — asserted by attempting an
   edit and having it refused.
3. Given every existing availability path, then each writes exactly one movement — asserted per path.
4. Given a movement and its state change, then they are in one transaction; a failure leaves neither.
5. Given a new path that changes availability without `recordMovement()`, then the meta-test fails
   naming it.
6. Given quantities, then they are integers in the unit's declared measure — no float appears in the
   ledger, asserted by a schema test.
7. Given any ledger row, then `stockLocationId` is NOT NULL (D38.3) — an append-only ledger cannot be
   back-filled with a dimension it never recorded, so the column exists from the first row or the
   history is permanently location-less. Asserted by a schema test, not by convention.
8. Given a movement, then its organisation is reached through its product and never stored beside it
   (D38.3) — `scoped-tables.ts` classifies `StockMovement` as inheriting, and a second column that
   could disagree with its parent is the failure mode that rule exists to prevent.

**Definition of Done (DoD):**

- [ ] All ACs verified, one per existing availability path
- [ ] Green gate; 💰 finance lens applied; 🔒 security cleared; no AI trace

**Test notes:** AC3 is a matrix — enumerate the paths from the code, not from memory.

**Risks / edge cases:** a movement written outside the state change's transaction produces a ledger
that disagrees with reality. One transaction, always.

---

### T38.3c — Derived balance and reconciliation `effort:M` · deps: T38.3b

**Goal / why:** "Why is this showing two when we counted one" must be answerable.

**Personas:** 💰 Finance · ⚙️ DevOps · 🗄️ Data

**Current state:** N/A.

**Target state:** The cached figure on the unit, recomputed from the ledger by a reconciliation
command that reports drift rather than silently fixing it.

**Affected files (likely):** `src/services/inventory/ledger.ts`, a CLI script, a scheduled job.

**Sub-tasks:**

- [ ] Derived balance = sum of movements; cached on the unit and busted on write.
- [ ] `npm run inventory:reconcile` reporting drift per unit.
- [ ] A scheduled reconciliation with an ops alert on drift.

**Acceptance Criteria (AC):**

1. Given a ledger, then the derived balance equals the cached figure for every unit — drift is zero on
   a healthy database.
2. Given deliberately injected drift, then reconciliation reports it and **does not silently correct
   it** — a silent fix hides the bug that caused it.
3. Given reconciliation, then it is read-only by default and correction is an explicit flag.
4. Given a correction, then it is applied as a compensating movement with a reason, attributed to the
   operator.
5. Given drift detected by the scheduled job, then an ops alert fires once per unit per window.

**Definition of Done (DoD):**

- [ ] All ACs verified; the injected-drift test present
- [ ] Green gate; 💰 finance lens applied; no AI trace

**Test notes:** AC2 is the important one — a self-healing reconciler destroys the evidence.

**Risks / edge cases:** reconciling a large catalogue is a full ledger scan. Batch it.

---

### T38.2a — InventoryItem `effort:M` · deps: T38.3b

**Goal / why:** Track the physical thing, not just the count. A year later someone will ask which item
a given order contained, and today the answer is not recorded anywhere.

**Personas:** 🗄️ Data · 📊 Product (authentication, provenance) · 💰 Finance

**Current state:** Uniqueness is a _mode_ (`inventory_one_of_one`) plus `Entry.reference` as the
product code. There is no record of a physical unit as such, and `OrderLine` snapshots the reference —
preserving _what_ was bought, not _which one_.

**Target state:** `InventoryItem(unitId, serial, state, condition, acquiredAt, acquisitionCostMinor,
note)` with its **own attachment group** (M36 T36.2) for certificates and provenance documents. A
one-of-one product resolves to exactly one item, so today's behaviour is the natural special case.

**Affected files (likely):** `prisma/schema.prisma` + migration, new `src/services/inventory/items.ts`.

**Sub-tasks:**

- [ ] Model with a real state enum — available · reserved · sold · withdrawn — not a boolean.
- [ ] Serial unique per shop; certificate documents via an attachment group.
- [ ] Migration creating one item per existing one-of-one product.

**Acceptance Criteria (AC):**

1. Given an existing one-of-one product, then the migration creates exactly one item in the state
   matching its current availability, and the pre-existing suite passes unmodified.
2. Given an item, then its state changes only through a movement (T38.3b) — no direct state write.
3. Given a serial, then it is unique per shop and a duplicate is refused with a keyed 409.
4. Given a withdrawn item, then it is excluded from availability but retained for history.
5. Given the model, then `state` is an enum with the four documented values — not a boolean, which is
   the precedent's limitation.
6. Given a seeded instance, then exactly one `StockLocation` exists per organisation, keyed
   `default`, and it is non-deletable while any movement references it — location MANAGEMENT
   (transfers, per-location thresholds, an operator surface) is explicitly out of M38's scope.

**Definition of Done (DoD):**

- [ ] All ACs verified; AC5 asserted at schema level
- [ ] Green gate; no AI trace

**Test notes:** AC2 ties items to the ledger so an item cannot drift from its movements.

**Risks / edge cases:** an item's state and its unit's balance must agree; the ledger is the single
source that keeps them together.

---

### T38.2b — Binding items to sales, and serial lookup `effort:M` · deps: T38.2a

**Goal / why:** Reserve and sell a _specific_ item, and be able to look one up later.

**Personas:** 📊 Product · 💰 Finance · 🔒 Security

**Current state:** `OrderLine` snapshots the reference at sale time.

**Target state:** Reservations and order lines record the item id alongside the existing snapshot. A
serial lookup resolves provenance, **subject to what the instance chooses to disclose**.

**Affected files (likely):** `src/services/checkout/checkout.service.ts`,
`src/repositories/order/order.repository.ts`, new public verification route.

**Sub-tasks:**

- [ ] Item binding on reserve and on sale.
- [ ] Operator serial lookup, permission-gated.
- [ ] Optional public verification endpoint with a per-instance disclosure setting.

**Acceptance Criteria (AC):**

1. Given a sold serial-tracked unit, then the order line records which item, and it is recoverable a
   year later.
2. Given a public verification endpoint, then it discloses only the fields the instance's setting
   permits — asserted per field.
3. Given verification disabled, then the endpoint 404s and does not confirm the serial's existence.
4. Given an unknown serial, then the response is identical to a known-but-undisclosed one — no
   enumeration oracle.
5. Given a returned item (M40), then it can be bound back to available with a movement.

**Definition of Done (DoD):**

- [ ] All ACs verified; the enumeration case asserted
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC4 is the security case — a verification endpoint is a serial oracle unless it is
designed not to be.

**Risks / edge cases:** provenance data may be commercially sensitive; disclosure is per instance, and
closed by default.

---

### T38.4a — Thresholds and alerts `effort:S` · deps: T38.3c

**Goal / why:** Warn before a stockout and stop before going negative. Two thresholds, and an alert
that fires once rather than on every order.

**Personas:** 📊 Product · 🔔 Notifications · ⚙️ DevOps

**Current state:** Nothing — a one-of-one piece cannot run low. `src/services/commerce/ops-alerts.service.ts`
and the notification event registry exist and should be reused rather than duplicated.

**Target state:** `lowStockThreshold` (warn) and `stopSellThreshold` (refuse) per unit; the alert hangs
off the existing ops-alert path with dedupe.

**Affected files (likely):** `src/services/commerce/ops-alerts.service.ts`,
`src/services/inventory/ledger.ts`.

**Sub-tasks:**

- [ ] Two thresholds on the unit, defaulting to off.
- [ ] Stop-sell enforced at reserve, not only at checkout.
- [ ] 🔔 Low-stock ops alert, deduped per unit per window using the existing dedupe key mechanism.

**Acceptance Criteria (AC):**

1. Given stock crossing the low threshold, then exactly one alert fires per unit per window — asserted
   by placing several orders and counting one notification.
2. Given stock at the stop-sell threshold, then a reserve is refused with a keyed 409 — at reserve,
   not at checkout.
3. Given thresholds unset, then behaviour is exactly as today.
4. Given stock recovering above the threshold and falling again, then a new alert fires.
5. Given the alert, then it uses the existing ops-alert path, not a second alerting mechanism.

**Definition of Done (DoD):**

- [ ] All ACs verified; the dedupe asserted by count
- [ ] Green gate; no AI trace

**Test notes:** AC1 is the whole point — an alert per order is noise that gets muted.

**Risks / edge cases:** stop-sell must be enforced inside the reserve lock, or two concurrent
customers both pass it.

---

### T38.5a — Composite units and derived availability `effort:L` · deps: T38.3b

**Goal / why:** A gift set's availability depends on its components — the precedent's
`market_inventory_dependencies` with a ratio.

**Personas:** 📊 Product · 🗄️ Data

**Current state:** Nothing. Each product's availability is independent.

**Target state:** `UnitComponent(parentUnitId, componentUnitId, quantity)`; a composite's availability
is derived as the minimum over `floor(componentAvailable / quantity)`.

**Affected files (likely):** `prisma/schema.prisma` + migration, `src/services/inventory/composites.ts`.

**Sub-tasks:**

- [ ] Model with an integer quantity per component (not the precedent's float ratio).
- [ ] Derived availability with a depth cap and a cycle guard.
- [ ] Selling a composite writes movements for each component.

**Acceptance Criteria (AC):**

1. Given a set of 2×A and 1×B with A=5 and B=1, then the composite's availability is 1.
2. Given a composite sold, then movements are written for each component in one transaction.
3. Given a cycle in the component graph, then the definition is refused at write time.
4. Given nesting beyond the cap, then it is refused.
5. Given a component out of stock, then the composite is unavailable without a separate flag.

**Definition of Done (DoD):**

- [ ] All ACs verified; the cycle guard proved
- [ ] Green gate; no AI trace

**Test notes:** AC3's cycle guard must run at write time — a cycle discovered at read time is an
infinite loop in a request.

**Risks / edge cases:** derived availability over a deep graph is a per-request cost. Cap the depth and
cache the result.

---

### T38.5b — Composites in cart, checkout and reservation `effort:M` · deps: T38.5a

**Goal / why:** A composite must reserve its components, or two customers can both buy the last one.

**Personas:** 🔒 Security · 💰 Finance

**Current state:** N/A.

**Target state:** Reserving a composite reserves each component atomically; releasing releases them.

**Affected files (likely):** `src/services/cart/*`, `src/services/checkout/checkout.service.ts`.

**Sub-tasks:**

- [ ] Component reservation inside one transaction and one lock ordering.
- [ ] Partial-failure rollback.
- [ ] Release and expiry cascade.

**Acceptance Criteria (AC):**

1. Given two concurrent composite reservations for the last components, then exactly one succeeds —
   asserted with **forced ordering**, not a race.
2. Given one component unavailable, then the whole reservation fails and none is held.
3. Given a released composite reservation, then every component is released.
4. Given expiry, then the cascade applies.
5. Given lock ordering, then it is deterministic — components locked in a fixed order to avoid deadlock.

**Definition of Done (DoD):**

- [ ] All ACs verified; AC1 deterministic
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 and AC5 together are the BUG-WALLET-02 lesson applied before the fact.

**Risks / edge cases:** multi-row locking without a fixed order deadlocks under load — exactly what CI
is currently showing on the TRUNCATE path.

---

### T38.6a — Back-in-stock waitlist `effort:M` · deps: T38.1b

**Goal / why:** Capture demand for something unavailable, and tell the customer when it returns.

**Personas:** 📊 Product · 🔔 Notifications · 🔒 Security

**Current state:** Nothing. The M18 album lead flow is the nearest precedent for capturing an
address against a record with consent.

**Target state:** `StockWaitlistEntry(unitId, email, userId?, locale, consentAt, notifiedAt)`, notified
once when the unit becomes available.

**Affected files (likely):** `prisma/schema.prisma` + migration, new `src/services/inventory/waitlist.ts`,
`src/services/notifications/events/*`.

**Sub-tasks:**

- [ ] Model + public join endpoint, rate-limited, with consent captured.
- [ ] 🔔 Notify on restock, once per entry, in the subscriber's locale.
- [ ] Unsubscribe, and inclusion in the GDPR export.

**Acceptance Criteria (AC):**

1. Given a restock, then each waiting subscriber is notified exactly once, in their locale.
2. Given a subscriber already notified, then a second restock does not re-notify unless they rejoin.
3. Given the join endpoint, then it is rate-limited and does not disclose whether the address is
   already registered.
4. Given a GDPR export or erasure, then waitlist entries are included.
5. Given a restock of 1 unit with 50 waiting, then the documented policy applies (notify all, or the
   first N) and is tested.
6. Given a restock of N units and more than N waiters, then exactly N are notified, chosen by
   subscription time ascending (D38.2) — asserted with a forced ordering, never a timing race.
7. Given a notified waiter who has not bought when `waitlist_claim_window_hours` elapses, then the
   next unnotified waiter is notified, and the setting's default is 24.
8. Given a waiter who is notified, then they remain on the waitlist — only a purchase or an
   unsubscribe removes them, so a second restock reaches whoever the first could not.
9. Given a restock of N units and fewer than N waiters, then every waiter is notified exactly once
   and no notification is sent twice for one restock event.

**Definition of Done (DoD):**

- [ ] All ACs verified; the notify-once assertion by count
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC5 is a product decision with a real consequence — 50 notifications for one unit is a
race the customers lose.

**Risks / edge cases:** the waitlist holds addresses of people who may have no account; consent and
erasure must be handled from the start.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-38.1 — Stock by location, the FEATURE:** superseded in part by D38.3, and the split matters.
  M38 now creates the AXIS — a `StockLocation` table, one seeded `default` row per organisation, and a
  NOT NULL `stockLocationId` on every ledger row — because an append-only ledger cannot be back-filled
  with a dimension it never recorded. What remains an idea is the FEATURE built on that axis:
  transfers between locations, per-location thresholds, per-location availability on the storefront,
  and an operator surface for any of it · target M39 · effort L.
- **IDEA-38.2 — Cost of goods on the movement:** the precedent carries `fee`, `price` and
  `equivalent_fee` on every inventory log, making the ledger double as a COGS journal. Valuable for
  M43 reporting; a deliberate scope decision · target M43 · effort M.
- **IDEA-38.3 — Supplier and purchase orders:** `stock_in` movements imply a source. Without it,
  "returned to supplier" has no supplier · target M39 · effort L.
- **IDEA-38.4 — Stocktake mode:** count physical stock and let the system generate the adjusting
  movements, rather than editing figures · target M38 follow-up · effort M.
- **IDEA-38.5 — `sale_period` / seasonal availability:** the precedent has `sale_period` on the ware —
  a unit available only in a date window, without unpublishing the product · target M38 follow-up · effort S.
- **IDEA-38.6 — Fragile/oversize shipping rules:** the `fragile` flag and dimensions from T38.1b feed
  shipping rate selection, which today ignores them · target M39 · effort M.
- **IDEA-38.7 — Serial-based warranty registration:** a customer registers a serial to claim warranty;
  the item row already carries provenance · target M40 · effort M.
- **IDEA-38.8 — Waitlist tiering by customer value:** notify high-value or loyalty customers first
  rather than purely first-come-first-served. The waitlist tools report it converting measurably
  better, and D38.2 still chose FCFS: an instance with no loyalty concept has nothing to tier BY, and
  a value ranking invented for this one feature would be a second customer-segmentation scheme
  nobody else reads · target after a loyalty or segmentation milestone exists · effort M.

## Decisions taken, 2026-08-29

Every open question this document ended with is answered here, and each answer is folded into the
task it affects as a numbered acceptance criterion. A session building M38 should not have to decide
any of this in a worktree.

### D38.1 — Quantity is an INTEGER in the unit's declared increment. Never a float, never a decimal.

The repository already settled this argument once, for money: `unitPriceCents`, `netCents`,
`taxCents` are all `Int`. Quantity is the same kind of value and gets the same treatment — an integer
counted in the smallest increment the unit declares, with `UnitOfMeasure.decimals` saying where the
point sits. 0.5 kg under a gram-increment unit is `500`.

Three reasons, in the order that decided it:

1. **The ledger's only purpose is to reconcile exactly.** Integers reconcile by construction. A
   `Decimal` column would too, but Prisma hands JavaScript a `Decimal` object, and every arithmetic
   site then depends on nobody reaching for `+` or `JSON.stringify`. Integers cannot be got wrong
   that way.
2. **There is nothing to migrate.** `OrderLine` and `CartLine` have no quantity column at all today —
   the one-of-one model is total, down to `@@unique([cartId, productEntryId])`. M38 introduces
   quantity from nothing, so the cheap choice and the correct choice are the same choice, once.
3. **The mature precedent agrees on the shape.** IBM/HCL Commerce declares decimal places per
   quantity unit and rounds to it before an inventory check, rather than carrying arbitrary
   precision into stock arithmetic.

`ratioToBase` stays an exact `Decimal` (Postgres `numeric`), because a ratio is not a count. A
conversion within a concept must land exactly on an integer in the target unit's increment, or it is
refused — that is what makes AC1's `0.1 kg + 0.2 kg` exact rather than nearly exact.

**Folded into:** T38.1a AC6-AC8, T38.1d AC7.

### D38.2 — A restock notifies FCFS, at most as many waiters as there are units.

Notifying every waiter when there is less stock than waiters guarantees that most of them arrive to
find it gone; the industry's own writing on this is blunt that 500 notifications for 20 units
produces 480 disappointed customers. The fair option, and the one the waitlist tools converged on,
is to notify as many subscribers as there are units and leave the rest queued for the next restock.

So: **first-come-first-served by subscription time, batch size = units available, no reservation.**
A notified waiter who does not buy within `waitlist_claim_window_hours` (a setting, default 24)
frees the slot and the next batch is notified. Waiters are not removed by being notified — only by
buying or unsubscribing — so a second restock reaches the people the first one could not.

Deliberately NOT done: tiering by customer value. It measurably converts better and it is the wrong
default for an instance that has no loyalty concept yet; it is recorded as IDEA-38.8 instead.

**Folded into:** T38.6a AC6-AC9.

### D38.3 — Stock carries a location from the first row. Organisation scope is inherited, not a column.

They are two axes and the precedent conflates them, which is the reason the question was asked.

**Organisation:** inherited, never its own column. M33's rule in `scoped-tables.ts` is explicit that
a second source of truth which can disagree with its parent is worse than a join — a movement
belongs to the organisation its product does, by construction.

**Location:** a `StockLocation` model, and `StockMovement.stockLocationId` **NOT NULL from the first
row**, with one `default` location seeded per organisation. This is the one place where deferring is
not cheap: the ledger is append-only, so a dimension it never recorded cannot be back-filled later
by definition. The history would be permanently location-less. Creating the axis now costs one table
and one seeded row; skipping it costs the ability to ever answer "where was this stock".

Location _management_ — transfers, per-location thresholds, an operator UI — is NOT in M38. The axis
exists; the feature is a later milestone.

**Folded into:** T38.3a AC7, T38.3b AC9-AC10, T38.2a AC8.

### D38.5 — Stock binds to the translation GROUP, never to the entry row. (owner, 2026-08-30)

Asked from the worktree during the build, because T38.1b's premise turned out to be stale: it says
"uniqueness moves to the unit", but #533 had already deleted `entries_product_reference_unique` and
moved reference uniqueness into `EntryFieldClaim`, keyed `[organizationId, fieldKey, value]` and
carrying `translationGroupId`. Reference uniqueness was ALREADY a per-group fact.

**The argument that decides it is physical, not architectural.** A translation group is one product
written in several languages; the unit on the shelf is one object. If the `en` row and the `fa` row
each carried their own stock, selling from both would sell the same physical item twice — and it
would surface as a ledger that does not reconcile, which is the one thing the ledger exists to do.

So `ProductUnit` binds to the translation group. It carries its own `organizationId` and
`translationGroupId` and has **no foreign key to `entries`** — exactly the shape `EntryFieldClaim`
already has, and for exactly the same reason: the row belongs to a group, not to any one of the rows
in it.

`Entry.data.availability` stays per row, and stays a DISPLAY PROJECTION derived from the group's
stock rather than an independent fact. That is what keeps exit criterion 1 true — a one-of-one shop
sees no difference — while removing the double-sell. The projection is written to every sister in
the same transaction as the movement that caused it.

**Folded into:** T38.1b (the unit's identity), T38.1d (the projection reaches every sister).

### D38.4 — The one-of-one reversal is approved, and its guard is the exit criterion already written.

T38.1b's existing criterion — a one-of-one shop cannot tell this shipped, proved by a byte-identical
payload snapshot — is what makes the change safe, and it is testable rather than aspirational. Build
it. Capture the snapshot from `main` BEFORE the first schema change, commit it as a fixture, and
treat any diff as a defect rather than an expected consequence.

**Folded into:** T38.1b AC1 (restated as a golden-master obligation with the capture ordered first).

## Risks & open questions

1. 🔴 **This milestone changes a deliberate design decision.** The one-of-one model is correct for the
   original domain, not an oversight. T38.1b's exit criterion — a one-of-one shop cannot tell this
   shipped, proved by a byte-identical payload snapshot — is what makes it safe. **Owner gate before
   T38.1a.**
2. **The concurrency here is the same shape as BUG-WALLET-02.** Reserve, stop-sell and composite
   reservation are all check-then-act over a shared resource. Every one of them is specified with a
   **forced-ordering** test, because that bug proved a probabilistic test proves nothing.
3. **No floats.** The precedent uses `float` for quantity, price, fee and ratio. This repo settled on
   integer minor units, and a ledger of floats cannot reconcile exactly — which is the ledger's only
   purpose. Two schema tests enforce it.
4. **Open question:** are quantities ever fractional? T38.1a supports decimals in a declared unit, but
   if the answer is "always whole pieces", the model simplifies considerably.
5. **Open question:** on restock with fewer units than waiters, notify everyone or the first N? A real
   product decision with a customer-experience cost either way.
6. **Open question:** does stock scope per organisation (M33 T33.5) or per location, or both? The
   precedent conflates them; they are different axes.

## Corrections from the build, 2026-08-29

Three things in this document did not survive contact with the code. They are recorded here rather
than edited into the tasks above, so the difference between what was planned and what was found stays
visible.

1. **T38.1b's uniqueness premise is stale.** It says "`Entry.reference` becomes the unit's default
   code; uniqueness moves to the unit", and AC4 says the old uniqueness must not be duplicated. But
   #533 had already deleted `entries_product_reference_unique` and moved reference uniqueness into
   `entry_field_claims`, keyed per TRANSLATION GROUP — because a product's sisters are the same
   product and share one code. A shop-wide unique on `product_units.code` would therefore have
   reintroduced the exact bug #533 fixed, and not hypothetically: the dev seed carries `DEMO-001` on
   both an `en` and a `fa` row. **As built:** the unit hangs off the entry ROW, `code` carries no
   unique index, and the claim table remains the one place a code is made unique.

   **Answered by the owner on 2026-08-30 as D38.5:** stock binds to the translation GROUP. Two
   rows describing one product cannot each hold the same physical object, and letting them would
   sell it twice. `data.availability` stays per row as a display projection derived from the group's
   stock, so a one-of-one shop still sees no difference.

2. **T38.3b's "route every existing availability change through it" is too broad.** Its sub-task
   list names "reserve, sale, release, expiry, cancellation, refund, manual edit, import". Reserving
   a piece does not move it: the goods are still on the shelf, and a ledger row there would make the
   balance disagree with what is physically there. **As built:** movements are written where goods
   actually arrive or leave — sale (`sold_out`) and cancelled sale (`returned_in`) — and holds
   change `availability` only. Exit criterion 3 is still met, and enforced by a meta-test rather
   than by review.

3. **T38.1a's "current state" is wrong.** It says `OrderLine.quantity` is an `Int` defaulting to 1.
   There is no such column; D38.1 says so correctly ("`OrderLine` and `CartLine` have no quantity
   column at all today"). The decisions section was right and the task preamble was not.

One consequence worth recording: because exit criterion 1 says a cart behaves exactly as it did, the
product-level `@@unique([cartId, productEntryId])` was KEPT and a unit-level unique added beside it.
Two variants of one product therefore cannot yet share a basket. Relaxing that is a behaviour change
and wants its own decision — still open.
