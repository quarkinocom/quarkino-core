---
id: PATCH /admin/menus/{id}/items/{itemId}
auth: admin
feature: menus
test: test/endpoint/admin/menus-and-items.test.ts
dependsOn:
  - POST /admin/menus/{id}/items
settings: []
i18n: n/a
notes: "AC1 lives here: own parent, own descendant and another menu's item are three different refusals, all 400 with the tree unchanged. A move also gives the item a position at the end of its new siblings (#936). ✅ #935 fixed in wave 8: the icon it points at is a USE, so the delete is a 409 unless forced, and a forced delete drops the cached menu. A field refusal here is 422 with `details.fields`, and the merged href is re-validated against the merged link type (#939)."
---

# PATCH /admin/menus/{id}/items/{itemId} — scenarios

- **Auth:** admin · **Permission:** `menus.edit` · **Feature:** `menus`
- **Depends on:** `POST /admin/menus/{id}/items`
- **Test:** `test/endpoint/admin/menus-and-items.test.ts`

## AC1, and it holds in all three of its forms

The criterion asks that an item cannot become its own ancestor and cannot be moved under an item of a
different menu, both rejected with the tree unchanged. The service checks three things, in order, and
each has its own message:

```ts
if (newParentId === itemId)                        → "An item cannot be its own parent."
if (newParentId && isDescendant(items, newParentId, itemId))
                                                   → "Cannot move an item under its own descendant."
assertPlacement(items, newParentId, subtreeHeight(items, itemId))
                                                   → "Parent item does not belong to this menu."
```

The third is the cross-menu case, and it falls out of `items` being **this menu's** items: a parent id
from another menu is simply not in the list, so `assertPlacement` reports it as not belonging. That is
the correct answer arrived at structurally rather than by a comparison somebody had to remember to
write — which is the good version of this, and worth recording so a refactor that starts loading all
items keeps the guard.

The re-validation is gated on `input.parentId !== undefined && input.parentId !== item.parentId`, so a
PATCH that re-sends the same parent skips all three checks. Correct, and worth an assertion: a no-op
reparent must not be refused by a cycle check comparing an item to itself.

S3 reads the whole tree back after each refusal, because "rejected" and "rejected after writing" look
identical from the response.

## The icon can be deleted out from under this item

`iconAssetId` is a real foreign key with `onDelete: SetNull`, so an operator deleting the asset leaves
the item intact and iconless — which is right. What is not right is what the **public** read serves
afterwards: `deleteMedia` busts composed content pages and never calls `bustMenu`, so `menu:v1:<slug>`
keeps the deleted asset's URL for up to its 3600-second TTL. And the delete is not even refused: a menu
icon is not an `Attachment` row and is not counted by the delete guard, though the orphan report
_does_ count it — two guards, one question, two answers.

That was **#935**, fixed in wave 8: the delete guard asks the orphan report's own question now — every declared relation, not just `Attachment` rows — and `deleteMedia` busts `menu:v1:<slug>` for every menu that rendered the icon. S7 asserts both halves. Since M76 T76.2 (#1319) the key is `menu:v2:<slug>`, and the menus are found through the index each one files the assets it rendered in while it assembles, rather than by asking the menu tables before the asset's row goes.

## Reparent depth is measured on the moved SUBTREE

`subtreeHeight(items, itemId)` rather than `0`, so moving a two-level branch under a parent that could
accept a leaf is refused. `test/integration/admin-menu-reorder.test.ts` owns that case; this document
asserts the guards it does not.

## A move is also a change of position

A `parentId` change re-validates the cycle and the depth, and then `moveMenuItem` writes the new parent
**together with** the position it earns under it: the end of its new siblings (#936). The item used to
carry its old index across, so an item at `2` landed beside one at `0` and tied with whatever arrived
third — the create defect, re-created by a move, and answered the same way.

**Its own children keep their positions.** They are still each other's siblings and their order was
authored; re-appending them would be a second defect wearing the first one's repair. S4c asserts that,
because a scenario that checks only the moved item cannot tell the two apart.

**The parent is written in exactly one place.** The scalar update no longer carries `parentId`, so a
move cannot be half-applied by two statements that disagree about which siblings the item has.
`sortOrder` is not an accepted input here either — see `POST /admin/menus/{id}/items` for the argument.

## Not applicable

- **conflict** — nothing about an item is unique.
- **ownership**, **ratelimit**, **list**, **locale** — no per-actor scoping, no limiter, not a
  collection, nothing translatable.

## Scenarios

| #   | Given / When                                                                            | Then                                                                                         | Class                  |
| --- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | `{label}`, then `{isActive: false}`                                                     | 200 each; the row follows, and the disabled item leaves the public tree with its subtree     | `happy` · `round-trip` |
| S2  | A valid reparent under a sibling                                                        | 200; the tree re-nests and the public read follows                                           | `happy` · `round-trip` |
| S3  | 🔴 `parentId` = itself; then its own descendant; then an item of **another menu** (AC1) | 400 each, with three different messages; the tree is byte-for-byte unchanged after all three | `validation`           |
| S4  | A reparent to the parent it already has                                                 | 200 — a no-op must not trip the cycle check                                                  | `happy`                |
| S4b | A move of an item at index 2 to a parent whose children end at 0                        | 200; the moved item is at **1**, the existing child still at 0, and the public tree agrees   | `round-trip`           |
| S4c | A move of an item that has children of its own                                          | 200; the item appends, its children keep the order they were authored in                     | `round-trip`           |
| S4d | An update body carrying `sortOrder`                                                     | 400 `REQUEST_VALIDATION` — the position is assigned, not supplied (#936)                     | `validation`           |
| S5  | `linkType: "NONE"` with an href kept; then both icon fields at once                     | 422 `VALIDATION_FAILED` each with `details.fields`; the row unchanged (#939)                 | `validation`           |
| S6  | An item id belonging to **another menu** in the path                                    | 404; that item is unchanged                                                                  | `notfound`             |
| S7  | 🔴 The icon asset deleted after the item was cached publicly                            | **skipped (#935)** — the row nulls, and the public menu still serves the dead URL            | `round-trip`           |
| S8  | The `menus` feature disabled                                                            | 404                                                                                          | `feature-gate`         |
| S9  | No cookie, then a garbage token                                                         | 401 both; the row unchanged                                                                  | `unauth`               |
| S10 | An admin holding `content:manage` only                                                  | 403; the row unchanged                                                                       | `forbidden`            |
| S11 | The 200 body                                                                            | no `passwordHash`, token or e-mail                                                           | `pii`                  |
