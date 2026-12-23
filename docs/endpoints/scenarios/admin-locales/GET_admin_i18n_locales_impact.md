---
id: GET /admin/i18n/locales/impact
auth: admin
feature: "—"
test: test/endpoint/admin/locales-impact.test.ts
dependsOn:
  - GET /admin/i18n/locales
settings:
  - i18n_default_locale
i18n: says what a change of the default language does to content fallback
notes: "Per type translated as rows, the groups with no live record in the language (D-012 D). Advisory."
---

# GET /admin/i18n/locales/impact — scenarios

- **Auth:** admin · **Capability:** `locales:manage` (developer tier), and the caller speaks for the
  instance
- **Test:** `test/endpoint/admin/locales-impact.test.ts`

## What it is for

A content read with no record in the requested language falls back to the record in the default
language. So changing the default changes what a reader of a missing translation sees, and a group
with no record in the new default falls back to nothing. The panel calls this before it asks the
operator to confirm a new default, and shows the count.

It is advisory: `PUT /admin/i18n/locales` does not refuse on it.

## What is counted

One row per type translated as whole rows (today content's `entry`), counted by its owner through
the optional `countWithout` of its translatable surface: live groups across the whole instance, and
those with no live record in the language. A record in the trash is no fallback (S1). A type whose
owner does not count answers `null`, never `0`.

| #   | Given / When                                                   | Then                                                                      | Class        |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------ |
| S1  | three groups: en+fa, en only, en+fa with fa in the trash; `fa` | 200: `entry` has 3 groups, 2 without `fa`; `enabled: true`, not default   | happy        |
| S2  | the current default `en`, no content                           | 200: `isDefault: true`; `entry` counts 0 and 0                            | happy · list |
| S3  | `xx`; no `default`                                             | 422 `settings.locales_unknown`; 400 `REQUEST_VALIDATION` naming `default` | validation   |
| S4  | no session                                                     | 401                                                                       | unauth       |
| S5  | a super-admin without the capability; a company's operator     | 403 `FORBIDDEN`; 403 `locale.instance_only`                               | forbidden    |

**Not applicable:** `round-trip`, `conflict` (a read), `notfound` (a language is validated, not
looked up), `ownership` (instance-wide), `feature-gate`, `pii`, `ratelimit`.
