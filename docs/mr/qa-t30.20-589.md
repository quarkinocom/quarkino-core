# T30.20 — Checkout, payment methods & shipping offers

Endpoint QA for the eight checkout and shipping endpoints. Closes #589 (lane L2).
No file outside lane L2 was touched.

## 🔴 Acceptance criterion 5 ships asserted, not ticked

AC 5 says _"A guest checkout cannot read or pay another guest's order id."_ **It cannot be met
without a product decision**, so this MR asserts the current behaviour with the issue linked rather
than ticking the criterion. Flagged to the coordinator before the branch was pushed so it is not read
as an omission at review. See **#862**.

## Coverage

| Endpoint                                           | Document                                                    | Test                       | Scenarios |
| -------------------------------------------------- | ----------------------------------------------------------- | -------------------------- | --------: |
| `POST /checkout/`                                  | `checkout/POST_checkout.md`                                 | `checkout/create.test.ts`  |        10 |
| `POST /checkout/{orderId}/pay`                     | `checkout/POST_checkout_orderId_pay.md`                     | `checkout/pay.test.ts`     |         9 |
| `POST /checkout/{orderId}/offline-payment`         | `checkout/POST_checkout_orderId_offline_payment.md`         | `checkout/offline.test.ts` |         6 |
| `POST /checkout/{orderId}/offline-payment/receipt` | `checkout/POST_checkout_orderId_offline_payment_receipt.md` | `checkout/offline.test.ts` |         8 |
| `POST /checkout/pay-link`                          | `checkout/POST_checkout_pay_link.md`                        | `checkout/reads.test.ts`   |         6 |
| `GET /checkout/payment-methods`                    | `checkout/GET_checkout_payment_methods.md`                  | `checkout/reads.test.ts`   |         6 |
| `GET /checkout/return/{providerKey}`               | `checkout/GET_checkout_return_providerKey.md`               | `checkout/reads.test.ts`   |         4 |
| `GET /shipping/offers`                             | `shipping/GET_shipping_offers.md`                           | `shipping/offers.test.ts`  |         8 |

## The fast check

```
npm run typecheck                      four tsconfigs, clean
npx vitest run test/endpoint/checkout    4 files,  49 tests passed
npx vitest run test/endpoint/shipping    1 file,    8 tests passed
npx vitest run test/endpoint/_meta/     21 files, 146 tests passed
```

`perf` is omitted from all eight documents — every one is benchable and none has been benched.

## Defects found

### 🔴 #862 — `priority::critical`, `security-review`

A caller sending **no cookie of any kind**, against another guest's order:

```
POST /checkout/{orderId}/pay                      → 200  clientSecret + publishableKey
POST /checkout/{orderId}/offline-payment          → 201  PENDING, tracking code issued
POST /checkout/{orderId}/offline-payment/receipt  → 200  CLAIMED
```

The same three against a **signed-in** customer's order return 404.

**The receipt path is the serious half.** That endpoint is how a customer asserts _"I have sent the
bank transfer."_ A stranger can assert it for an order that is not theirs with an invented reference;
the claim lands in the operator's confirmation queue looking genuine, and the queue exists so an
operator confirms it. Learn an order id, forge a receipt, the goods ship.

**There is no forgotten guard.** Both services document the policy, and one names its reasoning:

```ts
// startPaymentForOrder
// A user order requires its owner; a guest order is authorised by knowledge of its (unguessable) id.
// loadPayableOrder
/** A user order requires its owner; a guest order is authorised by its id alone. */
```

So the issue is **one policy applied uniformly across endpoints of very different consequence** —
defensible for reading an order, defensible for paying one, and not obviously defensible where a
stranger asserts money has moved to an operator whose job is to act on it. And the "unguessable id"
argument is load-bearing while doing more work than it can bear: a cuid is unguessable and is not
secret. It travels in URLs, `Referer` headers, browser history, screenshots and support tickets. **The
policy is sound about entropy and silent about distribution.**

