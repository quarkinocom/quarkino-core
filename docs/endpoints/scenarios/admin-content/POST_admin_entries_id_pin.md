---
id: POST /admin/entries/{id}/pin
auth: admin
feature: "—"
test: test/endpoint/admin/entry-structure.test.ts
dependsOn:
  - GET /admin/entries/{id}
  - DELETE /admin/entries/{id}/pin
i18n: per-locale
notes: "One call reaches every locale row of the piece and the response says how many. 🔴 #1010 — it reaches another organisation's piece too, and an entry the operator may not read."
---

# POST /admin/entries/{id}/pin — scenarios

- **Auth:** admin · **Permission:** `content.*.publish` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}`, `DELETE /admin/entries/{id}/pin`
- **Test:** `test/endpoint/admin/entry-structure.test.ts`

## The state belongs to the piece, not to the row the operator was looking at

An article pinned in English is pinned in Italian. That single sentence decides the whole shape: the
write applies to the **translation group** in one statement, not to the named row and not row by row
in a loop, which would leave a half-pinned piece if it failed at the third locale.

So the assertion that matters is about **rows the caller did not name**. A 200 saying `affected: 1`
about a three-locale piece is a failure no single-row check would see, and that is why the happy
scenario builds a piece in three locales and asserts the count, the order and `pinnedBy` on all
three.

The columns live on the row rather than in a group-level table, deliberately: a separate table would
be a second place for the same fact, and every content list in the product would have to join to it.

## The expiry is not enforced where you would put it

A `CASE ... pinned_until > NOW()` in the ordering expression is exact to the millisecond in SQL and
inexpressible in Prisma's `orderBy`, so it would have given the storefront one ordering rule and the
panel another. The expiry is instead swept on the content-schedule cadence, beside the scheduled
publish and unpublish it is a sibling of. A pin can therefore outlive its expiry by up to one sweep —
**identically on every surface**, which is the guarantee that matters and the same one a scheduled
unpublish already gives.

`test/integration/entry-pins.test.ts` owns the sweep, its idempotence and the ordering on both
surfaces. This file does not restate them; it asserts the wire contract of the write.

## 🔴 The gate says `publish`, and today that admits exactly the same people as `edit`

The route gates pinning on `content.*.publish` rather than minting a `pin` verb, on the reasoning
that pinning and publishing both decide what the public sees. The reasoning is sound and the
distinction is currently **unobservable**: `content.*` is reached only by the `content:manage`
capability, which expands with `MANAGE` — every verb, publish included — and a role holds capability
aliases, never raw permissions. So `can_publish` and `can_edit` admit and refuse the same actors.

Scenario 11 pins that rather than letting the route's comment imply a boundary that cannot be drawn
today. It is not a defect in this endpoint; it is the same shape as #1001 and #1002 — _nothing is
wrong today only because two things coincide, and nothing pins the coincidence._ See #1017.

It also means the bundle's AC 5 — _"an operator without `content.*.publish` is 403 on both
endpoints"_ — is satisfiable only by an operator with no content capability at all, which is the
ordinary `forbidden` scenario.

## 🔴 #1010 — the write has no access model at all

`postPinEntry` passes the entry id and the actor id. `loadPinnable` resolves through
`findEntryById(entryId)`, which accepts a viewer and is called without one, and takes no
organisation.

```
alpha: POST /admin/entries/{beta's three-locale piece}/pin  -> 200 {"affected":3}
```

All three of beta's rows are pinned, with `pinnedBy` set to alpha's user and a change-history row
each. An entry restricted to roles the operator lacks is pinned just as readily. The repair is the
one `duplicateEntry` and `runAssistAction` already use: resolve through `findEntryInOrganization` and
answer 404.

## Scenarios

| #   | Given / When                                                           | Then                                                                               | Class          |
| --- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------- |
| 1   | 🔴 A piece in three locales, `order: 2`                                | 200 `affected: 3`; all three rows carry the order and the actor                    | `round-trip`   |
| 2   | 🔴 An expiry a week out                                                | 200, `pinnedUntil` the same instant as an ISO string, and the row agrees           | `round-trip`   |
| 3   | Pinning an already-pinned piece with a new order                       | 200 — the order moves, it is not a conflict                                        | `conflict`     |
| 4   | `order: 100001`, `order: -1`, `until: "not-a-date"`, an undeclared key | 400 `REQUEST_VALIDATION` naming the field                                          | `validation`   |
| 5   | An expiry in the past                                                  | 400 `BAD_REQUEST`, and nothing is written                                          | `validation`   |
| 6   | A type with pinning switched off                                       | 400, and nothing is written                                                        | `feature-gate` |
| 7   | An id no entry has                                                     | 404 `NOT_FOUND`                                                                    | `notfound`     |
| 8   | No cookie, then a garbage token                                        | 401 both times                                                                     | `unauth`       |
| 9   | An admin holding every capability but this one                         | 403, and nothing is written                                                        | `forbidden`    |
| 10  | 🔴 The same actors against the edit-gated neighbour                    | admitted and refused identically — the publish/edit split is not expressible today | `forbidden`    |
| 11  | 🔴 Another organisation's piece                                        | **should** 404; today 200 with `affected: 3` — `skip`, #1010                       | `ownership`    |
| 12  | 🔴 A piece restricted to a role the operator lacks                     | **should** 404, as the plain read is; today 200 — `skip`, #1010                    | `ownership`    |
| 13  | The response body                                                      | carries no credential material                                                     | `pii`          |

**Not applicable.** `list` — not a collection. `locale` — the endpoint takes no locale parameter
_because_ it applies to all of them; scenario 1 is that property. `ratelimit` — the ordinary admin
write tier, proved for every route at once in `test/endpoint/_meta/rate-limit-policy.test.ts`.
