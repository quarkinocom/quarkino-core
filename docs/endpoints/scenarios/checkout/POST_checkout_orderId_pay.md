---
id: POST /checkout/{orderId}/pay
auth: public
feature: checkout
test: test/endpoint/checkout/pay.test.ts
dependsOn:
  - POST /checkout/
settings: []
i18n: n/a
notes: "A guest order carries the hash of the `cart_token` it was placed from (#862) — a credential the guest already holds. Every ownership scenario is paired with a CONTROL on a signed-in order; without the control the assertion would be indistinguishable from no ownership at all."
perf:
  notBenchable: "starts or resumes a Stripe payment: every request is a call to the gateway, so a load test measures (and is billed by) the provider"
---

# POST /checkout/{orderId}/pay — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `checkout`
- **Rate limit:** 20 / minute, bespoke (D49.6)
- **Test:** `test/endpoint/checkout/pay.test.ts`

## A guest order has a credential — issue #862, fixed

It used to be **documented policy, not a missing guard.** `startPaymentForOrder`'s doc comment read:

> A user order requires its owner; a guest order is authorised by knowledge of its (unguessable) id.

The check was `order.userId && order.userId !== requesterUserId`, so a null owner short-circuited it
and a caller sending **no cookie at all** got a 200 and a Stripe client secret for somebody else's
order.

A cuid is unguessable and it is not **secret**: it travels in URLs, `Referer` headers, browser
history, screenshots and support mail, none of which treat it as a credential because nothing told
them it is one. A guest order now records the SHA-256 of the `cart_token` it was placed from — the one
credential the guest already holds, so nothing new is delivered or lost — and the rule lives in ONE
place, `order-access.ts`, which both payment services call.

Five scenarios, because the inversion alone is weak:

- **S4** a stranger with no cookie → 404, and nothing written.
- **S4b** a stranger holding SOMEBODY ELSE's valid cart token → 404. A guard that checked for the
  presence of a token rather than its value would pass S4 and fail here.
- **S4c** an order whose `guestTokenHash` is null — the documented migration outcome — is unreachable
  by any guest, and an operator settles it through a payment link.
- **S4d** a signed-in customer may pay the guest order placed with their address. Signing in merges
  and clears the guest cart cookie, so without this path a guest who then created an account would
  lose their own order. The address is read off the session, never supplied by the caller.

- **S4e** a signed-in customer whose address is **not verified** is refused with 404, like a stranger
  (F-089). The address on a guest order is whatever the buyer typed, so matching it against an
  unproved address would let anyone register that address and take the order. Only a verified address
  claims a guest order. Test: "S4e 404 🔒 — an account whose address was never proved may not pay a guest
  order placed with it (F-089)".

The card path is the **milder** half of #862 — it disclosed a client secret and let a stranger settle
somebody's debt. The serious half is the receipt endpoint, two documents over.

## 🔴 Why S5 exists, and why the file would be worthless without it

S5 is the control: the same stranger against a **signed-in** customer's order gets a 404, and so does
a different signed-in customer.

**Measured:** removing the ownership expression entirely from both payment services reddens S5, S6
and the two controls in `offline.test.ts` — and leaves every guest-gap scenario green, correctly,
because that gap is unaffected by removing a check that never ran for guests.

That is the whole argument for the pairing. Without the controls, these scenarios would describe a
codebase with **no ownership at all** and would look identical to what is there. A scenario that
asserts a defect needs a neighbour asserting what still works, or a regression that broke everything
would read as the defect already being present.

## Idempotent while unpaid — and the count is the only proof

Paying twice must not open two intents; the second call resumes the first through the same provider.
Both calls answer 200 with a client secret either way, so the **response cannot tell them apart**.
S3 counts `PaymentTransaction` rows.

Not every provider can resume. A client-secret gateway hands out the same secret again; a redirect
gateway has no such query — ZarinPal's only operation is `verify`, which is the settling act itself —
so it implements no `resume` at all rather than returning an empty session.

## A fixture note that cost a false positive

The Stripe double must implement `retrievePaymentIntent`. `stripe.provider.ts`'s `resume` does
`(await retrievePaymentIntent(ref)).clientSecret`, so a bare `vi.fn()` returns `undefined`, the
dereference throws, and the **second** pay call 500s — which reads exactly like "resuming a payment
is broken". It is the double talking to itself.