This needs the owner, not an implementer: adding a condition to those two checks would override a
documented choice in two files on the strength of a QA finding.

### 🔴 #863 — `priority::high`

A repeated `POST /checkout` on the same cart creates a **second order for the same one-of-one
piece**, both `pending_payment`. The cart is never cleared and nothing asks whether it already
produced an order. The concurrent case is fine — ten consecutive runs of two simultaneous checkouts
gave `201/409` and exactly one order. It is the ordinary double-click that gets through.

## Nothing was skipped

Both defects are asserted **as they behave**, each with the issue linked in the test and a failure
message telling the next reader to invert the assertion.

## 🔴 Every guest-gap scenario is paired with a control

**Measured:** removing the ownership expression entirely from both payment services reddens **four**
scenarios, and all four are the controls — the ones asserting a stranger cannot touch a signed-in
customer's order, plus the one asserting an unknown id and a foreign id are indistinguishable. Every
guest-gap scenario stays green, correctly, because that gap is unaffected by removing a check which
never ran for guests.

That pairing is the whole argument for trusting the assertions. Without the controls they would
describe a codebase with **no ownership at all** and would look identical to what is there.

## Sabotage

| Sabotage                                     | Went red                                                |
| -------------------------------------------- | ------------------------------------------------------- |
| ownership removed from both payment services | pay S5, S6; offline-start S6; receipt S7 — all controls |
| checkout stops refusing a contested piece    | create S9 only                                          |

## Two corrections to my own work, both worth more than a passing test

- **A global count is not a scoped count.** The first reading of #863 counted all `Order` rows rather
  than orders **for the cart**, and an order left by a neighbouring test made a clean concurrent run
  look like a race. The acceptance criterion's phrasing was load-bearing and it took being caught by
  it to see why. In a suite where every test seeds rows, a global count is a different question
  wearing the same shape.
- **I mis-read the code by anchoring on the line that agreed with me.** I first reported
  `payment.service.ts` as an oversight on the strength of an inline comment about the _user_ case,
  without reading the function's own header eight lines above, which states the guest policy
  explicitly. Corrected on the issue twice. It is a reading failure rather than a testing one, and it
  went out on a critical security issue before it was caught.

## Two fixture notes worth reusing

- The Stripe double must implement `retrievePaymentIntent`. `stripe.provider.ts`'s `resume` does
  `(await retrievePaymentIntent(ref)).clientSecret`, so a bare `vi.fn()` makes the **second** pay call
  500 — which reads exactly like broken resumption.
- `PaymentMethod`'s column is `enabled`, not `isEnabled`. An `updateMany` naming the wrong field
  matches nothing, changes nothing and fails silently; the fixture now asserts `count` is 1.

## Handed up rather than filed

`GET /shipping/offers` is public, tokenless and shared-cacheable, and returns `zoneKey` (the zone's
database id) and `appliedRules` to anonymous callers. Both are **explicitly declared** in
`offerSchema`, so it is a choice rather than a leak — but it sits oddly beside the cart, whose tax
breakdown says _"Deliberately NOT the rate id, the zone or the class: a customer is told what they
are paying, never how the shop is configured."_ Same codebase, opposite answers, on two halves of one
checkout page. Neither value is reachable from another public endpoint and neither shows what the
shop paid, which is what makes it a coherence question rather than a defect.

## On existing coverage

`test/integration/{checkout,order-rules-snapshot,wallet-checkout,payments-offline,payment-methods}.test.ts`
hold the flow-level invariants that AC 1, AC 3 and AC 4 name — the snapshot surviving a rule change,
partial and full wallet coverage, the idempotent confirmation, the rejection releasing the order.
These endpoint tests reference them rather than writing second copies, and own instead the endpoint
contract: the validation envelope, the refusal codes and what each one leaves behind, the ownership
pairs, the leak checks and the bespoke rate limits.
