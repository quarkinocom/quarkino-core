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

## 🔴 A stranger can restore a withdrawn consent

The account branch is `upsertSubscribedForUser`, whose `update` sets `consentStatus: "SUBSCRIBED"`,
`unsubscribedAt: null`, and whose caller also calls `setMarketingConsent(user.id, true)`. Nothing
checks who is asking.

So: an account holder unsubscribes, and anybody at all — no session, no proof of address ownership —
posts their address to this endpoint and puts them back on the list, with their account's marketing
consent flag flipped back on and **no confirmation email sent to them**. The non-account branch does
the opposite in the same situation: an unsubscribed address that has no account gets a fresh
double opt-in and stays `PENDING` until _they_ click.

Filed as [#909](../../../../issues/909). The scenario asserts the behaviour the account branch should
have and is `skip`ped with the link; its mirror — the non-account branch doing the right thing — is
asserted, because that contrast is the argument.

## Scenarios

| #   | Given / When                                                           | Then                                                                                                                              | Class      |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | An address nobody has                                                  | 200 `pending`; a PENDING row with a hashed token and an expiry; one confirmation notification                                     | happy      |
| S2  | A **different input**: an address belonging to an account              | 200 `subscribed`; the row is SUBSCRIBED and linked to the user; the account's marketing consent is set; **no** confirmation email | happy      |
| S3  | The same new address twice                                             | one row, refreshed — the unique key is the address                                                                                | conflict   |
| S4  | 🔴 An address with an account, and one without (AC4)                   | the two answers should be indistinguishable; they are `subscribed` and `pending` — `skip`ped, see [#908](../../../../issues/908)  | pii        |
| S5  | 🔴 An UNSUBSCRIBED account holder, re-subscribed by a stranger         | should require the account holder's own act; it silently re-subscribes — `skip`ped, see [#909](../../../../issues/909)            | round-trip |
| S6  | An UNSUBSCRIBED address with **no** account, re-subscribed             | back to PENDING with a fresh token and a new confirmation email — consent re-proven, which is the contrast                        | round-trip |
| S7  | `email: "not-an-address"`, an unknown `source`, an undeclared property | 400 `REQUEST_VALIDATION` naming the field, three times                                                                            | validation |
| S8  | An already-SUBSCRIBED address with no account                          | 200; **no** second confirmation email — a subscribe cannot be used to mail somebody a link repeatedly                             | round-trip |
| S9  | Six subscribes inside the window                                       | 429 in the standard envelope                                                                                                      | ratelimit  |
| S10 | The 200 body                                                           | one field, `status` — no id, no token, no row internals                                                                           | pii        |

**Not applicable:** `unauth`/`forbidden` — public by design. `notfound` — there is no id to miss; an
unknown address is the ordinary case. `list`, `locale`, `feature-gate`, `ownership`.
