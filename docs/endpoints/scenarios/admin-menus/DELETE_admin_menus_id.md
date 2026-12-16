---
id: DELETE /admin/menus/{id}
auth: admin
feature: menus
test: test/endpoint/admin/menus-and-items.test.ts
dependsOn:
  - POST /admin/menus/
settings: []
i18n: n/a
notes: "AC4: cascades the items and busts the cache, so the public route stops serving immediately rather than at the TTL. Both halves asserted."
---

# DELETE /admin/menus/{id} — scenarios

- **Auth:** admin · **Permission:** `menus.destroy` · **Feature:** `menus`
- **Depends on:** `POST /admin/menus/`
- **Test:** `test/endpoint/admin/menus-and-items.test.ts`

## AC4 has two halves and the second is the one a test usually forgets

The criterion asks that deleting a menu remove its items **and** not leave the public route serving a
stale cached copy. The first half is a database cascade and is easy to assert. The second is a Redis
key, and the failure mode is invisible for an hour: the row is gone, the read is served from
`menu:v2:<slug>`, and every assertion made against the database passes.

So S2 warms the cache deliberately before the delete — a read that populates it — and asserts the 404
afterwards. Without the warming read the scenario would pass against a `bustMenu` that never ran,
because a cold cache 404s for the right reason by accident. That is the whole trick of testing an
invalidation: the cache has to be **hot** before the write, or the test proves nothing.

## What it does not reach

Deleting a menu does not touch the assets its items used as icons, and it should not — an icon is a
library file, not part of the menu. The reverse direction is where the gap is: deleting the **asset**
leaves this menu's cached copy serving its URL, because `deleteMedia` busts composed content pages and
not menus. That is **#935**, and it is asserted from the item document rather than here.

## Not applicable

- **validation**, **conflict** — no body, and a second delete is the `notfound` row.
- **pii**, **round-trip body** — 204 carries none; the round trip is the re-read.
- **ownership**, **ratelimit**, **list**, **locale** — no per-actor scoping, no limiter, not a
  collection, nothing translatable.

## Scenarios

| #   | Given / When                                                      | Then                                                           | Class                  |
| --- | ----------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------- |
| S1  | A menu with a nested tree                                         | 204; the menu row and **every** item, at every depth, are gone | `happy` · `round-trip` |
| S2  | 🔴 The public read warmed into cache first, then the delete (AC4) | the next public read is a 404, not the cached copy             | `round-trip`           |
| S3  | A second menu                                                     | untouched — its items and its cached copy both survive         | `round-trip`           |
| S4  | The same menu deleted twice; then an id that names nothing        | 404 both, in the envelope, not 500                             | `notfound`             |
| S5  | The `menus` feature disabled                                      | 404                                                            | `feature-gate`         |
| S6  | No cookie, then a garbage token                                   | 401 both; the menu survives                                    | `unauth`               |
| S7  | An admin holding `content:manage` only                            | 403; the menu survives                                         | `forbidden`            |
