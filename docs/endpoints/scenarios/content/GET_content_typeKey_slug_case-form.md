---
id: GET /content/{typeKey}/{slug}/case-form
auth: public
feature: "—"
test: test/endpoint/public/content-satellites.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
  - GET /forms/{slug}
settings: []
i18n: per-locale
notes: "A form that is not published is a 404 here exactly as on /forms/{slug} — both readers refuse it (#926, repaired)."
---

# GET /content/{typeKey}/{slug}/case-form — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/content-satellites.test.ts`

## What it is for

Everything a frontend needs to render "start a case against this program": the dynamic form's fields,
the status vocabulary the case will move through, its initial status, whether a guest may track one,
and the checklist of documents that will be required.

## An unpublished form is a 404 here, as it is on `/forms/{slug}` (#926, repaired)

`getCaseFormFields` asks `findFormBySlug(slug, "public")` and gives **three** answers: `[]` when the
type attaches no form, the field set of a published form, and `null` for an attached form the public
may not see (a draft). The public view turns `null` into the same 404 `GET /forms/{slug}` gives for
that form; the case validator, which shares the helper, raises its own refusal. The helper reports and
each caller decides, so a case cannot be created and filled with no dynamic data because its form is
still a draft.

The guard at **attach** time (`PATCH /admin/content-types/{id}` rejects a `case.formSlug` that is not
published) does not re-ask when the form is unpublished later, which is why the read has to. S3
asserts both halves together, because the claim is that the two surfaces **agree**: the case form
and `/forms/{slug}` are both 404 for a DRAFT form.

## The echoed `type` and `slug` are the REQUEST's, not the row's

`getCaseFormView` returns `type: typeKey, slug: slug` straight from the params rather than from the
entry it resolved. Harmless — the lookup is exact, and the values are JSON-escaped — but it means the
response cannot be used to detect a canonical form of a slug. Recorded so nobody builds on it.

## A case type with no form is not an error

`formSlug` is optional, and a case type without one collects no dynamic data at all — `fields: []`
and `validateCaseData` stores nothing. S2 covers it as a second happy case rather than an edge,
because it is the shape of the simplest working configuration.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

The case form reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. A member whose entitlements open the page reads this surface
too. Proved in `test/endpoint/public/members-only-entry-surfaces.test.ts` (guest, signed-in non-member, member, other storefront).

## Not applicable

`round-trip` (a read), `conflict`, `unauth`/`forbidden`/`ownership` (public — this is the descriptor,
not a case), `list`, `feature-gate` (the case type's own `enabled` flag is config, not a feature
flag; it produces the 404 in S4), `ratelimit` (the public tier's).

| #   | Given / When                                                                               | Then                                                                                      | Class        |
| --- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------ |
| S1  | a fully configured case type, and a second entry of it                                     | 200 with label, statuses, initial status, guest tracking, doc checklist and the field set | happy        |
| S2  | a case type with no `formSlug`                                                             | 200 with `fields: []`, `label: null`, `guestTracking: false`                              | happy        |
| S3  | 🔴 the attached form set to DRAFT, read here and via `/forms/{slug}`                       | 404 `NOT_FOUND` both here and there — the two surfaces agree (#926)                       | notfound     |
| S4  | a non-case type; a draft entry; an unknown slug; an unknown type                           | 404 in the standard envelope, all four                                                    | notfound     |
| S5  | an unknown query field, and `locale=z`                                                     | 400 `REQUEST_VALIDATION` naming each                                                      | validation   |
| S6  | `locale=zz`                                                                                | 404, never a 500                                                                          | locale       |
| S7  | the current ETag                                                                           | 304 on revalidation; `public, max-age=60`                                                 | happy        |
| S8  | 🔴 the whole body, against the fixture's ids                                               | no form id, no field-definition id, no content-type id; no credential material            | pii          |
| S9  | 🔒 a members-only entry, as a guest and as a signed-in non-member (F-054)                  | 404, the unknown-slug envelope                                                            | notfound     |
| S10 | 🔒 the same entry as a member; a public entry on another organisation's storefront (F-054) | 200 for the member; 404 on the foreign storefront                                         | feature-gate |

## Sabotage

Covered by the shared `etagOf` sabotage recorded in the spec-sheet document — this endpoint's S7
revalidation runs through the same helper. The #926 half needs no sabotage: it is asserted against
the sibling endpoint, which is a second, independent observation of the same form.
