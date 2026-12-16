---
id: POST /admin/entries/{id}/translations
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - GET /admin/entries/{id}/translations
  - POST /admin/entries/{id}/publish
settings:
  - i18n_active_locales
  - i18n_default_locale
  - i18n_missing_default_locale_alert
i18n: per-locale
notes: "clone (default) copies data/seo/blocks/specs through the one copier; blank inherits only SHARED fields. 409 if the group already holds that locale. Carries this bundle's AC5."
---

# POST /admin/entries/{id}/translations — scenarios

- **Auth:** admin · **Permission:** `content.*.create`
- **Depends on:** `GET /admin/entries/{id}/translations`, `POST /admin/entries/{id}/publish`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`

## Two modes, and the difference between them is not "copies more"

`clone` is a duplication and goes through the single copier (`duplicateEntry` under
`TRANSLATION_COPY_SCOPE`). `blank` does not — it creates an empty draft. But a `blank` sister still
inherits the **shared** fields, because a shared field belongs to the product rather than to the
language: a part number is not translated, it is the same part number. So the honest statement of the
difference is _"clone copies the language-bearing content; blank does not; neither invents a second
answer for the fields that are not about language"_, and the scenarios assert both halves — a shared
value present after `blank`, a non-shared one absent.

The route's own comment records why `clone` was moved onto the shared copier: it used to clone
blocks itself, and `addBlock` put every cloned block in a full-width row of its own, so a two-column
source came back as a stack. That is the argument against a second copier. The **layout** invariant
belongs to the copier's own coverage (M45 T45.1a) and is not restated here; what this endpoint owes
is that the blocks arrive at all, which is what S2 asserts.

## The shared field this rests on cannot be declared through the API

Writing the fixture for the `blank` case turned up **#877**: `config.shared` is accepted by
`POST /admin/content-fields`, answered `201`, and dropped — the config validator is written per field
type and carries no cross-type key. So the only way an instance gets a shared field is a direct
`INSERT`, which is what `test/integration/shared-fields.test.ts` has done since #533 and what this
file's fixture does too, with the reason written beside it. The inheritance itself works; the switch
is unreachable.

## AC5 lives here, and the existing coverage asserts the wrong half of it

Publishing a translation whose default-locale sister is missing fires
`content.published.missing_default_locale` **exactly once per translation group**.
`test/integration/i18n-notifications.test.ts` covers the producer and asserts that `notify` was
called with `dedupeKey: "missing-default-locale:<group>"`.

That is the argument, not the outcome. The producer fires again on a re-publish — measured: two calls
after publish → unpublish → publish. What makes it "once" is the unique `dedupeKey` on
`NotificationDelivery`, one layer down, where `createDelivery` swallows `P2002` and returns null.
So the scenario here goes end to end with the **real** `notify`: an ops inbox, a channel, two
publishes, and a count of delivery rows. One row. A test that asserted the argument would stay green
if the dedupe were removed from the delivery layer tomorrow.

## Not applicable

- **list**, **feature-gate**, **ratelimit** — not a collection, no flag, no limiter.
- **pii** — the created entry carries no user beyond the author id already on every entry.

## Scenarios

| #    | Given / When                                                   | Then                                                                             | Class                  |
| ---- | -------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------- |
| S1   | `{ locale: "fa" }` on an `en` entry                            | 201; a DRAFT in `fa` sharing the source's `translationGroupId`; the row persists | `happy` · `round-trip` |
| S2   | `mode: "clone"` on a source with data and two blocks           | 201; the data and both blocks are copied onto the sister                         | `happy` · `round-trip` |
| S3   | `mode: "blank"` on the same source                             | 201; non-shared data empty, **shared** field values inherited                    | `happy`                |
| S4   | A second `fa` translation of the same group                    | 409 `entry.translation_locale_exists` naming the locale; no second row           | `conflict`             |
| S5   | The `fa` sister soft-deleted, then `fa` requested again        | 201 — the locale slot is freed, the slug is not (#858)                           | `conflict`             |
| S6   | A locale that is not enabled                                   | 422 `VALIDATION_FAILED` with `details.fields.locale`                             | `validation`           |
| S7   | A body with no `locale`                                        | 400 `REQUEST_VALIDATION` with `details.fields`                                   | `validation`           |
| S8   | An unknown entry id, and a soft-deleted source                 | 404 both; nothing created                                                        | `notfound`             |
| S9   | No cookie, then a garbage token                                | 401 both; nothing created                                                        | `unauth`               |
| S10  | An admin holding `media:manage` only                           | 403; nothing created                                                             | `forbidden`            |
| S11  | The `fa` sister published twice with no `en` sibling, guard on | **one** `NotificationDelivery` row for the event across both publishes           | `round-trip`           |
| S11b | The `en` sister published first, then the `fa` one             | no delivery row — the canonical is present, so there is nothing to warn about    | `round-trip`           |
| S12  | The same, with the guard setting off                           | no delivery row at all — the alert is opt-in                                     | `feature-gate`         |
| S13  | An audit row after a create                                    | one `content.translation_created` event carrying the source, locale and mode     | `round-trip`           |
