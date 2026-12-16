# Milestone M48 — Memberships & Gated Content (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 23 of 23 issues closed. Gap found after closing, on 2026-09-28: the operator grant has no endpoint (#1279, fixed 2026-09-29). The status line below is the one this document carried while the milestone was built.
>
> Status: **APPROVED and briefed, 2026-08-30.** Every open question is answered in
> `## Decisions taken` and folded into the task it affects. Ready for a parallel session:
> `/do-milestone M48`.
>
> Issues #113–#116 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T48.<n><letter>`.

## Recap — goal (from → to)

- **From:** the _concept_ of a member already appears in the content model and nothing stands behind
  it. Album fields carry `config.access = public | members | lead`, enforced by
  `src/services/content/album-download.service.ts` and `album-lead.service.ts` with the M18
  gated-download tokens — but there is no plan, no subscription and no membership state on a user, so
  the `members` tier **cannot currently mean anything**. Access decisions elsewhere are
  capability-based and admin-oriented (`src/services/authz/capabilities.ts`), which is a different
  question from "is this customer entitled".
- **To:** plans as data, subscriptions with a lifecycle, and **one** entitlement mechanism that every
  read path checks — so gating is never re-implemented per feature.

**Effort:** L. **Deps:** M33 — an entitlement is an authorisation concept and must **compose** with
permissions rather than duplicate them. **Related:** M39/M40's order and invoice pipeline, which a
purchased membership flows through rather than around.

## What the Quark precedent actually shows

`Modules/Subscription` is three tables and it confirms the hardest part of #113 outright, while
demonstrating two mistakes worth naming.

### Take

| Finding                                                                                                                                                                                              | Where                   | Why it matters                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔑 **Time-based, quota-based, or both — as an explicit model.** `volume_type` selects the mode, `volume_const_value` is the allowance, and `volume_time_type` + `volume_time_value` are the duration | `subscription_packages` | #113's "time-based, quota-based, or both (whichever limit is reached first)" is not a design sketch — this is the production shape, and it is worth following closely.                                            |
| 🔑 **A plan category, on both the plan and the subscription** — `subscription_categories`, with `category_id` on `subscription_packages` **and** `subscription_orders`                               | `subscription_*`        | This is what makes "at most one active subscription per plan **category**" enforceable rather than aspirational. Denormalising the category onto the subscription is deliberate: the constraint is checked there. |
| **`remaining_value` — "the remaining value in kind of const type"** — a depleting balance on the subscription                                                                                        | `subscription_orders`   | The quota concept confirmed, and its placement on the subscription rather than the plan.                                                                                                                          |
| **`starts_at` / `ends_at` commented as the activation and finish dates** and a separate `paid_at`                                                                                                    | `subscription_orders`   | Three distinct dates, and payment is not the same event as activation — which matters for a granted membership and for a grace period.                                                                            |
| **`organization_id` on the subscription**                                                                                                                                                            | `subscription_orders`   | Consistent with M33's organisation direction; a membership may belong to a company rather than a person.                                                                                                          |

### Refuse

| Anti-pattern                                                                                                                                                                                          | Evidence                                       | Our rule                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 🔴 **The quota is a mutable float running balance.** `remaining_value` is a `float`, decremented in place                                                                                             | `subscription_orders`                          | The same lesson the stock ledger (M38) and the wallet already settled here: a balance that is a mutable number cannot be reconciled or explained. T48.3a makes usage an **append-only ledger** with the balance **derived**, in integer units.                                             |
| 🔴 **A parallel payment path.** `subscription_orders` carries its own `currency_id`, `paid_at` and a `coupon_discount` on the package, instead of flowing through the main order and invoice pipeline | `subscription_orders`, `subscription_packages` | #113 says it explicitly: purchased membership flows through the **existing** order and invoice pipeline. The precedent built the second path, and the consequence is that membership revenue sits outside every report, invoice and tax treatment the main pipeline provides. → **T48.1c** |
| 🔴 **No entitlement concept at all.** There is no table, service or key linking a subscription to what it actually unlocks                                                                            | —                                              | Access is presumably checked ad hoc wherever it matters. #114's whole argument — "a gate that is checked in four places is a gate with four bugs" — is the response, and the absence of any precedent means T48.2 is designed from scratch.                                                |

## Entry criteria

- [x] **Owner gate T48.0a — ANSWERED 2026-09-01, see D48.4.** Membership is a real product
      direction; it is **purchased through the order pipeline** AND **renews automatically by card**.
      The owner deliberately brought back the recurring billing #116 had deferred, which is why this
      milestone now carries T48.4.
- [x] M33 merged (25/25) — entitlements compose with permissions; they do not duplicate them.
- [x] M40 merged — a membership purchase issues an invoice, and a mid-term refund a credit note.
- [x] M46 merged — the page cache T48.2c AC4 must key on entitlement is real code now.
- [ ] Owner approves the widened breakdown (T48.4).

## Ground that moved after this document was written

Written 2026-08-30. **M40, M41, M46 and M47 landed on `main` over 2026-08-30/31** — 290 files and
roughly 36 000 lines — and the owner answered T48.0a on 2026-09-01, which widens this milestone.
Read this before the tasks.

### 1. Recurring billing is IN scope, and the payment contract does not support it yet

D48.4 brings automatic card renewal into the milestone. **`PaymentProvider` today has exactly two
operations — `startPayment` and `refund`** (`src/services/payments/providers/types.ts`). There is no
stored mandate and no off-session charge anywhere in this codebase; grepping for `setupIntent`,
`mandate`, `off_session` and `payment_method` across `src/services/payments/` and
`src/services/order/` returns nothing.

So recurring billing is not a setting to switch on. It is a **new capability on the provider
contract**, and T48.4 exists for it. It must go behind the interface like everything else metered or
external here — the offline provider refuses it explicitly rather than pretending.

### 2. A membership purchase now issues a legal document

M40 landed invoicing. T48.1c's "through the existing order pipeline" therefore means more than it did
when this was written: a membership purchase issues an **invoice** through
`src/services/invoice/invoice.service.ts` against a numbering series, and a mid-term refund issues a
**credit note**. This is the concrete form of the milestone's own rule that membership revenue must
not sit outside the reporting the main pipeline provides — and every recurring charge is a separate
document, not an amendment to the first.

### 3. Entitlement in the page cache key is now a live interaction, not a forecast

M46 shipped page composition with a shared page cache. Risk 5 called this out before M46 landed; it
has landed. T48.2c AC4 is now a **regression** to write against real code, and the failure mode is a
disclosure bug: a member's rendering of a page served to the next anonymous visitor.

### 4. Every new model must reach the fail-closed registries

`MembershipPlan`, `Subscription`, the usage ledger and the mandate record are all subject to:

| registry                                | the question it asks                                                                         | how it fails                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `src/services/authz/scoped-tables.ts`   | which organisation owns a row — **every** model answers, and a global one carries the reason | reads `prisma/schema.prisma`; the test names the undeclared model |
| `src/services/privacy/personal-data.ts` | is this data about a person, and what becomes of it on export and erasure                    | same shape, same test                                             |
| `src/services/retention/policy.ts`      | retained or age-purgeable, and the window                                                    | a purge job naming a retained table throws at module load         |
| `src/services/history/registry.ts`      | which models carry a change history — **opt-in**, so silence is a valid answer               | nothing fails; the omission is the decision                       |

