# Wave 5 — M · Money (task breakdown)

> **Status:** ✅ **complete on `wave5/money`** (2026-09-17) — 19 tasks, 18 issues, 21 commits from
> `a14c06f7`. Gate **9 of 10**, 14 236 tests passing, 98 skipped; `spec:diff` red on the 32 intended
> breaking rows from W5.1, which carry the `breaking-change` label and their `docs/api-versioning.md`
> row. Not pushed — the MR body is ready at `docs/mr/wave5-money.md`. Every decision is in §9.

## 1. Recap

Settlement, refunds, wallet, tax, mandates, price bounds. **Eighteen issues**, verified open and
`status::ready` on 2026-09-17; the triage's table is a 2026-09-14 snapshot and the live query is the
population, which here agrees with it exactly.

This is the fifth wave document and the triage's fifth family by consequence. The numbering note from
wave 4 still applies: **the triage plans by family, this repository numbers wave documents by
EXECUTION order**, so the triage's "wave 4 = M+V" is this document plus a later one. Nothing is
missing; the two schemes count differently.

Money is the family where a defect is not a bug report but a figure somebody files. Three of the
eighteen change what an accountant would submit; two change what an operator is allowed to type onto
an order; one is the reason no membership in this product has ever renewed.

## 2. The census — what batches, and what does not

### 2.1 🔴 Every premise still holds, which is new

Wave-by-wave the recurring correction has been _an issue's premise goes stale; read the code before
the issue_. All eighteen were re-measured against `main` at `a14c06f7` and **every one is still
true** — the wrapper mismatch, the `autoRenew: true` filter, the seven unregistered keys, the missing
`?? 1`, the absent callers. Line numbers have moved and are cited as functions instead (#1084's rule);
nothing else has.

That is not luck. These issues were written by the M30 endpoint-QA programme against surfaces no
later wave touched, and they were written by somebody measuring rather than reading. It is worth
saying because the opposite has been true four waves running, and the correction section below is
about what the issues **left open**, not about what they got wrong.

### 2.2 The family that is real: four functions with no door

| issue | function                            | what it is the only way to do                   |
| ----- | ----------------------------------- | ----------------------------------------------- |
| #891  | `authoriseMandate`                  | store a card. Nothing in `src/` calls it        |
| #1043 | `listPublicPlans`                   | show a customer what memberships are for sale   |
| #980  | `convertForDisplay`                 | convert a price for display, documented         |
| #736  | (the caller `supportsRefund` needs) | know a gateway cannot refund before offering it |

#891 and #1043 cross-reference each other and name the shape themselves: _"Two halves of M48 exist as
services with no doors."_ #980 is the same thing from the other end — two contracts for one question,
and the one whose comments document the intent is the dead one, so a reader looking for the behaviour
finds the wrong answer first.

### 2.3 🔴 And the census does NOT generalise — measured, not assumed

The obvious next move is a registry: _an exported service function no route or worker reaches_. It was
built and run before this document was written.

```
exported service functions with no reference anywhere else in src/: 475
```

Four hundred and seventy-five. The population includes `toIsoDate`, `postcodeMatches`,
`isRelationType` — helpers exported for their own module's tests, for a type, or for a seam. Under
any structural predicate available, `authoriseMandate` is indistinguishable from `toIsoDate`: both
are exported, both are referenced only by tests. What separates them is that one is **the only way to
perform a product operation the milestone specified**, and that is a judgement about intent, not a
property of the syntax tree.

> **So wave 5 does not build that registry.** It fixes the four the issues name, and where a guard is
> possible it is made specific — #736's own AC 4 has the right shape: _the flag is proved by a
> caller, not by its own declaration_. A census over 475 candidates would produce an exemption list
> longer than the code it guards, which is the failure mode wave 4's §2 warned about in the other
> direction.

This is the wave's first honest subtraction, and it is recorded here so nobody re-derives it.

### 2.4 The family that is real and IS mechanical: a settings key with no writer

#1059 is seven keys whose readers resolve through `resolveSaleRules` and which are registered on **no
panel and in no legacy list**, so the resolver never carries them and every reader falls through to
its code default, permanently. Two of the seven bound money an operator may type onto an order.

The issue proposes the guard itself, and it is well-defined in a way §2.3's is not:

> every key a reader takes out of a `resolveSaleRules` bundle must be a registered field or a legacy
> key.

Measured while writing this: **71 declared field keys across 17 panels plus the legacy list.** A first
scan of the read side found 8 keys and 3 offenders, against the issue's 7 — because the reads use
**two idioms**, and the scan knew one:

```ts
const ttl = values[DRAFT_ORDER_TTL_HOURS_KEY]; // idiom A — a literal subscript
const positive = (key: string, fallback: number) => values[key]; // idiom B — a closure
positive(FREE_LINE_MAX_UNIT_CENTS_KEY, DEFAULT_FREE_LINE_MAX_UNIT_CENTS);
```

Idiom B hides the key from any scan that reads the subscript expression: `values[key]` resolves
nothing. **The guard must derive its population from the `*_KEY` constants a reader passes, not from
the shape of the lookup** — which is !280's finding in a new subsystem: _a registry cannot see the
idiom it recommends_. W5.8 carries that as an acceptance criterion rather than as a hope.

### 2.5 The third grouping: a number that disagrees with what it describes

Four issues, one sentence each, and they do not share code — they share a shape worth naming so the
repairs are argued the same way.

| issue | the number shown                          | what it should describe              |
| ----- | ----------------------------------------- | ------------------------------------ |
| #855  | wallet history `total`                    | the rows the same filter selected    |
| #943  | admin wallet `balanceMinor`               | the ledger, or a stated disagreement |
| #963  | `refundedMinor` in the tax & sales report | money that actually left             |
| #953  | `GET /admin/tax/resolve`'s rate           | what the engine will charge          |

In every one, the system **can** compute the right figure and the read path chose the cheaper one.
In three of the four the wrong figure is internally consistent — the list and the detail agree, the
cached period agrees with itself — so nothing downstream can notice. That is the property that makes
them money bugs rather than display bugs.

### 2.6 What is NOT a shared shape

Said plainly so the wave is not over-unified. #889 (a response schema written against the inner
object), #890 (one filter doing two jobs), #1020 (a missing `?? 1`), #883 (one status code), #896 (a
schema named for the wrong id), #904 (a reference nobody validates), #987 (an actor lost on the way
to a transition) and #967 (a quote not carried into the confirm) are eight separate defects. There is
no registry that answers them and looking for one would waste the wave.

## 3. What the issues left open, and the measurements that close it

Two issues are written as questions. Both are answered here, by reading the code, so the tasks below
start from a fact rather than a fork.

### 3.1 #854 — "does the panel let an operator write those keys per content type?"

**Yes.** `reserve_enabled` and `reserve_ttl_hours` are fields on `reservationSalePanel`
(`src/services/cart/reservation.sale-panel.ts`), and `updateSaleRules(typeKey, …)` writes panel
values **per content type**. So the first branch of #854's fork is the live one: _an operator can set
a toggle that silently does nothing, and the panel reads back exactly what they wrote._

**And the fix is smaller than the issue expected.** `reserveCart` calls `getReservationConfig()` with
no type key — three lines above a `buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, … })` that has the
key in hand. The value is already there and is not passed one function over.

### 3.2 #1059 — how large is the guard?

71 declared keys, 17 panels, and two read idioms (§2.4). Tractable, and the second idiom is the part
that decides whether the guard works or merely runs.

### 3.3 One thing to carry into W5.2 rather than discover in it

#1020 states it and it is the kind of sentence that gets skimmed: **fixing the insert site alone
converts a 500 into a silent bound bypass.** `Math.max(1, undefined)` is `NaN`; `NaN > n` is `false`,
so the discretionary-spend total bound never fires. It is not exploitable today only because the
request 500s before the insert. Repair one site and the 500 goes away while the bound stays dead —
for any shop whose total bound is lower than its unit bound, which `getFreeLineBounds` permits.

**Both sites, or neither.** The task's DoD says so and its test asserts the bound, not the status.

## 4. The shape of the wave

Six phases. Phases 1–4 need no decision and can start immediately. Phase 5 is the largest single
piece of work in the wave and needs §6.4 answered first. Phase 6 is three contract questions.

