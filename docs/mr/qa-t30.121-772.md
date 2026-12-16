# T30.121 — The customer's own membership: state, renewal and the stored card

Closes #772

Six endpoints, and **no test in the suite reached any of them before this branch**. That turned out
to be the story rather than a footnote: two of the six answer 500 on every success, one answers an
empty object, and the surface the other three describe cannot be populated by any code path in the
product. All four had a thorough test suite pointed one layer below them.

## What is here

| File                                            |                                            |
| ----------------------------------------------- | ------------------------------------------ |
| `test/endpoint/account/memberships.test.ts`     | 37 tests over four endpoints               |
| `test/endpoint/account/payment-cards.test.ts`   | 20 tests over two endpoints                |
| `test/endpoint/account/_membership-fixtures.ts` | plan, membership and stored-card factories |
| `docs/endpoints/scenarios/profile/`             | six scenario documents                     |

## 🔴 Five defects, none fixed here

| Issue    | Priority |                                                                                                                                  |
| -------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **#889** | critical | `GET /me/memberships/{id}` and `POST /me/memberships/{id}/auto-renew` answer 500 on every success — and the write commits anyway |
| **#890** | high     | A revoked card stays attached, and auto-renewal can be turned back on against it                                                 |
| **#891** | high     | Nothing ever authorises a mandate, so the stored-card surface is unreachable and no membership can renew                         |
| **#892** | medium   | Revoking a card twice calls the gateway twice, and a stolen card becomes a customer's choice                                     |
| **#895** | low      | Deleting a stored card answers `{}` because its response schema declares no fields                                               |

Every one of them is a schema or a shared-logic change, so by the lane contract's rule 4 none rides
in this merge request. The scenarios assert current behaviour instead, each carrying the inversion
in its own failure message so whoever fixes the defect is told what to change the test to.

### #889 — the one to read first

Both broken endpoints send the service's wrapper object at a response schema describing the
**unwrapped** subscription:

```ts
readOwnSubscription(...)  ->  { subscription: SubscriptionView }
response: { 200: subscriptionResponseSchema }   // required: id, planId, planKey, status, …
```

fast-json-stringify finds none of the seven required properties and throws. `GET /me/memberships`
works, and works for exactly this reason: its schema has the `subscriptions` wrapper the service
returns. The convention is right; two of the three schemas were written against the inner object.

On the write endpoint the serialiser runs after the handler, so the row is updated and the customer
is told the request failed. Measured:

```
POST {"autoRenew": false} -> 500   row afterwards: autoRenew=false, endsAt unchanged, ACTIVE
```

The proposed fix is verified and posted on the issue: wrapping both response schemas turns **exactly
three** tests red — the three that assert the 500 — and moves nothing else.

## Why a service with a thorough suite still shipped this

`test/integration/membership-account-control.test.ts` covers all seven of #772's acceptance criteria.
It calls `readOwnSubscription`, `setAutoRenew`, `nextCharge`, `listOwnMandates` and `revokeMandate`
**as functions**. A return value never meets a response schema, so the suite that was most careful
about this feature was structurally blind to the layer where it is broken.

That is the reusable finding. Coverage of a service is not coverage of its endpoint, and the gap is
not "some cases were missed" — it is a whole class of defect that the layer under test cannot
produce.

## The acceptance criteria

