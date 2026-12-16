# Milestone M67 — Inventory & Fulfilment Depth (task breakdown)

**Status:** ✅ **MERGED 2026-09-09** — !144, merge commit `93110a0a`, label `breaking-change`.
Six tasks, five issues, `closes-audit verify 144` reports 5 declared · **4 executed · 1 by hand** —
the description's reach ends at position four and **#252 was the fifth** (#699, confirmed again).
Gate 10 of 10: 870 test files, **9,017 tests**.
Approved by the owner 2026-09-05; every decision in this document was answered before a line was
written.

**Deviations from this document, each with its reason:**

- 🔴 **T67.1 — the costing policy is an effective-dated TABLE, not a `Setting` with an override.**
  D67.1 asked for a setting and D67.1a then required an effective date; a `Setting` holds one value
  with no history and so cannot answer "what was the method in March", which is the whole of D67.1a.
  The instance/override semantics survive intact — the root organisation's row IS the instance's
  policy. A second reason: `commerce` is an `INSTANCE_ONLY_GROUP`, so a setting placed where D67.1
  says it belongs could not have been overridden at all.
- 🔴 **T67.2 AC 2 is deliberately NOT met.** Acquisition cost is not importable, because an importer
  derives its columns from a registered EXPORTER and no stock exporter exists. Filed as **#758**
  rather than solved by widening the import layer inside this milestone.
- **T67.5 — #251's premise was half wrong.** `ProductUnit.fragile` existed but nothing read it; the
  column is retired and the flag now lives at the entry's `shipping.fragile`, where the rate engine
  reads it. Migration `20260908240000` carries every value across before dropping the column.
- 🔴 **One task's worth of work was not in this document at all.** The first gate run failed and
  found that `inventory_cost` and `stocktake` were declared in the catalogue and grantable by
  nobody — #691 exactly, with `commerce.margin` answering 403 to every actor including a
  super-admin. Four capabilities and migration `20260908260000` were added in `70e16b1b`. **The
  breakdown should have carried this as a sub-task of T67.1 and T67.4**: a new permission resource
  owes a capability, a migration, and the role spec, and no AC in this document said so.
  **Milestone:** `M67 — Inventory & Fulfilment Depth` (GitLab milestone id 468)
  **Issues:** #247 (cost of goods on the movement), #400 (margin reporting), #249 (stocktake mode),
  #251 (fragile/oversize shipping rules), #252 (serial-based warranty registration)

---

## Recap — the goal, from → to

**The thesis.** M38 built an inventory **ledger** — append-only, signed movements, six declared kinds,
a location on every row from the first one. It records **what moved**. M67 is about the three things a
business asks that a movement log alone cannot answer:

> **what did it cost · what is actually on the shelf · what does it cost to send**

