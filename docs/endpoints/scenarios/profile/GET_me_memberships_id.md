---
id: GET /me/memberships/{id}
auth: user
feature: "—"
test: test/endpoint/account/memberships.test.ts
dependsOn:
  - GET /me/memberships
settings: []
i18n: n/a
notes: "✅ #889 fixed — it answers 200 in the same envelope the list uses, and grace is visible here now too."
---

# GET /me/memberships/{id} — scenarios

- **Auth:** user
- **Depends on:** `GET /me/memberships`
- **Test:** `test/endpoint/account/memberships.test.ts`

## 🔴 This endpoint has never returned 200

`readOwnSubscription` returns `{ subscription: SubscriptionView }`. The route declares
`response: { 200: subscriptionResponseSchema }`, and that schema is the subscription itself, with
`required: ["id","planId","planKey","status","inGrace","startsAt","source"]`. The serialiser gets
an object holding one key, `subscription`, found none of the seven, and threw — so every successful
read was a 500 in the standard envelope (**#889**).

✅ **Fixed in wave 5.** The route declares `subscriptionResponseEnvelopeSchema` — the wrapper the
service returns and the list already had. The envelope was the half to keep: one membership read on
its own should not be a different shape from the same membership read in a list, and S1 now asserts
exactly that by comparing the two responses rather than a fixture.

Everything else about the endpoint is right. The ownership check is a single query
(`where: { id, userId }`), so another customer's membership and one that does not exist produce the
same 404 with the same body; the parameter schema rejects an over-long id with `details.fields.id`;
both 401 paths are correct. The one thing it cannot do is answer.

S1 and S2 asserted **the 500 as current behaviour**, each carrying the inversion in its own failure
message — and both went red on the repair, which is what that was for. S2b was added beside them as
S2's control: `inGrace: true` asserted alone passes against a computation that returns true for
everything.

## Why the existing tests did not catch it

`test/integration/membership-account-control.test.ts` covers all seven of #772's acceptance
criteria — and calls `readOwnSubscription`, `setAutoRenew`, `nextCharge`, `listOwnMandates` and
`revokeMandate` **as functions**. Asserting the service's return value never meets the route's
response schema, so a suite that is genuinely thorough about this feature is blind to the layer
where it is broken. That is the reason to write an endpoint test for a service that already has
one, and it is worth stating plainly: the endpoint tests here are not a second opinion on the
service, they are the first test of the wire.

## The 404 is the interesting half

AC 2 asks that a wrong-owner 404 be **byte-identical** to a not-found 404, which is a stronger
claim than both being 404. S3 and S4 compare the two whole response bodies, not their status
codes, because a difference in the message — "you do not own that" against "no such membership" —
is an enumeration oracle that a status-code comparison cannot see.

| #   | Given / When                             | Then                                                                             | Class      |
| --- | ---------------------------------------- | -------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 the caller's own membership           | 200; the body **equals** that membership's element in the list (**#889**, fixed) | happy      |
| S2  | 🔴 the caller's own membership, in grace | 200 with `inGrace` true and `graceEndsAt` set — AC 3, reachable here at last     | happy      |
| S2b | an active membership outside any grace   | 200 with `inGrace` false — S2's control, so "in grace" is not a constant         | happy      |
| S3  | 🔴 another customer's membership id      | 404 `NOT_FOUND` — AC 1                                                           | ownership  |
| S4  | 🔴 an id that does not exist             | 404 whose **whole body is byte-identical** to S3's — AC 2                        | notfound   |
| S5  | an id of 70 characters                   | 400 `REQUEST_VALIDATION` with `details.fields.id`                                | validation |
| S6  | no cookie, then a garbage token          | 401 both times, same envelope                                                    | unauth     |
| S7  | the 404, under `Accept-Language: fa`     | translated message, `NOT_FOUND` code unchanged                                   | locale     |

**Not applicable:** `round-trip` (read-only), `forbidden` (no capability to lack — ownership is the
whole authorisation, and it answers 404), `conflict`, `feature-gate`, `list`, `ratelimit` (app
default). `pii` cannot be asserted over a 200 body that does not exist; the leak assertion for the
same projection is written over the list instead, which serves the identical `SubscriptionView`.
