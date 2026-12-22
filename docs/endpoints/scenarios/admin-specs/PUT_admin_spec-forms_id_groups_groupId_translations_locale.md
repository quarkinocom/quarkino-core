---
id: PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/{id}/groups
settings:
  - i18n_active_locales
  - i18n_default_locale
i18n: per-locale
notes: "Unlike the form's translation (#886), a group's name HAS a reader — the public spec sheet renders it. The rendering rules themselves are owned by test/integration/spec-i18n.test.ts."
---

# PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale} — scenarios

- **Auth:** admin · **Permission:** `specs.edit`
- **Depends on:** `POST /admin/spec-forms/{id}/groups`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## This is the translation that is actually read

The form-level sibling's rows are read by the public sheet too since #886 was repaired; the group's name was the first with a reader: the public
spec sheet's group objects carry `name`, `localizeStructure` loads `specGroup` translations, and a
Persian reader sees the Persian heading. So the round trip here has a visible far end, and S3 asserts
it rather than stopping at the stored row.

One trap on the way to that far end, shared with the key translation: the sheet is reached through the
entry, and `findEntryBySlug(type.id, slug, locale, …)` matches the locale exactly with no fallback.
`?locale=fa` **404s** unless a published Persian entry with that slug exists. S3 builds one first; a
test that skipped that step would be asserting a 404 and calling it coverage.

Where the translations live is worth one line, because it explains a cache that is _not_ busted:
translations sit in the mapping store, keyed by entity and locale, while `spec:v2:<formKey>` holds the
locale-independent **structure** skeleton. Writing a translation therefore needs no `bustSpecForm` and
the localized read is immediate — S3 does not have to work around a stale cache, and if it ever does,
that is the finding.

## The locale gate is the guard, and it is a 422

`writeTranslation` goes through the registry allow-list, `assertEnabledLocale` and the value shape.
A locale the instance does not offer is a `422 VALIDATION_FAILED` with `details.fields.locale`:

```
PUT …/translations/zz  {"name":"x"}
→ 422 {"error":{"code":"VALIDATION_FAILED","message":"\"zz\" is not an enabled locale.",
       "details":{"fields":{"locale":"\"zz\" is not an enabled locale."}}}}
```

Refusing is the right shape rather than the pedantic one: a translation stored for a language nothing
serves is a silent no-op that gets discovered months later by someone wondering why their text never
appeared.

## What this document does not re-test

`test/integration/spec-i18n.test.ts` owns the rendering rules — the fallback to base when a locale has
no row, the compare matrix's localization, and the batching behind it. This document asserts what this
**endpoint** does: the row is written, the locale is gated, the wrong parent is refused, and the value
reaches the sheet. Restating the fallback rule here would give the repository two tests of it.

## Not applicable

- **conflict** — an upsert per (entity, field, locale); re-sending is the same state.
- **feature-gate**, **ratelimit**, **list**, **pii**, **ownership** — no flag, no limiter, not a
  collection, no user in the payload, no per-actor scoping.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                                                         | Class                   |
| --- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| S1  | A Persian `name` and `description`                                                                         | 200; two `Translation` rows persist with the exact values                                                                                                                                    | `happy` · `round-trip`  |
| S2  | Only `name`, then only `description`                                                                       | 200 each; the other field's row is untouched                                                                                                                                                 | `happy` · `round-trip`  |
| S3  | 🔴 The public spec sheet at `?locale=fa` afterwards                                                        | the group's heading is the Persian one; the base locale still shows the base                                                                                                                 | `locale` · `round-trip` |
| S4  | The 200 body                                                                                               | echoes the **base** name and the section's **real keys** (F-608: it re-reads the assembled form, as the PATCH does) — a round trip read from the response would conclude nothing was written | `round-trip`            |
| S5  | A locale the instance does not offer                                                                       | 422 `VALIDATION_FAILED` with `details.fields.locale`; nothing stored                                                                                                                         | `validation`            |
| S6  | An empty body `{}`                                                                                         | 200 and nothing written                                                                                                                                                                      | `validation`            |
| S7  | 🔴 A group id belonging to **another form** (AC1)                                                          | 404; no row stored against either group                                                                                                                                                      | `notfound`              |
| S8  | A group id and a form id that name nothing                                                                 | 404 each, in the envelope, not 500                                                                                                                                                           | `notfound`              |
| S9  | No cookie, then a garbage token                                                                            | 401 both; nothing stored                                                                                                                                                                     | `unauth`                |
| S10 | An admin holding `media:manage` only                                                                       | 403; nothing stored                                                                                                                                                                          | `forbidden`             |
| S11 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds                                        | `forbidden`             |
