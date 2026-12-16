# M67 — Inventory & Fulfilment Depth

**Branch:** `feat/m67-inventory-fulfilment-depth` · **Base:** `1a13aee5`
**Breakdown:** [`docs/milestones/M67-inventory-fulfilment-depth.md`](../milestones/M67-inventory-fulfilment-depth.md) · approved 2026-09-05.
**Issues:** #247, #400, #249, #251, #252.

## Summary

M38 built an inventory **ledger** — append-only, signed movements, six declared kinds, a location on
every row. It records _what moved_. M67 answers the three questions a movement log alone cannot:
**what did it cost · what is actually on the shelf · what does it cost to send** — plus one
customer-facing surface that turns a serial into something a stranger can ask about, and must not.

---

## T67.1 — The costing policy, and the currency both cost columns lacked (#247a)

### What was actually wrong

Two things, and neither is in the issue.

**There was no costing policy.** Buy the same product at 100 and at 120, sell one: FIFO says 100,
weighted average says 110. Both are correct; they give different margins, different stock valuations
and different tax positions. A COGS implementation with no declared method is not an approximation —
it is an arbitrary number that will be reconciled against an accountant's and lose.

**Neither cost column carried a currency.** `StockMovement.unitCostMinor` and
`InventoryItem.acquisitionCostMinor` were bare integers in a multi-currency system. **#686 is the
same defect**, found one milestone earlier: _"a naive sum of minor units across currencies… a €1
charge and a $1 charge add to 200."_ COGS is a summation over exactly this column, so the identical
bug was one report away from landing inside a financial figure.

### The shape, and one deviation from the breakdown

| decision                                                                                             | what shipped                                                                                |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| D67.1 — closed set of two, per instance with a per-organisation override, default `WEIGHTED_AVERAGE` | ✅ `CostingMethod` enum; root row = the instance, any other organisation's row overrides it |
| D67.1a — a change is **effective-dated**                                                             | ✅ and it is why the storage differs from the breakdown                                     |
| D67.2 — a cost stores amount **+ currency + base equivalent + the rate row**                         | ✅ four columns on each of the two models                                                   |
| D67.2b — a reversal converts at the **original** rate                                                | ✅ `reverseCostTriple`                                                                      |

🔴 **The deviation: the policy is a TABLE, not a `Setting` with an override.** D67.1 asked for a
setting; D67.1a then said a change carries an effective date — and a `Setting` row holds one value
with no history, so it cannot answer _"what was the method in March"_, which is the whole of D67.1a.
Together the two decisions describe an effective-dated series, which is `ExchangeRate`'s shape
exactly: the answer for an instant is the newest row with `effectiveFrom <= that instant`.

The instance/override semantics survive whole — the root organisation's row **is** the instance's
policy (root is the instance, T33.4b), any other organisation's row overrides it for that
organisation alone, and a missing override means "the instance's answer" rather than "no answer",
which is the direction `setting-resolution.ts` already narrows in. A second reason to prefer the
table: `commerce` is an `INSTANCE_ONLY_GROUP`, so a setting placed where D67.1 says this belongs —
"with currencies and tax" — could not have been overridden at all, and `setting-overrides.ts` warns
in its own words against carving a per-key exception into a denied group.

### The parts worth reviewing

- **`src/services/inventory/costing-policy.ts`** — the **only** module that reads the method (AC 1).
  Not tidiness: a method resolved in two places will eventually be two methods, and the report that
  disagrees with the valuation is the version of that bug nobody can see.
- **`src/services/inventory/cogs.ts`** — pure, so AC 2's exact numbers can be a table rather than a
  fixture. Every amount is `unitCostBaseMinor`; the original amount and currency are on the row for
  the invoice and are **never summed**, which is what makes #686's shape unreachable rather than
  merely avoided.
- **`src/services/inventory/cost-entry.ts`** — the triple, and the single-currency shop's whole
  experience: no lookup, no rate, no field, identity (AC 3a).
- **The migration's CHECK constraints** — a cost is a triple or it is nothing. Half of one is what
  #686 was made of, and a CHECK refuses it for every writer at once, including an import or a psql
  session. Pre-M67 rows (an amount and nothing else) are explicitly permitted so the migration stays
  additive, and everything that sums reads them as uncosted.

### Decisions inside the implementation

