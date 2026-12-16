# Milestone M39 — Order Desk & Manual Orders (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 38 of 38 issues closed. The status line below is the one this document carried while the milestone was built.
>
> Status: **APPROVED and briefed, 2026-08-30.** Every open question and both owner gates are
> answered in `## Decisions taken` and folded into the tasks they affect as numbered acceptance
> criteria. Ready for a parallel session: `/do-milestone M39` — but note its dependency on M38.
>
> Issues #66–#71 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T39.<n><letter>`.

## Recap — goal (from → to)

- **From:** an order can be born in exactly one place. `createOrderFromCart`
  ([src/services/checkout/checkout.service.ts:144](../../src/services/checkout/checkout.service.ts#L144))
  is a single 400-line function that reads the cart, resolves sale rules, quotes shipping, resolves
  two tax contexts, computes the money, holds the pieces, builds the rules snapshot, places a wallet
  hold and writes the order — all inline. The admin surface beside it is read-and-workflow only:
  [src/routes/admin/orders.routes.ts](../../src/routes/admin/orders.routes.ts) is **109 lines** with
  four routes (list, get, advance state, refund). A phone sale is impossible.
- **To:** an operator builds an order for a customer — picking the pieces, the address, the shipping,
  a negotiated price — and it comes out **byte-identical in every money field** to the same order
  placed through the storefront, because both paths call the same composition pipeline. Every manual
  intervention is bounded, reasoned and attributable.

**Effort:** XL — the largest milestone since M29. **Deps:** M33 T33.1 (the order desk is a role, not
super-admin), M37 T37.1 (a price override without a field-level diff is unauditable), M38 T38.1
(a quantity on a line, if the owner takes that gate). **Needed by:** M32 admin-panel commerce screens,
M40 (a return needs an order that can be edited after the fact), M43 (discretionary-discount margin
reporting).

## What the Quark precedent actually shows

Quark's `Modules/Cart` is six years of a real order desk in production, and it is the most useful
precedent in the whole reference codebase — because the two areas the owner named as most-revised are
exactly the two this milestone builds. Read directly, it gives **five things to take**, **four gaps in
our own scope it exposes**, and **four things to refuse**.

### Take

| Finding                                                                                                                                                                                                                                                                                                 | Where                                   | Why it matters                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One code path, two entry points.** `addWareItem($ware, $count)` (customer) computes price through `WarePriceCalculator` and then calls `addWareItemByAdmin($ware, $count, $price, $discount, …)` (operator). The operator path is the general one; the customer path is it with the prices filled in. | `Services/OrderSaver.php:265,304`       | 🔑 **This is the architecture for T39.1a.** Our divergence risk disappears if the storefront becomes a caller of the operator pipeline rather than a sibling of it. Quark proved the shape works for six years. |
| **`created_by_admin` as a column on the order**                                                                                                                                                                                                                                                         | `cart_orders`                           | The operator-created marker is not speculative — it is load-bearing for reporting, for support and for "why does this order have no consent record".                                                            |
| **`overall_discount` — "Discount manually added by the admin" — a column _separate from_ `items_discount` and `coupon_discount`**                                                                                                                                                                       | `cart_orders`                           | Confirms T39.3's separated reporting was right, and that the separation belongs in the **schema**, not in a report query.                                                                                       |
| **A free line is a line with `ware_id = 0` and a manual `title`** (`title` is commented "when ware_id=0")                                                                                                                                                                                               | `cart_items`, `OrderSaver::addFreeItem` | Confirms T39.2's "a different origin, not a different calculation". A free line is not a second table.                                                                                                          |
| **`lock` on the order suppresses price refresh** — `if (!$this->order->lock) { $this->refreshItemPrice($item); }`                                                                                                                                                                                       | `Services/OrderRefresher.php:77`        | 🔑 A hand-negotiated price must survive a catalogue price change. Without this flag, every recomputation silently overwrites the operator's work. We would have discovered this the hard way.                   |

Also worth taking as shape: **`OrderRefresher` recomputes the entire order after any mutation** rather
than patching totals incrementally, and refuses to run at all once the order is past `raised`
(`canProceed()`). Recompute-everything is the only approach that keeps a discounted, taxed,
shipped, coupon-carrying order self-consistent.

### Gaps in our own scope that Quark exposes

These are **not** in issues #66–#70. They are in Quark, they are obviously needed, and leaving them
out would ship an order desk that cannot close a sale.

| Gap                                                                                                                                                          | Quark evidence                                                          | Consequence for us                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Recording a payment the operator received** (cash, transfer, card machine) — with amount, `effected_at`, receipt image, bank tracking number and direction | `PanelOrdersController::savePaymentProcessing`, `changePaymentStatus`   | #70 gives the customer a link. It gives the operator **nothing** for the money that arrives by other means, which for a relationship sale is most of it. → **T39.5c**                                           |
| **Partial payment.** `cart_orders` carries **both** `payable_amount` and `paid_amount`, and `refreshPaidAmount()` derives the latter from the transactions   | `cart_orders`, `changePaymentStatus`                                    | Our `Order` has `totalCents` and a four-value `PaymentStatus` enum (`PENDING/PAID/FAILED/REFUNDED`) and **no paid amount at all**. A deposit against a high-value piece is unrepresentable. → **T39.5d**, gated |
| **The operator's lookup surface**: search wares, search users, fetch one ware, list a user's addresses                                                       | `PanelOrdersController::wareSearch, userSearch, fetchWare, addressList` | Unglamorous and absolutely required. An order desk you cannot search from is a demo. → **T39.1d**                                                                                                               |
| **Editing an order that already exists**, through per-concern "processing" modals: payment, inventory, coupon, shipping                                      | `PanelOrdersController::fetch*Processing / save*Processing`             | #66 says "create and edit"; the _edit-after-finalisation_ case is the hard half and needs its own task. → **T39.1j**                                                                                            |

### Refuse

| Anti-pattern                                                                                                                                                                                                                               | Evidence                                                                                          | Our rule                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴 **Money and quantity in floating point**                                                                                                                                                                                                | `addPriceField()` is `float(20, 8)` for _every_ money column; `cart_items.count` is `float(15,2)` | Settled here long ago: money is integer minor units. A negotiated discount allocated across lines in binary floating point cannot be made to reconcile to the cent, which is the one thing T39.3 must guarantee. |
| 🔴 **Thirteen booleans instead of a state** — `drafted, raised, confirmed, construction_started, construction_ended, preparation_started, preparation_ended, sent, delivered, rejected, cancelled, declined` alongside an integer `status` | `cart_orders`                                                                                     | This repo already replaced exactly this with data-driven `OrderState`/`OrderTransition` (M29 T29.13). A draft order is a **state in the existing graph**, not a fourteenth boolean.                              |
| 🔴 **`has_tax` as a boolean on a free line** — `"single_tax" => $has_tax ? TaxSaleSettingPanel::getTotalPercent(...) : 0`                                                                                                                  | `OrderSaver::addFreeItem:330`                                                                     | A boolean cannot express a reduced rate, an exemption, a reverse charge or an export. T39.2a makes the **tax class mandatory and unbiased** — there is no default and no boolean.                                |
| 🔴 **A recomputation that silently deletes lines** — `removeItemIfOutOfStock($item)` drops the row and moves on                                                                                                                            | `OrderRefresher.php:244`                                                                          | Deleting a line out from under an operator mid-negotiation is data loss disguised as tidiness. We **flag and refuse to finalise**; we never delete.                                                              |

Two more observations, recorded because they cost nothing now and would cost a migration later:
`cart_orders` carries a **`locale`** snapshot ("the site locale of which the purchase has been
effected in") — our `Order` has none, and an operator-created guest order therefore has no locale to
notify in; and `payment_relations` is a **polymorphic transaction↔model join**, so one Quark
transaction can settle several things, where our `PaymentTransaction.relatedType/relatedId` binds to
exactly one.

## Entry criteria

- [ ] M33 T33.1 merged — every task here names a capability, and `orders:manage` alone is far too
      coarse to separate "may build a draft" from "may finalise" from "may discount beyond the bound".
- [ ] M37 T37.1 merged — a price override with no field-level diff is an unauditable money change.
- [ ] **Owner gate T39.0a** — the pricing authority model (below). Nothing in T39.3 can be built
      without it.
- [ ] **Owner gate T39.5d** — partial payment. It changes what `PaymentStatus` means.
- [ ] Owner approves this breakdown.

## Exit criteria — the milestone DoD

1. An operator-built order and a storefront order with identical inputs are **identical field by
   field** across totals, tax breakdown, per-line net/tax, rules snapshot and invoice figures —
   asserted by a parity test that is a merge gate, not a one-off.
2. No manual path bypasses stock, tax, workflow or consent. A draft holds its pieces through the same
   reservation service and releases them when it dies.
3. Every discretionary money movement — a free line, an order discount, a line override — is bounded
   by settings, requires a reason, names a capability, and appears in change history with the actor
   and the before/after totals.
4. Discretionary discounts are distinguishable from coupon discounts **in the schema**, so margin
   reporting is not a guess.
5. Holds are manageable from the back office, and converting one to an order never makes the piece
   momentarily available — proved under a concurrent purchase attempt.
6. An assisted sale can be paid: by a link, or by the operator recording money that arrived elsewhere.
   No card data touches this system on any path.
7. Green gate on every commit; no AI trace.

## Task dependency order

```
T39.0a (owner gate: pricing authority)
   │
T39.1a  extract the composition pipeline ─────────────────────┐
   ├── T39.1b  draft lifecycle + expiry                       │
   │      ├── T39.1c  line management + full recompute        │
   │      │      ├── T39.1f  address / shipping / slot / coupon
   │      │      │      └── T39.1g  finalisation + parity gate
   │      │      │             ├── T39.1h  provenance & suppression
   │      │      │             └── T39.1j  editing a live order
   │      │      ├── T39.1i  edit lock + price lock
   │      │      ├── T39.2a ─ T39.2b   free lines
   │      │      └── T39.3a ─ T39.3b ─ T39.3c   discounts & overrides
   │      └── T39.4c  convert hold → draft
   └── T39.1d  operator lookups ── T39.1e  customer selection/creation

T39.4a  hold list ── T39.4b  extend / release ── T39.4d  expiry notice
T39.5a  payment link ── T39.5b  amount binding
T39.5c  manual payment recording ── T39.5d  partial payment (gated)
```

## Effort roll-up

| Task   | Effort       | Task   | Effort    |
| ------ | ------------ | ------ | --------- |
| T39.0a | S (decision) | T39.2a | M         |
| T39.1a | L            | T39.2b | S         |
| T39.1b | L            | T39.3a | M         |
| T39.1c | M            | T39.3b | L         |
| T39.1d | M            | T39.3c | M         |
| T39.1e | M            | T39.4a | S         |
| T39.1f | M            | T39.4b | M         |
| T39.1g | L            | T39.4c | M         |
| T39.1h | M            | T39.4d | S         |
| T39.1i | M            | T39.5a | L         |
| T39.1j | L            | T39.5b | M         |
|        |              | T39.5c | M         |
|        |              | T39.5d | L (gated) |

Roughly **6 L + 10 M + 4 S + 2 gates**. The milestone is genuinely XL and should not be attempted as
one merge request; T39.1a–T39.1c are the foundation and are worth landing alone.

---

### T39.0a — Owner gate: the pricing authority model `effort:S` · deps: none

**Goal / why:** #71's own entry criteria asks it and nothing in T39.3 can be specified without the
answer: **may an operator set any price, or only within bounds?** This is a business-control decision
with a direct schema and permission consequence, not an implementation detail.

**Personas:** 💰 Finance · 🔒 Security · 📊 Product

**Current state:** there is no discretionary pricing at all. The only way to honour a negotiated price
today is to mint a single-use coupon through
[src/services/coupon/coupon-admin.service.ts](../../src/services/coupon/coupon-admin.service.ts),
which distorts coupon reporting, records no reason, and has no bound. Quark's answer was
`setOverallDiscount($amount)` — a plain setter with **no bound, no reason and no permission check**,
which is the outcome to avoid.

**Target state:** a written decision selecting one of three models, recorded in this document and in
`docs/milestones/commerce-decisions.md`:

- **A — Unbounded.** Any operator with the capability sets any price. Simplest; no approval flow.
  Every change is still audited.
- **B — Bounded with override (recommended).** Settings carry a maximum percentage and a maximum
  absolute amount. Within them, an operator with `orders:discount` proceeds. Beyond them, a second
  capability `orders:discount:override` is required, and the override is separately reported.
- **C — Bounded with approval.** As B, but exceeding the bound raises an approval request to a
  supervisor rather than being permitted by a capability. Adds a queue, a notification and a state.

**Affected files (likely):** this document, `docs/milestones/commerce-decisions.md`,
`src/services/settings/commerce-settings.ts`.

**Sub-tasks:**

- [ ] Present the three models with their cost, to the owner, with B recommended.
- [ ] Record the decision and the chosen default bounds.
- [ ] Fix the capability names T39.3c will use.

**Acceptance Criteria (AC):**

1. Given the decision, then this document names the chosen model and T39.3c's ACs are rewritten to
   match it before any code is written.
2. Given model B or C, then the default maximum percentage and maximum absolute amount are recorded
   as settings keys with their defaults.
3. Given model C, then the approval state, its notification and its capability are specified before
   T39.3c starts.
4. The model is **A — unbounded** (D39.1): a holder of `orders:discount` sets any price, with no
   ceiling and no approval flow.
5. Given an operator WITHOUT `orders:discount`, then the discretionary-price field is absent from the
   payload, not merely refused — someone who cannot price does not see a price box.
6. Given any discretionary price, then a non-empty reason is mandatory; an empty or whitespace reason
   is a keyed 422, never a warning.
7. Given a discretionary price, then it is audited with the amount before and after.
8. Given reporting, then discretionary prices are counted separately from coupon discounts, so "what
   was given away this month, and why" is answerable without reading orders one by one.

**Definition of Done (DoD):**

- [ ] The owner has chosen, in writing
- [ ] T39.3a–c rewritten against the choice
- [ ] No code written under this task

**Test notes:** none — this task's output is a decision.

**Risks / edge cases:** choosing A now and B later is a migration plus a permission rollout plus a
retroactive reporting gap. Choosing B now and relaxing to A later is a settings change. The
asymmetry argues for deciding B unless the owner is certain.

---

### T39.1a — Extract the shared order-composition pipeline `effort:L` · deps: none

**Goal / why:** the single highest-value task in the milestone. `createOrderFromCart` is a 400-line
function that _is_ the pricing rules, and a second creation path written beside it will diverge — not
immediately, but at the third change to tax or shipping that only one path receives. Extract the
pipeline once, and both paths become callers.

**Personas:** 🗄️ Data · 💰 Finance · 🌐 API · 🧪 QA

**Current state:** [src/services/checkout/checkout.service.ts:144](../../src/services/checkout/checkout.service.ts#L144)
inlines, in order: guest-enabled check, consent check, email resolution, `buildCartView`, currency,
`resolveSaleRules`, the digital-requires-account rule, `assertRequiredCustomerFields`,
`findProductEntriesByIds`, the whole shipping branch (`resolveShippingOffers`, method validation,
`resolveDeliverySelection`), **two** `resolveTaxContext` calls (physical destination + digital
billing), `computeOrderMoney`, the `expectedTotalMinor` re-confirmation, `holdCartForCheckout`,
`initialStateKey`/`getWorkflowVersion`, `buildOrderRulesSnapshot`, the slot-booking `afterCreate`
hook, the wallet hold, `createOrder`, and the full-coverage `transitionOrder`. Every one of those is a
rule the order desk needs and none of them is reachable independently.

**Target state:** a new `src/services/order/order-composition.ts` exposing a pipeline over an explicit
input — buyer, lines, address, shipping selection, coupons, adjustments, currency — that returns the
resolved money, tax contexts, shipping decision, rules snapshot and line snapshots **without writing
anything**. `createOrderFromCart` becomes a thin adapter: cart → composition input → pipeline →
`createOrder`. The order desk is a second adapter over the same pipeline. Cart-specific concerns
(guest cookie, `expectedTotalMinor` re-confirmation) stay in the checkout adapter where they belong.

**Affected files (likely):** new `src/services/order/order-composition.ts`,
`src/services/checkout/checkout.service.ts`, `src/services/checkout/order-money.ts`,
`src/services/order/order-rules-snapshot.ts`, `src/services/cart/cart.service.ts`.

**Sub-tasks:**

- [ ] Define the composition input type — deliberately **not** `CartWithLines`; a cart is one source
      of lines, not the only one.
- [ ] Move sale-rule resolution, the shipping branch, both tax-context resolutions, money computation
      and snapshot building into the pipeline, unchanged in behaviour.
- [ ] Leave writes, holds and the wallet entirely outside it — the pipeline is pure with respect to
      the database beyond its reads.
- [ ] Rewrite `createOrderFromCart` as an adapter and delete the duplicated logic.
- [ ] Keep the two-tax-context mixed-basket behaviour (M29 T29.15 AC3) intact and covered.

**Acceptance Criteria (AC):**

1. Given the existing test suite, then **it passes unmodified** after the extraction — this is a
   refactor, and any test that had to change is evidence that behaviour moved.
2. Given a mixed physical/digital basket, then two tax contexts are still resolved and the digital
   lines are still supplied where the customer is, asserted as today.
3. Given the pipeline, then it performs no writes: called twice with the same input it produces the
   same output and leaves no rows behind, asserted against a row-count snapshot.
4. Given an all-digital basket, then no shipping method is required, no fee is charged and no address
   is demanded — the existing AC1 behaviour, now proved through the pipeline.
5. Given a shipping method with its own tax class, then the fee is taxed at that class (existing AC8).
6. Given `createOrderFromCart` after the change, then it contains no tax, shipping or money arithmetic
   of its own — verified by inspection and recorded in the MR.
7. Given the pipeline's inputs, then quantity is representable per line even while the catalogue is
   one-of-one, so M38 does not force a second extraction.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] The pre-existing suite passes **unmodified**
- [ ] Green gate: `npm run typecheck && npm run lint && npm run format:check && npm test && npm run build`
- [ ] 🔒 No security-relevant change (stated explicitly in the MR)
- [ ] Docs updated and the MCP note refreshed
- [ ] No AI trace; style matches the neighbouring files

**Test notes:** the strongest possible evidence here is the untouched suite. Add a golden-value test
that pins one fully-loaded order's money output (mixed basket, coupon, shipping with its own tax
class, reverse charge) so a later refactor cannot drift it silently.

**Risks / edge cases:** this is a large refactor of the most business-critical function in the
codebase, done **before** any feature depends on it — deliberately, so it lands on its own and can be
reverted on its own. Doing it as part of T39.1b instead would mix a refactor and a feature in one
diff, which is how a subtle money regression ships unnoticed.

---

### T39.1b — Draft order lifecycle `effort:L` · deps: T39.1a

**Goal / why:** an operator needs somewhere to build. A draft is a real order in a non-customer-visible
state that holds its pieces, can be mutated freely, and cannot leak or leak stock.

**Personas:** 🎨 Admin experience · 🔒 Security · 🗄️ Data

**Current state:** an order comes into existence already valid and already in the workflow's initial
state (`initialStateKey()`). There is no half-built order. `OrderState` carries a `customerVisible`
flag ([prisma/schema.prisma:2461](../../prisma/schema.prisma)) which is exactly the hook a draft
needs, and `OrderStateCategory` already distinguishes pending from terminal.

**Target state:** `draft` as a seeded `OrderState` with `customerVisible: false`,
`stockCommitted: false`, category `PENDING`, plus transitions `draft → <initial>` (finalise) and
`draft → cancelled` (abandon). Creating a draft acquires holds through
`src/services/cart/reservation.service.ts`; abandoning or expiring releases them. A draft carries an
`expiresAt` from a new setting and a scheduled job kills stale ones. **No new state machine** — the
draft lives in the existing workflow, per the Quark refusal above.

**Affected files (likely):** `prisma/seed/order-workflow.ts`, `prisma/schema.prisma` + migration,
new `src/services/order/order-desk.service.ts`, `src/services/order/workflow/effects.ts`,
`src/services/settings/commerce-settings.ts`, `src/routes/admin/orders.routes.ts`,
`src/workers/` (the expiry job).

**Sub-tasks:**

- [ ] Seed the `draft` state and its two transitions; the finalise transition carries the effects.
- [ ] `Order.expiresAt` (nullable — only drafts have one) + `Order.isDraft` derived from the state, not
      duplicated as a column.
- [ ] Create-draft endpoint: buyer + optional starting lines, holds acquired all-or-nothing.
- [ ] Abandon endpoint: releases holds, records the actor and reason.
- [ ] Scheduled expiry through the existing queue, releasing holds and transitioning to cancelled.
- [ ] Exclude drafts from **every** customer-facing read: order list, order detail, invoice, downloads,
      account history, notifications.
- [ ] Exclude drafts from revenue reporting and from the dashboard's totals.

**Acceptance Criteria (AC):**

1. Given a draft order, then it is invisible on every customer-facing endpoint — asserted by an
   enumerated sweep of the customer order routes, not by spot-checking one.
2. Given a draft with lines, then each stock-holding piece has an active `Reservation` attributable to
   the draft, and the piece reads as reserved.
3. Given an abandoned draft, then every hold is released, the pieces read as `in_stock` again, and the
   order sits in a terminal cancelled state.
4. Given a draft older than the configured expiry, then the scheduled job releases its holds and
   cancels it exactly once; running the job twice changes nothing further.
5. Given a draft, then it appears in no revenue figure, no tax report and no dashboard total.
6. Given a draft creation where one piece is unavailable, then no holds are retained and no order row
   exists — all-or-nothing, asserted after a forced failure on the second piece.
7. Given a draft, then it has no invoice number, no consent record and no payment attempt until it is
   finalised.
8. Given the draft state, then it is seeded as data and an owner may rename its label without a
   migration.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] The customer-visibility sweep is a **generated** test over the route table, so a future customer
      route cannot forget it
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC1 deserves the M30 conformance machinery — enumerate customer order routes and
assert a draft 404s on each. AC4 needs the job run twice.

**Risks / edge cases:** the failure mode that hurts is a forgotten draft holding a one-of-one piece
indefinitely, which is why expiry is in this task rather than a later refinement. The second is a
draft leaking into a report — revenue that does not exist. Both are exclusion problems, and exclusion
by enumeration rots; prefer a single `isDraft` predicate that every query composes.

---

### T39.1c — Line management and full recomputation `effort:M` · deps: T39.1b

**Goal / why:** adding, changing and removing lines on a draft, with the whole order recomputed after
every mutation so it can never be internally inconsistent.

**Personas:** 💰 Finance · 🎨 Admin experience

**Current state:** `OrderLine` has **no quantity** — the model is one-of-one and a line is a piece.
Lines are written once, inside `createOrder`, and never mutated. `CartLine` has a
`@@unique([cartId, productEntryId])` making a piece appear at most once.

**Target state:** add/remove/replace a line on a draft; every mutation re-runs the T39.1a pipeline
over the draft's full input and rewrites the money on the order and on every line. Quark's
`OrderRefresher` shape — **recompute everything, never patch a total**. A line whose piece became
unavailable is **flagged, not deleted** (the Quark refusal), and blocks finalisation until resolved.

**Affected files (likely):** `src/services/order/order-desk.service.ts`,
`src/services/order/order-composition.ts`, `src/repositories/order/order.repository.ts`,
`src/routes/admin/orders.routes.ts`.

**Sub-tasks:**

- [ ] Add-line: acquire the hold first, then recompute; a failed hold leaves the draft untouched.
- [ ] Remove-line: release the hold, then recompute.
- [ ] Recompute as a single transaction rewriting order money + all line money together.
- [ ] Unavailable-line flagging that surfaces on read and blocks finalisation.
- [ ] Quantity carried through, so M38 needs no rework here.

**Acceptance Criteria (AC):**

1. Given any line mutation, then the order's `subtotal/discount/shipping/total/net/vat` and **every**
   line's `netCents`/`taxCents`/`taxClassKey` are rewritten together, and the lines sum to the order to
   the cent.
2. Given a line added for a piece already held by someone else, then the request is refused with a
   keyed conflict and the draft is byte-identical to before the call.
3. Given a line removed, then its hold is released in the same transaction as the recomputation.
4. Given a piece that becomes unavailable after being added, then the draft reads with that line
   flagged, and finalisation is refused naming the piece — the line is **not** deleted.
5. Given a mutation that throws mid-recompute, then the draft retains its previous money exactly.
6. Given a shipping-affecting mutation (adding the first physical line to a digital draft), then the
   shipping requirement is re-derived, not left stale.
7. Given a draft with a coupon, then the coupon is re-evaluated after every mutation and its discount
   reflects the new basket.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC1 is the invariant worth a property-style test over generated baskets. AC5 needs an
injected failure inside the transaction.

**Risks / edge cases:** the temptation is to patch totals incrementally for speed. It is wrong for the
same reason it was wrong in Quark: a discount allocation, a tax re-resolution and a shipping re-quote
all interact, and an incremental path will eventually produce an order whose lines do not sum to its
total. Recompute, and if it is slow, make it fast — do not make it partial.

---

### T39.1d — Operator lookups: pieces, customers, addresses `effort:M` · deps: T39.1b

**Goal / why:** the unglamorous half that decides whether the desk is usable. An operator on the phone
needs to find a piece by reference, a customer by phone or email, and that customer's saved addresses,
in one or two keystrokes.

**Personas:** 🎨 Admin experience · 🔒 Security

**Current state:** [src/services/admin-search/orders.search.ts](../../src/services/admin-search/orders.search.ts)
searches orders only, by number and email, behind `orders:manage`. There is no product-search endpoint
scoped to _sellable and available_ pieces, no customer search shaped for the desk, and no
"this customer's addresses" endpoint for an operator.

**Target state:** three desk-scoped lookups: available pieces (reference, title, price, availability,
current hold if any), customers (name, email, phone, order count, last order), and one customer's
saved addresses. All behind the desk capability, all rate-limited, all returning the minimum needed —
a customer search is a PII surface and an unbounded one is a data-export tool.

**Affected files (likely):** new `src/services/order/order-desk-lookup.service.ts`,
`src/services/admin-search/`, `src/routes/admin/orders.routes.ts`,
`src/repositories/catalog/`, `src/repositories/user/`.

**Sub-tasks:**

- [ ] Piece lookup: matches reference and title, reports availability and any active hold with its
      holder and expiry.
- [ ] Customer lookup: matches email, name and phone; returns a summary, never a full profile.
- [ ] Address list for one customer, scoped to that customer.
- [ ] Rate limiting and a minimum query length on both searches.
- [ ] Audit the customer search — who looked up whom.

**Acceptance Criteria (AC):**

1. Given a piece reference, then the lookup returns it with its availability and, if held, the holder
   and expiry.
2. Given a sold or soft-deleted piece, then it is either excluded or clearly marked unsellable —
   never silently addable.
3. Given a customer search, then it returns a bounded page of summaries and no field beyond the
   declared set — asserted against the response schema.
4. Given a one-character query, then the search is refused rather than returning the whole table.
5. Given an operator without the desk capability, then all three lookups are 403.
6. Given a customer search, then an audit entry records the actor and the query.
7. Given the address list, then it returns only that customer's addresses and 404s for a customer id
   the operator may not see.
8. Given the lookups, then they are rate-limited per operator and the limit is asserted.
9. Given `orders:sell_unpublished`, then an unpublished or draft entry is selectable in operator
   lookup; without it the entry is not returned at all (D39.3).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared explicitly** — this is a PII search surface
- [ ] Endpoint scenarios + round-trip verification per the `endpoint-testing` skill
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC3 is a contract test against the declared response schema, so an added field cannot
leak by accident.

**Risks / edge cases:** a customer search behind a broad capability is the quiet way a customer
database walks out of a building. Bound it, log it, and keep the summary thin.

---

### T39.1e — Customer selection, creation and tax profile `effort:M` · deps: T39.1d

**Goal / why:** an assisted sale is frequently to someone who has never had an account. The desk must
create them — correctly, including the business-buyer tax facts that change the whole order's
treatment — without inventing a second user-creation path.

**Personas:** 🔒 Security · 💰 Finance · 🗄️ Data

**Current state:** users are created by registration and by OTP/Google login. `resolveTaxContext`
([src/services/commerce/tax/](../../src/services/commerce/tax/)) reads the buyer's tax profile and
customer group to decide reverse charge, exemption and place of supply, and
`src/routes/admin/customer-tax.routes.ts` already administers customer tax profiles. Checkout can
also proceed **guest**, with only an email.

**Target state:** the desk can attach an order to an existing user, create a new one, or proceed
guest-with-email exactly as the storefront may. Creating a user goes through the existing user service
— no second path, no password set by an operator, no session created. A business buyer's VAT id is
captured and **validated through the existing validation** before it changes the order's tax, and the
outcome is snapshotted onto the order like any other.

**Affected files (likely):** `src/services/order/order-desk.service.ts`,
`src/services/user/`, `src/services/commerce/tax/customer-tax.service.ts`,
`src/services/auth/`, `src/routes/admin/orders.routes.ts`.

**Sub-tasks:**

- [ ] Attach to an existing user by id, with the desk capability.
- [ ] Create a user through the existing service; no credentials, no session, no auto-login.
- [ ] Guest-with-email path, honouring `checkout_guest_enabled` exactly as the storefront does.
- [ ] Capture and validate a VAT id; refuse to apply reverse charge on an unvalidated one.
- [ ] Record on the order that the customer record was created by an operator.
- [ ] Decide and document whether the new customer is notified that an account now exists.

**Acceptance Criteria (AC):**

1. Given an operator creating a customer, then the user is created through the same service the
   storefront uses, with no password and no session issued.
2. Given a created customer, then no authentication token of any kind is returned in the response —
   asserted against the response body.
3. Given a business buyer with a VAT id, then it is validated through the existing path, and reverse
   charge applies **only** on a validated id; an unvalidated id taxes normally and says so.
4. Given the shop with guest checkout disabled, then a guest desk order is refused for the same reason
   and with the same keyed error as the storefront.
5. Given a customer created at the desk, then their tax profile, group and price list resolve exactly
   as for a self-registered customer — asserted by composing an order for each and comparing.
6. Given a duplicate email, then the operator is told the customer exists and offered the existing
   record; a second user is never created.
7. Given account creation, then the documented notification decision is implemented — either the
   welcome notification fires or the code records explicitly that it does not.
8. Given consent recorded on the customer's behalf, then `ConsentRecord` carries `recordedByUserId`
   (never null on this path), the timestamp, the channel, and the exact version of the text read out
   (D39.4).
9. Given the two paths, then operator-recorded and customer-given consent are DIFFERENT `method`
   values — never the same value with a different author, so a later legal ruling can find every
   affected record with one query.
10. Given a report or a data export, then the two methods are never summed into one consent figure.
11. Given a missing text version, then recording is refused: consent to text nobody can reproduce is
    not a record of anything.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this task creates identities
- [ ] Endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC2 is the one that matters most and is cheapest to assert. Quark's
`setUser($id, $should_add_customer_role = true)` grants a role as a side effect of order creation —
we should not, and the test should prove we do not.

**Risks / edge cases:** an operator-created account whose owner never asked for one is a GDPR question
as much as a technical one. Capture the lawful basis in the order's provenance (T39.1h) and let the
owner decide the welcome-notification behaviour.

---

### T39.1f — Address, shipping, delivery slot and coupons on a draft `effort:M` · deps: T39.1c

**Goal / why:** the rest of what makes an order an order, applied through the existing engines rather
than beside them.

**Personas:** 💰 Finance · 🎨 Admin experience

**Current state:** all four exist and all four are reachable only from inside `createOrderFromCart`:
`resolveShippingOffers` + `methodAllowed` + the `shipping_active`/`shipping_allowed_methods` sale
rules, `resolveDeliverySelection` (slot + per-method form answers, validated at checkout and **booked
atomically inside the order transaction**), and coupons via `coupon-cart.service.ts` with
`coupons_max_per_cart`.

**Target state:** each applied to a draft, each re-quoting on every relevant mutation, each enforcing
the same server-side sale rules the storefront path enforces. The delivery slot stays **validated on
selection and booked at finalisation** — a draft must not hold a delivery seat for days.

**Affected files (likely):** `src/services/order/order-desk.service.ts`,
`src/services/commerce/shipping/`, `src/services/coupon/coupon-cart.service.ts`,
`src/services/checkout/checkout.service.ts`.

**Sub-tasks:**

- [ ] Set/replace the shipping and billing address on a draft; re-resolve tax on change.
- [ ] Offer the available methods for the draft's destination and basket; refuse one that is not
      offered, exactly as checkout does.
- [ ] Select a delivery slot: validated now, booked at finalisation.
- [ ] Per-method form answers captured and snapshotted.
- [ ] Apply/remove coupons honouring `coupons_max_per_cart` and the application order.
- [ ] Honour `shipping_active` and `shipping_allowed_methods` server-side.

**Acceptance Criteria (AC):**

1. Given a destination change, then tax is re-resolved against the new destination and reverse
   charge/export treatment changes accordingly — asserted across at least an EU-business, an EU-consumer
   and a non-EU destination.
2. Given a shipping method not offered for the draft's destination and basket, then it is refused with
   the same keyed error checkout raises.
3. Given a shop with shipping disabled, then a desk order requiring shipping is refused identically to
   the storefront.
4. Given a delivery slot selected on a draft, then the seat is **not** booked until finalisation, and a
   slot that fills in the meantime fails finalisation with a keyed conflict rather than overbooking.
5. Given a coupon applied at the desk, then the same gates and effects run and the discount matches
   the storefront to the cent for the same basket.
6. Given more coupons than `coupons_max_per_cart`, then the extra is refused.
7. Given an all-digital draft, then no method, address or fee is required.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC5 is a direct parity assertion and should reuse the T39.1g parity harness.

**Risks / edge cases:** the delivery slot is the subtle one. Booking on selection is the obvious
implementation and it lets a week-old abandoned draft hold Saturday morning. Validate now, book at
finalisation, and accept that finalisation can fail for it.

---

### T39.1g — Finalisation and the parity gate `effort:L` · deps: T39.1f

**Goal / why:** turning a draft into a real order, and proving — permanently, as a merge gate — that
the two creation paths cannot diverge.

**Personas:** 💰 Finance · 🧪 QA · 🔒 Security

**Current state:** finalisation is the tail of `createOrderFromCart`: `initialStateKey()`,
`buildOrderRulesSnapshot`, `createOrder` with the `afterCreate` slot hook, the wallet hold, and the
full-coverage `transitionOrder`. There is no way to invoke it for an order that already exists.

**Target state:** a finalise transition on the draft that writes the rules snapshot, books the slot,
records consent, assigns the order and invoice numbering, enters the workflow at the same state as a
storefront order, and runs the identical effects. Plus **the parity test**: identical inputs through
both paths produce identical rows.

**Affected files (likely):** `src/services/order/order-desk.service.ts`,
`src/services/order/workflow/effects.ts`, `src/services/order/order-rules-snapshot.ts`,
`src/repositories/order/order.repository.ts`, new `test/integration/order-parity.test.ts`.

**Sub-tasks:**

- [ ] Finalise transition with its guards: a flagged line, an unavailable piece, a missing address, a
      missing tax class on a free line.
- [ ] Rules snapshot written at finalisation, from the values in force then — not at draft creation.
- [ ] Slot booked in the finalisation transaction; a full slot rolls the whole thing back.
- [ ] Consent capture: an operator records the customer's acceptance, with who and when and by what
      means. It is **not** auto-set.
- [ ] Order numbering and workflow entry identical to the storefront path.
- [ ] The parity harness, comparing every money and snapshot field.

**Acceptance Criteria (AC):**

1. Given identical inputs — same customer, pieces, address, shipping method, coupon and currency —
   then the operator-built and storefront-built orders are identical across `subtotalCents`,
   `discountCents`, `shippingCents`, `totalCents`, `netCents`, `vatCents`, `taxBreakdown`,
   `taxSnapshot`, `rulesSnapshot` and every line's `netCents`/`taxCents`/`taxClassKey`/`kind`,
   asserted field by field with an explicit list of permitted differences.
2. Given the permitted-difference list, then it contains only provenance fields (the operator marker,
   consent means, `createdAt`) — and the test fails if it grows.
3. Given finalisation, then the order enters the same `stateKey` as a storefront order and the same
   effects run, asserted by comparing the emitted `OrderEvent` sequences.
4. Given a piece that became unavailable since it was added, then finalisation fails with a keyed
   conflict naming the piece and the draft remains a draft.
5. Given a full delivery slot at finalisation, then the whole finalisation rolls back and the draft is
   unchanged.
6. Given finalisation without recorded consent, then it is refused — consent is never inferred.
7. Given a finalised order, then it has an order number from the same sequence, is customer-visible,
   and appears in revenue reporting.
8. Given rates or rules that changed between draft creation and finalisation, then the snapshot
   records the values in force **at finalisation**, and the operator is shown the total changed before
   it commits.
9. Given an order containing an unpublished entry, then finalisation succeeds ONLY for a holder of
   `orders:sell_unpublished`, and every other parity assertion still applies — the exemption is
   exactly "this entry need not be published" and nothing else (D39.3).
10. Given such an order, then the audit row names the entry and its publication state at the time.
11. Given consent recorded by an operator, then finalisation records the method distinctly (D39.4);
    it never presents operator-recorded consent as customer-given.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] The parity test runs in the standard suite, not as an optional job
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** the parity harness is the deliverable that outlives the milestone. Build it so a new
money field is compared by default and must be _explicitly_ excluded — the opposite of an allow-list
that silently stops covering new columns.

