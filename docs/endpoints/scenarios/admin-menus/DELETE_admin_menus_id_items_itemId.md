---
id: DELETE /admin/menus/{id}/items/{itemId}
auth: admin
feature: menus
test: test/endpoint/admin/menus-and-items.test.ts
dependsOn:
  - POST /admin/menus/{id}/items
settings: []
i18n: n/a
notes: "Cascades the subtree — deleting a heading takes its children with it, which is the behaviour an operator must be able to predict from the response and cannot."
---

# DELETE /admin/menus/{id}/items/{itemId} — scenarios

- **Auth:** admin · **Permission:** `menus.destroy` · **Feature:** `menus`
- **Depends on:** `POST /admin/menus/{id}/items`
- **Test:** `test/endpoint/admin/menus-and-items.test.ts`

## Deleting a heading deletes the section

`MenuItem.parent` cascades, so removing an item removes its whole subtree in one statement. That is the
right rule for navigation — an orphaned child would have nowhere to render — and it is the one place
on this surface where a single request can destroy more than it names.

The 204 says nothing about how much went. S2 counts the rows before and after, at every depth, because
"the item is gone" is true whether one row or six were removed.

Compare the media surface, which refuses a delete while anything is attached and names the count.
Nothing equivalent happens here: there is no warning, no count in the response, and no `force` flag,
because the subtree is _part of_ the item rather than a separate thing referencing it. Recorded as the
contract rather than filed, but it is the kind of asymmetry an operator learns once, expensively.

## The cache is busted under the menu's slug

`bustMenu(menu.slug)` after the delete, so the public read reflects it immediately. S3 warms the cache
first — without a hot cache the assertion would pass against a bust that never ran.

## Not applicable

- **validation**, **conflict** — no body; a second delete is the `notfound` row.
- **pii**, **round-trip body** — 204 carries none.
- **ownership**, **ratelimit**, **list**, **locale** — no per-actor scoping, no limiter, not a
  collection, nothing translatable.

## Scenarios

| #   | Given / When                                               | Then                                                         | Class                  |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------ | ---------------------- |
| S1  | A leaf item                                                | 204; the row is gone and its siblings survive                | `happy` · `round-trip` |
| S2  | 🔴 A heading with children and grandchildren               | 204; **every** descendant row is gone, counted at each depth | `round-trip`           |
| S3  | 🔴 The public read warmed first, then a delete             | the next public read no longer carries the item              | `round-trip`           |
| S4  | An item of **another menu** in the path                    | 404; that item and its subtree survive                       | `notfound`             |
| S5  | The same item deleted twice; then an id that names nothing | 404 both, in the envelope, not 500                           | `notfound`             |
| S6  | The `menus` feature disabled                               | 404                                                          | `feature-gate`         |
| S7  | No cookie, then a garbage token                            | 401 both; the item survives                                  | `unauth`               |
| S8  | An admin holding `content:manage` only                     | 403; the item survives                                       | `forbidden`            |
