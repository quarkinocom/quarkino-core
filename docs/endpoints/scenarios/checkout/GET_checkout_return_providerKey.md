---
id: GET /checkout/return/{providerKey}
auth: public
feature: checkout
test: test/endpoint/checkout/reads.test.ts
dependsOn:
  - POST /checkout/{orderId}/pay
settings: []
i18n: n/a
notes: "🔴 The query parameters are NOT trusted — the provider makes its own server-to-server verify call. An unknown or forged authority is indistinguishable from a cancelled payment."
perf:
  notBenchable: "a gateway's return for one transaction: every request makes the provider's own server-to-server verify call, so a load test measures the provider"
---

# GET /checkout/return/{providerKey} — scenarios

- **Auth:** public · **Feature:** `checkout`
- **Test:** `test/endpoint/checkout/reads.test.ts`

## 🔴 Nothing in the query string is believed

This is where a redirect gateway sends the **customer's browser** back. The parameters it appends are
attacker-controllable — the customer's own browser is the transport — so nothing here settles
anything. The provider makes its own server-to-server verify call, and only the gateway's answer
moves money.

S1 asserts that directly: a forged authority against an unknown provider settles no transaction. That
is a weaker assertion than it looks, because the interesting version needs a registered redirect
provider and a live attempt, which belongs to the provider milestone's own tests
(`test/integration/payments-zarinpal-return.test.ts`). What this document owns is the public door: no
provider, no trust, no session.

## An unknown authority is indistinguishable from a cancelled payment

Deliberately. A customer who abandons the gateway page and one who arrives with a forged `Authority`
get the same answer, because distinguishing them would confirm which authorities are real.

## 🔴 Why it lives on `/checkout` and not `/webhooks`

It is neither a webhook nor a machine caller — it is a customer's browser finishing a checkout.
Classifying it as `machine` would give it the `webhook` rate-limit tier, whose generous number exists
so a **provider's retry** is never dropped. That is not the risk here.

It carries `public-unauthenticated`, keyed by address, and is deliberately **not** metered. Metering
keys a guest — who has no account — by address at 30/hour, and the failure mode is refusing to record
a payment the customer has **already made**. A customer charged with no order is worse than any abuse
this would prevent, and there is little to abuse: the endpoint mints no capability, discloses nothing,
and can only cause a verify call about an authority the caller would have to already know.

## It mints no session

S3 asserts no cookie is set. A browser arriving here has just come back from a third party with a
query string; turning that into an authenticated session would be the most attacker-friendly thing
this endpoint could do.

| #   | Given / When                                   | Then                                                                | Class      |
| --- | ---------------------------------------------- | ------------------------------------------------------------------- | ---------- |
| S1  | 🔴 an unknown provider with a forged authority | 404, and **no transaction is confirmed**                            | notfound   |
| S2  | a second input — a different unknown provider  | the same status and the same body                                   | notfound   |
| S3  | 🔴 any landing                                 | **no cookie is set** — a redirect return is not a login             | ownership  |
| S4  | extra query parameters a gateway appended      | not a 500 — refusing a payment already made is the failure to avoid | validation |

**Not applicable:** `unauth`/`forbidden` (public by necessity — the browser arrives with no
credential), `conflict` (a double-click or a browser Back settles nothing a second time; that
idempotence is the provider path's, tested with a registered provider), `ownership` in the row sense,
`round-trip` (this endpoint's write is the provider's verify, exercised where a provider exists),
`list`, `locale`, `pii`, `feature-gate` (the `checkout` prefix), `ratelimit` (the
`public-unauthenticated` tier, deliberately not metered — see above).

**What this document cannot cover, and why that is recorded rather than hidden.** The settling path
needs a registered redirect provider. This bundle owns the public endpoint's refusals; the verify
call, its idempotence and its money effects are held by the provider integration's own tests. A
scenario document that implied otherwise would send the next reader looking for coverage that is
somewhere else.
