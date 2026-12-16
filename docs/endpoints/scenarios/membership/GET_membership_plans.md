---
id: GET /membership/plans
auth: public
feature: "—"
test: test/endpoint/membership/public-plans.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The shelf. Anonymous and publicly cacheable, deliberately: the response cannot vary by viewer. Carries the entry that PRICES a plan, not a price."
---

# GET /membership/plans — scenarios

- **Auth:** public (anonymous)
- **Test:** `test/endpoint/membership/public-plans.test.ts`

## What this closes

`listPublicPlans` had **no caller anywhere in `src/`**. It filters to `active: true,
visibility: "PUBLIC"` in the query rather than after it — so an invite-only plan is _absent_ rather
than removed downstream — and that filtering had never run outside a test. M48 T48.1a AC 6 was
satisfied by a function nothing could reach, and a regression in it could not have been noticed on
any surface (**#1043**).

## 🔴 The assertion a post-filter would pass, and the one it would not

"the invite-only plan is not in the response" is true of a query that fetched it and dropped it
afterwards — and that is a different system. An unlisted plan carried into this process is a name a
truncated log, an error payload or the next developer's `console.log` can leak.

**The first version of this scenario's AC 4 could not fail.** It counted
`membershipPlan.count({ where: { active, visibility } })` and compared it to the response's length,
which is the predicate written out a second time rather than an observation of the call. Replacing
the service's `where` with a `.filter()` after the query left every scenario green. S2b spies on
`prisma.membershipPlan.findMany` and asserts what the query **handed back** — the boundary the
service's own comment makes its claim about — and the post-filter reddens it.

## The shopper's projection, not the operator's

`listPublicPlans` returned the operator's `PlanView`. While nothing called it that was invisible; a
route pointed at it would have published `entitlements` (the shop's internal permission
vocabulary), `customerGroupId` (its segmentation) and its category ids. The function whose job is
to serve the public returns a `PublicPlanView` now, and the response schema declares only those
fields — two locks, because `fast-json-stringify` drops what is not declared, so a field added to
the service's view later cannot become public by appearing in a response.

## No price, on purpose

A plan carries `productEntryId` and no price. A price is not a property of a plan: it belongs to the
entry, resolved against a currency, a customer group and the shop's tax behaviour, and `/catalog`
already answers that with the whole context. Two answers to one question is how they come to
disagree. `productEntryId: null` is a plan that exists only to be **granted** — it is listed, and
the null is what tells a storefront there is nothing to put in a basket.

## Anonymous, and the cache header is why it must stay that way

There is no `authenticateOptional` hook, unlike `/catalog`. The response is identical for every
caller **by construction**: the service takes an organisation and nothing else, so a token would be
parsed on every request and never read. That is also what lets the route carry
`Cache-Control: public` — a response that quietly starts varying by viewer under that header is a
cache-poisoning bug that looks like a performance improvement. S7 asserts the equality and the
header **together**, in one scenario, so they cannot drift apart.

| #   | Given / When                                          | Then                                                                   | Class     |
| --- | ----------------------------------------------------- | ---------------------------------------------------------------------- | --------- |
| S1  | an active, publicly visible plan                      | 200; the whole shopper's projection, field for field                   | happy     |
| S2  | 🔴 an invite-only plan beside a public one — **AC 2** | absent from the body; both rows still exist                            | list      |
| S2b | 🔴 the same, watching the query — **AC 4**            | the **query** returned only the public row; a post-filter reddens this | list      |
| S3  | 🔴 inactive plans, public and invite-only — **AC 3**  | both absent; the rows still exist                                      | list      |
| S4  | 🔒 a plan with entitlements and a customer group      | no entitlement key, group id, category id or `visibility` in the body  | pii       |
| S5  | a public plan with no product entry                   | listed, with `productEntryId: null` — grantable, not purchasable       | happy     |
| S6  | another organisation's plan                           | absent                                                                 | ownership |
| S7  | 🔴 anonymous vs signed-in                             | byte-identical bodies, and `Cache-Control: public`                     | happy     |
| S8  | no plans at all                                       | `{ "plans": [] }`, not a 404                                           | list      |

**Not applicable:** `validation` (no body, no query, no path parameter), `unauth` / `forbidden`
(anonymous by design — see above), `notfound` (takes no id), `conflict`, `round-trip` (read-only),
`feature-gate` (there is no `memberships` feature flag; the admin catalogue is ungated too),
`locale` (a plan's name and description are the operator's own strings, not translated here),
`ratelimit` (app default; the response is publicly cacheable).