| AC                                                                                 | Where                                                                                                |                                                                                                 |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 1 — another customer's id is a 404 on **every** endpoint, asserted per endpoint    | `{id}` S3, next-charge S6, auto-renew S9, delete-card S8, and the two list endpoints' ownership rows | ✅ six separate assertions, not one                                                             |
| 2 — that 404 is byte-identical to a not-found 404                                  | `{id}` S4, next-charge S7, auto-renew S10, delete-card S9                                            | ✅ whole bodies compared, not status codes                                                      |
| 3 — grace is visible and distinct, with the date                                   | list S2/S3                                                                                           | ✅ on the list · 🔴 unreachable on the single read (#889)                                       |
| 4 — turning renewal off is not a cancellation                                      | auto-renew S2                                                                                        | ✅ four fields asserted unchanged                                                               |
| 5 — off and on again costs no period and no duplicate charge                       | auto-renew S3                                                                                        | ✅ against a seeded card (#891)                                                                 |
| 6 — the card is described only as the provider describes it; no card data anywhere | next-charge S4/S5, cards S3/S7                                                                       | ✅                                                                                              |
| 7 — replacing the mandate revokes the old provider-side token                      | delete-card S1                                                                                       | ⚠️ the revoke half is asserted at the gateway seam; there is no _replace_ flow to assert (#891) |

AC 5 and AC 7 are the two that #891 limits. Both are asserted at the layer that can be reached, and
the shortfall is written into the scenario documents rather than left to look like coverage.

## Sabotage runs

Every 🔴 scenario was proved able to fail. Each patch was applied at an anchor asserted unique
(`assert old in s and s.count(old) == 1`) and restored with `git checkout -- <path>`.

| #   | The break                                             | Went red                                                      |
| --- | ----------------------------------------------------- | ------------------------------------------------------------- |
| 1   | `isInGrace` always false                              | list S2 only — S3 stayed green, which is what the pair is for |
| 2   | `readOwnSubscription` drops the owner condition       | `{id}` S3 and S4                                              |
| 3   | the gateway is never told on revoke                   | delete-card S1 and S6                                         |
| 4   | `describe()` leaks `providerToken`                    | **nothing** — see below                                       |
| 4b  | the response schema declares `providerToken` too      | cards S3                                                      |
| 5   | revoke stops detaching the mandate                    | delete-card S3 — S4 stayed green, again the pair              |
| 6   | the two card 404s carry different `message` strings   | **nothing** — see below                                       |
| 6b  | the two card 404s render from different `messageKey`s | delete-card S9                                                |
| fix | both response schemas wrapped, as #889 proposes       | exactly the three 500-asserting scenarios                     |

**Sabotage 3 is the one worth keeping.** With the gateway never told, delete-card S1 went red and S2
— "the row says REVOKED" — stayed **green**. A test written against the row rather than the seam
would have passed an implementation that revokes nothing at the provider, which is precisely the
failure AC 7 names.

**Sabotage 4 found the real guard.** Leaking the token from the mapper left the PII scenario green,
because the response schema strips undeclared fields. Only declaring it in the schema turned the
scenario red. So for `GET /me/payment-cards` the enforcing layer is the **schema**, not `describe()`
— worth knowing before anybody relaxes one trusting the other.

**Sabotage 6 missed, and the distinction matters.** Changing the two 404s' `message` strings changed
nothing on the wire: `NotFoundError` carries both a message and a `messageKey`, and the error handler
renders from the key. The test was sound; the patch edited a field the response never reads. The
check is _did the scenario I meant to break go red_ — not _did the patch apply_, and not _did
something go red_.

## A flake the sabotage run caught in my own tests

Sabotage 4 produced an unexpected failure in cards S2, the ordering assertion. It was not the
sabotage: both list endpoints order by `createdAt desc`, `@default(now())` gave two rows written in
the same millisecond the same value, and Postgres returned the tie either way. Both ordering
scenarios now set `createdAt` explicitly, and the area ran green three times in a row afterwards.

A sabotage run is a second pass over your own tests under a changed system, which is a place flakes
surface. Worth taking seriously when one fails for the wrong reason.

## Two notes for review

**The stored-card fixtures reach past the API deliberately.** There is no request a customer can
make that puts a card on their account (#891), so seeding with Prisma is not a shortcut here — it is
the only way to reach the surface. Both scenario documents say so, and cards S1 asserts the
emptiness itself, so the gap becomes a failing test the day the purchase flow is wired.

**`DELETE /me/payment-cards/{id}` validates its id with `subscriptionIdParamsSchema`.** The shape is
right and the behaviour is correct, but the name says the wrong thing for a mandate id. Not filed —
it is a rename, and it would collide with anyone else editing that file this round.

## The check

```
npm run typecheck                      4 tsconfigs, clean
npx vitest run test/endpoint/account    9 files, 188 tests passed
npx vitest run test/endpoint/_meta/     21 files, 146 tests passed
```

57 of those 188 are new. `perf` is omitted from every scenario document's front-matter — these are
benchable and unbenched, and benchmarking belongs to the coordinator on a quiet machine.