- **An uncosted movement is excluded and COUNTED, never valued at zero.** Zero produces a margin of
  100% — the most flattering possible wrong answer and therefore the least questioned. `coverage`
  comes back with the figure so a caller can say what fraction of what left was costed.
- **`unexplainedUnits` is separate from `uncostedUnits`.** An uncosted unit's price is unknown; an
  unexplained unit's _existence_ is. Folding them together hides a ledger hole inside a costing hole.
- **The weighted average is the one that stood when the stock left**, never re-derived from the whole
  history. That is the method, not a shortcut — and the re-derived version passes every fixture whose
  buying precedes its selling, which is most of them.
- **Cost gets its own permission resource**, `inventory_cost`, with `view` / `report` / `config`
  (AC 8, AC 1c). A warehouse operator needs to know there are two left and does not thereby need the
  buying price; declaring the method is a third power again, gated apart on the `order_reopen`
  reasoning — the person who runs the reports is not automatically the person who may change what
  they mean.
- **Backdating over a standing policy is refused** (409). Not because the arithmetic cannot: because
  it silently restates a period somebody may already have reported on.

### Registries

New model `InventoryCostingPolicy` — `scoped-tables.ts` (`scoped()`), `personal-data.ts`
(`holds: personal`, `link: actorId`, `export: none`, `erase: detach`), `retention/policy.ts`
(`retained()`), and a factory in `organization-leakage-matrix.test.ts`. Two new `Decimal` columns, so
`DECIMAL_ALLOWED` in `inventory-schema.test.ts` is the paired append.

### Verification

`test/unit/inventory-cogs.test.ts` (11) · `test/integration/inventory-costing.test.ts` (15).

| sabotage                                                              | result                            |
| --------------------------------------------------------------------- | --------------------------------- |
| the costing method is ignored, everything runs weighted average       | ✅ 3 fail                         |
| the base equivalent is the raw amount, unconverted                    | ✅ 3 fail, including #686's shape |
| the effective date is ignored — the newest row wins for every instant | ✅ fails                          |
| an operator's rate override falls through to the rate table           | ✅ fails                          |
| a window spanning a policy change reports only its newest method      | ✅ fails                          |

---

## T67.2 — Filling the cost in, from where it is actually known (#247b)

T67.1 decided what a cost **is**. T67.2 is about the three ways one can be wrong on the way in.

- **A sale does not price the goods** (AC 4). `recordMovement` refuses a declared cost on a
  negative-quantity movement. What an outbound movement cost is an _answer_ — derived by the method
  in force from the layers it consumes — and a caller that could state it could state any margin it
  liked. Afterwards the figure would be indistinguishable from a computed one, which is the version
  of this mistake nobody can find.
- **One physical piece holds one cost** (AC 3). A serial-tracked item carries its own acquisition
  cost and the receipt movement carries one too; a disagreement is refused with a 409 at the write,
  the only moment anybody could still be told. `receiveItem` derives both from **one** triple, so
  they agree by construction rather than by discipline.
- **A correction is a compensating pair, never an edit** (AC 5). `correctReceiptCost` writes a
  reversing movement at the original cost and a re-receipt at the corrected one, both citing the
  original through `documentType`/`documentId`. Net quantity unchanged, old layer consumed, new
  layer in its place — and the original row still says what the figures already reported were
  computed on. Only a receipt can be corrected: an issue's cost is derived, so there is nothing on
  it to correct.

**AC 7 — coverage — and the read T67.3 will use.** `costOfGoodsSold({ from, to, … })` reads the
movements up to the window's **end**, not inside it, and counts only the issues within it. The
window-sliced version is smaller, faster and confidently wrong: every issue whose layer arrived
earlier becomes `unexplainedUnits` and the figure collapses. The method comes from
`resolveCostingMethod` and is **not** a parameter — T67.1 AC 1's "one place reads it" is what stops
the report disagreeing with the valuation, and a parameter would be a second place wearing a default.

Two new system stock reasons: `cost_correction` (M67), and `stocktake` **promoted to system**
because T67.4 writes it by key — the same reasoning `customer_return` already carries.

### 🔴 AC 2 is NOT met, deliberately, and here is why

