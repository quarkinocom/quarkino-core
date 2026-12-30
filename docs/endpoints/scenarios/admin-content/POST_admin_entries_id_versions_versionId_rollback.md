---
id: POST /admin/entries/{id}/versions/{versionId}/rollback
auth: admin
feature: "—"
test: test/endpoint/admin/entry-blocks-and-versions.test.ts
dependsOn:
  - GET /admin/entries/{id}/versions
  - PATCH /admin/entries/{id}
settings:
  - content_version_keep
i18n: error messages only
notes: "Restores the snapshot AND appends a ROLLBACK version — history is never rewritten, only extended. A snapshot that is no longer valid is a 422."
perf:
  notBenchable: "each request appends a version and moves the entry, so every request after the first measures a different starting state"
---

# POST /admin/entries/{id}/versions/{versionId}/rollback — scenarios

- **Auth:** admin · **Permission:** `content.*.create`
- **Depends on:** `GET /admin/entries/{id}/versions`, `PATCH /admin/entries/{id}`
- **Test:** `test/endpoint/admin/entry-blocks-and-versions.test.ts`

## Going back is a move forward

Rolling back restores the referenced version's field values **and appends a new `ROLLBACK` version**.
History is only ever extended; nothing is rewritten or removed. Measured: an entry with three versions
that is rolled back has four.

That is the property worth asserting, because the intuitive implementation — restore the values and
truncate the history to that point — is the one that loses the evidence of what happened. An operator
who rolls back the wrong version can roll forward again, and the audit trail says both happened.

The entry comes back as a **DRAFT**. Restoring old values onto a live page without a human pressing
publish would be a publication decision taken by an undo button.

For the same reason the entry's **schedule is cleared** (F-184): a draft that kept a past publish time
would be published by the next sweep. And the rollback is a save of old data, so the shared, unique
codes the snapshot carries are claimed for the translation group first (a **409** if another product
holds one now) and mirrored onto the sisters after (F-183).

## A snapshot can stop being restorable

The rollback re-validates the snapshot against the entry's content type before writing, so a version
captured before a field became required, or narrowed, or changed type, is refused with a **422** and
`details.fields` rather than being written back and failing at render time. `entry-versions.test.ts`
(T16.2) covers that path at integration level and it is not restated here.

The same re-validation means AC1's "byte-for-byte" is true of the **values that are still valid**, not
of the raw JSON: a snapshot passes through the same validator any save does. Worth stating precisely,
because "byte-for-byte" and "re-validated" cannot both be unconditionally true and the criterion reads
as though they are.

## References are re-synced from the restored snapshot

A rollback that restored values without reconciling the edge table would leave the incoming-reference
list — and therefore the delete guard — describing a version of the entry that no longer exists. The
service re-syncs; `entry-versions.test.ts` has the integration case, and S4 asserts the endpoint-level
consequence: after rolling back to a version whose reference differed, the target's incoming list
agrees.

## Lenses

- **operator** — claimed an undo must be undoable. It is, and that is S2.
- **customer** — claimed a rollback must not silently change a live page. It cannot: the entry returns
  as a DRAFT, so the page goes down until somebody publishes. Asserted in S1, and it is a real
  consequence an operator should know about rather than a technicality.
- **ui** — claimed the response should be the entry, not the version. It is.
- **super-admin / ux** — dismissed.

| #   | Given / When                                                      | Then                                                                        | Class              |
| --- | ----------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 an entry edited twice, rolled back to its first version        | 200; the field values are the first version's, and the entry is a **DRAFT** | happy + round-trip |
| S2  | 🔴 the version list immediately after                             | one MORE version than before, the newest a `ROLLBACK` — history extended    | round-trip         |
| S3  | rolling back to the newest version — a different subject          | 200; values unchanged, and a `ROLLBACK` version still appended              | happy + round-trip |
| S4  | 🔴 a rollback that changes a REFERENCE value                      | the target's incoming-reference list agrees with the restored data          | round-trip         |
| S5  | a version id belonging to a **different** entry                   | 404 `NOT_FOUND` — not somebody else's history restored onto this entry      | notfound           |
| S6  | a version id that does not exist; an entry id that does not exist | 404 both times, never a 500                                                 | notfound           |
| S7  | no cookie; then a garbage token                                   | 401 both times, and neither the entry nor its history changed               | unauth             |
| S9  | a version naming a tax class deleted since                        | 422 on `tax_class`, and the entry is as it was                              | validation         |
| S8  | an admin holding `media:manage` instead of `content:manage`       | 403, and neither the entry nor its history changed                          | forbidden          |

**Not applicable:** `validation` (no body; the snapshot's own 422 is covered by `entry-versions.test.ts`),
`conflict`, `list`, `ownership` (org-scoped, covered by `entry-scope.test.ts`), `feature-gate`
(unflagged), `locale`, `pii` (the author summary carries no credential material — asserted anyway on
the version read), `ratelimit` (admin default only).

## Files are checked in the entry's organisation (F-051)

A snapshot is re-validated against the entry's own organisation. A snapshot naming that organisation's file restores; one naming a file only the root holds is a 422 and the entry is left as it was.