| #   | Given / When                                                                                       | Then                                                                          | Class              |
| --- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------ |
| S1  | an unpaid guest order, by its owner                                                                | 200 with a client secret; a `PaymentTransaction` row exists                   | happy + round-trip |
| S2  | a second input — a signed-in customer's order                                                      | 200; the attempt is recorded the same way                                     | happy + round-trip |
| S3  | 🔴 paying the same order twice                                                                     | 200 twice, and **one** transaction — the count is the only proof of a resume  | conflict           |
| S4  | a stranger with **no cookie**, on a guest order                                                    | 404; no transaction row                                                       | ownership          |
| S4b | a stranger holding somebody ELSE's cart token                                                      | 404; no transaction row                                                       | ownership          |
| S4c | a guest order with no credential recorded                                                          | 404 even for its own guest — settled by an operator's payment link            | ownership          |
| S4d | a signed-in customer, on the guest order with their address                                        | 200                                                                           | ownership          |
| S4e | 🔴 a signed-in customer whose address is unverified, on the guest order placed with it (**F-089**) | 404; no transaction row                                                       | ownership          |
| S5  | 🔴 the control — the same stranger on a signed-in order                                            | 404; and 404 for a different signed-in customer                               | ownership          |
| S6  | an unknown order id versus a foreign one                                                           | 404 both, with **identical bodies**                                           | notfound           |
| S7  | an order already settled                                                                           | 409, and no transaction opened                                                | conflict           |
| S8  | any successful start                                                                               | `cache-control: private, no-store` — it carries a client secret               | pii                |
| S9  | a successful start                                                                                 | `x-ratelimit-limit: 20` — the bespoke checkout number, not the deployment one | ratelimit          |
| R4  | `returnUrl` on an origin the organisation does not allow (#281)                                    | 422 `payments.return_url_not_allowed`, `fieldKeys.returnUrl`; no attempt      | validation         |

**Not applicable:** `validation` (no body; the only input is a path id), `unauth` (public by design —
a guest must be able to pay), `forbidden` in the capability sense, `list`, `locale`, `feature-gate`
(the `checkout` feature gates the whole prefix and is asserted on `POST /checkout/`; repeating it per
endpoint would be seven copies of one fact).

`ratelimit` is exercised through the header rather than by exhausting the budget: 21 requests would
leave every later scenario in the file sharing a spent allowance, and the limiter's state is not
reset between tests the way the database is. The 20 also proves the **route's own**
`config.rateLimit` applies rather than the deployment ceiling.

## An attempt is resumed only for what is owed now — #9 (F-106)

Held in `test/integration/order-payments.test.ts`, with the gateway mocked. A resumed intent charges
the amount it was created for; after a deposit recorded at the desk the order owes less, and the old
secret was handed out for the whole order. An open attempt whose amount differs from what is owed is
now closed (`CANCELLED`, source `order-pay:amount-changed`) and a new one is started for the balance.
An attempt for the amount still owed is resumed as before. Reproduced before the fix: the old
intent's secret came back after a deposit.

The old intent is cancelled at the gateway first, so its secret can pay nothing; a gateway's
confirmation would otherwise reopen the closed attempt. A gateway that refuses the cancel because
the payment is being taken throws, and nothing is closed. An intent Stripe has **already**
cancelled (a cancel that went through, then a ledger write that did not) counts as cancelled: Stripe
refuses to cancel it again, and taking that refusal at its word left the order unpayable by card.

## `returnUrl` (#281)

The page a redirect gateway sends the payer back to, kept on the attempt. Accepted only on an origin
the organisation of the record allows: its `storefront_url`, or a line of `storefront_return_origins`.
Another is refused before any attempt is written. A resumed attempt (a card form handed the same secret again) does not read `returnUrl` at all, neither checks nor stores it: it keeps the page it was started with. A redirect gateway never resumes, so there a `returnUrl` is always checked. What the return does with it:
[`GET /payments/return/{providerKey}`](../payments/GET_payments_return_providerKey.md).

## The balance of an order that was paid (#79)

The order goes on naming the charge that paid it; an attempt at its balance is found on the ledger.
Tested in `test/integration/order-balance-online.test.ts`.

| #   | Given / When                                                                                      | Then                                                                                                                                                                        | Class    |
| --- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| B1  | 🔴 two starts at one moment, a third after them, and one while another's gateway has not answered | one attempt, the same secret for all                                                                                                                                        | conflict |
| B2  | 🔴 the total edited while an attempt is open                                                      | the old attempt is withdrawn at its gateway and a new one is for what is owed now                                                                                           | conflict |
| B3  | 🔴 the old attempt is paid all the same                                                           | counted: the order stays `PARTIALLY_PAID` and owes the rest                                                                                                                 | conflict |
| B4  | 🔴 abandoned or declined                                                                          | the order, its state and its first charge's reference are as they were                                                                                                      | conflict |
| B5  | 🔴 the order cancelled while it is open                                                           | withdrawn, the first charge refunded; a late confirmation is `payments.not_applied` and revives nothing; the same for one closed meanwhile, while a delivered one counts it | conflict |
| B6  | delivered, closed or a draft again                                                                | 409 `checkout.order_not_payable`                                                                                                                                            | conflict |