AC 2 asks that cost be importable "through the existing import definitions rather than a bespoke
path". **There is no stock import definition, and there cannot be one yet:** `define.ts` derives an
importer's columns from a registered _exporter_ (T42.2a AC 1, so there is no second column list to
disagree with), and `src/services/export/definitions/` has no stock or movement exporter — only
customers, entries, orders, prices, redirects and submissions.

So the AC's _intent_ holds — no bespoke cost-import path was built — but its letter cannot be
satisfied without first writing a stock movement exporter and its paired importer, which is a task
of its own and not one this milestone scoped. Filed rather than smuggled in; the breakdown's own
IDEA-67.2 (purchase orders) is where cost should really arrive from anyway.

### Verification

`test/integration/inventory-cost-entry.test.ts` (10).

| sabotage                                                          | result    |
| ----------------------------------------------------------------- | --------- |
| an outbound movement may declare its own cost                     | ✅ fails  |
| the item/movement cost agreement check is removed                 | ✅ fails  |
| the COGS read is sliced to the window before the layers are built | ✅ 4 fail |
| the correction edits the original row as well as writing the pair | ✅ fails  |

---

## T67.3 — Margin reporting (#400)

`commerce.margin`, an M43 registry definition — the eighteenth report, and the **first gated on
`inventory_cost.report` rather than `orders.report`** (AC 6). A margin report discloses buying price
to anybody who can subtract, and buying price is the number a supplier or a competitor would most
like to have; gating it on the order desk's permission would hand it to everyone who fulfils an
order.

### What `meta` carries, and why each entry is load-bearing

| field                                                 | why it is not decoration                                                                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `costingMethod`                                       | the **unit the figure is in**. The same movements give 900 under FIFO and 890 under weighted average, and a margin without its method is not comparable to anybody else's — including this shop's own last quarter. |
| `costingMethodsInWindow` · `spansCostingMethodChange` | one figure covering two bases, presented as one, is the defect D67.1a exists to prevent, and this is the only place a reader could learn it.                                                                        |
| `costCoverage` · `costedUnits` · `uncostedUnits`      | a margin at 40% coverage is not a margin — and without this it is indistinguishable from one at 100%, and _better-looking_, because uncosted units cost nothing.                                                    |
| `currency` · `unconvertibleRevenue`                   | the figure is in the base currency because cost only exists there; revenue in a currency with no rate is **named, never dropped and never coerced**.                                                                |

Revenue conversion reuses **`convertSpend`** rather than restating it — the function #686 left behind,
already carrying the rule about naming what it could not convert, and already tested.

### 🔴 Revenue and cost are cut the same way, and that took a second test to prove

A return accepted in March reduces March's revenue **and** returns March's stock, because the
restocking movement is written at finalisation. Best sellers deliberately does the opposite — it
subtracts a return from the window the unit was _sold_ in, so a claim today cannot suppress a product
that sold well this month — and borrowing that predicate here would put the two halves of the
subtraction in different periods while every individual query stayed correct.

**A sabotage swapping `c.resolved_at` for `o.paid_at` PASSED.** The fixture had the sale and its
return inside one window, where the two cuts are indistinguishable. The case that separates them is a
December sale returned in January: the correct cut reports January's revenue as **−1,000**, and the
wrong one drops the return entirely. Negative net revenue is deliberately not floored — a window that
gave back more than it earned is a true and useful thing to be able to see, and flooring would report
a bad month as a flat one.

### Verification

`test/integration/margin-report.test.ts` (10).

| sabotage                                                     | result                                                                            |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| gated on `orders.report` instead of the cost permission      | ✅ 6 fail                                                                         |
| uncosted stock valued at zero rather than excluded           | ✅ fails                                                                          |
| revenue summed across currencies without converting          | ✅ fails                                                                          |
| the costing method dropped from `meta`                       | ✅ 2 fail                                                                         |
| returns cut by the sale's window instead of the resolution's | ⚠️ **passed** → the fixture could not exhibit it; a new case added, then ✅ fails |

---

## T67.4 — Stocktake: count, then let the ledger record why (#249)

### The defect stocktake features actually ship with

A counter starts at 09:00 and finishes at 11:00, and orders ship in between. Compute the adjustment
against the 09:00 figure and you **write in a discrepancy that never existed** — the stock did not
vanish, it was sold, and the ledger already says so. Every implementation is correct when nothing
moves during the count, which is every test and no real warehouse.

```
adjustment = counted − (snapshot expected + movements since the snapshot)
```

