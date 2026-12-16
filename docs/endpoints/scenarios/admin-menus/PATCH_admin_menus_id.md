---
id: PATCH /admin/menus/{id}
auth: admin
feature: menus
test: test/endpoint/admin/menus-and-items.test.ts
dependsOn:
  - POST /admin/menus/
settings: []
i18n: n/a
notes: "The slug is immutable by schema — not declared on the update body — which is what keeps the public cache key from ever drifting from its row."
---

# PATCH /admin/menus/{id} — scenarios

- **Auth:** admin · **Permission:** `menus.edit` · **Feature:** `menus`
- **Depends on:** `POST /admin/menus/`
- **Test:** `test/endpoint/admin/menus-and-items.test.ts`

## The slug is immutable, and that is what makes the cache key safe

`updateMenuBodySchema` declares `name`, `location`, `layout`, `locale` and `isActive`, sets
`additionalProperties: false`, and does **not** declare `slug`. Sending one is a
`400 REQUEST_VALIDATION` before any handler runs. The comment above the schema gives the reason in six
words: _the frontend fetches by it_.

The first draft of this document had a scenario for renaming a slug and reasoned carefully about which
key `bustMenu` would clear — the row is loaded before the write, so it would bust the old one, which is
the one the cache holds. All true, and all unreachable. The run corrected it.

What is worth keeping is why the immutability matters here specifically. The public cache is keyed
`menu:v2:<slug>`, so a mutable slug would let the key drift from the row: one write, two keys, and the
old one serving a menu that no longer answers at that address until its TTL. Making the slug immutable
removes the whole class rather than handling it, which is why `bustMenu(menu.slug)` needs no care about
ordering at all.

Every other write on this surface busts that one key, and S3 asserts the bust on the read immediately
after a change that the public tree can show.

## Deactivating is the reversible retirement

`isActive: false` makes the public read resolve to `null` — a 404 for a single-slug request — while
the menu and every item survive. S4 asserts the round trip in both directions, so a deactivation that
quietly dropped items would be visible.

## Not applicable

- **conflict** — the only unique column is the slug, and the slug cannot be changed, so this endpoint
  has no collision to have.
- **ownership**, **ratelimit**, **list**, **locale** — no per-actor scoping, no limiter, not a
  collection, nothing translatable.

## Scenarios

| #   | Given / When                                                                      | Then                                                                                                          | Class                       |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------- |
| S1  | `{name}`                                                                          | 200; the name changes and the slug, layout and `isActive` do not                                              | `happy` · `round-trip`      |
| S2  | `{layout, location}`                                                              | 200; both persist                                                                                             | `happy` · `round-trip`      |
| S3  | 🔴 A `slug` in the body; the public read warmed, then a rename of an item's label | 400 for the slug — it is not a declared property; the warmed public tree shows the new label on the next read | `validation` · `round-trip` |
| S4  | `isActive: false`, then `true`                                                    | the public read 404s then resolves; every item survives both ways                                             | `round-trip`                |
| S5  | `name: ""`; then an undeclared property                                           | 400 `REQUEST_VALIDATION` each with `details.fields`; the row unchanged                                        | `validation`                |
| S6  | An id that names nothing                                                          | 404 in the envelope, not 500                                                                                  | `notfound`                  |
| S7  | The `menus` feature disabled                                                      | 404                                                                                                           | `feature-gate`              |
| S8  | No cookie, then a garbage token                                                   | 401 both; the row unchanged                                                                                   | `unauth`                    |
| S9  | An admin holding `content:manage` only                                            | 403; the row unchanged                                                                                        | `forbidden`                 |
