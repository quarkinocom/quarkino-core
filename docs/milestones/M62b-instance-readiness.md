# Milestone M62b — Instance Readiness (task breakdown)

**Status:** ✅ **APPROVED by the owner, 2026-09-04.** Ready to dispatch. No feature code written yet.
**Round:** post-M42 programme, round C. **Split from M62 on 2026-09-04.**
**Sibling:** `docs/milestones/M62a-locale-readiness.md`.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Why this is its own milestone

M62 was scoped as _"what a second instance needs before it can be sold"_ and came out XL. Its two
halves share nothing but the phrase "white-label": M62a is locale — one subject, one kind of
expertise, one set of tests. **This half is the other five tasks**, which have nothing to do with
each other except that a second customer asks for all of them on the first day.

That is not a criticism of the grouping; it is the reason to split. A milestone whose tasks share a
subject can have a thesis and a shared test strategy. This one cannot, and pretending otherwise
produced an XL estimate that hid five independent medium risks inside one number.

Task ids are **unchanged** — `T62.1`, `T62.4`, `T62.6`, `T62.7`, `T62.8` — so every existing
reference still resolves.

---

## Recap

**From:** `OrganizationSetting` is a fully-declared model with one reader. One payment provider
charges real money. There is no way to stand up a demo. The admin panel would have to hardcode its
onboarding. A buyer of a digital product cannot re-download it in the product.

**To:** the overrides a tenant actually gets, a second gateway that proves the seam is real, a demo
instance a salesperson can open, a first run that teaches itself, and a buyer's own library.

**Effort:** L — 5 tasks: 1 S · 2 M · 2 L.

**Depends on:** M29 (the payment provider seam), M33 (organisations), M34 / #153 (the settings
override classification), M18 + M29 T29.15 (download grants), M31 (the panel that consumes the
tour), M42 (factories the demo command reuses).

---

## Entry criteria

- [ ] Worktree provisioned; database and Redis allocated; harness green and naming this lane's
      database.
- [ ] Rebased onto `origin/main`; `prisma generate` + `migrate deploy` re-run.
- [ ] 🔴 **`node scripts/vendor/renderer.mjs` run in the worktree.** `vendor/` is gitignored and
      nothing in `npm ci` fetches it, so without this six invoice-render tests fail with an ENOENT
      inside a font parser — which reads as a regression in whatever you last edited. Found the hard
      way by the M60 lane, 2026-09-05.
- [x] **The gateway is chosen: ZarinPal** (owner, 2026-09-04). **No account is needed to start** —
      the sandbox takes any UUID as `merchant_id` and only the host changes. Protocol, port mapping
      and the six hazards: `docs/payments-zarinpal.md`.
- [x] Owner approval of this breakdown — **given 2026-09-04**.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against broken code, the break
   recorded in `docs/mr/<branch>.md`.
2. The **ten-command gate** green locally, each command unpiped with its own exit code read.
3. 🔴 **No second mechanism anywhere.** Every task here is a second implementation behind an existing
   seam. Where a task needed a new code path, the merge request says which seam gained a capability
   that **all** its implementations share — never a special case for the new one.
4. Every new model has walked the full registry checklist, including a **row factory** in
   `organization-leakage-matrix.test.ts` where `scopingColumns()` yields it.
5. 🔒 Nothing here lets one instance's configuration read or write another's. Asserted, not assumed —
   this is the milestone whose entire subject is per-tenant divergence.
6. Every new endpoint declares a rate-limit tier; anything that mints a capability or spends money is
   `metered` with a one-line reason. `en` and `fa` catalogues carry every new message key.

---

## D62.1 — the settings overlay: adopt it broadly, keep `commerce` denied (Q62.1, answered)

**Owner's decision, 2026-09-04: option 2 of the three #674 sets out.**

Every `*-settings.ts` reader moves onto `resolveSettingValue`, and the `commerce` group stays in
`INSTANCE_ONLY_GROUPS` with its written reason from #153 intact.

**Why this is the standard answer and not the compromise it looks like.** The real defect #674
reports is not that `commerce` is denied — that is a recorded decision with a reason. It is that
**ten readers ignore the overlay by accident**, so the classification in `setting-overrides.ts` is
not actually the place the answer lives, however much it claims to be. Option 2 makes the
classification authoritative: after it, a key is instance-only because the table says so, never
because a reader forgot the overlay existed.

