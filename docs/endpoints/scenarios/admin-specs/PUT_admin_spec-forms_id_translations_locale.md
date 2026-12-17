---
id: PUT /admin/spec-forms/{id}/translations/{locale}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-forms.test.ts
dependsOn:
  - POST /admin/spec-forms/
settings:
  - i18n_active_locales
  - i18n_default_locale
i18n: per-locale
notes: "Stores the form's translated name and description, and the public spec sheet now serves them in the locale asked for (#886). AC3 holds in both halves — its second half needed a Persian sister of the ENTRY, which is why the criterion looked unmeetable."
---

# PUT /admin/spec-forms/{id}/translations/{locale} — scenarios

- **Auth:** admin · **Permission:** `specs.edit`
- **Depends on:** `POST /admin/spec-forms/`
- **Test:** `test/endpoint/admin/spec-forms.test.ts`

## AC3 holds in both halves now, and one of them needed a decision

The criterion is _"a form-level translation round-trips and appears in the public spec sheet under
`?locale=fa`"_. The first half was always true. The second was not, and not because of a bug in this
endpoint — there was nowhere for the answer to appear:

- the public sheet's response schema was `{ formKey, groups }`. There was no field a form's
  translated **name** could occupy, **in any locale** — not even the base one;
- `hydrateSpecStructure` loaded translations for `specGroup` and `specKey`, and not for `specForm`;
- the admin detail read returns the base name, and still does: that endpoint answers with the form,
  not with the translation just stored, and that was never the defect.

§6.7 chose to **wire the reader** rather than withdraw the endpoint — the feature is coherent, every
other translatable entity here has a reader, and withdrawing it throws away text an operator already
entered. So the sheet now carries `name` and `description`, resolved requested → default → base, and
the cached skeleton moved to `spec:v3:` because it has to carry the form's row id for the
translations to be keyed on.

**The registry-wide sweep this produced is #1101**: seven more entity types are registered
translatable and read by nothing, `shippingZone` and `orderState` among them. The rule that finds
them is `test/endpoint/_meta/translatable-has-a-reader.test.ts`, and it reddens naming `specForm`
if this reader is removed.

## The second half of AC3, and why it looked unmeetable

`?locale=fa` on `GET /content/{typeKey}/{slug}/specs` **404s** unless a Persian sister of the _entry_
exists. The sheet is reached through the entry and the entry is resolved per locale, so the
criterion's example needs a translated **entry**, not only a translated form. S3 builds the sister
(`translationOf`), publishes it, and reads the sheet at the sister's own slug. A test that used the
criterion's URL without one would be asserting a 404 and calling it coverage.

## The locale gate is the real guard here

`writeTranslation` goes through the registry, `assertEnabledLocale` and the value validator, so a
locale the instance does not offer is a `422` with `details.fields.locale` — the same gate the term
and entry translation endpoints use. Storing a translation for a language nothing serves is a silent
no-op waiting to be discovered, which is why it is refused rather than accepted.

## Not applicable

- **conflict** — the write is an upsert per (entity, field, locale); re-sending is the same state.
- **feature-gate**, **ratelimit**, **list**, **pii** — no flag, no limiter, not a collection, no user.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                   |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| S1  | A Persian `name` and `description`                                                                         | 200; two `Translation` rows persist with the exact values                                                                                             | `happy` · `round-trip`  |
| S2  | The response body of that write                                                                            | echoes the **base** name: the endpoint answers with the form, not the translation                                                                     | `round-trip`            |
| S3  | The sheet at a Persian sister, `?locale=fa`                                                                | carries the translated `name` and `description`; the base sheet carries the base ones                                                                 | `locale` · `round-trip` |
| S3b | `?locale=en`, which nobody translated                                                                      | the BASE name — never an empty string and never the requested locale's absence                                                                        | `locale`                |
| S4  | Only `name` sent, then only `description`                                                                  | 200 each; the other field's row is untouched                                                                                                          | `happy` · `round-trip`  |
| S5  | A locale the instance does not offer                                                                       | 422 `VALIDATION_FAILED` with `details.fields.locale`; nothing stored                                                                                  | `validation`            |
| S6  | An empty body                                                                                              | 200 and nothing written                                                                                                                               | `validation`            |
| S7  | A form id that names nothing                                                                               | 404; nothing stored                                                                                                                                   | `notfound`              |
| S8  | No cookie, then a garbage token                                                                            | 401 both; nothing stored                                                                                                                              | `unauth`                |
| S9  | An admin holding `media:manage` only                                                                       | 403; nothing stored                                                                                                                                   | `forbidden`             |
| S10 | The response body for any write                                                                            | carries no `passwordHash`, `twoFactorSecret`, token or e-mail                                                                                         | `pii`                   |
| S11 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`             |
