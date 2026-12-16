---
id: GET /admin/menus/{id}
auth: admin
feature: menus
test: test/endpoint/admin/menus-and-items.test.ts
dependsOn:
  - POST /admin/menus/{id}/items
settings: []
i18n: n/a
notes: "The assembled tree, including DISABLED items — the admin read is the editing surface and must show what the public one omits."
---

# GET /admin/menus/{id} — scenarios

- **Auth:** admin · **Permission:** `menus.view` · **Feature:** `menus`
- **Depends on:** `POST /admin/menus/{id}/items`
- **Test:** `test/endpoint/admin/menus-and-items.test.ts`

## The admin tree and the public tree are different trees

`buildItemTree(items, activeOnly)` is called with `activeOnly: false` here and `true` for the public
read. So a disabled item — and its whole subtree — is present in this response and absent from
`GET /menus/{slug}`.

That is the correct asymmetry and it is easy to get backwards: an editing surface that hid disabled
items would make them unrecoverable through the interface that disabled them. S3 asserts both sides in
one scenario, because either alone is consistent with the wrong rule.

## Order within a parent is `sortOrder`, and it is no longer usually a tie

Items used to be created with no position at all — `sortOrder` defaulted to `0` and the create only
wrote one if the caller sent it — so siblings routinely shared a position and the tree's order among
them was whatever the query returned. That was **#936**, filed from this bundle; the create appends
now, per parent.

This document still asserts the **structure** (which item is whose child) rather than the sequence,
except in the reorder scenarios where the sequence is the point — that split is about what each
document owns, not about the ordering being unreliable. Rows written before the repair still tie, and
this wave deliberately does not renumber them.

## Not applicable

- **round-trip**, **conflict**, **validation** — a read with one path parameter.
- **ownership**, **ratelimit**, **list**, **locale** — no per-actor scoping, no limiter, not a
  collection, nothing translatable.

## Scenarios

| #   | Given / When                           | Then                                                               | Class          |
| --- | -------------------------------------- | ------------------------------------------------------------------ | -------------- |
| S1  | A menu with two roots and a child      | 200; the child is nested under its parent, not flat                | `happy`        |
| S2  | A menu with no items                   | 200 with `items: []`                                               | `happy`        |
| S3  | 🔴 An item disabled                    | present here **with** its subtree; absent from `GET /menus/{slug}` | `happy`        |
| S4  | An id that names nothing               | 404 in the envelope, not 500                                       | `notfound`     |
| S5  | The `menus` feature disabled           | 404                                                                | `feature-gate` |
| S6  | No cookie, then a garbage token        | 401 both                                                           | `unauth`       |
| S7  | An admin holding `content:manage` only | 403                                                                | `forbidden`    |
| S8  | The body                               | no `passwordHash`, token or e-mail                                 | `pii`          |