The ledger was built for exactly this: `occurredAt` is deliberately distinct from `createdAt`, so
every movement made during the count is already recorded, timestamped and subtractable. The data the
reconciliation needs existed before the feature did.

**Freezing is refused as a design** (D67.3a). It is simpler, and _the business pays for it rather
than the code_: two hours of counting is two hours of not selling, and a shop trading around the
clock would then never count at all.

### What is a document, and what is a movement

`Stocktake` + `StocktakeLine`, and the adjusting movements cite the document through
`documentType`/`documentId` — which stay **loose references**, the decision the ledger already made
for the reason it made it: the ledger outlives the documents it cites, and a cascade from a deleted
stocktake would delete the evidence of the adjustment.

Four things are **kept** on the line rather than derived later: counted, expected-at-snapshot,
moved-since and the delta (AC 9). _"Why did stock drop by 40 in March"_ is asked in September, by
which time recomputing would answer with today's arithmetic over a history that has moved on.

### The decisions inside it

- **A line that agrees writes no movement** (AC 2). A ledger full of zero-quantity rows is a ledger
  nobody reads — and the count is still recorded, on the line, where it belongs.
- **An uncounted line adjusts nothing** (AC 7). Treating "nobody counted this shelf" as "this shelf
  is empty" would write off the warehouse on the strength of one aisle.
- **A serial found that the system believed SOLD is its own discrepancy** (AC 6), never folded into a
  quantity delta. The quantity may even be right; what is wrong is the _history_, and the only
  actionable part — which serial — is exactly what a number loses.
- **A count for something the stocktake never snapshotted is refused**, not created. A line with no
  snapshot has no expected figure, so its "discrepancy" would be the whole quantity, every time.
- **The snapshot instant is per LINE**, not per document, so a line added an hour later reconciles
  against the hour it was actually snapshotted in.
- 🔒 **`stocktake` is its own permission resource** with `create`/`edit`/`process` (AC 8), on the
  `order_reopen` and `claims` precedents: completing a count can write off any quantity with a
  reason, which is the same power the order desk's money permissions were separated for. Opening and
  counting is floor work; reconciling and closing is the supervisor's act.
- The seeded `stocktake` reason is **promoted to system** (AC 4), because code now writes it by key —
  a shop that renamed or deleted it would break completing a count.

### Registries

`Stocktake` (`scoped()`, `retained()`, `holds: personal` via `openedById` + `closedById`,
`erase: detach`) and `StocktakeLine` (`scoped("Stocktake")`, `retained()`, `NO` personal data), plus a
leakage-matrix factory for the parent. The line's uniqueness index is `NULLS NOT DISTINCT` — without
it, two counted (non-serial) lines for one unit are two distinct keys in Postgres and the uniqueness
the model claims would be silently absent for exactly the case it is most needed for.

### Verification

`test/integration/stocktake.test.ts` (11).

| sabotage                                                  | result    |
| --------------------------------------------------------- | --------- |
| reconcile against the stale snapshot, ignoring what moved | ✅ 3 fail |
| an uncounted line treated as a count of zero              | ✅ fails  |
| a zero-delta line still writes a movement                 | ✅ 2 fail |

---

## T67.5 — A big light box, and a thing that must not be dropped (#251)

### 🔴 #251's premise was half wrong, and the correction splits it in two

The issue says the fragile flag and the dimensions _"feed shipping rate selection, which today
ignores them"_. **Dimensions were never ignored.** `readShippingDims` has always put weight, length,
width and height into the rate context, and `tiered_by_weight` and `per_kg` already existed. What was
missing was a rule that **consumes** the dimensions.

`fragile` was a different problem with a different fix: it lived on `ProductUnit` while the rate
context is built from the **entry's** `shipping` field group, so it was not merely unused — it was
**unreachable**. A rule written against it would have been a rule against a value the engine cannot
see.

### The two rules

- **`volumetric_weight`** — bills `L×W×H ÷ divisor` when that exceeds the actual weight. Carriers
  bill this way because a parcel costs them space as much as mass, and an engine that bills only on
  mass under-charges systematically on bulky goods — silently, because every quote looks fine. The
  **divisor is configured per rule**, never a constant: 5000 and 6000 are both common for cm/kg and an
  air carrier's differs from a road carrier's, so a constant would be wrong for somebody on day one
  and wrong invisibly. The billable weight is the **maximum** of the two; taking the minimum ships a
  heavy small parcel for almost nothing.
