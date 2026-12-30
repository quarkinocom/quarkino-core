---
id: POST /admin/orders/{id}/payments/excess-refund
auth: admin
feature: "—"
test: test/endpoint/admin/order-excess-refund.test.ts
dependsOn: ["DELETE /admin/orders/{id}/lines/{lineId}"]
settings: []
i18n: error messages only
notes: "The amount is worked out under the order's lock and is never the caller's. The order stays paid."
---

# POST /admin/orders/{id}/payments/excess-refund — what a card paid above the total goes back

- **Tier:** 3 · **Auth:** admin (`orders.process`), and the capability of the workflow's own `refund` move
- **Test:** `test/endpoint/admin/order-excess-refund.test.ts`

An edit that brings the total of a paid order down moves no money: what the card paid above it stays at
the gateway. `POST …/refund` gives back everything and ends the order. This gives back the difference and
ends nothing (#79): the order keeps its state, its stock and its payment status, and the sale's figures in
the reports do not move, because what went back was no part of the sale (`pastTotalMinor`).

No body. The amount is `settlement.gatewayRefundableCents`, worked out again under the order's lock with the
claim, so an operator who presses on an old page gives back what is right now. Money a person took is not in
it: `POST …/payments/returns`. Nor is a charge of a gateway that gives nothing back: `settlement.handReturnableCents`, returned the same way.

| #   | Given / When                                              | Then                                                                                                                 | Class              |
| --- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 paid 1,000 by card, edited down to 600                 | 201 with 400; still `paid`; one attempt, one event, one audit row; list and page                                     | happy + round-trip |
| S2  | 🔴 two at one moment, and one after                       | 201 and 409 `order_payment.no_excess_held`; sent once                                                                | conflict           |
| S3  | 🔴 the same `Idempotency-Key` twice                       | the first answer twice; sent once                                                                                    | round-trip         |
| S4  | 🔴 part of it paid by card, part in cash                  | what the card paid at most; the rest stays refundable by hand                                                        | happy              |
| S5  | 🔴 a gateway that gives nothing back                      | `gatewayRefundableCents` 0; 409; not asked; a person returns it                                                      | conflict           |
| S6  | 🔴 the order's total raised again afterwards              | what went back is owed                                                                                               | round-trip         |
| S7  | 🔴 the gateway refuses                                    | **502** `order_payment.refund_refused`, without its words; nothing counted; asked again, it goes                     | conflict           |
| S8  | nothing above the total; an unknown order                 | 409; 404                                                                                                             | notfound           |
| S9  | 🔒 without the right; of another organisation; no session | 403; 404; 401 ×2                                                                                                     | forbidden + unauth |
| S10 | 🔴 the gateway never answers                              | **502** `order_payment.refund_unanswered`; then 409 `refund_resolution.attempt_unanswered`, and nothing more is sent | conflict           |
| S11 | 🔴 pressed while the first is still at the gateway        | 409 `refund_resolution.attempt_in_flight`; sent once                                                                 | conflict           |
| S12 | 🔴 a shipped order; one refunded; one cancelled           | 201; 409 `order_payment.no_excess_held` for the other two                                                            | conflict           |

**Not applicable:** `list`, `feature-gate`, `validation` (no body), `locale`, `pii`, `ratelimit`.