Plus one customer-facing surface (#252) that turns a serial number into something a stranger can ask
about, which is a different kind of task and carries the milestone's sharpest security question.

**From.** A cost column exists and nothing fills it. Margin is unanswerable. Correcting stock means
editing a figure rather than recording why it changed. Shipping reasons about weight and price, and
about nothing else. A serial identifies a piece and only an operator can look one up.

**To.** A declared costing policy that makes "cost of goods sold" a defined number; margin built on it;
a stocktake that produces movements instead of edits; rates that understand a big light box; and a
warranty registration that does not become a serial-number oracle.

**Effort:** L. **Dependencies:** #400 depends on #247 — stated in #400's own text and the reason the
milestone has an order.

---

## What the code says — read before planning

### F1 — 🟢 The COGS column already exists, and its comment names the issue

```prisma
/// What a unit of this movement cost, in minor units. Optional, and the seam
/// IDEA-38.2 would build COGS reporting on.
unitCostMinor Int? @map("unit_cost_minor")
```

`InventoryItem` carries the serial-tracked equivalent:

```prisma
/// Provenance: when it came in and what it cost, in integer minor units like
/// every other amount here.
acquiredAt           DateTime?
acquisitionCostMinor Int?
```

**So #247 is not "add a column".** The seam was left deliberately. What is missing is everything that
turns a cost per movement into a cost of goods **sold**.

### F2 — 🔴 There is no costing policy, and without one COGS has no defined answer

Buy the same product at 100 and at 120, sell one. What did it cost? **FIFO says 100, weighted average
says 110, standard costing says whatever was declared.** They are all correct and they give different
margins, different stock valuations and different tax positions.

Neither #247 nor #400 mentions this, and it is the whole question. A COGS implementation without a
declared method is not an approximation — it is an arbitrary number that will be reconciled against an
accountant's and lose. **D67.1.**

### F3 — 🔴 Neither cost column carries a currency, and this project has already shipped that defect once

`StockMovement.unitCostMinor` and `InventoryItem.acquisitionCostMinor` are both bare integers. This
is a **multi-currency system** — there is a `Currency` model, exchange rates, and `spend-conversion.ts`.

**#686 is the same defect, found and fixed in M68:**

> _"The metered-spend alert compares a **naive sum of minor units across currencies** against its
> threshold… So a €1 charge and a $1 charge add to **200**. The figure is not money in any currency,
> and the threshold it is compared against is a number of the same kind."_

**COGS is a summation over exactly these columns.** A shop that buys in one currency and sells in
another — which is the entire premise of a business shipping internationally — produces a margin
figure that is not money in any currency. This is not a hypothetical: it is the same bug, one milestone
later, in a place where it feeds a financial report. **D67.2.**

### F4 — 🟢 The ledger is append-only by design, which decides what a stocktake _is_

`StockMovement` is signed quantities with `occurredAt` distinct from `createdAt` — _"when it HAPPENED,
which is not always when it was recorded"_ — and `documentType`/`documentId` are deliberately **not**
foreign keys: _"the ledger outlives the documents it cites, and a cascade from an order would delete
the evidence of the sale."_

#249 says a stocktake should _"let the system generate the adjusting movements, rather than editing
figures."_ The ledger's design already forbids the alternative — there is no figure to edit. So the
task is not to prevent editing; it is to make a count produce **a coherent set of movements that can be
recognised, reviewed and explained as one event**, which is what `documentType`/`documentId` are for.

### F5 — 🔴 #251's premise is substantially wrong, and the correction splits it in two

#251 says the fragile flag and dimensions _"feed shipping rate selection, which today ignores them."_

**Dimensions are not ignored.** `shipping-line.ts`'s `readShippingDims` already reads `weightGrams`,
`lengthMm`, `widthMm` and `heightMm` into the rate context, and the rule vocabulary already contains
`tiered_by_weight` and `per_kg`. Nine rule types exist:

```
flat · tiered_by_price · tiered_by_weight · per_item · per_kg
free_over_threshold · handling_fee · percent_of_subtotal · provider_quote
```

So there are **two different gaps**, and only one of them is what the issue describes:

1. **No rule reasons about dimensions.** They reach the context and no rule consumes them. The missing
   one is **volumetric (dimensional) weight** — the industry standard where a carrier bills
   `L×W×H ÷ divisor` when it exceeds actual weight. A big light box is the case, and it is the case
   that loses money silently.
2. 🔴 **`fragile` is not merely unused — it is not reachable.** It lives on `ProductUnit`
   (`schema.prisma:6024`), and `readShippingDims` reads from **the entry's `shipping` content-field
   group**. Those are two different sources. `fragile` cannot feed a rate without a path that does not
   exist.

### F6 — 🔒 #252 turns a serial into something a stranger can ask about, and the model already warns why

`InventoryItem.serial` is unique **per organisation**, deliberately:

> _"Unique per organisation — two shops on one instance may legitimately use the same numbering, and a
> GLOBAL unique would turn the 409 into a side channel telling one tenant that another holds a serial
> (the #533 lesson)."_

A customer-facing warranty registration is an endpoint where **anybody can test whether a serial
exists**. That is the same side channel, opened deliberately on the front door rather than leaked
through a 409 — and it is worth more to an attacker: a valid serial is what a counterfeiter needs to
make a fake look real, and an enumerable serial space hands them a list.

The model's own reasoning is the argument for D67.5.

---

## Technical research

| Finding                                                                                                                                                                                                                                                                                                                                                                           | What it decides                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| The three standard inventory costing methods — **FIFO**, **weighted average** and **standard cost** — give different COGS from identical movements, and the choice is an accounting policy rather than an implementation detail. Weighted average is the usual default for systems that must be simple and defensible; FIFO is usual where stock is serial-tracked or perishable. | D67.1. And it is genuinely a business decision, so it is Q67.1 rather than a recommendation dressed as a fact. |
| Carriers bill on **dimensional (volumetric) weight** — `L×W×H ÷ divisor`, charged when it exceeds actual weight — and the divisor is carrier- and unit-specific. A rate engine that bills only on actual weight under-charges systematically on bulky goods.                                                                                                                      | D67.4: a volumetric rule with a **declared, configurable divisor**, not a constant.                            |
| The recurring failure of a stocktake feature is the **count race**: stock moves while the count is in progress, and an adjustment computed from a stale expected figure writes in a discrepancy that was never real. The standard answer is to snapshot the expected quantity at count time and reconcile against movements since.                                                | T67.4 AC 4.                                                                                                    |
| Serial-lookup endpoints are conventionally protected by **binding the lookup to something only the owner has** — an order reference, a purchase date — rather than by rate-limiting a bare serial field, because a serial space is guessable and a rate limit only slows enumeration.                                                                                             | D67.5.                                                                                                         |

---

## Decisions

### D67.1 — ✅ The costing method is a **setting**, from a closed set of two, and changing it is **effective-dated**

**Answered by the owner, 2026-09-05.** The method is `WEIGHTED_AVERAGE` or `FIFO`, chosen per
instance with a per-organisation override, defaulting to `WEIGHTED_AVERAGE`.

**Why a setting and not a constant.** This is a white-label product and different clients keep
different books. The conventional rule is that **the more identifiable and valuable the item, the more
specific the costing**: a serial-tracked phone has a known acquisition cost on its own
`InventoryItem` row and FIFO uses it, while socks are fungible and tracking which pair came from which
purchase is overhead nobody can verify. Two real businesses genuinely want two answers.

**Where it lives, and where it does not.** It is an instance `Setting` with an `OrganizationSetting`
override — the overlay M62b's #674 is already making real (owner's option 2, 2026-09-04). It is **not**
a sale-rules setting: sale rules are per-product, per-panel pricing, and putting a costing method
beside them would imply it can vary per rule. **Two products costed differently is not a thing any
report can sum.** It belongs with currencies and tax, under `settings:manage`.

**The set is closed** — `WEIGHTED_AVERAGE | FIFO` — on `RELATION_TYPES`' and `CAPABILITIES`' reasoning:
an operator selects a method, they never invent one, because each method is code that must compute it.
Standard costing was considered and declined for now: it needs a second mechanism entirely (declared
costs, variance accounting, periodic revision) and the set is open to it if a client ever needs it.

**Default `WEIGHTED_AVERAGE`**, because it is the safest answer for somebody who has not yet decided —
simple, defensible, and low-variance. A shop selling phones chooses FIFO deliberately.

### 🔴 D67.1a — Changing the method is **effective-dated**, and never a dropdown

The danger is not which method. It is **switching it in month six**, when every margin already reported
was computed under the old one.

- Recompute history and figures that have already been reported — possibly to a tax authority — change.
- Do not recompute and the series has two bases, which is exactly what `EntryVisitDaily`'s comment
  warns about: _"a series whose basis changed halfway is a series nobody can compare across the
  change."_

And in most jurisdictions changing an inventory costing method is an **accounting policy change**
requiring disclosure, not a preference.

So: chosen at setup; changed afterwards only as a deliberate, gated, recorded act carrying an
**effective date**. Movements before it keep the old method's answer, movements after take the new one,
and a report whose window spans a change **says so in its `meta`**.

**#400 cannot start until T67.1 lands** — which is exactly what #400's own text says, and this
breakdown makes it an ordering constraint rather than a note.

### D67.2 — ✅ A cost stores **three** facts: the amount, its currency, and the base-currency equivalent

**Answered by the owner, 2026-09-05.**

#### The three currency questions this system asks, which are usually conflated

|                            |                                                        |                                                                                                                       |
| -------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| **Presentation / selling** | what a customer sees and pays, per market              | ✅ built — `EntryPrice` per currency, `PriceList` per currency and customer group with effective windows and priority |
| **Base / accounting**      | the one the books are kept in                          | ✅ built — `Currency.isDefault`, _"exactly one row may be the instance default (enforced in a transaction)"_          |
| **Transaction**            | what **this particular cost** was actually incurred in | 🔴 **the gap** — a Turkish carrier billing in TRY against books kept in AED                                           |

The selling side is complete. `ExchangeRate` already carries `effectiveAt` (_"a conversion reads the
newest row with `effectiveAt <= now`, so future rates can be staged and history is kept"_) and a
`source` that is `"manual"` or a provider key, _"never trusted blindly"_ — so **an operator typing a
rate is already a first-class modelled act.** Only the cost side never got the pattern.

#### The decision

**Store both, plus the rate that connects them.** Not a compromise between "record it in TRY" and
"convert it to AED" — it is what accounting systems do, because both are needed: the original for the
supplier and the invoice, the base equivalent for the books.

- **Amount and currency**, as incurred.
- **The base-currency equivalent**, computed at entry.
- **A reference to the rate row used**, not merely the number — so that if a rate is later corrected,
  which costs fed from it is answerable.

#### 🔴 The single-currency shop must never see this

A Toman-only shop: cost currency **is** the base currency, the rate is identity, **no question is
asked and no field is shown.** This is an acceptance criterion, not an aspiration — otherwise
multi-currency becomes a tax paid by the simplest customer.

#### Why this makes #686 structurally impossible

Every aggregation sums the **base-currency column**. One column, always one currency. Summing a euro
and a dollar stops being a mistake somebody can make, because there is nowhere to make it.

#### A manually-entered rate belongs to that cost alone

**The owner's decision, 2026-09-05.** When an operator overrides the suggested rate, it is recorded
**on that cost** and is **not** written back as a new `ExchangeRate` row. The rate somebody types for
one invoice — their bank's actual rate that day — is not necessarily the rate the rest of the shop
should price with. Changing the general rate is a separate, deliberate act with its own place.

#### And the consequence for D67.1

**The costing method operates on the base-currency column, always.** Buy the same product once in AED
and once in TRY and "the oldest layer" has no meaning across two currencies — FIFO layers are ordered
and consumed in the base currency. This is where D67.1 and D67.2 meet, and neither is complete without
the other.

### D67.2a — Changing the **base currency** is effective-dated, and stored equivalents are never recomputed

A company redomiciles, or the owner decides the books are now in USD. The base-currency equivalents
already stored are **historical fact**. They are not recomputed — the same shape as D67.1a, for the
same reason.

### D67.2b — A reversal converts at the **original** rate

A return, a correction or a write-off of something bought at last spring's rate reverses at **that**
rate, not today's. Otherwise a foreign-exchange movement is booked as a change in margin, and those
are two entirely different things that a report must not merge.

### D67.3a — ✅ Stock keeps moving during a stocktake, and the count reconciles

**Owner's decision, 2026-09-05.** A counter starts at 09:00 and finishes at 11:00, and orders shipped
in between. Computing the adjustment against the 09:00 expected figure **writes in a discrepancy that
never existed** — which is the defect stocktake features actually ship with.

Freezing the warehouse is simpler, and **the business pays for it rather than the code**: a two-hour
count is two hours of not selling, and for a shop trading around the clock that means never counting.

So: `adjustment = counted − (snapshot expected + movements since the snapshot)`.

**The ledger was built for exactly this.** It is append-only, and `occurredAt` is deliberately distinct
from `createdAt` — _"when it HAPPENED, which is not always when it was recorded"_ — so every movement
during the count is already recorded, timestamped and subtractable. The data the reconciliation needs
is there before the feature is written.

### D67.3 — A stocktake is a **document**, and its movements cite it

F4. The ledger has `documentType` / `documentId` precisely so a set of movements can be recognised as
one event without a foreign key that would let deleting the document delete the evidence. A stocktake
uses that: one document, N adjusting movements, each with a reason, all reviewable and reversible as a
set.

### D67.4 — Dimensions become a **rule**, and `fragile` needs a path before it can be one

F5. Volumetric weight is a new rate-rule type with a declared divisor — it consumes context that is
already there. `fragile` is a different task: it is on `ProductUnit` and the rate context is built from
the entry's `shipping` field group, so **the decision is which source owns it**, and that decision is
made before a rule is written against either.

### D67.4a — ✅ `fragile` moves to the entry's `shipping` group, and the old column is retired

**Owner's decision, 2026-09-05.** `ProductUnit.fragile` is where the flag lives; `readShippingDims`
builds the rate context from the entry's `shipping` field group. Two sources, and the rate engine sees
the wrong one.

**The flag moves.** The rate context stays **pure** — it reads one `data` blob and adding a
`ProductUnit` query would break that on a hot path — and `fragile` lands **beside the dimensions and
the weight, which are all shipping attributes.** It is the only one that ended up elsewhere, so this
is a correction rather than a migration.

**And `ProductUnit.fragile` is retired, not merely superseded** — the M58 T58.8 rule, which this round
also applied to `Province` in M54: _a milestone that adds without retiring produces the duplicate it
was meant to remove._

### D67.5 — 🔒 Warranty registration is **bound to a purchase**, not to a serial alone

F6. Registering requires the serial **and** something only the buyer has — the order reference. A bare
serial field is a serial oracle, and a rate limit slows enumeration without preventing it.

And the response must not distinguish _"no such serial"_ from _"that serial is not yours"_. Two
messages are a lookup service with extra steps.

---

## Entry criteria

- [ ] Worktree provisioned; databases and Redis allocated; harness green and naming this lane's database.
- [ ] Rebased onto `origin/main`; **`npm ci`, `prisma generate` and `node scripts/vendor/renderer.mjs`
      all re-run.**
- [x] 🔴 **Q67.1 answered by the owner, 2026-09-05:** a closed set of two (`WEIGHTED_AVERAGE | FIFO`),
      settable per instance with a per-organisation override, defaulting to `WEIGHTED_AVERAGE`, and
      changing it is effective-dated. See D67.1 and D67.1a.
- [ ] Owner approval of this breakdown, and of **D67.5** (that warranty registration requires an order
      reference).

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against deliberately broken code, the
   break recorded in `docs/mr/<branch>.md`.
2. The ten-command gate green locally — each command unpiped, its own exit code read, nothing else
   running on the box.
3. 🔴 **No amount is summed across currencies anywhere this milestone touches**, and a test asserts it
   on the COGS and margin paths specifically. #686 is the precedent; repeating it inside a financial
   report is worse than the first time.
4. 🔴 **The costing method is stated in code**, and a test proves the same movements produce the
   method's answer and not another's.
5. 🔴 **The ledger stays append-only.** Nothing added here edits a movement or a computed level; a
   correction is a movement.
6. 🔒 **No endpoint added here confirms the existence of a serial to somebody who cannot prove they
   bought it.**
7. **A shipping rate that under-bills a bulky parcel is a test failure**, not a tuning issue.
8. No AI trace.

---

## Task dependency order

```
T67.1  Costing policy + currency (#247a)   ── FIRST. Q67.1 answered; Q67.2 still open
   └── T67.2  Populate the cost (#247b)    ── deps T67.1
          └── T67.3  Margin reporting (#400) ── deps T67.2
T67.4  Stocktake (#249)                    ── independent
T67.5  Volumetric + fragile (#251)         ── independent
T67.6  Warranty registration (#252)        ── independent
```

**Effort roll-up:** M×4 · L×2 → **L**. Three of six sit behind T67.1.

---

### T67.1 — 🔴 The costing policy, and the currency both cost columns lack `effort:L` · deps: none (Q67.1 answered)

**Goal / why:** F2 and F3. Everything downstream is arithmetic once these two are settled, and
arbitrary until they are.

**Personas:** 🏗️ architect · 💰 finance · 🔒 security

**Current state:** `StockMovement.unitCostMinor Int?` and `InventoryItem.acquisitionCostMinor Int?`,
both nullable, both bare integers, neither with a currency, nothing computing from either.

**Acceptance Criteria:**

1. 🔴 **Given** the method setting, **then** its value comes from a **closed set of two** —
   `WEIGHTED_AVERAGE | FIFO` — resolved through the instance `Setting` with its `OrganizationSetting`
   override, and **one** place in code reads it. A method resolved in two places will eventually be
   two methods.
   1a. 🔴 **Given** a change of method, **then** it carries an **effective date**, and movements before it
   still compute under the previous method (D67.1a). Tested across the boundary: the same movement
   produces the same cost after the switch as it did before.
   1b. **Given** a report window spanning a method change, **then** its `meta` names **both** methods and
   the boundary. A single figure covering two bases, presented as one, is the defect D67.1a exists to
   prevent.
   1c. **Given** an operator, **then** changing the method is gated separately from ordinary settings
   writes and is recorded in the audit log — it restates every margin figure the instance will
   produce from that date.
2. 🔴 **Given** movements at 100 and 120 and one sale, **then** the computed cost is the **method's**
   answer and a test asserts the specific number — not "a cost". This is the test that distinguishes a
   costing implementation from a plausible one.
3. 🔴 **Given** any recorded cost, **then** it stores the amount, its currency **and** the
   base-currency equivalent (D67.2), plus a reference to the `ExchangeRate` row used.
   3a. 🔴 **Given** an instance whose only active currency is the base one, **then** the operator is asked
   **nothing** and shown no currency field — the cost's currency is the base, the rate is identity.
   Asserted, because a multi-currency design that taxes the single-currency shop has failed.
   3b. **Given** an operator overriding the suggested rate, **then** it is recorded on that cost and
   **no** `ExchangeRate` row is written. One invoice's bank rate is not the shop's price rate.
4. 🔴 **Given** costs in two currencies, **then** every aggregation reads the **base-currency column**
   and no sum crosses currencies. Tested against #686's exact shape: 100 in one currency and 100 in
   another must not produce 200.
   4a. 🔴 **Given** FIFO and purchases in two currencies, **then** the layers are ordered and consumed in
   the **base** currency (D67.2). "The oldest layer" has no meaning across two currencies.
5. **Given** a conversion, **then** the rate row used is referenced, not merely its number — so that a
   later correction to a rate can answer which costs fed from it.
   5a. **Given** a reversal — a return, a correction, a write-off — **then** it converts at the
   **original** cost's rate (D67.2b). Converting at today's rate books a foreign-exchange movement as
   a change in margin.
6. **Given** a movement with **no** cost, **then** its treatment is declared: excluded with the
   coverage reported, or valued by a stated fallback. **Silently treating unknown cost as zero produces
   a margin of 100%**, which is the most flattering possible wrong answer and therefore the one least
   likely to be questioned.
7. **Given** the migration, **then** it is additive and existing rows are untouched.
8. 🔒 **Given** cost data, **then** its visibility is decided: cost is commercially sensitive and is not
   automatically readable by everyone who may read stock levels. The permission is named.

**Definition of Done:**

- [ ] All ACs verified; ACs 2 and 4 by tests asserting exact numbers.
- [ ] Sabotage: switch the method and watch AC 2 fail; sum across currencies and watch AC 4 fail.
- [ ] The doc comment records the method, why it was chosen and what it implies for stock valuation.
- [ ] No AI trace.

---

### T67.2 — Filling the cost in, from where it is actually known `effort:M` · deps: T67.1

**Acceptance Criteria:**

1. **Given** a receipt movement, **then** a unit cost may be recorded with it, in the declared currency.
2. **Given** an import of stock, **then** cost is importable through the existing import definitions
   rather than a bespoke path.
3. **Given** a serial-tracked item, **then** `acquisitionCostMinor` and the movement's cost agree, or
   the disagreement is refused — two costs for one physical piece is a reconciliation nobody will win.
4. **Given** an outbound movement, **then** its cost is **derived by the method** and never supplied by
   the caller. A sale does not get to declare what the goods cost.
5. **Given** a correction to a cost, **then** it is a new record and not an edit — the ledger is
   append-only, and a cost that changes silently changes every margin figure already reported.
6. 🔒 **Given** who may record a cost, **then** it is gated separately from recording a movement. Moving
   stock and valuing it are different powers, on the reasoning that already separates the order desk's
   money powers from the desk.
7. **Given** cost coverage, **then** it is reportable — what fraction of movements have a cost — because
   AC 6 of T67.1 makes coverage the number that says whether margin can be trusted.

---

### T67.3 — Margin reporting `effort:M` · deps: T67.2

**Acceptance Criteria:**

1. **Given** revenue and cost for a period, **then** the report returns margin, as an M43 registry
   definition and not a bespoke endpoint.
2. 🔴 **Given** the report, **then** its `meta` states the **costing method** and the **cost coverage**
   — the existing reports already carry a `basis` in `meta` for exactly this reason (D43.2). A margin
   figure without its method is not comparable to anybody else's.
3. 🔴 **Given** movements with no cost, **then** they are excluded and the exclusion is **visible in
   the response**, never silently valued at zero (T67.1 AC 6).
4. **Given** returns, **then** their effect on margin is declared and tested — a returned item's cost
   comes back too, and a margin that counts the sale and not the return is wrong in the flattering
   direction.
5. **Given** multi-currency revenue and cost, **then** both are handled per D67.2, and the report says
   which currency it is expressed in.
6. 🔒 **Given** the permission, **then** it is T67.1 AC 8's cost permission and not merely
   `orders:manage` — a margin report is a cost report.
7. **Given** a period already reported, **then** re-running produces the same number, or the reason it
   cannot is stated. A margin that drifts between runs is a margin nobody will use twice.

---

### T67.4 — Stocktake: count, then let the ledger record why `effort:L` · deps: none

**Goal / why:** F4 — the ledger already forbids editing a figure. The work is making a count a
reviewable event.

**Acceptance Criteria:**

1. **Given** a stocktake, **then** it is one document and its adjusting movements cite it through
   `documentType` / `documentId` (D67.3) — recognisable as one event without a foreign key that could
   delete the evidence.
2. **Given** a counted quantity equal to the expected one, **then** **no movement is written.** A
   ledger full of zero-quantity rows is a ledger nobody reads.
3. 🔴 **Given** stock that moves **while the count is in progress**, **then** the adjustment is computed
   against movements since the snapshot, not against a stale expected figure. Otherwise the stocktake
   writes in a discrepancy that never existed — and this is the defect stocktake features actually
   ship with.
4. **Given** an adjustment, **then** it carries a reason from the existing `StockReason` vocabulary,
   and a stocktake reason exists rather than being improvised per row.
5. **Given** a stocktake in progress, **then** stock **may move** and is reconciled per AC 3
   (D67.3a). Freezing is refused as a design: the business pays for it rather than the code, and a
   shop trading around the clock would then never count.
6. **Given** a serial-tracked unit, **then** the count is of **items**, and an item counted present
   that the system believed sold is surfaced as its own kind of discrepancy, not folded into a quantity
   delta.
7. **Given** a partial stocktake (one location, one category), **then** it adjusts only what it counted
   and nothing else is touched.
8. 🔒 **Given** who may complete one, **then** it is gated separately from ordinary movement recording:
   a stocktake can write off any quantity with a reason, which is the same power the order desk's money
   permissions were separated for.
9. **Given** a completed stocktake, **then** it is reviewable afterwards — counted, expected, delta, per
   line — because "why did stock drop by 40 in March" is asked in September.

**Risks:** AC 3. Every implementation works when nothing moves during the count, which is every test
and no real warehouse.

---

### T67.5 — A big light box, and a thing that must not be dropped `effort:M` · deps: none

**Goal / why:** F5 — two gaps, and only one of them is the one the issue names.

**Acceptance Criteria:**

1. **Given** the existing nine rate rules, **then** they behave identically. Asserted first: dimensions
   already reach the context and no existing rule reads them, so nothing should change for anybody.
2. **Given** a **volumetric weight** rule, **then** it bills on `L×W×H ÷ divisor` when that exceeds
   actual weight, and the **divisor is configurable per rule** — it is carrier- and unit-specific and a
   constant would be wrong for somebody on day one.
3. **Given** a parcel where actual weight exceeds volumetric, **then** actual weight is used. The rule
   is a maximum of two figures, and getting it backwards under-bills exactly the parcels it exists for.
4. **Given** missing dimensions, **then** the rule falls back to actual weight without failing — the
   existing `readShippingDims` contract is _absent or malformed ⇒ 0, never a crash_, and a rate engine
   that throws on incomplete product data takes the shop down.
5. 🔴 **Given** `fragile`, **then** the task **first decides which source owns it** (D67.4, F5.2): it is
   on `ProductUnit` and the rate context is built from the entry's `shipping` field group. Writing a
   rule against a flag the context cannot see is the failure to avoid, and the decision is recorded
   before the rule.
6. **Given** a fragile item, **then** what changes is declared — a surcharge, a carrier restriction, or
   a handling flag on the order. An attribute that reaches the engine and changes nothing is worse than
   one that never arrived, because it looks handled.
7. **Given** several lines, **then** how dimensions combine into a parcel is declared. Summing three
   boxes' volumes is not a parcel, and the simplification chosen is stated with its reason.
8. **Given** `provider_quote`, **then** dimensions and fragility are passed to the provider — a carrier
   API that gets no dimensions returns a quote for a different parcel.

---

### T67.6 — 🔒 Warranty registration without a serial oracle `effort:M` · deps: none

**Goal / why:** F6. The registration is easy; not turning it into a lookup service is the task.

**Acceptance Criteria:**

1. **Given** a customer with a serial **and** the order reference it was sold on, **then** the
   registration succeeds and the item is associated with them.
2. 🔴 **Given** a serial alone, **then** registration is **refused** (D67.5). A bare serial field is a
   serial oracle, and a rate limit slows enumeration rather than preventing it.
3. 🔴 **Given** a serial that does not exist, and a serial that exists but belongs to another order,
   **then** the responses are **identical**. Two distinguishable messages are a lookup service with
   extra steps — and this is the #533 lesson the `InventoryItem.serial` comment already records.
4. 🔒 **Given** repeated attempts, **then** they are rate-limited per caller **and** per serial prefix,
   because the attack is breadth across serials rather than depth on one.
5. **Given** an already-registered item, **then** re-registration by the same buyer is idempotent and
   by a different one is refused — with AC 3's indistinguishable response.
6. **Given** the registration, **then** what it grants is declared: a warranty record with a start date
   derived from the order, not from the registration. Registering late must not extend cover.
7. 🔒 **Given** the item's provenance — `acquiredAt`, `acquisitionCostMinor`, `condition` — **then**
   none of it is exposed to the customer. Cost especially: it is the shop's buying price.
8. **Given** an organisation, **then** a serial resolves only within it, preserving the per-organisation
   uniqueness the model chose deliberately.
9. **Given** a warranty period, **then** it is declared per product or per organisation and not
   hard-coded.

**Definition of Done:**

- [ ] All ACs verified; AC 3 by a test asserting the two responses are byte-identical.
- [ ] Sabotage: return a distinct "unknown serial" message and watch AC 3 fail.
- [ ] No AI trace.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-67.1: Stock valuation report.** Once T67.1 declares a method, "what is the stock on hand
  worth" is the same machinery pointed at the present rather than at a period. It is also what an
  accountant asks for first. · effort:S
- **IDEA-67.5: An expense ledger.** 🔴 Surfaced by the owner's own example while deciding D67.2: a
  Turkish carrier billing 10,000 TRY a month is an **operating expense, not a cost of goods.** It
  belongs on no `StockMovement` — COGS is what the goods cost, and a carrier retainer moves net margin
  rather than gross. **This system has no expense ledger at all**, which means gross margin is
  answerable after M67 and net margin still is not. Deliberately not smuggled into this milestone; the
  distinction is what stops somebody putting the contract on stock movements and producing a confident
  wrong number. · effort:L
- **IDEA-67.2: Purchase orders.** T67.2 records cost on a receipt; where the receipt came from is the
  obvious next model, and the one that makes cost arrive by itself rather than by hand. · effort:L
- **IDEA-67.3: Carrier-specific volumetric divisors as reference data**, so a shop picks a carrier
  rather than typing a number. · effort:S
- **IDEA-67.4: Warranty claims flowing into M40's returns queue.** T67.6 registers; claiming is the
  half that reaches an existing workflow. · effort:M

---

## Risks & open questions

**Q67.1 — ✅ ANSWERED by the owner, 2026-09-05.** Not one method but a **setting**: a closed set of
`WEIGHTED_AVERAGE | FIFO`, instance-level with a per-organisation override, defaulting to
`WEIGHTED_AVERAGE`, and **effective-dated** when changed. See D67.1 and D67.1a — the second is the one
that matters, because the risk was never which method but switching it after figures have been
reported.

**Q67.2 — ✅ ANSWERED by the owner, 2026-09-05.** Neither of the two options as posed: a cost stores
the amount, its currency **and** the base-currency equivalent, with a reference to the rate row used —
which is what accounting systems do, because both halves are needed. A manually-entered rate belongs
to that cost alone and is never written back as a general `ExchangeRate`. The single-currency shop is
asked nothing. See D67.2, D67.2a and D67.2b.

**Q67.3 — ✅ ANSWERED by the owner, 2026-09-05: stock keeps moving, and the count reconciles against
the movements since the snapshot.** Freezing is simpler and **the business pays for it, not the
code** — a two-hour count means two hours of not selling, which for a shop trading around the clock
means never counting at all.

Reconciling is what the ledger was built for: it is append-only and `occurredAt` is deliberately
distinct from `createdAt` — _"when it HAPPENED, which is not always when it was recorded"_ — so every
movement during the count is already recorded and subtractable.
`adjustment = counted − (snapshot expected + movements since)`.

**Q67.4 — ✅ ANSWERED by the owner, 2026-09-05: `fragile` moves to the entry's `shipping` field group,
and `ProductUnit.fragile` is retired.**

The rate context is **pure** and reads from one `data` blob through `readShippingDims`; making it
query `ProductUnit` would break that on a hot path. Moving the flag instead costs one extra key read
and puts it **beside the dimensions and the weight, which are all shipping attributes** — `fragile`
is the only one that ended up elsewhere, so this is a correction rather than a migration.

And the old column is **retired, not merely superseded** — the M58 T58.8 rule this round applied to
`Province` as well: _a milestone that adds without retiring produces the duplicate it was meant to
remove._

**R67.1 — T67.1 AC 6 is the flattering failure.** Treating unknown cost as zero yields a margin of
100%, which is the most attractive possible wrong answer and therefore the one nobody questions until
it reaches a board pack.

**R67.2 — T67.4 AC 3 is invisible in every test.** A stocktake reconciles perfectly when nothing moves
during it, which is every fixture and no warehouse.

**R67.3 — T67.5 AC 3 fails silently in the profitable-looking direction.** Getting the max backwards
under-bills exactly the bulky parcels the rule was added for, and shipping under-recovery does not
appear as an error anywhere.
