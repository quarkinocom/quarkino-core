# Milestone M50 — Money Traceability & Order Effects (task breakdown)

> Status: **AWAITING OWNER APPROVAL.** Revised 2026-09-02 after the coordinator's four corrections
> (bundle block, rate-limit tiers, merge order, provisioning) — all four are folded in below. Written from the brief
> `docs/milestones/R5-B-m50-money-traceability.md`, the shared lane contract
> `docs/milestones/R5-shared-lane-contract.md`, and the seven issues' own acceptance criteria, which
> are the specification and are **not** re-derived here. This document is the **engineering cut**:
> what to build, in what order, against which real files, and the nine decisions the issues left
> open. No feature code has been written.
>
> Issues #667, #285, #552, #278, #284, #280, #229 are the product scope and stay as written.
> Task ids are `T50.<n><letter>`.

## Recap — goal (from → to)

- **From:** money moves and the system records a **number**, not an **attempt**. `Order.refundedCents`
  is a running total with no history (`src/services/order/refund-claim.ts`); an order's side effects
  run through `src/services/order/workflow/transition.service.ts` and leave nothing behind saying
  they ran; a delivered order stays editable forever; a spent coupon can never be given back; and the
  customer's view of their own order is `OrderDTO.events` — an unfiltered dump of every `OrderEvent`
  row, operator notes included.
- **To:** every one of those is a **record that can be read back**. A refund attempt, an effect run, a
  closure, a reopen, a release, a handover — each is a row, written where it cannot be lost, and each
  answers a question support or reconciliation actually asks.

**Effort:** L (9 tasks). **Deps:** none outstanding — #573 and #665 are both closed and their fixes
are on `main`. **Related:** M39 (the order desk and the effect registry), M40 (claims and credit
notes), M37 (the timeline this milestone projects), M48 (`SubscriptionChargeAttempt`, the shape #667
mirrors).

## Why this milestone exists, in one paragraph

Two defects this project has already paid for were the same shape. #573: two concurrent refunds each
read a stale `refundedCents`, both called the gateway, €200 left a €100 order. #665: a claim refund
paid €60 and never incremented the order's total, so an ordinary refund then paid the remaining
"€100" — €160 out of a €100 order, sequentially, with no concurrency at all. Both are fixed. Neither
left behind the thing that would have made it visible on the day: **a record of the attempt**. This
milestone builds that, and the same shape one level up for an order's side effects.

---

## What the wider practice says

The `milestone-breakdown` skill's third input. Three of this milestone's four architectural choices
have a well-documented answer outside this repo, and one of them contradicts an instinct.

### 1. A refund is a first-class object with its own lifecycle, not a flag on the charge