Option 3 — splitting the `commerce` group — stays available and gets cheaper, not more expensive,
once option 2 has landed: the split then changes a classification rather than eleven readers.
`setting-overrides.ts` warns in its own words against _"carving a per-key exception INTO a denied
group"_, so when a real tenant asks for a per-tenant close window, the honest move is still to split
the group and not to except the key.

---

## Task dependency order

```
T62.1  settings overlay (#674)   ── independent; the one with a decision behind it
T62.4  a second real gateway (#2) ── independent; needs sandbox credentials to start
T62.7  onboarding tour (#8)       ── independent
T62.8  /me/downloads (#1)         ── independent
T62.6  demo data (#28)            ── LAST, deliberately: its value is that it exercises the other four
```

**Effort roll-up:** T62.1 M · T62.4 M · T62.6 S · T62.7 M · T62.8 L.

---

## 🟡 The payment seam anticipates redirect gateways but not their return step

`PaymentStartResult.kind` (`src/services/payments/providers/types.ts:34`) already includes
`"redirect"`, with the comment _"most bank gateways"_ — so #2's claim that a provider is one file is
nearly true. What is missing is the shape an Iranian gateway actually uses: the customer returns on a
**browser redirect carrying unsigned query parameters**, and the server then makes its own
**verify** call. The only inbound route today is `POST /webhooks/payment/:providerKey`, which is
signature-verified and confirms by ref — a push, not a pull. See T62.4.

---

### T62.1 — The per-organisation override, decided and then made true (#674) `effort:M` · deps: Q62.1

**Goal / why:** `OrganizationSetting` is a fully-declared model with one reader. Every white-label
justification that says "and a tenant can override it" is currently false for every group except
notifications. The issue is not "wire up the missing reader" — it is a product question, and it has
been left standing as an assumption inside at least one shipped milestone's reasoning.

**Personas:** 🎨 Product · 🏷️ White-label · 🔒 Security · 🏗️ Architecture

**Current state:** `resolveSettingValue` (`setting-resolution.ts`) exists and is correct.
`notification-settings.ts` is its only consumer. `commerce-settings.ts`, `auth-settings.ts`,
`media-settings.ts`, `seo-settings.ts`, `security-settings.ts`, `report-settings.ts`,
`workflow-settings.ts`, `case-settings.ts`, `engagement-settings.ts`, `ugc-settings.ts` and
`site-identity.ts` all read the instance row directly. `INSTANCE_ONLY_GROUPS` denies `commerce`
deliberately, with a written reason from #153.

**Target state:** whichever of the issue's three options the owner picks, made true and made
**checkable** — no reader is instance-only by accident.

**Affected files (likely):** `src/services/settings/setting-resolution.ts`, `src/services/settings/setting-overrides.ts`,
the eleven `src/services/settings/*-settings.ts` readers plus `site-identity.ts`,
`test/unit/setting-overrides-coverage.test.ts` (the derived enumeration),
`docs/milestones/M50-money-traceability.md` (F50.3)

**Sub-tasks:**

- [ ] Record the decision in `setting-overrides.ts`, where the classification lives.
- [ ] Move every reader onto `resolveSettingValue`, or give it a doc comment saying why not.
- [ ] A test **per reader** that an override is actually served.
- [ ] The re-classification case: a key the instance keeps must be refused on the way out too.
- [ ] Correct `order_close_after_days`'s doc comment and `M50-money-traceability.md` F50.3.

**Acceptance Criteria:**

1. **Given** the three options, **then** the owner's choice is recorded with its reason in
   `setting-overrides.ts`.
2. **Given** any settings reader, **then** it either resolves through `resolveSettingValue` or its doc
   comment says why it deliberately does not. A **derived** test enumerates the readers and fails on
   one that does neither — a hand-written list is the defect this issue is about.
3. **Given** an overridable key, **then** a test asserts the organisation's override is served **by
   that reader**, per reader. The existing coverage proves the resolver works, not that anything
   calls it.
4. 🔒 **Given** a key the instance keeps, **then** the override is refused on the way **out** as well as
   on the way in, for every reader — so a key re-classified as instance-only stops honouring
   overrides that were already stored.
