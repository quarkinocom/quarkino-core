# Milestone M63 — Membership & Composition Depth (task breakdown)

**Status:** ✅ **DELIVERED, 2026-09-08.** All five tasks shipped, one commit each, on
`feat/m60-attachment-fields-and-m63`. T63.1 #521 · T63.2 #522 · T63.3 #475 · T63.4 #518 · T63.5 #526.

**What was found, rather than built:**

- **T63.1's expected gap is not there.** AC 3's risk note says nothing in the schema forces a
  customer-group row to end with the subscription, and a member price that outlives the membership
  is a money defect that looks like a working feature. It does end — `expireSubscription` releases
  through `releasePlanCustomerGroup`, `revokeMembership` releases directly, and both bust
  entitlements in the same call. The chain is now asserted end to end through the PUBLIC price path.
- 🔴 **T63.3 AC 8 found a real defect exactly where it said to look.** The layout assembler drops a
  hidden container and its nested rows go with it, so the `layout` tree looked right — but the flat
  `blocks` list is a SECOND surface and the child was still in it, content and all.

**Deviations, each with its reason in the code and in the commit:**

- **T63.2** — the shared rule GREW a refusal rather than being bent to fit. A block's window is not
  an early-access window: early access is a timing privilege over content that becomes public
  anyway; a schedule is closed to everybody outside it. Reusing `earlyAccessUntil` would have made a
  scheduled block visible early to any member holding that key.
- **T63.3 AC 9** — a shorter TTL where a schedule exists, not a boundary in the cache key. A key
  carrying the boundary makes every READ compute it, and a reader whose clock crossed it mid-request
  would miss the entry its own write just made.
- **T63.5** — the entitlement-registry surface guard was replaced rather than extended: it asserted
  a key's surface is one of three WORDS, and a word cannot enforce anything. Each surface now names
  a read path that must exist and must apply it.

**Approved by the owner, 2026-09-05.** Every decision in this document was answered; the breakdown
itself was approved with the other seven of its round.
**Milestone:** `M63 — Membership & Composition Depth` (GitLab milestone id 464)
**Issues:** #475, #518, #521, #522, #526 — **five.**
**Closed during breakdown:** #474 (global blocks) — **declined by the owner, 2026-09-05**; see D63.5
and the closing note on the issue. The need it names is already met by `SINGLETON` content types and
`GET /content/singletons/:key`, which the owner reached independently while three designs for it were
being weighed.

---

## Recap — the goal, from → to

**The thesis.** Five of these six issues are the **same question asked in five places**:

> **who may see this, and from when?**

- **#475** — a block that appears and disappears on dates
- **#522** — "visible to tier X from date Y", as a first-class concept
- **#521** — a price only members get
- **#526** — free shipping and priority handling only members get
- **#518** — a trial: this price, for this long

The sixth, **#474 (global blocks)**, is a different question — one block instance reused across many
pages — and it deliberately reintroduces a risk this codebase decided against once.

**From.** The question already has **one good answer** — `content-gate.ts`'s `isVisible`, which takes
an item, a reader's entitlements and a moment, and refuses three ways. It reaches **entries and
nothing else.** Blocks have no visibility mechanism at all. The price engine reaches members through
a different road entirely (customer groups). Shipping and orders **know nothing about entitlements**:
a grep for `entitlement` across `src/services/shipping/` and `src/services/order/` returns one
comment.

**To.** One visibility rule, reaching more than entries; blocks that can be gated and scheduled; and
the two member benefits that live outside content — a price and a delivery — reachable by the same
vocabulary rather than by five private mechanisms.

**Effort:** L. **Dependencies:** none blocking. #474 touches M46's layout models and is otherwise
independent of the other five.

---

## What the code says — read before planning

### F1 — 🟢 The general answer already exists. It just does not reach anything but entries.

```ts
export function isVisible(item: GatedItem, entitlements: ResolvedEntitlements, at: Date): boolean;
```

