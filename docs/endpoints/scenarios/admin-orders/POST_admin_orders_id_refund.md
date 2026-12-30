---
id: POST /admin/orders/{id}/refund
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: ["PATCH /admin/orders/{id}/status"]
settings: []
i18n: error messages only
notes: "🔴 #930 — the same missing actor as the status endpoint, here on the path that moves money. Latent today because the seeded requirement equals the route guard; live the moment an operator narrows it."
---

# POST /admin/orders/{id}/refund — giving money back, once

- **Tier:** 3 · **Auth:** admin (`orders.process`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## The endpoint is a workflow move; the money is an effect

`refundOrder` walks the order to `refunded` and everything financial happens in the transition's
effects — `guard.payment_settled`, then `pre.refund_payment`, then `effect.mark_refunded` and its
siblings. That is why the interesting behaviour is not in this handler.

## Acceptance criterion 2 holds, and it is not asserted here

The cap is explicit in `allocateRefundForOrder`, with the reasoning recorded beside it:

```ts
// The gateway only ever captured the CARD portion — `total − walletApplied` —
// so that is the ceiling a card refund may reach (M29 T29.17c).
const cardCaptured = Math.max(0, order.totalCents - order.walletAppliedCents);
const remaining = Math.max(0, cardCaptured - order.refundedCents);
return allocateRefund({ … }, Math.min(requestedMinor ?? remaining, remaining));
```

Both halves of AC2 are already covered — the card-portion ceiling and the never-exceeds-paid
arithmetic in `test/integration/claim-refund-accounting.test.ts` and `wallet-checkout.test.ts`, and
the no-double-refund property in `test/integration/admin-orders.test.ts` under _refunds a paid order
via Stripe (idempotent) and writes an audit row_. Referenced rather than re-asserted: the allocation
is one function and two tests of one rule disagree the day it changes.

What the scenarios here add is the endpoint's own contract — the refusals, the guard, and the trail.

## Two mechanisms answer "you cannot refund this"

Which refusal an operator sees depends on where the order is standing, and the two are not
interchangeable:

| the order                                           | refused by                           | status                           |
| --------------------------------------------------- | ------------------------------------ | -------------------------------- |
| in `pending_payment` — no edge to `refunded` at all | the **graph**, before any guard runs | 409, naming the reachable states |
| in `paid`, but with no `paymentIntentId`            | `guard.payment_settled`              | 422 `VALIDATION_FAILED`          |
| already refunded                                    | `guard.payment_settled`              | 422, `already_refunded`          |

`permitted()` and the graph resolution run at `transition.service.ts:179`, the guards at `:196`, so
the ordering is structural rather than incidental. S1 and S3 assert the two mechanisms separately
because a scenario that only checked "4xx" would not notice if the graph edge were added and the
guard then failed to run.

## 🔴 The missing actor, again (#930)

`postAdminOrderRefund` calls `refundOrder(request.params.id)` with no actor, and
`refundOrder(orderId, actor?)` falls back to `{ kind: "system" }`. `permitted()` runs _before_ the
guards, so the capability decision is skipped first.

The consequence is latent rather than live, and the distinction is worth stating precisely. The
seeded transition ships with `requiredCapability: "orders:manage"`, and the route guard is
`orders.process` under the same `orders` resource — so every admin who reaches the route already
satisfies the requirement and there is no default-install hole. It opens the moment an operator
narrows that capability, which is exactly what the engine is for; `legacy-aliases.ts` already carries
`order_refund_resolve:manage` as a separable grant.

Demonstrated by making the two paths indistinguishable: with the transition gated behind
`settings:manage`, an admin holding it and an admin lacking it both reach the payment provider and
fail there identically. The capability changed nothing about how far the request got.

| #   | Given / When                                                       | Then                                                                           | Class              |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------ |
| S1  | an order in `pending_payment`                                      | **409** — the GRAPH declines first, naming the reachable states; no guard runs | conflict           |
| S2  | an order already refunded                                          | 422, `already_refunded` — the guard is idempotent by refusal                   | conflict           |
| S3  | an order marked PAID but with no `paymentIntentId`                 | 422 — the guard requires a reversible payment, not just a status               | validation         |
| S4  | an unknown order id                                                | 404 `NOT_FOUND`                                                                | notfound           |
| S5  | no cookie; an admin without `orders.process`; a customer           | 401, 403, 403 — and the order unchanged                                        | unauth + forbidden |
| S6  | 🔴 the refund transition gated behind a capability the admin lacks | 403 — **skipped, #930** (today the check is skipped entirely)                  | forbidden          |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.

## 🔴 No second refund while one was sent and never answered (#9: F-099)

A refund the gateway never answered (`ERROR`: the request may have arrived) keeps its claim, so the
amount cannot be paid out twice. A second press then found nothing left to claim, the effect
answered "nothing to refund", and the move went through: the order became refunded on nobody's
knowledge that money had moved. The claim now refuses, under the order's row lock, while the order
has an `ERROR` attempt: **409** `refund_resolution.attempt_unanswered`, and the order does not move.
The operator finds out what happened and resolves the attempt at
`POST /admin/refund-attempts/{id}/resolve` first. Asserted in
`test/integration/order-refund-attempts.test.ts` (F-099): the gateway is asked once, and one attempt
row stands.

## A `PENDING` attempt holds the order too (#254)

An attempt nobody answered yet refuses a second refund as an `ERROR` does: **409**
`refund_resolution.attempt_in_flight` for its first 15 minutes, `refund_resolution.attempt_unanswered`
after. The order does not move and the gateway is not asked. The first caller is not held by its own.
Tested in `test/endpoint/admin/refund-attempts.test.ts`.

## An order that was paid twice (#79)

Paid, edited until it owed, and its balance paid online: two charges. Tested in
`test/integration/order-charges-refund.test.ts` and `test/integration/order-balance-online.test.ts`.

| #   | Given / When                                      | Then                                                                                                                                          | Class    |
| --- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| C1  | 🔴 a full refund                                  | one refund for each charge, the newest first, each with its own attempt and key                                                               | happy    |
| C2  | 🔴 the second refused after the first             | 502 `order_payment.refund_refused_in_part`; the first stays counted, the event says how much; a retry sends only the rest, under the same key | conflict |
| C3  | 🔴 the first refused                              | the second is not sent; nothing is counted                                                                                                    | conflict |
| C4  | 🔴 the second never answered                      | its claim stands, and nothing more is sent until a person decides                                                                             | conflict |
| C5  | 🔴 two at one moment                              | each charge is refunded once                                                                                                                  | conflict |
| C6  | 🔴 a balance paid between the refund and the move | 409 `common.changed_since_read`; asked again, both are back                                                                                   | conflict |

## What a gateway that does not give back answers (#79)

502 `order_payment.refund_refused` when it says no and nothing went back; `order_payment.refund_unanswered` when no answer came, after which the next press is 409 `refund_resolution.attempt_unanswered`. The order stays as it was, and the gateway's own words are in the attempt, never in the answer. Tested in `test/endpoint/admin/order-excess-refund.test.ts`.