**Risks / edge cases:** AC8 is the one that will be argued about. Freezing prices at draft creation is
friendlier to the operator; resolving at finalisation is correct for tax. Resolve at finalisation and
**show the change** — with the T39.1i price lock available when the operator genuinely means to hold
a quoted price.

---

### T39.1h — Provenance: operator marker, attribution, backdating, suppression `effort:M` · deps: T39.1g

**Goal / why:** everything that should differ between a desk order and a storefront order, recorded
deliberately rather than inferred later from a missing consent record.

**Personas:** 🔒 Security · 💰 Finance · 📊 Product · 🔔 Notifications

**Current state:** nothing distinguishes an operator-built order. `AuditLog` records admin actions as
ids only and never values. `Order` has **no locale column**, so a guest order created by an operator
has nothing to notify in.

**Target state:** on the order — `createdByAdminId`, an optional `referrerUserId` (who gets credit for
the sale), `effectiveAt` (the date the sale actually happened, for a backdated record), `locale`, and
a notification-suppression flag with its own audit entry. Quark carries `created_by_admin`,
`referrer_user_id`, `effected_at` and `locale`; all four earn their place.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/order/order-desk.service.ts`, `src/services/notifications/notify.ts`,
`src/services/audit/audit.service.ts`, `src/services/reports/`.

**Sub-tasks:**

- [ ] `createdByAdminId` — set at finalisation, never settable by the caller.
- [ ] `referrerUserId` — optional sales attribution, reportable.
- [ ] `effectiveAt` — a bounded backdate (a setting caps how far back), audited, distinct from
      `createdAt` which never moves.
- [ ] `locale` snapshotted on every order, storefront and desk alike, so notifications have one.
- [ ] Notification suppression: per-order flag, capability-gated, recorded with the actor and reason.
- [ ] 🔔 the notification sweep for this milestone (below), wired to the existing engine.

**Acceptance Criteria (AC):**

1. Given a desk order, then `createdByAdminId` names the operator and cannot be set or altered through
   any request body — asserted by attempting it.
2. Given suppression, then the customer receives nothing for that order, the suppression is recorded
   with actor and reason, and the order reads as suppressed.
3. Given suppression without the capability, then it is 403 and the notifications are sent.
4. Given a backdate beyond the configured bound, then it is refused; within the bound it is recorded
   with the actor and reason.
5. Given a backdated order, then `createdAt` is unchanged and reports that key on the _effective_ date
   use `effectiveAt` consistently — asserted on a tax report spanning the boundary.
6. Given any order from either path, then it carries a locale, and a notification for a guest desk
   order renders in it.
7. Given the referrer, then it is reportable and never affects pricing.
8. Given every provenance field, then a change to it appears in change history (M37) with the actor.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC5 is a reporting-boundary test — one order backdated across a month end, asserted in
the report for the correct month.

**Risks / edge cases:** backdating is a real accounting control question. It is genuinely needed (a
sale agreed on Friday, entered on Monday) and genuinely abusable (moving revenue between periods).
Bound it, audit it, and let the owner set the bound to zero if they want it off.

---

### T39.1i — The edit lock and the price lock `effort:M` · deps: T39.1c

**Goal / why:** two different locks, both learned from Quark. One stops two operators editing the same
order into nonsense; the other stops a recomputation overwriting a hand-negotiated price.

**Personas:** 🗄️ Data · 🎨 Admin experience · 💰 Finance

**Current state:** neither exists. Two concurrent PATCHes to the same order last-write-wins, and every
recomputation re-derives prices from the catalogue.

**Target state:** **optimistic concurrency** on order mutation — the client sends the version it read,
a stale version is a keyed 409 rather than a silent overwrite; and a **price lock** flag on the draft
which, when set, keeps the operator's line prices through every recomputation while still re-running
tax, shipping and totals. Quark's `if (!$this->order->lock) { refreshItemPrice(); }` is the precedent
for the second; the first is our own addition, because Quark's `lock` conflates the two.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/order/order-desk.service.ts`, `src/services/order/order-composition.ts`,
`src/routes/admin/orders.routes.ts`.