Stripe models a refund as its own object with `status ∈ {pending, requires_action, succeeded, failed,
canceled}`, a `pending_reason` (`processing`, `insufficient_funds`, `charge_pending`) and a
`failure_reason` in the gateway's own vocabulary (`lost_or_stolen_card`, `expired_or_canceled_card`,
`insufficient_funds`, `declined`, `merchant_request`, `unknown`) — [The Refund
object](https://docs.stripe.com/api/refunds/object), [Refund and cancel
payments](https://docs.stripe.com/refunds).

**What we take:** the enum shape, and the rule that the refusal reason is stored as **the provider
gave it** rather than paraphrased. #667 AC2/AC3 already say this; the citation is why.

**Where we must differ, and it matters:** Stripe has no `ERROR` state because Stripe _is_ the
gateway — it always knows. We are the caller, and a socket timeout leaves us genuinely not knowing
whether the money moved. That is a **third** outcome, distinct from `FAILED` (the gateway answered
"no"), and conflating the two is exactly how #573's crash window became invisible. So the enum is
`PENDING | SUCCEEDED | FAILED | ERROR`, four values, and the doc comment says why the fourth exists.

### 2. The same-transaction write is the transactional-outbox property, borrowed for a different purpose

#285 AC7 — the ledger row is written in the same transaction as the effect's own write — is the core
mechanism of the [transactional outbox
pattern](https://microservices.io/patterns/data/transactional-outbox.html): record the event as data
inside the same transaction as the business change, so a crash between the commit and the second
write cannot lose it.

**What we take:** the atomicity property and the reason for it.

**What we deliberately do NOT take:** we are not building an outbox. Nothing polls `OrderEffectRun`
and nothing publishes from it. The literature's own critiques —
[duplicate delivery requiring idempotent
consumers](https://cdelmonte.medium.com/transactional-outbox-pattern-issues-and-mitigation-strategies-70068867e1c2),
contention on a shared table, relay infrastructure to operate — are the costs of the _publishing_
half, and we take none of them. Notably, the duplicate problem points the same way #285 AC4 already
does: **two runs produce two truthful rows**, never a deduplicated summary. An outbox would have to
dedupe; a ledger must not.

**The honest cost we do inherit:** every write-effect transaction gains one extra INSERT. Measured
against the alternative — the precedent's six booleans on the order, which record _whether_ and never
_when_, _why_ or _how many times_ — that is the cheaper side of the trade.

### 3. Close is a SOFT close, and the money stays open — this is the standard shape

ERP practice separates a **soft close** (subledgers settled, adjustments still possible by authorised
people) from a **hard close** (the period locked). In a soft close the books can be reopened later,
and only authorised persons may post adjustments after it — typically via a special journal type or
an approval — see [soft close vs hard close](https://www.hubifi.com/blog/soft-close-vs-hard-close)
and [Closing and opening accounts: best practices,
risks](https://clefincode.com/blog/global-digital-vibes/en/closing-and-opening-accounts-in-accounting-best-practices-risks-and-variations).
Audit-trail practice for the reopen record is append-only —
[Best practices for managing audit trails in ERP](https://blubanyan.com/best-practices-for-managing-audit-trails-in-erp/).

**This corroborates all three of #278's contested ACs at once:** AC3 (a closed order is still
refundable — closing is an editing boundary, not a money boundary, exactly as a soft close leaves
material adjustments possible), AC4 (reopen is supervisory), AC5 (a reopen **history**, not a flag).
It also corroborates the owner's rejection of the fiscal-period variant: we are building the
**subledger-level** soft close, which needs no concept of an accounting period, and not the GL period
lock, which does.

### 4. A customer-facing projection is an allow-list because it is a public-facing disclosure boundary

The general rule — [allowlist vs
denylist](https://dev.to/mateuscechetto/allowlist-vs-denylist-when-to-use-them-5d6c) — is that an
allow-list denies by default and is right where the cost of a miss is high. Timeline products that
serve both an internal and an external audience carry an explicit per-event visibility flag rather
than filtering at read time ([HubSpot CRM timeline
events](https://developers.hubspot.com/docs/api-reference/legacy/crm/extensions/timeline/guide),
[Rootly incident timeline](https://docs.rootly.com/incidents/incident-timeline/adding-events-via-api)).

**Where we differ, and why it is stronger:** a per-event flag is set by whoever writes the event,
which means a new writer that forgets it discloses by default. #229 AC2 requires the opposite — the
allow-list is a **declaration in one place**, so a new event kind is invisible until somebody
deliberately adds it. That is the fail-closed version, and it is the one the acceptance criterion
asks for.

---

## What the Quark precedent actually shows

The precedent is recorded in the issues themselves, which were written from it. Restated here so the
take/refuse split is explicit.

| Finding                                                                                                                                                  | Where         | Verdict                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `close` / `reopen` finalise and reverse an order's side effects, throwing named exceptions per leg                                                       | order module  | 🔑 **Take.** The named-per-leg failure is #278 AC6 verbatim, and it is the right shape: "close failed" without naming the leg is a support ticket.                                                                                                      |
| `unuseCoupon` — an operator detaches a code from an order and the redemption returns                                                                     | coupon module | 🔑 **Take the act.** See D50.2 for the mechanism, which here is better than the precedent's.                                                                                                                                                            |
| `given_at` / `given_to` — who physically received the goods                                                                                              | order module  | 🔑 **Take**, plus a third fact the precedent lacks: **who handed it over** (#280 AC2).                                                                                                                                                                  |
| Six booleans on the order: `inventory_reserved`, `inventory_consumed`, `inventory_documented`, `invoice_issued`, `payment_documented`, `sale_documented` | order module  | 🔴 **Refuse.** This is #285's whole argument. A boolean records _whether_; it cannot record _when_, _with what outcome_, or _whether a retry is a repeat_ — and it cannot distinguish "skipped because the precondition did not hold" from "not tried". |
| Four hardcoded storefront stages                                                                                                                         | storefront    | 🔴 **Refuse** — and see D50.3: in this codebase they are already gone, and something else is wearing their name.                                                                                                                                        |

---

## Entry criteria

- [x] #573 and #665 are closed and their fixes are on `main` (`src/services/order/refund-claim.ts`,
      `src/services/order/claim/effects.ts`).
- [x] M39's effect registry exists and is the single execution path
      (`src/services/order/workflow/transition.service.ts`).
- [x] M37's timeline exists and reads `order_events` through an adapter
      (`src/services/timeline/registry.ts`, D37.4).
- [x] The lane's block allocation is settled — **`T30.130`–`T30.134`**, corrected by the coordinator
      in `06f03ae3`. See **F50.1**.
- [x] The lane's isolation is assigned: databases **`qc_r5b` / `qc_r5b_test`**, **Redis 6393**,
      provisioned in **this** worktree. `scripts/worktree/new.sh` is **not** used — it creates
      `../qc-wt<n>` and must run from the main checkout, which is not this lane's to enter.
      `test/harness/worker-isolation.test.ts` must pass **before the suite is ever run**: two
      sessions sharing a database truncate each other's tables mid-run and it reads as a flake.
- [x] **M49 merges last.** Its OpenAPI breaking-change gate (#21) and its rate-limit tier requirement
      (#26) cannot turn this lane red; build as if they do not exist, and declare `metered` per
      **D50.10** so M49's rebase has nothing to guess.
- [ ] **Owner approves this breakdown and the nine decisions below.**

## Exit criteria — the milestone DoD

1. A refund that fails, or that never answers, leaves a row that says so — and the sum of `SUCCEEDED`
   attempt amounts equals `Order.refundedCents` for every order, asserted as an invariant.
2. Every effect an order transition runs leaves a row recording when, with what outcome, and why it
   was skipped — written by the registry's execution path, never by an effect's own body.
3. No shipped capability-grant migration can fail on an empty `roles` table, and a structural test
   refuses the next blind one.
4. An order can be closed and reopened; closing freezes editing and does not freeze money; reopening
   is supervisory, reasoned, and appended to a history.
5. A coupon redemption can be given back, exactly once under concurrency, with the money visible.
6. A handover is three facts, classified as personal data, and the recipient's name never reaches the
   customer or an external provider.
7. The customer's tracker is a fail-closed projection of the timeline, and the surface it replaces is
   deleted in the same merge request.
8. Green gate on every commit; no AI trace.

---

## Findings that change the plan

These were discovered while reading the code and are **not** in the brief. Each is reported rather
than quietly worked around.

### F50.1 — ✅ The lane's bundle block was wrong and has been corrected on `main`

Found while breaking down, and independently by M49 and M51. The shared contract allocated M50
`T30.125`–`T30.129`; **`T30.125` already existed** (M43's tail,
`scripts/endpoint-inventory/bundle-map.ts`), and `126`–`129` sat in `RESERVED_BY_ANOTHER_LANE` for
that same, already-landed lane. M49's `T30.120`/`T30.121` were spent by M48 in the same way. The
round had counted forward from a grep over `test/endpoint` rather than from `bundle-map.ts`, which is
where bundles are actually declared.

**Resolved by the coordinator in `06f03ae3`:** blocks moved to M49 `120`–`124`→`125`–`129`,
**M50 `T30.130`–`T30.134`**, M51 `135`–`139`; and the stale `126`–`129` reservations were retired to
`SKIPPED_BY_BLOCK_ALLOCATION` on `main`.

**What this lane does now:** takes **`T30.130`** and **touches neither `RESERVED_BY_ANOTHER_LANE` nor
the `126`–`129` entries** — that is the coordinator's work, already done. `131`–`134` go into
`SKIPPED_BY_BLOCK_ALLOCATION` as the unused tail, written **last**, once the real count is known.
M51's `135`–`139` are **not** reserved: the contiguity assertion only extends to this lane's highest
id, so there is no gap below `130` to explain.

### F50.2 — ⛔ `db-snapshot.ts` belongs to M42, and this lane must not write a second one

The shared contract (§4, §5), #667's DoD and #285's DoD all instruct three lanes to verify "this
wrote nothing" with `test/helpers/db-snapshot.ts`'s `sum(xmin)` + `count(*)` helper. It is **not on
`main`** and `xmin` appears nowhere in the repo.

**Resolved by the coordinator:** it exists on the **M42 branch only** — added once in `7b3db2e2`,
97 lines, used by two of that lane's tests — and was cited in the contract as an established
instrument by mistake. **M42 merges before this lane and is at seven of eight tasks.**

**What this lane does:** does **not** write one. Two implementations of one helper is the second
answer to one question this project refuses. Concretely:

- **T50.1 needs no instrument at all** and goes first, unchanged.
- Everything that wants the snapshot uses a **targeted row assertion** in the meantime — which is
  what contract §4 actually recommends anyway ("assert over the **specific rows** the thing under
  test would touch"), and which is _exact_ rather than merely sufficient wherever the thing under
  test is the only possible writer of those rows. That is the case for every assertion in this
  milestone: `order_effect_runs` and `order_refund_attempts` are new tables no trigger touches, and
  the order-scoped queries name one order.
- **T50.2 is re-cut** as the adoption task: rebase onto M42 and wire the helper in where it adds
  something a targeted query cannot see. It moves to the **end** of the order, gated on M42.
- If M42 slips past the point where the instrument is genuinely needed, the coordinator is told and
  will have this lane write it, with M42 rebasing onto ours. **That is the fallback, not the plan.**

### F50.3 — 🟠 The per-organisation override this setting was justified by does not exist yet

The brief states the close window is «a key in the commerce settings group… **and therefore
overridable per organisation through `OrganizationSetting` for free** — which is the property that
makes it right for a white-label product».

The mechanism is right and is built as specified. **The justification is not true**, and the
coordinator has confirmed it as their error. The precise shape of it, because the shorthand is one
step too strong:

- An overlay **reader does exist** and is correct — `resolveSettingValue` in
  `src/services/settings/setting-resolution.ts`. What is true is that **`notification-settings.ts` is
  its only consumer.** `commerce-settings.ts` resolves through `resolveSaleRules` →
  `findSettingsByKeys` and through `findSetting`; neither knows the overlay exists.
- And for `commerce` it is **double-locked**: even rewritten onto `resolveSettingValue` it would
  still return the instance value, because `setting-overrides.ts` lists `commerce` in
  `INSTANCE_ONLY_GROUPS` — _"one shop, not a marketplace"_ (#153, M34, 2026-08-26). That is a written
  decision, not an oversight, which is why it is a product question rather than a wiring bug.

**What this lane does:** builds exactly what the owner specified — the setting, the default of 90,
the `0`/unset manual-only branch — records in the doc comment and in the MR, in these words, that
**the per-organisation override this was justified by does not exist yet**, and opens the gap as its
own issue rather than a footnote. **Filed as #674 against M62 (White-label & Locale Readiness).**
The overlay is **not** built here.

#### ✅ Settled by M62b T62.1 (#674), 2026-09-05 — half of this is no longer true

The owner took **option 2** (D62.1): every reader in `src/services/settings/` now resolves through
`resolveSettingValue`, and `commerce` stays in `INSTANCE_ONLY_GROUPS` with its #153 reason intact.
So of the two locks above, one is gone and one is a decision:

- **The first bullet is fixed.** `notification-settings.ts` is no longer the overlay's only
  consumer; `commerce-settings.ts` and the ten other readers resolve through it, and
  `test/unit/setting-reader-overlay.test.ts` derives the reader list from the filesystem and fails
  naming any file that goes back to `findSetting`. A key is now instance-only **because the table
  says so**, never because a reader had not heard of the table.
- **The second bullet stands, deliberately.** `commerce` is still denied, so
  `order_close_after_days` is still instance-wide — which is the right answer for an accounting
  boundary. What changed is that it is now the ONLY reason: the classification decides it, and
  nothing else does.

**IDEA-50.5 therefore gets cheaper, not dearer.** A per-organisation close window is now a change to
`setting-overrides.ts` alone — splitting the `commerce` group, as that file's own warning against
per-key exceptions requires — rather than a change to eleven readers as well.

### F50.4 — 🟠 The four hardcoded storefront stages no longer exist as code

See **D50.3**. `PAID → HANDED_TO_COURIER → SHIPPED → OUT_FOR_DELIVERY → DELIVERED` was de-hardcoded
by M29 T29.13 into `order_states` / `order_transitions` rows. What survives is stale prose
(`src/routes/admin/orders.routes.ts:95`, `docs/milestones/M6-checkout-orders.md`) and, on the customer
surface, something worse than a hardcoded ladder.

### F50.5 — 🟢 The coupon eligibility gates already derive redemption counts from orders

`countPaidOrdersWithCoupon` / `countPaidOrdersWithCouponForUser`
(`src/repositories/order/order.repository.ts:422-427`) count PAID orders carrying the code, and those
are what `USAGE_LIMIT` reads (`src/services/coupon/rules/gates.ts:94-110`). `Coupon.timesUsed` is a
separate counter, incremented by `effect.increment_coupon_usage`, that **nothing gates on**. This
makes #284 much smaller and much better than the precedent's — see D50.2.

---

## Decisions taken

Fifteen. Six the issues left open and asked to have settled; seven the code forced; two the
coordinator settled for the round. Each is folded into the acceptance criteria of the task it
affects.

### D50.1 — #278's close window: the owner's mechanism, minus a property it cannot have

**Decided:** `order_close_after_days`, in the `commerce` settings group, read through the
`commerce-settings.ts` pattern (`resolveSaleRules` → legacy setting → default). Default **90**. An
unset or `0` value means **manual-only** and is a tested branch, not a crash. The automatic sweep is
not optional: without it nobody closes anything and the boundary exists on paper only.

**Not decided, reported:** it is **instance-wide, not per-organisation** — see F50.3. Recorded in the
doc comment so the next reader does not assume the white-label property is there.

### D50.2 — #284: the order **is** the redemption record; no new model

**Decided:** no `CouponRedemption` table. Per F50.5 the eligibility gates already derive both the
global and the per-customer count from PAID orders carrying the code, so **releasing a redemption is
detaching the code from the order** — which restores the global count (AC1) and the customer's
entitlement (AC5) by construction, in one write, with no second source of truth to reconcile.

`Coupon.timesUsed` is display-only and already drifts. It is decremented alongside, floored at zero,
and #284's DoD invariant test asserts it equals the derived count over a seeded fixture set — which
is what "proven consistent with them" asks for.

**Why this beats the precedent:** `unuseCoupon` corrects a counter. Correcting a counter is what
`Order.refundedCents` did in #573, and the failure mode is identical — the counter is the only record,
so a lost update is undetectable. Here the records are the orders, and the counter is derived from
them, so a drift is _findable_.

**Consequence for AC4 (concurrency):** the lock is the **order's** row lock, taken exactly as
`claimOrderRefund` takes it, and the second releaser wakes to find `couponCode` already null and does
nothing. This is the correct answer to "the release takes the same row lock the redemption took" —
the redemption was a write to the order.

### D50.3 — #229: what actually gets deleted

**Decided:** per F50.4 there is no four-stage ladder left to delete. What is customer-facing and
untrue is **`OrderDTO.events`** (`src/models/order/order.mappers.ts:74`) — every `OrderEvent` row for
the order, including the free-text `message` an operator wrote, returned verbatim by `GET
/me/orders/{id}`, `GET /me/orders/` and `POST /orders/lookup`. That is a strictly worse fiction than
four stages: it is a **disclosure**.

So: `toOrderDTO` keeps `events` and becomes the operator view. The three customer paths in
`src/services/order/order-read.service.ts` return a customer projection **without** `events`, and the
tracker endpoint serves the allow-listed timeline instead. AC7's "a test proves no caller depends on
them" is satisfied against `events`, and the stale prose in
`src/routes/admin/orders.routes.ts:95` and the M6 document is corrected in the same commit.

**This is a breaking change to two customer-facing responses.** It is reported to the coordinator, and
M49 — which merges last and is adding the OpenAPI breaking-change gate (#21) — is told, because a gate
authored after this lands will see it.

### D50.4 — #285: which effect kinds get a ledger row, and where each row is written

**Decided:** `pre`, `effect` and `post` get rows. **`guard` does not** — a guard is a decision taken
before anything runs, it has no side effect to record, and its refusal is already a 422 with a reason.
Recording guards would make "which effects ran against this order" (AC5) unanswerable without a
filter, which is the opposite of the point.

Where the row is written follows the kind, because the kinds differ in exactly this respect
(`src/services/order/workflow/types.ts`):

- **`effect`** — inside `ctx.tx`, the transaction the state change runs in. This is AC7's property,
  and it is claimable **only** here: a committed effect can never lack its row, a rolled-back one can
  never have one.
- **`pre`** — runs before any transaction, deliberately, because it calls the outside world and
  cannot be rolled back. Its row is written in its own transaction, `PENDING` before the call and
  answered after — the identical claim-then-call shape `refund-claim.ts` uses, and for the identical
  reason. A crash between them leaves `PENDING`, which is the honest record.
- **`post`** — runs after the commit and may not undo it. Its row is written in its own transaction.

The doc comment states this split and states that AC7's atomicity is a property of `effect` rows
alone, so nobody later reads a `pre` row as carrying a guarantee it does not carry.

**Skips.** `SKIPPED` covers the one real skip the executor has: `input.skipEffectKeys`, the trusted
path a `charge.refunded` webhook uses so `pre.refund_payment` does not refund twice. The reason
recorded is the skip's origin, which makes AC3's "distinguishable from a success in one query" true.

### D50.5 — #278/#284: the capability shape, and proving somebody can hold it

**Decided:** the action vocabulary (`src/services/authz/actions.ts`) is a **closed set of fifteen**
and contains no `close`, `reopen` or `release`. So each new power is a **sub-resource** on the
`order_desk.discounts` precedent (`src/services/authz/catalog.ts:124`), which is what makes it
separable at all — `grantCovers` matches segment-wise, so a one-segment `orders` grant can never cover
a two-segment `orders.reopen`.

| power   | resource          | action    | coarse capability       | granted to                               |
| ------- | ----------------- | --------- | ----------------------- | ---------------------------------------- |
| close   | `orders`          | `process` | `orders:manage`         | existing — closing is ordinary desk work |
| reopen  | `orders.reopen`   | `process` | `order_reopen:manage`   | developer + super_admin **only**         |
| release | `coupons.release` | `process` | `coupon_release:manage` | developer + super_admin + fulfillment    |

Reopen is withheld from `fulfillment` deliberately: #278 AC4 calls it a supervisory power, and a
capability every order operator holds is not one. Release goes to `fulfillment` because #284's whole
scenario is an operator amending an order.

Each new capability needs `capabilities.ts`, `legacy-aliases.ts`, `system-roles.ts` and a
**JOIN-guarded** grant migration — which is why T50.1 comes first. And per the do-milestone side-effect
sweep, each is proven by a test that **builds an operator holding it and passes the gate**, never by
asserting the string is in a catalog.

### D50.6 — #278 AC8: which orders may be closed

**Decided:** any order in a **terminal** state — `delivered`, `cancelled`, `refunded` — may be closed.
A non-terminal one may not, and the refusal names the state.

Closing means "this order is finished; freeze it", and a cancelled order is finished. Restricting it
to `delivered` would leave every cancelled and refunded order permanently editable, which is the
larger hole. Expressed against `ResolvedOrderState.isTerminal` rather than a list of keys, so a shop
that adds a terminal state gets the behaviour with no code change — the same reasoning
`order-visibility.ts` uses for `customerVisible`. Written in the doc comment, as AC8 requires.

### D50.7 — #280 AC6: the recipient's name is **not** shown to the customer

**Decided:** the customer's own order read returns **that** a handover happened and **when**, never
`handedOverTo`. The recipient may be a third party — a concierge, a neighbour, a family member — and
the customer is not automatically entitled to that person's name. The operator sees all three facts.
Both directions are tested.

### D50.8 — #284 AC3: releasing on a paid order is permitted and produces a balance

**Decided:** permitted. The order's totals are recomputed, and the difference surfaces as
`owedCents` through the existing derivation `settlementOf()`
(`src/services/order/order-edit.service.ts:125`). **Nothing is charged implicitly.**

This follows the rule already written into that file — _"no edit moves money implicitly… an edit
changes the total, and these two numbers change with it. Issuing the refund or taking the extra
payment remains a separate, explicit act."_ Refusing outright would be wrong: cancelling or amending a
**paid** order is the exact scenario #284 was raised from.

### D50.9 — `OrderRefundAttempt` retention: ten years, on the fiscal precedent

**Decided:** `retained()`, and the doc comment says the window is the **fiscal** one — the ten years
`LegalDocument` carries and that `Subscription` and `Order` already inherit
(`src/services/retention/policy.ts:414-420`) — not the default a satellite of an order would otherwise
get. An attempt is the evidence behind a credit note and the answer to "how many times did you try to
refund me"; purging it would leave an issued document with nothing behind it.

`OrderEffectRun` is `retained()` too, on a different reason: AC6 answers "has this order's stock been
consumed" **from the ledger**, so deleting a row changes the answer rather than freeing space — the
argument `MembershipUsage` already carries.

### D50.10 — Rate-limit tiers: declare `metered`, let the rest derive

M49's **D49.4** derives `public-unauthenticated`, `authenticated-read`, `authenticated-write` and
`webhook` from each operation's existing `auth` and HTTP method. The only tier that cannot be derived
is **`metered`**, so the one question per new endpoint is: _does this endpoint spend money or a
provider quota?_

| endpoint this lane adds                          | tier                            | why                                                                                                |
| ------------------------------------------------ | ------------------------------- | -------------------------------------------------------------------------------------------------- |
| `POST /admin/orders/{id}/close`                  | **`metered`**                   | close runs the effect registry, and an effect leg reaches paid providers (invoice, notifications). |
| `POST /admin/orders/{id}/coupons/{code}/release` | **`metered`** (conservative)    | see below.                                                                                         |
| `POST /admin/orders/{id}/reopen`                 | derived (`authenticated-write`) | writes one history row; touches no provider.                                                       |
| `GET /me/orders/{id}/tracker`                    | derived (`authenticated-read`)  | a read.                                                                                            |

**One honest note on the release.** The coordinator named it as a money mover. Under **D50.8** it is
not: it detaches a code, recomputes the total, and surfaces the difference as `owedCents` — it charges
nothing and calls no provider. Declared `metered` anyway, because over-declaring costs a stricter
limit and under-declaring costs a bill, and the two errors are not symmetric. Recorded so the next
reader does not infer a provider call that is not there.

**Endpoints this lane does not add are not this lane's to declare** — `POST
/admin/orders/{id}/refund` is changed internally by T50.3 but already exists, and M49's final task is
to bring every endpoint on `main` into its tier declarations.

### D50.11 — No hand-written claim about the schema

Contract §6, reinforced by two findings from the other lanes this round: M49 found
`src/utils/list-query.ts` asserting nine models have a natural primary key when the schema now says
twelve, and M42 hand-wrote three tracked models with no `id` and had two. Both were sentences that
were true when written.

Three places in this milestone would invite the same mistake, and each is derived instead:

- **T50.2**'s adopted helper takes a table **identifier**, and an identifier cannot be a bound
  parameter — so if M42's version validates against a literal array rather than the schema's own
  table list, that is a finding to raise with that lane, not to copy.
- **T50.3 AC 11**'s forbidden-column assertion reads the table's **actual columns** and checks none
  matches the card-data patterns, rather than listing the columns it expects to find.
- **T50.1**'s migration guard reads **every** `migration.sql` from disk rather than a list of the ones
  known to insert grants.

The one hand-written list that remains is T50.1's exception list of the two unfixable shipped
migrations. It is hand-written because it is a claim about **history**, not about the schema — those
two files can never change — and it carries a comment saying so.

### D50.12 — #552 AC 1 is not achievable as worded, and the boundary is narrow

**Decided (coordinator, 2026-09-02).** AC 1 asks that with `roles` empty, every migration run from
zero succeeds. It cannot: the chain aborts at `20260824170100` and nothing placed after it runs, so
only editing a shipped migration would satisfy the words — which AC 4 forbids, and for a good
reason. Reported **partially met**, with this boundary rather than a shrug:

**A from-zero run is not affected at all.** `20260822140000_roles_as_data` creates the five system
roles, so by the time the two blind grants run the parents exist. Reaching the failure requires
`roles` to be **truncated after having been created** — a test-harness state, not a deployment path.
The residual risk from the two shipped migrations is therefore theoretical. #552's title is accurate
and easy to misread as "fails on a fresh install"; it does not.

What is delivered is the whole of the real value: the guard stops the **next** one, the safe form is
written where the next author looks (`docs/authorization.md`, the architecture skill), and the two
shipped migrations are pinned by an assertion that **fails if anybody ever "fixes" them into looking
safe** — so the exception cannot rot into a lie.

### D50.13 — `resetDatabase()` does not restore `roles`, and must not start

**Decided.** `test/helpers/db.ts` truncates `roles` and `role_capabilities` and restores neither,
while it _does_ restore five other migration-written invariants — upload policies, units of measure,
stock reasons, numbering series, the root organisation. That asymmetry reads as a missing sixth. It
is not.

`test/helpers/actors.ts`'s `ensureSystemRole` mints roles lazily, on purpose, so a test gets exactly
the role it asked for and no ambient privilege. Restoring all five in the reset would change test
behaviour for **every lane** in a **shared file** to fix nothing — the foreign key only bites at
_migration_ time, and the reset runs long after. Left alone, with the reasoning recorded beside the
truncate so the next reader does not reach the same wrong conclusion.

### D50.14 — #667 AC 6 and AC 7 contradict each other; AC 6's intent wins

**Found while building T50.3, and it is a genuine conflict in the issue rather than an ambiguity.**

- **AC 6** wants "how many times did we try to refund this order and what did the gateway say"
  answered completely.
- **AC 7** wants the same idempotency key presented twice to return the first row rather than write a
  second, "so the ledger must not itself become a source of double counting".

The key is derived from the claim's **content** — `refund:order:{id}:{refundedBefore}:{amount}` —
which is deliberate and load-bearing: it is what lets a retry present the gateway the identical key
so a call that had in fact arrived is deduped there rather than paid again (#573). But a **FAILED**
refund releases its claim, which restores `refundedBefore`, so a retry re-derives **exactly the same
key**. And that is the _only_ way one key is ever seen twice — every successful claim increments
`refundedCents`, so the next key differs.

So AC 7 taken literally means a refused-then-retried refund leaves **one** row, flipped from FAILED
to SUCCEEDED, and the refusal is erased — destroying the one thing #667 exists to keep.

**Decided:** an **open** attempt (PENDING / ERROR / SUCCEEDED) is re-presented; a **FAILED** one is
not, and the retry gets its own row. This satisfies AC 7's stated _reason_ — a FAILED row contributes
nothing to the `SUCCEEDED` sum, so two rows double-count nothing and the AC 9 invariant is untouched
— while keeping AC 6 true. The gateway still receives the identical key, so #573's defence is
unchanged; the ledger splitting the two does not change what was sent.

**Consequence:** `idempotencyKey` is **not** a unique column. What must not exist twice is an _open_
attempt for one key, and the order's row lock enforces that — every write happens inside
`claimOrderRefund`'s `FOR UPDATE`, and the key embeds the order id, so two orders can never contend.
Reported to the coordinator as a divergence from the issue's literal text.

### D50.15 — `ERROR` holds its claim, and that widens #667 AC 9's invariant

**Decided.** `FAILED` releases the claim; **`ERROR` does not**. Releasing a claim whose money may
already be in flight is the #573 payout reached by a different road, and "the gateway answered no" is
a different fact from "we never heard".

This is a **behaviour change** to `refundOrderPayment`, which previously released on every throw. It
is in scope because AC 4 is precisely about the indeterminate case, and the old behaviour was a
latent defect: a timeout released a claim whose money may have moved.

It also means the AC 9 invariant needs stating one step more carefully. `Σ SUCCEEDED == refundedCents`
holds **when no claim is outstanding**; with an ERROR or PENDING attempt held, the exact invariant is
`Σ SUCCEEDED + Σ held == refundedCents`. Both forms are asserted, and the second is pinned by its own
case — otherwise a future reader "fixes" the invariant by releasing ERROR claims, which is the
dangerous direction.

> **Closed by M68 T68.2 (#678), 2026-09-02.** This decision left a gap it named as a risk and did not
> close: a held `ERROR` claim had **no way out**, so "permanently" became a resting state nobody
> chose. There is now an operator path — `POST /admin/refund-attempts/{id}/resolve`, behind its own
> `orders.refund_resolve` capability — and it is deliberately **not** a release button. An operator
> reconciles against the provider's statement and records what they found; the money follows from
> that. `FAILED` releases the claim exactly as a refusal would have; `SUCCEEDED` moves nothing,
> because the claim was right all along.
>
> The half worth carrying forward is the distinction it forced: **`answeredAt` means the gateway
> answered, `resolvedAt` means a person decided, and no row ever carries both.** A human
> reconstruction that read as the provider's own answer would be worse than the gap it closes — every
> later aggregate over "what the gateway told us" would silently include it. The outcome enum was
> deliberately NOT widened with `RESOLVED_*` values, because that would have obliged every sum over
> `SUCCEEDED` — this invariant included — to be restated in code nobody was otherwise editing.

### D50.16 — #285 AC 7 is a property, not a placement, and it holds for SUCCEEDED rows only

**Found while building T50.4.** AC 7 (the ledger row is written in the same transaction as the
effect's own write) and AC 2 (a failed effect records `FAILED`) cannot both be literally true of one
row: the throw rolls the transaction back and takes any row written on `tx` with it.

**Decided,** and upheld by the coordinator: AC 7's _property_ is what matters — **a committed effect
can never lack its row, and a rolled-back one can never have one** — and it holds exactly for
`SUCCEEDED` `EFFECT` rows, which are written on `tx`. A `FAILED` one is written after the unwind,
because a failed effect has no surviving write left to be atomic with. `PRE` and `POST` run outside
that transaction by design and carry no such pairing; the model's doc comment says so rather than
letting position imply a guarantee.

**The alternative was considered and is wrong here.** #667's shape — a row committed _before_ the
work, updated after — would survive the rollback and break the second half of the property. #667
wants exactly that, because it records an **intention to move money** and a claim with no answer must
be visible. #285 wants the opposite, because it records **what the database did** and a thing that
did not happen must leave no trace. Same shape, opposite requirement; written down here so nobody
proposes converging them.

**What it costs, named:** a crash in the gap between the rollback and the `FAILED` write leaves no
row, so a failed effect is then indistinguishable from one that never ran. That limit is acceptable
and the alternative is worse — but only while it is written down, which it now is, in the model's doc
comment as well as here.

### D50.17 — a close is not a workflow effect, and neither is a handover

**Found while building T50.5a, and recorded here late: this decision was cited in the running report
for two tasks before it had a heading of its own.**

T50.5a was drafted with close and reopen recorded as `OrderEffectRun` rows, on the reasonable-looking
grounds that T50.4 had just built a ledger of an order's side effects and this is a side effect of an
order. It is not, and the type system said so first: `OrderEffectContext` requires a `transition`, a
`fromState`, a `toState`, an `input` and a `patch`, because an effect is **something the workflow ran
while moving an order between states**. A close moves nothing. Fabricating the five fields to get a
row would have put a lie in the ledger — a transition that never happened, named in the one table
built to say what actually did.

**Decided:** the ledger records EFFECTS, and an act an operator performs directly is not one. Close,
reopen and handover each stamp their columns and write their own records — an audit row for all
three, an `OrderReopen` row for the reversal, an M37 change record for the handover. Nothing about
any of them is unrecorded; what they do not get is a row in a table whose subject is the workflow.

**The transferable half:** _a ledger is defined by its subject, not by its usefulness._ Every
recordable act looks like a candidate for the newest table in the milestone, and admitting one whose
shape does not fit is how a ledger stops being able to answer the question it was built for.

### D50.18 — the close window does NOT fall back to 90; an absent row means manual-only

**Found while building T50.5b, and it is a resolution of a contradiction rather than a deviation.**
The brief says "default 90 days" and, two clauses later, "an unset or zero value means manual-only,
and that must be a tested branch". Both cannot be literally true: if unset means manual-only there is
no default of 90.

**Decided:** 90 is what an operator is **shown and can accept**, not what runs behind their back. The
seed writes the setting row with a **null** value and the recommendation in its label; the reader
returns `null` for an absent or empty row; nothing sweeps until somebody types a number. The owner's
ruling — that the window comes from a setting — holds exactly.

**Why the literal reading was dangerous.** `upsertSetting` inserts when the key is absent, and the
key is absent on every instance that predates this commit. So a fallback of 90, or a seeded 90, would
arm the sweep on the first deploy after merge: the first nightly run freezing every finished order
older than three months, on live books, for a shop that never asked, reversible only by a supervisory
capability and a written reason on each order.

**The transferable half:** _an instruction written for a new instance, applied to an existing one, is
a migration nobody wrote._ This is the third time in this round that a literal reading would have
shipped a silent behaviour change to an existing install.

Seeding 90 only-when-absent was considered and declined for a second reason: it makes two instances
behave differently according to when they were created, and that divergence would be a side effect of
`upsert` rather than a decision anybody took.

**Tested**, because this is a claim about a mechanism and those have been wrong three times today: a
database with orders and no setting row sweeps nothing, and it still sweeps nothing after the seed
has run.

### D50.19 — #280 AC 12 asks for an effect run; the handover does not get one either

**Found while building T50.7,** and it is the same question D50.17 answered for the close, arriving
from the other end: T50.7's AC 12 says "given T50.4's ledger, the handover is recorded as an effect
run", and the issue's own DoD hedges it as "recorded as an effect run **if** #285 lands first". #285
did land first, so the conditional fires.

**Decided: no ledger row, for D50.17's reason exactly.** A handover is recorded by an operator who
was there; it is not something the workflow ran while moving the order between states, and it has no
transition to name. Writing one would need the same five fabricated context fields.

**What the AC actually wanted is met.** Its purpose is that a handover leaves a trace somebody can
read back later, and it leaves three: the columns on the order, an `order.handover` audit entry with
the operator and the time, and an M37 change record on every amendment — the last of which is
strictly more than a ledger row would have given, because it keeps the sequence rather than the
latest reading.

**Not folded into D50.17.** The two are the same reasoning and it would have been tidier to write one
decision, but AC 12 is a criterion in an issue a reviewer will read against the code, and an AC
answered inside a decision about a different task is an AC that reads as unmet.

### D50.20 — the recipient's name is not in the customer's own data export either

**Found while building T50.7.** #280 AC 5 asks for `handedOverTo` to be "included in a person's own
data export **where it identifies them**", and D50.7 had already decided the customer's order read
does not show it. Left alone, the two would have produced a system that withholds a name from the
screen and writes it into the download — the decision reversed by the surface rather than by anybody.

**Decided: the export carries `handedOverAt` and not `handedOverTo`.** The AC's own qualifier is what
settles it. The column is free text: nothing in it says whether the recipient is the customer, their
assistant or a concierge, so "where it identifies them" cannot be evaluated per row, and the only
disposition that is right in every row is to withhold. An export is a stronger disclosure than a page
— it is a file that leaves the system — so a rule that holds for the read has to hold here at least
as firmly.

**The recipient's own rights are answered separately, and written down rather than defaulted.** The
name is their personal datum on somebody else's invoice. There is no link to reach it by, so an
erasure run cannot find it; the disposition is a manual scrub of that one column, which leaves the
invoice intact because nothing is computed from it. That sentence is now the classification's `note`
in `personal-data.ts`, where the next person to ask will look.

### D50.21 — the guest's tracker travels with the lookup, because it cannot be an endpoint

**Found while building T50.8,** and it is forced rather than chosen. #229 AC 6 asks that the tracker
be refused exactly as the order read is, and T50.8's AC 15 asks for an explicit decision about
guests. The two together rule out the obvious shape.

A guest reaches their order through `POST /orders/lookup` with the number and the email **in the
body**, and that route's own comment says why: never PII in a URL or a query string. A guest tracker
endpoint would need both values to authorise the read, so it would be either a GET with an email in
the query — which the house rule forbids — or a second POST that re-authenticates on every poll.

**Decided: `POST /orders/lookup` returns `{ order, tracker }`.** One request, one authorisation, the
same loader the signed-in path uses, and the same 404 for a mismatched email.

**And it is not optional.** T50.8 removes `events` from the customer's order shape. Without the
tracker in the lookup response, a guest would have been left with strictly less than they had before
— the removal would have taken their only view of what happened to the order and given nothing back.
A signed-in customer gets the replacement on an endpoint; a guest has no session to hang a second
request on, so theirs has to travel with the answer they already asked for.

### D50.22 — the tracker is not paginated, and the operator's timeline still is

**Found by `list-pagination-contract.test.ts`,** which refuses an array-returning response with no
page metadata unless it says why. The right answer here is the exemption, not the pagination.

A tracker is the story of ONE order, bounded by **that order's own lifetime** — its events, its
timeline nodes and its returns. It cannot grow without limit however long the shop runs, because
nothing accumulates into it after the order is finished. That bound is the whole justification, and
an exemption with no stated bound is the beginning of the next #679. **A paged tracker would be worse than
an unpaged one:** half a story is what the customer would take away, and the half they got would
depend on a parameter no storefront would think to send.

The operator's equivalent, `GET /admin/timeline/{targetType}/{targetId}`, stays paginated and should:
it serves a record type with no such bound, and M37 already worked out the exact-merge property that
makes its paging correct across two sources.

**Worth recording as a pattern rather than as a one-off:** "is this a list?" and "does this return an
array?" are different questions, and the gate asks the second because only a person can answer the
first. Six schemas in that file's exemption list are the same shape — one thing, with its parts.

### Acceptance criteria whose wording is superseded while their purpose is met

Eight so far this milestone. A reviewer should meet them as a table rather than discover them one at
a time.

| AC                         | What it says literally                                                    | Why that cannot hold                                                                                                                  | What was built instead                                                                                              | Decision |
| -------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------- |
| **#552 AC 1**              | The repair works on a database with a truncated `roles` table             | The defect is a hard chain failure at `20260824170100`; nothing later in the chain runs at all                                        | Forward repair + a structural guard that stops the next blind grant being written                                   | D50.12   |
| **#667 AC 7**              | One idempotency key returns the first row, never a second                 | A FAILED refund releases its claim, so a retry re-derives the identical key and would erase the refusal AC 6 exists to keep           | Only an **open** attempt is re-presented; a retry after FAILED gets its own row, enforced by a partial unique index | D50.14   |
| **#285 AC 7**              | The ledger row is written in the effect's own transaction                 | A FAILED effect's row would roll back with the transaction, contradicting AC 2                                                        | Read as a property; holds for `SUCCEEDED` rows, FAILED recorded after the unwind                                    | D50.16   |
| **#278 (T50.5a)**          | Close and reopen are recorded as effect runs                              | An effect is what the workflow ran while moving an order between states; a close moves nothing and has no transition to name          | Audit rows for both, an `OrderReopen` row for the reversal, and no entry in a ledger about the workflow             | D50.17   |
| **#278 close window**      | Default 90 days, AND an unset value means manual-only                     | Both cannot hold: if unset means manual-only there is no default                                                                      | 90 is shown and recommended; an absent row sweeps nothing, so no existing instance is armed on deploy               | D50.18   |
| **#280 AC 12**             | The handover is recorded as an effect run                                 | The same shape as #278 above — a handover is an operator's act, not a workflow transition                                             | Two columns, an `order.handover` audit entry, and an M37 change record on every amendment                           | D50.19   |
| **#280 AC 5**              | The recipient's name is in a person's own export where it identifies them | Free text cannot be evaluated per row for whose name it is, and an export is a stronger disclosure than the read D50.7 already closed | `handedOverAt` is exported and the name is not; the recipient's own erasure is a documented manual scrub            | D50.20   |
| **#229 AC 6 (guest half)** | The tracker is refused exactly as the order read is                       | A guest's order read is a POST carrying an email in the body, so a guest tracker ENDPOINT would need that email in a URL              | The tracker travels inside the lookup response: one request, one authorisation, the same 404                        | D50.21   |

---

## Task dependency order

```
T50.1 (#552 — JOIN-guarded grants; needs no instrument, unblocks every later capability)
   │
   ├──▶ T50.3 (#667 OrderRefundAttempt)
   │
   └──▶ T50.4 (#285 OrderEffectRun)
              │
              ├──▶ T50.5a (#278 close/reopen)  ──▶ T50.5b (#278 the setting + the sweep)
              │           │
              ├──▶ T50.6 (#284 coupon release) │
              ├──▶ T50.7 (#280 handover)       │
              │                                │
              └────────────────────────────────┴──▶ T50.8 (#229 the tracker)
                                                          │
                                                          ▼
                                        T50.2 (adopt M42's snapshot helper — LAST, gated on M42)
```

**T50.1 goes first and needs nothing** — it is a bug, it is small, and it fails migrations on an
empty database, which is the state every other lane's fresh test database starts in. Fixing it early
takes a trap out of the round for everyone, and it is where the safe insert pattern that T50.5a's
reopen capability and T50.6's release capability both need gets written down.

T50.8 is second-to-last because it deletes the surface it replaces and wants the timeline already
carrying what T50.5a and T50.7 add. **T50.2 is last and is gated on M42** (F50.2); if M42 has not
landed, it is reported not done and the targeted assertions stand.

## Effort roll-up

| Task      | Issue | Title                                       | Effort |
| --------- | ----- | ------------------------------------------- | ------ |
| T50.1     | #552  | Capability grants that cannot insert blind  | S      |
| T50.2     | —     | Adopt M42's snapshot helper (**last**)      | S      |
| T50.3     | #667  | `OrderRefundAttempt`                        | M      |
| T50.4     | #285  | `OrderEffectRun`                            | M      |
| T50.5a    | #278  | Close and reopen as an editing boundary     | M      |
| T50.5b    | #278  | The close window setting and the sweep      | M      |
| T50.6     | #284  | Releasing a coupon redemption               | M      |
| T50.7     | #280  | Handover record                             | S      |
| T50.8     | #229  | The tracker as a projection of the timeline | M      |
| **Total** |       | **9 tasks**                                 | **L**  |

---

### T50.1 — #552: capability grants that cannot insert blind `effort:S` · deps: none

**Goal / why:** two shipped migrations `INSERT INTO "role_capabilities" ... VALUES` with hardcoded
`role_id`s and no check that the role exists. `ON CONFLICT DO NOTHING` absorbs a duplicate; it does
not absorb a **missing parent row**, so the foreign key to `roles` still fires. It goes first because
it fails migrations on an **empty database**, which is the state every other lane's fresh test
database starts in — and because T50.5a and T50.6 each register a capability and must not insert
blind either.

**Personas:** 🔒 Security · 🗄️ Data · 🧪 QA

**Current state:**
`prisma/migrations/20260824170100_grant_organization_capabilities/migration.sql:19-25` and
`prisma/migrations/20260826160000_grant_impersonation_capability/migration.sql:20-24` both end in a
bare `VALUES` insert. `20260822140000_roles_as_data` also inserts grants but creates the five roles in
the same file immediately above (`:55-63`), so it is safe and is **not** in scope.
`20260831010500_grant_order_desk_capabilities` (M39) and
`20260901110500_grant_personal_data_export_capability` (:22-30) already use the JOIN form and are the
pattern to follow.

**Target state:** a new forward migration re-grants both sets JOIN-guarded; the two shipped files are
**untouched**; and a structural test refuses the next blind insert.

**Affected files (likely):** `prisma/migrations/202609023000xx_repair_blind_capability_grants/`,
`test/unit/migration-conventions.test.ts` (new), `prisma/migrations/README.md` or the schema
conventions doc.

**Sub-tasks:**

- [ ] Write the repair migration in the JOIN form, re-granting all six grants idempotently.
- [ ] Write the structural guard: read every `prisma/migrations/**/migration.sql` mentioning
      `role_capabilities`, and fail on an `INSERT` into it that has no `JOIN "roles"` — with the two
      shipped files named in an explicit, commented exception list, because they cannot be edited.
- [ ] Write the pattern down where the next author will find it.
- [ ] Record the AC 4 decision (new migration, not an edit) with its reason.

**Acceptance Criteria:**

1. **Given** a database built from zero with `roles` empty at the moment these migrations run,
   **when** the full chain applies, **then** every migration succeeds. Verified by **actually running
   the chain against a probe database built from the migrations alone**, under this worktree's own
   probe name, not by reading the SQL.
2. **Given** the target roles exist, **when** the repair migration runs, **then** each grant is
   present exactly once; running it twice is a no-op, never a duplicate-key error.
3. **Given** a grant that already exists, **then** the migration leaves the row alone.
4. **Given** the two shipped migrations, **then** they are **not edited** — Prisma records an applied
   migration by name _and checksum_, and editing one breaks every deployed instance with a checksum
   mismatch. The reason is stated in the MR.
5. **Given** `prisma migrate reset` followed by the seed, **then** the resulting grant set is
   identical to the one a long-lived database reaches by applying migrations in order.
6. 🔒 **Given** the repair, **then** no role gains a capability it did not have: a test compares the
   capability set before and after and asserts the difference is **exactly** the intended one, and
   empty for every role not named.
7. **Given** a future migration inserting into `role_capabilities` without a JOIN against `roles`,
   **then** the structural test fails and names the file.
8. **Given** the two shipped files, **then** they are in the guard's exception list with a comment
   saying they are unfixable-in-place — so the exception reads as a recorded constraint, not as a
   hole.

**DoD:**

- [ ] AC 1 verified by a real migration run against an empty-`roles` probe database.
- [ ] Sabotage: add a bare `VALUES` insert to a scratch migration, watch AC 7 fail naming it, restore
      with `git checkout --` after committing first.
- [ ] Sabotage: truncate `roles` on the probe, watch AC 1 fail before the repair and pass after.
- [ ] The safe pattern is documented where the next author will look.
- [ ] Gate green; no AI trace.

**Test notes:** the structural test is a unit test over file contents — cheap, no database. AC 1 and
AC 6 are integration and need the probe database. Use a probe name unique to this worktree; never
point at another checkout's database.

**Risks / edge cases:** the guard must not false-positive on `20260822140000_roles_as_data`, which
creates the roles in the same file — that is why the exception list is explicit rather than a clever
heuristic. `migrate diff --from-config-datasource` diffs the LIVE database, not the migrations
directory, so it cannot be used to check this; build the probe from migrations alone.

---

### T50.2 — Adopt M42's write-set snapshot helper `effort:S` · deps: **M42 merged** — runs LAST

**Goal / why:** the contract, #667's DoD and #285's DoD all name
`test/helpers/db-snapshot.ts`'s `sum(xmin)` + `count(*)`. Per **F50.2** it belongs to M42 and this
lane must not write a second one. This task adopts it once M42 lands.

**Personas:** 🧪 QA

**Current state:** not on `main`; on the M42 branch as `7b3db2e2`, 97 lines. Every assertion in this
milestone that wants it is written in the meantime as a **targeted row assertion** over the specific
rows the thing under test would touch — exact here, because `order_effect_runs` and
`order_refund_attempts` are new tables no trigger writes and every query names one order.

**Target state:** the snapshot used where it sees something a targeted query cannot.

**Sub-tasks:**

- [ ] Rebase onto `main` once M42 lands; confirm the helper's shape.
- [ ] Wire it into T50.3 AC 4/AC 5 and T50.4 AC 7, **beside** the targeted assertions, not replacing
      them — a targeted query says "this row is absent", the snapshot says "nothing in this table
      moved at all", and the second is the stronger claim for a rollback test.
- [ ] Wire it into T50.4b AC 5 and T50.5a AC 14, where the table (`orders`) **is** written by other
      things and a targeted assertion is the only correct instrument today.

**Acceptance Criteria:**

1. **Given** M42 has landed, **then** no second `db-snapshot.ts` exists in the tree — asserted by
   the absence of a duplicate, and by this lane's tests importing M42's path.
2. **Given** each assertion listed above, **then** it uses the snapshot and still passes.
3. **Given** the sabotages already recorded against those ACs, **then** they are **re-run** against
   the snapshot form and still fail. A guard that was verified in one form is not verified in
   another.

**DoD:**

- [ ] The coordinator is asked before this task starts, to confirm M42 has merged.
- [ ] If M42 has not landed by the time the rest of the milestone is done, this task is reported
      **not done**, with the targeted assertions standing and the reason stated. It is not a reason
      to hold the merge request.
- [ ] Gate green; no AI trace.

**Risks / edge cases:** the fallback — this lane writing the helper and M42 rebasing onto it — is the
coordinator's call, never this lane's.

### T50.3 — #667: `OrderRefundAttempt` `effort:M` · deps: none

**Goal / why:** a failed refund leaves no trace, a crashed one leaves a number with no explanation,
and "how many times did we try to refund this order and what did the gateway say" has no answer. This
is the record #573 and #665 would have been visible in.

**Personas:** 🔒 Security · 🗄️ Data · 📊 Product (finance) · 🧪 QA

**Current state:** `src/services/order/refund-claim.ts` is the single place a card refund is decided.
`claimOrderRefund` takes the order's row lock, re-reads under it, allocates, and increments
`refundedCents` — all committed **before** the gateway is called. `refundOrderPayment` then calls the
provider and, on a throw, calls `releaseOrderRefund` and rethrows. Both order refunds and M40 claim
refunds route through it (`src/services/order/claim/effects.ts:117`), so one seam covers both.
Nothing records the attempt.

**Target state:** one row per claim, written inside the same locked transaction that increments
`refundedCents`, answered after the gateway call.

**Affected files (likely):** `prisma/schema.prisma` (append `OrderRefundAttempt` +
`RefundAttemptOutcome`), `prisma/migrations/2026090230xxxx_m50_order_refund_attempts/`,
`src/services/order/refund-claim.ts`, `src/services/privacy/personal-data.ts`,
`src/services/authz/scoped-tables.ts`, `src/services/retention/policy.ts`,
`test/integration/organization-leakage-matrix.test.ts`.

**Sub-tasks:**

- [ ] Model + enum, appended in one block at the end of the schema with the milestone in the comment.
- [ ] Write the `PENDING` row inside `claimOrderRefund`'s transaction; return its id on the claim.
- [ ] Answer it in `refundOrderPayment`: `SUCCEEDED` + provider ref, or `FAILED` + the gateway's
      reason, or `ERROR` when we never got an answer.
- [ ] Idempotency: unique on `idempotencyKey`; a second presentation returns the first row.
- [ ] The four registries + the leakage-matrix factory.
- [ ] The invariant test (AC 9).

**Acceptance Criteria:** the eight in the issue, verbatim, plus: 9. **Given** any seeded fixture set, **then** `Σ SUCCEEDED.amountMinor == Order.refundedCents` for
**every** order — the ledger and the running total may never disagree. This is an invariant test
over the corpus, not a unit test of one case. 10. **Given** a gateway call that throws a **timeout** rather than a refusal, **then** the row is
`ERROR`, not `FAILED` — we do not know whether the money moved, and recording "the gateway said
no" would be a lie. The claim is **not** released in this case, because releasing it would let a
retry pay a second time; `FAILED` releases, `ERROR` does not, and both are asserted. 11. **Given** the row's stored columns, **then** they are asserted against the forbidden list — no
card data, no PAN fragment, no gateway credential (AC 8) — as a test over the table's **columns**,
so it keeps holding when somebody later adds one. 12. **Given** the model's doc comment, **then** it names #573 and #665 as the defects it exists to
make visible and `SubscriptionChargeAttempt` as the shape it mirrors.

**DoD:**

- [ ] ACs 4 and 5 verified with a **targeted row assertion** over `order_refund_attempts` for the
      order under test — exact, because it is a new table nothing else writes (F50.2). T50.2 adds
      M42's snapshot beside it once that lane lands.
- [ ] Migration reversible; `personal-data.ts`, `scoped-tables.ts`, `retention/policy.ts` all
      classified, and a row factory in the leakage matrix **if `scopingColumns()` yields it** — it is
      `scoped("Order")` and reached through the order, so the matrix has nothing to prove; what
      protects it is `organization-scope-reads.test.ts`, and that is stated rather than assumed.
- [ ] Retention stated as D50.9: ten years, fiscal, with the reason in the doc comment.
- [ ] Sabotage: remove the pre-call write, watch AC 4's test fail, restore with `git checkout --`
      after committing.
- [ ] Model-level gate block run (10 files, 138 tests).
- [ ] Gate green; no AI trace.

**Test notes:** AC 5's concurrency test races **`refundOrderPayment`**, never `transitionOrder` —
`refund-claim.ts`'s own doc comment already records that two transitions serialise on the connection
pool long before they reach the decision and therefore pass against the broken implementation too.
Race the smallest unit that carries the property, with a barrier that observes the database.

**Risks / edge cases:** the `ERROR`-does-not-release rule is a genuine behaviour change to
`refundOrderPayment`, which today releases on **every** throw. That is arguably a latent defect —
a timeout currently releases a claim whose money may have moved — and closing it here is in scope
because #667 AC4 is precisely about the indeterminate case. It is called out in the MR.

---

### T50.4 — #285: `OrderEffectRun` `effort:M` · deps: none

**Goal / why:** nothing records that an effect **ran**. "Has this order's stock been consumed", "was
the invoice issued or did that leg fail", "is it safe to re-run this transition" have no answer in the
data.

**Personas:** 🗄️ Data · 🔒 Security · 📊 Product · 🧪 QA

**Current state:** `src/services/order/workflow/transition.service.ts` sequences guards → pre → the
transaction (effects + the state change + the `OrderEvent`) → post. `effect-registry.ts` resolves each
key. Nothing is written about the run itself.

**Target state:** a row per (order, effect, transition), written by the **executor**, never by an
effect's body.

**Affected files (likely):** `prisma/schema.prisma`, a migration,
`src/services/order/workflow/transition.service.ts`, a new
`src/services/order/workflow/effect-ledger.ts`, the four registries,
`test/unit/effect-ledger-structure.test.ts` (new).

**Sub-tasks:**

- [ ] Model + `EffectRunOutcome` enum (`SUCCEEDED | FAILED | SKIPPED`).
- [ ] `effect-ledger.ts`: one `recordEffectRun(client, …)`, taking the client so an `effect` row uses
      `ctx.tx` and a `pre`/`post` row uses `prisma`.
- [ ] Wire the three loops in the executor; nothing changes in any effect's body.
- [ ] The structural test: no file under `src/services/order/workflow/effects.ts` or
      `src/services/order/claim/` references the ledger model.
- [ ] Registries + the doc comment stating why a ledger rather than the precedent's six booleans.

**Acceptance Criteria:** the eight in the issue, verbatim, plus: 9. **Given** a `pre` or `post` effect, **then** its row is written in its own transaction and the doc
comment states that AC 7's atomicity is a property of `effect` rows **only** — see D50.4. A reader
must never infer a guarantee `pre` cannot give. 10. **Given** a `guard`, **then** **no** row is written — a guard is a decision, not an effect, and
recording one would make AC 5's single query answer the wrong question. 11. **Given** a key in `input.skipEffectKeys`, **then** the row is `SKIPPED` with the origin as its
reason (AC 3's real case: the `charge.refunded` webhook path). 12. **Given** a `post` effect that throws, **then** its row is `FAILED` **and** the state change
stands — the existing behaviour is unchanged, as AC 2 requires. This issue observes; it does not
change what a failed effect does. 13. **Given** an effect key that names nothing, **then** the existing `NotFoundError`/logged-failure
behaviour is unchanged and the ledger records nothing for it — there was no effect to run.

**DoD:**

- [ ] AC 7 verified by forcing the transaction to **roll back** and asserting `order_effect_runs`
      holds no row for that order — targeted, and exact because nothing else writes that table
      (F50.2) — **and** by a sabotage that moves the ledger write outside the transaction and
      watches the test fail. T50.2 adds M42's snapshot beside it. Commit first, then sabotage, then `git checkout --`,
      verified with `sha256sum -c`.
- [ ] The structural test (AC 8 / DoD) asserts no effect writes its own row.
- [ ] Registries per the standing checklist; retention `retained()` per D50.9.
- [ ] Model-level gate block run.
- [ ] Gate green; no AI trace.

**Test notes:** AC 6's "has this order's stock been consumed" is asserted against **two** orders — one
whose stock genuinely was consumed and one whose was not — because a query that returns the right
answer for one is not evidence.

**Risks / edge cases:** the extra INSERT is inside the state-change transaction and lengthens it. It
is a single insert against an append-only table with no unique index to contend on; the doc comment
records the cost and the reason it is accepted (see the wider-practice section). ⚠️ **The sabotage
here is the one most likely to pass for the wrong reason:** moving the write outside the transaction
still leaves the row present in the happy path. The test must force the transaction to **roll back**
and then assert the row is absent — otherwise the break is invisible.

---

### T50.5a — #278: close and reopen as an editing boundary `effort:M` · deps: T50.1, T50.4

**Goal / why:** a delivered order stays editable in every way an in-flight one is, so a correction
made months later silently rewrites a period that has already been reported.

**Personas:** 🔒 Security · 🗄️ Data · 📊 Product (finance) · 🌐 API · 🌍 i18n · 🧪 QA

**Current state:** `orderEditPolicy(state, order)`
(`src/services/order/order-edit.service.ts:63`) is the **single chokepoint** for every ordinary
mutation — it already returns `refusedBecause` for a retired state and for a terminal one, and
`assertPolicyAllows` throws it. There is no closure concept. Note that `state.isTerminal` already
freezes editing of a delivered order, so closing is **not** redundant with it: closure adds the
_declared, actor-attributed, reversible_ boundary and covers `cancelled`/`refunded` too.

**Target state:** `closedAt` / `closedBy` on the order, a `OrderReopen` history table, a
capability-gated reopen, and the closure recorded as an effect run.

**Affected files (likely):** `prisma/schema.prisma`, a migration,
`src/services/order/order-close.service.ts` (new), `src/services/order/order-edit.service.ts`,
`src/services/authz/{catalog,capabilities,legacy-aliases,system-roles}.ts`, a JOIN-guarded grant
migration, `src/routes/admin/orders.routes.ts`, `src/controllers/order/admin-order.controller.ts`,
`src/i18n/messages/{en,fa}/order.ts`, the four registries.

**Sub-tasks:**

- [ ] Columns + the `OrderReopen` model (append-only: actor, reason, timestamp).
- [ ] `orderEditPolicy` returns `refusedBecause: "order.closed"` when `closedAt` is set — one change
      that covers every ordinary mutation.
- [ ] The two routes, `POST /admin/orders/{id}/close` and `POST /admin/orders/{id}/reopen`.
- [ ] The `orders.reopen` sub-resource + `order_reopen:manage`, granted JOIN-guarded per D50.5.
- [ ] Both en and fa messages.
- [ ] Close records itself as an effect run (T50.4's ledger), per the issue's DoD.

**Acceptance Criteria:** the eight in the issue, verbatim, plus: 9. **Given** a **non-terminal** order, **when** a close is attempted, **then** it is refused naming
the state — D50.6, and the decision is in the doc comment as AC 8 requires. 10. **Given** a **cancelled** or **refunded** order, **then** it may be closed — D50.6. 11. 🔒 **Given** an operator holding `orders:manage` but not `order_reopen:manage`, **then** reopen
is refused at the route gate — and the test **builds** that operator and fails the gate, rather
than asserting a string is in a catalog. 12. 🔒 **Given** an operator holding `order_reopen:manage`, **then** reopen **succeeds** — the other
half, which is what proves the permission is one somebody can actually hold. 13. **Given** a reopen with no reason, **then** it is refused (AC 5) with a 422 naming the field. 14. **Given** an order closed, reopened and closed again, **then** **two** `OrderReopen` rows survive
if it was reopened twice, and the history is append-only — asserted over **that order's own
rows**, never with a global count. 15. **Given** a **closed** order, **when** a refund or a credit note is raised, **then** it is
permitted (AC 3). Asserted through `refundOrderPayment` and through the credit-note path, because
"closing is an editing boundary, not a money boundary" is the distinction most likely to be got
wrong and one path passing does not prove the other. 16. **Given** a close whose effect leg fails, **then** nothing partially applies and the failure names
the leg (AC 6). 17. **Given** M43's reports, **then** a closed order's figures do not change: seed a closed order,
attempt a mutation, assert the report output is byte-identical (AC 7).

**DoD:**

- [ ] ACs 2, 3 and 4 by integration tests, as the issue requires.
- [ ] Sabotage: remove the `closedAt` branch from `orderEditPolicy`, watch AC 2 fail; restore.
- [ ] Sabotage: grant `order_reopen:manage` to `fulfillment`, watch AC 11 fail; restore.
- [ ] The capability migration is JOIN-guarded and passes T50.1's structural guard.
- [ ] Both catalogues; `message-catalog.test.ts` green.
- [ ] Model + endpoint gate blocks run.
- [ ] Gate green; no AI trace.

**Test notes:** AC 2's "any ordinary mutation" is enumerated per path — line add, line remove, price
override, address change, discretionary discount — rather than tested once through the policy
function, because the point is that **every** route reaches the chokepoint.

**Risks / edge cases:** the closure must not block the workflow's own transitions on a terminal order
— there are none out of a terminal state, but the interaction is asserted rather than assumed. Adding
routes means regenerating the inventory and the bundle map; these two hang off `/admin/orders`, which
`T30.44`-family bundles already claim, so **no new bundle** — verified with `gen:bundles:check`.

---

### T50.5b — #278: the close window setting and the automatic sweep `effort:M` · deps: T50.5a

**Goal / why:** without the automatic half nobody closes anything and the boundary exists on paper
only. The owner's decision, already taken.

**Personas:** 📊 Product · 🗄️ Data · 🔔 Notifications · 🧪 QA

**Current state:** `fulfillmentSalePanel` (`src/services/order/fulfillment.panel.ts`) already carries
the two windows a shop tunes, resolved through `resolveSaleRules`. Recurring sweeps follow one pattern:
a queue in `src/lib/queue/queues.ts`, a `schedule*Sweep` beside it, registration in `src/worker.ts`,
and **two** entries in `test/helpers/queue-mocks.ts`.

**Target state:** `order_close_after_days` on the fulfillment panel, default 90, `0`/unset =
manual-only; a sweep that closes terminal orders older than the window.

**Affected files (likely):** `src/services/order/fulfillment.panel.ts`,
`src/services/settings/commerce-settings.ts`, `src/lib/queue/queues.ts`, `src/queues`/`QueueName`,
`src/worker.ts`, `test/helpers/queue-mocks.ts`, `src/i18n/messages/{en,fa}/sale-rules.ts`.

**Acceptance Criteria:**

1. **Given** `order_close_after_days` unset, **then** the resolved value is **90**.
2. **Given** it set to `0`, **then** the sweep closes **nothing** and manual close still works — a
   tested branch, not a crash, and not a sweep that closes everything because zero days have passed.
3. **Given** a negative or non-numeric value, **then** it is treated as manual-only rather than
   throwing, and the panel's `min` refuses it at the write.
4. **Given** a terminal order whose terminal transition was more than the window ago, **when** the
   sweep runs, **then** it is closed, with the system actor recorded rather than a null.
5. **Given** a terminal order **inside** the window, **then** the sweep leaves it alone — asserted
   over **those specific order rows**, never with a global count, because `orders` is written by
   other things. T50.2 upgrades this to M42's snapshot, which is the correct instrument here.
6. **Given** an order already closed, **then** the sweep does not touch it and writes no second
   closure.
7. **Given** a non-terminal order of any age, **then** the sweep never closes it (D50.6).
8. **Given** the sweep run twice over the same due order, **then** exactly one closure results.
9. **Given** the setting, **then** its doc comment records F50.3 — that it is **instance-wide**,
   because the `commerce` group is in `INSTANCE_ONLY_GROUPS`, and that the per-organisation property
   the brief assumed does not follow.
10. 🔔 **No customer notification.** An automatic close is an internal accounting act with nothing for
    the customer to do; telling them their finished order is now "closed" would be noise. Recorded as
    an explicit decision, not an omission.

**DoD:**

- [ ] The queue has **both** entries in `test/helpers/queue-mocks.ts` — the queue and its `schedule*`
      — or `conventions.test.ts` names the missing one.
- [ ] Sabotage: make the sweep ignore the window, watch AC 5 fail; restore.
- [ ] Both catalogues for the panel's label and hint.
- [ ] Gate green; no AI trace.

**Risks / edge cases:** ⚠️ **`queue-names.ts`, `worker.ts` (five hunks) and `queue-mocks.ts` conflict
for every lane that registers a queue, and M51 is registering two.** Append at the end of each list,
never reorder, and report the file to the coordinator. "More than the window ago" is measured from the
order's **terminal transition**, not `createdAt` — an order delivered yesterday after a six-month
dispute must not be closed on arrival.

---

### T50.6 — #284: releasing a coupon redemption `effort:M` · deps: T50.1, T50.4

**Goal / why:** `Coupon.timesUsed` only ever increments, and when an operator cancels or amends an
order the customer's use is spent with no way to give it back.

**Personas:** 🔒 Security · 📊 Product · 🗄️ Data · 🧪 QA

**Current state:** per F50.5 the eligibility gates derive both counts from PAID orders carrying the
code (`countPaidOrdersWithCoupon`, `countPaidOrdersWithCouponForUser`), while `Coupon.timesUsed` is a
separate counter nothing gates on. Draft orders additionally carry `OrderCoupon` rows (M39,
multi-code); storefront orders carry the single `Order.couponCode`. Both paths must be handled.

**Target state:** an explicit, recorded, capability-gated release, per D50.2 and D50.8.

**Affected files (likely):** `src/services/coupon/coupon-release.service.ts` (new),
`src/repositories/coupon/coupon.repository.ts`, `src/services/authz/*` + a JOIN-guarded grant
migration, `src/routes/admin/orders.routes.ts`, `src/services/audit/audit.service.ts` (a new
`AuditAction`), `src/i18n/messages/{en,fa}/coupon.ts`.

**Acceptance Criteria:** the eight in the issue, verbatim, plus: 9. **Given** the release, **then** it is one write under the **order's** row lock, taken exactly as
`claimOrderRefund` takes it — D50.2. The order's `couponCode` (or its `OrderCoupon` row) goes, and
`timesUsed` is decremented, floored at zero. 10. **Given** a **paid** order, **then** the release is permitted and the difference surfaces as
`owedCents` through `settlementOf()`; **nothing is charged implicitly** — D50.8, and it is in the
doc comment as AC 3 requires. 11. **Given** two operators releasing the same redemption **concurrently**, **then** the count
increases by exactly one. Raced at the **service** level with a barrier that observes the
database — not `Promise.all` over two high-level calls, which serialise on the pool and pass
against a broken implementation. This is the #573 shape and the test must genuinely race. 12. **Given** any coupon in a seeded corpus, **then** `timesUsed` equals the derived redemption count
— the invariant test the DoD asks for, and the thing that makes a future drift findable. 13. 🔒 **Given** an operator without `coupon_release:manage`, **then** the release is refused at the
route gate; **and** an operator holding it succeeds (D50.5's both-halves rule). 14. **Given** a coupon whose campaign has ended, **then** the release still restores the count — the
record must be truthful — and re-application is refused by the ordinary rules (AC 8). 15. **Given** a **draft** order with several `OrderCoupon` rows, **then** releasing one leaves the
others applied and recomputes the total against the remaining chain.

**DoD:**

- [ ] AC 11 by a genuinely concurrent integration test. A sequential loop passes here for the wrong
      reason and is not acceptable evidence.
- [ ] The capability migration is JOIN-guarded.
- [ ] The audit entry (AC 7) carries actor, order, code and reason.
- [ ] Sabotage: replace the row lock with a plain read, watch AC 11 fail; restore.
- [ ] Both catalogues; endpoint gate block run.
- [ ] Gate green; no AI trace.

**Risks / edge cases:** ⚠️ **AC 11's sabotage is a known trap.** If the release also happens to take
some other lock upstream, the race serialises and the sabotage passes for the wrong reason — that is
one of the five failures the contract §5 records. If the break does not fail the test, find the cause
before recording it as verified. AC 2's "assert the money, not the flag" means the test reads
`totalCents`, not `couponCode`.

---

### T50.7 — #280: handover record `effort:S` · deps: T50.4

**Goal / why:** for a private-appointment sale of a one-of-one piece, who physically received the
goods is a genuine chain-of-custody fact that today lives in an operator's memory.

**Personas:** 🔒 Security · 🌍 Privacy · 📊 Product · 🧪 QA

**Current state:** nothing. `assertBackdateWithinBound`
(`src/services/order/order-desk.service.ts:1695`) already bounds backdating for `effectiveAt`.

**Target state:** three facts on the order — `handedOverAt`, `handedOverTo`, `handedOverByUserId` —
classified as personal data, amendable through M37's change history.

**Affected files (likely):** `prisma/schema.prisma`, a migration,
`src/services/order/order-desk.service.ts`, `src/models/order/order.mappers.ts`,
`src/services/privacy/personal-data.ts`, `src/services/privacy/export-records.ts`,
`src/services/history/registry.ts`, `src/routes/admin/orders.routes.ts`.

**Acceptance Criteria:** the seven in the issue, verbatim, plus: 8. 🔒 **Given** a customer-facing order read, **then** `handedOverTo` is **absent** and
`handedOverAt` is present — D50.7. Asserted on the response body, both directions, because AC 6
requires the decision to be explicit and tested. 9. 🔒 **Given** the never-send list for external providers, **then** `handedOverTo` is on it. 10. **Given** a backdated handover, **then** it is bounded by `assertBackdateWithinBound` — the
existing rule, not a new one (AC 3). 11. **Given** a handover already recorded, **then** amending it writes an M37 change record and does
not silently overwrite (AC 4). 12. **Given** T50.4's ledger, **then** the handover is recorded as an effect run — the issue's DoD
asks for this if #285 lands first, and it does.

**DoD:**

- [ ] AC 5 verified by the privacy classification test that already walks the schema.
- [ ] The columns are on the standing registry checklist for new personal-data columns.
- [ ] Sabotage: add `handedOverTo` to the customer projection, watch AC 8 fail; restore.
- [ ] Model gate block run.
- [ ] Gate green; no AI trace.

**Risks / edge cases:** `handedOverTo` is a free-text name on a business record that must survive an
erasure of the **customer** — but if the recipient is themselves a data subject who asks, the column is
scrubbed. The classification states which disposition applies and why, rather than defaulting.

---

### T50.8 — #229: the tracker as a projection of the timeline `effort:M` · deps: T50.5a, T50.7

**Goal / why:** the customer sees a fiction maintained separately from the truth. One source: the
timeline. **Last**, so the projection carries everything the earlier tasks added.

**Personas:** 🔒 Security · 🌐 API · 🌍 i18n · 📊 Product · 🧪 QA

**Current state:** per D50.3 / F50.4 the four stages are already data. What is customer-facing and
wrong is `OrderDTO.events` (`src/models/order/order.mappers.ts:74`) — every `OrderEvent`, `message`
and all, returned by `GET /me/orders/`, `GET /me/orders/{id}` and `POST /orders/lookup`. M37's timeline
(`src/services/timeline/`) already reads `order_events` through an adapter and is admin-gated
(`/admin/timeline/{targetType}/{targetId}`).

**Target state:** `GET /me/orders/{id}/tracker`, a **fail-closed allow-list** projection of the same
timeline; the customer DTO loses `events`; the operator view keeps it.

**Affected files (likely):** `src/services/order/order-tracker.service.ts` (new),
`src/services/timeline/customer-projection.ts` (new — the allow-list, in one declared place),
`src/services/order/order-read.service.ts`, `src/models/order/order.mappers.ts`,
`src/models/order/order.types.ts`, `src/models/order/order.schemas.ts`,
`src/routes/order/order.routes.ts`, `src/i18n/messages/{en,fa}/order-tracker.ts` (**new files**, per
the registry protocol — a new domain file per milestone cannot conflict with M51), both `index.ts`,
`scripts/endpoint-inventory/bundle-map.ts` (new bundle **T30.130** + T30.21's `exclude`),
`test/unit/endpoint-bundles.test.ts` (the `131`–`134` skip entries),
`src/routes/admin/orders.routes.ts:95` and `docs/milestones/M6-checkout-orders.md` (stale prose).

**Sub-tasks:**

- [ ] The allow-list, in one file, with a doc comment saying that adding to it is a **disclosure
      decision**.
- [ ] The projection: filter, then render each entry's label from the catalogue in the customer's
      locale, single-brace dialect.
- [ ] The endpoint, gated exactly as the order read is.
- [ ] Remove `events` from the customer projection; keep it on the operator DTO.
- [ ] Bundle **T30.130** (F50.1). Add `131`–`134` to `SKIPPED_BY_BLOCK_ALLOCATION` as the unused
      tail, **written last** once the count is confirmed. Touch neither `RESERVED_BY_ANOTHER_LANE` nor
      the `126`–`129` entries — the coordinator retired those in `06f03ae3`.
- [ ] Add `/me/orders/{id}/tracker` to **T30.21**'s `exclude` and to the new bundle's `include`, on
      the **T30.92** precedent (`/me/orders/{id}/documents`, same route file, same lane, different
      scenario class). The close, reopen and release admin endpoints need **no** new bundle: they
      fall to T30.44's `admin-orders` area, which already owns `src/routes/admin/orders.routes.ts`
      and does not exclude them.
- [ ] Regenerate the inventory and the bundle map; never hand-merge either.
- [ ] Correct the stale four-stage prose.

**Acceptance Criteria:** the eight in the issue, verbatim, plus: 9. 🔒 **Given** an event kind that is **not** in the allow-list — including one **registered by the
test itself and never seen before** — **then** it does not surface. This is AC 2's fail-closed
proof and it is the test that must exist. 10. 🔒 **Given** an operator's free-text `OrderEvent.message`, **then** it never reaches the customer:
the projection renders **from the catalogue key**, never from the stored message. 11. **Given** the customer's order read, **then** `events` is **absent** — D50.3. A test proves no
caller depends on it. 12. **Given** the operator's order read, **then** `events` is still present, so the operator view is
unchanged. 13. **Given** an operator and a customer viewing the same order, **then** both views come from the
timeline and differ **only** by the filter (AC 8) — asserted by comparing the two. 14. 🔒 **Given** a caller who does not own the order, **then** the tracker is a **404**, byte-identical
to the 404 for an id that does not exist (AC 6) — no new visibility path, and no enumeration
oracle. 15. **Given** a guest order reached by number + email, **then** the tracker is reachable on the same
terms as the lookup, or explicitly is not — the decision is stated and tested either way. 16. **Given** an order with only a creation event, **then** the tracker renders rather than
empty-erroring (AC 5).

**DoD:**

- [ ] AC 2 by the novel-event-kind test; the allow-list must fail closed.
- [ ] Both catalogues in the **single-brace** placeholder dialect (contract §2 — !110's guard pins it);
      `message-catalog.test.ts` green.
- [ ] The old surface is deleted in this MR. Shipping both is the failure mode this issue exists to
      prevent.
- [ ] `gen:inventory` and `gen:bundles` regenerated and committed **with** the change.
- [ ] The bundle-id changes reported with old and new values.
- [ ] Sabotage: add an internal event kind to the allow-list, watch AC 9 fail; restore.
- [ ] Endpoint gate block run.
- [ ] Gate green; no AI trace.

**Risks / edge cases:** ⚠️ **This is a breaking response change** on two customer endpoints, and M49
is adding an OpenAPI breaking-change gate. M49 merges last and rebases onto whatever landed, so it
will absorb this — but the coordinator is told, because a gate authored after this lands would flag
it. The allow-list must be keyed on `(kind, type)` as the timeline registry is, not on the adapter's
`OrderEvent.type` string, or a state key added by an owner editing the workflow would surface by
accident.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-50.1 — A reconciliation command for `Order.refundedCents`.** T50.3 AC 9 asserts the invariant
  over a fixture set; a `npm run reconcile:refunds` that asserts it over the **live** database is what
  turns it from a test into an operational control. The same shape `paidCents` already implies
  ("a reconciliation command can prove the two agree", `prisma/schema.prisma`) and that nobody has
  written either. · M50-adjacent or a small ops milestone · S.
- **IDEA-50.2 — Sweep `PENDING` refund attempts.** T50.3 makes an indeterminate refund **visible**;
  nothing yet **resolves** one. A sweep that re-queries the gateway for a `PENDING` row older than
  N minutes and settles it to `SUCCEEDED`/`FAILED` would close the loop. Deliberately out of scope —
  #667 asks for the record, and querying a provider for a refund's state is a provider-interface
  change. · M51+ · M.
- **IDEA-50.3 — `Coupon.timesUsed` should probably go.** D50.2 keeps it, decremented and asserted
  consistent, because deleting a column on the public coupon schema is a breaking API change outside
  this milestone's remit. But it is a derived value stored as a counter — the exact shape the schema's
  own `paidCents` comment argues against. Worth retiring deliberately. · M51+ · S.
- **IDEA-50.4 — The effect ledger wants a retry.** T50.4 records that an effect `FAILED`; the operator
  still has no way to run just that leg again. The ledger is the precondition for it, and #285
  deliberately stops at observing. · M51+ · M.
- **IDEA-50.5 — A per-organisation close window.** F50.3 blocks it: `commerce` is instance-only. If
  the white-label direction genuinely needs per-tenant fulfilment rules, that is a decision about the
  `commerce` group as a whole, not a per-key exception. · white-label programme · M.
  **Cheaper since M62b T62.1 (#674):** every settings reader now resolves through the overlay, so
  this is a change to `setting-overrides.ts` alone. It survives as **IDEA-62b.1**.

## Risks & open questions

1. **D50.1 / F50.3 — resolved, and #674 has since shipped.** The justification did not hold; the
   coordinator confirmed it as their error. Built as specified, the words _the per-organisation
   override this was justified by does not exist yet_ went in the doc comment and the MR, and the
   gap was **#674 against M62**. The overlay was not built here — it was built by **M62b T62.1
   (2026-09-05)**, which moved every settings reader onto `resolveSettingValue`. The close window
   is still instance-wide, but now for one reason instead of two: `commerce` is a denied group.
   See the F50.3 addendum above.
2. **D50.2** — no `CouponRedemption` model. Better than the precedent and satisfies the DoD's "the
   records are the source of truth", but it is a reading of #284 rather than its literal words.
   Flagged for the owner's eye. **Does not block** — the build is the same either way if approved.
3. **D50.3 — approved.** Removing `events` is a breaking change to `GET /me/orders/`,
   `GET /me/orders/{id}` and `POST /orders/lookup`. It lands as **its own commit** so it stays
   separable if M49's gate later disagrees, and the MR names the two response shapes plainly — a gate
   existing is not a reason to stop announcing a break.
4. **F50.1 — closed.** The block allocation was wrong for all three lanes and the coordinator fixed
   it on `main` (`06f03ae3`). This lane takes **T30.130** and adds only its own `131`–`134` skips.
5. **F50.2 — resolved.** `db-snapshot.ts` is M42's, on that lane's branch only. This lane writes no
   second one: targeted row assertions stand in, and T50.2 adopts the helper last, gated on M42
   landing. If it does not land in time, T50.2 is reported not done rather than held for.
6. **Shared-file contention** — `queue-mocks.ts`, `worker.ts` and `queue-names.ts` (T50.5b) collide
   with M51, which registers two queues. `personal-data.ts`, `scoped-tables.ts`, `retention/policy.ts`
   and the leakage matrix collide with M51 throughout. Append inside our own block, never reformat.
7. **No new structural rule is added by this lane** that constrains other lanes' code, with one
   exception: **T50.1's migration-convention guard**, which refuses a blind `role_capabilities`
   insert. M51 registers no capability today, but if it does, its migration must use the JOIN form.
   **Announced under contract §2 the moment it lands.**
