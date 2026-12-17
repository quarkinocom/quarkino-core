---
id: GET /admin/entries/{id}/versions/{versionId}
auth: admin
feature: "—"
test: test/endpoint/admin/entry-blocks-and-versions.test.ts
dependsOn:
  - GET /admin/entries/{id}/versions
settings: []
i18n: error messages only
notes: "The only endpoint that returns a version's `data` — the list deliberately does not, and the pairing is what a diff view is built from. #866: the pair check ran before the parent was resolved, so another organisation's (entryId, versionId) answered 200."
---

# GET /admin/entries/{id}/versions/{versionId} — scenarios

- **Auth:** admin · **Permission:** `content.*.view`
- **Depends on:** `GET /admin/entries/{id}/versions`
- **Test:** `test/endpoint/admin/entry-blocks-and-versions.test.ts`
- **Tenancy (#866):** `test/endpoint/admin/entry-subresource-tenancy.test.ts` — the 🔒 rows below

## The list says what happened; this says what it was

The list rows carry metadata only. This endpoint adds the `data` snapshot, which is what a diff view
or a "preview this version" screen needs, and which would make the list many times heavier if it were
included there. The split is the same one `GET /admin/content-types/` and `GET /{id}` make, and it has
the same consequence for tests: an assertion about a version's **values** has to read the version, and
reading the list proves nothing about them.

## The id pair is checked as a pair

`rollbackEntry` and this read both verify `version.entryId === id` and 404 otherwise. So a version id
that is real but belongs to a different entry is a 404 rather than somebody else's content served
under this entry's URL. That is the scenario worth having (S4): a plain "unknown id" 404 would pass
against an implementation that ignored the entry half of the path entirely.

## Lenses

- **ui** — claimed a diff needs the previous version's data and the current entry's together. Two
  calls, both available. Served.
- **operator** — claimed you should be able to see a version before restoring it. That is this
  endpoint, and it is why it exists separately from the rollback.
- **customer** — claimed a snapshot could carry a value the caller may no longer read. The rollback
  path reasons about unwritable fields explicitly; for the read, S6 asserts no credential material.
- **super-admin / ux** — dismissed.

| #   | Given / When                                                              | Then                                                                        | Class     |
| --- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------- |
| S1  | 🔴 a version of an entry edited twice                                     | 200 carrying that version's `data`, not the entry's current values          | happy     |
| S2  | the newest version — a different subject                                  | 200, and its `data` matches the entry's current values                      | happy     |
| S3  | the row's metadata                                                        | `versionNumber`, `event`, `title`, `slug`, `status`, `createdAt`            | happy     |
| S4  | 🔴 a version id belonging to a **different** entry                        | 404 — the pair is checked, not just the version id                          | notfound  |
| S5  | a version id that does not exist; an entry id that does not exist         | 404 both times, never a 500                                                 | notfound  |
| S5b | 🔒 a version that DOES belong to the entry named, in another organisation | 404 — the pair check was satisfied by a pair the caller may not name (#866) | ownership |
| S6  | any successful read                                                       | no credential material at any depth                                         | pii       |
| S7  | no cookie; then a garbage token                                           | 401 both times                                                              | unauth    |
| S8  | an admin holding `media:manage`; then a customer                          | 403 both times                                                              | forbidden |

**Not applicable:** `round-trip` (read-only), `validation` (path ids only), `conflict`, `list`,
`ownership` (covered by S5b and `entry-subresource-tenancy.test.ts`), `feature-gate` (unflagged), `locale`,
`ratelimit` (admin default only).

## Fields the caller may not read (F-048)

`data` of a past version omits every field the caller may not read, exactly as the entry itself does: an old value of a field is the same secret as its current one. A caller who holds the field's read permission still receives the whole snapshot.