Three refusals, in the order they are cheapest to answer: the item requires an entitlement the reader
lacks; the item is inside an early-access window and the reader has no early-access entitlement; the
reader is in **grace** and the item was published after their expiry (D48.2).

**#522 asks for a general "visible to tier X from date Y". This is it.** What it is not is _general_:
`GatedItem` is `{ data, publishedAt }` and both declarations are read out of an entry's `data` JSON
by string key (`ENTRY_ENTITLEMENT_FIELD`, `ENTRY_EARLY_ACCESS_FIELD`). Nothing that is not an entry
can present itself to this function.

### F2 — 🔴 #475 names the wrong mechanism, and the difference matters

#475 says _"M16's content scheduling is the mechanism."_ M16's scheduling is a **worker sweep that
flips `Entry.status`** when `scheduledPublishAt` / `scheduledUnpublishAt` fall due — the schema's own
comment says so: _"a worker sweep flips status when these fall due."_

That is a **state-change** mechanism, and it works for entries because an entry has a status that
means something on its own. **A block has neither a status nor a lifecycle** — it is a fragment of a
page. Applying M16's shape to blocks means:

- a worker touching thousands of block rows to express what a date comparison answers for free;
- a **window between the due moment and the sweep** during which the page is wrong;
- and a stored flag that can disagree with the dates beside it, which is a second source for one fact.

`content-gate`'s `earlyAccessUntil` is the other shape — **evaluated at read time, from the dates
themselves, with nothing stored and nothing to fall out of step.** That is the right mechanism for a
block, and choosing it is what unifies #475 with #522 instead of leaving them two features.

### F3 — 🟢 #521 is largely built already, and its own text says so

`MembershipPlan.customerGroupId → CustomerGroup` (T48.1d), and `price.service.ts:84` resolves the
caller's customer group and prices with it (`resolveCustomerGroup(input.userId)`). The sale-rules
vocabulary already carries a `customerGroups` condition (`sale-rules/types.ts:34`), and
`tax-context.service.ts` reads the same group for tax exemption.

So a member-only price is, today: give the plan a customer group, write a sale rule targeting that
group. **The issue agrees** — _"the CustomerGroup mapping in T48.1d already reaches the price engine;
making it a headline benefit is a product decision."_

**So T63.1 is a verification task**, and it is worth doing rather than closing on sight, because the
chain has four links and nobody has asserted it end to end.

### F4 — 🔴 #518's premise is wrong: a subscription has no price to differ

#518 says _"A trial is a subscription with a different price and an end date, so the model supports
it."_ `Subscription` carries **no price**. It points at a plan, and `MembershipPlan`'s own comment
explains where the price lives:

> _"The catalogue entry whose price is this plan's price. The price lives there, in the machinery
> that already handles currency, tax, price lists and coupons."_

There is nowhere on a subscription to put "a different price", and putting one there would undo a
deliberate decision — the plan has no price precisely so that plan pricing inherits currency, tax,
price lists and coupons instead of reimplementing them. D63.4 resolves this.

### F5 — 🔴 #526 is the expensive one, and the registry already priced it

`entitlement-registry.ts` states the rule this milestone must obey:

> _"An operator can invent a plan, a category and a price. They cannot invent an entitlement, because
> an entitlement is only meaningful if some read path enforces it — and read paths are code. A key
> with no enforcement behind it is a plan that promises something the server never checks."_
>
> _"A seventh key would mean a seventh gate, and adding one is a change to this file AND to the path
> that enforces it — which is the coupling that keeps the two from drifting apart."_

The five keys today are `content.read`, `content.early_access`, `media.download`, `album.download`,
`catalog.view`, and `EntitlementSurface` is `"content" | "media" | "catalog"`.

**#526 (free shipping, priority handling) needs a fourth surface and real gates in the shipping quote
and the order pipeline** — neither of which has ever seen an entitlement. That is the honest cost,
and the registry's own comment is what makes it visible before the work starts rather than during it.

### F6 — #474's risk is named in two places already

