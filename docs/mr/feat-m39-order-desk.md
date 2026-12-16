## Summary

M39 asked for an order desk: an operator builds an order for someone on the phone, and it comes out
**identical field by field** to the same order placed through the storefront. **All 25 tasks are
here**, plus a money defect the work uncovered and the owner approved fixing.

The claim the milestone stands on is a merge gate, not a paragraph:
`test/integration/order-parity.test.ts` compares **every column on `Order` by default** between an
operator-built order and a storefront one, and fails until a legitimate difference is named with its
reason.

**42 commits, 107 files, +16,437/−817.** Feature commits and regenerated artefacts are kept apart on
purpose — see _For the coordinator_.

## What lands

| Task       |                                           | Task         |                                          |
| ---------- | ----------------------------------------- | ------------ | ---------------------------------------- |
| **T39.0a** | Pricing authority — decision only (D39.1) | **T39.2a**   | Free-form lines, mandatory tax class     |
| **T39.1a** | The shared composition pipeline           | **T39.2b**   | Bounds, reason and reporting for them    |
| **T39.1b** | The draft order: state, holds, expiry     | **T39.3a**   | Adjustment and override, kept distinct   |
| **T39.1c** | Line management, whole-order recompute    | **T39.3b**   | Allocation, rounding, tax recalculation  |
| **T39.1d** | Operator lookups                          | **T39.3c**   | Capability, reasons, separated reporting |
| **T39.1e** | Customer selection and creation           | **T39.4a**   | The operator hold list                   |
| **T39.1f** | Address, courier, slot, coupons           | **T39.4b**   | Extend and release, bounded              |
| **T39.1g** | Finalisation, **and the parity gate**     | **T39.4c**   | Hold → draft, atomically                 |
| **T39.1h** | Provenance, backdating, suppression       | **T39.4d**   | Expiry-approaching notices               |
| **T39.1i** | The edit lock and the price lock          | **T39.5a–d** | Payment links, manual payment, deposits  |
| **T39.1j** | Editing an order after finalisation       |              |                                          |

**34 new endpoints.**

---

## The five things worth reviewing carefully

### 1. `createOrderFromCart` is no longer the pricing rules

It was a four-hundred-line function that _was_ them. A second creation path written beside it would
diverge — not immediately, but at the third change to tax or shipping that only one path receives.
`services/order/order-composition.ts` now holds them once and both paths are callers. It **writes
nothing**, asserted against a row-count snapshot over every table in the schema, which is what lets
the desk compose the same order twice with no side effect in between.

The evidence that it was a refactor is the pre-existing suite passing **unmodified**: zero existing
test files changed in that commit.

### 2. The parity gate is built the way round that keeps working

Every column compared **by default**; a legitimate difference must be named in
`PERMITTED_DIFFERENCES` with its reason. A money column added to the schema next year is compared the
day it lands. The two frozen snapshots are **in** that comparison, not excused from it — their `at`
stamps are stripped recursively and everything else has to match. A second test holds the permitted
list to its word: every name must still be a real column, and none may be money.

It earned its keep three times during the milestone, catching `version`, `priceLocked` and `locale`
the moment they existed and refusing to pass until each was decided. `locale` turned out **not** to
be a permitted difference — it is the language the order was placed in, recorded the same way on both
paths — which is exactly the conversation the harness exists to force.

Verified against broken code: dropping the desk's rules snapshot fails it with `[ 'rulesSnapshot' ]`;
charging no shipping fails it with `[ 'shippingCents' ]`. **By column name.**

### 3. Two locks, and only one of them stops a colleague

Quark carried ONE `lock` flag doing both jobs, so an operator freezing a price also blocked a
colleague. They are different questions and get different columns.

`Order.version` is claimed by a **guarded conditional update**, not a read followed by a decision.
Two operators who both read version 3 will both pass a read-then-compare check and both write — only
one can win `UPDATE … WHERE version = 3`. **The first version of this was the naive one and the
concurrency test caught it.** That test then turned out not to discriminate either: a single pair of
requests serialises often enough that removing the atomic claim still passed. It now runs eight
rounds, because what makes a race test a guard is repetition.

`Order.priceLocked` keeps quoted line prices through a recomputation while tax, shipping and totals
still recompute against them — it freezes the prices, not the arithmetic — and protects what was
quoted, not what has not been quoted yet.

### 4. The hold transfer is an UPDATE, and the test is the deliverable

