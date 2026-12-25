---
id: POST /admin/taxonomies/
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "The key is the public address and is immutable after create — so every rule about it is enforced here or not at all. An unknown contentTypeKeys entry is a 400."
---

# POST /admin/taxonomies/ — scenarios

- **Auth:** admin · **Permission:** `taxonomy.create`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## The key is the only field that cannot be corrected later

`PATCH /admin/taxonomies/{id}` refuses a `key` change — the key is the public address
(`GET /taxonomies/{key}`), it is the cache key prefix, and it is what `contentTypeKeys` and every
TAXONOMY field's `config.taxonomyKey` point at. So the format rule and the uniqueness rule are
enforced **here or nowhere**, and both get their own scenario rather than riding on a happy path.

## `contentTypeKeys` is a reference, and it is resolved

An entry in `contentTypeKeys` that names no content type is a 400. That matters more than it looks:
the list is what decides whether a term may be assigned to an entry at all
(`PUT /admin/entries/{id}/terms` refuses a taxonomy the type is not in), so a typo here would
produce a vocabulary that silently applies to nothing. An **empty** list means "every type", which is
the opposite of a typo's effect and is asserted beside it.

## Not applicable

- **ownership** — a taxonomy is instance-wide; there is no second owner to test against.
- **feature-gate**, **ratelimit**, **locale**, **pii** — no flag, no limiter, no translatable input on
  create, no user in the payload.
- **list** — not a collection read.

## Scenarios

| #   | Given / When                                                                                          | Then                                                                                                                                                             | Class                  |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | A hierarchical taxonomy with a description                                                            | 201; the row persists with `hierarchical: true` and `isActive: true`                                                                                             | `happy` · `round-trip` |
| S2  | A flat one with `hierarchical: false` and two `contentTypeKeys`                                       | 201; both stored verbatim                                                                                                                                        | `happy` · `round-trip` |
| S3  | The same key twice                                                                                    | 409; **one** row exists                                                                                                                                          | `conflict`             |
| S4  | A key with an uppercase letter or a space                                                             | 400 `REQUEST_VALIDATION` with `details.fields` naming `key`                                                                                                      | `validation`           |
| S5  | `contentTypeKeys` naming a type that does not exist                                                   | 400; nothing created                                                                                                                                             | `validation`           |
| S6  | A body with no `name`                                                                                 | 400 with `details.fields`                                                                                                                                        | `validation`           |
| S7  | No cookie, then a garbage token                                                                       | 401 both; nothing created                                                                                                                                        | `unauth`               |
| S8  | An admin holding `media:manage` only                                                                  | 403; nothing created                                                                                                                                             | `forbidden`            |
| S9  | An audit row after a create                                                                           | one `taxonomy.create` event naming the row                                                                                                                       | `round-trip`           |
| S10 | An operator of another organisation (a tenant) who holds the permission, writing a vocabulary or term | 403 `FORBIDDEN`, key `taxonomy.vocabularies_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
| S11 | `pathPattern: "/brand/{slug}"`; none; `"/brand/"`                                                     | 201 storing it; 201 with `pathPattern: null`; 422 `settings.term_path_needs_slug` naming `pathPattern`, no row                                                   | `happy` · `validation` |