**Sub-tasks:**

- [ ] A monotonic `version` on the order, bumped by every desk mutation.
- [ ] Every mutating desk endpoint takes the expected version and 409s on mismatch.
- [ ] `priceLocked` flag: recomputation keeps line unit prices, still recomputes tax/shipping/totals.
- [ ] Make the lock visible on read, with who set it and when.
- [ ] Decide and document whether finalisation clears the lock.

**Acceptance Criteria (AC):**

1. Given two operators reading the same draft and both mutating it, then the second gets a keyed 409
   and their change is not applied — asserted with genuinely concurrent requests.
2. Given a successful mutation, then the version increments by exactly one.
3. Given a price-locked draft and a catalogue price change, then recomputation leaves the line unit
   prices untouched while tax and totals still recompute against them.
4. Given a price-locked draft, then adding a **new** line takes the current catalogue price — the lock
   protects what was quoted, not what has not been quoted yet.
5. Given the lock set or cleared, then change history records the actor and the time.
6. Given a locked draft finalised, then the documented behaviour holds and the order records that its
   prices were locked.
7. Given a request with no version, then it is refused rather than treated as "latest".

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 under real concurrency
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC1 needs two in-flight requests, not two sequential ones. AC3 is best asserted by
changing the catalogue price between two recomputations.