M46 chose **one-time copy** semantics for layout deliberately (T46.2a), and M52's T52.9 AC 2 says in
as many words: _"this issue must not quietly introduce the shared-instance behaviour #474 exists to
consider separately."_

So #474 is not a feature request that happens to be risky — it is **the deliberate reopening of a
decision two milestones took the other way**, and it must land as such.

---

## Technical research

| Finding                                                                                                                                                                                                                                                                                                                                                                             | What it decides                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The conventional split for scheduled visibility is **state changes are swept, presentation windows are evaluated on read**. A swept flag needs an owner, a lifecycle and a reconciliation for the gap between due-time and sweep; a read-time window needs none of those and cannot fall out of step with the dates it is derived from.                                             | D63.1, and it is the reason F2's correction is not a preference.                           |
| Shared-instance content (one block, many pages) conventionally fails not on the sharing but on **deletion and unexpected reach**: an editor changes a "footer promo" without knowing it appears on ninety pages, or deletes it and empties them. The mitigations that work are making the sharing _visible at the point of editing_ and refusing the delete while references exist. | D63.5 — the live link is the feature; the guard is that it is never invisible.             |
| Trials are conventionally modelled as **a promotional price on the first period** rather than as a distinct subscription kind, because a trial that is its own entity duplicates every rule the real thing has — renewal, grace, cancellation, tax.                                                                                                                                 | D63.4, and it fits F4: the price machinery is where this project already put plan pricing. |
| The recurring defect in trial implementations is **repeat eligibility** — the same person taking the same trial again by cancelling and re-subscribing, or across two accounts with one card.                                                                                                                                                                                       | T63.4 AC 3 and AC 4.                                                                       |

---

## Decisions

### D63.1 — Visibility is evaluated **at read time**. Nothing is swept.

A block's window is compared against `now` when the page is composed. No worker, no stored flag, no
gap between due-time and sweep, and no second source that can disagree with the dates.

This overrides #475's stated mechanism (F2). M16's sweep stays exactly where it is and keeps doing
what it is right for: flipping an **entry's status**, which is a state change with its own meaning.

### D63.2 — One visibility rule, generalised — not a second one for blocks

`isVisible` becomes callable on anything that can present an entitlement key, a window and a
published moment. `GatedItem` stops meaning _an entry's `data` blob_ and starts meaning _a thing with
a declaration_, with entries supplying theirs exactly as they do now.

**The alternative is the failure this codebase already names:** #114's argument, quoted in the
registry's own header — _"a gate checked in four places is a gate with four bugs."_ A block gate
written beside the entry gate is the second of those four.

### D63.3 — A block's declaration lives in a **typed column**, not in its `data` JSON

Entries carry theirs in `data` because an entry's `data` is user-defined content and the gate fields
ride along in it. A block's `data` is _validated against its block type's fields_ — so a gate stored
there would be a field every block type must declare, or an undeclared key inside validated data.

Typed columns on `EntryBlock`: the required entitlement, the visible-from and visible-until moments.
A column can be indexed, a JSON key inside validated content cannot be, and the composition read is
the hottest path this milestone touches.

### D63.4 — ✅ A trial is a **promotion on the first charge**, and eligibility is the **user**

F4: a subscription has no price to differ, and the plan's price lives in the catalogue on purpose. A
trial is therefore the plan, taken at a promotional price for its first term, expressed in the
machinery M55 built for exactly that — and everything else about it (renewal, grace, cancellation,
tax) is the ordinary subscription's, unduplicated.

What the milestone adds is not a model. It is **the rules**: who is eligible, once, and what happens
at the end of the trial term.

#### ✅ D63.4a — Eligibility is `userId`, and the second account is **accepted, in writing**

**Answered by the owner, 2026-09-05.**

Cancel-then-retake is closed by the user id and is the case that actually recurs. **Two accounts with
one card is accepted for now**, and the position is written down rather than left as a gap somebody
later reads as an oversight.

**The reasoning, because it is what makes the decision reviewable later:**

