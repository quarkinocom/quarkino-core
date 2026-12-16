---
id: GET /admin/memberships/
auth: admin
feature: "—"
test: test/endpoint/admin/memberships-list.test.ts
dependsOn:
  - GET /admin/membership-plans/
settings: []
i18n: n/a
notes: "Every customer's memberships in one list, by plan, status, source, customer and end date. The organisation is the plan's. Experimental."
---

# GET /admin/memberships/ — scenarios

- **Auth:** admin · **Permission:** `subscriptions.list`
- **Test:** `test/endpoint/admin/memberships-list.test.ts`

## The organisation is the plan's

A subscription has no organisation column; it belongs to its plan's, and every read narrows through the
plan, as `listSubscriptionsFor` does for one customer. So a `planId` of another organisation is not
refused and not a leak: it matches nothing, as an unknown one does (S5 asks for it and counts zero while
the other organisation's row exists).

## `expiringBefore` is the question "who is about to lose it"

It selects memberships whose `endsAt` is before the instant; one with no end (a lifetime grant) never
matches, and a lapsed one does, so the panel adds `status=ACTIVE` for the ones still running (S3). A
value that is not a date-time is a 400 naming the parameter. The list answers the customer by `userId`
and nothing else about them: their name and address are on the customer, behind the customer's own
permission, so this list does not widen who may read a person.

Granting and revoking stay on the customer (`POST /admin/commerce/customers/{userId}/memberships`),
with their own permission, `subscriptions.process`.

## Not applicable

- **round-trip**, **conflict**, **notfound**, **ownership**, **ratelimit**, **locale**, **feature-gate** — a
  read with no id and no per-actor scoping.

## Scenarios

| #   | Given / When                                                                                                           | Then                                                                                                        | Class                    |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------ |
| S1  | Two memberships, one bought and one granted                                                                            | 200, newest first; each names the customer by id, the plan and the entitlements; no grant reason or address | `happy` · `list` · `pii` |
| S2  | `planId`, `status`, `source`, `userId` and a combination                                                               | each narrows with the filtered total                                                                        | `list`                   |
| S3  | `expiringBefore` over a soon, a later, an endless and a lapsed membership; with `status`; a bad value                  | the earlier ones only, the endless never; 400 naming the parameter                                          | `list` · `validation`    |
| S4  | An empty list; `sort=endsAt`; `page=2&pageSize=2`; a date bound; an undeclared sort, an unknown status, `pageSize=500` | 200 with no rows; ordered; paged with the total; 400 naming the parameter                                   | `list` · `validation`    |
| S5  | 🔴 Two organisations; an operator in one; the other's plan id                                                          | only its own; the other's plan matches nothing                                                              | `ownership`              |
| S6  | No cookie; a garbage token; an admin without memberships                                                               | 401, 401, 403                                                                                               | `unauth` · `forbidden`   |