**Risks / edge cases:** conflating the two locks — as Quark does — means an operator who wants to
freeze a price accidentally also blocks a colleague, or vice versa. Keep them separate fields with
separate names, even though both are booleans.

---

### T39.1j — Editing an order after finalisation `effort:L` · deps: T39.1g

**Goal / why:** the hard half of "create and edit". Real orders change after they are placed: a
forgotten piece, a wrong address, an agreed extra. Quark supports it through per-concern processing
modals and gates it with `canProceed()`.

**Personas:** 💰 Finance · 🔒 Security · 🎨 Admin experience

**Current state:** an order is immutable after creation except through workflow transitions and the
refund path. `advanceOrderStatus` and `refundOrder`
([src/services/order/order-admin.service.ts:63,93](../../src/services/order/order-admin.service.ts))
are the only mutations, and `updateOrder` is repository-level with no policy.

**Target state:** a bounded edit surface on a finalised order, gated by **what the order's state
permits** rather than by a hardcoded list: an unpaid order may be edited broadly; a paid order's edits
that change the payable amount require an explicit money resolution (an additional payment or a
refund); a fulfilled order's lines are frozen. The permission comes from the `OrderState` flags
(`paid`, `fulfilled`, `stockCommitted`) that already exist.

**Affected files (likely):** `src/services/order/order-desk.service.ts`,
`src/services/order/order-admin.service.ts`, `src/services/order/workflow/workflow.service.ts`,
`src/services/order/order-invoice.service.ts`.

**Sub-tasks:**

- [ ] Derive the edit policy from `OrderState` flags — no hardcoded state keys.
- [ ] Amount-changing edits on a paid order produce an explicit delta the operator must settle.
- [ ] Stock consequences: adding a line to a `stockCommitted` order holds and commits it; removing one
      returns it, through the same movement path.
- [ ] Invoice consequences: an edit after an invoice was issued reissues or credit-notes it — decided
      with M40, and until then **refused** rather than silently divergent.