- **`fragile_surcharge`** — because an attribute that reaches the engine and changes nothing is
  **worse** than one that never arrived: an operator ticks the box, sees it on the product, and
  believes the shop is doing something. Charged once per basket, since the extra handling is a
  property of the parcel rather than of each item; a shop wanting a carrier restriction instead
  expresses that as a gate, and this rule is deliberately not both.

### `fragile` moved, and the old column is RETIRED

D67.4a, and the direction matters: the context stays **pure** — one `data` blob, no queries — so
adding a `ProductUnit` lookup would have broken that on a hot path. Fragility is a shipping attribute
and now sits beside the dimensions and the weight, where every other one already was.

`ProductUnit.fragile` is **dropped** in `20260908240000_fragile_moves_to_shipping`, per M58 T58.8: a
milestone that adds without retiring produces the duplicate it was meant to remove. 🔴 **The values
are carried over first.** A retirement that silently un-flagged every fragile product would be data
loss dressed as a refactor, and invisible — at the destination an absent JSON key reads exactly like
`false`. A unit belongs to a translation GROUP rather than an entry (D38.5), so the flag propagates to
every entry in the group, which is right rather than approximate: a product fragile in English is
fragile in Persian.

### The two declarations the ACs ask for

- **AC 7 — how lines combine into a parcel.** Volumes are **summed**, quantity included. That is not
  what a packer does; a real answer needs bin-packing, the carton catalogue and an orientation per
  item. Summing is chosen because it errs upward — the rule cannot under-bill, which is the failure it
  exists to prevent — and because it is explicable to an operator. A shop needing true cartonisation
  needs a packing model, which is a feature rather than a better constant.
- **AC 8 — `provider_quote`.** `CarrierQuoteRequest` gains `totalVolumeCm3` and `fragile`. A carrier
  API given no dimensions quotes a **different parcel**, and the shop finds out on the invoice.

### Verification

`test/unit/shipping-volumetric.test.ts` (12), and AC 1 is asserted **first**: the nine existing rate
types by name and in order, plus a `per_kg` basket in a large box pricing exactly as it did before.

| sabotage                                                                      | result    |
| ----------------------------------------------------------------------------- | --------- |
| the billable weight is the minimum of the two rather than the maximum         | ✅ 6 fail |
| the divisor is hard-coded to 5000                                             | ✅ 2 fail |
| `fragile` read as truthy rather than `=== true` (the stored string `"false"`) | ✅ fails  |
| the surcharge charged once per fragile line instead of once per basket        | ✅ fails  |

---

## T67.6 — 🔒 Warranty registration without a serial oracle (#252)

### The task is the refusal, not the registration

