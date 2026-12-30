---
id: POST /admin/orders/{id}/payments/returns
auth: admin
feature: "—"
test: test/endpoint/admin/order-payments-desk.test.ts
dependsOn: ["POST /admin/orders/{id}/payments"]
settings: [order_backdate_max_days]
i18n: error messages only
notes: "A record, never an instruction to pay: nothing is sent. Bounded by what was received by hand and is still held, under the order's lock."
---

# POST /admin/orders/{id}/payments/returns — money given back by hand

- **Tier:** 1 · **Auth:** admin (`order_desk.payments.create`)
- **Test:** `test/endpoint/admin/order-payments-desk.test.ts`
- **Also covered by:** `test/integration/order-cancel-and-return.test.ts`

Cash, a bank transfer and a card machine have no gateway to ask for a refund, so the shop gives the
money back and says so here (#9: F-101). Before it existed, an order paid in cash could be marked
`REFUNDED` with nothing returned, or not refunded at all.

## What it does to the order

- **A deposit** (the order is not settled): `paidCents` falls and the order is `PENDING` again when
  nothing is left, so it can be cancelled. `refundedCents` does not move, since nothing was sold.
- **A settled order**: `refundedCents` rises, and a `SUCCEEDED` refund attempt dates it for the
  reports. When nothing is left by hand or at the gateway, the order takes the workflow's own move to
  its refunded state. A cancelled or delivered order has no such move and keeps its state;
  `paymentStatus` becomes `REFUNDED`.
- **What a gateway took** is the gateway's to return, with `POST /admin/orders/{id}/refund`, unless it
  has no refund (#79, every redirect gateway) or is not installed any more: then it counts as held here, is given
  back by a transfer and recorded with its `bankRef`. A gateway that refunds is never counted.

| #   | Given / When                                                                    | Then                                                                           | Class              |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------ |
| S1  | 🔴 part of a deposit                                                            | 201; one `OUT` transaction with the reason; `paidCents` falls; one audit row   | happy + round-trip |
| S2  | no amount; no method; no reason                                                 | **400** ×3; nothing written                                                    | validation         |
| S3  | an unknown order; no cookie; a garbage token                                    | 404; 401; 401                                                                  | notfound + unauth  |
| S4  | 🔴 an order of another organisation                                             | 404; nothing written                                                           | ownership          |
| S5  | 🔴 more than is held                                                            | **422** `order_payment.return_exceeds_held` with `held`                        | validation         |
| S6  | 🔴 the last of a paid order's money                                             | 201 `REFUNDED`; the order is in `refunded`                                     | happy + round-trip |
| S7  | 🔴 the same, on an order already cancelled                                      | 201 `REFUNDED`; the order stays `cancelled`                                    | round-trip         |
| S8  | 🔴 one key twice at once; two returns that exceed together                      | 201 ×2 and one row; 201 and **422**                                            | conflict           |
| S10 | 🔴 a gateway with no refund: what an edit left above the total, one key twice   | 201 ×2 and one row, `bankRef` kept; the order stays `PAID`, `settlement` all 0 | round-trip         |
| S11 | 🔴 the same: two at once past what it holds                                     | 201 and **422**                                                                | conflict           |
| S12 | 🔴 the same, whole, after `refund` said 422 `order.refund_return_by_hand_first` | 201 `REFUNDED`; the customer's page and the revenue report agree               | round-trip         |
| S13 | 🔴 the same, cancelled by its customer; beside a card                           | `refund_due`, then `REFUNDED`; the card gives back its own part only           | round-trip         |
| S9  | a reason of spaces; a closed order; without the capability                      | **422** `order_desk.reason_required`; **409** `order_closed`; 403              | validation         |

S10–S13 live in `test/endpoint/admin/order-gateway-without-refund.test.ts`. S5–S9 live in `test/integration/order-cancel-and-return.test.ts`. The dates are bounded by the same
function as a payment's, whose scenarios (S8 there) prove it.

**Not applicable:** `list`, `feature-gate`, `locale`, `pii`, `ratelimit`.