**The subscription is a retention question, not a purge question.** It is the evidence behind an
invoice, so it inherits the fiscal retention M40 settled at ten years rather than any shorter default
somebody picks for it in isolation.

### 5. One file name is wrong

`content-fields.service.ts` is actually `src/services/content/content-field-admin.service.ts`.
Everything under `src/services/membership/` is correctly named as new — this milestone creates it.

## Exit criteria — the milestone DoD

1. Plans exist as data, supporting time, quota and both-whichever-first.
2. A customer holds a subscription with a defined start, end and status, and at most one active per
   plan category.
3. A purchased membership goes through the **existing** order and invoice pipeline — there is no
   second payment path.
4. Content, media, album access, catalogue visibility and early access all check entitlements through
   **one** service, enforced server-side on every read path including search, sitemap and page
   payloads.
5. Restricted content is **absent**, not merely unrendered.
6. Quota is an append-only ledger with a derived balance that reconciles exactly.
7. Renewal, expiry, cancellation and grace are scheduled, exactly-once and tested.
8. A membership renews **automatically by card** through a stored mandate, and the mandate lives
   behind the payment provider interface — the offline provider refuses it rather than pretending.
   No card data touches this system.
9. A recurring charge is idempotent under retry, produces its own order and its own invoice, and a
   failed charge enters dunning and then grace rather than silently lapsing.
10. Every model this milestone adds has answered `scoped-tables.ts`, `personal-data.ts` and
    `retention/policy.ts`. The subscription inherits M40's ten-year fiscal retention because it is the
    evidence behind an invoice.
11. Green gate on every commit; no AI trace.

## Task dependency order

```
T48.0a (owner gate: is membership real, and how is it billed)
   │
T48.1a  MembershipPlan + the three volume models
   ├── T48.1b  Subscription lifecycle + the per-category constraint
   │      ├── T48.1c  purchase through the existing order pipeline
   │      └── T48.1d  operator grant + the CustomerGroup mapping
   │
   └── T48.2a  the entitlement registry + resolution service
          ├── T48.2b  gates on every read path
          └── T48.2c  the non-member experience
   │
   └── T48.3a  the append-only usage ledger + derived balance
          └── T48.3b  the scheduled lifecycle sweep
                 └── T48.3c  grace, renewal and reminders

T48.4a  the mandate: extending the payment provider contract   (deps: T48.1c)
   └── T48.4b  the recurring charge run, idempotent, with dunning
          └── T48.4c  the customer's control of their own mandate
```

T48.4 is the branch D48.4 added. It hangs off T48.1c because a recurring charge must produce the same
order and the same invoice a first purchase does — if it did not, membership revenue would sit outside
the reporting this milestone exists to keep it inside of.

## Effort roll-up

| Task   | Effort       | Task   | Effort |
| ------ | ------------ | ------ | ------ |
| T48.0a | S (decision) | T48.2b | L      |
| T48.1a | M            | T48.2c | M      |
| T48.1b | M            | T48.3a | M      |
| T48.1c | L            | T48.3b | M      |
| T48.1d | M            | T48.3c | M      |
| T48.2a | M            | T48.4a | L      |
|        |              | T48.4b | L      |
|        |              | T48.4c | M      |

**4 L + 9 M + 1 S** — T48.4 added by D48.4 on 2026-09-01. This is now the largest of the three lanes
in this round, and should be dispatched knowing that.

---

### T48.0a — Owner gate: is membership real, and how is it billed `effort:S` · deps: none

