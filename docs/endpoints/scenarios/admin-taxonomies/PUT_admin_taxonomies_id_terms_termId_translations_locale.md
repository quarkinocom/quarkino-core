---
id: PUT /admin/taxonomies/{id}/terms/{termId}/translations/{locale}
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/{id}/terms
settings:
  - i18n_active_locales
  - i18n_default_locale
i18n: per-locale
notes: "The write echoes the BASE term, not the translation — the localized value is read back through the public taxonomy read. A locale the instance does not offer is a 422 with the field named."
---

# PUT /admin/taxonomies/{id}/terms/{termId}/translations/{locale} — scenarios

- **Auth:** admin · **Permission:** `taxonomy.edit`
- **Depends on:** `POST /admin/taxonomies/{id}/terms`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## The response is not where the round-trip is

`translateTermForAdmin` writes through `writeTranslation` — which is registry-checked, locale-checked
and length-checked — and then returns `toTermNode(term)`, the **base** term. So a `PUT` that stores
`ساعت‌ها` answers with `Watches`, and a test that read the response body to confirm the write would
conclude nothing was written.

That is the endpoint's declared contract (`termResponseSchema` is the base term, and the sibling
division translation endpoint answers the same way), so it is documented rather than filed. It does
mean the round-trip has to be made somewhere real, and there are two such places: the `Translation`
rows, and `GET /taxonomies/{key}` with a locale. The scenarios use both, because the second is the one
a reader actually experiences and the first is the one that survives a rendering change.

## The three-state locale rule

- **`?locale=fa` with a translation** → the Persian name and description.
- **`?locale=fa` with none** → the base value, not a blank and not a 404. Falling back is the M28
  rule; a half-translated vocabulary must still render.
- **A locale the instance does not offer** → the write is a **422** with `details.fields.locale`,
  because storing a translation for a language nothing serves is a silent no-op waiting to be
  discovered. `assertEnabledLocale` is the same gate the entry translation endpoints use.

The cache is keyed per locale (`taxonomy:v1:<key>:<locale>`), so the write busts the whole family —
otherwise the Persian tree would be correct and the English one stale, or the other way round, and
only one of them would be looked at.

## An empty body is accepted and writes nothing

Both fields are optional, so `PUT …/translations/fa {}` answers 200 having stored nothing. For a
`PUT` that is arguably wrong — the method implies replacement, so an empty body could reasonably
clear both values. It does not; it is a no-op. Recorded as a decision to look at rather than filed,
because "clear the translation" has no other route today and inventing one from an empty body would
be a surprising way to offer it.

## Not applicable

- **conflict** — the write is an upsert per (entity, field, locale); re-sending is the same state.
- **feature-gate**, **ratelimit**, **list** — no flag, no limiter, not a collection.
- **pii** — a term name carries no user.

## Scenarios

| #   | Given / When                                                                                          | Then                                                                                                                                                             | Class                   |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| S1  | A Persian `name` and `description`                                                                    | 200; two `Translation` rows persist with the exact values                                                                                                        | `happy` · `round-trip`  |
| S2  | The public tree with `?locale=fa`                                                                     | the Persian name **and** description, immediately                                                                                                                | `round-trip` · `locale` |
| S3  | The public tree with no locale                                                                        | the base English values — the translation did not overwrite them                                                                                                 | `locale`                |
| S4  | The term page (`/taxonomies/{key}/terms/{slug}`) in Persian                                           | the localized term, so the second cached surface is covered too                                                                                                  | `round-trip` · `locale` |
| S5  | A term with no translation, read with `?locale=fa`                                                    | the base value — a half-translated vocabulary still renders                                                                                                      | `locale`                |
| S6  | Only `name` sent, then only `description`                                                             | 200 each; the other field's row is untouched                                                                                                                     | `happy` · `round-trip`  |
| S7  | A locale the instance does not offer                                                                  | 422 `VALIDATION_FAILED` with `details.fields.locale`; nothing stored                                                                                             | `validation`            |
| S8  | An empty body                                                                                         | 200 and nothing written — recorded, not a clear                                                                                                                  | `validation`            |
| S9  | A term id belonging to another taxonomy, and an unknown term id                                       | 404 each; nothing stored                                                                                                                                         | `notfound`              |
| S10 | An unknown taxonomy id                                                                                | 404                                                                                                                                                              | `notfound`              |
| S11 | No cookie, then a garbage token                                                                       | 401 both; nothing stored                                                                                                                                         | `unauth`                |
| S12 | An admin holding `media:manage` only                                                                  | 403; nothing stored                                                                                                                                              | `forbidden`             |
| S13 | An operator of another organisation (a tenant) who holds the permission, writing a vocabulary or term | 403 `FORBIDDEN`, key `taxonomy.vocabularies_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`             |
