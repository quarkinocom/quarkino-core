---
id: POST /me/memberships/{id}/auto-renew
auth: user
feature: "—"
test: test/endpoint/account/memberships.test.ts
dependsOn:
  - GET /me/memberships
settings: []
i18n: n/a
notes: "✅ #889 fixed — 200 carrying the NEW autoRenew value, which the view did not publish until the repair asked for it. ✅ #890 fixed — arming renewal now needs an ACTIVE mandate, not merely a non-null pointer."
---

# POST /me/memberships/{id}/auto-renew — scenarios

- **Auth:** user
- **Depends on:** `GET /me/memberships`
- **Test:** `test/endpoint/account/memberships.test.ts`

## ✅ It worked, and it told the customer it did not — #889, fixed in wave 5

Same cause as `GET /me/memberships/{id}`: the handler sent `{ subscription: … }` at a response
schema describing the unwrapped subscription, and fast-json-stringify threw (**#889**). The
difference is that this one is a **write**, and the serialiser runs after the handler. The row was
updated; the customer got `INTERNAL_SERVER_ERROR`.

🔴 **And the repair found a second, quieter half of the same harm.** With the envelope in place the
endpoint answered 200 — with a body that could not say whether automatic renewal was on, because
`SubscriptionView` did not carry `autoRenew` at all. An endpoint whose entire purpose is to set one
flag was answering without it, so a customer still had no way to confirm what they had just done.
`autoRenew` is on the view now, and S1 asserts the NEW value rather than the status. The card is
deliberately not: `mandateId` is a pointer to a credential, and `GET /me/payment-cards` is where a
customer looks at their cards.

Measured on a healthy membership:

```
POST {"autoRenew": false} -> 500   row afterwards: autoRenew=false, endsAt unchanged, ACTIVE
POST {"autoRenew": true}  -> 500   row afterwards: autoRenew=true
```

A customer who believes the error retries. The retry is harmless — the notification fires only on
an actual change, so nobody is emailed twice — but they still cannot tell whether renewal is on or
off without going back to the list. That is why S1 asserts the 500 **and the committed row**
together: the pair is the defect, and either half alone understates it.

## Turning it off is not a cancellation, and that is a claim about four fields

AC 4 says the membership runs to its paid end date. The way that goes wrong is not a status change
anybody would miss — it is `endsAt` being trimmed to now, or `cancelledAt` being stamped "for
tidiness". S2 asserts all four of `endsAt`, `status`, `cancelledAt` and `graceEndsAt` are byte-identical
across the write, because "not a cancellation" is exactly the set of things that must not move.

## Off and on again, and what "no lost period" means

AC 5 asks for neither a duplicate charge nor a lost period. Both reduce to: the mandate is **kept**
when renewal goes off. If it were detached, turning renewal back on would need the card entered
again, and the window between the two presses would be a period nobody was charged for. The
service comments say so and S3 asserts it — the same `mandateId`, the same `endsAt`, before and
after the round trip.

The one-notification rule ("told once when it goes off, not when it is already off") is covered at
the service layer in `test/integration/membership-account-control.test.ts` and is not re-asserted
here. The route adds nothing to it, and two tests of one rule disagree the day the rule changes.

## ✅ Turning it on needs a card that can be CHARGED — #890, fixed in wave 5

`setAutoRenew` refused `autoRenew: true` when `mandateId` was null and never looked at the
mandate's **status** — the same rule the check constraint behind it encodes
(`auto_renew = false OR mandate_id IS NOT NULL`). A membership still pointing at a card revoked at
the gateway passed both, so a customer could arm renewal against a card that will be refused.

It reads `mandate.status` in the same query now and requires `ACTIVE`. **S5 answers 409, identical
to S4's "no card at all"** — deliberately the same answer, because from the customer's side "we
have no usable card for this" is one fact and naming which of the two gives them nothing to do
differently.

The **constraint is unchanged**, and that is a decision rather than an omission. It encodes the
floor — a subscription claiming to renew with nothing at all behind it — which is still worth
refusing at the database. Saying the stronger thing would need the mandate's `status`, which is
another table, so a `CHECK` cannot express it; a trigger could, but it would have to fire on
`payment_mandates` too, and then either cascade a business decision from inside a trigger or refuse
a customer's card deletion because a membership points at it. Both are worse than the rule living
where the rest of the rule lives.

| #   | Given / When                                                                       | Then                                                                                                      | Class      |
| --- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 `{"autoRenew": false}` on a membership renewing normally                        | 200 whose body carries `autoRenew: false`, and the row agrees (**#889**, fixed)                           | happy      |
| S2  | 🔴 the same write                                                                  | `endsAt`, `status`, `cancelledAt`, `graceEndsAt` all unchanged — AC 4                                     | round-trip |
| S3  | 🔴 off, then on again before the end date                                          | same `mandateId`, same `endsAt`; no re-entry, no lost period — AC 5                                       | round-trip |
| S4  | `{"autoRenew": true}` on a membership with no card                                 | 409 `CONFLICT` `membership.auto_renew_needs_card`                                                         | conflict   |
| S5  | 🔴 `{"autoRenew": true}` on a membership whose card was revoked                    | 409, byte-identical to S4; nothing is written (**#890**, fixed)                                           | conflict   |
| S6  | `{"autoRenew": "yes"}`                                                             | 400 `REQUEST_VALIDATION`, `details.fields.autoRenew` = "Must be of type boolean."                         | validation |
| S7  | `{}`                                                                               | 400, `details.fields.autoRenew` = "This field is required."                                               | validation |
| S8  | `{"autoRenew": false, "admin": true}`                                              | 400, `details.fields.admin` = "Unknown field." — the body is closed                                       | validation |
| S9  | 🔴 another customer's membership id                                                | 404, and their row is untouched — AC 1                                                                    | ownership  |
| S10 | 🔴 an id that does not exist                                                       | 404 **byte-identical** to S9 — AC 2                                                                       | notfound   |
| S12 | 🔴 `{"autoRenew": true}` on an EXPIRED, CANCELLED, SUSPENDED or PENDING membership | 409 `membership.not_active`; nothing is written. Switching it **off** stays 200 on any status (**F-526**) | conflict   |
| S11 | no cookie, then a garbage token                                                    | 401 both times, and no row anywhere changes                                                               | unauth     |

**Not applicable:** `forbidden` (ownership is the whole authorisation and it answers 404),
`feature-gate`, `list`, `locale` (the 404 message translation is asserted on the sibling read; this
endpoint's own success body is unreachable), `pii` (same reason), `ratelimit` (app default).
