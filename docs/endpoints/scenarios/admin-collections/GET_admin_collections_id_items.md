---
id: GET /admin/collections/{id}/items
auth: admin
feature: "—"
test: test/endpoint/admin/collection-membership.test.ts
dependsOn:
  - GET /admin/collections/{id}
  - POST /admin/collections/{id}/items
settings: []
i18n: n/a
notes: "The editor sees EVERY member and a badge saying which of them a visitor cannot. The badge is computed with the same SQL fragment the public read pages by, so the panel and the storefront cannot disagree."
---

# GET /admin/collections/{id}/items — scenarios

- **Auth:** admin · **Permission:** `collections.view`, reached by `content:manage` · **Tier:** `authenticated-read`, keyed by actor

## Why the members are a separate read at all

A rail may hold a thousand things (#553 AC 11). `collectionSchema` therefore carries `itemCount` and
never an `items` array — the defect #730 describes for taxonomy trees, which is fine until the day
the response and whatever caches it are both the problem. So the members are their own paginated
read, through the baseline list contract.

There is **no `sort`**, deliberately. `position` is the order, it is unique within a collection, and
a curated rail sorted by anything else is not the thing the editor arranged. That also makes it the
one ordered list in this codebase that needs no tiebreaker: the order is already total.

## The badge, and what makes it trustworthy

Each item carries `visible` — _would a visitor see this member?_ (T52.6 AC 9.) It is **required**
rather than optional, and that is a decision with a reason: a flag a panel must check before
rendering is a flag that goes unrendered, and a rail full of unpublished entries then looks exactly
like a rail that works.

What makes it worth having is that it is computed by `visibleMemberIds`, against the same
`visibleMembersFrom` fragment the public read pages by, with a reader holding nothing. One extra
query, bounded by the page. The alternative — a second opinion about visibility written for the
admin side — is two implementations of one rule, and they disagree the day either changes.

The test asserts **both directions**. An assertion that only checked the `false` would stay green
through a badge hard-coded to `false`, and that is the expensive direction: a badge that says
"invisible" about a member a visitor _can_ see teaches an editor to ignore it.

## Scenarios

| #   | Given / When                                                           | Then                                                                                                     | Class        |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | A rail holding an entry, a term and a user                             | 200, in stored order, each through its own typed column                                                  | happy        |
| 2   | `page` and `pageSize`                                                  | paginated in position order                                                                              | happy · list |
| 3   | A rail with no members                                                 | `{ items: [], total: 0, page: 1 }` — a page, not a 404                                                   | list         |
| 4   | An undeclared query key                                                | 400 `REQUEST_VALIDATION`                                                                                 | validation   |
| 5   | An unpublished entry member and a published one                        | `visible: false` and `visible: true`, and the list agrees with what the add returned                     | happy        |
| 6   | A made-up collection id                                                | 404 about the **rail** — not an empty page, which would say it exists and is empty                       | notfound     |
| 7   | Another organisation's collection                                      | 404, indistinguishable from scenario 6                                                                   | ownership    |
| 8   | No credentials                                                         | 401                                                                                                      | unauth       |
| 9   | A garbage token                                                        | 401, not a 500                                                                                           | unauth       |
| 10  | An operator without `content:manage`                                   | 403                                                                                                      | forbidden    |
| 11  | A rail holding a **user**                                              | the item names `memberId` and nothing about the person to a curator without `users.view`: `name` is null | pii          |
| 12  | An entry, a term and a person, read by a curator who may read accounts | `name` is the title, the term's name in the request's language, the person's name                        | happy        |
| 13  | The entry is kept for a role the curator lacks                         | still listed, `name: null`                                                                               | ownership    |

**Not applicable:** `round-trip` (a read), `conflict`, `locale`, `feature-gate`, `ratelimit`
(asserted once for the area's read tier).

## Scenario 11 is the one that could rot quietly

The item now has a `name` (#222), so an address book behind a capability granted for curating rails
is one missing check away. `record-names.ts` names a person only to an operator holding
`users.view`; everybody else reads the id alone. The assertion therefore names the user's actual email address rather
than checking for an `email` key, because the key is exactly what the serialiser would remove.