**This is an economics problem, not a security one.** The cost of abuse is one trial period. The cost
of a guard being wrong is **a real customer told they are not eligible, who does not know why** — which
costs support time and burns trust, and is the more expensive failure of the two.

And **the abuse rate is unknown**, because no trial exists yet. Building a guard against a number
nobody has seen is the same mistake D64.5a declines to make about notification volume: **look at the
numbers first.**

Tightening later is cheap. `User.phone` is already unique and verified — it is the sign-in identifier
M54 deliberately left alone — so adding it to the rule is one extra condition, not a migration.

#### 🔴 D63.4b — Record who took a trial, even though nothing is refused

The one thing that **must** be built now, and it is not a guard.

Every trial grant is recorded against the account that took it. Then in three months the question
_"how many people opened a second account for a second trial"_ is **answerable by counting**, and the
decision to tighten — or not to — is made from a number.

**Without that record the same question returns in six months with the same absence of an answer.**

### D63.5 — ✅ Global blocks are **declined**. The need is met by a singleton the storefront fetches.

**Owner's decision, 2026-09-05.** Not because the need is unreal — editing ninety copies of a footer
promo is a genuine cost — but because it is **already answered**, by a mechanism built for it:

```
ContentTypeKind.SINGLETON   // "exactly one entry (header, footer, site-settings)"
GET /content/singletons/:key   ·   Cache-Control: public, max-age=60
```

One entry, fetched by key wherever the storefront renders it. **One place to edit, every page updated,
zero backend work, and the read is already cached.**

**`LayoutTemplate` was checked and does not answer it.** `scoped-tables.ts` says why: it is _"a
reusable page SHAPE … the pages built FROM it are scoped"_ — applying a template **copies** structure
into the entry, so ninety pages get ninety independent copies again.

**The decisive observation:** this is **not a per-page editorial choice.** The banner appears on
_every_ product page — a template-level fact and a design decision, not something an editor picks page
by page. A mechanism for expressing "these ninety and not those thirty" is machinery for a choice
nobody is making.

And declining keeps **M46 T46.2a's one-time copy intact** — the decision M52's T52.9 AC 2 was
explicitly told not to overturn quietly.

**What the approach gives up, recorded so it is not rediscovered:** placement moves from the editor to
the storefront (correct, for a banner on all pages); **nothing records the dependency**, so deleting
the singleton warns nobody that ninety pages render it — mitigated by treating singletons as
non-deletable, emptied rather than removed; and it is all-or-nothing.

**What remains genuinely unbuilt** is an editor choosing, per page, from a library of reusable pieces.
Nobody has asked for it — it was assumed while designing an answer. IDEA-63.5.

### D63.6 — ✅ #526 gets a fourth surface, and **priority means the queue's default order**

Per the registry's own rule (F5): a key and the read path that enforces it land in the same change, or
the plan promises something nothing checks.

#### Free shipping

Sits on the shipping quote, and is the straightforward half.

#### ✅ Priority handling — answered by the owner, 2026-09-05

The question was what it actually _does_, because **nothing in this system orders a fulfilment queue**
— and per the registry's own words, a key with no enforcement is exactly what that file exists to
prevent.

It turns out there is a queue and its ordering is declared:

```
order-admin.service.ts:40   orderListContract.resolve(query)
  "The contract resolves the sort, the date ranges and the page in one call, and refuses an
   unsupported sort … rather than quietly ignoring it."

order.repository.ts:253     orderBy: orderBy ?? { createdAt: "desc" }      ← today's default
```

**So priority is a flag on the order that joins the fulfilment list's DEFAULT sort:**

```
orderBy: [{ priority: "desc" }, { createdAt: "desc" }]
```

Not merely an available sort the operator may choose — that would mean _"members come first if
somebody decides they should"_, which does not deliver the benefit. The default is what delivers it,
and for a shop with no memberships the column is uniform and the sort is a **no-op**, so it costs
nothing.

**This satisfies the registry's rule properly:** the entitlement sets the flag when the order is
placed, and the flag changes what an operator sees first. That is a real read path enforcing a real
key.