`InventoryItem.serial` is unique **per organisation**, and the model already records why: _"a GLOBAL
unique would turn the 409 into a side channel telling one tenant that another holds a serial (the
#533 lesson)."_ A public registration endpoint is that side channel opened deliberately on the front
door — and it is worth more to an attacker than the 409 ever was, because a valid serial is what a
counterfeiter needs to make a fake look real, and an enumerable serial space hands them a list.

Two consequences run through the whole implementation:

1. **Registration is bound to the purchase** (D67.5): the serial **and** the order it was sold on,
   which is something only the buyer has. The alternative — a bare serial field behind a rate limit —
   slows enumeration rather than preventing it.
2. **Every refusal is the same refusal.** Unknown serial · serial not on that order · already
   registered by somebody else · unpaid order — one message, from one function, and the tests assert
   the responses are **byte-identical**. The distinction worth having to an attacker is precisely
   _does not exist_ versus _exists but is not yours_.

### The rest of the decisions

- **Cover runs from the ORDER's payment date** (AC 6). Registering late must not extend cover, or the
  period is set by whenever somebody got round to the form and two buyers of one batch get different
  cover for no reason.
- **The period is a setting**, `warranty_months`, overridable per organisation (AC 9): a shop selling
  appliances and one selling jewellery do not owe the same cover, and it is a commercial promise
  rather than a constant.
- 🔒 **Provenance never reaches the customer** (AC 7). `acquiredAt`, `acquisitionCostMinor` and
  `condition` are the shop's own record; cost above all, because it is the buying price. The response
  schema is `additionalProperties: false`, so a future handler that started returning one would fail
  serialisation rather than leak it.
- 🔒 **The attempt budget is keyed by the serial PREFIX**, not by the caller and not by the whole
  serial (AC 4). The attack is **breadth** — one guess each at ten thousand serials — so a per-serial
  counter never reaches its limit while the enumeration runs to completion, and a per-caller one is
  walked past with a pool of addresses. Fail-closed, on `degradable-counter.ts`'s own exception for
  authentication-adjacent actions.
- The registration is a **data-export section of its own** (`warranties`), not folded under `orders`:
  it outlives the order in a way the order's record does not describe, and the question a person asks
  is _what am I still covered for_. Erasure **retains** it and detaches the person — a shop that
  deleted it would have quietly ended cover it still owes.

### 🔴 Two findings, both from sabotages that PASSED

**1. The Redis double had no `incr`.** `degradable-counter.ts` is built on it, and the double
supported `expire` but not `incr` — so every counter call threw, and a fail-closed counter reads a
throw as _the store is down_ and refuses. Every request in this file 422'd. A test written against
that would have been a test of the double's gap, passing for exactly the wrong reason. `incr` added.

**2. Removing the organisation filter from the serial lookup broke no test.** The AC 8 case had the
other tenant's piece simply not on this order, so the _order_ check refused it either way — the
organisation guard was never the thing under test. Rewritten as the case the per-organisation
uniqueness exists for: **two shops legitimately using the same serial**, each registering against
their own order, and each registration binding to its own piece. The sabotage now fails.

### Registries

`WarrantyRegistration` — `scoped()`, `retained()`, `holds: personal` (`userId` + `email`,
`export: summary`, `erase: retain`), an `export-sections.ts` section, an `export-records.ts` builder,
a furnishing factory witnessed by the covered piece's serial, and a leakage-matrix factory. Eleven
`DELIBERATELY_UNSCOPED` entries across the milestone's services, each stating that the function takes
the organisation as an argument and narrows by it literally — and one, `resolveCostingMethod`, that
could not use the helper at all, because it walks the organisation and **then** root.

`correctReceiptCost` gained a required `organizationId` as a result: the parent-scope registry caught
it reading a `StockMovement` without going through `ProductUnit`, which is where a movement's
organisation lives.

### Verification

`test/integration/warranty-registration.test.ts` (11).

| sabotage                                                           | result                                                                                                       |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| a distinct "already registered" message                            | ✅ fails                                                                                                     |
| the order reference is not checked against the piece               | ✅ fails                                                                                                     |
| cover starts at registration rather than at the order              | ✅ 2 fail                                                                                                    |
| the attempt budget keyed by the whole serial instead of the prefix | ✅ 2 fail                                                                                                    |
| the serial lookup crosses organisations                            | ⚠️ **passed** → the fixture could not isolate it; rewritten around two shops sharing a serial, then ✅ fails |

---

## 🔴 What the gate found, and why that section is here

The first full run went **9/10 and then failed at `test`** — seven failures in five files,
every one of them this branch's doing. They are written up because the most useful of them is
invisible in the diff that caused it.

**1. This milestone's own permissions could be granted to nobody.** `inventory_cost` and
`stocktake` were declared in the catalogue and expanded to by **no capability at all**, which is
**#691 exactly**: `commerce.margin` is gated on `inventory_cost.report`, so it answered **403 to
every actor including a super-admin**, from the commit that added it. The route scanner in
`permission-reachability.test.ts` could not see it — the reports endpoint is generic
(`/reports/:key`) and the gate sits on the report DEFINITION — so it was the _declared_-permission
rule that caught what the _route_ rule structurally cannot. That is the argument for keeping both.

The fix is four capabilities in two pairs, splitting what the catalogue's own comments already
argued should be split, plus the migration that grants them (`20260908260000`):

| capability                | what it grants                           | why it is its own grant                                                                                                                                                             |
| ------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inventory_cost:manage`   | `inventory_cost` view/list/search/report | the acquisition cost is what the shop PAID; `orders:manage`'s read-only `inventory` exists so a desk sees what is on the shelf                                                      |
| `costing_policy:manage`   | `inventory_cost.config`                  | declaring the method restates every margin figure from its effective date — an accounting-policy change; the person who reads the reports is not the one who changes what they mean |
| `stocktake:manage`        | `stocktake` view/list/search/create/edit | warehouse-floor work                                                                                                                                                                |
| `stocktake_review:manage` | `stocktake.process`                      | closing a count writes an adjustment for ANY quantity — the counter must not be the approver                                                                                        |

**2. A comment of mine was false, and four M38 tests proved it.** `cost-entry.ts` claimed "an
instance that has never touched the currency table still records costs". It never did —
`getDefaultCurrency()` is the first line of the function — and `inventory-items` and
`serial-verification` build a priced piece on an empty database. The **requirement** is right (a
cost with no currency is the defect the triple replaces); the comment was wrong. Comment corrected,
fixtures given the default currency `prisma/seed/currency.ts` gives every real instance.

**3. The `spend-basis` guard and this branch disagreed, and the guard was half right.** Its rule
read "exactly two callers, one per metered ledger, and every consumer goes through them". The margin
report converts **order revenue** — not a ledger, with no basis to duplicate — and routing it through
`notifications/spend-basis.ts` to satisfy the letter would be precisely the coupling that file's own
split exists to prevent. Restated as **one basis per ledger plus declared non-ledger callers**, each
owing a written reason, with a ratchet asserting a stale entry cannot outlive its caller. A third
_ledger_ basis is still refused; an undeclared caller is still named.

**4. `warranty_months`** joins the pinned overridable set — cover length is a commercial promise a
company makes its own customers, not an instance constant.

Both guards I touched were sabotaged afterwards and **both went red**.

One suspicion was chased and **turned out to be wrong**: `order_reopen:manage` appeared to expand to
a permission that does not exist. It does not — `orders.reopen` is a dotted RESOURCE key in the
catalogue with a single `create` action, so the expansion is correct. Checked before filing anything.

## Testing & verification

Ten of ten, on `70e16b1b`:

| command                                                                                  | result                                                                 |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| typecheck (four tsconfigs) · lint · build · format:check                                 | ✅                                                                     |
| `gen:inventory:check` · `gen:bundles:check` · `gen:collection:check` · `gen:index:check` | ✅                                                                     |
| `spec:diff`                                                                              | ✅ with the `breaking-change` label (3 rows, below)                    |
| `test`                                                                                   | ✅ **870 files · 9,017 passed · 8 skipped**, 817 s at `TEST_WORKERS=4` |

From `1a13aee5` (863 files / 8,930 tests) this branch adds **7 test files and 87 tests**.

Per task: `inventory-cogs` 11 · `inventory-costing` 15 · `inventory-cost-entry` 10 ·
`margin-report` 10 · `stocktake` 11 · `shipping-volumetric` 12 · `warranty-registration` 11.
Every task carries its sabotage table above, including the **two that passed** and the stronger
tests they forced.

## Migrations & ops

| migration                                  | what it does                                                                                                                                                                                                                                                                                       |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20260908220000_inventory_costing`         | `CostingMethod` enum, `InventoryCostingPolicy`, the cost triple on `StockMovement` and `InventoryItem`, and CHECK constraints making **half a cost** impossible. Seeds `icp_root_default` (`WEIGHTED_AVERAGE`) at the epoch, so every historical instant already has an answer.                    |
| `20260908230000_stocktake`                 | `Stocktake` + `StocktakeLine`. The line uniqueness index is **`NULLS NOT DISTINCT`** — without it two non-serial lines for one unit are both legal and the count silently double-adjusts.                                                                                                          |
| `20260908240000_fragile_moves_to_shipping` | 🔴 **Data-carrying, then destructive.** Copies `ProductUnit.fragile` into `entries.data->shipping->fragile` (joined through `translation_group_id`, because a unit belongs to a group and not to an entry), and only then `DROP COLUMN`. Irreversible in the down direction by design — see below. |
| `20260908250000_warranty_registration`     | `WarrantyRegistration`.                                                                                                                                                                                                                                                                            |

**New permission resources:** `inventory_cost` (`view` / `report` / `config`) and `stocktake`
(`create` / `edit` / `process`). **New setting:** `warranty_months`, overridable per organisation.
**New system stock reasons:** `cost_correction`; and `stocktake` is **promoted to `isSystem: true`**
because T67.4 now writes it by key — a reason code operators can rename would break the writer.

No manual step, no script to run per environment, no env-var change.

## Behavior / compatibility

🔴 **`ProductUnit.fragile` is removed** — the flag moves to the entry's `shipping.fragile`, where the
rest of the shipping shape already lives and where the rate engine reads it. It was **not** made
additive on purpose: leaving the column would have left two sources for one fact, and the one the
engine ignores is the one an operator would keep setting.

**It is not an API break.** The column was never exposed — `fragile` appears **nowhere** in
`docs/endpoints/openapi.json`, on this branch or on `main` (checked, not assumed) — so no row is
owed in `docs/api-versioning.md` and the `breaking-change` label is not warranted on this account.
The break is internal, and the migration carries every existing value across before dropping the
column, so no instance loses a flag.

🔴 **The API break is elsewhere, and it is the capability enum.** Making the milestone's permissions
grantable widens `admin.capabilities[]` by four values on `POST /admin/auth/login`,
`GET /admin/auth/me` and `PATCH /admin/auth/me` — `response-property-enum-value-added`, breaking
three times over. It is the **third** entry for this field and the first that was not a choice: the
only way to avoid it was to leave the permissions ungrantable, which is the defect. The row is
written in `docs/api-versioning.md` naming all four values, and this MR carries `breaking-change`.
The same four on the REQUEST enums of `POST /admin/roles` and `PUT /admin/roles/{id}/capabilities`
are **not** breaking — a request that was valid before still is.

**A client exists? No.** As of 2026-09-08 nothing consumes this API, so the break cost the paperwork
and nothing else.

`ShippingLine` and `CarrierQuoteRequest` both gained fields (`totalVolumeCm3`, `fragile`) — additive,
and every construction site inside the repo is updated in this branch.

Everything else is additive: four new nullable columns on each of two existing models, four new
models, two new rate rule types (`SHIPPING_RATE_TYPES` 9 → 11), one new report (17 → 18), and one new
public route.

## Security 🔒

- **The warranty endpoint is the security surface of this milestone**, and its whole design is the
  refusal: purchase-bound registration, byte-identical refusals across four negative paths, and a
  fail-closed attempt budget keyed by the serial **prefix** rather than the caller or the serial.
- **Provenance never leaves the shop.** The registration response is `additionalProperties: false`
  over four fields; `acquisitionCostMinor` above all — a margin is a subtraction away from it.
- **`commerce.margin` is gated on `inventory_cost.report`, not `orders.report`**, for the same
  reason: a margin report discloses buying price to anybody who can subtract.
- **Eleven `DELIBERATELY_UNSCOPED` entries** were added, each stating why. The registry earned its
  place in the same pass: it caught `correctReceiptCost` reading a `StockMovement` without going
  through `ProductUnit`, which is where a movement's organisation actually lives. It now takes
  `organizationId` and narrows by it.
- Erasure **retains** a warranty registration and detaches the person — deleting it would quietly end
  cover the shop still owes.

## Reviewer guide

Start with these three, in this order:

1. **`src/services/inventory/costing-policy.ts`** — the only reader of the costing method, and the
   deviation from D67.1 (a table, not a setting) is argued in its header.
2. **`src/services/inventory/cogs.ts`** — pure, no Prisma, and the two methods sit side by side.
   `buy 100, buy 120, sell one → FIFO 100 / weighted average 110` is the whole of it.
3. **`src/services/inventory/warranty.service.ts`** — one `refuse()` used by every negative path is
   the security property, written so it cannot drift apart.

Then `stocktake.service.ts`, where the entire task is one line:
`adjustment = counted − (snapshotExpected + movedSince)`.

## Refs

Closes #247 · Closes #400 · Closes #249 · Closes #251 · Closes #252.

Filed during the work: **#758** — importing acquisition cost (T67.2 AC 2), deliberately unmet,
because an importer derives its columns from a registered exporter and there is no stock exporter.
Breakdown: `docs/milestones/M67-inventory-fulfilment-depth.md`.

## Checklist

- [x] All ACs met / DoD passed — except T67.2 AC 2, stated above and filed as #758
- [x] Green gate: ten of ten — 870 files, 9,017 tests
- [x] Docs + OpenAPI + the `api-versioning.md` row + memory updated
- [x] `breaking-change` applied, with the row written first
- [x] No AI trace
- [x] Every task carries sabotage evidence; the two sabotages that PASSED are written up, not hidden