Releasing and re-acquiring is the only composition of the operations that existed before. It passes a
test that runs the conversion and _then_ tries to buy the piece. It is wrong: for the length of a
transaction the unit is back to `in_stock` and a concurrent buyer takes the piece the operator was
holding for somebody on the phone.

The test overlaps six concurrent purchase attempts with the conversion, ten rounds, and asserts every
attempt fails **and that the surviving hold is the original row**. The naive implementation fails it
by hold id.

### 5. No edit ever moves money implicitly

Editing a settled financial record is where an order desk becomes an accounting liability. What is
owed and what is refundable are both **derived**; there is no column either could be written to, so
an implicit refund is not something a future path could do by accident.

The edit policy is derived from the state's **flags**, never its key — proved by inventing a state in
a test (`awaiting_collection`) and watching the policy answer correctly for a key no code has seen,
then flipping one flag. Replacing the flags with key comparisons fails it immediately.

---

## The money defect this found: #550

**Approved by the owner before landing, with these figures.** A golden master of ten real order
shapes was captured and committed _before anything was touched_, and it proved the bug on its own:

|                                         | before                 |
| --------------------------------------- | ---------------------- |
| courier, no method class                | total=101500 tax=18303 |
| courier under its own **reduced** class | total=101500 tax=18303 |
| a line under its own **reduced** class  | total=101500 tax=18303 |

A courier declaring a 10% class and one declaring nothing charged the same tax.
`resolveTaxContext` resolves rates only for the class keys it is handed, and no caller had ever handed
it any. M29 T29.21 AC8 was covered at the **unit** level, where `computeTax` is given its rates
directly — nothing exercised the wiring, which is where it was broken.

### Exactly what moved — three of ten cases, seven byte-identical

| Case                                               | Before                                               | After                                                             |
| -------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------- |
| courier under its own reduced class, **INCLUSIVE** | net 83197, tax 18303, breakdown `[vat 22% 18303]`    | net 83331, tax 18169, breakdown `[vat 22% 18033, vat 10% 136]`    |
| courier under its own reduced class, **EXCLUSIVE** | total 123830, tax 22330, breakdown `[vat 22% 22330]` | total 123650, tax 22150, breakdown `[vat 22% 22000, vat 10% 150]` |
| a line under its own reduced class                 | net 83197, tax 18303, breakdown `[vat 22% 18303]`    | net 92273, tax 9227, breakdown `[vat 10% 9227]`                   |

Unchanged: services only (inclusive/exclusive/none), courier with no method class, mixed
physical/digital, discounted, shipped out of the union.

Only a shop that set `ShippingMethod.taxClassKey` to a class whose rate differs from its default is
affected. The exclusive case is the only one that changes what a customer pays: **€1.80 less on a €15
fee**.

### Release note

**An order already placed is unaffected.** It carries its own frozen `taxBreakdown` and
`rulesSnapshot`, and both invoice reprints and partial refunds read from those, never from live rules.
This changes what NEW orders are charged, not what old ones say.

### A second defect, found by the first

`mergeBreakdowns` keyed components by `key` alone, so a 22% "vat" and a 10% "vat" collapsed into one
row keeping whichever percent it saw first. With #550 fixed, the courier case produced a correct total
of 18169 under a breakdown saying "VAT 22% €181.69". A wrong total is caught by whoever pays it; a
right total under a wrong breakdown is caught by nobody, and it is the figure a VAT return is built
from. Fixed in its **own commit**, first, because it is a defect in its own right — unreachable until
#550 made two percents under one key possible.

### The pattern worth keeping

The test that caught the fix landing was written _before_ the fix: `order-composition.test.ts` AC5
asserted the **broken** behaviour with a comment naming #550, so the day it was fixed it would fail
deliberately. It did — and it was the **only** failure in 4,179 tests, which is the strongest
evidence available that the blast radius was what the report said.

---

## Deviations, and one that is genuinely different from the breakdown

### `ConsentRecord` does not exist

T39.1g and D39.4 specify a `ConsentRecord` model. **There is no such model in this codebase** —
consent lives as two columns on `Order`. Rather than invent a consent subsystem inside a finalisation
task, the same four facts are recorded where this order's consent belongs: `consentMethod`,
`consentChannel`, `consentRecordedByUserId` and the existing `consentDocVersion`.

