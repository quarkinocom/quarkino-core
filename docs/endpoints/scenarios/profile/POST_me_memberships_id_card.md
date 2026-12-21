---
id: POST /me/memberships/{id}/card
auth: user
feature: "—"
test: test/endpoint/account/membership-card.test.ts
dependsOn:
  - GET /me/memberships
  - GET /me/payment-cards
settings: []
i18n: n/a
notes: "✅ F-154 — the second writer of a membership's card. Until it existed a replaced card left the membership with nothing to charge and renewal could never be switched on again."
---

# POST /me/memberships/{id}/card — scenarios

- **Auth:** user
- **Depends on:** `GET /me/memberships`, `GET /me/payment-cards`
- **Test:** `test/endpoint/account/membership-card.test.ts`

## ✅ A membership could lose its card and never get one back — F-154

Replacing a stored card revokes the old one and detaches every membership that used it
(`stopRenewalsOn`). The only writer of a membership's `mandateId` was the purchase that created
the membership, so after that the customer had a new card, a membership with nothing to charge, and
`POST /me/memberships/{id}/auto-renew` answering 409 for good.

This endpoint puts one of the customer's **own, ACTIVE** cards on one of their **ACTIVE**
memberships. It is only the choice of card. Whether the membership renews stays the separate consent
given at `/auto-renew`: attaching never turns renewal on (S1 asserts `autoRenew` is still `false`).

A membership already renewing on another card is moved to the new one with its renewal left as it
was. That is how a customer swaps cards without a gap, and it is why removing the replaced card
afterwards no longer switches renewal off: `stopRenewalsOn` matches the memberships still pointing
at the removed card, and this one no longer does (S2).

## Ownership on both ids

The membership and the card are both read with the caller's own id in the same query, so another
account's id, and an id that does not exist, are the same 404 (S5, S6 compare the bodies). Order
matters for that: both are looked up before either status is judged, so a 409 can never confirm that
somebody else's card exists.

| #   | Given / When                                                            | Then                                                                           | Class      |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | 🔴 an own ACTIVE card on a membership with none                         | 200; the row points at it, `autoRenew` still `false`; arming renewal now works | happy      |
| S2  | 🔴 new card chosen first on a renewing membership, old one then removed | renewal stays on, on the new card                                              | round-trip |
| S3  | a REVOKED card                                                          | 409 `membership.mandate_not_chargeable`; nothing written                       | conflict   |
| S4  | an EXPIRED membership                                                   | 409 `membership.not_active`                                                    | conflict   |
| S5  | 🔴 another customer's card, and a card that does not exist              | 404, byte-identical; nothing written                                           | ownership  |
| S6  | 🔴 another customer's membership, and one that does not exist           | 404, byte-identical; nothing written                                           | ownership  |
| S7  | no `mandateId`; an unknown field                                        | 400 `REQUEST_VALIDATION` naming the field                                      | validation |
| S8  | no cookie                                                               | 401; nothing written                                                           | unauth     |

**Not applicable:** `forbidden` (ownership is the whole authorisation and it answers 404),
`feature-gate`, `list`, `locale`, `pii` (the body is the membership the customer already reads),
`ratelimit` (20 a minute, asserted by the shared rate-limit meta test).
