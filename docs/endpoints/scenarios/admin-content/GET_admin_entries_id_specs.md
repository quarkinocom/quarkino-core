---
id: GET /admin/entries/{id}/specs
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - POST /admin/entries/
  - PUT /admin/entries/{id}/terms
settings: []
i18n: error messages only
notes: "The editor's fill view: the RESOLVED form (term's first, then the type default), the current values, and the two per-entry disable lists. #866: it resolved the entry with no organisation axis and the system viewer, so another tenant's spec values were readable."
---

# GET /admin/entries/{id}/specs — scenarios

- **Auth:** admin · **Permission:** `content_types.edit`
- **Depends on:** `POST /admin/entries/`, `PUT /admin/entries/{id}/terms`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`
- **Tenancy (#866):** `test/endpoint/admin/entry-subresource-tenancy.test.ts` — the 🔒 rows below

## Which form applies is a resolution, not a column

An entry does not have a spec form; it _resolves_ one. A term the entry is classified under may name
its own form, and that wins over the content type's default. So the interesting scenario is not "the
form comes back" but "the form changes when the entry's terms change", and it needs two forms and a
term to be worth writing. `formKey: null` with `form: null` is a legitimate answer for an entry
whose type names no form and whose terms name none either — absent, rather than an error, because
this is the screen that has to render for every entry.

## The disable lists are read here and ignored on the way back

`disabledGroupIds` and `disabledKeyIds` are returned from the entry's own `EntrySpec` row and are
what the editor greys out. The write path never consults them — see **#869** — so this document and
the PUT's disagree about how much they mean. That disagreement is the defect, and it is written down
in both places rather than smoothed over in either.

## A read behind a write permission

This is `content_types.edit`, not `.view`, which is the same shape recorded on **#865** for the
field deactivate endpoint. Nothing is reachable today that the coarse `content:manage` capability
does not already grant, so it changes no outcome and is not filed again; it is noted because the
moment fine-grained grants become reachable, a read-only operator loses the spec sheet.

## Not applicable

- **round-trip** — a read; the PUT's document owns the persistence claim.
- **conflict**, **feature-gate**, **ratelimit**, **list** — no create, no flag, no limiter, not a
  collection.
- **pii** — spec values are product properties; no user is reachable from the payload.
- **locale** — the assembled form's labels are localised by the spec i18n layer, which
  `test/integration/spec-i18n.test.ts` owns; error messages only here.

## Scenarios

| #   | Given / When                                                   | Then                                                               | Class       |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------ | ----------- |
| S1  | An entry of a type naming a spec form                          | 200 with `formKey`, the assembled form, and `values: {}`           | `happy`     |
| S2  | The same entry classified under a term naming a different form | 200 and the **term's** form wins                                   | `happy`     |
| S3  | An entry whose type names no form                              | 200 with `formKey: null` and `form: null` — absent, not an error   | `happy`     |
| S4  | Values and disable lists written, then read back               | 200 and all three collections match what was written               | `happy`     |
| S5  | An unknown entry id, and a soft-deleted entry                  | 404 `entry.not_found` both                                         | `notfound`  |
| S6  | No cookie, then a garbage token                                | 401 both                                                           | `unauth`    |
| S7  | An admin holding `media:manage` only                           | 403, disclosing nothing about the entry                            | `forbidden` |
| S8  | An operator holding none of the entry's `visibleToRoleIds`     | 404 — #867's axis, which this read only started applying with #866 | `ownership` |
| S8b | 🔒 An entry id belonging to another organisation               | 404, indistinguishable from an id that does not exist (#866)       | `ownership` |