D39.4's actual requirement is intact: `operator_recorded` is a **distinct value** from
`customer_accepted`, never the same consent with a different author. If counsel later rules the
operator path insufficient, every affected order is findable with one query. Existing orders keep a
null method rather than being backfilled — they were all customer-accepted and the reader treats null
as such, but writing a claim about what somebody did years ago is not a migration's business.

> ⚠️ **The GDPR caveat the breakdown states is unchanged and unaddressed by code.** Under GDPR consent
> must be given by a clear affirmative act of the data subject, and an operator ticking a box during a
> phone call is, on most readings, not that. The mechanism is built and its legal sufficiency is the
> owner's to confirm with counsel.

### `OrderState.isEntry`

Nothing transitions _into_ a draft; an operator makes one. The graph validator's walk starts from the
single `isInitial` state, so a draft would have read as an unreachable orphan for ever — and
`assertGraphCoherent` would then have refused every subsequent state edit naming it. An entry state is
a second way **in**, not a second beginning.

### Deferred shipping selection

`composeOrder` takes `requireShippingSelection`. A draft passes `false`; finalisation re-composes with
`true`. **The gate moved in time, not away.**

---

## Other defects found and fixed

- **A cross-tenant leak.** The desk's lookups read `Entry` and `Order` without organisation
  narrowing. A desk is a shop's desk, and selling another tenant's piece is not a mistake anybody
  notices until the wrong parcel leaves. Fixed, not declared.
- **A determinism bug in the order repository.** `orderInclude` read `lines: true` — Prisma leaves an
  unordered relation to Postgres, which may return rows differently between processes, after a
  VACUUM, or once the table outgrows a seq scan. `Money.allocate` places its remainder by **position**,
  so an unordered read produces a different (still summing) allocation on different days. Now
  declared. It affects every future per-line allocation, including M40's credit notes.
- **A latent hole in the #545 actor guard.** `collect()` skipped exempted schemas entirely, so the
  staleness check would have reported every entry as stale. `NO_ACTOR` had been empty since #545
  shipped, so it had never fired.
- **A migration trap.** The capability-grant migration inserted into `role_capabilities` blind, the
  way the two before it do. That holds on a deployed instance and **fails on a test database**, where
  the harness truncates `roles`. Mine now JOINs against `roles`; the two existing ones still have it
  (filed as #552 by the coordinator).

---

## Registries touched

### 🔴 Pinned counts — every one reconciled by RUNNING, not by arithmetic

| Where                                    | Old      | New          |
| ---------------------------------------- | -------- | ------------ |
| `system-roles.test.ts` → `developer`     | 23       | **27**       |
| `system-roles.test.ts` → `super_admin`   | 21       | **25**       |
| `system-roles.test.ts` → `fulfillment`   | 3        | **4**        |
| `registry.test.ts` → notification events | 62       | **65**       |
| `order-workflow.test.ts` → seeded states | 8        | **9**        |
| Endpoints / bundles (generated)          | 501 / 75 | **535 / 80** |

The endpoint and bundle numbers are on the `09d6b54` baseline and are mine alone — please reconcile
on the merged tree.

I also widened one regex: `grantsInMigration()` parsed capabilities as `/[a-z]+:[a-z]+/`, and M39's
are the first whose **area** half contains an underscore. That changes what the guard parses for every
future capability, not just these four.

`endpoint-bundles.test.ts` gained a `RESERVED_BY_ANOTHER_LANE` map holding **T30.83 and T30.84 for
M45**, which claimed them from the same baseline and merges first. It is self-cleaning: when M45 lands
and the ids exist, the assertion fails and the entry must be removed.

### Five new bundles, all phase 3

`T30.85` the desk · `T30.86` its lookups and the hold list · `T30.87` operator judgement ·
`T30.88` assisted-sale payment · `T30.89` editing a placed order. `T30.50` and `T30.20` gained
`exclude`/AC entries for the route files they share. **All five need issues cutting.**

The public payment landing (`POST /checkout/pay-link`) is deliberately **not** in T30.88:
`checkout.routes.ts` belongs to lane L2, and two lanes cannot share a route file. Its scenario class
travels as extra ACs on T30.20 instead.

### Eleven migrations, all additive

`20260831010000_order_desk_drafts` · `010500_grant_order_desk_capabilities` ·
`011000_order_line_unavailable` · `012000_draft_shipping_and_coupons` · `013000_order_consent_provenance` ·
`014000_free_order_lines` · `015000_discretionary_pricing` · `016000_order_desk_locks` ·
`017000_order_provenance` · `018000_hold_lifetime` · `019000_payments_links_and_partial`

Every one is `ADD COLUMN`, `CREATE TABLE`, `ADD VALUE` on an enum, or an idempotent insert. No drop,
no data rewrite. Two carry a backfill, each explained in the file: `held_since` from `created_at`, and
`paid_cents` from the order's own status (an order settled before M29's transaction table existed has
no rows to sum).

