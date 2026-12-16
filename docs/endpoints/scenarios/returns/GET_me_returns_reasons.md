---
id: GET /me/returns/reasons
auth: user
feature: "—"
test: test/endpoint/returns/claims.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: per-locale
notes: "The reasons are an owner's rows, not a constant — so deactivating one has to take it off the storefront, and the operational half of each row must not travel with it."
---

# GET /me/returns/reasons — scenarios

- **Auth:** user · **Permission:** none beyond a session
- **Test:** `test/endpoint/returns/claims.test.ts`

## Why this is a list of rules rather than a list of labels

Each reason carries its own: a deadline in days or none at all, and whether evidence is required. The
storefront cannot hard-code any of it, because an owner adds a reason without a deploy — which was
the whole point of moving the fourteen-day figure out of a constant and into a row.

So the scenario that matters compares **two reasons whose rules differ**. `withdrawal` has a
fourteen-day window and needs no evidence; `authenticity` has no deadline at all and needs evidence.
A list that returned one shape for everything satisfies a single-row assertion and tells the
storefront nothing.

## 🔴 The row has an operational half, and it is not the customer's business

`restocks` and `refundsShipping` decide what happens to the goods and the carriage once a return is
accepted. They are the shop's policy. Publishing them would also tell a claimant which reason is
cheapest for them to pick, which is an invitation to choose the reason rather than state it.

The guard is a **pair**, and neither half alone holds it:

| Sabotage                                           | Reddens |
| -------------------------------------------------- | ------- |
| the query selects `restocks` and `refundsShipping` | nothing |
| the response schema admits them                    | nothing |
| both together                                      | S3      |

`additionalProperties: false` on the reason item is the enforcement; the `select` is the statement of
intent. This is the **fourth** surface in this lane with that shape, after the export status read,
the saved-preset row and the importer catalogue. A single-layer sabotage coming back green says the
other layer is holding, not that the test is blind — and the cost is that a refactor removing either
sees nothing fail.

S3 asserts the premise too: the stored row demonstrably _has_ the fields being withheld.

## An inactive reason is absent, not refused

A reason still offered after the owner deactivated it is a claim the customer raises and the service
then refuses — a round trip through a form for an answer the list already knew. S2 removes one and
asserts the others are still there, because "the list is empty" also passes a one-sided assertion.

## Scenarios

| #   | Given / When                           | Then                                                                                                                                                               | Class  |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| S1  | A signed-in customer reads the reasons | 200; `withdrawal` carries a 14-day window and no evidence requirement, `authenticity` carries no deadline and requires evidence — two shapes, not one              | happy  |
| S2  | 🔴 The owner deactivates a reason      | It is absent from the list, and the others remain                                                                                                                  | happy  |
| S3  | 🔴 Any successful read                 | Every reason names exactly `key`, `name`, `nameKey`, `deadlineDays`, `requiresEvidence` — no `restocks`, no `refundsShipping`, while the row demonstrably has them | pii    |
| S4  | Any successful read                    | `Cache-Control: private, no-store` — one customer's view of an instance's rules is not for a shared cache                                                          | happy  |
| S5  | No session                             | 401                                                                                                                                                                | unauth |

**Not applicable.** `validation` — the route takes no body and declares no querystring. `notfound` —
a collection, and an empty one is still a 200. `round-trip` — a read. `conflict` — no write.
`forbidden` — there is no capability above "signed in"; every customer sees the same rules.
`feature-gate` — returns are not behind a flag. `list` — short by construction, one row per reason
the owner defined, and unpaginated on purpose. `ownership` — the rules are the instance's, not a
customer's. `ratelimit` — not metered.

## i18n

`nameKey` travels beside `name` so a storefront can localise the reason itself rather than render the
owner's English. Recorded rather than asserted here: the catalogue lookup is `request-locale.ts`'s,
which is a shared file this lane may not touch, and `claim-locale.test.ts` covers the negotiation on
the raise path.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
