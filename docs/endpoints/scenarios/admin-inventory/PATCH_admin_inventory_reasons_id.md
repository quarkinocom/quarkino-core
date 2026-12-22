---
id: PATCH /admin/inventory/reasons/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/inventory-vocabulary.test.ts
dependsOn:
  - POST /admin/inventory/reasons
settings: []
i18n: n/a
notes: "The wording, the order and the picker. Not the kind and not the key — those are refused twice over, and the 400 is the layer you actually meet."
---

# PATCH /admin/inventory/reasons/{id} — scenarios

- **Auth:** admin · **Permission:** `inventory.config` (reachable from `settings:manage` and from `inventory_config:manage` — #1033)
- **Test:** `test/endpoint/admin/inventory-vocabulary.test.ts`

## 🔴 The kind and the key are immutable, and the guard you meet is not the guard the code advertises

Movements are already filed under both. Re-filing them retrospectively is a rewrite of history rather
than an edit — a report run last quarter and the same report run today would disagree, and neither would
be wrong. So the kind and the key are fixed once written.

That rule is enforced **twice**, and the layers answer differently:

| Layer                         | What it does                                                    | What the caller sees                          |
| ----------------------------- | --------------------------------------------------------------- | --------------------------------------------- |
| `updateStockReasonBodySchema` | does not declare `kind` or `key`, `additionalProperties: false` | **400 `REQUEST_VALIDATION`**, "Unknown field" |
| `updateStockReasonForAdmin`   | refuses a value differing from what is stored                   | 409 `inventory.reason_kind_immutable`         |

Through the route you always get the 400: the schema refuses the field before the service sees it, so
the service's two 409s are unreachable from the API. They are not dead code — an internal caller and a
future importer go through the service — but a test that asserted 409 here would be asserting something
the endpoint cannot do. S2 asserts the 400, and this document records where the 409 lives, because the
schema's own comment says the pair is deliberate and a reader should not "fix" one of them.

## 🔴 A system reason may be renamed and never switched off

The wording is the operator's — nobody should have to live with a label a developer chose — but
`isActive: false` on a reason a write path names in code would make checkout fail at the point of sale.
So renaming is 200 and deactivating is 409, and the two are one scenario apart. S4 and S5 are written as
a pair because either alone is satisfied by an implementation that got the other backwards: a check that
refused all writes to a system reason passes S5 and fails S4, which is the more likely mistake and the
one that leaves an operator unable to fix a typo.

## Not applicable

`list`, `conflict` on the ordinary path (the only 409s are the immutability and system rules, which are
their own scenarios), `ownership` (instance-wide by decision), `feature-gate`, `locale`, `pii`,
`ratelimit` (tier `authenticated-write`, derived and centrally asserted).

| #   | Given / When                                                                                         | Then                                                                                  | Class              |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------ |
| S1  | `{ name: "Flood damage" }`                                                                           | 200; the row renamed and the kind, key, `isSystem` and `isActive` untouched           | happy · round-trip |
| S2  | `{ kind: "adjustment" }` · `{ key: "other" }`                                                        | 400 `REQUEST_VALIDATION` naming the field — refused by the schema, before the service | validation         |
| S3  | `{ isActive: false }` then `{ isActive: true }` on an operator reason                                | 200 both times; it leaves the picker and comes back, and stays readable throughout    | happy · round-trip |
| S4  | `{ name: "…" }` on a SYSTEM reason                                                                   | 200 — the wording is the operator's                                                   | happy              |
| S5  | `{ isActive: false }` on a SYSTEM reason                                                             | 409 `CONFLICT` — a write path names it and checkout would fail                        | conflict           |
| S6  | `{ sortOrder: 5 }`                                                                                   | 200, and the reasons list shows it in its new place within its kind                   | round-trip         |
| S7  | `{}` · `{ nope: 1 }` · a 121-character name · `sortOrder: -1`                                        | 400 naming `_`, `nope`, `name`, `sortOrder`                                           | validation         |
| S8  | an id that never existed                                                                             | 404 `NOT_FOUND` in the standard envelope                                              | notfound           |
| S9  | a rename, then the audit log                                                                         | one `stock_reason.write` row naming the actor and the key                             | round-trip         |
| S10 | a role with neither `settings:manage` nor `inventory_config:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 with no `details.fields` whatever the body             | forbidden · unauth |

## 🔴 S3 asserts what deactivation is FOR, not just that the column moved

Setting `isActive` false has to do two things: take the reason out of the picker and leave it readable
for the movements that cite it. The first is the default listing, the second is `?includeInactive=true`.
A test that only read the row back would be green against an implementation that deleted it — which is
precisely the behaviour AC4 exists to prevent — so S3 reads both listings rather than the row.