#### 🔴 And what it does **not** promise, which must be said in the entitlement's own description

**Priority means "seen sooner", not "shipped sooner".** If an operator works from a printed sheet, or
from a saved view with its own sort, the flag has no effect on them. The description an operator reads
when adding this to a plan must say that, or the shop sells a promise larger than the mechanism.

---

## Entry criteria

- [ ] Worktree provisioned; databases and Redis allocated; harness green and naming this lane's database.
- [ ] Rebased onto `origin/main`; **`npm ci`, `prisma generate` and `node scripts/vendor/renderer.mjs`
      all re-run** — three artefacts live outside the tree, and each, when stale, presents as somebody
      else's feature being broken.
- [ ] Owner approval of this breakdown, and of **D63.4** (a trial is a promotion, not a model) and
      **D63.5** (global blocks reopen M46's one-time-copy decision) specifically.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against deliberately broken code, the
   break recorded in `docs/mr/<branch>.md`.
2. The ten-command gate green locally — each command unpiped, its own exit code read, **and nothing
   else running on the box**.
3. 🔴 **There is exactly one visibility rule.** A structural test asserts it. A block gate written
   beside the entry gate is the defect `entitlement-registry.ts`'s own header names.
4. 🔴 **Every entitlement key added in this milestone has a read path that enforces it, in the same
   commit.** A key without a gate is a plan promising what the server never checks.
5. 🔴 **No stored flag expresses a schedule.** Windows are compared at read time; the only swept state
   in this area remains `Entry.status`.
6. 🔒 **A gate that cannot evaluate refuses.** The one deliberate fail-open in `content-gate.ts` — an
   undeclared key reading as public — is documented there with its reason; anything added here that
   fails open states its own reason or fails closed.
7. No AI trace.

---

## Task dependency order

```
T63.1  Verify member-only pricing (#521)     ── independent, small, and may close an issue
T63.2  Generalise the visibility rule (#522) ── the spine
   └── T63.3  Block visibility (#475, #522)  ── deps T63.2
T63.4  Trials (#518)                         ── independent
T63.5  Physical benefits (#526)              ── independent; the fourth surface
```

**Effort roll-up:** S×1 · M×3 · L×1 → **M–L**. #474's task was removed when it was declined.

---

### T63.1 — Member-only pricing: verify the chain, then close or close the gap `effort:S` · deps: none

**Goal / why:** F3 says this is largely built. The chain has four links —
plan → customer group → price resolution → sale rule — and **nobody has asserted it end to end.** A
capability that works by four separate mechanisms happening to line up is one refactor away from not
working, and nothing would fail.

**Personas:** 🧪 test · 🛒 commerce · 📝 documentation

**Current state:** `MembershipPlan.customerGroupId → CustomerGroup`; `price.service.ts:84`
`resolveCustomerGroup(input.userId)`; `sale-rules/types.ts:34` carries a `customerGroups` condition;
`tax-context.service.ts:131` reads the same group for tax exemption.

**Acceptance Criteria:**

1. **Given** a plan mapped to a customer group and an active subscriber, **then** an end-to-end test
   proves that subscriber sees a member price on a product with a group-targeted sale rule — through
   the **public** price path, not by calling the resolver directly.
2. **Given** a non-subscriber, **then** the same product prices at the ordinary price. Both halves
   asserted; the first alone proves nothing.
3. 🔴 **Given** a subscription that **lapses**, **then** the member price stops applying, and the
   moment it stops is the same moment the entitlements stop. If the customer-group assignment
   outlives the subscription, this AC fails and **that is the gap this task exists to find.**
4. **Given** a member in **grace**, **then** the pricing behaviour is declared and tested. D48.2 says
   a lapsing member keeps what they could already reach; whether a price is such a thing is a
   decision, and it is made here rather than inherited from whatever the code happens to do.
5. **Given** the four links, **then** the merge request draws the chain explicitly, so the next reader
   does not re-derive it.
6. **Given** anything genuinely missing, **then** it is built here or filed — never left inside a
   closed #521.

**Definition of Done:**

- [ ] All ACs verified; ACs 1–3 by integration tests through the public path.
- [ ] #521 closed with the chain written out, or its residue filed and linked.
- [ ] No AI trace.

**Risks:** AC 3 is the one likely to fail. Nothing in the schema forces a customer-group assignment to
end with the subscription, and a member price that outlives the membership is a money defect that
looks like a working feature.

---

### T63.2 — 🔴 One visibility rule, general enough to be reused `effort:L` · deps: none

**Goal / why:** the milestone's spine. `isVisible` already answers "who may see this, and when"; it
just cannot be asked about anything but an entry.

**Personas:** 🏗️ architect · 🔒 security · 🧪 test

**Current state:** `isVisible(item: GatedItem, entitlements, at)` with
`GatedItem = { data: unknown; publishedAt?: Date | null }`, and both declarations read out of an
entry's `data` by string key.

**Target state:** the same three refusals, over a declaration any caller can present.

**Acceptance Criteria:**

1. **Given** the refactor, **then** the three refusals behave **identically** for entries: same
   entitlement check, same early-access window, same grace boundary. The existing tests pass
   unchanged, asserted **before** anything new is added.
2. **Given** a caller that is not an entry, **then** it can present a declaration and be answered.
3. 🔴 **Given** the finished code, **then** there is **exactly one** implementation of the visibility
   decision, asserted by a structural test. This is #114's argument, quoted in the registry's own
   header: _a gate checked in four places is a gate with four bugs._
4. **Given** the entry path, **then** it still reads its declaration from `data` — the generalisation
   changes who may ask, not how entries answer, so no migration and no content change.
5. 🔒 **Given** an undeclared entitlement key, **then** it still reads as **public**, and the doc
   comment still carries the reason: a typo would otherwise make content permanently unreachable with
   no error, indistinguishable from the gate working. This deliberate fail-open must survive the
   refactor **with its comment**, or the next reader will "fix" it.
6. 🔒 **Given** `entitlementSql` (the query-level restriction used by search and product listing),
   **then** it stays consistent with `isVisible`. Two instruments answering one question must not be
   able to disagree — and the file's own comment already explains why both exist.
7. **Given** the generalised signature, **then** it does not require a caller to supply an entry-shaped
   object. A `data: unknown` parameter that non-entries must fake is the refactor not having happened.

**Definition of Done:**

- [ ] All ACs verified; AC 1 by the existing suite passing before new behaviour lands; AC 3 by a
      structural test.
- [ ] Sabotage: give blocks their own copy of the decision and watch AC 3 fail.
- [ ] No AI trace.

**Risks:** the generalisation can go one step too far into a "visibility engine" both callers bend to.
AC 3 asks for **one implementation**, not one abstraction.

---

### T63.3 — Blocks that can be gated and scheduled `effort:M` · deps: T63.2

**Acceptance Criteria:**

1. **Given** a block with a visible-from moment in the future, **then** it is absent from the composed
   page until that moment — **evaluated on read**, with no worker involved (D63.1).
2. **Given** a block with a visible-until moment in the past, **then** it is absent.
3. **Given** a block with neither, **then** it is present. Every existing block has neither, so
   **adoption is invisible until somebody schedules something** — asserted.
4. **Given** a block requiring an entitlement, **then** a reader without it does not receive it, and
   the block's absence does not leave a visible hole: the surrounding layout is coherent.
5. 🔒 **Given** a hidden block, **then** its content is not in the response at all — not present and
   flagged, not returned and hidden by the panel. A gate that ships the payload is not a gate.
6. **Given** the declarations, **then** they are **typed columns** on `EntryBlock` (D63.3), indexed
   where the composition read filters on them — not keys inside `data`, which is validated against
   the block type's own fields.
7. **Given** an admin composing a page, **then** they see scheduled and gated blocks **with their
   state**, because an editor who cannot see the block they scheduled cannot edit it.
8. **Given** a nested block inside a container row, **then** hiding the container hides its children,
   and the behaviour is declared and tested — a child visible inside a hidden parent is the failure.
9. **Given** the page cache, **then** a scheduled block's due moment does not serve a stale page past
   it. How that is achieved — a cache key carrying the next due boundary, or a shorter TTL where a
   schedule exists — is an explicit decision with its reason. **This is the AC most likely to be
   missed**, because everything works in a test with no cache.

**Definition of Done:**

- [ ] All ACs verified; AC 5 by asserting the payload's absence, AC 9 by a test with the cache warm.
- [ ] Sabotage: return hidden blocks with a flag and watch AC 5 fail.
- [ ] No AI trace.

---

### T63.4 — Trials and promotional offers `effort:M` · deps: none

**Goal / why:** D63.4 — a trial is the plan at a promotional price for its first term, not a new
model. What the milestone adds is the **rules**.

**Acceptance Criteria:**

1. **Given** a plan with a trial offer, **then** a first subscription charges the promotional amount
   for the first term and the ordinary amount thereafter — through the existing price and promotion
   machinery, **with no price column added to `Subscription`** (F4, D63.4).
2. 🔴 **Given** somebody who has already had this plan's trial, **then** a second trial is **refused**,
   and the check survives cancelling and re-subscribing. The recurring defect in trial systems is
   repeat eligibility, and cancel-then-retake is how it is exercised.
3. **Given** eligibility, **then** it is keyed on `userId` and **nothing broader** (D63.4a), and the
   doc comment records that two accounts with one card is **accepted for now**, with the reason: the
   cost of abuse is one trial period and the cost of a wrong refusal is a real customer who does not
   know why.
   3a. 🔴 **Given** any trial granted, **then** it is **recorded against the account that took it**, even
   though nothing is refused beyond AC 2 (D63.4b). This is what makes _"how many people opened a
   second account"_ answerable by counting in three months rather than by guessing again.
4. **Given** a trial that ends, **then** the subscription continues at the ordinary price **without a
   gap in entitlement** — the reader does not lose access for the moment between terms.
5. **Given** a trial that ends and the renewal charge **fails**, **then** the ordinary lapse path
   applies — grace, then expiry — with no trial-specific branch. A trial that has its own failure
   handling is the duplicated-rules outcome D63.4 exists to avoid.
6. **Given** a trial cancelled before it ends, **then** the declared behaviour applies (access to the
   term's end, or immediate), stated in the doc comment.
7. 🔒 **Given** a trial with a zero price, **then** the mandate requirement is an explicit decision:
   taking a card up front is what makes conversion work and is also what customers complain about. The
   answer is stated, not defaulted.
8. **Given** the tax treatment of a promotional price, **then** it flows through the existing tax
   machinery unchanged, asserted — a discounted first term is not a tax-exempt one.

---

### T63.5 — Physical benefits: the fourth surface `effort:L` · deps: none

**Goal / why:** free shipping and priority handling are entitlements that reach the shipping and order
engines. F5: those engines have never seen an entitlement, and the registry's own rule says the key
and its gate land together.

**Personas:** 🔒 security · 🛒 commerce · 🚚 shipping

**Current state:** five keys, three surfaces (`content | media | catalog`). A grep for `entitlement`
across `src/services/shipping/` and `src/services/order/` returns one comment and no code.

**Acceptance Criteria:**

1. **Given** the new keys, **then** each lands **in the same commit** as the read path that enforces
   it (D63.6). A key merged ahead of its gate is a plan promising what nothing checks.
2. **Given** `EntitlementSurface`, **then** the fourth value is added with the same discipline as the
   three: it names a read path, and `entitlement-registry.test.ts` still refuses a duplicate at boot.
3. **Given** an entitled member, **then** the shipping quote reflects the benefit and **names why** —
   a free line the customer cannot explain is a support ticket.
4. 🔴 **Given** a member whose subscription lapses **between quote and checkout**, **then** the
   entitlement is re-evaluated at the point it is applied, not carried from the quote. A benefit
   captured in a quote and honoured later is money given away by a stale read.
5. **Given** priority handling, **then** what it actually changes is **declared** — a flag on the
   order that the fulfilment queue orders by, or nothing. An entitlement whose effect is undefined is
   the failure the registry's header describes, arriving through the door marked "physical".
6. 🔒 **Given** an operator composing an order at the desk, **then** whether a member benefit applies
   is decided by the same rule as the storefront. Two paths to one answer is the shape M39's money
   powers were separated to avoid.
7. **Given** the existing EU-free-shipping rule, **then** it and a member benefit compose predictably,
   and which wins is declared. Two free-shipping reasons must not produce a negative line.
8. **Given** an order already placed, **then** a later lapse does not retroactively change it.

**Definition of Done:**

- [ ] All ACs verified; AC 4 by an integration test that lapses the subscription mid-flow.
- [ ] Sabotage: apply the entitlement from the quote rather than re-reading it, and watch AC 4 fail.
- [ ] No AI trace.

**Risks:** AC 7. Free shipping arriving from two directions is the kind of thing that produces a
negative shipping line in production and in no test.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-63.5: An editor choosing, per page, from a library of reusable pieces.** The one thing D63.5's
  answer does not cover — and nobody has asked for it; it was assumed while designing an answer to
  #474. The reasoning lives on that issue. · effort:L
- **IDEA-63.6: A "where is this used" view for any shared record.** D63.5 records that nothing tracks
  which pages fetch a singleton. The same question is asked of media, terms and entries, and answering
  it once would cover all of them. · effort:M
- **IDEA-63.3: Entitlement preview — "what would a Gold member see on this page?"** Once T63.2 is
  general, previewing as a tier is one parameter. It is also the fastest way to find a gate that
  fails open. · effort:S
- **IDEA-63.4: Win-back offers.** T63.5 builds trial eligibility; "you lapsed, here is a price to come
  back" is the same machinery with the eligibility rule inverted. · effort:M

---

## Risks & open questions

**Q63.1 — 🔴 D63.5: is reopening M46's one-time-copy decision approved?** Global blocks reintroduce
the live link that M46 chose against and M52 was told not to introduce quietly. The guards in T63.4
are what make it safe; the decision to take it is the owner's.

**Q63.2 — ✅ ANSWERED by the owner, 2026-09-05: the user, and the second account is accepted in
writing.** See D63.4a and D63.4b — the second is the one that matters, because it is what makes the
decision reviewable with a number in three months instead of guessed at again.

**Q63.3 — ✅ ANSWERED by the owner, 2026-09-05: priority joins the fulfilment queue's DEFAULT sort.**
There _is_ a queue and its ordering is declared — `orderListContract` refuses unsupported sorts — so
priority becomes `[priority desc, createdAt desc]` as the default, not merely an available sort the
operator may choose. The default is what delivers the benefit; an opt-in sort would mean _"members
come first if somebody decides they should"_. For a shop with no memberships the column is uniform and
the sort is a **no-op**.

That satisfies the registry's rule properly: the entitlement sets the flag, and the flag changes what
an operator sees first. **And what it does not promise must be in the entitlement's own description —
"seen sooner", not "shipped sooner"** — because an operator working from a printed sheet is
unaffected. See D63.6.

**R63.1 — T63.3 AC 9 (the cache) is the one that will be missed.** Scheduled visibility works
perfectly in every test that has no cache, and the page cache is what makes a due moment arrive late
in production and nowhere else.

**R63.2 — T63.1 AC 3 may turn a verification task into a money bug.** If a customer-group assignment
outlives the subscription that granted it, member pricing outlives membership — a defect that looks
exactly like a working feature from every angle except the ledger.

**R63.3 — Four of these six issues want a new entitlement key.** The registry's rule is that each one
costs a gate. Counted honestly, this milestone's real size is in the gates, not in the plans.
