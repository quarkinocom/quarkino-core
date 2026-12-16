---
id: DELETE /me/payment-cards/{id}
auth: user
feature: "—"
test: test/endpoint/account/payment-cards.test.ts
dependsOn:
  - GET /me/payment-cards
settings: []
i18n: n/a
notes: "🔴 The gateway is told first and that is right (AC 7). It answers with the card it revoked (#895, §6.5) — it used to answer `{}`. Params: its own schema since #896. ✅ #892 and #890 fixed — the claim travels with the write, and every subscription naming the mandate forgets it, not only those still renewing."
---

# DELETE /me/payment-cards/{id} — scenarios

- **Auth:** user
- **Depends on:** `GET /me/payment-cards`
- **Test:** `test/endpoint/account/payment-cards.test.ts`

## The one thing this endpoint gets exactly right

AC 7 asks that the provider-side token be revoked rather than merely forgotten locally, and
`revokeMandate` does it in the right order: the gateway is told **first**, and the local row is
marked only if that succeeded. The reverse order is the trap — a row marked revoked while the
gateway still honours the token is the worst of both, because we believe we cannot charge them and
the authorisation is still live.

S1 asserts it at the gateway seam, with a fake provider that records the token it was handed, and
checks that token is the **stored** one. Asserting only "the row says REVOKED" would pass on an
implementation that never called the provider at all, which is precisely the failure AC 7 names.

S12 covers the honest fallback: a provider with no `revokeMandate` at all. The local row is still
cleared, with a warning logged rather than a silent pretence that the gateway was told.

## Revoking a card is not cancelling a membership

Anything renewing on the card stops renewing and runs to its paid end date. S3 asserts the
membership's `endsAt`, `status` and `cancelledAt` are untouched while `autoRenew` goes false — the
same four-field claim as the auto-renew endpoint's AC 4, because it is the same promise reached
from the other side.

## ✅ The path parameter is validated by its own schema now — #896

This route takes a **mandate** id and declared `subscriptionIdParamsSchema`, which four routes in
the same file use for an actual subscription id. The two are identical — `{ id: string, maxLength:
64 }` — so nothing misbehaved, and that was the whole reason it was worth a row: the endpoint was
correct **by coincidence**, and the coincidence was written down nowhere. The day somebody tightens
that schema for the four (a pattern, a shorter bound, a prefix), this route's validation would
change with it, silently, in a review that is looking at subscriptions.

It declares `mandateIdParamsSchema` now. `spec:diff` reports **no contract change** — the same
schema under a new name.

🔴 **And the scenario that proves it had to be structural.** The first version asserted only that the
two schema objects are equal-but-distinct, and stayed green with the route pointed back at the
subscription one. Of course it did: the schemas are identical, so no request can tell which one a
route declares. S13 reads the route source and asserts both that the card delete names the mandate
schema and that nothing else does — because a name nothing checks is the state this issue was filed
about.

## 🔴 Where it stops being right

✅ **The detach was filtered by `autoRenew: true` — #890, fixed in wave 5.** A membership whose
renewal was already off kept `mandateId` pointing at the card that had just been revoked, and the
only guard on arming renewal was "is `mandateId` non-null" — so `next-charge` said nothing was due
while the renewal run picked the row up and failed on it every sweep.

The filter was doing two jobs — deciding which memberships stop renewing, and deciding which forget
the card — and it was only ever correct for the first. It is gone; every subscription naming the
mandate forgets it. `chargeMandate`'s hard-decline branch carried the identical filter and now goes
through the same function, so the two cannot drift. S4 asserts the pointer is cleared on the
already-off path, S4b that renewal cannot be re-armed afterwards.

Detaching here does not cost what `setAutoRenew`'s "keep the card" comment protects: that keeps a
**working** card through an off/on cycle so it need not be re-entered. This card does not work.

**No state is checked before acting.** A second delete returns 200 and calls the gateway a second
time. An `UNUSABLE` card — the gateway said this will never work again — is rewritten to `REVOKED`,
which the schema defines as the state where somebody _chose_ it. After that, `unusableReason` is
the only trace that a card was killed rather than removed, and it is not served (**#892**). S6 and
S7 assert both.

`chargeMandate`, twenty lines above in the same file, refuses a non-ACTIVE mandate before touching
the gateway, with a comment about chargebacks. The guard exists in this file. It is on the other
function.

**The response is the card it revoked**, with its new status. It used to be `{}`: the handler sent
`{ mandate }` and the schema was `{ type: "object" }` with no properties, which fast-json-stringify
serialises as nothing (**#895**). That was the quiet twin of #889 — the same
route-schema-does-not-match-the-payload mistake, once producing a 500 and once producing silence,
and silence is the one that survives review.

§6.5 settled what a DELETE answers for all three of #895's routes. The item shape is shared with
`GET /me/payment-cards` rather than restated, so the two cannot drift and the provider token cannot
start travelling here alone.

| #   | Given / When                                          | Then                                                                                | Class      |
| --- | ----------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 a stored card, a provider that records revocations | the gateway is called with the **stored token**, before the row is marked — AC 7    | happy      |
| S2  | the same call                                         | the row is `REVOKED` with `revokedAt` set; the list still shows it                  | round-trip |
| S3  | 🔴 a membership renewing on that card                 | `autoRenew` false; `endsAt`, `status`, `cancelledAt` unchanged — not a cancellation | round-trip |
| S4  | 🔴 a membership whose renewal was **already off**     | forgets the card too; still not a cancellation (**#890**, fixed)                    | round-trip |
| S4b | 🔴 …then arming renewal against it                    | 409, the row is unwritten, and the renewal sweep's filter no longer matches it      | conflict   |
| S5  | any successful delete                                 | `200 { mandate }` — the card, `REVOKED`, and no provider token (**#895**)           | happy      |
| S6  | 🔴 deleting the same card twice                       | 200 twice, and the gateway is called twice (**#892**)                               | conflict   |
| S7  | 🔴 deleting a card the gateway marked `UNUSABLE`      | becomes `REVOKED`; "nobody chose it" is lost (**#892**)                             | conflict   |
| S8  | 🔴 another customer's card id                         | 404, and their row is still `ACTIVE` with its token — AC 1                          | ownership  |
| S9  | 🔴 an id that does not exist                          | 404 **byte-identical** to S8 — AC 2                                                 | notfound   |
| S10 | an id of 70 characters                                | 400 `REQUEST_VALIDATION` with `details.fields.id`                                   | validation |
| S13 | 🔴 the route's own params schema (#896)               | it declares the MANDATE schema, and nothing else does — read from the source        | validation |
| S11 | no cookie, then a garbage token                       | 401 both times, and the card is still `ACTIVE`                                      | unauth     |
| S12 | a provider that cannot revoke at the gateway          | the local row is still cleared rather than left, and the shortfall is logged        | happy      |

**Not applicable:** `forbidden` (ownership is the whole authorisation and it answers 404),
`feature-gate`, `list`, `locale` (the 404 envelope's translation is asserted on the membership
read; this endpoint's success body has no content to translate), `pii` (the success body is the card's display fields —
the token-absence assertion lives on `GET /me/payment-cards`, which serves the same projection),
`ratelimit` (app default).
