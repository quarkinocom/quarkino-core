---
id: PATCH /admin/menus/{id}/items/reorder
auth: admin
feature: menus
test: test/endpoint/admin/menus-and-items.test.ts
dependsOn:
  - POST /admin/menus/{id}/items
settings: []
i18n: n/a
notes: "AC2. Scoped by parentId, and total since #975: the request must be a permutation of the siblings under that parent, checked inside the transaction that renumbers (#936)."
---

# PATCH /admin/menus/{id}/items/reorder — scenarios

- **Auth:** admin · **Permission:** `menus.edit` · **Feature:** `menus`
- **Depends on:** `POST /admin/menus/{id}/items`
- **Test:** `test/endpoint/admin/menus-and-items.test.ts`

## Reordering happens within one parent, and the parent is a body field

`{parentId, orderedItemIds}` — `null` or absent for the roots. So the endpoint reorders one sibling
set, never the whole tree, and an id from a different parent is a `400` before any write. That scoping
is right and `test/integration/admin-menu-reorder.test.ts` owns it as _"rejects a reorder list with a
foreign parent's id (400, atomic — no partial write)"_.

## Membership is checked; being a permutation is not

```ts
const siblings = new Set(items.filter((i) => (i.parentId ?? null) === parentId).map((i) => i.id));
for (const id of orderedItemIds) if (!siblings.has(id)) throw new BadRequestError(…);
await reorderItems(menuId, orderedItemIds);
```

`reorderItems` maps the array to `updateMany({ data: { sortOrder: index } })` inside a `$transaction`.
The array's own writes land together; nothing outside it is renumbered; and nothing rejects an array
that is not a bijection onto the sibling set.

```
A:0 B:0 C:0  →  {"orderedItemIds":[A,B]}       → 200 → A:0 C:0 B:1
                {"orderedItemIds":[A,A,B,C]}   → 200 → the duplicate's last index wins
```

That was **#936**, and this surface is the one where it bit without any special setup, because a menu
item was created with **no position at all**: `sortOrder` defaulted to `0` and the create wrote one
only if the caller sent it, so three links added the ordinary way already shared a slot before anybody
reordered anything. Both halves are repaired: the reorder is total, and the create appends.

Both rows are 400 now, through `assertPermutation` (`src/utils/ordering.ts`, #975), taken inside the
transaction that renumbers against a sibling set read there rather than in the service a statement
earlier.

The family was six over eight routes, not the four the issues named: content type fields (#843),
taxonomy terms (#881), spec groups and keys (#903), geo divisions (no issue at all) and these.

🔴 `src/repositories/content/entry-block.repository.ts` was named here as the one that refuses
correctly. It compares set **sizes** and membership, which accepts `[A,A,B,C]` over `{A,B,C}` — the
duplicate row in the trace above, because the duplicate collapses in the Set and the sizes still
agree. It is a caller of the shared guard now.

## AC2's other half: the public menu follows

The criterion asks that the reorder be atomic within its parent and that the public read reflect it.
The second half is a cache question, so S2 reads the public menu **before** the reorder to warm
`menu:v2:<slug>`, then again afterwards. Without the warming read the assertion would pass against a
`bustMenu` that never ran.

## Not applicable

- **conflict** — a repeated identical reorder is the same state.
- **ownership**, **ratelimit**, **list**, **locale**, **pii** — no per-actor scoping, no limiter, not a
  collection, nothing translatable, no user in the payload.

## Scenarios

| #   | Given / When                                                  | Then                                                                        | Class                  |
| --- | ------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------- |
| S1  | Three roots, sent reversed                                    | 200; `sortOrder` is 0,1,2 in the new order and the admin tree lists them so | `happy` · `round-trip` |
| S2  | 🔴 The public menu warmed, then the reorder (AC2)             | the public tree renders in the new order on the very next read              | `round-trip`           |
| S3  | A named `parentId`, reordering that parent's children         | 200; the children move and the roots do not                                 | `round-trip`           |
| S4  | 🔴 An id from a different parent, and an id from another menu | 400 each; **no** item's position changed                                    | `validation`           |
| S5  | A subset of a three-sibling set                               | 400; the three positions are still distinct afterwards (#936)               | `round-trip`           |
| S6  | The same id twice                                             | 400 — the row a size-plus-membership guard accepts (#936)                   | `validation`           |
| S7  | `orderedItemIds: []`; then an undeclared property             | 400 `REQUEST_VALIDATION` with `details.fields`; nothing moves               | `validation`           |
| S8  | A menu id that names nothing                                  | 404 in the envelope, not 500                                                | `notfound`             |
| S9  | The `menus` feature disabled                                  | 404                                                                         | `feature-gate`         |
| S10 | No cookie, then a garbage token                               | 401 both; the order unchanged                                               | `unauth`               |
| S11 | An admin holding `content:manage` only                        | 403; the order unchanged                                                    | `forbidden`            |
