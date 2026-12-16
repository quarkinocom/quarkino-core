---
id: POST /checkout/{orderId}/offline-payment/receipt
auth: public
feature: checkout
test: test/endpoint/checkout/offline.test.ts
dependsOn:
  - POST /checkout/{orderId}/offline-payment
settings: []
i18n: n/a
notes: "#862's serious half, fixed: a stranger claiming another guest's order paid is a 404 and the attempt stays PENDING. A guest proves the cart token the order was placed from."
perf:
  notBenchable: "attaches one receipt to one offline payment: every request changes the payment the next one reads, so no two requests measure the same operation"
---

# POST /checkout/{orderId}/offline-payment/receipt — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `checkout`
- **Test:** `test/endpoint/checkout/offline.test.ts`

## What this endpoint actually is

It is how a customer says **"I have sent the money."** Nothing is verified at this point, and that is
deliberate — the attempt moves to `CLAIMED` and lands in an operator's queue, where a human checks it
against a bank statement and confirms or rejects it.

Every property below follows from that. A claim is an **assertion awaiting a human**, never a
settlement: S1 asserts `CLAIMED` on the transaction **and** that the order is still `PENDING`.

## This is where #862 stopped being a disclosure and became a robbery

The refusal that should have stopped a stranger asserting payment was
`order.userId && order.userId !== requesterUserId`. A guest order has a null owner, so it never fired,
and a caller sending no cookie of any kind could move another guest's attempt to `CLAIMED` with an
invented reference. That claim landed in the operator's confirmation queue looking exactly like a
genuine one; confirming it — which is what the queue is for — marked the order paid and shipped the
goods with no money received.

A guest order now carries the hash of the `cart_token` it was placed from, and the rule is written
once in `order-access.ts`. S6 is inverted and asserts the transaction is still `PENDING` afterwards —
the STATUS, not the response, because a refusal that still moved the row would leave the forged claim
in the queue regardless of what the caller was told. **S6b** repeats it with somebody else's valid
cart token.

## Proof is required, and "proof" is deliberately weak

At least one of a bank reference or an uploaded receipt asset. Neither is verified — they are what
the operator will hold against a bank statement. S3 refuses a claim with neither, because a claim
with nothing behind it gives the operator nothing to check, and S4 refuses an asset id that does not
resolve, because a receipt image that is not there is the same as no proof while looking like proof.

| #   | Given / When                                               | Then                                                                        | Class              |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------ |
| S1  | a bank reference on an open attempt, by its owner          | 200 `CLAIMED`; the transaction says so **and the order is still `PENDING`** | happy + round-trip |
| S2  | a second input — claiming again with a different reference | accepted or refused; either way **one** transaction, order still `PENDING`  | conflict           |
| S3  | 🔴 a receipt with no reference and no asset                | refused; the attempt stays `PENDING`                                        | validation         |
| S4  | 🔴 a receipt naming an asset id that does not exist        | refused; the attempt stays `PENDING`                                        | validation         |
| S5  | an order with no offline attempt to claim                  | 404                                                                         | notfound           |
| S6  | a stranger with **no cookie**, forging a reference         | 404; the attempt stays `PENDING`                                            | ownership          |
| S6b | a stranger holding somebody ELSE's cart token              | 404; the attempt stays `PENDING`                                            | ownership          |
| S7  | 🔴 the control — the same forgery on a signed-in order     | 404, and the attempt stays `PENDING`                                        | ownership          |
| S8  | any successful claim                                       | `cache-control: no-store`                                                   | pii                |

**Not applicable:** `unauth` (public by design — a guest must be able to claim their own transfer),
`forbidden` in the capability sense (confirmation is the admin surface, held by
`test/integration/payments-offline.test.ts`), `list`, `locale`, `feature-gate` (the `checkout`
prefix, asserted once on `POST /checkout/`), `ratelimit` (the `public-unauthenticated` tier — worth
revisiting given what this endpoint asserts, and named in the issue rather than here).