> **ANSWERED 2026-09-01 — see D48.4.** Membership is real; purchased through the order pipeline; and
> renewing automatically by card. The conditional wording below ("if T48.0a brought recurring billing
> into scope") is now unconditional, and T48.4 exists because of it.

**Goal / why:** #116's entry criteria ask for confirmation that this is a real product direction
rather than a hypothetical, plus the billing decision. Both change the shape of everything below.

**Personas:** 📊 Product · 💰 Finance

**Current state:** the `members` album access tier exists and means nothing. `CustomerGroup` and
`UserCustomerGroup` provide pricing segmentation, and the wallet, payment providers and the
order/invoice pipeline are all in place — so the adjacent machinery exists and the membership does
not.

**Target state:** a written decision confirming membership as a direction; whether it is paid or
granted; if paid, whether recurring card billing is in scope (it is deferred by #116 unless brought
in); which benefits a membership actually confers; and whether membership maps to a `CustomerGroup`.

**Affected files (likely):** `docs/milestones/commerce-decisions.md`, this document.

**Sub-tasks:**

- [ ] Confirm membership as a real direction.
- [ ] Billing: purchased, granted, or both.
- [ ] Recurring billing in scope or deferred.
- [ ] The initial entitlement list — what a membership actually unlocks.
- [ ] Whether membership maps to a `CustomerGroup` for pricing.

**Acceptance Criteria (AC):**

1. Given the decision, then T48.1c is either built or recorded as deferred with granting as the only
   path.
2. Given recurring billing deferred, then T48.3c's renewal is manual and operator-initiated only, and
   says so.
3. Given the entitlement list, then T48.2a's registry is seeded from it rather than invented.
4. Given the CustomerGroup decision, then T48.1d implements it or explicitly does not.
5. Membership composes with M33's existing two axes (D48.1): `RoleAssignment` for a global role and
   `Membership(userId, organizationId, roleId?)` for a role held in one organisation. M48 introduces
   NO third scoping concept and no new scoping column.
6. Given a person who manages organisation A and buys from organisation B, then acting in B grants
   only what their role in B grants — asserted directly, because an additive model would carry A's
   powers into B.
7. Given `instance:manage`, then it survives an organisation switch, and the test says why: without it
   a holder cannot switch back or repair anything.
8. Given a global admin who is NOT a member of organisation X, then they cannot act inside X; they act
   at the root context or hold `instance:manage`. Changing this is a new decision against M33, not
   something this milestone may add.

**Definition of Done (DoD):**

- [ ] The owner has decided, in writing
- [ ] T48.1c, T48.2a and T48.3c rewritten against it
- [ ] No code written under this task

**Test notes:** none — this task's output is a decision.

**Risks / edge cases:** this is the one milestone in the programme that could be built entirely on a
hypothesis. The gate exists to stop that.

---

### T48.1a — MembershipPlan and the three volume models `effort:M` · deps: T48.0a

**Goal / why:** the plan, following the precedent's proven shape for the part that is genuinely hard —
time, quota, or whichever runs out first.

**Personas:** 📊 Product · 💰 Finance · 🗄️ Data

**Current state:** no plan exists. The precedent models this as `volume_type` selecting the mode,
`volume_const_value` for the allowance, and `volume_time_type` + `volume_time_value` for the duration.

**Target state:** `MembershipPlan` — key, name, description, category, volume model (time, quota or
both), price references, the entitlements it confers, visibility and an active flag. Money in integer
minor units and the quota in integer units, not floats.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/membership/plan.service.ts`, `src/routes/admin/`,
`src/services/catalog/price.service.ts`.

**Sub-tasks:**

- [ ] Plan model with the three volume models expressed explicitly, not inferred from null columns.
- [ ] Plan category, since T48.1b's constraint is checked against it.
- [ ] Entitlements referenced by declared key (T48.2a), never free text.
- [ ] Price references through the existing price machinery rather than a bare column.
- [ ] Quota in integer units with a declared unit.
- [ ] Visibility: a plan may exist and not be publicly purchasable — an invite-only tier.

**Acceptance Criteria (AC):**

1. Given each of the three volume models, then a plan can express it and the mode is explicit rather
   than inferred from which columns are null.
2. Given a both-limits plan, then the documented "whichever is reached first" semantics are recorded
   on the plan and honoured by T48.3a.
3. Given a plan referencing an unknown entitlement key, then it is refused at save.
4. Given a quota, then it is an integer in a declared unit — no float.
5. Given a price, then it comes from the existing price machinery, with the currency handled as
   everywhere else.
6. Given an invite-only plan, then it is not publicly listed but can still be granted.
7. Given a purchased membership, then it is a `Subscription` row carrying `status` and `expiresAt`
   — the lifecycle shape M33's `Membership` proved — and activating it writes **no** M33
   `Membership` row. An entitlement composes with capabilities and never duplicates them (D48.1).
   See D48.5: the earlier wording of this AC read as though the purchase WAS the M33 row, which
   would redefine "member of an organisation" for the five services that read that table.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is worth asserting per mode — inferring the mode from nullability is the shortcut
that makes every later query ambiguous.

**Risks / edge cases:** the precedent's `volume_const_value` is a float. Ours is not, and the unit is
declared so "10" is never ambiguous.

---

### T48.1b — Subscription lifecycle and the per-category constraint `effort:M` · deps: T48.1a

**Goal / why:** what a customer actually holds, and the one constraint that keeps it coherent.

**Personas:** 🗄️ Data · 📊 Product

**Current state:** no subscription and no membership state on the user. The precedent carries
`status`, `starts_at`, `ends_at`, `paid_at` and `remaining_value` on its subscription, with the
category denormalised onto it.

**Target state:** `Subscription` — customer, plan, **plan category** (denormalised for the
constraint), status (pending, active, expired, cancelled, suspended), start and end, source (purchased
or granted), and its originating order where applicable. **At most one active subscription per plan
category**, enforced by the database rather than by a service check.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/membership/subscription.service.ts`, `src/routes/account/`, `src/routes/admin/`.

**Sub-tasks:**

- [ ] Subscription model with its five statuses and three dates.
- [ ] Plan category denormalised, with a partial unique index enforcing one active per category —
      the same technique `Reservation` already uses for one active hold per product.
- [ ] Source recorded: purchased or granted.
- [ ] Originating order recorded where purchased.
- [ ] Customer-facing read of their own membership state.
- [ ] Every transition in change history.

**Acceptance Criteria (AC):**

1. Given a customer with an active subscription in a category, then a second active one in that
   category is refused **by the database** — asserted under genuine concurrency, not by a service
   check.
2. Given a subscription in each status, then the documented behaviour applies and the status set is
   closed.
3. Given a cancelled subscription, then a new one in the same category is permitted.
4. Given a customer, then they can read their own membership state and nobody else's.
5. Given every transition, then change history records it with the actor.
6. Given a purchased subscription, then its originating order is recorded and readable.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 under genuine concurrency
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is the constraint the precedent's category columns exist for, and a partial unique
index is the technique this codebase already uses for exactly this shape.

**Risks / edge cases:** a service-level "check then insert" loses to concurrency every time. The index
is the enforcement.

---

### T48.1c — Purchase through the existing order pipeline `effort:L` · deps: T48.1b, T48.0a

**Goal / why:** the precedent's clearest mistake. Its `subscription_orders` carries its own currency,
its own paid-at and its own coupon discount — a second payment path, whose consequence is that
membership revenue sits outside every report, invoice and tax treatment the main pipeline provides.

**Personas:** 💰 Finance · 🔒 Security · 🗄️ Data

**Current state:** the order pipeline handles pricing, tax, coupons, wallet, payment providers,
settlement, invoicing and the workflow. A membership is a `SERVICE`-kind line as far as it is
concerned — and `OrderLine.kind` already carries `PHYSICAL | DIGITAL | SERVICE`, which is exactly the
seam.

**Target state:** buying a membership creates an ordinary order with a service line, priced and taxed
by the existing engine, settled by the existing providers, invoiced by the existing pipeline. The
subscription is activated by a **workflow effect** on payment, exactly as download grants and shipments
already are.

**Affected files (likely):** `src/services/checkout/checkout.service.ts`,
`src/services/order/order-composition.ts` (M39 T39.1a), `src/services/order/workflow/effects.ts`,
`src/services/membership/subscription.service.ts`, `src/services/commerce/tax/`.

**Sub-tasks:**

- [ ] A membership as a purchasable `SERVICE` line through the existing composition.
- [ ] Tax class on the plan; place-of-supply treatment through the existing engine.
- [ ] `effect.activate_subscription` in the existing registry, idempotent.
- [ ] Refund and cancellation consequences for the subscription (M40's credit note applies).
- [ ] **No** second payment path, no second currency handling, no second coupon mechanism.

**Acceptance Criteria (AC):**

1. Given a membership purchase, then it produces an ordinary order with a service line, and the totals,
   tax and invoice are produced by the **existing** pipeline — asserted field by field against an
   equivalent service order.
2. Given payment, then the subscription activates through a workflow effect, and a replayed effect
   activates once.
3. Given the codebase after this task, then there is no membership-specific payment, currency or
   coupon code — stated in the MR.
4. Given a refunded membership order, then the subscription's documented consequence applies and a
   credit note is issued (M40 T40.3c).
5. Given a coupon applied to a membership, then the existing coupon engine handles it.
6. Given a membership in a jurisdiction with its own treatment, then the existing tax engine decides
   it — no bespoke rule.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this grants access on payment
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC1's comparison against an equivalent service order is the assertion that proves
there is one pipeline rather than two that agree today.

**Risks / edge cases:** a subscription is a recurring, dated thing and an order is a point-in-time
event, so the temptation to give it its own path is real. The precedent yielded to it, and its
membership revenue is invisible to its own reporting as a result.

---

### T48.1d — Operator grant and the CustomerGroup mapping `effort:M` · deps: T48.1b, T48.0a

**Goal / why:** the first members of an inner circle are invited, not converted — and existing pricing
machinery should not be duplicated.

**Personas:** 📊 Product · 🎨 Admin experience · 💰 Finance

**Current state:** `CustomerGroup` and `UserCustomerGroup` already drive price lists and campaign
targeting. There is no grant path because there is no subscription.

**Target state:** an operator grants a membership with a reason and a duration, capability-gated and
audited; and a plan optionally maps to a `CustomerGroup` so price-list and campaign targeting work
through the existing mechanism rather than a second one.

**Affected files (likely):** `src/services/membership/subscription.service.ts`,
`src/services/commerce/customer-group.service.ts`, `src/routes/admin/`,
`src/services/audit/audit.service.ts`.

**Sub-tasks:**

- [ ] Grant with a reason and a duration, capability-gated.
- [ ] Granted subscriptions marked as such, distinguishable from purchased in reporting.
- [ ] Optional CustomerGroup mapping applied on activation and removed on expiry.
- [ ] Group membership from a plan never overwrites a manually-assigned group.
- [ ] Grant and revoke both audited.

**Acceptance Criteria (AC):**

1. Given an operator grant, then the subscription exists marked as granted, with the reason and the
   actor recorded.
2. Given a plan mapped to a CustomerGroup, then activation adds the customer to it and expiry removes
   them.
3. Given a customer manually assigned to that group, then plan expiry does **not** remove them —
   asserted, since this is how a manual assignment gets silently undone.
4. Given an operator without the capability, then granting is 403.
5. Given granted and purchased subscriptions, then reporting can distinguish them.
6. Given a revoke, then it is audited and the entitlements stop immediately.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — granting access without payment
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC3 is the subtle one and is the kind of bug that surfaces months later as "why did
this customer lose their discount".

**Risks / edge cases:** two sources writing the same group membership need a provenance marker, or
each will undo the other.

---

### T48.2a — The entitlement registry and resolution service `effort:M` · deps: T48.1b

**Goal / why:** #114's argument stated exactly: a gate checked in four places is a gate with four
bugs. One service answers "is this person entitled to this".

**Personas:** 🔒 Security · 🌐 API

**Current state:** nothing. Access decisions elsewhere are capability-based and admin-oriented
(`src/services/authz/capabilities.ts`), which answers a different question. The precedent has no
entitlement concept at all, so this is designed from scratch.

**Target state:** entitlement keys **declared** in a registry alongside the plans that confer them —
so a typo cannot invent an entitlement and the panel can show what a plan grants — plus a resolution
service that answers yes or no for a subject and a key from active subscriptions, cached and
invalidated on subscription change. It **composes** with M33's permissions: permissions are what an
operator may do; entitlements are what a customer has bought.

**Affected files (likely):** new `src/services/membership/{entitlement-registry,entitlement.service}.ts`,
`src/services/authz/`, `src/services/membership/plan.service.ts`.

**Sub-tasks:**

- [ ] Registry with boot-time guards, in the house pattern.
- [ ] Resolution from active subscriptions, including grace (T48.3c).
- [ ] Caching with invalidation on every subscription state change.
- [ ] Composition with permissions — an operator's capability does not grant a customer entitlement,
      and vice versa.
- [ ] A batch resolution for list surfaces, so T48.2b is not an N+1.

**Acceptance Criteria (AC):**

1. Given an unknown entitlement key, then it is refused at save and at boot — a typo cannot invent
   one.
2. Given a customer with an active subscription, then the entitlements its plan confers resolve true
   and no others do.
3. Given the subscription expiring, cancelled or suspended, then resolution changes on the next call —
   the cache invalidates.
4. Given a list of fifty entries, then entitlement resolution is batched — asserted by query count.
5. Given an operator capability, then it does not grant a customer entitlement — and an entitlement
   does not grant an operator capability.
6. Given a subscription in grace, then resolution follows T48.3c's documented rule.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this is the milestone's authorisation core
- [ ] Docs updated; no AI trace

**Test notes:** AC4 is what makes T48.2b feasible; without batching, gating a listing is a query per
row.

**Risks / edge cases:** a cached authorisation decision that outlives a cancellation is access granted
after it was revoked. AC3's invalidation is the control.

---

### T48.2b — Gates on every read path `effort:L` · deps: T48.2a

**Goal / why:** the task where this milestone is won or lost. Restricted content must be **absent**,
not merely unrendered — and "every read path" includes the ones nobody thinks of.

**Personas:** 🔒 Security · 📊 Product · 🧪 QA

**Current state:** the `members` album tier is enforced in the album services with M18's gated-download
tokens — a working precedent for one surface. Content reads, search, the sitemap and page payloads
have no entitlement concept at all.

**Target state:** gates applied at content entry visibility, **individual field** visibility (a
members-only gallery on an otherwise public page), media and album downloads, catalogue visibility and
early-access windows — enforced **server-side on every read path**: public reads, search results,
sitemap (M47 T47.4b) and page payloads (M46 T46.3a).

**Affected files (likely):** `src/services/content/content-read.service.ts`,
`src/services/content/content-page.service.ts`, `src/services/search/`,
`src/services/seo/sitemap.service.ts`, `src/services/content/album-download.service.ts`,
`src/services/catalog/product-query.service.ts`.

**Sub-tasks:**

- [ ] Enumerate every read path — content, page payload, search, sitemap, catalogue, media, album,
      feeds — as a list in the code.
- [ ] Field-level gating within an otherwise public entry.
- [ ] Early-access windows: published, but not yet visible to non-members.
- [ ] One shared predicate, composed by every path — never re-implemented.
- [ ] A generated test over the route table, so a **future** read path cannot forget the gate.

**Acceptance Criteria (AC):**

1. Given a restricted entry and a non-member, then it is **absent** from every read path — asserted by
   an enumerated sweep, not by spot-checking one.
2. Given a restricted entry, then it does not appear in search results or the sitemap — the two most
   commonly forgotten surfaces.
3. Given a members-only field on a public entry, then the field is absent for a non-member and the
   entry is still readable.
4. Given an early-access window, then a member sees the entry and a non-member does not, until the
   window opens.
5. Given a member whose subscription expires, then access stops on the next request.
6. Given a new read path added later, then the generated test fails until it composes the predicate —
   asserted by adding one in a test.
7. Given a direct request for a restricted entry by id or slug, then it is a **404**, never a 403 that
   confirms it exists.
8. During grace, access is REDUCED (D48.2): content the member could reach before `expiresAt` stays
   reachable, content published after it does not.
9. Given the rule, then it is enforced from the publication date against the expiry date, with no
   per-item bookkeeping.
10. Given a member in grace, then the response says they are in grace and when it ends — the state is
    never indistinguishable from being fully active.
11. Given grace ending with no renewal, then access stops entirely and the transition is recorded.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 as an enumerated sweep
- [ ] Green gate; 🔒 **security cleared** — this is the access boundary
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC6 is worth more than AC1. The M30 conformance machinery is the right home: enumerate
the read routes and assert each one gates.

**Risks / edge cases:** search and sitemap are where gated content leaks, because they are built from
a different query than the read path. AC2 names them for that reason.

---

### T48.2c — The non-member experience `effort:M` · deps: T48.2b

**Goal / why:** a gate that returns nothing is a broken page. What a non-member sees is a product
decision that should be made per gate rather than improvised.

**Personas:** 📊 Product · 🌐 API

**Current state:** the album tier's non-member behaviour is whatever the album services do today;
nothing else has a behaviour because nothing else has a gate.

**Target state:** a defined public experience per gate — a **teaser** with a documented shape, or
absence — chosen per gate rather than improvised, with the teaser containing only fields explicitly
marked teaser-safe.

**Affected files (likely):** `src/services/membership/entitlement.service.ts`,
`src/services/content/content-read.service.ts`, `src/services/content/content-fields.service.ts`.

**Sub-tasks:**

- [ ] Per-gate mode: absent, or teaser.
- [ ] Teaser-safe fields declared per content type — an allow-list, never a redaction.
- [ ] A call to action pointing at the plan that would unlock it.
- [ ] Teaser responses cacheable separately from member responses, so the two never mix.

**Acceptance Criteria (AC):**

1. Given a gate in teaser mode, then the response contains only the declared teaser-safe fields —
   asserted against an entry populated with recognisable restricted content.
2. Given a gate in absent mode, then the entry is a 404 for a non-member.
3. Given a teaser, then it names the plan that would unlock it without disclosing the content.
4. Given caching, then a member's response and a non-member's response can never be served to the
   other — asserted directly, because this is a disclosure bug.
5. Given a field not marked teaser-safe, then it never appears in a teaser.
6. A renewal extends from the ORIGINAL end date, not from the renewal date (D48.3) — a late renewal
   buys the same amount of time an early one does.
7. Given a renewal on day 10 of a 30-day grace, then the new end date is the original end date plus
   the term; the member gains no free days.
8. Given a lapse longer than the configurable threshold, then the membership is treated as NEW and
   starts from the renewal date — selling somebody a period that is already over is not a renewal.
9. Given the threshold boundary, then both sides of it are tested, because an off-by-one here is a
   customer paying for time they cannot use.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — AC4 is a cache-poisoning-class disclosure
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC4 belongs with M46 T46.3b's cache work; entitlement must be part of the page cache
key or the two features collide.

**Risks / edge cases:** a shared page cache plus per-member content is the classic way restricted
content is served to the wrong person. The cache key is the whole defence.

---

### T48.3a — The append-only usage ledger and derived balance `effort:M` · deps: T48.1a

**Goal / why:** the precedent's `remaining_value` is a mutable float. This codebase has settled this
question twice already — the wallet and the stock ledger — and the answer is the same.

**Personas:** 🗄️ Data · 💰 Finance

**Current state:** no quota accounting. The wallet ledger and (from M38) the stock movement ledger are
the two established precedents **in this repository** for exactly this shape.

**Target state:** an append-only usage record per consumption, with the remaining balance **derived**
and reconcilable, in integer units. Entitlement ends when the allowance depletes — and for a
both-limits plan, whichever limit is reached first.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/membership/quota.service.ts`, `src/services/membership/entitlement.service.ts`.

**Sub-tasks:**

- [ ] Usage record: subscription, amount, reason, actor, timestamp, idempotency key.
- [ ] Balance derived from the ledger, with a cached figure that reconciles.
- [ ] Consumption atomic — no over-consumption under concurrency.
- [ ] A reconciliation command reporting drift, as M38's ledger has.
- [ ] Depletion ends entitlement, and both-limits plans honour whichever comes first.

**Acceptance Criteria (AC):**

1. Given consumption, then a usage row is written and the derived balance decreases correspondingly.
2. Given two concurrent consumptions that would together exceed the allowance, then one fails and the
   balance never goes negative — asserted under genuine concurrency.
3. Given the reconciliation command, then the derived balance matches the ledger exactly and drift is
   reported.
4. Given a depleted allowance, then the entitlement resolves false on the next check.
5. Given a both-limits plan, then whichever limit is reached first ends the entitlement — asserted for
   each order.
6. Given a repeated consumption with the same idempotency key, then it is counted once.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC2 under genuine concurrency
- [ ] Green gate; 🔒 **security cleared** — this bounds paid-for access
- [ ] Docs updated; no AI trace

**Test notes:** AC2 is the assertion the precedent's float balance could not make.

**Risks / edge cases:** a cached balance that drifts from its ledger is worse than no cache. AC3's
command is what makes the cache trustworthy.

---

### T48.3b — The scheduled lifecycle sweep `effort:M` · deps: T48.1b

**Goal / why:** subscriptions end on their own, and the transition must be exactly-once.

**Personas:** ⚙️ DevOps · 🗄️ Data

**Current state:** nothing. The queue and worker exist, and scheduled sweeps already run for
reservation expiry and content scheduling — the conventions are settled.

**Target state:** a sweep transitioning subscriptions at their due moments — active to grace, grace to
expired — **idempotently**, so a replayed job cannot double-transition or double-notify.

**Affected files (likely):** `src/services/membership/subscription.service.ts`, `src/worker.ts`,
`src/lib/queue/queues.ts`.

**Sub-tasks:**

- [ ] Sweep bounded per run, following the reservation-expiry conventions.
- [ ] Idempotent per subscription and per transition.
- [ ] Entitlement cache invalidated on every transition.
- [ ] Every transition in change history.
- [ ] Resumable after an interruption.

**Acceptance Criteria (AC):**

1. Given a subscription past its end, then the sweep transitions it exactly once, and a second run
   changes nothing further.
2. Given the sweep, then it is bounded per run and a large backlog completes across runs.
3. Given a transition, then the entitlement cache invalidates and access changes on the next request.
4. Given an interrupted sweep, then it resumes without double-transitioning.
5. Given every transition, then change history records it with a system actor.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1 with the job run twice is the standard assertion the reservation-expiry sweep
already makes.

**Risks / edge cases:** a double transition that also double-notifies is the visible symptom; the
invisible one is entitlement that outlives its subscription because the cache was not invalidated.

---

### T48.3c — Grace, renewal and reminders `effort:M` · deps: T48.3b, T48.0a

**Goal / why:** nobody should lose access to something they were about to renew, and the reminder is
what turns a lapse into a renewal.

**Personas:** 💰 Finance · 🔔 Notifications · 📊 Product

**Current state:** nothing. M41's reminder mechanism (T41.5a) is the scheduler to reuse rather than
parallel, and its notification engine has the dedupe guarantee this needs.

**Target state:** a configurable grace period during which access continues while renewal is awaited;
renewal manual by the customer, operator-initiated, or automatic if T48.0a brought recurring billing
into scope; and lifecycle notifications through M41's reminder mechanism — approaching expiry, entered
grace, expired, renewed, allowance nearly depleted.

**Affected files (likely):** `src/services/membership/subscription.service.ts`,
`src/services/notifications/reminders/` (M41 T41.5a),
`src/services/notifications/events/account.events.ts`, `src/services/settings/`.

**Sub-tasks:**

- [ ] Grace period as a setting, per plan or global — decided.
- [ ] Entitlement during grace: full, reduced or none — decided and documented (T48.2a AC6).
- [ ] Renewal producing a new order through T48.1c where paid.
- [ ] Reminders through M41's mechanism, not a second scheduler.
- [ ] Cancellation: immediate or at period end, decided.

**Acceptance Criteria (AC):**

1. Given a subscription entering grace, then the documented entitlement behaviour applies and the
   customer is notified once.
2. Given a renewal during grace, then the subscription returns to active and the end date extends from
   the **original** end, not from the renewal date — so grace is not a free extension.
3. Given no renewal by the end of grace, then it expires and entitlement stops.
4. Given a paid renewal, then it produces an order through the existing pipeline (T48.1c).
5. Given the reminders, then each fires once per occurrence and uses M41's mechanism — stated in the
   MR.
6. Given a cancellation, then the documented timing applies and the customer is told what happens to
   their remaining period.
7. Given an allowance nearly depleted, then the reminder fires once at the configured threshold.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2's date arithmetic is a small decision with a real revenue consequence and should be
asserted explicitly rather than left to the implementation.

**Risks / edge cases:** extending from the renewal date rather than the original end turns grace into
a free extension that customers will learn to use.

---

### T48.4a — The mandate: extending the payment provider contract `effort:L` · deps: T48.1c

**Goal / why:** D48.4 brought automatic renewal into scope, and nothing in this codebase can charge a
customer who is not present. This task adds that capability once, behind the interface, so every
provider answers for itself rather than the membership service learning what Stripe is.

**Personas:** 🔒 Security · 💰 Finance · ⚙️ DevOps

**Current state:** `PaymentProvider` (`src/services/payments/providers/types.ts`) has exactly two
operations, `startPayment` and `refund`. There is no stored payment method, no mandate and no
off-session charge — verified by grep across `src/services/payments/` and `src/services/order/`.
`payment-method.service.ts` describes which methods an instance OFFERS, not what a customer has saved.

**Target state:** two new optional operations on the contract — authorise a mandate during a payment
that the customer IS present for, and charge an existing mandate when they are not. A `PaymentMandate`
record holds the provider's own token and nothing else: **no PAN, no expiry, no CVC, ever**, per the
standing client rule that card data never touches this system. A provider that cannot do this says so,
and the offline provider does say so.

**Affected files (likely):** `src/services/payments/providers/types.ts`,
`src/services/payments/providers/stripe.provider.ts`,
`src/services/payments/providers/offline.provider.ts`, `src/services/payments/payment-method.service.ts`,
`prisma/schema.prisma`, `src/services/authz/scoped-tables.ts`, `src/services/privacy/personal-data.ts`.

**Sub-tasks:**

- [ ] `authoriseMandate` on the contract, taken during a customer-present payment.
- [ ] `chargeMandate` for the off-session charge, returning a classified outcome, not a boolean.
- [ ] `PaymentMandate` model: provider key, provider-side token, display hint (brand + last four as
      the PROVIDER reports them), status, and the three registries answered.
- [ ] Capability declaration: a provider states whether it supports mandates; the offline one does not.
- [ ] Revocation, both customer-initiated and provider-initiated (the card was replaced).

**Acceptance Criteria (AC):**

1. Given a first membership purchase, then a mandate is authorised in the same customer-present flow
   and stored against the customer — no second checkout.
2. Given the stored mandate, then **no card number, expiry or security code is persisted anywhere** —
   asserted by a test over the model's columns, not by inspection.
3. Given the offline provider, then requesting a mandate is refused with a typed error naming the
   provider; it never returns a mandate that cannot be charged.
4. Given a `chargeMandate` result, then it is a classified outcome — succeeded, soft decline, hard
   decline, or authentication required — because T48.4b's dunning behaves differently for each and a
   boolean would collapse them.
5. Given a hard decline (the card is closed), then the mandate is marked unusable and not retried.
6. Given an authentication-required outcome, then the customer is asked to re-authenticate rather than
   retried off-session — an SCA challenge is not a failure to back off from.
7. Given a revoked mandate, then the provider-side token is revoked too, not merely forgotten locally.
8. Given the mandate model, then it has answered `scoped-tables.ts`, `personal-data.ts` and
   `retention/policy.ts`.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, with a fake provider — **no real gateway is called in a test**
- [ ] Green gate; 🔒 **security cleared** — this task's whole surface is a stored payment credential
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC2 is the one to write first and keep. It is a column-level assertion over the schema,
so it keeps holding when somebody later adds a field "just for the receipt".

**Risks / edge cases:** the tempting shortcut is to store a card summary "for display" and let it grow
into the card itself. The display hint comes from the provider and is never assembled here.

---

### T48.4b — The recurring charge run, idempotent, with dunning `effort:L` · deps: T48.4a, T48.3b

**Goal / why:** the charge that actually renews the membership, and the far more common case — the
charge that fails. A renewal system without a dunning policy does not lose a payment, it loses the
customer.

**Personas:** 💰 Finance · 🔔 Notifications · 🗄️ Data

**Current state:** nothing. T48.3b's sweep is the scheduler to extend rather than parallel, and M41's
reminder mechanism is the notification path.

**Target state:** the sweep attempts a charge on each subscription due for renewal, exactly once per
period; a success produces an order and an invoice through T48.1c's pipeline; a soft decline enters a
bounded retry schedule; exhausting it moves the subscription into grace under D48.2, and then to
expiry. Every attempt is recorded whether it succeeded or not.

**Affected files (likely):** `src/services/membership/subscription.service.ts`,
`src/lib/queue/workers/`, `src/services/invoice/invoice.service.ts`,
`src/services/notifications/reminders/`, `src/services/settings/`.

**Sub-tasks:**

- [ ] The due-for-renewal query, and the exactly-once guarantee under a concurrent second worker.
- [ ] Idempotency: an attempt key per subscription per period, so a retried job never double-charges.
- [ ] The dunning schedule as configuration — attempt count and spacing, not literals.
- [ ] Outcome handling per T48.4a AC4's four classes.
- [ ] The attempt ledger: every attempt, its outcome and its provider reference.
- [ ] Notifications: upcoming charge, charge failed, final notice, entered grace.

**Acceptance Criteria (AC):**

1. Given a subscription due for renewal, then exactly one charge is attempted — asserted with two
   workers racing the same subscription, not with a single-threaded run.
2. Given the same job delivered twice, then the second is a no-op and **the customer is charged once**;
   the attempt key is what makes this true, and it is asserted directly.
3. Given a successful charge, then an order and an invoice are produced through the existing pipeline
   and the period extends from the **original** end date (D48.3).
4. Given a soft decline, then the configured retry schedule applies and the customer is notified once
   per attempt, not once per job.
5. Given the retries exhausted, then the subscription enters grace under D48.2 — reduced access, not
   immediate cut-off — and expires only at the end of grace.
6. Given a hard decline, then no retries occur and the customer is asked for a new mandate.
7. Given any attempt, then it is recorded with its outcome and provider reference, whether it
   succeeded or not — a failed charge that leaves no trace cannot be supported.
8. Given a charge attempted for an amount, then it equals the plan price at the time of renewal, and a
   price change since purchase is applied only per the documented rule, never silently.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 and AC2 with real concurrency rather than a timer
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1 and AC2 are the money-losing pair. Force the interleaving with a barrier — the
first side announces AFTER its write returns and the second starts on that announcement. `setTimeout`
orders nothing, and four tests in this suite have already passed for a timing reason rather than the
property they assert.

**Risks / edge cases:** **#573 is the cautionary tale and it is still open** — two concurrent refunds
both call the provider because the read is outside the transaction. Do not reproduce its shape here:
the decision to charge and the record that it happened must not be separated by a window another
worker can enter.

---

### T48.4c — The customer's control of their own mandate `effort:M` · deps: T48.4a, T48.4b

**Goal / why:** automatic billing that a customer cannot see or stop is the thing that generates
chargebacks and complaints to a regulator. This is the surface that makes the recurring charge
legitimate.

**Personas:** 📊 Product · 🔒 Security · ⚖️ Legal

**Current state:** nothing. The account area exists (`src/routes/account/`) and is where this belongs.

**Target state:** the customer can see that a membership renews automatically, on what date, for how
much and with which card as the provider describes it; can replace the mandate; and can turn automatic
renewal off without cancelling the membership they have already paid for. An upcoming charge is
announced before it happens, not after.

**Affected files (likely):** `src/routes/account/`, `src/controllers/account/`,
`src/services/membership/subscription.service.ts`, `src/services/notifications/reminders/`.

**Sub-tasks:**

- [ ] The account surface: next charge date, amount, and the provider's display hint.
- [ ] Replace the mandate — a customer-present flow reusing T48.4a.
- [ ] Turn auto-renewal off, distinct from cancelling the subscription.
- [ ] The advance notice before each charge, through M41's reminder mechanism.

**Acceptance Criteria (AC):**

1. Given an active auto-renewing membership, then the account surface states the next charge date and
   amount before it happens.
2. Given auto-renewal turned off, then the membership runs to its paid end date and does not renew —
   turning it off is not a cancellation and does not shorten what was bought.
3. Given a replaced mandate, then the old provider-side token is revoked (T48.4a AC7) and the next
   charge uses the new one.
4. Given an upcoming charge, then advance notice is sent once at the configured lead time, through
   M41's mechanism rather than a second scheduler.
5. Given another customer's subscription id, then every one of these endpoints refuses — asserted per
   endpoint, because ownership on a money surface is not a thing to assume.
6. Given auto-renewal turned off and then on again before the end date, then no duplicate charge and no
   lost period results.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC5 enumerated per endpoint
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 is the distinction customers actually complain about when a system gets it wrong,
and it is easy to implement as a cancellation by accident.

---

## Notifications sweep (🔔)

| Trigger                           | To the customer                                      | To ops         | Task   |
| --------------------------------- | ---------------------------------------------------- | -------------- | ------ |
| Membership purchased              | Standard order confirmation, plus welcome            | New member     | T48.1c |
| Membership granted                | You have been given membership, and what it includes | Audit record   | T48.1d |
| Approaching expiry                | Reminder at the configured offsets                   | —              | T48.3c |
| Entered grace                     | Access continues; here is how to renew               | —              | T48.3c |
| Expired                           | Access has ended; here is how to return              | —              | T48.3c |
| Renewed                           | Confirmation with the new end date                   | —              | T48.3c |
| Allowance nearly depleted         | Warning at the configured threshold                  | —              | T48.3c |
| Membership revoked by an operator | Notified, with a reason                              | Audit record   | T48.1d |
| Charge due in N days              | Advance notice: date, amount, card                   | —              | T48.4c |
| Charge failed, retrying           | What failed and when the next attempt is             | —              | T48.4b |
| Charge failed, final              | Ask for a new card; grace has begun                  | Failed renewal | T48.4b |
| Mandate revoked or card replaced  | Confirmation of what will now be charged             | —              | T48.4c |
| Auto-renewal turned off           | The paid period still runs to its end date           | —              | T48.4c |

The advance notice (T48.4c AC4) is not a courtesy. A recurring charge a customer did not see coming is
the one that becomes a chargeback, and a chargeback costs more than the renewal was worth.

**Explicit "no notification" decisions:** an individual quota consumption; an entitlement check; a
subscription cache invalidation; a **successful** recurring charge beyond the invoice it already
produces — a member who chose automatic renewal did so to stop hearing about it.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-48.1 — Recurring card billing and dunning:** explicitly deferred by #116 unless the owner
  brings it in. It is a substantial subsystem — retries, failed-payment sequences, card updates — and
  should not be smuggled in as part of renewal · target M48 follow-up · effort XL.
- **IDEA-48.2 — Trials and promotional offers:** deferred by #116. A trial is a subscription with a
  different price and an end date, so the model supports it and the product rules do not exist yet ·
  target M48 follow-up · effort M.
- **IDEA-48.3 — Gift memberships:** buy for someone else. The order pipeline handles the purchase; the
  recipient flow is the work · target M48 follow-up · effort M.
- **IDEA-48.4 — Tiered plans with upgrade and downgrade proration:** the category constraint makes
  "one active per category" natural, and moving between tiers mid-period is a proration question ·
  target M48 follow-up · effort L.
- **IDEA-48.5 — Member-only pricing:** the CustomerGroup mapping in T48.1d already reaches the price
  engine; making it a headline benefit is a product decision · target M48 · effort S.
- **IDEA-48.6 — Early-access windows as a first-class scheduling concept:** T48.2b gates them; a
  general "visible to tier X from date Y" would also serve M46's block-level conditions · target M46
  follow-up · effort M.
- **IDEA-48.7 — Membership reporting:** active members, churn, lifetime value, grace conversion rate.
  M43's engine is the home, and the last of those is the one that says whether grace works · target
  M43 · effort M.
- **IDEA-48.8 — Organisation memberships:** the precedent carries `organization_id` on its
  subscription. With M33's organisations, a company-held membership covering its people is a natural
  extension · target M33 follow-up · effort L.
- **IDEA-48.9 — Entitlement-aware search ranking:** members' content ranked for members rather than
  merely visible. Needs T48.2a's batch resolution in the search path · target M17 follow-up ·
  effort M.
- **IDEA-48.10 — Physical membership benefits:** free shipping, priority handling — entitlements that
  reach the shipping and order engines rather than only content · target M48 follow-up · effort M.

## Decisions taken

### D48.1 — Both axes already exist. M48 composes with M33 and introduces NO third scoping concept.

The open question was "per person or per organisation", and the answer is that the codebase already
answers it — on both axes, shipped in M33:

```
RoleAssignment(userId, roleId)                    // a global role, no organisation
Membership(userId, organizationId, roleId?)       // a role held IN one organisation
   @@unique([userId, organizationId])
```

The owner's case decides the semantics and it is already the implemented one. A person who manages one
shop and buys from another holds a `Membership` in each with a different role, and
`capabilitiesForContext` **REPLACES** the caller's capabilities with what their role grants in the
organisation they are acting in — never a union. Carrying shop A's powers into shop B is exactly what
an additive model would allow, and it is the bug this design exists to prevent. `instance:manage` is
the one capability that survives the switch, for the reason recorded beside it: without it a holder
who switches into an organisation cannot switch back or repair anything, which is a lock-out rather
than a boundary.

So a purchased membership carries a lifecycle — `status`, `expiresAt` — modelled on M33's
`Membership`, and an entitlement composes with capabilities rather than duplicating them. **No new
scoping column, no third axis, no parallel permission concept.** It does not write an M33
`Membership` row; that is D48.5, which this sentence's earlier wording made ambiguous.

One consequence worth stating because it will be met: a global admin who is not a member of
organisation X cannot act _inside_ X. They act at the root context, where they see everything, or they
hold `instance:manage`. If an instance ever needs "a global admin may act as any organisation without
membership", that is a NEW decision against M33, not something M48 may quietly add.

**Folded into:** T48.0a AC5-AC8, T48.1a AC7.

### D48.2 — Grace gives REDUCED access: what was already reachable stays, new content does not.

Owner decision, 2026-08-30. Full access makes grace a free extension, which is what the renewal
decision below is written to prevent; no access makes grace a renewal window rather than a grace
period, and the customer experiences it as an outage.

Reduced is specific, not a vague middle: content the member could reach **before the expiry** stays
reachable; content published **after** it does not. That is enforceable from the publication date
against the expiry date, needs no per-item bookkeeping, and it is explainable to a customer in one
sentence.

**Folded into:** T48.2b AC6-AC9.

### D48.3 — A renewal extends from the ORIGINAL end date, not from the renewal date.

Not doing this is precisely what turns grace into a free extension: a member who renews on day 10 of a
30-day grace would otherwise gain 30 days they did not pay for, and the incentive is then to always
renew late.

Extending from the original end date means the paid period is continuous and a late renewal buys the
same amount of time it always did. The one exception is a lapse long enough that the original end date
is far in the past — beyond a configurable threshold the membership is treated as NEW and starts from
the renewal date, because selling somebody a period that is already over is not a renewal.

**Folded into:** T48.2c AC6-AC9.

### D48.4 — Membership is real, purchased through the order pipeline, and renews automatically by card.

**Decided by the owner 2026-09-01, closing T48.0a.** All three parts #116 asked for, answered
together.

**Membership is a real product direction**, not a hypothesis. This document's own first risk was that
everything below could be built on one; it cannot be now.

**It is purchased through the existing order pipeline** — the same orders, the same payment
providers, and since M40 the same invoices and credit notes. T48.1c AC3's refusal of a parallel
payment path stands and is now the load-bearing rule of the milestone, because the precedent's
membership revenue sits outside every report its main pipeline provides.

**And it renews automatically by card.** The owner deliberately brought back the recurring billing
#116 had deferred. This is the part that widens the milestone: the payment provider contract has no
stored mandate and no off-session charge today, so T48.4 adds them — behind the interface, with the
offline provider refusing rather than pretending, and with no card data stored here.

**What this binds, replacing the conditional wording written before the answer existed:**

- T48.1c is **built**, not recorded as deferred (T48.0a AC1).
- T48.3c's renewal is **automatic**, not manual and operator-initiated (T48.0a AC2 is inverted by this
  decision — the document says "unless brought in", and it was brought in).
- T48.4a, T48.4b and T48.4c exist because of this decision and for no other reason.
- Operator granting (T48.1d) survives alongside it. A granted membership simply has no mandate, which
  is a state T48.4b's sweep must skip rather than treat as a failed charge.

**The two things this decision does NOT change**, so nobody re-opens them: grace still gives reduced
access (D48.2), and a renewal still extends from the original end date (D48.3). Automatic renewal makes
D48.3 matter more, not less — charging on the renewal date while extending from it would give away a
free period on every cycle.

### D48.5 — A purchased membership is a `Subscription`. Activation writes NO M33 `Membership` row.

Raised by the M48 lane 2026-09-01, decided the same day. T48.1a AC7 and D48.1's prose both read, taken
literally, as though a purchased membership WAS an M33 `Membership` row, while T48.1b defines
`Subscription` in full and never mentions one. Both were load-bearing, so the ambiguity had to be
closed rather than resolved silently by whoever implemented first.

**It is a `Subscription`.** It carries `status` and `expiresAt` because M33's lifecycle shape is proven
and worth copying, it hangs off `userId`, it is organisation-scoped through the ordinary
`scoped-tables.ts` mechanism, and it introduces no new scoping column and no parallel permission
concept. That is everything D48.1 actually asked for.

**Why the literal reading is wrong, concretely.** An M33 `Membership` row is not inert. Five services
read that table: `membership-admin.service.ts` lists and counts it (the operator's member list and
member counts), `invitation.service.ts` treats an existing row as "already a member",
`grant-sweep.service.ts` sweeps it, `acting-organization.ts` resolves capabilities from it, and
`privacy/export-bundle.ts` renders it. Writing one per paying customer would put every customer into
the organisation's member list and silently redefine "member" from an operator concept into one that
also means "has bought something". D48.1's own closing line says a change to M33's meaning is a NEW
decision against M33, not something this milestone may add — so the reading that changes M33 is the
one this decision was already forbidding.

**This must be enforced, not documented.** The failure mode is not today's code; it is somebody later
adding the `Membership` write as a helpful convenience. T48.1c's activation effect carries a test
asserting that activating a subscription creates NO `Membership` row, with the reason beside it.

**And the `Subscription` is a person's data.** It reaches `personal-data.ts` like every other model,
and `privacy/export-bundle.ts` includes it — a subscriber asking what is held about them must be told
about their subscription.

## Risks & open questions

**Every question this section carried has been answered.** They are kept with their answers rather
than deleted, because a reader who finds only the answer cannot tell whether the alternative was
considered or never noticed.

1. ~~This is the one milestone that could be built entirely on a hypothesis.~~ **Answered: D48.4** —
   membership is confirmed as a real direction, paid, purchased through the order pipeline, and
   automatically renewing. Nothing below rests on a guess any more.
2. **The precedent built a parallel payment path**, and the consequence is that its membership revenue
   sits outside every report, invoice and tax treatment its main pipeline provides. T48.1c AC3 is the
   explicit refusal — and since M40, "the pipeline" includes issuing an invoice per charge.
3. **The precedent's quota is a mutable float.** This repository has settled that question twice — the
   wallet and the stock ledger — and T48.3a follows them: append-only, derived, integer, reconcilable.
4. **T48.2b is where the milestone is won or lost.** Search and the sitemap are where gated content
   leaks, because they are built from different queries than the read path. AC6's generated test over
   the route table is worth more than any individual assertion. M47 added a sitemap contributor
   registry (`src/services/seo/sitemap/registry.ts`), which is now one more place a gate must reach.
5. **Entitlement must be part of the page cache key** (T48.2c AC4), or M46's shared page cache serves
   member content to non-members. **M46 has landed**, so this is a regression to write against real
   code rather than a forecast, and it is a disclosure bug, not a performance one.
6. **The recurring charge is the new highest-risk surface, and #573 is the warning.** That open defect
   — two concurrent refunds both calling the provider because the read sits outside the transaction —
   is the exact shape T48.4b must not reproduce. Money leaves the building here.
7. ~~What does entitlement do during grace?~~ **Answered: D48.2** — reduced access: what was already
   reachable stays, new content does not.
8. ~~Does a renewal extend from the original end date or from the renewal date?~~ **Answered: D48.3** —
   from the original end date. D48.4 makes this matter every cycle rather than occasionally.
9. ~~Is membership per person or per organisation?~~ **Answered: D48.1** — it composes with M33's two
   existing axes and introduces no third scoping concept.
