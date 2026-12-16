---
id: PUT /admin/entries/{id}/terms
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - POST /admin/entries/
settings: []
i18n: error messages only
notes: "Replaces the assignment set whole. For content types with no TAXONOMY field — otherwise assignment rides the entry's data on save. #871 closed: the busted set is derived from what CHANGED. #866: the terms were validated and the entry was not, so the write landed on another tenant's row."
---

# PUT /admin/entries/{id}/terms — scenarios

- **Auth:** admin · **Permission:** `content.*.edit`
- **Depends on:** `POST /admin/entries/`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`
- **Tenancy (#866):** `test/endpoint/admin/entry-subresource-tenancy.test.ts` — the 🔒 rows below

## There are two writers for one join table, and they are not the same code

An entry's `EntryTerm` rows can be set two ways: through this endpoint, or by saving the entry with
a TAXONOMY field whose value names terms (`syncEntryTerms`). The route comment says this one is for
types **without** such a field, but nothing enforces that — the endpoint answers 200 for a type that
has one, and the next entry save reconciles the rows back to whatever the field's data says. That is
worth knowing before writing a scenario against it, and it is why the scenarios here use a type with
no TAXONOMY field: on one that has one, the assertion would be racing the other writer.

The two writers also disagree about their error contract for the same rule. A term from the wrong
taxonomy is `400 BAD_REQUEST` here and `422` with a field map through the entry save
(`assertEntryDataTermsValid`). Noted on **#833**.

## Replace, not append — and the busted set is what CHANGED, not what remains

The set is diffed: what is not in the request is unassigned. The database always ended up right; the
**cache** did not. `bustTaxonomy` was called for the taxonomies of the terms in the _new_ set, so a
removal busted nothing — and a **total** removal, the case a stale listing hurts most, busted nothing
at all: the public term page kept listing a de-categorised entry for up to an hour, with a tree count
that did not match the list beneath it (**#871**).

Both writers go through one function now (`bustForTermChanges`), and the set is derived from the
terms that actually moved, **added and removed alike**. `syncEntryTerms` keeps its own rule on top of
that — it busts every taxonomy its TAXONOMY fields name, whether or not anything moved in them —
because a field that empties is still declared.

🔴 The same repair closed a second instance of the same defect on the sibling path: when a TAXONOMY
field is **detached** from the content type, the next save unassigns every term it held, and the
field-derived set no longer names that taxonomy. That transition is asserted in
`test/integration/taxonomy-field.test.ts`, which is where the two paths are shown to agree.

## An empty string is not an id, and is no longer treated as one

`termIds: [""]` was accepted and cleared every assignment, because the de-duplication filter dropped
empty strings before the existence check ran — while `termIds: ["cmzzz…"]` was a 400. The same
endpoint rejected one unknown id and silently obeyed another. It is `minLength: 1` on the schema's
`items` now, so it fails where a non-string already failed: `400 REQUEST_VALIDATION`, in the layer
that owns the shape of a request rather than in the service that owns the meaning of one.

## Not applicable

- **conflict** — the set is idempotent; sending the same ids twice is the same state.
- **feature-gate**, **ratelimit**, **list**, **pii**, **locale** — no flag, no limiter, not a
  collection, no user in the payload, error messages only.

## Scenarios

| #    | Given / When                                                  | Then                                                                                   | Class                  |
| ---- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------- |
| S1   | Two terms assigned to an entry                                | 200 with both ids; two `EntryTerm` rows                                                | `happy` · `round-trip` |
| S2   | A second PUT naming only one of them                          | 200; **one** row — replaced, not appended                                              | `happy` · `round-trip` |
| S3   | The same id twice in one request                              | 200; the response de-duplicates and one row exists                                     | `validation`           |
| S4   | An empty array                                                | 200; every assignment removed                                                          | `happy` · `round-trip` |
| S5   | A term id that names nothing                                  | 400 `term.unknown` naming the id; the previous set is untouched                        | `validation`           |
| S6   | A term of a taxonomy restricted to another content type       | 400 `term.taxonomy_not_applicable`; nothing changed                                    | `validation`           |
| S7   | `termIds` containing a non-string                             | 400 `REQUEST_VALIDATION` with `details.fields` naming `termIds.0`                      | `validation`           |
| S8   | An unknown entry id, and a soft-deleted entry                 | 404 both                                                                               | `notfound`             |
| S9   | No cookie, then a garbage token                               | 401 both; nothing written                                                              | `unauth`               |
| S10  | An admin holding `media:manage` only                          | 403; nothing written                                                                   | `forbidden`            |
| S10b | A term assigned, then the public term page read               | the entry appears — the bust that does work, pinned so a repair cannot break it        | `round-trip`           |
| S11  | The last term removed, then the public term page read         | the entry is gone from the page, without waiting for the TTL                           | `round-trip`           |
| S11b | `termIds: [""]` on an entry that has terms                    | 400 `REQUEST_VALIDATION`; the existing assignment is untouched                         | `validation`           |
| S11c | An entry moved from one taxonomy to another                   | **both** pages right immediately — the arriving one lists it, the leaving one does not | `round-trip`           |
| S11d | A TAXONOMY field DETACHED from the type, then the entry saved | the reconciler's own blind spot: the terms go and the public page is right immediately | `round-trip`           |
| S12  | An operator holding none of the entry's `visibleToRoleIds`    | 404 — #867's axis, which this WRITE only started applying with #866                    | `ownership`            |
| S12b | 🔒 An entry id belonging to another organisation              | 404, and no `EntryTerm` row is written (#866)                                          | `ownership`            |