Three tasks change a published contract (#889, #953, #967) and at least two more may (#943, #1043),
so the wave will carry `breaking-change` and owes `docs/api-versioning.md` rows before the label —
with the same discipline as wave 4: the row is written, the break is argued, then the label.

**No migration is expected.** One is possible and is called out as a decision (§6.7, #890's check
constraint), and #891 may need none at all — `PaymentMandate` already exists with every column its
flow needs.

## 5. The plan

Nineteen tasks for eighteen issues. W5.8 carries no issue: it is the census #1059 asks for, and it
blocks the two tasks that would otherwise be written against an unmeasured population.

### Phase 1 — happy paths that answer 500, and the two one-liners

#### W5.1 — #889 two membership reads answer 500 on every success `effort:S` · deps: none

**Goal / why:** `GET /me/memberships/{id}` and `POST /me/memberships/{id}/auto-renew` answer 500 on
the happy path, for every account, since the routes were written. The write **commits and reports
failure**, so a customer who turns automatic renewal off is told it did not work.

**Personas:** 🔒 security · api · ux · customer

**Current state:** `readOwnSubscription` and `setAutoRenew`
(`src/services/membership/subscription.service.ts`) return `{ subscription: SubscriptionView }`. Both
routes declare `response: { 200: subscriptionResponseSchema }`, and that schema describes the
**unwrapped** subscription with seven required properties. fast-json-stringify finds none of them and
throws after the handler has run. `GET /me/memberships` works because
`subscriptionListResponseSchema` **has** the wrapper the service returns.

**Target state:** both answer 200 with the wrapped body, consistent with the list.

**Affected files:** `src/models/membership/plan.schemas.ts`, `src/routes/account/me-memberships.routes.ts`

**Sub-tasks:**

- [ ] A reproducing test first, asserting the 500 with the inversion in its failure message
- [ ] Wrap the two response schemas (`{ required: ["subscription"], properties: { subscription: … } }`)
- [ ] Invert the two scenarios to assert 200 and the body
- [ ] Sweep every route in the file for the same wrapper mismatch, and say what the sweep found

**AC:**

1. `GET /me/memberships/{id}` answers 200 and the body is `{ subscription: { id, planId, … } }`.
2. `POST /me/memberships/{id}/auto-renew` answers 200 and the body carries the **new** value.
3. The single read's body for a given subscription is byte-identical to that subscription's element
   in the list's body — asserted by comparing the two responses, not against a fixture.
4. `inGrace` and `graceEndsAt` are present on the single read (M48 T48.2b AC10 is unreachable today).
5. The 401 / 404 / 409 / 400 paths are unchanged, asserted.
6. A row-level assertion that the write took effect, so the repair cannot be "it stopped writing".

**DoD:**

- [ ] All ACs verified by tests · green gate · no AI trace
- [ ] `docs/api-versioning.md` row — the 200 body changes shape on two endpoints
- [ ] The wrapper sweep's result recorded in the commit, including "nothing else"

**Test notes:** `test/endpoint/account/memberships.test.ts` S2 and S7 already pin the 500.
**Risks:** wrapping is the smaller change and matches the sibling; unwrapping the services would
change three call sites and the list's shape. Choose wrapping unless the sweep says otherwise.

#### W5.2 — #1020 a free line with no quantity `effort:S` · deps: none

**Goal / why:** a valid request answers 500, and the same missing default sits in the
discretionary-spend bound. See §3.3 — repairing one site alone is worse than repairing neither.

**Personas:** 🔒 security · operator · api

**Current state:** `order-desk.service.ts` has `Math.max(1, input.quantity)` at the free-line insert
and `input.unitPriceCents * Math.max(1, input.quantity)` in the bound check. The two correct siblings
(`order-desk.service.ts` draft create, `order-edit.service.ts`) both carry `?? 1`.

**Target state:** `Math.max(1, input.quantity ?? 1)` at both, matching the siblings.

**AC:**

1. `POST /admin/orders/drafts/{id}/free-lines` without `quantity` answers 201 and stores quantity 1.
2. On a shop whose **total** bound is lower than its unit bound, a free line omitting `quantity`
   whose unit price exceeds the total bound is refused — the bound fires.
3. The same request with the override capability is accepted and recorded as an override.
4. AC 2 is asserted with the bounds set explicitly, never with the defaults, because the defaults
   make the unit bound subsume the total bound and the scenario would pass with the bug present.
5. An explicit `quantity` behaves exactly as before, asserted.

**DoD:**

- [ ] All ACs verified · green gate · no AI trace
- [ ] A sabotage that repairs only the insert site turns AC 2 red

**Test notes:** the skipped scenario in `test/endpoint/admin/order-desk-judgement.test.ts` inverts here.
**Risks:** AC 4 is the whole task. A test written against default bounds is green either way.

#### W5.3 — #883 the Stripe webhook can say it was never armed `effort:S` · deps: none

**Goal / why:** a deployment that never set `STRIPE_WEBHOOK_SECRET` is byte-identical to an attacker
posting garbage: both 400 `{"received":false}`. No order settles and nothing says why. The three
sibling webhook surfaces answer 503 `webhook_not_configured` for exactly this.

**Personas:** 🔒 security · ops · api

**Current state:** `postStripeWebhook` collapses three conditions into one 400 — no secret, no
signature header, non-string body.

**Target state:** a missing secret answers **503**; a signature that was checked and failed keeps its
400, which is Stripe's contract and is the half the route's comment is right about.

**AC:**

1. No secret → 503, body `{ received: false }`, and the route's `response` map declares 503.
2. A bad signature with a secret present → 400, unchanged.
3. A missing `stripe-signature` header with a secret present → 400 (the request is malformed, not the
   deployment).
4. A verified event → 200, unchanged, including the duplicate-claim path.
5. The three sibling webhook routes' behaviour is unchanged, asserted in the same test so the four
   surfaces are compared rather than described.

**DoD:** all ACs verified · green gate · `docs/api-versioning.md` row (a new status on a public route)

**Risks:** do not widen the 503 to cover a missing header — that is a client error and answering 503
would tell every scanner the endpoint is unconfigured.

#### W5.4 — #896 the card delete gets its own params schema `effort:S` · deps: none

**Goal / why:** `DELETE /me/payment-cards/{id}` validates a **mandate** id with
`subscriptionIdParamsSchema`. The two are identical today, so the endpoint is correct **by
coincidence**, and four sibling routes really do take a subscription id. The day somebody tightens
that schema for the four, this route's validation changes with it in a review about subscriptions.

**Target state:** a `mandateIdParamsSchema` beside it, pointed at by this route only.

**AC:**

1. The route declares `mandateIdParamsSchema`; no other route references it.
2. `spec:diff` reports **no** contract change — the schema is identical under a new name.
3. Tightening `subscriptionIdParamsSchema` (a sabotage: add a `pattern`) leaves the card delete's
   accepted inputs unchanged — which is the property, and it cannot be asserted by reading the names.

**DoD:** all ACs verified · green gate · a one-line comment saying why the two are separate

### Phase 2 — money recorded and not reported

#### W5.5 — #855 a wallet total counts the rows it describes `effort:S` · deps: none

**Goal / why:** the history filters its rows by the list contract's date range and counts its total
without the filter. `GET /me/wallets/{id}?createdFrom=2030-01-01` answers **0 entries, total 3**. Both
doors — the customer's and the operator's — have the same pair.

**Personas:** 🔒 security · customer · operator · api

**Current state:** `countWalletEntries(walletId)` has **no parameter for a filter**, so this is not a
call-site slip: the signature cannot express the right answer. `getWalletForCustomer` and
`getWalletDetailForAdmin` both pass `where` to the list and only the id to the count.

**Target state:** `total` is produced by the same `where` as the rows, on both reads.

**AC:**

1. A filtered page's `total` equals the number of rows that filter selects — asserted with a filter
   that selects **some** rows, not only with one that selects none.
2. An unfiltered page is unchanged.
3. The admin read answers the same way, asserted separately rather than assumed from shared code.
4. A page beyond the filtered total is empty and `total` still agrees — the pager property.
5. The narrowing is applied to the count by the SAME expression object the list receives, asserted by
   a test that changes the filter and watches both move.

**DoD:**

- [ ] All ACs verified · green gate
- [ ] 🔴 The rule the issue proposes, considered and answered in the commit: _for a paginated list,
      `total` must be produced by the same `where` as the rows._ Either a `_meta` guard exists at the
      repository level — a `count` beside a `findMany` whose `where` is not the same expression — or
      the commit says why it cannot be written and what was tried. `list-filter-contract.test.ts`
      watches the query going IN and can never see this.

**Risks:** AC 1 with an empty result set passes against the current code if `total` also happens to be
zero. Use a filter that keeps some rows.

#### W5.6 — #943 the admin wallet read surfaces drift `effort:M` · deps: §6.1 answered

**Goal / why:** T30.51 AC5 asks that balances be **recomputed from the ledger so a drifted counter is
surfaced rather than displayed**. Both admin reads display `Wallet.balanceMinor`. The repository
already has the check — on the **write** path — so the invariant is defended where it is established
and trusted where it is shown. A wallet that is only read (frozen, dormant, under investigation —
exactly the wallets someone opens during reconciliation) never runs the write path.

**Personas:** 🔒 security · operator · finance · performance

**AC:**

1. `GET /admin/wallets/{id}` on a wallet whose counter has been drifted behind the ledger's back
   reports the disagreement — the shape is §6.1's answer.
2. The list answers the same way. A discrepancy visible in one and not the other is worse than today.
3. A wallet with no drift is unchanged, byte for byte.
4. The customer-facing read's behaviour is stated explicitly — changed with a reason, or left alone
   with a reason.
5. The cost of the recompute on a list page is measured and recorded, not estimated.
6. The write path's `wallet.balance_drift` refusal is untouched, asserted.

**DoD:** all ACs verified · green gate · `docs/api-versioning.md` row if the response gains a field
**Risks:** recomputing on every list row is a per-row aggregate. §6.1 decides the shape; AC 5 decides
whether it ships as chosen.

#### W5.7 — #963 a claim refund is visible in the period it was issued `effort:M` · deps: §6.2 answered

**Goal / why:** a refund issued through a claim moves money, increments `Order.refundedCents`, and is
**invisible** in `tax.vat_by_period` and `commerce.sales_by_period` — in the row and in the totals, on
a forced fresh run. The VAT return an accountant files therefore **overstates the tax owed** by the
tax on every claim-driven refund in the period, and the CSV export carries the same figure.

**Personas:** 🔒 security · finance · compliance · operator

**Current state:** both aggregators gate the credit on `o.refundAt`, which the report repository
derives from an `OrderEvent` of type `refunded`. Exactly one thing writes that event — the order
workflow's `refund` transition. The claim path calls `refundOrderPayment` directly; there is **no**
`orderEvent.create` anywhere under `src/services/order/claim/`.

**AC:**

1. A claim taken to `finalised` against a settled order appears in the tax report's `refundedMinor`
   for the period it was issued, in the row and in the totals, with `refresh=hard`.
2. The same for `commerce.sales_by_period`, and for the CSV of either.
3. A refund through the order workflow's own transition is unchanged — asserted, because the repair
   must not move the date of the path that already worked.
4. Two refunds on one order in **different** periods land in their own periods, or the limitation is
   documented in the report's own `meta` (the aggregator documents a one-date limitation today).
5. 🔴 `Order.refundedCents > 0` with no attributable date is **never** silently zero: the report says
   so. A refund that cannot be dated is a row the accountant can see, not an absence.
6. A closed period's cached answer is invalidated or the test forces a fresh run and says which.

**DoD:**

- [ ] All ACs verified · green gate
- [ ] 🔒 The MR states the direction and size of the correction to a filed figure
- [ ] The fix is at ONE place — §6.2 decides which — and the other path is asserted unchanged

**Risks:** #665 was this defect one layer in, and its repair wrote the total and not the date. AC 3
and AC 5 exist so the second half cannot be missed the same way.

### Phase 3 — the levers that are not connected

#### W5.8 — the settings-key census `effort:M` · deps: none · **blocks W5.9 and W5.10**

**Goal / why:** a settings key is a contract between a reader and a writer, and this codebase has no
guard that the writer exists. Seven keys are read by `commerce-settings.ts` and registered nowhere,
so the resolver never carries them. The issue asks for the guard by name.

**Target state:** `test/endpoint/_meta/sale-rules-key-contract.test.ts` — every key a reader takes out
of a `resolveSaleRules` bundle is a registered panel field or a legacy key, with a declared exemption
and a reason for anything that is deliberately code-only.

**AC:**

1. The declared universe is derived from the tree — every `defineSalePanel` field key plus
   `LEGACY_SETTING_KEYS` — never listed in the test. (Measured today: **71** keys across 17 panels.)
2. The read universe is derived from the **`*_KEY` constants a reader passes**, not from the shape of
   the subscript. 🔴 Idiom B (`positive(SOME_KEY, DEFAULT)` closing over `values[key]`) is invisible
   to a scan that reads `values[…]`, and four of #1059's seven keys use it. A guard that sees three of
   seven is a guard that reports a clean tree.
3. A non-vacuity floor: the read population is at least the seven, by name.
4. A positive control: a key registered on a panel and read by `commerce-settings.ts` is NOT reported.
5. Adding a new reader for an unregistered key fails the test, naming the key and its reader.
6. Removing a key from its panel while a reader still takes it fails the test — both directions.

**DoD:**

- [ ] All ACs verified · green gate
- [ ] A sabotage per direction: an unregistered read, and a deregistered key
- [ ] The count of keys in each population recorded in the test's own message, with its MEMBERS

**Risks:** this is the task where !280's finding applies most directly — _a registry cannot see the
idiom it recommends_. AC 2 and AC 3 are the whole of it.

#### W5.9 — #1059 the seven bounds get a writer, or lose the claim `effort:M` · deps: W5.8, §6.3

**Goal / why:** seven keys are stuck at their code defaults for every instance, including white-label
ones. Two of them bound **money** an operator may type onto an order — €5,000 a line and €20,000 an
order, unchangeable. And `getOrderBackdateMaxDays`'s own comment says the control exists to be turned
off: _"an owner who wants it off sets the bound to ZERO"_ — care spent on a value nothing can supply.

**AC:** (shape depends on §6.3; both branches carry 3–6)

1. **If panelled:** each of the seven is a field on the panel that owns it, with its bounds and its
   type, and a write through `PUT /admin/sale-rules/{typeKey}` moves the reader's answer.
2. **If declared code-only:** each reader's doc comment says so, the key is in W5.8's exemption map
   with a reason, and the scenario front-matter claiming the value is tunable is corrected.
3. The backdate window is asserted end to end: set it, and `POST /admin/orders/{id}/handover` moves —
   which is the assertion T30.131 could not make and the reason this issue exists.
4. Zero is accepted for the backdate window and means "off", not "fall back to the default".
5. The two money bounds are asserted by a write that is refused at the new bound and accepted below it.
6. W5.8's census is green afterwards without an exemption for anything panelled.

**DoD:** all ACs verified · green gate · the scenario front-matter for the handover route corrected
**Risks:** partial panelling — three of seven — leaves a census that passes with four exemptions and a
product that is half-configurable. The task is all seven, one way or the other.

#### W5.10 — #854 the cart resolves its reservation rule for a type `effort:S` · deps: W5.8, §6.4

**Goal / why:** a per-type reservation rule never reaches the cart, and §3.1 establishes that an
operator **can** write one — so a toggle they set reads back exactly as written and does nothing.

**Current state:** `reserveCart` calls `getReservationConfig()` with no type key, three lines above a
`buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, … })` that already has one. `placeReservation` has a
`productEntryId` it could resolve one from.

**AC:**

1. `reserve_enabled: false` written on the type a cart's pieces belong to refuses the reserve.
2. `reserve_ttl_hours` written on that type decides the hold's expiry, asserted on the stored row.
3. The legacy global `Setting` row still applies to an instance that never opened the panel.
4. `placeReservation` answers the same way as `reserveCart` for the same piece — one behaviour, two
   doors, asserted rather than assumed.
5. 🔴 The premise is asserted first: the panel write **succeeds** and reads back, so a failing AC 1 is
   the cart ignoring the rule and not the panel refusing to store it.
6. §6.4's answer — which type key a cart resolves — is written in the file at the call site.

**DoD:** all ACs verified · green gate · a sabotage removing the type key turns AC 1 red

### Phase 4 — a write that accepts what nobody checks

#### W5.11 — #904 an unknown tax class on a shipping method is refused `effort:S` · deps: none

**Goal / why:** `POST` and `PATCH /admin/shipping/methods` accept any `taxClassKey`; the schema bounds
it to 80 characters and nothing checks that the class exists. At tax time the key is not found and the
shipping line is **silently taxed under a different class** — measured at 22% where 10% was configured,
and at **0%** on a shop whose default class names no rate entry. A mistyped key is indistinguishable
from an omitted one, and an omitted one is a documented choice.

**Personas:** 🔒 security · finance · compliance · operator

**Current state:** `createShippingMethod` / `updateShippingMethod` validate the rules list and the
method key and never look at `taxClassKey`. The precedent is one subsystem over: `createTaxRate`
resolves the key through `findTaxClassByKey` and throws. A ready predicate exists — `taxClassExists`.

**AC:**

1. A create or update naming an unknown `taxClassKey` is refused, naming the field.
2. An **omitted** `taxClassKey` keeps its documented meaning — fall back to the order's default.
3. A known key is accepted and the stored value is unchanged from today.
4. 🔴 The refusal is asserted against a shop that HAS tax classes, so "unknown" cannot be satisfied by
   a shop that has none.
5. Methods already stored with an unresolvable key: §6.5's answer, asserted.
6. `componentsFor` is unchanged — a pure computation must not throw on a key it cannot resolve, and
   the gap was always upstream. Any change there is argued separately.

**DoD:**

- [ ] All ACs verified · green gate
- [ ] 🔒 The MR states the compliance impact: VAT charged under a class the operator did not choose
- [ ] `docs/api-versioning.md` row — a body that was accepted is now refused

**Risks:** AC 6. The tempting fix is to make the resolver strict, which turns a misconfiguration into
a failed checkout.

#### W5.12 — #987 confirming an offline payment names its operator `effort:M` · deps: none

**Goal / why:** an admin confirming an offline payment settles money and drives the order to paid, and
the order's own event says the **system** did it. `AuditLog` has no row. In a dispute about whether a
payment was ever verified there is no name.

**Personas:** 🔒 security · operator · finance · compliance

**Current state:** `postConfirmTransaction` and `postRejectTransaction` call the service with no
actor, though `request.user.userId` is in scope; `confirmOfflinePayment` reaches `driveOrderToPaid`,
which transitions as `{ kind: "system" }`. The sibling `payment-link.controller.ts` — same folder —
audits its writes.

**AC:**

1. Confirming writes an `AuditLog` row naming the acting admin, the transaction and the order.
2. The order's event metadata records an **admin** actor, not `system`.
3. Rejecting does the same.
4. 🔴 The **webhook** path still transitions as `{ kind: "system" }`, asserted in the same test — it
   truthfully is the system, and a repair that made everything an admin would be worse.
5. A transition the workflow marks `allowAdmin: false` or gates behind a `requiredCapability` is
   **refused** through this endpoint for an operator who lacks it. This is the #930 bypass on its
   second path: a `system` actor skips `permitted()`'s checks entirely.
6. AC 5 is asserted with an operator who may confirm a transaction and may **not** make that
   transition — the two rights must be held by different actors, or the test proves nothing.

**DoD:**

- [ ] All ACs verified · green gate
- [ ] 🔒 The MR says plainly that this closes a capability bypass, and that #930 is the same shape on
      a different path and is **not** closed by this task

**Risks:** AC 6 is wave 2's finding — _a permission test can only distinguish permissions that some
actor distinguishes_. Build the actor out of real capabilities.

### Phase 5 — the doors that were never built

#### W5.13 — #890 a revoked card is forgotten everywhere `effort:S` · deps: none

**Goal / why:** revoking a card detaches it only from memberships whose `autoRenew` is already true.
One with auto-renewal **off** keeps `mandateId` pointing at a card the gateway will refuse, and the
customer can switch renewal back on against it — the only guard is "is `mandateId` non-null". Three
surfaces then hold three different beliefs about the same membership.

**Current state:** `stopRenewalsOn` filters `{ mandateId, autoRenew: true }`; the hard-decline branch
in `chargeMandate` carries the identical filter. `setAutoRenew` checks `!row.mandateId` and does not
select the mandate's `status`. The check constraint says the same non-null rule.

**AC:**

1. Revoking a card detaches it from **every** subscription naming it, whatever `autoRenew` says.
2. Switching auto-renewal on against a non-`ACTIVE` mandate is refused 409
   `membership.auto_renew_needs_card`.
3. The two are independent: each is asserted with the other repair sabotaged, because either alone
   closes the hole and a test that passes with both cannot tell which did.
4. The common path is unchanged — a card revoked while `autoRenew` is true still detaches cleanly.
5. `dueForRenewal`'s filter returns nothing for the repaired row, asserted against the real query.
6. The hard-decline branch's identical filter is fixed or its difference is argued in the file.

**DoD:** all ACs verified · green gate · §6.7 answered for the check constraint
**Risks:** AC 3 is the task. Two repairs with one observable is the shape wave 3 recorded.

#### W5.14 — #891 a customer-present flow that stores a card `effort:L` · deps: §6.4 answered

**Goal / why:** `authoriseMandate` has **no caller in `src/`**. Nothing in the product ever creates a
`PaymentMandate` or writes `Subscription.mandateId`. So `GET /me/payment-cards` is always `[]`,
`DELETE` is always 404, auto-renew is always 409, and `dueForRenewal` has never had a row: **the
renewal engine, the dunning schedule and all four outcome classes are reachable only from tests.**
Every membership this product sells is a one-off that ends on its end date.

**Personas:** 🔒 security · customer · finance · product

**Current state:** M48 T48.4a AC1 asks for a mandate authorised in the same customer-present flow as
the first purchase. `activate()` — the only path that creates a subscription — never mentions one.
T48.4c's DoD lists a replace flow; there is no route for a customer to add or replace a card.

**AC:**

1. A membership bought with a card ends with a `PaymentMandate` for that customer, asserted **from an
   HTTP request**, not from a service call.
2. `GET /me/payment-cards` then lists it, and `Subscription.mandateId` names it.
3. A customer-present route replaces a card, and the old provider-side token is revoked on success
   (T48.4a AC7).
4. A failed authorisation leaves no mandate and no half-linked subscription.
5. `dueForRenewal` picks the subscription up, and one renewal runs end to end through the real path.
6. The two scenarios in `test/endpoint/account/payment-cards.test.ts` that assert the empty surface as
   current behaviour are **inverted**, not deleted.
7. 🔒 No card data reaches this API — the provider's token is what is stored, asserted on the row.
8. The provider's `supportsMandates` is consulted before the flow is offered, as
   `providerSupportsMandates` already does.

**DoD:**

- [ ] All ACs verified · green gate · `docs/api-versioning.md` row for the new route
- [ ] 🔒 A security note: what is stored, what is not, and what a stolen session can do with it
- [ ] The renewal end-to-end of AC 5 runs in CI, not by hand

**Risks:** the largest task in the wave, and it touches settlement. It is sequenced after W5.13 so the
detach rules are already right when the first real mandate exists.

#### W5.15 — #1043 a public membership-plan list `effort:M` · deps: §6.4 answered

**Goal / why:** nothing offers membership plans to a customer. `listPublicPlans` filters to
`active: true, visibility: "PUBLIC"` **in the query rather than after it**, and its comment explains
why — an invite-only plan must be absent rather than filtered out downstream. It has no caller. T48.1a
AC6 is satisfied by a function nothing can reach, so the filtering has never run outside a test and a
regression in it could not be noticed.

**AC:**

1. A public route lists the plans a customer may buy.
2. An invite-only plan is **absent** from it and present on the operator's catalogue.
3. An inactive plan is absent from both.
4. The narrowing happens in the query — asserted by a test that would catch a post-filter, e.g. by
   counting rows the query returns rather than the response's length.
5. Organisation scoping matches `organization-scope-reads.test.ts`'s existing declaration for this
   function; that declaration is updated to name the route.
6. The route is anonymous-reachable or is not, and the choice is argued in the file.

**DoD:** all ACs verified · green gate · `docs/api-versioning.md` row for the new route
**Risks:** if §6.4 says "record as deferred" instead, the task is to **delete** `listPublicPlans` and
amend AC6 — a live function nobody calls is the thing the issue objects to, and leaving it while
recording the deferral keeps the defect.

#### W5.16 — #736 `supportsRefund`, proved by its caller `effort:M` · deps: none

**Goal / why:** `PaymentProvider.refund` is mandatory and ZarinPal cannot perform one. The adapter
throws a typed error and the claim is released — right at the moment of the attempt, and no help
before it. An operator sees the action, clicks it, watches it fail, and learns from the failure that
the shop's gateway has never been able to do this.

**🔴 Why the flag alone is the defect:** T62.4 found `supportsCurrency` declared on this port since
M29 and consulted by nothing — a control indistinguishable from a working one until a provider
answers `false`. This task exists to name the caller.

**AC:**

1. `supportsRefund` is DECLARED on the port, default `true`, never inferred from whether `refund`
   happens to be defined — the reason `supportsMandates` is not.
2. The order desk knows before the refund action is offered, through one read, as
   `providerSupportsMandates` already gives the membership surface.
3. A provider declaring `supportsRefund: false` still throws the typed error from `refund` — the flag
   is a courtesy to the caller, never the enforcement. An attempt is still refused and still recorded.
4. 🔴 A test BUILDS the order-desk path against a non-refunding provider and asserts the **answer**,
   rather than asserting the boolean is on the object.
5. A `_meta` check that every capability flag on this port has at least one consulting call site in
   `src/` — the specific guard §2.3 says is available where the general one is not.

**DoD:** all ACs verified · green gate · AC 5 reports `supportsCurrency`'s status honestly, whatever
it is

### Phase 6 — contracts that disagree with themselves

#### W5.17 — #953 the tax preview and the engine give one answer `effort:M` · deps: §6.6

**Goal / why:** T30.44 AC2 asks that `GET /admin/tax/resolve` return the same rate **and treatment**
the checkout engine would apply — _"the two must not be able to disagree"_. The rate cannot disagree:
both call `resolveTaxRate`. The treatment is absent, and for every zero-rated case the endpoint
reports a rate the engine will not charge. An Italian shop, a German business customer with a
confirmed VAT id: **the operator is told 19%, the invoice says 0%.**

It is not a wrong branch — the endpoint has no way to be right. Its querystring is
`additionalProperties: false` over five fields with no customer, no VAT id, no business flag and no
supply kind; and the response has nowhere to report a treatment even if it computed one.

**AC:** (shape depends on §6.6)

1. **If widened:** the preview accepts the inputs that decide treatment and returns it, and the four
   affected cases (intra-EU B2B with a confirmed id, export outside the EU, an in-date exemption
   certificate, a digital supply) each answer what the engine answers — asserted against the engine's
   own output, not against a literal.
2. **If narrowed:** the response says it is the rate **before** treatment, the summary says so, and
   AC2 is amended to what the schema can express.
3. Either way the plain domestic-consumer case is unchanged.
4. 🔴 The preview and the engine are compared by running BOTH in the test for the same inputs. A
   preview asserted against a fixture can drift from the engine and stay green — which is the defect.
5. An already-placed order's `taxBreakdown` is untouched by later rate edits, re-asserted (AC3 holds
   today and must keep holding).