- [ ] Every edit notifies the customer (Quark's `OrderEdited`), suppressible per T39.1h.
- [ ] Full field-level history on every edit.

**Acceptance Criteria (AC):**

1. Given an unpaid order, then lines, address and shipping may be edited and the totals recompute.
2. Given a paid order edited to a higher total, then the difference is recorded as owing and the order
   does not read as fully paid.
3. Given a paid order edited to a lower total, then the difference is recorded as refundable and no
   refund is issued implicitly.
4. Given a fulfilled order, then line edits are refused with a keyed error naming the reason.
5. Given an order whose invoice was issued, then a total-changing edit is refused until the M40 credit
   -note path exists — the refusal is explicit, not an omission.
6. Given any edit, then the customer is notified unless suppressed, and change history records the
   field-level diff with the actor.
7. Given a line added to a stock-committed order, then the piece is held and committed through the
   same path a storefront order uses, and stock reconciles.
8. Given the edit policy, then it is derived from state flags — proved by adding a custom state in a
   test and observing the policy follow it.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this edits settled financial records
- [ ] Endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC8 is the structural one — a test that invents a state and asserts the policy follows
its flags is what stops this becoming a switch on state keys.

**Risks / edge cases:** editing a paid order is where an order desk becomes an accounting liability.
The rule that saves it is that **no edit ever moves money implicitly**: it records what is owed or
refundable and leaves the settlement to an explicit act. AC5's refusal is deliberate — better a
blocked operator than an invoice that no longer matches its order.

---

### T39.2a — Free-form lines with a mandatory tax class `effort:M` · deps: T39.1c

**Goal / why:** a bespoke commission, a restoration, a surcharge — the parts of a transaction that are
not in the catalogue, priced and taxed correctly.

**Personas:** 💰 Finance · 🔒 Security

**Current state:** every `OrderLine` derives from an `Entry`; `productEntryId` is nullable but
everything downstream assumes a catalogue origin. `taxClassKey` exists on the line, nullable, meaning
"the order's default". `kind` (`PHYSICAL`/`DIGITAL`/`SERVICE`) already decides shipping, stock and
place of supply — which is exactly the vocabulary a free line needs.

**Target state:** a line with `productEntryId = null`, an operator-supplied title and optional
description, a quantity, a unit amount, a `kind`, and an **explicitly chosen `taxClassKey` with no
default**. It flows through the same `computeOrderMoney`, the same invoice and the same tax report. It
never holds stock and never creates a reservation. Quark's `addFreeItem` proves the shape; its
`has_tax` boolean is what we refuse.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/order/order-desk.service.ts`, `src/services/checkout/order-money.ts`,
`src/services/commerce/tax/compute.ts`, `src/services/order/order-invoice.service.ts`,
`src/services/reports/`.

**Sub-tasks:**

- [ ] Line origin marker so a free line is identifiable without inferring it from a null id.
- [ ] Mandatory `taxClassKey`, validated to exist and to apply in the order's jurisdiction.
- [ ] Mandatory `kind`, since it decides shipping and place of supply.
- [ ] Excluded from stock, reservation, fulfilment and shipment items.
- [ ] Included in the invoice with its own net and tax, and in the tax report under its class.
- [ ] Decide explicitly whether a negative free line is allowed (recommendation: **no** — T39.3 is the
      right tool for a discount).

**Acceptance Criteria (AC):**

1. Given a free line with a tax class, then the order's tax breakdown includes it correctly and the
   invoice shows it as its own line with its own net and tax.
2. Given a free line with **no** tax class, then the request is refused — there is no default and no
   fallback to the order's class.
3. Given a tax class that does not apply in the order's jurisdiction, then it is refused naming the
   class.
4. Given a free line, then no stock movement, reservation, shipment item or fulfilment obligation is
   created — asserted by inspecting each.
5. Given a reverse-charge, exempt and export order in turn, then the free line is treated by the same
   place-of-supply rules as a catalogue line of the same `kind`, asserted per treatment.
6. Given a `PHYSICAL` free line, then it contributes to the shipping requirement; given a `SERVICE`
   one, then it does not.
7. Given a partial refund touching a free line, then tax allocates proportionally and the refunded
   total never exceeds the line total.
8. Given the tax report, then free lines appear under their chosen class, separable from catalogue
   lines.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC5 is the important one and needs a case per treatment, not a representative sample.

**Risks / edge cases:** free lines are where tax correctness quietly breaks — a rushed operator picks
whatever class is listed first. Presenting the classes unordered-by-default and refusing to proceed
without a choice is the whole mitigation, and it must be enforced server-side, not by the panel.

---

### T39.2b — Bounds, reason and reporting for free lines `effort:S` · deps: T39.2a

**Goal / why:** an arbitrary-amount line is an arbitrary-money endpoint. A mistyped amount is far more
common than a malicious one, and both are caught by the same control.

**Personas:** 🔒 Security · 💰 Finance

**Current state:** no bounds machinery exists for any operator money action.

**Target state:** a configurable maximum unit amount and maximum line total from the sale-rules panel;
beyond it, a distinct capability is required and the override is recorded. A reason is mandatory on
every free line. Free-line revenue is reportable separately from catalogue revenue.

**Affected files (likely):** `src/services/settings/commerce-settings.ts`,
`src/services/commerce/sale-rules/`, `src/services/order/order-desk.service.ts`,
`src/services/reports/`.

**Sub-tasks:**

- [ ] Bounds as sale-rule panel fields with sane defaults.
- [ ] Override capability, audited on use.
- [ ] Mandatory reason, recorded in change history with the amount and class.
- [ ] Report split: catalogue vs free-line revenue.

**Acceptance Criteria (AC):**

1. Given an amount above the bound and an operator without the override capability, then it is refused
   with a keyed error naming the bound.
2. Given the override capability, then it succeeds and the override is recorded with actor, amount and
   reason.
3. Given a free line with no reason, then it is refused.
4. Given the revenue report, then free-line revenue is separable from catalogue revenue.
5. Given the bounds unset, then a documented default applies — bounds are never absent.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC5 matters — a shop that never opens the panel must still be bounded.

**Risks / edge cases:** bounds set too tight become an override that every operator holds, which is no
bound at all. The default should be generous enough that the override is genuinely exceptional.

---

### T39.3a — The adjustment and the override, as distinct instruments `effort:M` · deps: T39.1c, T39.0a

**Goal / why:** two different things that are constantly conflated: "10% off this order" and "this
piece, this once, at this price". Modelling them separately is what keeps reporting honest.

**Personas:** 💰 Finance · 🔒 Security

**Current state:** `Order.discountCents` holds one number, produced entirely by the coupon engine and
snapshotted into `rulesSnapshot`. There is nowhere to record a discretionary discount and no way to
tell one from a coupon after the fact. Quark's `overall_discount` — kept separate from
`items_discount` and `coupon_discount` — is the precedent, and it is a **column**, not a report query.

**Target state:** `Order.manualDiscountCents` separate from the coupon-derived discount, and a line-level
`overriddenUnitPriceCents` alongside the catalogue-derived `unitPriceCents` so both the asked and the
agreed price survive. Both instruments carry actor, reason and timestamp. Behaviour follows the T39.0a
decision.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/order/order-desk.service.ts`, `src/services/checkout/order-money.ts`,
`src/services/order/order-rules-snapshot.ts`.

**Sub-tasks:**

- [ ] Order-level adjustment: fixed amount or percentage, stored resolved to minor units.
- [ ] Line override storing both the original and the agreed unit price.
- [ ] Both represented distinctly in the totals breakdown and the rules snapshot.
- [ ] Interaction rule with coupons: the order of application, documented and implemented.

**Acceptance Criteria (AC):**

1. Given a discretionary discount, then `manualDiscountCents` carries it and the coupon-derived
   discount is unchanged — the two are never summed into one column.
2. Given a line override, then the original catalogue unit price is still readable on the line.
3. Given an order with both a coupon and a discretionary discount, then the documented order of
   application is followed and the result is reproducible across runs.
4. Given the rules snapshot, then it records both instruments with their reasons, so an invoice
   reprinted a year later explains itself.
5. Given a percentage adjustment, then it is stored resolved to minor units, not as a percentage to be
   re-applied later against a changed base.
6. Given an order with neither instrument, then its money is byte-identical to today's — asserted by
   the pre-existing suite passing unmodified.
7. The ADJUSTMENT and the OVERRIDE remain distinct instruments under D39.1 — that separation was
   never about bounds, and removing the ceiling does not merge them.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC6 is the regression guard for the whole task.

**Risks / edge cases:** the shortcut is a negative free line, which is why T39.2a refuses it. A
negative line complicates refunds, credit notes and every report; a first-class adjustment does not.

---

### T39.3b — Allocation, rounding and tax recalculation `effort:L` · deps: T39.3a

**Goal / why:** where the task is actually won or lost. Spreading an order-level discount across lines
and recomputing tax per line will not sum back to the intended total unless the remainder is handled
deliberately.

**Personas:** 💰 Finance · 🗄️ Data

**Current state:** `allocateRefund`
([src/services/checkout/order-money.ts:343](../../src/services/checkout/order-money.ts#L343))
already solves the same class of problem for refunds — proportional allocation with a documented
remainder rule, using the `Money` helper in integer minor units. That is the precedent to follow, in
this codebase, not in Quark.

**Target state:** a documented allocation rule for a discount across lines, sharing the largest-
remainder approach `allocateRefund` uses, with tax recomputed per line on the discounted base through
the existing tax engine. The sum of line totals equals the order total exactly, for every treatment.

**Affected files (likely):** `src/services/checkout/order-money.ts`,
`src/services/commerce/tax/compute.ts`, `src/services/order/order-composition.ts`.

**Sub-tasks:**

- [ ] Reuse (or generalise) `allocateRefund`'s remainder handling rather than writing a second rule.
- [ ] Recompute tax per line on the discounted base for standard, reduced, exempt and reverse-charge.
- [ ] Handle a discount larger than the discountable base.
- [ ] Handle lines with mixed tax classes and mixed `kind` in one order.
- [ ] Document the rule where an accountant can find it.

**Acceptance Criteria (AC):**

1. Given an order-level discount, then each line's net and tax are recalculated and the sum of line
   totals equals the order total **to the cent**.
2. Given a corpus of deliberately awkward amounts — prime totals, three-line splits of odd cents,
   percentages producing repeating fractions — then every case reconciles exactly, asserted over the
   whole corpus rather than one example.
3. Given a line price override, then only that line's tax is recalculated and other lines are
   byte-identical.
4. Given a mixed-tax-class order, then the discount allocates by the documented rule and each class's
   component in `taxBreakdown` is correct.
5. Given a reverse-charge order, then a discount changes the net and leaves the tax at zero.
6. Given a discount exceeding the discountable base, then it is refused or clamped by the documented
   rule — never producing a negative total.
7. Given a partial refund on a discounted order, then discount and tax allocate proportionally and the
   refunded total can never exceed the paid total.
8. Given the same inputs twice, then the allocation is identical — no dependence on row order.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC2 over a corpus committed to the repo
- [ ] The allocation rule documented in `docs/`
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** build the awkward-amount corpus first and let it drive the implementation. Convenient
numbers hide exactly the bug this task exists to prevent.

**Risks / edge cases:** AC8 is easy to fail without noticing — an allocation that depends on the order
rows come back in produces different totals for the same order on different days.

---

### T39.3c — Bounds, reasons, capability and separated reporting `effort:M` · deps: T39.3b, T39.0a

**Goal / why:** discretionary discounting is the textbook internal-fraud path in retail. Bounds,
mandatory reasons and separate reporting are controls, not paperwork.

**Personas:** 🔒 Security · 💰 Finance · 📊 Product

**Current state:** no bounds, no reason vocabulary, and `orders:manage` is the only relevant
capability.

**Target state:** implements whichever model T39.0a selected. Under the recommended model B: maximum
percentage and maximum absolute amount from the sale-rules panel; `orders:discount` to act within
them; `orders:discount:override` beyond; a reason chosen from a data-driven vocabulary plus free text;
and a report that separates discretionary from coupon discount and attributes it by operator.

**Affected files (likely):** `src/services/settings/commerce-settings.ts`,
`src/services/commerce/sale-rules/`, `src/services/order/order-desk.service.ts`,
`src/services/reports/`, `src/services/notifications/events/commerce.events.ts`.

**Sub-tasks:**

- [ ] Bounds as sale-rule fields with documented defaults.
- [ ] Capabilities wired through M33's model.
- [ ] Reason vocabulary as rows, editable by the owner, mandatory at use.
- [ ] Change history entry with before/after totals on every adjustment.
- [ ] Discount report: discretionary vs coupon, and by operator.
- [ ] 🔔 notify ops when an override is used.

**Acceptance Criteria (AC):**

1. Given a discount beyond the configured bound and no override capability, then it is refused naming
   the bound.
2. Given the override capability, then it succeeds, the override is recorded with actor and reason,
   and the ops notification fires.
3. Given any adjustment, then a reason is mandatory and change history records before and after
   totals.
4. Given the discount report, then discretionary and coupon discounts are distinguishable and
   discretionary discount is attributable to the operator who gave it.
5. Given an operator with no discount capability, then every adjustment endpoint is 403.
6. Given bounds unset, then a documented default applies.
7. Given an invoice for a discounted order, then it shows the discount in a form that reconciles with
   the tax breakdown.
8. There is no bound to enforce (D39.1); the capability IS the control, and the test asserts a large
   discount succeeds for a holder and is refused for a non-holder.
9. Given a discount recorded without a reason, then it is refused — asserted at the service, not only
   at the route, so no caller can bypass it.
10. Given the discount report, then coupon-driven and operator-driven reductions are separate columns
    and never summed into one figure.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this is a fraud-relevant control
- [ ] Endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC4's attribution is what makes the control useful rather than decorative; assert it
across two operators.

**Risks / edge cases:** if T39.0a chose model C, this task grows an approval state, a queue and a
notification, and its effort moves from M to L.

---

### T39.4a — The operator hold list `effort:S` · deps: none

**Goal / why:** holds are a sales conversation and there is currently no way to see them.

**Personas:** 🎨 Admin experience · 📊 Product

**Current state:** `Reservation` is first-class with `status`, `expiresAt`, `releasedAt` and indexes on
`(status, expiresAt)` and `productEntryId`. `placeReservation` and `reserveCart`
([src/services/cart/reservation.service.ts](../../src/services/cart/reservation.service.ts), 72 lines)
are the only operations, both customer-driven. **No admin route exists** — there is no
`reservations.routes.ts`.

**Target state:** a paginated operator list of active holds with the piece, the holder (from the
cart's user, or the cart token for a guest), the expiry and a derived remaining time, filterable by
status and sortable by expiry. The existing index supports it.

**Affected files (likely):** new `src/routes/admin/reservations.routes.ts`,
`src/services/cart/reservation.service.ts`, `src/repositories/cart/reservation.repository.ts`,
`src/services/admin-search/`.

**Sub-tasks:**

- [ ] List endpoint with filters, sorting and pagination, behind a capability.
- [ ] Derived remaining-time field computed server-side.
- [ ] Holder resolution for both user carts and guest carts.
- [ ] Add reservations to admin search.

**Acceptance Criteria (AC):**

1. Given active holds, then the list shows piece, holder, expiry and remaining time, and sorting by
   expiry works in both directions.
2. Given a guest hold, then the holder is identified without exposing the guest cart token.
3. Given a hold whose cart was deleted, then it still lists (its `cartId` is nulled by design) and is
   marked orphaned.
4. Given an operator without the capability, then the list is 403.
5. Given the list query, then it uses the existing `(status, expiresAt)` index — asserted by the query
   plan.
6. Given expired holds, then they are excluded from the active list by default and reachable by
   filter.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC2 is a leak test — the guest token is a bearer credential for that cart.

**Risks / edge cases:** the token exposure in AC2 is easy to get wrong by returning the cart object.

---

### T39.4b — Extend and release, with bounds and audit `effort:M` · deps: T39.4a

**Goal / why:** the two actions an operator actually needs, made safe.

**Personas:** 🎨 Admin experience · 🔒 Security · 🔔 Notifications

**Current state:** neither exists. The TTL comes from the `reservation` sale panel
([src/services/cart/reservation.sale-panel.ts](../../src/services/cart/reservation.sale-panel.ts),
1–720 hours) and a settings change deliberately never moves an existing hold, since each hold
snapshots its own `expiresAt`.

**Target state:** extend by a bounded amount with a capability, a reason and an audit entry; release
immediately with an optional customer notification and a stock movement. The
"a settings change never moves a live hold" rule is preserved for automatic TTLs — an extension is an
explicit act, not a side effect.

**Affected files (likely):** `src/services/cart/reservation.service.ts`,
`src/repositories/cart/reservation.repository.ts`, `src/routes/admin/reservations.routes.ts`,
`src/services/notifications/events/commerce.events.ts`, `src/services/audit/audit.service.ts`.

**Sub-tasks:**

- [ ] Extend with a maximum single extension and a maximum total lifetime, both settings.
- [ ] Override capability for exceeding them, audited.
- [ ] Release with the piece returning to `in_stock` through the existing guarded update.
- [ ] Optional customer notification on release, per policy.
- [ ] Change history on every operator action against a hold.

**Acceptance Criteria (AC):**

1. Given an extension within bounds, then `expiresAt` moves, the reason and actor are recorded, and
   the piece stays held throughout — asserted by reading availability during the operation.
2. Given an extension beyond the single-extension or total-lifetime bound, then it is refused unless
   the actor holds the override capability.
3. Given a released hold, then the piece is `in_stock` immediately, a movement is recorded, and the
   holder is notified per policy.
4. Given a released hold, then the cart that held it reads consistently — no line pointing at a piece
   the cart still believes it holds.
5. Given an already-expired hold, then extending it is refused rather than resurrecting it.
6. Given a settings TTL change, then live holds are unaffected — the existing rule, re-asserted.
7. Given any operator action on a hold, then change history and the audit log both record it.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC1's "stays held throughout" is best asserted by a concurrent availability read.

**Risks / edge cases:** an indefinitely extendable hold on a one-of-one piece blocks every other
customer — a fairness problem, not only a technical one. The **total lifetime** bound matters more
than the per-extension one.

---

### T39.4c — Convert a hold into a draft order, atomically `effort:M` · deps: T39.4a, T39.1b

**Goal / why:** the client decides. The piece must go from held-by-cart to held-by-draft without ever
becoming available in between — which is precisely what the operator was preventing.

**Personas:** 🔒 Security · 🗄️ Data · 🎨 Admin experience

**Current state:** there is no transfer. Releasing and re-acquiring is the only composition of existing
operations, and it leaves a window.

**Target state:** one transaction that re-points the hold at the draft order and adds the line. The
piece's availability never returns to `in_stock`. The existing partial unique index (at most one
active hold per product) is what makes the transfer safe if — and only if — the hold row is _moved_
rather than deleted and recreated.

**Affected files (likely):** `src/repositories/cart/reservation.repository.ts`,
`src/services/cart/reservation.service.ts`, `src/services/order/order-desk.service.ts`.

**Sub-tasks:**

- [ ] Add a draft-order binding to `Reservation` alongside `cartId`, with exactly one set.
- [ ] Transfer in a single transaction: re-point the hold, create the draft line, recompute.
- [ ] Refuse the transfer for an expired or released hold.
- [ ] Carry the original expiry, or reset it per a documented rule — decide and record which.

**Acceptance Criteria (AC):**

1. Given a hold converted to a draft, then the piece is **never** momentarily available — proved by a
   concurrent purchase attempt running throughout the conversion, which must fail.
2. Given the conversion, then exactly one active hold exists for the piece before, during and after.
3. Given an expired hold, then conversion is refused with a keyed error.
4. Given a conversion that fails partway, then the hold remains with its original owner and no draft
   line exists.
5. Given the converted draft, then the line's price is resolved at conversion time by the normal
   pipeline, not carried from the cart.
6. Given the documented expiry rule, then it is implemented and asserted.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 under genuine concurrency
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC1 is the whole task. A test that runs the conversion and _then_ attempts a purchase
proves nothing — the attempt must overlap the transaction.

**Risks / edge cases:** the obvious implementation — release then reserve — is wrong and will pass a
naive test. The reservation must be updated in place, and the concurrent test is what enforces that.

---

### T39.4d — Expiry-approaching notifications `effort:S` · deps: T39.4a

**Goal / why:** a hold that expires silently is a lost sale nobody knew about.

**Personas:** 🔔 Notifications · 📊 Product

**Current state:** `commerce.events.ts` exists in the notification event registry; there is no hold
event of any kind. Delivery is queued through `notify(eventKey, context)`
([src/services/notifications/notify.ts](../../src/services/notifications/notify.ts)) with SHA-256
dedupe job ids.

**Target state:** a `reservation.expiring` event fired once per hold at a configurable lead time, to
the holder in their locale, and optionally to the operator. Scheduled through the existing queue and
deduped so a retry cannot double-send.

**Affected files (likely):** `src/services/notifications/events/commerce.events.ts`,
`src/services/cart/reservation.service.ts`, `src/workers/`.

**Sub-tasks:**

- [ ] Event definition with its variables and defaults.
- [ ] Scheduled scan at the configured lead time; dedupe per hold.
- [ ] Optional operator copy, per setting.
- [ ] Locale resolution for a guest holder.

**Acceptance Criteria (AC):**

1. Given a hold approaching expiry, then the notification fires exactly once at the configured lead
   time, in the holder's locale.
2. Given the scan run twice, then no second notification is sent — the dedupe key covers it.
3. Given a hold extended past the lead time, then a second notification fires for the new expiry.
4. Given a released or converted hold, then no expiry notification is sent.
5. Given a guest holder with no account locale, then the shop default is used and the notification
   still renders.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 no security-relevant change (stated); docs updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC2 must exercise the real queue, not a mocked one — the dedupe lives in the job id.

**Risks / edge cases:** AC3 is the subtle one: an extension creates a new lead-time window, and a
dedupe key that ignores the expiry will suppress the second notice.

---

### T39.5a — Payment links: mint, land, revoke `effort:L` · deps: T39.1g

**Goal / why:** the customer pays an order they did not build, through the existing gateway, with no
card details spoken aloud or typed by an operator.

**Personas:** 🔒 Security · 💰 Finance

**Current state:** payment starts at `POST /checkout/:orderId/pay` →
`startPaymentForOrder(orderId, requesterUserId)`
([src/services/checkout/payment.service.ts:29](../../src/services/checkout/payment.service.ts#L29)),
which authorises a user order by ownership and **a guest order by knowledge of its id alone**. That
last property is the seam a link can use — but an order id is not an expiring, revocable, single-purpose
capability, and must not become one by default.

**Target state:** `POST /admin/orders/:id/payment-link` mints a signed token bound to one order and
one payable amount, with an expiry. A public landing endpoint resolves it and starts the **existing**
payment flow. It confers no session, no account access, and reveals only what is needed to pay.
Revocable, and invalidated on payment, cancellation or an amount change (T39.5b).

**Affected files (likely):** new `src/services/payments/payment-link.service.ts`,
`prisma/schema.prisma` + migration, `src/services/checkout/payment.service.ts`,
`src/routes/admin/orders.routes.ts`, `src/routes/checkout/checkout.routes.ts`,
`src/services/notifications/events/order.events.ts`, `src/services/audit/audit.service.ts`.

**Sub-tasks:**

- [ ] Link model: token hash (never the token), order binding, amount binding, expiry, revocation,
      use count.
- [ ] Mint endpoint behind a capability; the token is returned **once** and never re-readable.
- [ ] Public landing endpoint: resolves, authorises paying that order, starts the existing flow.
- [ ] Delivery through the notification engine in the customer's locale, plus a copyable form.
- [ ] Revoke endpoint and link status on the order.
- [ ] Rate limiting and audit on mint, use, revoke and expiry.

**Acceptance Criteria (AC):**

1. Given a payment link, when the customer opens it, then they may pay exactly that order, and no
   other order is reachable by altering the token.
2. Given the link, then it confers no session, no cookie and no account access — asserted on the
   response headers and body.
3. Given the landing response, then it contains only the fields needed to pay, asserted against the
   declared schema — no customer address, no line-level detail beyond what is declared.
4. Given a paid order, then further use of its link fails and the order is not double-charged, under a
   concurrent double-open.
5. Given an expired or revoked link, then it fails with a keyed error that does not disclose whether
   the order exists.
6. Given a link-paid order, then settlement, webhook handling, invoice and workflow transitions are
   identical to a storefront payment, asserted field by field.
7. Given the public endpoint, then it is rate-limited and cannot be used to enumerate orders or tokens
   — a wrong token and a valid-but-expired one are indistinguishable in timing and response.
8. Given the stored link, then only a hash of the token is stored; the database never holds a usable
   token.
9. Given every mint, use, revoke and expiry, then an audit entry records it with the actor.
10. Given any path in this feature, then no card data is accepted, transmitted or stored.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — a bearer capability against money
- [ ] Endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC4 needs two genuinely concurrent opens; the idempotency guarantee must come from the
settlement layer, not from the link.

**Risks / edge cases:** anyone who obtains the URL sees what the landing page shows, so the landing
payload is a deliberate disclosure decision, not an afterthought. AC7's indistinguishability rules out
the natural implementation of 404-for-missing and 410-for-expired.

---

### T39.5b — Amount binding and invalidation `effort:M` · deps: T39.5a, T39.1j

**Goal / why:** an operator who edits an order after sending a link would otherwise collect the wrong
sum, and never know.

**Personas:** 💰 Finance · 🔒 Security

**Current state:** nothing to bind to yet; `startPaymentForOrder` computes
`payableCents = totalCents - walletAppliedCents` fresh on every call, so an edited order silently
charges the new amount.

**Target state:** a link records the payable amount it was minted for. Any change to that amount —
from a line edit, a discount, a wallet application or a partial payment — invalidates every outstanding
link for the order, and the operator is told.

**Affected files (likely):** `src/services/payments/payment-link.service.ts`,
`src/services/order/order-desk.service.ts`, `src/services/checkout/payment.service.ts`.

**Sub-tasks:**

- [ ] Store the bound amount at mint.
- [ ] A single invalidation point every amount-changing path calls — not a call added per path.
- [ ] Keyed error on using an invalidated link, distinguishable to the operator, opaque to the payer.
- [ ] Notify the operator that their outstanding link was invalidated.

**Acceptance Criteria (AC):**

1. Given an order whose payable amount changes after a link was minted, then the link is invalidated
   and using it fails with a keyed error.
2. Given every amount-changing path — line edit, discount, override, free line, wallet application,
   partial payment — then each invalidates outstanding links, asserted **per path**.
3. Given an invalidated link, then the operator sees why and can mint a new one in a single action.
4. Given a change that does not alter the payable amount (an address correction), then outstanding
   links survive.
5. Given the invalidation, then it is recorded in the audit log with the cause.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC2 enumerated per path
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 is the one that rots. Prefer a design where the invalidation hangs off the order's
computed payable amount, so a future seventh path cannot forget it — and assert that property
directly.

**Risks / edge cases:** this is a "remember to call it everywhere" bug waiting to happen. Structure it
so forgetting is impossible rather than testing that nobody forgot.

---

### T39.5c — Recording a payment received elsewhere `effort:M` · deps: T39.1g

**Goal / why:** **not in issue #70** — surfaced by the Quark study. For a relationship sale most money
arrives by bank transfer, in cash, or on a card machine. Without this, the operator has no way to say
so and the order never settles.

**Personas:** 💰 Finance · 🔒 Security · 🎨 Admin experience

**Current state:** the offline path exists but is **customer-initiated**:
`startOfflinePaymentForOrder(orderId, requesterUserId)`
([src/services/payments/offline-payment.service.ts](../../src/services/payments/offline-payment.service.ts))
begins an attempt the customer then claims with a receipt, and an admin confirms. There is no
operator-initiated "money arrived, here is the proof" action. Quark has exactly that:
`savePaymentProcessing` takes amount, path, `effected_at`, receipt file, bank tracking number, type
and an optional wallet source.

**Target state:** an operator records a payment against an order — amount, method, effective date,
bank reference, optional receipt asset — creating a `PaymentTransaction` that settles the order
through the **same** `driveOrderToPaid` path a Stripe webhook uses. Idempotent, capability-gated,
audited, and refusing to record more than is owed.

**Affected files (likely):** `src/services/payments/offline-payment.service.ts`,
`src/services/payments/payment-settlement.service.ts`,
`src/repositories/commerce/payment-transaction.repository.ts`,
`src/routes/admin/orders.routes.ts`, `src/services/audit/audit.service.ts`.

**Sub-tasks:**

- [ ] Operator-initiated transaction against an offline `PaymentMethod`.
- [ ] Effective date (backdated within the T39.1h bound), bank reference, receipt asset.
- [ ] Settlement through `driveOrderToPaid` — never a direct `paymentStatus` write.
- [ ] Idempotency key so a double-click settles once.
- [ ] Refuse an amount exceeding what is owed (until T39.5d, which changes what "owed" means).
- [ ] 🔔 receipt notification to the customer.

**Acceptance Criteria (AC):**

1. Given a recorded payment covering the order, then the order settles through the same workflow
   transition a Stripe webhook drives, with the same effects and the same `OrderEvent` sequence.
2. Given the same record submitted twice, then exactly one transaction exists and the order settles
   once.
3. Given an amount exceeding what is owed, then it is refused with a keyed error.
4. Given a receipt asset, then it is stored non-public and is not reachable without the capability.
5. Given the recording, then the audit log names the operator, the amount, the method and the
   effective date.
6. Given an operator without the payment capability, then it is 403.
7. Given a recorded payment, then the customer receives a receipt notification unless suppressed.
8. Given a wallet-sourced payment, then the wallet is debited through the existing wallet service and
   the two records reconcile.
9. `orders:record_payment` is its own capability and is NOT granted by the role that builds drafts in
   the seeded roles (D39.5) — the operator who composes an order must not also be the one whose word
   marks it paid.
10. Given a seeded instance, then a test asserts no seeded role holds both `orders:discount` and
    `orders:record_payment`, so the separation cannot be lost by a later seed edit.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this marks orders paid without money moving through a gateway
- [ ] Endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is the parity assertion for payment and should compare event sequences, not just
the final status.

**Risks / edge cases:** this endpoint marks an order paid on an operator's word. It is exactly as
sensitive as a refund endpoint and deserves the same capability separation, the same audit and the
same review. It should not be held by everyone who can build a draft.

---

### T39.5d — Partial payment and deposits `effort:L` · deps: T39.5c · **owner gate**

**Goal / why:** **not in issue #70** — surfaced by the Quark study. A high-value assisted sale is
routinely "30% now, the rest on delivery". Today that is unrepresentable.

**Personas:** 💰 Finance · 🗄️ Data · 🔒 Security

**Current state:** `Order` has `totalCents`, `refundedCents`, `walletAppliedCents` and a four-value
`PaymentStatus` (`PENDING | PAID | FAILED | REFUNDED`). There is **no paid amount**. Payment is
all-or-nothing: `startPaymentForOrder` charges `totalCents - walletAppliedCents` in one attempt, and
`driveOrderToPaid` flips the order to paid. Quark carries both `payable_amount` and `paid_amount`, and
derives the latter from the transactions via `refreshPaidAmount()`.

**Target state — gated.** `Order.paidCents`, **derived** from confirmed IN transactions minus OUT,
never written directly; a `PARTIALLY_PAID` status; a workflow that distinguishes "deposit taken" from
"settled"; and a payment link or manual record that may be for part of the total.

> ⚠️ **Owner gate.** This changes what `PaymentStatus` means for every existing order and every
> consumer of it — the workflow, the invoice, the reports, the dashboard and the storefront. It is the
> single most invasive change in this milestone. **Do not start it without an explicit decision**, and
> if the answer is "not now", record that deposits are unsupported rather than leaving it ambiguous.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/payments/payment-settlement.service.ts`, `src/services/checkout/payment.service.ts`,
`src/services/order/workflow/`, `src/services/order/order-invoice.service.ts`,
`src/services/reports/`, `prisma/seed/order-workflow.ts`.

**Sub-tasks:**

- [ ] Decide with the owner: deposits now, or explicitly not.
- [ ] `paidCents` derived from transactions, with a reconciliation command reporting drift.
- [ ] `PARTIALLY_PAID` and the workflow states that go with it.
- [ ] Payment link and manual record for a partial amount.
- [ ] Every existing consumer of `paymentStatus` audited and updated.
- [ ] Invoice and reporting treatment of a partly-paid order.

**Acceptance Criteria (AC):**

1. Given a deposit, then `paidCents` reflects it, the order reads `PARTIALLY_PAID`, and the balance
   owed is correct.
2. Given `paidCents`, then it is derived from the transactions and never written directly — asserted
   by reconciling a corpus of orders against their transaction history.
3. Given the balance settled, then the order becomes `PAID` through the normal workflow with the
   normal effects.
4. Given every existing consumer of `paymentStatus`, then each is enumerated and its behaviour under
   `PARTIALLY_PAID` is defined and tested — no consumer left to infer.
5. Given existing orders at migration time, then their `paidCents` backfills consistently with their
   status and the reconciliation reports zero drift.
6. Given a refund against a partly-paid order, then the refunded total can never exceed `paidCents`.
7. Given a partly-paid order, then the invoice states what has been paid and what is owed.
8. Given the gate answered "not now", then a deposit attempt is refused with a clear keyed error
   rather than silently over- or under-charging.
9. **Before the first schema change**, capture a golden master of the payment payloads and statuses
   from `main` and commit it as a fixture (D39.2). A fully-paid order must be byte-identical after.
10. Given `Order.paidCents`, then it is DERIVED from confirmed IN transactions minus OUT and recomputed
    rather than incremented — a written counter drifts, and a drifting payment total is a
    reconciliation nobody can close.
11. Given `PARTIALLY_PAID`, then every existing read site of `PaymentStatus` is enumerated in this task
    and each one either handles it explicitly or is asserted unreachable — none may silently treat it
    as PAID.
12. Given a deposit then a settlement, then the sum of confirmed transactions equals `totalCents` and
    the status becomes PAID by the same derivation, not by a separate write.
13. Given a refund against a partially-paid order, then `paidCents` decreases by derivation and the
    status follows; a refund never leaves a paid amount above what was received.

**Definition of Done (DoD):**

- [ ] Owner decision recorded before any code
- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC4 is the real work. Enumerate the consumers by grepping `paymentStatus` and write a
test per consumer; the count belongs in the MR description.

**Risks / edge cases:** the invasive part is not the column, it is the assumption "paid means fully
paid" scattered through the workflow, the invoice and the storefront. This is why it is gated and why
it is sequenced last.

---

## Notifications sweep (🔔)

Every state-changing feature above, with its notification decision made explicitly rather than left
to be noticed in review.

| Trigger                                 | To the customer                                                             | To the operator / ops                        | Task            |
| --------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------- | --------------- |
| Desk order finalised                    | Order confirmation — the **same** event as a storefront order, suppressible | New manual order, for the ops inbox          | T39.1g / T39.1h |
| Operator edits a live order             | Order edited, with what changed                                             | —                                            | T39.1j          |
| Customer account created by an operator | Documented decision — welcome or explicitly none                            | —                                            | T39.1e          |
| Draft about to expire                   | —                                                                           | Draft expiring, to the owning operator       | T39.1b          |
| Discount override used                  | —                                                                           | Override used, with actor, amount and reason | T39.3c          |
| Hold approaching expiry                 | Hold expiring, in the holder's locale                                       | Optional operator copy                       | T39.4d          |
| Hold released by an operator            | Released, per policy                                                        | —                                            | T39.4b          |
| Payment link sent                       | The link itself, in the customer's locale                                   | —                                            | T39.5a          |
| Payment link used / paid                | Standard payment confirmation                                               | Link used, to the minting operator           | T39.5a          |
| Payment link invalidated                | —                                                                           | Your link no longer works, with the cause    | T39.5b          |
| Payment recorded manually               | Receipt, unless suppressed                                                  | —                                            | T39.5c          |
| Deposit taken, balance owed             | Balance reminder — **explicitly deferred** with T39.5d                      | —                                            | T39.5d          |

**Explicit "no notification" decisions:** a draft mutation (too noisy, and the customer cannot see the
draft); a free line added; a hold extended (the customer benefits and does not need telling — though
the owner may disagree, and it is a one-line change if so).

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-39.1 — Quotations and pre-orders as a document type:** Quark carries `is_pre_order` with a
  full parallel lifecycle (`pre_drafted`, `pre_raised`, `pre_confirmed`, `pre_rejected`,
  `pre_expires_at`) and a `convertToOrder` action. #71 deferred quotations; the precedent shows they
  were worth six years of maintenance. A draft order (T39.1b) is 80% of the machinery already · target
  M39 follow-up · effort L.
- **IDEA-39.2 — Order close and reopen as an accounting boundary:** Quark's `close`/`reopen` finalise
  and reverse an order's side effects — inventory consumed, invoice documented, sale posted — and
  throw named exceptions when one leg fails. The concept our workflow lacks is an explicit
  "this order is finished, freeze it" boundary distinct from "delivered" · target M40 · effort M.
- **IDEA-39.3 — Sales attribution and commission:** `referrer_user_id` was added to `cart_orders` in
  2024 — late, and therefore deliberately. T39.1h captures the field; the commission calculation and
  its report are the follow-up · target M43 · effort M.
- **IDEA-39.4 — Handover record:** Quark's `given_at` / `given_to` record who physically received the
  goods. For a private-appointment sale of a one-of-one piece this is a genuine chain-of-custody fact,
  not a nicety · target M40 · effort S.
- **IDEA-39.5 — Private operator notes on an order:** `OrderSaver::setComment($text, $is_private)`
  separates a note the customer sees from one only staff see. M37's remarks give the mechanism; the
  order desk gives the strongest use case · target M37 · effort S.
- **IDEA-39.6 — Split payment across several methods:** deferred by #71. Quark's `payment_relations`
  polymorphic join makes it natural — one order, several transactions, several methods. Our
  `PaymentTransaction.relatedType/relatedId` binds to exactly one thing, which is the constraint to
  revisit · target M39 follow-up, after T39.5d · effort L.
- **IDEA-39.7 — Paying in a different currency than the order:** Quark carries both `currency_id` and
  `requested_currency_id` on a transaction. Relevant for an international assisted sale · target M43 ·
  effort M.
- **IDEA-39.8 — Releasing a coupon redemption:** `unuseCoupon` lets an operator detach a code from an
  order and give the customer their use back. Our `Coupon.timesUsed` only ever increments · target
  M39 follow-up · effort S.
- **IDEA-39.9 — An effect ledger instead of effect flags:** Quark tracks `inventory_reserved`,
  `inventory_consumed`, `inventory_documented`, `invoice_issued`, `payment_documented`,
  `sale_documented` as booleans on the order — an idempotency record for each side effect. Our
  effect registry has no equivalent, so "has this order's stock actually been consumed" is not
  answerable. A proper ledger of which effects ran, when and with what outcome would serve the order
  desk, M40 and support · target M37 or M40 · effort M.
- **IDEA-39.10 — Order templates and repeat orders:** for a client who buys the same configuration
  regularly, build a draft from a previous order in one action · target M39 follow-up · effort S.
- **IDEA-39.11 — Customer-facing order timeline:** folds in **IDEA-37.4** — the timeline M37 builds is
  the natural source for the storefront's order tracker, replacing the four hardcoded stages · target
  M39 follow-up · effort M.
- **IDEA-39.12 — Operator impersonation instead of a desk:** rather than a parallel build surface, let
  an operator act _as_ the customer through M34 T34.1d's impersonation and use the storefront path
  directly. Cheaper, but loses the operator-only capabilities (overrides, backdating) and muddies
  attribution. Recorded as the road not taken · target — · effort L.

## Decisions taken, 2026-08-30

Every open question and both owner gates are answered here, and each answer is folded into the task
it affects as a numbered acceptance criterion.

### D39.1 — Pricing authority is UNBOUNDED, gated by a permission, and never unreasoned.

Owner decision, 2026-08-30: model A. Whoever holds the pricing capability may set any price; there is
no ceiling and no approval flow.

The distinction that matters, because this document calls the precedent's `setOverallDiscount($amount)`
"the outcome to avoid": that setter failed in **three** ways — no bound, **no reason**, and **no
permission check**. The owner removed the bound. The other two stay, and they are what make this a
decision rather than a repeat:

- A discretionary price requires `orders:discount`. Without it the field is not merely refused, it is
  absent from the payload — an operator who cannot price does not see a price box.
- Every discretionary price carries a **mandatory free-text reason**. An empty or whitespace reason
  is a keyed 422, not a warning.
- Every one is audited with the before and after amount, and reported separately from coupon
  discounts, so "what did we give away this month, and why" is answerable without reading orders.

T39.3a's ADJUSTMENT and OVERRIDE stay distinct instruments — that separation was never about bounds.

**Folded into:** T39.0a AC5-AC9, T39.3a AC8, T39.3c AC7-AC9.

### D39.2 — Partial payment and deposits ARE in scope, and `paidCents` is derived, never written.

Owner decision, 2026-08-30: build T39.5d. A high-value assisted sale is routinely "30% now, the rest
on delivery", and today that is unrepresentable.

The gate on it was that `PaymentStatus` changes meaning for every existing order, so:

- `Order.paidCents` is **derived** from confirmed IN transactions minus OUT, recomputed rather than
  incremented. A counter that is written is a counter that drifts, and a payment total that drifts is
  a reconciliation nobody can close.
- `PARTIALLY_PAID` is a NEW member of `PaymentStatus`. Nothing that reads the enum today may silently
  treat it as PAID: every existing read site is enumerated in the task and each one either handles it
  or is asserted not to reach it.
- A fully-paid order's status and behaviour are byte-identical to today, proved by a golden master
  captured from `main` BEFORE the change — the same discipline M38 D38.4 used, for the same reason.

**Folded into:** T39.5d AC0 and AC8-AC11.

### D39.3 — The desk may sell an unpublished piece, under its own capability and audited.

Owner decision, 2026-08-30. An operator with a private client may need to sell a piece that is not on
the storefront, and this is a real deviation from "identical to a storefront order" rather than a
detail — so it is named, gated and recorded rather than allowed by omission.

`orders:sell_unpublished` is its own capability, not part of the draft-building one. The finalisation
parity gate (T39.1g) must still pass for everything else about the order; the exemption is exactly
"this entry need not be published", and the audit row names the entry and its state at the time.

**Folded into:** T39.1d AC7, T39.1g AC9-AC10.

### D39.4 — Consent recorded on the customer's behalf is BUILT, and its legal validity is the owner's to confirm.

Owner decision, 2026-08-30, taken with the caveat below stated and accepted.

What is built is a record, not an inference: who recorded it, when, through which channel, and the
exact version of the text that was read out. `ConsentRecord` carries `recordedByUserId` (the operator,
never null on this path) and a `method` distinguishing it from consent the customer gave themselves —
so the two can never be counted as the same thing in a report or an export.

> ⚠️ **Stated to the owner and not withdrawn:** under GDPR, consent must be freely given, specific,
> informed and unambiguous, given by a **clear affirmative act of the data subject**. An operator
> ticking a box during a phone call is, on most readings, not that. The mechanism is buildable and its
> legal sufficiency is not something this document can establish. The recommendation stands that the
> client's legal counsel confirms the wording and the method before this ships.

Because of that, the operator-recorded path is a **distinct method value** rather than the same
consent with a different author: if counsel later rules it insufficient, the affected records can be
found and re-obtained with one query. A single undifferentiated consent column would make that
impossible.

**Folded into:** T39.1e AC8-AC11, T39.1g AC11.

### D39.5 — Payment capability is separate from draft-building capability.

Open question 7, and it is a separation-of-duties question with a settled answer: the person who
composes an order must not also be the person whose word marks it paid. That is the control that
stops a single operator writing off an order to a friend.

`orders:record_payment` is its own capability and is NOT granted by the role that builds drafts in the
seeded roles. M33's model expresses this already — no new mechanism, one more resource in
`authz/catalog.ts` and a seeded-role change.

**Folded into:** T39.5c AC7-AC8.

## Risks & open questions

1. **T39.1a is a refactor of the most business-critical function in the codebase, and it must land
   alone.** Bundled with a feature, a subtle money regression ships invisibly. The evidence that it
   was a refactor is the pre-existing suite passing **unmodified** — that is a hard gate, not a hope.
2. **The parity test is the milestone's real deliverable.** Everything else can be fixed later; two
   creation paths that silently disagree about tax produce wrong invoices discovered by an accountant
   months afterwards. Build the harness so a newly-added money column is compared by default.
3. **Two owner gates block substantial work.** T39.0a (pricing authority) blocks all of T39.3;
   T39.5d (partial payment) is the most invasive change here and is deliberately sequenced last.
4. **This milestone assumes M38's quantity, or works around it.** `OrderLine` has no quantity today. A
   free line for "3 hours of restoration" needs one. T39.1a carries quantity through the pipeline so
   the workaround is contained, but if M38 T38.1a is refused, T39.2a must define its own.
5. **Open question:** may an operator create an order for a customer who has not consented to the
   terms? T39.1g requires recorded consent and refuses to infer it — but "the operator ticked a box on
   the customer's behalf during a phone call" is a legal question about what constitutes consent, not
   a technical one. The owner should answer it before T39.1g.
6. **Open question:** should the desk be able to sell a piece that is not published? An unpublished or
   draft catalogue entry is invisible to the storefront; an operator with a private client may well
   want to sell it. Allowing it is easy and is a real deviation from "identical to a storefront order".
7. **Open question:** who holds the payment capability? T39.5c marks orders paid on an operator's
   word. It should almost certainly **not** be held by the same role that builds drafts, and M33's
   model must be able to express that separation.