5. **Given** the decision, **then** `order_close_after_days` and `M50-money-traceability.md` F50.3 are
   corrected, so the milestone record does not preserve a justification that was never true.
6. **Given** a reader under load, **then** the overlay does not turn one settings read into N queries
   per request — measured, because the honest version of this change touches every hot path.

**Definition of Done:**

- [ ] All ACs verified; AC 3 has a test **per reader**, not one test for the resolver
- [ ] AC 2's enumeration is derived from the filesystem or the group registry, never typed out
- [ ] 🔒 AC 4 present
- [ ] Green gate; no AI trace

**Test notes:** The enumeration in AC 2 is the load-bearing test and it must be **derived** — read the
readers off the filesystem or the group registry, never type the list. A hand-written list is exactly
the artefact whose drift produced this issue. AC 3 is one test per reader, and they are not
interchangeable with a resolver test: the resolver already has coverage and the resolver was never the
part that was broken. AC 6 is a query-count assertion around a representative hot path.

**Risks / edge cases:** `setting-overrides.ts` warns explicitly against carving a per-key exception
into a denied group — _"the kind of subtlety this table exists to avoid"_. If the answer is that some
commerce rules are per-tenant, **split the group**; do not except a key.

---

### T62.4 — A second gateway that really charges (#2) `effort:M` · deps: none

**Goal / why:** M29 built a provider port, a gateway-agnostic ledger, encrypted method credentials
and a generic webhook. Only Stripe charges money through it. **A seam with one real implementation is
a hypothesis.** This task is the experiment, and its deliverable is as much "the seam holds" as it is
"a second gateway works".

**Personas:** 💳 Finance · 🔒 Security · 🌐 API

**Current state:** `src/services/payments/providers/types.ts` declares the port;
`stripe.provider.ts` and `offline.provider.ts` implement it; `registry.ts` registers them.
`PaymentStartResult.kind` already includes `"redirect"` — _"most bank gateways"_. The only inbound
route is the **signature-verified** `POST /webhooks/payment/:providerKey`.

**Target state:** one real redirect-based gateway implemented as `providers/zarinpal.provider.ts`
plus a registry line — **and whatever the seam turns out to be missing**, added to the port rather
than to the provider.

**Reference: `docs/payments-zarinpal.md`.** The protocol, the port mapping, the error codes worth
handling by name, and six hazards — of which two are worth naming here because a lane will meet them
before it meets the acceptance criteria:

- 🔴 **`code: 101` means SUCCESS.** Verify answers `100` once and `101` on every later call for the
  same transaction. Treating `101` as an error turns a double-click into a customer who paid and has
  no order. It is also a **gift**: the gateway itself distinguishes first-verify from re-verify, so
  AC 3 is implementable rather than inventable.
- 🔴 **`request` takes a `currency` of `IRR` or `IRT`; `verify` specifies rials.** Mixing them
  produces `-50`, _"amounts values is not the same"_, which reads like tampering and is a unit bug.

And one that changes what this task delivers: **ZarinPal documents no `refund`** — only a
thirty-minute reverse. `refund` is not optional on the port. See the reference and Q3 below.

**Affected files (likely):** `src/services/payments/providers/zarinpal.provider.ts` (new),
`src/services/payments/providers/types.ts`, `src/services/payments/providers/registry.ts`,
`src/routes/webhooks/payment.routes.ts`, `docs/payments-zarinpal.md`,
`src/i18n/messages/{en,fa}/payments.ts`

**Sub-tasks:**

- [ ] Implement the port over the gateway's REST API.
- [ ] The **return step**: an unsigned browser redirect back, followed by a server-to-server verify.
      This is the gap; design it as a port capability, not a provider special case.
- [ ] Credentials through the existing secret-box, never a new environment variable.
- [ ] Refund and its `RefundReference`, since `refund` is not optional on the port.
- [ ] A written statement of which port members the gateway cannot implement, and what that means.

**Acceptance Criteria:**

1. **Given** a payment started with the new provider, **then** `startPayment` returns
   `kind: "redirect"` with a `redirectUrl` and a `providerRef` recorded in `PaymentTransaction`.
2. 🔒 **Given** a customer returning on the redirect, **then** the transaction is confirmed **only**
   after a server-to-server verify against the gateway — never on the query parameters, which are
   attacker-controlled. A test forges a "successful" return for an unpaid order and asserts it is
   refused.