**DoD:** all ACs verified · green gate · `docs/api-versioning.md` row · the scenario doc updated and
its skip removed

#### W5.18 — #980 one currency-conversion contract `effort:S` · deps: §6.8

**Goal / why:** two implementations answer the same question differently, and the one whose comments
document the behaviour has no production caller — so a reader looking for the intent finds the dead
one first. On the live path a price converted with a two-year-old rate is indistinguishable from one
converted this morning, and there is **no staleness threshold anywhere**.

**AC:**

1. §6.8's answer implemented: either the rate's `effectiveAt` reaches `ResolvedPrice` for a converted
   price (the value is already loaded into `PriceContext.rate.at` and dropped), or `convertForDisplay`
   gains a caller, or it is deleted.
2. There is exactly **one** documented answer to "what happens with no rate" afterwards.
3. `approximate: true` and `transactionCurrency` are unchanged — the buyer is not misled today and
   must not become so.
4. The effective-dating semantics assertion in `currencies-and-sale-rules.test.ts` still holds, or its
   message about a staleness bound is updated deliberately.
5. If a field is added, an operator can answer "how old is the rate behind this price" from a response.

**DoD:** all ACs verified · green gate · `docs/api-versioning.md` row if a field is added

#### W5.19 — #967 the bulk-translation confirm can fail `effort:S` · deps: §6.9

**Goal / why:** the estimate prices a selection at the provider's current rate; the start **recomputes
it** and freezes that. The quoted price is not part of the start body, and the body is
`additionalProperties: false`, so a price change between the quote and the click is invisible to both
sides. This instance has **no hard spend ceiling by design** — the controls are visibility ones — and
this is the single largest spend one click can cause.

**AC:**

1. §6.9's answer implemented: an optional `quotedCostMinor` (and/or `quotedUnits`) on the start body,
   compared against the recomputation, with a 409 naming **both** figures when they disagree.
2. Optional means optional: every existing caller keeps working, asserted.
3. The 202 body carries the recomputed figures labelled as the **charged** ones.
4. The run records whether the recomputation differed from anything the caller quoted.
5. A test moves the provider's price between the estimate and the start and asserts the 409 — the
   window is the whole defect and must be driven, not described.

**DoD:** all ACs verified · green gate · `docs/api-versioning.md` row (a new request property and a
new status)

## 6. Decisions the owner owns

Nine. Each names the options, what each costs, and what I would choose — the wave can start on phases
1, 4 and part of 5 without any of them.

### 6.1 🟡 #943 — recompute the wallet balance, or compare and report?

Recomputing on every list read is a per-row aggregate on a money surface. The criterion asks for drift
to be **surfaced**, not for the counter to be abolished, so returning the counter **alongside** a
recomputed figure (or a `drifted: true`) is the cheaper shape and satisfies the words. Against it: two
numbers on a screen is a support question.

### 6.2 🟡 #963 — which source dates a refund?

**Write an `OrderEvent` from the claim path**, or **stop deriving the date from `OrderEvent`** and take
it from `OrderRefundAttempt`, which carries `claimedAt` and its outcome. The second is the more
truthful source and would also fix the aggregator's documented "one date for several refunds"
limitation; it is the larger change and touches a report every accountant reads. The first is smaller
and leaves two writers for one fact.

### 6.3 🟡 #1059 — panel the seven, or declare them code-only?

Panelling all seven makes the product's own documentation true, including the backdate window whose
comment says an owner turns it off by setting zero. Declaring them code-only is honest and cheap and
means a white-label instance can never lower a €20,000 discretionary-spend bound. **Half is the one
answer that cannot be right**, and the task says so.

