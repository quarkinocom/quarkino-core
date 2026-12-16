---
id: GET /me/downloads
auth: user
feature: "—"
test: test/endpoint/account/me-downloads.test.ts
dependsOn: []
settings: []
i18n: n/a — file names and order numbers, not copy
notes: "🔴 The bundle's 'Current state' is wrong: every acceptance criterion already had a test. This document says which, and what was actually missing."
---

# GET /me/downloads — scenarios

- **Auth:** user; the owner comes from the session and no request shape names a buyer
- **Test:** `test/endpoint/account/me-downloads.test.ts`, beside `test/integration/downloads-library.test.ts`

## 🔴 Audit first: the criteria were already covered

The issue's generated "Current state" says both endpoints are "reached only from elsewhere in the
suite". That is true and it undersells it: `test/integration/downloads-library.test.ts` is 539 lines
written **against these eight acceptance criteria**, and it covers every one of them by name —
including the tier assertion read from the generated spec, the identical-404 comparison made against
the other body rather than against 404, and the allowance asserted over the stored row after a
re-issue.

This is the T30.8 shape, and the rule from that bundle applies: **reference the coverage, do not
duplicate it.** Two tests of one rule disagree the day the rule changes, and the one that is not
maintained is the one that gets believed.

So this document points at what already exists and the endpoint file adds the layer the flow file
does not have: the **status-class matrix**. The integration file buys a product through a real
checkout, which is the right way to prove the flow and the wrong way to ask what happens on
`?pageSize=101`. The endpoint file seeds grants directly and works through validation, pagination
bounds, the empty set, both unauthenticated shapes, the leak surface over the raw body, and the rows
the flow file has no reason to build — a vanished asset, a lead grant, a guest's order.

| Criterion                                  | Where it is proved                                                                                                          |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| AC 1 — the two 404s are identical          | integration: _answers another buyer's entitlement id exactly as an invented one_; extended here to four causes              |
| AC 2 — a mint kills the previous link      | integration: _mints a fresh link and kills the previous one at that instant_, _refuses the previous token after a re-issue_ |
| AC 3 — the allowance survives a re-issue   | integration: _does NOT reset the purchase's allowance_, _refuses a mint once the allowance is spent_                        |
| AC 4 — an expired link is re-mintable      | integration: _re-mints a link for an expired entitlement_; the listing half is asserted here                                |
| AC 5 — refunded vanishes, partial does not | integration: both, through the real order workflow; the endpoint's own half is asserted here                                |
| AC 6 — a file bought twice appears twice   | integration: _lists a file bought twice TWICE_; asserted here over seeded orders too, because it is a **list** contract     |
| AC 7 — a guest's order reaches no library  | integration: _gives a guest's order to no library at all_; extended here to the mint                                        |
| AC 8 — metered on the mint, not the list   | integration: _declares the mint metered and the list not_                                                                   |

## What the list is, and what it is not

One row per purchased file per order. The same file bought twice is two rows, because each purchase
carries its own allowance and its own expiry and collapsing them would have to pick one. A row whose
asset has vanished is still listed, with a null file name: the buyer still owns what they paid for,
and the operator reading the same list is the person who can put the file back.

Three exclusions, and they are three different rules that happen to look alike from outside: a
**revoked** grant (what a refund leaves behind), a grant with **no order** (M18's lead grants, which
belong to an email address rather than to an account), and an order with **no `userId`** (a guest's,
which is scoped to the account and never to the email snapshot).

## 🔴 The leak assertion is held by the schema, not by the mapper

`downloadListResponseSchema` declares its properties, so Fastify strips anything the mapper adds.
The sabotage run makes the consequence concrete: adding `tokenHash` and `email` to
`describeEntitlement` left the PII scenario **green**, because the serialiser removed them on the
way out. Only breaking the schema as well turned it red.

That is worth writing down rather than treating as a pass. The mapper is where a careless change
happens, the schema is what saves it, and a reader who assumes the scenario is testing the mapper
would be wrong. The same assertion on the UGC surface in this lane means something quite different,
because every response there is `additionalProperties: true` and no net exists beneath it.

## Scenarios

| #   | Given / When                                                         | Then                                                                                     | Class      |
| --- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| S1  | Two entitlements on two orders                                       | 200; newest first; each row carries its order number, allowance, expiry and file name    | happy      |
| S2  | A **different input**: `pageSize=1` then page 2                      | one row per page, and `total` describes the whole set rather than the page               | list       |
| S3  | 🔴 Another buyer's entitlements exist alongside                      | absent, by id and by order number (AC1's list half)                                      | ownership  |
| S4  | 🔴 A grant on an order with no `userId` (AC7)                        | absent — the scope is the ACCOUNT, never the email snapshot                              | ownership  |
| S5  | 🔴 A lead grant with no order at all                                 | absent — a library is a record of purchases                                              | ownership  |
| S6  | 🔴 A revoked grant (AC5's endpoint half)                             | absent; the row is still in the table                                                    | happy      |
| S7  | 🔴 An order carrying `refundedCents` with its grants unrevoked (AC5) | listed — the declared rule, and the one the operator can see and fix                     | happy      |
| S8  | 🔴 The same file bought on two orders (AC6)                          | two rows, each naming its own order and carrying its own allowance                       | list       |
| S9  | 🔴 An entitlement whose expiry has passed (AC4)                      | listed with `expired: true`, not hidden — hiding it is what would make expiry a dead end | happy      |
| S10 | 🔴 An entitlement whose asset row has gone                           | listed, `fileName` null, the rest intact                                                 | happy      |
| S11 | `page=0`, `pageSize=0`, `pageSize=101`                               | 400 `REQUEST_VALIDATION` naming the field                                                | validation |
| S12 | An account that has bought nothing                                   | 200 with the page meta, not a bare array                                                 | list       |
| S13 | No credentials, then a garbage token                                 | 401 twice, and no `details.fields`                                                       | unauth     |
| S14 | 🔴 The whole serialised body                                         | no token hash, no email, no request ip, no storage key, no user id                       | pii        |

**Not applicable:** `forbidden` — ownership answers by absence, and there is no capability above a
session. `round-trip`, `conflict` — no write. `notfound` — the collection always exists; a missing
entitlement is the mint's 404, not the list's. `feature-gate`, `locale`. `ratelimit` — the list is
`authenticated-read`, deliberately not `metered`; the tier itself is asserted on the mint's document.
