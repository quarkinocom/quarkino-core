---
id: POST /newsletter/subscribe
auth: public
feature: "—"
test: test/endpoint/newsletter/newsletter.test.ts
dependsOn: []
settings: []
i18n: the confirmation email is a notification event, resolved per recipient
notes: "🔴 The answer differs for an address that has an account and one that does not — an unauthenticated enumeration oracle."
perf:
  notBenchable: "rate-limited — 5 in ten minutes; a load test measures the limiter"
---

# POST /newsletter/subscribe — scenarios

- **Auth:** public, and unauthenticated writes are the most-abused endpoints in the product
- **Test:** `test/endpoint/newsletter/newsletter.test.ts`

## Two branches, and the branch is visible in the answer

```ts
const existingUser = await findUserByEmail(email);
if (existingUser) { ...; return { status: "subscribed" }; }
const existing = await findNewsletterSubscriberByEmail(email);
if (existing?.consentStatus === "SUBSCRIBED") return { status: "subscribed" };
...
return { status: "pending" };
```

An address that belongs to an account is subscribed immediately and answered `subscribed`; an
address nobody has is answered `pending`. So the response distinguishes "this address has an account
here" from "it does not", to any unauthenticated caller, five times per ten minutes per address they
come from. AC 4 asks for exactly the opposite — "does not leak that fact" — and the scenario is
written to that criterion, `skip`ped, and filed as [#908](../../../../issues/908).

The rest of the product is careful about this: the auth flows answer identically whether or not the
account exists. This endpoint is the exception, and it is the one anybody can reach from a footer.

## 🔴 A stranger cannot restore a withdrawn consent — #909, F-060

The account branch was `upsertSubscribedForUser`, an unconditional write to `SUBSCRIBED` plus
`setMarketingConsent(user.id, true)`, with nothing asked of the caller. Anybody who knew an address could
put its owner back on the list, with no mail to tell them. The branch now asks who is calling: the
signed-in owner of the address restores their own consent at once (S5b); anybody else is treated as a
stranger.

A stranger's request for an address that opted out (with or without an account) arms a confirmation link
and mails it to the address. The row keeps `UNSUBSCRIBED`, its `unsubscribedAt` and its unsubscribe token
until the link is followed (F-060), so a request anybody can make neither undoes the objection nor erases
the record of when it was made, and the old unsubscribe link keeps working. The account's marketing
consent is not moved. Only `GET /newsletter/confirm/{token}` puts the address back on the list (and
clears `unsubscribedAt` there). Tests S5 and S6 in `test/endpoint/newsletter/newsletter.test.ts`.

## Scenarios

| #   | Given / When                                                                     | Then                                                                                                                                                             | Class      |
| --- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | An address nobody has                                                            | 200 `pending`; a PENDING row with a hashed token and an expiry; one confirmation notification                                                                    | happy      |
| S2  | A **different input**: an address belonging to an account                        | 200 `subscribed`; the row is SUBSCRIBED and linked to the user; the account's marketing consent is set; **no** confirmation email                                | happy      |
| S3  | The same new address twice                                                       | one row, refreshed — the unique key is the address                                                                                                               | conflict   |
| S4  | 🔴 An address with an account, and one without (AC4)                             | the two answers should be indistinguishable; they are `subscribed` and `pending` — `skip`ped, see [#908](../../../../issues/908)                                 | pii        |
| S5  | 🔴 An UNSUBSCRIBED account holder, re-subscribed by a stranger (#909, **F-060**) | 200 `pending`; the row stays `UNSUBSCRIBED` with its `unsubscribedAt`, the account's consent stays false, and one confirmation is mailed to the owner            | round-trip |
| S5b | The same account holder, signed in, subscribing their own address                | 200 `subscribed`; consent restored, and no confirmation mail — a proven address is not asked again                                                               | round-trip |
| S6  | An UNSUBSCRIBED address with **no** account, re-subscribed (**F-060**)           | 200 `pending`; the row keeps `UNSUBSCRIBED`, its `unsubscribedAt` and its unsubscribe token; a confirmation link is armed and mailed; the link alone restores it | round-trip |
| S7  | `email: "not-an-address"`, an unknown `source`, an undeclared property           | 400 `REQUEST_VALIDATION` naming the field, three times                                                                                                           | validation |
| S8  | An already-SUBSCRIBED address with no account                                    | 200; **no** second confirmation email — a subscribe cannot be used to mail somebody a link repeatedly                                                            | round-trip |
| S9  | Six subscribes inside the window                                                 | 429 in the standard envelope                                                                                                                                     | ratelimit  |
| S10 | The 200 body                                                                     | one field, `status` — no id, no token, no row internals                                                                                                          | pii        |

**Not applicable:** `unauth`/`forbidden` — public by design. `notfound` — there is no id to miss; an
unknown address is the ordinary case. `list`, `locale`, `feature-gate`, `ownership`.