### 6.4 🟠 #891 · #1043 — build the missing doors, or record them as deferred?

This is one decision, not two, and it decides the size of the wave. Building them makes memberships a
renewing product and puts plans on a shelf — the revenue difference between "renews" and "does not
renew" is the whole point of M48. Deferring them means **deleting** `authoriseMandate`'s and
`listPublicPlans`'s claim to be the mechanism, so the next person does not find a specified function
and assume it works. Are memberships being sold yet?

### 6.5 🟡 #904 — what does an operator see for methods already stored with an unresolvable key?

Refuse the next write and say so; or a one-off report; or leave them and let the new validation catch
them on the next edit. The first is the smallest and leaves the existing bad rows charging the wrong
VAT until somebody edits them.

### 6.6 🟠 #953 — widen the tax preview, or narrow its claim?

Widening answers the question an operator actually opens it to ask, and costs a request contract that
must carry a customer or a business flag plus a VAT id plus a supply kind. Narrowing is honest, cheap,
and leaves operators with no way to preview the answer that matters. The issue's author would take
widening and says option 2 is acceptable — I agree, with the note that **AC2 as written is not
satisfiable by option 2** and must be amended rather than quietly reinterpreted.

### 6.7 ⚪ #890 — should the check constraint say what the code says?

`subscriptions_auto_renew_needs_mandate_check` encodes the non-null rule that is the defect's other
half. A constraint referencing the mandate's `status` is a cross-table check, which Postgres will not
express directly. Leave it, or replace it with a trigger, or drop it as misleading.

### 6.8 ⚪ #980 — which currency-conversion contract does the system mean?

Carry `effectiveAt` onto `ResolvedPrice` (small, and makes staleness reportable), give
`convertForDisplay` a caller, or delete it. Doing nothing keeps two documented answers to one question.

### 6.9 ⚪ #967 — should a confirm step be able to fail?

An optional quoted price is backwards-compatible and makes the confirm mean something. Against it:
nothing today sends it, so it is a contract addition with no client — which is true of most of this
API and is stated in `docs/api-versioning.md`'s preamble.

## 7. Risks and open questions

- 🔴 **W5.14 touches settlement.** It is the one task in the wave that can take money wrongly if it is
  wrong. It is sequenced last in its phase, after the detach rules are repaired, and its AC 4 and AC 7
  are the ones to review hardest.
- 🔴 **W5.7 changes a filed figure.** The MR must state the direction and the size of the correction;
  a silent improvement to a VAT number is not an improvement.
- 🟠 **W5.8 is the task most likely to ship a guard that runs and does not see.** Its AC 2 exists
  because the first scan written for this document saw three of seven.
- 🟠 **#930 is not in this wave** and is the same capability bypass as W5.12 on a different path
  (`PATCH /admin/orders/{id}/status`). W5.12's DoD says so explicitly so the wave is not read as
  closing it.
- 🟡 **Five tasks may change a published contract.** Rows before the label, as always.

## 8. What this wave does not do

- It does not build a "service with no door" registry. §2.3 measured why: 475 candidates, and the four
  that matter are not distinguishable by any structural property.
- It does not touch #930, #665's already-repaired half, or the spend-ceiling question — the absence of
  a hard ceiling is the owner's explicit call (T45.0a) and is not a defect to fix here.
- It does not re-price the issues. Priorities are as labelled.
- It does not renumber the triage. The two schemes count differently; §1 says which is which.

## 9. Decisions taken under the owner's delegation

### 9.1 W5.1 / #889 — wrap the schemas, and surface `autoRenew` while doing it

**Chosen: wrap the two response schemas**, not unwrap the two services. `GET /me/memberships`
already returned `{ subscriptions: [...] }` and was the only one of the three that worked; unwrapping
would have changed that route's shape too, to make two broken ones match a third that was right.
One membership read on its own should not be a different shape from the same membership read in a
list, and S1 asserts exactly that — by comparing the two live responses, not against a fixture.

**The sweep the AC demanded, and its result.** Every route in `me-memberships.routes.ts` was checked
against the shape its service returns. The list, `next-charge` and the card list were already
wrapped correctly; the two named in the issue were the only mismatches.
`DELETE /me/payment-cards/{id}` declares an open `{ type: "object" }`, which cannot mismatch because
it constrains nothing — a different gap, noted and not widened here.

**🔴 And the repair found the same harm one step quieter.** With the envelope in place the auto-renew
endpoint answered 200 with a body that could not say whether automatic renewal was on:
`SubscriptionView` did not carry `autoRenew` at all. An endpoint that exists to set one flag was
answering without it, so a customer still had no way to confirm what they had just done — which is
the same thing the 500 cost them. `autoRenew` is now on the view and on all three reads, additively.

**`mandateId` is deliberately NOT surfaced.** It points at a credential, and `GET /me/payment-cards`
is where a customer looks at their cards. A membership body naming a card id would be a wider
disclosure than the fix needs.

**Found by the repair's own test**, not by review: the AC said "the body carries the NEW value", and
the assertion came back `undefined`. An AC written as a property rather than as a status is what made
that visible.

### 9.2 W5.2 / #1020 — both sites, and where the bound half had to be asserted

**Both sites repaired, and each sabotage-verified in its own direction** — reverting the insert
brings the 500 back; reverting the bound check lets a line over the total bound through. The issue
was emphatic that one alone is worse than neither, and it is right: the 500 is what stops the bypass
being reachable today.