3. **Given** a duplicated return (double-click, browser back), **then** confirmation is idempotent and
   one payment is recorded.
4. **Given** a refund, **then** the gateway's own reference is returned and stored, so a
   reconciliation can join on it (#677's requirement, and it is not optional on the port).
5. **Given** a refund retried after a crash, **then** the idempotency key derived from the claim
   prevents a second payout — the `refund-claim.ts` mechanism, exercised against a second provider
   rather than only Stripe.
6. **Given** the provider does not support mandates, **then** `supportsMandates` is `false` and the
   subscription path refuses it with a clear error rather than failing at charge time.
7. **Given** the new provider, **then** **no file outside `providers/` and the registry changed** —
   or, if one did, the merge request says which port capability was missing and why it belongs to
   every provider. This is the seam's own test.
8. **Given** currency, **then** `supportsCurrency` is implemented honestly and a checkout in an
   unsupported currency does not reach the gateway.

**Definition of Done:**

- [ ] All ACs verified against the gateway's sandbox; which sandbox, recorded
- [ ] 🔒 AC 2 is the security property of this task and is sabotage-verified
- [ ] AC 7's answer stated either way
- [ ] Rate-limit tier for the return route declared; it is `webhook`-shaped but **not**
      signature-keyed, so say what it is keyed by
- [ ] Green gate; no AI trace

**Test notes:** Unit against recorded provider responses for the code table, including `101` twice and
each named error code. Integration for the redirect round trip and for the signature-verified webhook.
The seam's health is itself an assertion: a test that the Stripe provider is unchanged, because a
second implementation that forced the first to bend has found a real defect worth reporting rather
than absorbing.

**Risks / edge cases:** trusting the return's query parameters is the classic redirect-gateway
vulnerability and it is trivially exploitable. The return route is reachable by anyone with an order
id, so it must be idempotent, rate-limited and non-disclosing.

---

### T62.7 — `/me/onboarding` and the tour as content (#8) `effort:M` · deps: none

**Goal / why:** keeping the first-run tour as content means it is editable, translatable and
per-instance without a frontend deploy — which is the entire white-label argument applied to
onboarding.

**Personas:** 🎨 Product · 🌍 i18n · 🏷️ White-label

**Current state:** no onboarding surface exists. The content engine, the entry i18n resolution and the
feature-flag registry all exist and are what this task composes; there is no `tour` content type and
no per-user progress record.

**Target state:** a `tour` content type whose steps are entries, per-user progress, and
`/me/onboarding` returning the localised tour plus that progress.

**Affected files (likely):** `prisma/schema.prisma` (the progress record), `prisma/seed/content.ts` (the `tour` type),
`src/routes/account/me-onboarding.routes.ts`, `src/services/content/*` (the localised read),
`src/services/features/*` (the flag check for AC 4)

**Sub-tasks:**

- [ ] The `tour` content type and its step entries, seeded like any other content type.
- [ ] Per-user progress, keyed **by step key** so a re-authored tour behaves as AC 6 declares.
- [ ] The endpoint, resolving locale through the existing content i18n path (AC 1).
- [ ] The feature-flag filter that omits steps pointing at disabled surfaces (AC 4).
- [ ] The empty-tour answer: an empty tour, not a 404 (AC 3).

**Acceptance Criteria:**

1. **Given** a locale, **then** `/me/onboarding` returns the tour in it, falling back exactly as every
   other content read falls back — through the existing i18n resolution, not a second one.
2. **Given** a user who completed a step, **then** progress persists and is returned; completing an
   already-complete step is idempotent.
3. **Given** an instance with no tour authored, **then** the endpoint returns an empty tour and the
   panel renders nothing. Not a 404, and not an error.
4. **Given** a step referencing a surface the instance has disabled by feature flag, **then** it is
   omitted — a tour that points at a feature the instance does not have is worse than no tour.
5. 🔒 **Given** another user's progress, **then** it is unreachable; progress is scoped to the actor.
6. **Given** the tour changed after a user completed it, **then** the contract says what happens —
   progress by step key, and a new step is incomplete. Written down, not emergent.

**Definition of Done:**

- [ ] All ACs verified; AC 1 through the existing i18n path, asserted structurally
- [ ] AC 4 present — it is the one that makes this white-label rather than merely translatable
- [ ] Green gate; no AI trace

**Test notes:** Endpoint tests for the locale fallback, the empty instance and the actor scoping. AC 4
needs a fixture with a step aimed at a disabled feature — without it the filter is untested and the
task is merely a translated tour. AC 2's idempotence is asserted by completing a step twice and
reading progress back.

**Risks / edge cases:** keying progress by step **id** rather than step key is the shortcut, and it silently
resets every user's progress the first time the tour is re-authored. AC 6 exists to force the
decision; the key is what makes the declared answer implementable.

---

### T62.8 — The buyer's library and re-download (#1) `effort:L` · deps: none

**Goal / why:** M29 T29.15 shipped the model and the hook; M18 shipped gated downloads. A buyer of a
digital product still has no in-product way to get their file again — it depends on the emailed link.

**Personas:** 🎨 Product · 🔒 Security

**Current state:** M29 T29.15 shipped the digital-product model and its post-purchase hook; M18 shipped
gated downloads with single-use, IP-bound, expiring grants. Nothing joins the two: a buyer's only
route to their file is the emailed link.

**Target state:** `/me/downloads` listing a buyer's entitlements, and a download route reusing M18's
single-use, IP-bound, expiring grant.

**Affected files (likely):** `src/routes/account/me-downloads.routes.ts`, `src/services/media/download-grant.service.ts`
(M18's), `src/repositories/order/order.repository.ts` (the entitlement query),
`src/services/authz/catalog.ts` if the entitlement read needs a declared permission

**Sub-tasks:**

- [ ] The entitlement query — what this buyer bought that is downloadable.
- [ ] `/me/downloads`, paginated through the baseline contract.
- [ ] The download route **reusing** M18's grant issuance rather than a second grant type.
- [ ] The declared answer for a refunded or reversed order's entitlement.

**Acceptance Criteria:**

1. **Given** a buyer with a completed digital order, **then** `/me/downloads` lists exactly their
   entitlements, paginated through the list contract like every other list.
2. 🔒 **Given** another buyer's entitlement id, **then** the download is refused with the same response
   a non-existent one gets — no existence disclosure.
3. **Given** a re-download, **then** a **fresh** grant is issued; an old grant is never re-served, and
   the count of issues is recorded.
4. **Given** a refunded or cancelled order, **then** the entitlement is not listed and a download is
   refused — with the rule for a partially refunded order written down.
5. **Given** an expired grant, **then** the buyer can obtain a new one from the library; expiry is not
   a dead end.
6. 🔒 **Given** a rate limit, **then** grant issuance here is `metered` and bounded per actor — this is
   an endpoint that mints capabilities.
7. **Given** the same file entitled through two orders, **then** it appears once with both sources, or
   twice with a stated reason. Decided, not accidental.

**Definition of Done:**

- [ ] All ACs verified
- [ ] 🔒 AC 2 and AC 6 reviewed together — this surface is a capability mint behind a list
- [ ] Rate-limit tier declared with its reason
- [ ] Green gate; no AI trace

**Test notes:** Integration, and the security cases are the point: another buyer's entitlement must be
unreachable, an expired grant must be refused, and a grant must not be reusable. Reuse of M18's
machinery is asserted structurally — a second grant implementation is the failure mode, and it is
easier to see in a test than in a diff.

**Risks / edge cases:** AC 4's partial-refund rule is a product decision that will otherwise be made
by whoever writes the query first.

---

### T62.6 — `dummy`, a demo instance somebody can open (#28) `effort:S` · deps: best last

**Goal / why:** the same factories that make test fixtures can stand up a convincing demo. It is
listed as S and it is — **provided it runs last**, because its real value is that it exercises every
other task in this milestone end to end.

**Personas:** 🎨 Product · 🛠️ DX · ⚙️ DevOps

**Current state:** the test factories exist and produce coherent records; nothing assembles them into a
runnable instance. `prisma/seed/` seeds reference and configuration data, not a shop with orders in
it.

**Target state:** a command that populates an empty instance with a coherent shop: catalogue, media,
orders across the workflow's states, customers, content, and a working admin login.

**Affected files (likely):** `scripts/demo/dummy.mjs` (or the equivalent under `scripts/`), `test/factories/**`,
`docs/endpoints/INVENTORY.md` (read by AC 1), `package.json` (the command)

**Sub-tasks:**

- [ ] The environment and non-empty-database guards, written **first** (AC 2).
- [ ] Composition over the existing factories — no second set of builders.
- [ ] A seeded PRNG so two runs match (AC 3).
- [ ] Reserved-domain emails and non-credentials throughout (AC 4).
- [ ] The inventory walk that fails on an empty admin surface (AC 1).

**Acceptance Criteria:**

1. **Given** an empty database, **then** the command produces an instance where every admin surface
   has something to show — asserted by walking the generated endpoint inventory and failing on a
   surface that returns an empty list.
2. 🔒 **Given** the command, **then** it refuses to run against a database that already has real data,
   and refuses outside an explicitly demo-flagged environment. A demo seeder that can run in
   production is a data-loss tool.
3. **Given** two runs, **then** the output is deterministic given a seed, so a demo can be reproduced.
4. **Given** the generated data, **then** no credential in it is a real one and every generated email
   is on a reserved domain.
5. **Given** the command, **then** it uses the existing factories; a second set of fixture builders is
   the failure mode.

**Definition of Done:**

- [ ] All ACs verified; AC 1 derived from the inventory, not a hand-written list of surfaces
- [ ] 🔒 AC 2 sabotage-verified — remove the guard and watch the test refuse to let it through
- [ ] Green gate; no AI trace

**Test notes:** Integration against a scratch database: run, walk the inventory, assert no surface is
empty. AC 2 is the one to sabotage — remove the guard and the test must refuse to let it through,
because a demo seeder that can run against real data is a data-loss tool rather than a convenience.

**Risks / edge cases:** AC 2 is the whole risk. Everything else is convenience.

---

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-62b.1 — Split the `commerce` settings group.** The successor to D62.1, and only when a real
  tenant names a key. Cheaper after T62.1 than before it. · effort M
- **IDEA-62b.2 — Provider health and automatic failover.** Once there are two real gateways, "the
  gateway is down" becomes an answerable question. Adjacent to M41's channel breaker and to M61
  T61.3, which solves the same problem for automation providers — all three should share one shape.
  · effort M
- **IDEA-62b.3 — A white-label install acceptance test.** #535's first bring-up was meant to be
  _"the first real execution of the white-label install path"_. That should be a repeatable check
  rather than a one-off observation. · effort M
- **IDEA-62b.4 — `UploadPolicy` per organisation.** The model has no `organizationId`, so a tenant
  cannot have its own upload policies. Not a defect today, and the next thing a second customer
  asks for. · effort M

---

## Risks & open questions

1. ✅ **Q62.1 answered — option 2, per D62.1.**
2. ✅ **Answered — ZarinPal, and it needs no account to start.** The sandbox is the same API on
   `sandbox.zarinpal.com` with any UUID as the merchant id. A **real** merchant account is needed
   only to prove the two deployment facts that sandbox cannot: server-IP allow-listing (`-10`) and
   callback-domain matching (`-14`).

   🔴 **And the first day of reading its document already produced AC 7's answer: ZarinPal documents
   no `refund`.** It has a **thirty-minute reverse** (`-63`) and nothing else, so a customer returning
   a product a week later cannot be paid back through this provider at all. `refund` is not optional
   on the port and its return is not optional either (#677). The three honest options and the
   recommendation are in `docs/payments-zarinpal.md`; whichever is taken is **the milestone's actual
   finding about whether the seam is a seam**, and it belongs at the top of the merge request.

3. 🔴 **T62.4 AC 2 is the security property of this milestone.** Trusting a redirect gateway's return
   parameters is the classic exploit of that integration style, and the return route is reachable by
   anyone holding an order id.
4. 🔴 **T62.6 AC 2 is the other one.** A demo seeder that can run against a database with real data is
   a data-loss tool. It is sabotage-verified for that reason and for no other.
5. 🟡 **T62.1 touches every hot path.** Its AC 6 — the overlay must not turn one settings read into N
   queries per request — is what keeps an honest implementation from being a performance regression
   nobody attributes to it for a month.
6. **#535 (the stage box) is deliberately not in this milestone.** Its code shipped; what remains is
   provisioning a VPS and setting four CI variables, which is ops work and does not belong in a
   feature lane. It carries `status::ready` and its own note.
