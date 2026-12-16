---
id: PATCH /admin/media/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/media-metadata.test.ts
dependsOn:
  - POST /admin/media/
settings: []
i18n: per-locale
notes: "Alt text, title and caption as maps of locale to text, and a folder label. The bytes, name and renditions are never touched. Experimental."
---

# PATCH /admin/media/{id} — scenarios

- **Auth:** admin · **Permission:** `media.edit`
- **Depends on:** `POST /admin/media/`
- **Test:** `test/endpoint/admin/media-metadata.test.ts`

## A map replaces, a property not sent is left alone

`altText`, `title` and `caption` are maps of locale to text (the mapping pattern, `docs/locales.md`),
so a client edits a whole map and sends it back; a locale left out is removed, and a blank text is the
same as leaving it out. A property that is not in the body is not touched, which is what lets the panel
save the folder without re-sending three maps. An empty body is a 400: there is nothing to say.

`folder` is a label and not a tree. No folder row exists, so there is nothing to create first and
nothing to delete after: null or blank puts the asset back at the root, and a folder with no asset in it
is simply not listed by `GET /admin/media/folders`.

## A locale nobody can read is refused

Every key must be an enabled locale; one that is not is a 422 naming `altText.xx`, and nothing is
stored, not even the folder sent beside it. A text under a disabled locale would be a text no reader is
ever offered, and it would resurface, wrong, the day somebody enabled the locale.

## The audit row names fields, never texts

`media.metadata_update` carries the actor, the file name and the fields that changed. A caption can be
as long as a page and can name a person; the log has a wider readership than the editors. A write that
changes nothing records nothing.

## Not applicable

- **conflict** — an idempotent write; two editors last-write-wins.
- **feature-gate**, **ratelimit**, **pii** — no flag, no limiter, no person in the body.

## Scenarios

| #   | Given / When                                                           | Then                                                                        | Class                  |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------- |
| S1  | Alt text in two locales, a title, a caption, a folder                  | 200; the row and `GET /admin/media/{id}` carry them; the caption is trimmed | `happy` · `round-trip` |
| S2  | A second write sending only a title                                    | 200; alt text and folder untouched                                          | `happy` · `round-trip` |
| S3  | A map with a blank text; a null folder; a blank folder                 | the locale is removed; the folder is null                                   | `round-trip`           |
| S4  | A disabled locale beside a valid text and a folder                     | 422 naming `altText.xx`; nothing stored                                     | `validation`           |
| S5  | An empty body; an unknown property; a text too long; a bad locale code | 400 `REQUEST_VALIDATION` naming the field                                   | `validation`           |
| S6  | An id that names nothing                                               | 404 in the envelope                                                         | `notfound`             |
| S7  | The same write twice                                                   | one audit row naming the fields, no text in it; none for the second         | `round-trip`           |
| S8  | The 200 body                                                           | no storage key, checksum or policy id                                       | `pii`                  |
| S9  | No cookie; a garbage token; an admin without media edit                | 401, 401, 403; the row unchanged                                            | `unauth` · `forbidden` |
| S10 | Another organisation's asset                                           | 404 as for an unknown id; its row unchanged; one's own asset is 200         | `ownership`            |

## Locale

`i18n: per-locale` because the content is a map by locale. The refusal of S4 is localized: its field
message is a catalog key (`media.metadata_locale_not_enabled`) in `en` and `fa`.