**🔴 The bound half could not be asserted from the endpoint, and the reason is another issue.**
`order_free_line_max_total_cents` is registered on no panel and in no legacy list (#1059), so **no
shop can set it** — which means no test can build the shop the defect needs: one whose total bound
sits below its unit bound. At the default values the unit bound subsumes the total bound, so an
endpoint test would pass with the defect present.

So it is asserted in a file of its own, supplying the bounds at the module seam
`order-desk.service.ts` reads them through. That is a mock, and the recorded hazard is _a mock
reaches only the export binding_ — checked: `getFreeLineBounds` lives in another module and there is
no same-module caller to go around it, so the export binding **is** the path. The file's header says
the mock should be replaced by the real lever once W5.9 gives the key a writer.

**The dependency was not in the plan and is recorded rather than worked around.** §5 ordered W5.2
into phase 1 as needing nothing; it needs W5.9 for one assertion, and it is better to say so than to
quietly assert the half that is easy.

**A third control was added beyond the issue's ask:** the same line UNDER the total bound is
accepted. Without it, a refusal caused by anything else about the body — the missing quantity, the
tax class, the reason — would satisfy the scenario. And the actor is a desk clerk built from real
capabilities, not a super-admin: a caller holding `order_discounts:manage` is SUPPOSED to get past
the bound, so a test using one reports "accepted" whether the bound fired or not.

### 9.3 W5.3 / #883 — 503 for the deployment, 400 for the request

**Chosen: exactly one of the three collapsed conditions moves.** A missing secret answers 503; a
signature that was checked and failed keeps Stripe's 400; **a missing signature header keeps its 400
too**, and that last one is the decision rather than the fix.

The 503 is a disclosure. It is a useful one aimed at an operator — _your deployment cannot settle an
order_ — and a harmful one aimed at anybody else, because it says whether this instance is armed. A
caller who omits the header is not an operator reading their own dashboard; they are anybody. So the
rule is: **503 when we could not have verified anything, 400 when we could and did not.**

**The claim is about a set, so it is asserted over the set.** The three sibling surfaces each pinned
their own 503 in their own file — correct, and structurally unable to notice a fourth drifting away
from them, which is what had happened. S5d drives all four unarmed in one scenario. The next machine
surface added is measured against the rule instead of described by it.

**Stripe's contract is not violated.** It documents 400 for a signature it cannot verify, and that
half is untouched; it treats any non-2xx as a failed delivery and retries, which is the right
behaviour for an endpoint that may be armed a minute from now.

### 9.4 W5.4 / #896 — and the first test that could not have caught it

A `mandateIdParamsSchema` beside the subscription one, identical in shape, pointed at by the card
delete alone. `spec:diff`: **no contract change**.

**🔴 The scenario had to be rewritten before it was worth anything.** Its first version asserted that
the two schema objects are structurally equal and are distinct objects — both true, both useful, and
together completely blind to the defect: with the route pointed back at `subscriptionIdParamsSchema`
the sabotage fired **nothing**, because the two schemas are identical and no request can tell which
one a route declares.

That is the issue's own argument turned on the test written for it. The property is structural — "a
review looking at subscriptions cannot see this route" — so the check must read the route source.
S13 now asserts the card delete names the mandate schema **and** that nothing else does, and both
directions are sabotage-verified.

**The general shape, worth carrying:** when a defect is _"these two things are the same by accident"_,
no behavioural test can see it, because behaving identically is the accident. Assert the structure or
do not claim it.

### 9.5 W5.5 / #855 — one function, not one parameter; and the rule that was measured and not written

**Chosen: delete the pair.** `listWalletEntriesPage(walletId, opts)` builds the `where` once and
spends it on the `findMany` and on the `count`. `countWalletEntries` and `listWalletEntries` were
**removed**, not given a filter argument. An optional parameter repairs the two call sites that exist
and leaves the defect available to the third: the next caller who omits it gets a total of the whole
ledger and no error. With the two single-purpose exports gone there is no way left to spell the wrong
thing.

The defect was never a call-site slip. `countWalletEntries(walletId)` had **no filter parameter at
all** — the signature could not express the filter, so both call sites were as correct as the
repository let them be, and both were wrong. `getWalletDetailForAdmin` carried it too, which is why
the operator's reconciliation view and the customer's audit trail were wrong in the same way.

#### The `_meta` rule the issue proposes, measured

The scenario doc suggested it and it is worth answering rather than quietly skipping: _a `count`
beside a `findMany` whose `where` is not the same expression_. Measured across `src/` — a page site
being a function body holding a rows call, a count call, and a `total`:

|                                                                                    |        |
| ---------------------------------------------------------------------------------- | ------ |
| page sites in `src/`                                                               | **94** |
| of those, one `where` local demonstrably reaching **both** calls                   | **74** |
| remainder (a different `where` by design, or an expression the check cannot parse) | 20     |

So the rule is writable — and it would police **the population that cannot fail**. Where both calls
sit in one body the shared local is right there in front of the author; that is the house pattern,
followed 74 times. **The wallet's defect was not at such a site.** Its two calls lived in two
exported repository functions with two signatures, in a different file from the service that paired
them. A rule scoped to a pair in one body sees nothing there, because there is no pair in one body.
To reach it, the rule would have to match a list helper to a count helper across a call boundary by
**name** — a heuristic, not a check, and one that would have had to guess that `countWalletEntries`
was the partner of `listWalletEntries` rather than a count with its own purpose.

**So no rule is added, and this is recorded as a subtraction rather than met with a green one.** The
same shape as §2.3's 475 candidates: a census whose finding is that the general statement cannot be
made. What replaced it is structural — after this task, `grep "^export async function count"` over
`src/repositories` and `src/services` returns **eleven** helpers and **none of them counts the rows
of a list**: they count references, badge totals, floor holders, consecutive failures. The pairing
idiom has exactly one spelling left in the codebase, which is a stronger guarantee than a rule that
watches for the other one.

#### Asserted on both doors, on purpose

S8 (customer) and the admin door's S2b assert the same property separately. The two reads now share
one function, and "they share code" is precisely the assumption that let one of them be wrong
unnoticed for as long as it was — the sharing that makes a repair reach both surfaces makes a
regression reach both too. Each also carries a boundary that keeps **exactly one of three** rows:
`total: 0` on an empty filter is satisfied by a count that broke outright, so the narrowing case is
the only one that can distinguish a filtered count from a dead one. Sabotage (restoring
`count({ where: { walletId } })`) turns all three red.

### 9.6 W5.6 / #943 — §6.1 answered by reading the code first: the recompute was never missing

**§6.1 asked: recompute the balance, or compare and report?** It framed the recompute as the
expensive option — "a per-row aggregate on a money surface" — and the comparison as the cheap one.
Reading the code dissolved the trade-off: **the recompute was already happening, on every read, on
both doors.** `getWalletSummary` calls `ledgerSettledSum`, and `settledMinor` has been on the wire
beside `balanceMinor` since M29. `listWalletsForCustomer` — which the admin list also uses — already
mapped every row of the page through it.

So the choice §6.1 posed did not exist. What was missing was not a number but a **claim about two
numbers**: they were published side by side and nothing said they were meant to be equal.

**Chosen: publish the comparison, keep the counter.** `drifted` and `driftMinor` join the wallet DTO;
`balanceMinor` is untouched. Replacing it with the recomputed figure was the other reading of AC5 and
it is the wrong one — the counter is the column the write path guards, and an operator reconciling a
wallet needs to see the wrong number in order to correct it. A read that silently substituted the
right one would hide the thing being reconciled.

**Where the comparison lives is the whole of the repair.** It is made in `summariseWallet`, where
both operands are, and not at each caller — so a surface added later cannot forget to make it. That
is W5.5's structural move applied to a second defect in the same file, and worth naming as a pattern:
_when two published values are only meaningful against each other, compute the relation where they
are computed, not where they are rendered._

**AC4 — the customer door answers the same way, and the reason is not kindness.** Both operands were
already on the customer's response, so any client could already compute the disagreement and none was
told it was one. Withholding a conclusion whose premises are both published is a client-side
reimplementation waiting to be written differently by each caller — the same shape as wave 4's _when
the STATUS is the signal, genericising the MESSAGE buys nothing_. What protects the customer is
`availableMinor`, which is settled − held and therefore never the counter: a counter that overstates
buys nothing. Whether a storefront renders the flag is the storefront's decision.

**Beyond the ACs: the flag does not wait for an operator.** A response field is only seen if somebody
opens that wallet, and the wallets drift happens to are the frozen, dormant and under-investigation
ones nobody opens — which is the issue's actual complaint, not the field. So a read that finds drift
logs it at `warn` with both figures and the delta, on whichever door the read came through. `warn`
and not `error`: the spendable figure is still right.

**AC6 had no test before this task.** `appendEntry`'s `wallet.balance_drift` 409 was the subsystem's
only defence and nothing exercised it. S4b now does, and asserts the ledger is unmoved — a read-side
report that had quietly relaxed the write-side refusal would have opened the hole it was written to
close.

#### AC5, measured rather than estimated

A 50-wallet page, 20 ledger entries each, local Postgres, median of nine runs after a warm-up:

| shape                                      |       median | statements per row |
| ------------------------------------------ | -----------: | ------------------ |
| counter only, no recompute                 |       7.7 ms | 0                  |
| recompute, re-reading each row by id       |      17.6 ms | 3                  |
| recompute, reusing the row already fetched | 17.8–22.0 ms | 2                  |

The recompute costs about **10 ms on a 50-row page**, and that is the price of the feature as it
already stood. The comparison this task adds is a subtraction on two numbers already in memory: no
query, no measurable time.

**The optimisation did not show up, and that is recorded rather than dressed up.** `summariseWallet`
takes the row the list already read instead of fetching it again, cutting the page from 3N+2
statements to 2N+2 — and the latency is unchanged, because the per-row statements run in parallel and
Postgres is not the bottleneck at this size. The saving is connection-pool pressure, which is an
argument, not a measurement. It was kept because a third of the statements on a money list were
re-reading rows already in hand, not because it made anything faster here.

#### 🔴 A stale generated spec answers a contract question with silence

`spec:diff` reported **nothing** about fourteen new response properties. The document it compares is
`docs/endpoints/openapi.json`, which is generated — and it had last been regenerated at W5.5, before
these fields existed. Not a wrong answer: an empty one, on the exact question being asked, and
indistinguishable from "additive and unremarkable". `docs/api-versioning.md` says so in its own last
paragraph. Regenerating first turned it into fourteen `response-property-added` lines and no breaks.

### 9.7 W5.7 / #963 — the attempts table, not a second `OrderEvent` writer

**§6.2 asked: write an `OrderEvent` from the claim path, or stop deriving the date from
`OrderEvent`?** Chosen: **stop deriving it from `OrderEvent`**, and read `OrderRefundAttempt`
instead. Five reasons, and the first is the one that settles it.

1. **The claim path is not missing a record.** Both refund paths — the order workflow's
   `pre.refund_payment` and the claim's `pre.refund_claim` — go through `refundOrderPayment`, which
   writes an `OrderRefundAttempt` **inside the same locked transaction** that increments
   `refundedCents`. The record already existed and was already complete; the report was reading the
   wrong one.
2. **An `OrderEvent` written by the claim path would be a second writer of one fact, outside the
   lock that makes it true.** The attempt row and the money are committed together and can never
   disagree. An event written next to them can, and nothing would catch it.
3. **One row per refund retires AC4's limitation instead of documenting it.** `OrderEvent` carries no
   amount, so even a per-event fix would still have had to attribute the whole running total to one
   date. Two refunds in two periods is now simply true, and `reconcile`'s comment saying the order
   source _cannot_ do that has been corrected rather than left to mislead the next reader.
4. **The set is already defined and already invariant.** D50.15 states
   `Σ SUCCEEDED + Σ held == refundedCents`, which is exactly `outcome != FAILED` — a released claim
   left `refundedCents` and leaves the report with it. The repair is built on an invariant the money
   path already holds rather than on a new one this task would have to defend.
5. **The shape already existed for the document source.** `ReportOrder.credits` gives one dated
   credit note per refund; the order source now supplies the same list one grade coarser, and
   `refundsOf` states the precedence in one place rather than at each aggregator.

**Against, and the mitigation:** it changes a figure accountants read. Which is why AC3 asserts the
workflow path's date is where it always was, and why the correction's direction and size are stated
below rather than left to be discovered.

#### The size and direction of the correction 🔒

|                               |                                                                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| who is affected               | any instance that has issued a refund through a **claim** — a return or a statutory withdrawal                                                      |
| what moved                    | `refundedMinor` in `tax.vat_by_period`, `commerce.sales_by_period` and `commerce.revenue_over_time`                                                 |
| direction                     | **upwards, always.** The old figure omitted claim refunds; it could never include one that did not happen                                           |
| consequence of the old figure | a VAT return filed from it **overstated the tax owed** by the tax on every claim-driven refund in the period                                        |
| a second correction           | an order refunded twice in two periods had BOTH amounts in the later period. The earlier period was understated in refunds and the later overstated |
| what did not move             | a refund issued through the order workflow's own transition, on its own date — AC3                                                                  |

The error was one-directional and silent: the report reconciled with itself the entire time, because
both the row and the total were computed from the same source. Nothing an operator could see
disagreed with anything else — the same property as #943's counter, on a different surface, in the
same wave.

#### 🔴 A third surface the issue did not name

`commerce.revenue_over_time` reads a **second** repository (`commerce-report.repository.ts`) with its
own copy of the `events: { where: { type: "refunded" }, take: 1 }` select and its own inline
aggregation. The issue named two reports; there were three, and the third was found by grepping for
the SELECT rather than by reading the issue. Repaired in the same commit from the same source — a
repair that had fixed the two named ones would have left a revenue chart disagreeing with the tax
report about every claim refund, which is worse than both being wrong the same way.

#### 🔴 And a defect in the sales report the change surfaced

`buildSalesReport` never looked at `credits` at all. On the **document** source it used the single
`refundAt`, which was the LAST credit note's date, and put the whole refunded total there — so two
credit notes in two periods both landed in the later one. The tax report had handled `credits`
correctly since M40; the sales report beside it had not, and the two were reconciled against each
other by a test that only ever ran the order source.

It surfaced because `refunds: []` on the document source turned the sales report's refunds to zero
and one existing scenario went red. **A shape change is a census of everyone who read the old
shape** — and the one that had been reading it wrongly is the one that fails.

#### AC5 — undated money is reported

`meta.undatedRefundedMinor` on all three reports: `refundedCents` minus the attempts that account for
it, clamped at zero. It is 0 for every order refunded since the attempts table existed, and non-zero
for one refunded before it or corrected by hand. It is deliberately **not** attributed to a period —
choosing one would be a second silent error — and deliberately not dropped, which is what the old
shape did to every claim refund. Three controls: a fully dated window reports 0, a released (FAILED)
claim is neither counted nor reported as undated, and the periodised figure stays 0 while the undated
one is not.

**No contract change.** `meta` is a free-form object in the OpenAPI, so `spec:diff` reports nothing.
The change is entirely in the figures.

### 9.8 W5.8 — the census, and the idiom that would have made it lie

`test/endpoint/_meta/sale-rules-key-contract.test.ts`. **A sale-rule key a reader takes out of a
resolved bundle is a key some writer can set** — a registered panel field, a legacy setting key, or a
declared exemption with a reason.

**Both populations are derived.** DECLARED is `saleFieldKeys()` ∪ `LEGACY_SETTING_KEYS`, imported
from the registry itself, so a panel that drops a field is visible here the same day. READ is scanned
from the tree.

#### 🔴 The measurement the plan got wrong

§5 recorded **71 keys across 17 panels**. Measured: **53 panel fields across 15 panels, plus 6 legacy
keys, 3 of which a panel also owns — 56 distinct.** The read side is **44 keys across 64 sites in 18
readers**. The test carries the members in its failure message and asserts floors rather than pins, so
a panel landing does not fail an unrelated build.

#### 🔴 The half a subscript scan cannot see

```ts
const ttl = values[RESERVE_TTL_HOURS_KEY];                        // A — visible
const positive = (key: string, fallback: number) => { … values[key] … };
maxUnitCents: positive(FREE_LINE_MAX_UNIT_CENTS_KEY, DEFAULT),    // B — invisible
```

Idiom B closes over the bundle inside a local helper, so the subscript names a **parameter** and the
key never appears beside a bracket. **Four of #1059's seven use it**, and so do three more keys that
are correctly registered. A scan that reads `values[…]` finds three of seven and reports a clean
tree — !280's _a registry cannot see the idiom it recommends_, met head on instead of discovered
afterwards.

So the read universe is built from the `*_KEY` **constants a reader passes**: a subscript where there
is one, and otherwise the argument to a local helper whose own body subscripts the bundle. The
idiom-B population is pinned by its **members**, and blinding that branch turns **three** of the six
scenarios red — the read floor, the idiom floor, and the contract itself.

#### `AWAITING_1059` is an equality, not an exemption

The seven are listed in their own map and the assertion is
`offenders === [...AWAITING_1059].sort()`. An exemption says _decided_; this says _found, and not yet
answered_. The equality gives both directions of AC6 from one line, plus a third the plan did not ask
for: **a key that gets repaired also fails**, because it is still listed. That is what stops the list
outliving its reason, and it is how W5.9 will know it is finished.

#### Two false positives the first version had

- **`rules.enabled`** — `ResolvedSaleRules` carries `enabled` and `source` beside `values`, and
  reading the bundle's own shape is not reading a rule key. Binding only `.values` fixes it. Reported
  as an unregistered key, it would have been "fixed" by adding `enabled` to a panel.
- **`values.get(…)`** — `commerce-settings.ts` also binds `values` from `resolveSettingValues`, which
  returns a **Map**. Scoping the scan to blocks that call `resolveSaleRules` separates them, and
  excluding property reads that are CALLS is the second guard: a rule value is data, never invoked.
  🔴 The first attempt used a negative lookahead instead and reported a key called `ge` — **a negative
  lookahead after a greedy class does not prevent the match, it shortens it** until the lookahead
  passes.

**Sabotage, one per direction:** an unregistered read added to a reader (red), a panel-only key
renamed out of its panel while its reader still takes it (red, in two scenarios), and the idiom-B
branch disabled (red, in three).

### 9.9 W5.9 / #1059 — §6.3 answered: all seven, panelled

**Chosen: panel all seven.** Three join the reservation panel
(`reserve_max_extension_hours`, `reserve_max_lifetime_hours`,
`reserve_expiry_notice_hours`); four go on a new `order_desk` panel
(`order_draft_ttl_hours`, `order_free_line_max_unit_cents`,
`order_free_line_max_total_cents`, `order_backdate_max_days`). **None is declared code-only**, and
the plan's own sentence is why — _half is the one answer that cannot be right_.

The decisive argument is not in the issue, it is in the readers. Every one of the seven is already
read through `resolveSaleRules(PRODUCT_TYPE_KEY)` and every reader already takes a `typeKey`. That is
the previous author saying these are per-shop selling rules; the only thing missing was somewhere to
write one. Declaring them code-only would have meant writing seven "not yours to set" reasons for
values whose own call sites say the opposite.

**The contrast that proves the rule is not vacuous:** `order_close_after_days` and
`legal_document_retention_years` are deliberately flat `Setting`s and belong nowhere near a panel — an
accounting boundary belongs to whoever keeps the books, and an order carries lines from any number of
content types, so a per-type window could not express what is being configured. None of the seven is
of that kind. They bound a single sale.

#### The `order_desk` panel is its own panel, not a wing of `fulfillment`

`fulfillment` chooses which lifecycle an order enters and is gated on `orders:manage`. The desk's
limits are what an operator taking a sale **by hand** may type into one, and the panel is gated on
`order_desk:manage` — so a shop can let somebody run the desk without letting them redraw the
workflow, and the role that runs the desk is the role that sets what it may type. The seeded
`fulfillment` role holds both, which is why `admin-sale-rules.test.ts`'s pinned panel list grew by
one; the reservation panel beside it stays hidden for that role, which is what keeps that assertion
about capabilities rather than about the group.

#### 🔴 The defaults are the readers' own, to the number

A panel default **wins** over a reader's fallback. Putting a key on a panel with a different figure
would have changed behaviour on every existing instance as a side effect of making the field
settable — a migration nobody wrote, arriving as a UI improvement. Asserted directly: for all seven,
the resolved value with no rule written equals the reader's exported `DEFAULT_*` constant.

#### 🔴 A field nothing can reach is not a writer

`openDraft` called `getOrderDeskConfig()` with **no type key**, so `order_draft_ttl_hours` would have
resolved to the panel default and no further: a rule written on the content type would have gone
nowhere. Every sibling reader on that surface already passes `PRODUCT_TYPE_KEY`. Panelling the key
and leaving that call bare would have been half the repair, and the half that is invisible — the
field would have appeared, accepted a value, and done nothing. Fixed with the panel, not after it.

#### Zero, and where it is a value

`order_backdate_max_days` and `reserve_expiry_notice_hours` declare `min: 0` because zero is how each
is **turned off** — which is what `getOrderBackdateMaxDays`'s own comment has always said and what
nothing could do until the field existed. The money bounds and the draft window declare `min: 1`,
because their readers floor at a positive number: a zero there would silently mean "the default", so
the field refuses it rather than lying about it. Both behaviours are asserted, including that the
refusal is a 422 naming the field rather than a silent flooring.

#### What the repair unblocked

- **`POST /admin/orders/{id}/handover` S7 is unskipped.** It was skipped against this issue with the
  measurement written into the scenario doc: _widening does not widen; closing does not close_. It now
  widens to 60 (45 days accepted, 61 refused **naming 60**) and closes to 0 (yesterday refused naming
  0, today still records). Both directions, because widening alone is satisfied by a repair that
  stopped bounding anything.
- **`order-desk-free-line-bounds.test.ts` drops its mock.** W5.2 had to supply the bounds at the
  module seam because no surface could set them. The fixture now writes the rule the way an operator
  does. That is not tidiness: **a mock proves the service honours a number it is HANDED, and #1059 is
  exactly the case where the number a shop types never arrived.**
- **W5.8's census is empty.** `AWAITING_1059` is now `[]`, and because the assertion is an equality
  rather than a subset, leaving a repaired key listed would have turned it red. That is how the census
  says the task is finished rather than the task saying it about itself.

#### 🔴 Still not proved, and now provable

The handover window and the desk's `effectiveAt` window are documented as the **same** rule. While 30
was the only number either could produce, their agreement was consistent with one shared constant and
with two private copies. A lever exists now — widen the shop's rule and check that both doors move —
and the scenario is **not written**, because it belongs to neither endpoint alone. Recorded in the
handover scenario doc as an open discriminator rather than quietly assumed.

### 9.10 W5.10 / #854 — which type key a cart resolves, and a third door

**Chosen: `PRODUCT_TYPE_KEY`**, the same key the `buildPriceContext` three lines below already had.
Both cart doors now pass it.

`placeReservation` could have resolved the entry's **own** content type — it holds a
`productEntryId` — and for a single piece that is the more precise answer. It is still the wrong one:

1. Every other commerce reader on this path resolves against `PRODUCT_TYPE_KEY` — the price context,
   shipping, the wallet, coupons, the order desk. A different choice here makes the reservation rule
   the one answer that disagrees about which shop it is in.
2. `reserveCart` holds a basket **all-or-nothing**, so it must choose ONE rule however many types its
   lines span. Per-entry resolution would have built AC4's exact defect — two doors answering
   differently for the same piece — into the repair.

Written at the call site, per AC6, with the argument rather than the conclusion.

#### 🔴 A third door the issue did not name

`checkout.service.ts` resolves `reserve_ttl_hours` for the holds it places during checkout, and it
called `getReservationConfig()` bare as well. Left alone, one shop with one rule written would hold a
piece for 48 hours through checkout and 2 hours through the reserve button. The same shape as W5.7's
third report, found the same way: grep the READER, not the issue.

#### The premise is asserted before the behaviour

Every case that writes a rule asserts the write landed — AC5, and it earns its place. A red "the cart
ignored the rule" and a red "the panel refused to store it" need different repairs, and without the
premise they are the same failure. §3.1 of this document establishes the panel CAN store it, which is
what made this issue worth a task at all: **a control that stores, reads back and does nothing is one
an operator has every reason to trust.**

#### The chain is asserted in order, not just at its ends

A type rule of 5 hours beside a legacy row of 2 answers **5**. With only one lever set, "the type rule
works" and "the legacy row works" are the same observation — the shape wave 3 recorded as _when the
wrong fix and the right fix produce the same output, measure something else_. And a shop that has
never written a rule still gets the legacy row, which is what keeps the repair additive.

**Sabotage:** removing the type key from both doors turns five of the seven scenarios red — the two
that stay green are the control (the rule ON still reserves) and the legacy-row case, which is
exactly right: neither of those can distinguish the two shapes, and that is why neither is the
assertion.

### 9.11 W5.11 / #904 — §6.5 answered: refuse the next write, and publish the verdict on the old rows

**Chosen: both halves, and neither of §6.5's stated options alone.**

- **New writes are refused.** `POST` and `PATCH /admin/shipping/methods` resolve `taxClassKey` and
  answer **422** naming the field, on the `createTaxRate` precedent one subsystem over. `null` and an
  omitted key are untouched: they are the documented fallback to the order's default, and validating
  them would turn a choice into an error.
- **Rows already stored with an unresolvable key are NOT migrated and unrelated edits are NOT
  blocked.** Every method surface carries `taxClassResolved` beside `taxClassKey`, so a method stored
  before the check reads as broken on the screen an operator already opens.

§6.5 offered three answers and each fails alone. **Refusing the next write on such a method** punishes
an operator for a row they may not have written and blocks them from fixing a typo in a title until
they have chosen a tax class they may know nothing about. **A one-off report** is a script nobody runs
twice. **Leaving them for the next edit to catch** is the defect restated: the shipping line goes on
being taxed under a class nobody chose, silently, until somebody happens to edit that method.

Publishing the verdict beside the key is the same structural move as §9.6's `drifted`: **the operands
are already on the wire, so publish the comparison rather than require a report.**

#### 🔒 What the break buys

VAT was charged, invoiced and **reported** under a class the operator did not choose — measured at
22% where 10% was configured, and at **0%** on a shop whose default class names no rate entry. A
mistyped key was indistinguishable from an omitted one, and an omitted one is a documented choice, so
nothing anywhere could tell them apart. The `docs/api-versioning.md` row carries the figures.

**BREAKING and invisible to the gate.** The request schema is unchanged — `{ type: ["string","null"],
maxLength: 80 }` — because what is refused is a **value**, not a shape. `spec:diff` reports only the
added response property. A body accepted yesterday is refused today, which is a break whatever the
schema says.

#### 🔴 AC6 — the resolver stays permissive, and that is the load-bearing decision

`componentsFor` still falls back rather than throwing. Making it strict is the tempting repair and it
is the wrong one: a misconfiguration would become a **failed checkout** for every customer of that
shop, which is worse than the wrong rate it replaces. The gap was always upstream and that is where
it closed. Pinned in `compute.test.ts` with three cases — an unknown class on the shipping line, an
unknown class on a product line, and the control that a class which DOES resolve is charged at its
own rate, because without it the first two are satisfied by an engine that ignores `taxClassKey`
entirely.

#### Two smaller findings

- **The shop under test had no tax classes at all.** The refusal scenario would have passed against a
  check that refuses _every_ key. AC4 asked for this and it was not rhetorical: `seedShipping` creates
  none, so the file now seeds `standard` and `reduced` and the scenario asserts the count is non-zero
  before it asserts anything else.
- **The message key had a placeholder nothing could fill.** `tax.class_not_found` interpolates
  `{key}`, and a field-level error map carries no params — the entry-write path's own refusal prints
  the placeholder literally to this day. A field-level message needs no key in it, so this refusal
  uses `shipping.tax_class_not_found`, which says what to do instead.

### 9.12 W5.12 / #987 — a fourth actor kind, and the two paths no issue named

**What the issue asked for, and why it was unimplementable as written.** #987's "Expected" section
says: _`confirmOfflinePayment` and `rejectOfflinePayment` take the acting admin, pass a
`{ kind: "admin", … }` actor through to `transitionOrder`._ Reading the seed first changed the
answer, as it has in every task this wave. `settle_payment` is seeded **`allowAdmin: false`**, with
a comment saying why: _"an admin does not declare an order paid by hand, and a customer certainly
does not."_ An `admin` actor on this path is refused for **everybody**, and the offline payment desk
stops working. The only way to make the issue's literal prescription run is to flip that flag — and
that re-opens by hand the door #930 shut on `PATCH /admin/orders/{id}/status`, which is the wider of
the two holes.

**The decision: a fourth `TransitionActor` kind, `operator`.** The two things a transition row
declares are not one question in two hats:

| row field            | the question it answers                           | `system` | `operator` | `admin` |
| -------------------- | ------------------------------------------------- | -------- | ---------- | ------- |
| `allowAdmin`         | may this party **hand-pick** this move?           | skipped  | skipped    | ✅      |
| `requiredCapability` | what **authority** does making this move require? | skipped  | ✅         | ✅      |

`operator` is _an automatic move a named person caused_. The person confirmed a **receipt**; the
destination came off the graph from `resolvePaidTargetState` and no field of the request reaches it.
So `allowAdmin` does not apply — nothing was hand-picked — and `requiredCapability` does, because
there is somebody to put it to. `settle_payment` keeps `allowAdmin: false`, unchanged.

The alternative considered and rejected was an optional `onBehalfOf` on the existing `system`
variant. It fails for the reason the defect exists: an optional field on the permissive branch is
forgotten silently, and forgetting it restores the bypass. A distinct kind makes every construction
site state its answer and makes the `switch` exhaustiveness check find the consumers.

**🔴 The census, and the two paths no issue named.** `driveOrderToPaid` has four callers. The issue
named one and #930 had closed another. The remaining two were found by listing them:

| path                             | actor before            | after       | named by   |
| -------------------------------- | ----------------------- | ----------- | ---------- |
| gateway/Stripe webhook           | `system`                | `system` ✅ | —          |
| offline receipt confirm + reject | `system`                | `operator`  | #987       |
| payment recorded at the desk     | `system`                | `operator`  | **nobody** |
| bulk `orders:advance`            | `system` by **default** | `admin`     | **nobody** |

The bulk one is the widest and the only one where no actor was written at all: `advanceOrderStatus`
carried `opts.actor ?? { kind: "system", reason: "admin" }`, and `orders.bulk.ts` passed nothing. Its
id **and** its target state both come from the request, so an operator holding `orders:manage` could
tick a row in a grid and drive `settle_payment` — the stock commit, the coupon count and the
customer's receipt — on an order nobody had paid for. The single-order route beside it has refused
exactly that since #930. The default is gone; `actor` is a required parameter of
`advanceOrderStatus` and of `refundOrder`.

`admin` and not `operator` for the bulk path, deliberately: a bulk advance **picks its destination
off the workflow's own list of states**, which is precisely the act `allowAdmin` answers.

**The `BulkActionContext` argument that had to be answered rather than overridden.** `types.ts`
carried a comment saying the capability set deliberately does not travel on the context, because
_"the runner has already answered the capability question and passing it again invites a second,
looser answer"_ — and `labels.bulk.ts` argues the same. That holds for the runner's own question
(`def.capability`, may this actor run this action) and does not reach the workflow's, which is
per-transition and not known until the target state is read off the request. The rule is now the
sharper one: an action must never **re-answer** the runner's question with this set, and must pass
it on where a delegate asks a different one.

**🔴 The ordering problem the repair created, and the pre-flight that answers it.** Both
operator-driven callers record the payment **first** and drive the order **second**. With a system
actor nothing could refuse, so the order never mattered. With a real actor a 403 lands inside
`transitionOrder`, leaving a `CONFIRMED` receipt against an unpaid order — and the idempotent
`if (current.status === "CONFIRMED") return current` branch means the retry returns early and never
reaches the drive. **The order would have been stranded by the fix.** So `assertMayDriveOrderToPaid`
asks the question before anything is written, sharing `permitted()` with the real check so the two
cannot drift apart. The desk path asks it only when `amountCents === owed` — a deposit drives
nothing and is asked nothing. `test/integration/settlement-actor.test.ts` asserts the atomicity, not
just the status code, and removing the pre-flight reddens it with `expected 'CONFIRMED' to be
'CLAIMED'`.

**The control that makes the test file mean anything.** A repair that made every settlement an
operator would pass every attribution assertion and be worse than the defect. So the webhook settles
an identical order in the same scenario and is asserted to still be `system`, with no `adminUserId`.

**And the refusal had to have something to refuse.** `settle_payment` carries no
`requiredCapability` in the default workflow, so a capability scenario written against the seeded
graph alone is wave 2's gate with an empty refusal set — it passes against a `permitted()` that
never refuses. The workflow is data, a shop can gate the settling move, and the scenario builds that
shop: `requiredCapability: "order_desk:manage"` written onto the transition row (and the write
asserted), then the pair — the operator who lacks it refused, the operator who holds it settling.

**The registry.** `test/endpoint/_meta/transition-actor-sites.test.ts` pins all **eleven** sites that
construct a `system` or an `operator` actor, keyed `<file>::<function>`, each with a sentence: a
`system` row answers _why is no person present?_ and an `operator` row answers _what stops the
request choosing the destination?_ — the question that keeps the new kind from becoming the next
`system`. Fail-closed in both directions: a new construction with no row fails, and a row whose
construction was deleted fails.

🔴 Its first draft used `const SITE = /…/g` with `RegExp.test`, which advances `lastIndex` across
calls — so the file-level pre-filter and the per-block match alternated against a moving cursor. It
reported three sites under names no function has and missed one it had already matched. **A shared
global regex used with `.test` is a state machine pretending to be a predicate.**

**What this does not close.** `#930`'s own path was already closed (the issue is `closed` /
`status::done`); the wave plan's DoD line saying otherwise is stale. The `operator` kind is safe
only while its three construction sites take their destination from the workflow, and nothing in the
type system says so — the registry is prose, not a proof.

