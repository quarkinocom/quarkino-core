---
id: POST /me/payment-cards
auth: user
feature: "—"
test: test/endpoint/account/payment-cards.test.ts
dependsOn:
  - POST /me/payment-cards/setup
settings:
  - payments_default_provider
i18n: error messages only
notes: "Finishes the setup and stores the card, reading the token back FROM the gateway. `replaces` revokes the old card at the gateway AFTER the new one is stored — never before."
perf:
  notBenchable: "one or two gateway round trips; the number would measure the provider"
---

# POST /me/payment-cards — scenarios

- **Auth:** user
- **Depends on:** `POST /me/payment-cards/setup`
- **Test:** `test/endpoint/account/payment-cards.test.ts` · the cross-service story (purchase → stored card → renewal) is `test/integration/membership-mandate-flow.test.ts`

## The token is read back, never accepted

The customer entered the card on the gateway's side. This endpoint takes the setup's id and asks
the gateway what it stored — a client-supplied token would be a client choosing what we may charge.
The brand and last four are the gateway's own two words, copied and never assembled: nothing in
this system has ever seen a number to compute a last four from.

## 🔴 New first, old second, and that order is the whole design

`replaces` revokes the named card **after** the new one is stored. The reverse leaves a customer
whose new card was declined with no card at all — and the old one is gone at the gateway, so it
cannot be put back. Authorise-then-revoke's worst case is two live cards and a customer who deletes
one, which is a state `GET /me/payment-cards` and `DELETE /me/payment-cards/{id}` already handle.

A scenario drives exactly that: the authorisation fails, and the old card must still be `ACTIVE`
with nothing revoked at the gateway.

## The revoke must not fail the call

By the time the old card is revoked, the new one is stored. A gateway that refuses to detach the
old token leaves the customer with two cards, which is untidy; answering 500 would leave them
believing the whole thing failed while the new card is on file. It is logged, and the old card
stays in the list where they can try again.

## `replaces` is explicit, and it is checked for ownership

Not "revoke everything else": a customer may hold more than one card, `GET /me/payment-cards` has
always been a list, and silently revoking the others would be the endpoint deciding something
nobody asked for.

🔒 And `replaces` is an id from the request. `revokeMandate` takes an id and would otherwise revoke
anybody's card for anybody who knew one, so the ownership read stands in front of it — a scenario
asserts that naming somebody else's card stores the new one and leaves theirs `ACTIVE`.

## A setup the gateway says stored nothing is a 400

On the settlement path, "this authorisation offered no mandate" is the ordinary answer — most
purchases are one-offs — and it is skipped in silence. Here the customer has just typed a card
number and the browser said it worked, so the same `null` is a refusal:
`membership.mandate_setup_incomplete`, which says plainly that nothing was charged.

| #   | Given / When                                                | Then                                                                      | Class      |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 a completed setup, `replaces` naming the customer's card | 200 with the new card; the OLD token is revoked **at the gateway** — AC 7 | round-trip |
| S2  | 🔴 the authorisation fails, `replaces` given                | 5xx, nothing revoked, and the old card is still `ACTIVE`                  | conflict   |
| S3  | 🔴 the gateway says the setup stored nothing                | 400 `membership.mandate_setup_incomplete`; no row written                 | conflict   |
| S4  | 🔴 `replaces` names **another customer's** card             | 200 — the new card is stored, and theirs is untouched and still `ACTIVE`  | ownership  |
| S5  | no cookie                                                   | 401                                                                       | unauth     |
| S6  | no `providerRef`                                            | 400 `REQUEST_VALIDATION` naming the field                                 | validation |

**Not applicable:** `forbidden` (any authenticated customer may store their own card), `notfound`
(a `replaces` that names nothing is logged and does not fail the call — see above), `list`,
`feature-gate`, `pii` (the response is the same projection as `GET /me/payment-cards`, whose
token-absence assertion covers it), `locale` (errors only, translated by the envelope),
`ratelimit` (10/minute, declared on the route).
