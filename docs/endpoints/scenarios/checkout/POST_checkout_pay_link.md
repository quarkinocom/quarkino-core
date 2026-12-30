---
id: POST /checkout/pay-link
auth: public
feature: checkout
test: test/endpoint/checkout/reads.test.ts
dependsOn:
  - POST /checkout/
settings: []
i18n: n/a
notes: "🔴 Every refusal is the SAME refusal, deliberately — 404-for-missing and 410-for-expired told apart would let an enumerator learn which orders exist. Confers no session and sets no cookie."
perf:
  notBenchable: "redeems a link an operator sent for one order: every request changes the order the next one reads, so no two requests measure the same operation"
---

# POST /checkout/pay-link — scenarios

- **Auth:** public · **Feature:** `checkout`
- **Rate limit:** 30 / 10 minutes, bespoke
- **Test:** `test/endpoint/checkout/reads.test.ts`

## 🔴 Every refusal is the same refusal, on purpose

A wrong token, an expired one, a revoked one, and one whose order amount has moved are all
**indistinguishable**. That is not carelessness about status codes. 404-for-missing and
410-for-expired, told apart, would let someone with a list of candidate tokens learn which were once
real — and a token that was once real names an order that exists.

S1 asserts the bodies are **byte-identical**, not merely that both are 4xx. Asserting two status
codes would pass on an implementation that leaked the difference in the message, which is the form
this kind of regression actually takes.

## The token is the credential, and here that is the whole design

Unlike the guest-order id in #862, this is a **purpose-built** bearer token: 32 random bytes, bound
to one order, expiring, revocable, and invalidated when the amount moves. `startPaymentForOrder`
takes `authorisedByLink` as a separate parameter rather than a null requester precisely so that "a
link said so" and "a guest whose order this is" stay distinguishable — collapsing them would make the
link path indistinguishable from the weaker one.

That contrast is the useful thing to carry away from this document: the codebase already knows how to
mint a credential for exactly this job.

## It confers nothing

No session, no cookie. A payment link authorises paying **one order** and never becomes a way to
become that order's owner. S5 asserts no cookie is set — cheap, and the kind of thing that gets added
by accident when somebody wants the customer's next page to "remember" them.

## Why the rate limit is loose, and why that is right

30 per 10 minutes, chosen against **shared addresses**. A household, an office proxy or hotel wifi is
one address, so a bound tight enough to feel decisive would lock out a second customer of the same
shop rather than an attacker. The limit is defence in depth, not the defence: the defence is 256 bits
of entropy. What the limit actually stops is scripted probing and the noise it makes.

| #   | Given / When                                              | Then                                                                     | Class      |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------ | ---------- |
| S1  | 🔴 an unknown token, then a malformed one                 | the same status **and byte-identical bodies**                            | notfound   |
| S2  | a second input — two different well-formed unknown tokens | identical answers again                                                  | notfound   |
| S3  | no `token`; a numeric `token`                             | 400 naming `token`                                                       | validation |
| S4  | 🔴 a token plus an `orderId` the caller chose             | 400 — `additionalProperties: false` stops a link being pointed elsewhere | validation |
| S5  | 🔴 any call                                               | **no cookie is set** — a link authorises one payment, not a session      | ownership  |
| S6  | any call                                                  | `x-ratelimit-limit: 30` — the bespoke number, not the deployment one     | ratelimit  |

**Not applicable:** `unauth` (the token is the credential), `forbidden`, `conflict` (a spent or
revoked link is S1's indistinguishable refusal, deliberately), `round-trip` (a successful redemption
starts the same payment flow `POST /checkout/{orderId}/pay` does, and its persistence is asserted
there rather than twice), `list`, `locale`, `pii`, `feature-gate` (the `checkout` prefix).

## A draft, and a redirect gateway — #9 (F-110, F-206)

Both are in `test/integration/order-payments.test.ts`, which mints the link the operator would.

- A link that resolves to an order now in the **draft** state is the same indistinguishable refusal
  as S1 (reason `order_not_payable` in the audit line), and starts no payment.
- On an instance whose gateway finishes on its own page, the 200 carries **`redirectUrl`**, the
  address to send the payer to. It was dropped: the answer had an empty `clientSecret` and nothing
  else, so a link was useless with a bank gateway. Optional, and absent for a client-secret gateway.

**A note on what is not tested here.** The happy path needs a minted link, which is an operator
action on the admin order desk (M39 T39.5a) and therefore lane L6's surface, not L2's. The redemption
mechanics are held by that milestone's own tests; what this document owns is the public door's
refusals, which are the security-relevant half.

## A link for a balance (#79)

Tested in `test/integration/order-balance-online.test.ts`.

| #   | Given / When                                        | Then                                                                                                                                             | Class      |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| B1  | 🔴 an order paid before, owing 250 after an edit    | 200; the gateway is asked for 250. Its confirmation, delivered twice, makes the order `PAID` once, with no effect of the settling move run again | round-trip |
| B2  | 🔴 the total edited again after the link was minted | 404, as any other refusal                                                                                                                        | conflict   |