### 9.13 W5.13 / #890 — §6.7 answered: keep the constraint, and put the third surface in the function

**Both repairs, and a third the issue only implied.** #890 names two — drop the `autoRenew: true`
filter from the detach, and make `setAutoRenew` require an **ACTIVE** mandate — and says both are
worth doing: _"The first stops the stale pointer existing; the second stops it mattering."_ That is
right, and each is asserted by a scenario that fails when only that one is removed. The isolating
move is the fixture: the scenario for the second repair writes the mandate's status **directly** and
leaves the pointer in place, because going through the revoke door would null the pointer and the
scenario would then pass on the strength of the first repair.

`chargeMandate`'s hard-decline branch carried the identical filter and the identical consequence.
The issue names it in the root cause and stops there, because its own reproduction goes through
revoke. It goes through `stopRenewalsOn` now — one function, so the two cannot drift.

**The third surface.** The issue's framing is _three surfaces, three different beliefs about the same
membership_: the toggle accepted it, `next-charge` answered all-null, and `dueForRenewal` claimed the
row and then failed on `membership.mandate_not_chargeable`. The two named repairs make the third
surface agree **by construction** — with no production path leaving a stale pointer, the sweep never
meets one. That is agreement by coincidence of two other repairs, and the wave has been finding
exactly that shape. `attemptRenewal` now skips a subscription whose mandate is not ACTIVE.