### Everything else, each with its answer recorded

`personal-data.ts`, `scoped-tables.ts`, `retention/policy.ts` — `OrderCoupon` and `PaymentLink`
classified in all three. `authz/catalog.ts` — four new resources. `i18n/messages/{en,fa}/order-desk.ts`
— a new domain file per the protocol; nothing else in i18n was edited. Exemptions with reasons in
`organization-scope-reads`, `history-writes`, `list-pagination-contract` and `actor-representation`.

---

## Verification

```
npm run typecheck && npm run lint && npm run format:check   ✅
npm run gen:inventory:check && npm run gen:bundles:check    ✅  535 endpoints, 80 bundles
TEST_WORKERS=5 npx vitest run                               ✅  EXIT=0
```

**499 files, 4290 tests** — up from 483 / 4111 on `main`. **+179 tests, zero pre-existing tests
removed or weakened.** Nine existing test files changed, each a pinned registry growing with a
recorded reason, never an assertion relaxed.

**Every guard in this branch was verified against broken code** — the thing broken, the failure
watched, the message read, the thing restored. Thirty of them, each named in the commit that
introduced it.

Three of those checks found that a test I had just written did **not** discriminate, and each was
rewritten rather than left looking green:

- the concurrency test passed with the atomic version claim removed (a single request pair serialises
  too often) → eight rounds;
- the suppression test passed with the suppression flag ignored (finalisation sends the customer
  nothing) → it now drives the order to _paid_, which is the transition that actually sends;
- the drafts-before-holds sweep ordering has **no** observable end-state difference, so no guard is
  claimed for it — the comment says what the ordering actually buys instead.

One guard is deliberately structural rather than behavioural: any consistent `orderBy` is repeatable,
so the allocation-determinism test cannot catch a _missing_ one. A test reads the repository source
and asserts the include declares one.

### Personas swept

- 🔒 **Security** — four separable capabilities with the money pair grantable apart; the customer
  lookup bounded, thin, audited, rate-limited; the hold list cannot leak a guest cart token; payment
  links stored as hashes with indistinguishable refusals; the desk creates identities with no
  credential of any kind; every discretionary act reasoned and attributed.
- 🗄️ **Data** — two new models classified in all three maps; eleven additive migrations; the hold
  moves rather than being deleted and recreated; `paidCents` derived with a drift report.
- 🌐 **API** — 34 endpoints, all with declared response schemas; six closed with
  `additionalProperties: false` where the shape **is** the disclosure decision.
- 💰 **Finance** — the parity gate; an eight-case awkward-amount corpus reconciling to the cent; a
  golden master pinning what an order charges; #550.
- 🌍 **i18n** — a new `order-desk` domain file, `en` and `fa`, parity green; every order now carries
  the locale it was placed in.
- 🧪 **QA** — +179 tests, thirty guards verified against broken code, three rewritten for not
  discriminating.
- 🎨 **Admin experience** — lookups, the hold list, `remainingSeconds` computed server-side, the edit
  policy readable up front so a panel can grey a button rather than let an operator meet a 409.

---

## For the coordinator

- **Regenerated artefacts are in their own commits**, separate from the routes that caused them.
- **Five bundle issues to cut**: T30.85–T30.89.
- **Please reconcile every pinned count by running**, not by adding.
- Migration order M45 → M43 → M39 is fine for these eleven.
- Not rebased, as instructed — `main` has moved and I have left it alone.

## Deliberately not done

- **IDEA-39.1 … IDEA-39.12** stay as ideas; none was in scope.
- **A `ConsentRecord` model** — see above; the facts are recorded on `Order` instead.
- **#551** (the `permissionGranted` scope suffix) and **#552** (the two blind capability-grant
  migrations) are untouched, as instructed. Neither blocks anything here.
- **Credit notes.** An amount-changing edit on an invoiced order is refused rather than divergent, and
  that refusal is explicit. It is M40's to lift.
