---
id: DELETE /admin/taxonomies/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/{id}/terms
settings: []
i18n: error messages only
notes: "A hard delete that cascades the whole vocabulary — every term, every subtree, every EntryTerm row. There is no tombstone and no confirmation step above it."
---

# DELETE /admin/taxonomies/{id} — scenarios

- **Auth:** admin · **Permission:** `taxonomy.destroy`
- **Depends on:** `POST /admin/taxonomies/{id}/terms`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## This is the widest delete in the content surface

`Term.taxonomyId` cascades and `Term.parentId` cascades, and `EntryTerm` hangs off the term. So one
request removes a vocabulary, its whole tree at every depth, and the classification of every entry
that used it — with no soft delete anywhere in the chain. Entries themselves are untouched; what they
lose is their membership.

That last part is the assertion worth making. A test that checks the terms are gone would pass
against an implementation that orphaned the `EntryTerm` rows, and a test that checks the entry still
exists would pass against one that deleted the entry. The scenario asserts all three at once: the
taxonomy gone, the join rows gone, the entry present.

## The public surface must go quiet in the same request

The assembled tree is cached under the taxonomy's key, so the delete has to bust it. Asserting the
rows alone would pass against a delete that left the vocabulary being served from Redis for an hour
after it stopped existing — the failure that has no rows to look at.

## Not applicable

- **validation** — no body.
- **conflict** — nothing blocks the delete; a taxonomy in use is deleted along with its use.
- **feature-gate**, **ratelimit**, **list**, **pii**, **locale** — no flag, no limiter, not a
  collection, no user, error messages only.

## Scenarios

| #   | Given / When                                                                                          | Then                                                                                                                                                             | Class                  |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | A taxonomy with a parent, a child and one classified entry                                            | 204; taxonomy gone, **both** terms gone, the `EntryTerm` row gone, the entry itself still there                                                                  | `happy` · `round-trip` |
| S2  | The public read of that vocabulary afterwards                                                         | 404 immediately — the cached tree is busted, not left to expire                                                                                                  | `round-trip`           |
| S3  | The same id deleted again                                                                             | 404 — the first delete is the one that succeeded                                                                                                                 | `notfound`             |
| S4  | An id that names nothing                                                                              | 404 in the standard envelope                                                                                                                                     | `notfound`             |
| S5  | No cookie, then a garbage token                                                                       | 401 both; the taxonomy survives                                                                                                                                  | `unauth`               |
| S6  | An admin holding `media:manage` only                                                                  | 403; the taxonomy survives                                                                                                                                       | `forbidden`            |
| S7  | An operator of another organisation (a tenant) who holds the permission, writing a vocabulary or term | 403 `FORBIDDEN`, key `taxonomy.vocabularies_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