Placed in `attemptRenewal` and **not** in `sweepRenewals`' `WHERE`, for the reason the function's own
sixty-line-later comment already gives about the due-check: _"A redelivered job carries a
subscription id, not a decision."_ The query is not the only door. And it **warns** rather than
skipping silently — a row in that state is a bug upstream, and a sweep that quietly passed over it
every run would be the same silence the issue is about.

**§6.7 answered: keep `subscriptions_auto_renew_needs_mandate_check`.** The three options were leave
it, replace it with a trigger, or drop it as misleading.

It is not misleading: it says exactly what it enforces, and what it enforces — _a subscription
claiming to renew itself with nothing at all behind it_ — is still worth refusing at the database
after both repairs. Dropping it loses a real guarantee to fix a sentence nobody misread.

A trigger would express the stronger rule, and the cost is where it gets decided. `payment_mandates`
is another table, so a `CHECK` cannot reach it; a trigger would have to fire on that table too, and
then either **cascade a business decision from inside a trigger** (detaching subscriptions) or
**refuse a customer's card deletion because a membership points at it** — which is a product answer
nobody would choose. Both put money logic in a place the rest of this codebase argues repeatedly it
should not live.

So the constraint stays as the **floor** and the code carries the rule, and the scenario doc for
`POST /me/memberships/{id}/auto-renew` says so, in those words, where the next reader of the
constraint will be.

**What the two 409s deliberately share.** `setAutoRenew` answers the same
`membership.auto_renew_needs_card` for "no card at all" and "a card that cannot be charged" — S4 and
S5 are byte-identical. From the customer's side that is one fact, and naming which of the two it is
gives them nothing to do differently. (Contrast wave 4's finding on the OTP refusal: there the
status was already identical and the message was the whole leak. Here the answer is the same
because the required action is the same.)

### 9.14 W5.14 / #891 — §6.4 answered: build the doors, and the half the issue did not name

**The decision.** §6.4 asked whether to build the missing doors or to record them as deferred, and
said it decides the size of the wave. **Build them.** Deferring means _deleting_ `authoriseMandate`'s
and `listPublicPlans`'s claim to be the mechanism — throwing away working, tested code that
satisfies a specified milestone, to be rebuilt later — and it leaves M48 marked done with its
central capability unreachable. The revenue difference between "renews" and "does not renew" is the
whole point of M48, and nothing about building it can take money wrongly: the failure today is
entirely in the direction of **not** charging.

**🔴 The half the issue does not name, and it changes the design.** #891's fix list starts "Call
`authoriseMandate` from the customer-present membership purchase." Doing exactly that would have
produced **a stored card that can never be charged.**

A gateway records the customer's agreement to be charged off-session **on the authorisation
itself** — Stripe's `setup_future_usage` — and `chargeOffSession` claims its exemption under that
record. `createPaymentIntent` never sent it. So taking the payment method off a completed one-off
intent yields a token that is real, appears on the account screen as a saved card, and answers
`authentication_required` on **every renewal for ever**. The customer would see a card they believe
is keeping their membership alive, and the membership would lapse.

That is why the consent is a flag on `POST /checkout/{orderId}/pay`, decided **before** the gateway
is called, and it is also the legal shape: storing an instrument to charge later is a thing a person
agrees to, and a renewing product in the basket is not that agreement.

**Two consents, deliberately not one.** The purchase's flag stores the card. It does **not** arm
renewal — `autoRenew` stays off, and `POST /me/memberships/{id}/auto-renew` is where the second
consent is given, which since #890 requires exactly the ACTIVE mandate the first created. A
settlement that armed renewal by itself is precisely what this surface's own comments call the cause
of chargebacks.

**Where the authorisation happens, and why it is a POST-effect.** `effect.activate_subscription` runs
**inside** the settlement transaction — it must, or a membership could stand for a payment that
rolled back. Authorising a mandate is a gateway round trip: putting it there would hold a row lock
open across the internet, and it is unrollbackable anyway. So `post.authorise_mandate` runs after the
commit. Its worst case is a subscription with `mandateId: null` on an order that definitely reached a
paid state — which is AC 4's "no half-linked subscription", and is an ordinary complete state: a
membership nobody stored a card for. There is no third thing for a failure to leave behind.

**The gateway is the record of consent, not us.** The post-effect asks _every_ membership settlement
and stores something only where the gateway says the authorisation carries the agreement. The
alternative — a column on the order, checked at the far end — would be our record of a fact the
gateway is the actual record of, and the two could disagree. `authoriseMandate` therefore answers
`null` rather than throwing: on the settlement path "this purchase stored no card" is the ordinary
case, and making it an exception would mean every caller catching a typed error to express nothing
to do. The replace flow, where the customer _asked_, turns the same null into its own 400.

**The replace flow.** `POST /me/payment-cards/setup` opens a **SetupIntent** and
`POST /me/payment-cards` finishes it. A SetupIntent and not a nominal charge-and-refund: that is a
real fee on both legs and a line on a statement somebody has to ring the bank about. New card
first, old card second, and that order is the design — the reverse leaves a customer whose new card
was declined with **no card at all** and the old one already gone at the gateway. `replaces` is
explicit rather than "revoke everything else", because the list has always been plural.

**🔴 A break that was very nearly shipped.** `POST /checkout/{orderId}/pay` took **no body**.
Declaring `body: { type: "object" }` on it makes an absent body a `400 REQUEST_VALIDATION` — so
adding an _optional_ flag would have broken every existing client. Found by the scenario that posts
no body, written because the route never had one. The schema is `["object", "null"]`.

**🔴 And a sabotage that found a hole in this task's own tests.** Every mandate test in the repo
drives a **fake** provider — the only honest way to produce a hard decline on demand. The
consequence is that the fake's behaviour stands in for the real adapter's. Deleting

```ts
if (method.setupFutureUsage === null) return null;
```

from `stripe.provider.ts` left **thirty** tests green, including every scenario about not storing a
card nobody asked for. That one line is the entire real-gateway guard. `test/unit/
stripe-mandate-provider.test.ts` exercises the adapter directly against a mocked `lib/stripe`, and
the deletion reddens it now.

**What this makes reachable.** `dueForRenewal` filters on `mandateId: { not: null }` and had never
had a row outside a test, so the renewal engine, the dunning schedule and all four outcome classes
were unreachable from the product. AC 5 drives the whole chain in CI: purchase → stored card →
customer arms renewal → the sweep charges it.

### 9.15 W5.15 / #1043 — §6.4's second half, and an assertion that could not fail

**The decision is §6.4's, already taken in §9.14: build.** The same reasoning applies exactly —
deferring means _deleting_ `listPublicPlans`, throwing away a correct decision (the narrowing in the
query rather than after it) to be made again from scratch by whoever next needs the list. The issue
names that as the real cost, and it is right.

