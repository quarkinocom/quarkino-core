---
id: POST /me/payment-cards/setup
auth: user
feature: "—"
test: test/endpoint/account/payment-cards.test.ts
dependsOn:
  - GET /me/payment-cards
settings:
  - payments_default_provider
i18n: error messages only
notes: "Opens a customer-present setup at the gateway. No money moves — a SetupIntent, not a nominal charge. 400 when the configured gateway cannot hold a stored card."
perf:
  notBenchable: "one gateway round trip; the number would measure the provider"
---

# POST /me/payment-cards/setup — scenarios

- **Auth:** user
- **Depends on:** `GET /me/payment-cards`
- **Test:** `test/endpoint/account/payment-cards.test.ts` · the cross-service story (purchase → stored card → renewal) is `test/integration/membership-mandate-flow.test.ts`

## The half of T48.4c that was never built

`authoriseMandate` rides on a purchase, so until #891 a customer whose card expired had no way to
give us another one — and, since nothing called it at all, no way to give us a first one either.
This is the door: it opens a gateway-side setup whose only purpose is to store a card, and
`POST /me/payment-cards` below finishes it.

## Why a setup and not a nominal charge

A €0.01 charge-and-refund is the familiar trick and it is the wrong one. It is a real fee on both
legs at most gateways, and it puts a line on the customer's statement they may ring the bank about.
A SetupIntent costs nothing and carries the same `usage=off_session` agreement a payment records
with `setup_future_usage`.

## 🔒 What the response hands out, and what it cannot do

A gateway setup authority — a client secret — and nothing else. It carries no money, it is bound to
a setup the gateway created for this account, and it is useless to anyone who cannot complete the
gateway's own card form. **No card data reaches this API at any point:** the customer types the
number on the gateway's side, and the confirm endpoint reads the token back _from the gateway_
rather than accepting one from the browser. A client-supplied token would be a client choosing what
we may charge.

## The provider is the instance's, not the customer's

The body is `additionalProperties: false` over no properties rather than absent. A body that
quietly accepted `providerKey` would be a customer picking which gateway holds their card, and the
instance's configured default is the only correct answer.

`providerSupportsMandates` is consulted through `mandateCapableProvider`, which checks the METHODS
exist rather than the `supportsMandates` flag alone — a gateway that declares support and
implements one half of it fails loudly here instead of at the first renewal, a month later.

| #   | Given / When                                        | Then                                                                 | Class      |
| --- | --------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| S1  | a signed-in customer, a mandate-capable gateway     | 200 with `providerKey`, `providerRef` and a non-empty `clientSecret` | happy      |
| S2  | 🔴 the configured gateway cannot hold a stored card | 400 `membership.mandate_unsupported`, naming the provider            | conflict   |
| S3  | no cookie                                           | 401                                                                  | unauth     |
| S4  | a body carrying `providerKey`                       | 400 `REQUEST_VALIDATION` — the body is closed                        | validation |

**Not applicable:** `forbidden` (any authenticated customer may store their own card; no capability
to lack), `notfound` (takes no id), `list`, `round-trip` (the setup is finished by the sibling
endpoint, and that round trip is asserted there), `pii` (the response carries no card data — there
is none to carry), `feature-gate`, `locale` (the one message is an error, translated by the
envelope), `ratelimit` (10/minute, declared on the route: this opens a gateway object, so it is
cheap for us and not free for the gateway, and a person does it once).
