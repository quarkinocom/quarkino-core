---
id: PUT /admin/divisions/{id}/translations/{locale}
auth: admin
feature: "—"
test: test/endpoint/admin/divisions.test.ts
dependsOn:
  - POST /admin/divisions/
settings: []
i18n: this IS the i18n surface — the localized name goes to the shared Translation store, never to a column
notes: "Idempotent by locale: writing twice replaces. An unknown place is 404 before the locale is looked at."
---

# PUT /admin/divisions/{id}/translations/{locale} — scenarios

- **Auth:** admin · **Permission:** `divisions.edit` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/divisions.test.ts`

## The shared store, never a second mechanism

The localized name goes into the same `Translation` store the rest of the admin uses — not a `nameFa`
column, and not a per-entity table. A second mechanism is how one surface starts answering in a locale
another does not know about, and the search on this same resource is the surface that would diverge
first: it reads the store.

The base `name` column is left alone. A translation is an addition, not an edit, which is what makes the
operator's own language and the panel's independent.

## `PUT`, so writing twice replaces

The unique key is (entity type, entity id, field, locale). A second write to the same locale replaces the
value rather than collecting a second row — which is what makes the endpoint safe to retry and what a
panel's save button needs.

## The order of the two refusals is a decision

The place is loaded **first**, so an unknown id with an invalid locale is a 404 rather than a locale
error. A locale error there would tell a caller which locales exist about a place that does not.

And the locale refusal is a **422**, not a 400: the request is well formed and the value is wrong. Which
locales exist is an instance's configuration rather than a shape, so the path parameter accepts any two
to ten characters and the settings do the refusing.

| #   | Given / When                                                    | Then                                                                                               | Class                           |
| --- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------- |
| S1  | a Persian name for a province                                   | 200; a `Translation` row for `division`/`name`/`fa` holds it; the base column still reads `Tehran` | happy · round-trip              |
| S2  | two writes to the same locale                                   | one row, holding the second value                                                                  | round-trip · conflict           |
| S3  | a locale the instance has not enabled                           | 422 `VALIDATION_FAILED` naming the locale; no row written                                          | validation                      |
| S4  | an unknown place, with a good locale and then a bad one         | 404 both times — the place is looked up first                                                      | notfound                        |
| S5  | an empty name · no body · without the grant · without a session | 400 naming `name`, 400, 403, 401; nothing written                                                  | validation · forbidden · unauth |
| S6  | a Persian name, then a Persian search                           | the place is found — which is the reason this endpoint exists                                      | locale                          |

Row S6 is proved by the search block this file already carried from M54 T54.4 and is referenced rather
than rewritten.

**Not applicable.** `list`, `feature-gate`, `pii`, `ratelimit`, `ownership`.