**🔴 The projection was the operator's, and nothing could see that.** `listPublicPlans` returned
`PlanView` — the admin shape — carrying `entitlements` (the shop's internal permission vocabulary),
`customerGroupId` (its segmentation), `categoryId`, `active` and `visibility`. While the function had
no caller this was invisible; pointing a route at it would have published all of it. The repair is
not "filter in the controller": the function whose job is to serve the public returns a
`PublicPlanView`, so the next person to wire a route **cannot** publish the other one. The response
schema declares the same set as a second lock, because `fast-json-stringify` drops what is not
declared — a field added to the service's view later cannot become public by appearing in a body.

**No price, and that is the contract decision.** A plan carries `productEntryId` and not an amount.
A price belongs to the entry, resolved against a currency, a customer group and the shop's tax
behaviour, and `/catalog` answers that with the whole context. Answering it again here would be two
answers to one question — the defect shape this wave has found five times. A plan with
`productEntryId: null` is listed and cannot be bought; it exists to be granted, and the null says so
rather than the filter hiding it.

**AC 6 answered: anonymous.** No `authenticateOptional` hook, unlike `/catalog`. The response is
identical for every caller _by construction_ — the service takes an organisation and nothing else —
so a token would be parsed on every request and never read. That is also what lets the route carry
`Cache-Control: public`: a response that quietly starts varying by viewer under that header is a
cache-poisoning bug that looks like a performance improvement. The equality and the header are
asserted in **one** scenario so they cannot drift apart, and the route file says that if per-group
visibility ever arrives the hook, a `Vary` and the header change together.

**🔴 The assertion that could not fail, and how it was caught.** AC 4 asks for a test that would
catch a post-filter. The first one counted

```ts
prisma.membershipPlan.count({ where: { organizationId, active: true, visibility: "PUBLIC" } });
```

and compared it to the response's length. That is **the predicate written out a second time**, not
an observation of the call: replacing the service's `where` with a `.filter()` after the query left
all eight scenarios green, including that one. Of course it did — the two computed the same number
from the same rows by different routes.

What the function's own comment claims is that an unlisted plan "is never carried into a response
somebody could learn its name from" — a claim about the boundary between the database and this
process. So the boundary is where it is measured: S2b spies on `prisma.membershipPlan.findMany` and
asserts what the query **handed back**. The post-filter reddens it.

This is [[measurement-cross-check]] again, and the third time this wave: **a re-derived predicate is
not a measurement of the thing that ran it.**

**🔴 And a registry caught W5.14 from this task.** Running the full `_meta` suite here — which
W5.14's own verification did not — the caller-pinned exemption for `plansOnOrder` fired: W5.14 added
`payment.service.ts` as a third caller of a read whose exemption _is a claim about its callers_. The
reason was re-argued (it holds, and more strongly: that caller has already run `assertMayActOnOrder`,
uses the answer as a boolean, and a wrong organisation would make it store **no** card rather than
one it should not) and the pin updated, in W5.14's own commit. **A task's verification must include
the `_meta` suite whenever it adds a call site**, and W5.14's did not.

### 9.16 W5.16 / #736 — the flag arrives with its caller, and a rule so the third one cannot arrive without

**Why the issue is not a one-line commit, in its own words.** T62.4 found `supportsCurrency`
declared on `PaymentProvider` since M29 and consulted by **nothing anywhere in `src/`** — a control
indistinguishable from a working one right up until a provider answers `false`. It then deliberately
did _not_ add `supportsRefund`, because adding a second unread flag in the milestone that diagnosed
the first would be committing the defect while writing it up.

So: the flag, `providerSupportsRefund`, the order desk reading it, and **a `_meta` rule that makes
the next unread flag a failing test** rather than a finding somebody has to make again.

**The default is `true`, and that asymmetry is the decision.** Every other flag on this port means
"absent = no". `refund` is **mandatory** on the port, so every provider that ever existed could do
it; a default of `false` would have turned every existing gateway's refund off — a far worse failure
than the one being closed. The port says so where the flag is declared, because the next capability
added will be tempted to copy the wrong neighbour.

**What the boolean answers, and the three facts it collapses.** `refundSupported` says whether the
gateway that took _this_ payment can reverse it — not whether this order may be refunded, which also
depends on the payment having settled and not already been reversed. Those are the `refunded`
transition's guards, they answer with a reason, and folding them together would hand the desk a
boolean that says no for three causes with no way to tell an operator which.

`false` covers no gateway at all, an unregistered gateway, and one declaring it cannot refund. They
collapse on purpose: all three mean _do not offer this_, and whoever needs them apart is fixing the
shop rather than reading an order. A scenario pins the unregistered case separately, because
"we could not find the gateway" taking the same branch as "the gateway can do it" is a one-character
mistake — `!provider` returning `true` — and it would silently offer the action on every order whose
gateway was retired.

**AC 4, and why the assertion is on the response.** `expect(provider.supportsRefund).toBe(false)`
passes against a flag nothing consults, which is exactly the state being repaired. The scenarios
build the desk's own read — `getOrderForAdmin`, the one read — and assert the **answer**, with a
Stripe control beside it so "false" cannot be a field that is always false.

**The registry, and the half a naive version would miss.** `provider-capability-flags.test.ts` scans
`PaymentProvider` for `supports*` members and requires each to be read **outside the providers
directory** — an adapter writing `supportsRefund: false` is the thing being declared, and counting it
would make every flag self-justifying, which is precisely the state `supportsCurrency` was in.

🔴 Two of the four flags are read only inside a `providerSupports*` helper, which is the shape this
codebase wants. But **a helper nobody calls leaves the flag exactly as unread** — `supportsCurrency`'s
failure one level further out, and invisible to the rule as first written. So the file also requires
every such helper to be called from outside its own module. Sabotaging the desk's read reddens both
halves, which is how that was found.

### 9.17 W5.17 / #953 — the preview runs the engine, and the engine says where it resolved the rate

**The decision was option 1, widened — with one half of the issue's own proposal refused.**

The issue offers the inputs as _"a customer id, or a business flag plus a VAT id, plus a supply
kind"_. `userId`, `supplyKind` and `typeKey` are implemented; the business-flag-plus-VAT-id half is
**not**, and refusing it is the decision worth recording.

A treatment turns on whether a VAT id is _confirmed_ — format-valid **and** checked against a
registry (`isConfirmedVatId` refuses `source: "format"` and anything `unverified`). A query string
carries a string; it cannot carry a confirmation. Accepting one would mean either a metered live
registry call from a preview GET — an unauthenticated-in-effect cost lever on a read endpoint — or
inventing a confirmation this endpoint has no standing to invent, which reproduces **this very
defect** one step along: a preview asserting a treatment checkout would not apply. A stored customer
already carries its confirmation and its provenance, so `userId` answers the question honestly and
the hypothetical buyer answers it dishonestly.

**Calling the engine, not agreeing with it.** AC2 asks that the two _"must not be able to disagree"_.
The old handler called `resolveTaxRate` — one link, address → zone → rate — while the engine's
answer is `resolveTaxContext`, which also reads the buyer's profile, the place-of-supply rules and
any exemption certificate. Sharing a link is not sharing an answer, and the previous scenario suite
asserted the link and called it agreement. The handler now calls `resolveTaxContext`. The agreement
scenario compares five shapes — domestic, intra-union consumer, confirmed-id B2B, export, digital —
against the engine's own object rather than against a second statement of the rules.

**🔴 The finding no acceptance criterion named: WHERE the rate is resolved.** A zero-rated sale out
of a tax-**inclusive** price still has a rate to unwind, and it is the rate baked into the price —
the seller's, not the destination's. `resolveTaxContext` already branched on
`treatment.zeroRated !== null && behavior === "INCLUSIVE"`. A preview resolving at `place.address`
would have been wrong by the whole amount for every export and every reverse charge — the exact
class of case the endpoint exists to explain, and the class the issue was filed about.

The repair was to **publish the operand rather than copy the predicate**: `TaxContext.ratesAddress`
is set in the one expression that already decided it, and the preview resolves the rate's metadata
there. Two copies of that condition would have been two things to keep in step, and the second copy
would live in a controller nobody thinks of as tax logic. Same shape as `refundSupported` in §9.16
and `drifted` in wave 5's wallet work: publish the comparison where both operands are.

The scenario that guards it needed a **fixture change to be able to fail**. With the seller's own
country falling through to the default zone, resolving at the origin and resolving at the place of
supply produce the same number, and an export scenario passes either way. The shop now has an `it`
zone at 22% and a catch-all at 10%, so the two answers are different rows.

**`behavior` is reported because an empty list has two readings.** Under `tax_behavior: NONE` the
engine resolves no rates at all, so the components are empty however many rates are configured —
indistinguishable from "no rate is configured for this destination", which is a different answer
with a different fix. Naming the switch separates them.

**`buyer` is the snapshot's own projection, and so are `treatment` and `place`.** `TaxSnapshot` is
the frozen explanation already written to `Order.taxSnapshot`, so a preview and the invoice it
predicts describe themselves in the same shape — and its `buyer` is masked at the source, which is
why a VAT id cannot reach this response through an oversight in a controller. A scenario asserts the
id is nowhere in the body rather than asserting the mask, because the mask is what would be edited.

**🔴 A registry blind spot, found by writing a doc comment.** Adding prose to
`taxResolveResponseSchema` deleted its own exemption in `list-pagination-contract.test.ts`. The
cause: that rule scans TypeScript source for depth-0 `:` separators, **a comment is source**, and one
sentence containing a colon — "resolved at the place of supply: a digital supply is taxed where the
customer is" — was read as a property separator that then swallowed the property after it. So a
response could hide from a fail-closed rule behind a sentence about itself. `simulateUploadResponseSchema`
was already hidden that way and is now visible, exempt on its merits, and pinned by name.

The tempting second fix — make the matcher count only a property's **own** `type: "array"` — was
**rejected**. It would have dropped every enveloped collection (`{ job: { results: [...] } }`) out of
the corpus and made nine thoughtful exemptions "stale". A rule that asks about fewer things is not a
more precise rule; it is a smaller one.

### 9.18 W5.18 / #980 — one contract, the date it dropped, and the six sites no issue named

**Both halves of §6.8, because they are one decision seen twice.**

The issue offers them as alternatives — carry `effectiveAt` onto `ResolvedPrice`, _or_ give
`convertForDisplay` a caller / delete it. They are the same decision: which contract does the system
mean? Answering it means naming the survivor **and** finishing it.

**`convertForDisplay` was deleted, not given a caller.** Its contract returns `null` when no rate
exists; the live path returns the real amount in the base currency marked `source: "base"`. Both are
honest and they are not the same answer. The live one is better on three counts: `null` obliges every
caller to invent a fallback and there is exactly one sensible fallback, so the contract asks each
caller to rediscover it; a bare `Money` cannot carry `compareAtMinor`, the campaign or the display
mode, all of which travel with a price; and giving the dead one a caller would have made **two live**
contracts, which is strictly worse than today. What its docblock documented — "a missing rate must
never become a zero or a guess" — is kept in `convertOrKeep`, where it now applies.

Its five scenarios moved onto the live path rather than going with it. Effective-dating, the
minor-unit difference and the unknown-currency refusal are properties of the **shop**; deleting the
tests along with the function is how a repair quietly loses coverage.

**🔴 `ResolvedPrice.rateUsedAt` already existed. Every DTO dropped it.** The issue reads as though the
field needs adding; the resolver has set it since M29 and `toPublicPrice` / `toCardPrice` simply did
not pass it on. So the defect was one line further out than the issue's diagnosis, and reading the
code first is what found it. Ten public reads now carry it. AC5 — "an operator can answer _how old is
the rate behind this price_ from a response" — is asserted at `GET /catalog/products?currency=USD`,
not at the resolver, because the resolver was never the part that was wrong.

**No staleness bound was added, and the issue's premise about them is not quite right.** Nothing
refuses an old rate, deliberately: refusing to show a price is worse than showing an old conversion
of one, which makes reporting the age the only mitigation compatible with the decision. But "no
staleness threshold anywhere" is false — `ops-alerts.service.ts` raises
`commerce.exchange_rate.stale` with an age in days and `rates/refresh.service.ts` has its own cutoff.
The bound alerts; it does not gate. Worth correcting because a future reader would otherwise add the
gate the system deliberately does not want.

**🔴 The census: the issue reported two implementations; there are eight.** Every site reading
`findLatestExchangeRate` is now pinned in `test/endpoint/_meta/exchange-rate-readers.test.ts`, keyed
`<file>::<function>`, each row saying what it does with the observation — because the defect was
never "these two disagree", it was "nobody was counting". Five publish the date or the rate ROW
(`spend-conversion` as `asOf`, the notification report as `fxAsOf`, the wallet transfer as
`rateUsedAt`, `cost-entry` as `costRateId` — stronger than a date, and it refuses rather than guesses
— and now the catalogue price), two are the staleness monitors themselves.

**The eighth is `shipping.service.ts::buildConverter`, and it still drops it.** The same defect, in a
surface no issue named. Filed rather than fixed in the same breath: the repair changes the quote
engine's return shape and its DTO, which is a second piece of work with its own scenarios, and a
finding one is right not to fix still has to be **filed** or "recorded" means recorded on a branch
that stops being read. Its row also records a second thing found while reading it — `approximate:
true` is returned by BOTH the converted and the could-not-convert branch, so the flag cannot tell
them apart.

**🔴 And a hole in machinery three registries share.** `functionBlocks` could not see a **nested**
`function` declaration: its top-level alternatives are anchored at column zero, so
`notification.reports.ts`'s `async function convert` — declared inside the row builder — belonged to
no block, and the first version of this rule counted seven sites where there are eight. Same shape as
§9.17's comment-hidden schema, one layer down: the rule reported a number, the number looked
plausible, and only checking it against a hand census caught it. Widening the splitter left the two
other registries that use it unchanged, which is the evidence that it was a blind spot and not a
boundary.

### 9.20 The two the full gate caught, and why neither task's own tests could

Both surfaced only on the wave's final `npm run gate` — the two conformance rules that read the
WHOLE registered app rather than one endpoint, and so cannot be reached by running a task's own file.

**🔴 `/membership` was an unreserved top-level segment (W5.15, #1043).** The public plan shelf is the
first PUBLIC route this codebase added under a prefix `RESERVED_KEYS` did not already hold, and
`short-links.test.ts` compares that list against every segment the app actually registers. A short
link on the key `membership` would have taken the pricing page off the air — the page a shopper
reaches immediately before paying — and nothing about the route, its tests or its scenario doc would
have hinted where to look. The rule found it four tasks later, which is exactly the interval the
**new-model-registry** lesson is about: the obligations a new surface owes are not visible from the
surface.

**The two quoted figures were unbounded (W5.19, #967).** `minimum: 0` and no maximum, caught by the
input-bounds ratchet. Bounded at `2147483647` on a principle rather than a guess about prices: the
column is a Postgres `INTEGER`, so a larger figure could not be recorded even if it agreed — anything
inside the range is compared, anything outside was never a real quote.

**The method note.** Wave 4's finding was that a task's verification must include the `_meta` suite
whenever it adds a call site; this wave adds the other half. `_meta` reads the source tree, and
`_conformance` reads the **built application** — its registered routes, its assembled schemas — so a
task that adds a ROUTE owes the conformance sweep too, and neither is reachable by running the file
the task wrote.

### 9.19 W5.19 / #967 — a confirm step that can refuse, and the absence that is a fact

**Both halves of §6.9, and the second one is not the cheap extra it looks like.**

The quoted figures (`quotedCostMinor`, `quotedUnits`) go on the start body, optional, compared
against the start's own recomputation, with a **409** naming both numbers. §6.9's argument against —
"nothing today sends it, so it is a contract addition with no client" — is true and is the reason the
fields are optional rather than the reason not to add them. A required quote would break every
current caller to protect them from a window none of them can detect; an optional one means a caller
that wants a confirm step that means something gets one, today, with no coordination.

**Two figures, because a cost alone collapses two causes.** The PRICE moved (an admin edited the
provider, or a white-label instance was re-provisioned) or the SELECTION moved (something else
translated an entry first, so there is less to buy). Different causes, different fixes, and a single
cost comparison cannot say which happened. The refusal names which key moved. Same shape as §9.16's
`refundSupported` argument about the three facts a boolean collapses.

**Any disagreement refuses, not only an increase — and that was a real choice.** A cheaper run is
not a harm to the budget, and refusing one looks pedantic. But the confirm step is not a budget
control; it is the claim that what starts is what was agreed. A figure that dropped means the
selection changed under the operator, which is exactly as surprising as a price rise and needs the
same re-estimate. One rule with no asymmetry to explain, and the 409 carries both numbers so an
operator can see which way it went. Exact equality, no tolerance: a tolerance is a second policy with
no defensible value, and both figures are integer arithmetic over the same inputs.

**🔴 AC4 would have been vacuous read literally.** "The run records whether the recomputation differed
from anything the caller quoted" — but a disagreement refuses, so a persisted run can only ever
record agreement, and a `differed: false` column would be a constant. What the run records instead is
the quote itself, nullable: a number means this run was confirmed against a figure **and matched
it**; `null` means it was started with nothing to check. That distinction is the audit question the
row could not answer before, and it is the one that survives the refusal. The migration deliberately
backfills nothing — inventing a quote nobody gave would make the unconfirmed runs indistinguishable
from the confirmed ones, which is the state being repaired.

**AC3 by labelling, not by a second field.** "The 202 carries the recomputed figures labelled as the
charged ones" — they are already in `estimate`. A sibling `charged` object holding the same numbers
would be a second place for one fact, the thing this wave has refused four times now. The label went
on the schema property and the route description: these are the figures frozen and charged against,
equal to the quote whenever one was sent precisely because a disagreement refuses.

**409 rather than 400**, because the body was valid when it was written; what changed is the world it
described. The route's other three refusals are 400s about the request itself, and a fourth 400 would
make the operator's next move unguessable among four different ones.
