# T30.88 — Paying an order somebody else built

Closes #568.

Four endpoints: minting, listing and revoking a payment link, and recording money that arrived
somewhere other than the gateway. **16 scenarios, all passing, no skips.**

## The audit came first, and it changed the whole bundle

`test/integration/order-payments.test.ts` is not a sweep. It is a per-criterion pass over M39 T39.5,
23 scenarios deep, and it already carries **every one of this bundle's eight acceptance criteria**:

| AC                                                      | already asserted by                                                    |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1 — hash only, token returned once                      | `AC8 — only a HASH is stored…` (also pins the list's exact eight keys) |
| 2 — every payer refusal is the same refusal             | `AC5/AC7 — a wrong token and an expired one are indistinguishable`     |
| 3 — a link-paid order settles like a storefront one     | `AC1 — …the same transition a webhook drives`                          |
| 4 — the amount binding, per amount-changing path        | `AC1/AC2 — every amount-changing path invalidates the link, per path`  |
| 5 — idempotent, refuses more than owed                  | `AC2 — …settles once`, `AC3 — more than is owed is refused`            |
| 6 — the desk role does not hold the payments capability | `AC6/AC9 — it needs its own capability…`                               |
| 7 — `paidCents` derived; reconciliation reports drift   | `AC2/AC10 — paidCents is DERIVED…`, `AC5 — the reconciliation…`        |
| 8 — no card data on any path                            | `AC10 — no card data is accepted, transmitted or stored…`              |

The first draft of this bundle was 22 scenarios and re-asserted five of them. **Six of those scenarios
were deleted before this MR**, because two tests of one rule disagree the day the rule changes — and
one of the six was worse than that. The idempotency scenario was written
`expect([200, 201, 409]).toContain(status)` against an existing test that pins 201, the same
`transactionId` and a transaction count of one. A weaker second test of a rule is the one that stays
green when the rule moves.

One deleted scenario carried a **false justification**, which is the part worth recording. It claimed
the existing per-path binding test could not tell an invalidation-call design from a comparison-at-use
design. Reading that test shows two of its four paths are bare `prisma.order.update` calls — nothing
could have called an invalidation, and the link is refused anyway. The argument was wrong, and the
only way to find that out was to read the code the comment claimed to complement.

## What the existing coverage did not have

It tests the money. It contains **no 401 at all** — not one, across four endpoints that mint bearer
credentials and move money — no cross-order ownership case, no status-class check, and nothing that
enumerates the link states against each other. That is this bundle.

## 🔴 The finding: `paidCents` is derived by the _function_, and nobody was checking the _caller_

A coverage gap rather than a defect — the code is correct today.

`AC2/AC10 — paidCents is DERIVED` writes a wrong number into the column and then calls
`recomputePaidCents(orderId)` **directly**. That proves the derivation. It does not prove
`POST /admin/orders/{id}/payments` uses it.

Sabotage settles it. Replace the endpoint's `recomputePaidCents` call with
`existing.paidCents + input.amountCents` and a direct write — a handler that increments the column
rather than deriving it:

| Suite                                     | under the sabotage      |
| ----------------------------------------- | ----------------------- |
| `test/integration/order-payments.test.ts` | **23 passed, 0 failed** |
| the new scenario                          | red                     |

The reconciliation test stays green too: it calls `reconcilePaidCents()` directly and manufactures its
own drift. So a `paidCents` that silently drifts on every path other than this one would have shipped
with the entire M39 payment suite green — and the reconciliation command, the thing that exists to
catch exactly that, would have been the second casualty rather than the alarm.

**A test that calls the function proves the function, not the caller.** The derivation and the
endpoint that must use it are two facts; one of them was asserted.

## Sabotage — every 🔴 scenario, broken and watched to fail

| Sabotage                                                           | Reddened                                           |
| ------------------------------------------------------------------ | -------------------------------------------------- |
| the expiry comparison made unreachable                             | the four states — reports `expired: 'live'`        |
| `listPaymentLinks` revokes any link whose amount no longer matches | the four states **and** the row-untouched scenario |
| the mint route's `onRequest` changed from `deskProcess` to `view`  | the `orders.view` asymmetry, and the mint's 403    |
| `paymentLinkMintBodySchema` → `additionalProperties: true`         | the mint's two undeclared 400s                     |
| the endpoint increments `paidCents` instead of deriving it         | the derived scenario — and nothing else, anywhere  |
| `required` removed from `orderPaymentRecordBodySchema`             | the payments route's two undeclared 400s           |

Each applied at an anchor asserted unique, each restored with `git checkout -- <path>`, and the tree
verified clean between runs. Clean re-run afterwards: 16/16.

## 🔴 Four more undeclared 400s — #994

`POST /payment-links` answers 400 to a supplied `amountCents` and to `ttlHours: 0`; `POST /payments`
answers 400 to a missing amount and a missing method. Neither route declares 400. Added to #994, which
now stands at eighteen routes across this admin.

Not filed separately and not fixed here: the status is a contract surface, and #994 is the place it is
being counted.

## The small things, recorded rather than filed

- **`GET /payment-links` has no 404 and declares none.** The handler does no order lookup — it selects
  links by `orderId` — so an unknown order gets the same empty list as an order with none. Deliberate,
  and now asserted so it stays deliberate: it is the only refusal on these four endpoints the operator
  is not given a reason for, and the only one where a reason would confirm which order ids exist.
- **One cache directive, two identical payloads.** `GET /payment-links` sets
  `cache-control: private, no-store`; the `DELETE` returns the same `{ links: [...] }` from the same
  `listPaymentLinks` and sets nothing. There is no `no-store` anywhere under `src/plugins/`, so this is
  one line in one handler. They cannot both be right; both are harmless today because the payload
  carries nothing payable. Pinned on the GET rather than filed — the day the list grows a field, the
  protection needs to already be a property under test.
- **Three rights across four endpoints of one resource.** Reading is `orders.view`, minting and
  revoking are `order_desk.process`, recording money is `order_desk.payments.create`. Asserted as an
  asymmetry — one `orders:manage` actor reading 200 and refused 403 by both writes — because the
  property is the gap between them, and a test of either half alone cannot see it.

## Checks

| Command                                         | Result                                                     |
| ----------------------------------------------- | ---------------------------------------------------------- |
| `npm run typecheck`                             | clean — four tsconfigs, `tsconfig.test.json` included      |
| `npx vitest run test/endpoint/admin`            | 117 files · 3345 passed · 123 skipped · **3468** · 362.42s |
| `npx vitest run test/endpoint/_meta/`           | 21 files · 146 passed                                      |
| `npx prettier --check` over this branch's files | clean                                                      |
| `npm run gen:inventory -- --check`              | up to date — 749 endpoints, 684 documented                 |

Each its own command with its own log and its own `$?`, not a pipeline — `pipefail` is off in this
repo, so `cmd | tail` reports `tail`'s status and a failing suite can exit 0.

The base cross-checks against the other branch in this lane: 3468 − 16 = **3452**, and T30.87's run
on the same base gave 3495 − 43 = **3452**. Two branches, different commits, the same base count.

The regenerated inventory rows are a **separate commit** so they can be dropped without touching the
bundle. Its diff is exactly these four endpoints and nothing else — checked, because the same
regeneration on T30.87 produced thirty-two rows belonging to two other lanes, and carrying those is
what rule 1 exists to stop.

`perf: pending` in every front-matter. No benchmarks — the coordinator benches per area after merge.
