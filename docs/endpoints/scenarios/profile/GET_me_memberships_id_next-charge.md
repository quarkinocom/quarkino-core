---
id: GET /me/memberships/{id}/next-charge
auth: user
feature: "—"
test: test/endpoint/account/memberships.test.ts
dependsOn:
  - GET /me/memberships
  - GET /me/payment-cards
settings: []
i18n: n/a
notes: "The card is the provider's own two strings. All-null is a real answer, and since #890 the renewal run agrees with it — three surfaces, one belief."
---

# GET /me/memberships/{id}/next-charge — scenarios

- **Auth:** user
- **Depends on:** `GET /me/memberships`, `GET /me/payment-cards`
- **Test:** `test/endpoint/account/memberships.test.ts`

## The card is two strings the provider gave us, and nothing else exists to give

`PaymentMandate` stores `displayBrand` and `displayLast4` exactly as the gateway returned them.
There is no card number, expiry or security code anywhere in this system, so AC 6's "never
assembled here" is not a rule this code follows — it is a rule it **cannot break**, because
nothing in the process has ever seen a number to compute a last four from.

That makes the useful assertion the negative one, and it is written over the whole serialised body:
`providerToken` — the entire authorisation to charge somebody — must not appear, along with the
usual card-shaped keys. A leak here would arrive as a renamed or nested field, which a key-by-key
check would pass.

## All-null is an answer, and it is reached three ways

The endpoint returns `chargeAt`, `amountMinor`, `currencyCode` and `card` all null when
`!autoRenew || !mandate || mandate.status !== "ACTIVE"`. Two of those three are honest:

- automatic renewal is off, so nothing will be charged;
- there is no card, so nothing can be.

The third used to be a disagreement rather than an answer. A membership whose `autoRenew` is
**true** and whose mandate has been revoked answered all-null here while `dueForRenewal`'s filter —
`autoRenew: true, status: "ACTIVE", mandateId: { not: null }` — picked the row up and the charge
then failed on `membership.mandate_not_chargeable`, every sweep. The customer's screen and the
renewal run said different things, and the screen was the one saying nothing was due (**#890**).

✅ **Fixed in wave 5, in three places, and this endpoint's answer was already the right one.**
Revoking a card now detaches it from _every_ subscription naming it rather than only those still
renewing; arming renewal requires an `ACTIVE` mandate rather than a non-null pointer; and
`attemptRenewal` skips — with a warning, because a row in that state is a bug upstream — instead of
claiming a row it cannot charge. S3 asserts the agreement now: the screen says nothing is due, and
the renewal run makes no attempt.

The third repair is deliberately in `attemptRenewal` and not in the sweep's `WHERE`. The sweep's
query is not the only door — a redelivered job arrives with a subscription id and no decision,
which is the same reason the due-check is repeated inside the function — and a row filtered out of
the query would be skipped in silence rather than logged.

## The price is read now, on purpose

`nextCharge` reads `price_cents` from the plan's catalogue entry at request time rather than from a
snapshot, because that is what the renewal will actually take. A figure shown here that differed
from the one charged would be worse than showing none. S9 changes the catalogue entry between two
requests and asserts the answer moves — a snapshot would leave it still.

| #   | Given / When                                            | Then                                                                                   | Class      |
| --- | ------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------- |
| S1  | auto-renewal on, an ACTIVE card, a plan with a price    | 200; `chargeAt` = `endsAt`, `amountMinor` and `currencyCode` from the catalogue        | happy      |
| S2  | auto-renewal off                                        | 200; all four null — no fabricated date                                                | happy      |
| S3  | 🔴 auto-renewal on, the card REVOKED                    | all null, while the renewal sweeper's own filter still matches the row (**#890**)      | happy      |
| S4  | 🔴 a membership renewing on a stored card               | `providerToken` and every card-shaped key absent from the whole serialised body — AC 6 | pii        |
| S5  | 🔴 the card as the provider described it                | `brand`/`last4` are the stored strings verbatim, not derived from anything — AC 6      | happy      |
| S6  | 🔴 another customer's membership id                     | 404 — AC 1                                                                             | ownership  |
| S7  | 🔴 an id that does not exist                            | 404 **byte-identical** to S6 — AC 2                                                    | notfound   |
| S8  | an id of 70 characters                                  | 400 `REQUEST_VALIDATION` with `details.fields.id`                                      | validation |
| S9  | the plan's catalogue price changed between two requests | the second answer carries the new figure — read live, not snapshotted                  | happy      |
| S10 | no cookie, then a garbage token                         | 401 both times                                                                         | unauth     |

**Not applicable:** `round-trip` (read-only), `forbidden` (ownership is the whole authorisation and
it answers 404), `conflict`, `feature-gate`, `list`, `locale` (no translatable content — every
field is a date, a number or a provider's own string), `ratelimit` (app default).
