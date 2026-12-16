---
id: GET /admin/entries/{id}/versions
auth: admin
feature: "—"
test: test/endpoint/admin/entry-blocks-and-versions.test.ts
dependsOn:
  - PATCH /admin/entries/{id}
settings:
  - content_version_keep
i18n: error messages only
notes: "Newest first, with the author and the EVENT that produced each version — a list of timestamps without the event would not let anybody pick one. #866 closed: an entry the caller cannot reach is a 404, not an empty history."
---

# GET /admin/entries/{id}/versions — scenarios

- **Auth:** admin · **Permission:** `content.*.view`
- **Depends on:** `PATCH /admin/entries/{id}`
- **Test:** `test/endpoint/admin/entry-blocks-and-versions.test.ts`
- **Tenancy (#866):** `test/endpoint/admin/entry-subresource-tenancy.test.ts` — the 🔒 rows below

## What makes this list usable is the event, not the timestamp

Each row carries `versionNumber`, `event` (`SAVE`, `PUBLISH`, `SCHEDULED_PUBLISH`,
`SCHEDULED_UNPUBLISH`, `ROLLBACK`), `title`, `slug`, `status`, `createdAt` and the author summary.

The event is what turns the list into something a person can act on: "restore the version from before
we published" is a question about events, and a list of near-identical timestamps cannot answer it.
So S1 asserts the events of a known sequence, not just that the count went up — a version log that
recorded every write as `SAVE` would satisfy a count assertion and be useless.

The list is newest-first, so the newest row is the current state and the row an operator wants is
usually the second one.

## It used to answer 200 with an empty list for an entry that does not exist (#866, closed)

Measured across every `GET` sub-resource of an entry: **seven 404'd an unknown id and two did not** —
this one and `GET /admin/entries/{id}/references/incoming`. Both ran a `findMany` keyed by the entry
id without asking whether the entry existed, and this one declared the 404 it could not produce.

Both now resolve the entry through `findEntryInOrganization(id, access)` first, so an id the caller
cannot reach is a 404 and a real entry's empty history stays a 200.

🔴 **The narrowing is the part to read.** Filtering the VERSIONS by the entry's organisation would
not have fixed this: a `findMany` narrowed that way still answers `200 []` for an id out of reach,
which is the enumeration answer wearing a success code. Only resolving the PARENT separates "no such
entry" from "no versions yet". The same list also answered with another organisation's history —
`EntryVersion` is declared `scoped("Entry")` and nothing here narrowed — which is covered by
`entry-subresource-tenancy.test.ts`.

S4b is now one assertion over the whole family rather than two sampled neighbours: every `GET`
sub-resource of an entry, against an unknown id, a malformed id and a soft-deleted one.

## The history is bounded, and by a setting

`content_version_keep` prunes older versions. That means "every write creates a version" (AC1) is true
at the moment of writing and not permanently true of the list — an entry edited more times than the
setting keeps will not show its earliest versions. `entry-versions.test.ts` covers the pruning at
integration level; this document records the interaction because a reader asserting "N writes produce
N versions" on a long-lived entry would be asserting something the product does not promise.

## Lenses

- **operator** — claimed you cannot choose a version to restore without knowing what each one was.
  Survives; it is the argument for asserting `event` rather than the count.
- **ui** — claimed one screen needs the author's display name, not just an id. Both are on the row.
- **customer** — dismissed; admin-only.
- **super-admin** — claimed the retention is instance-wide. It is, through `content_version_keep`,
  and it is named in this document's front-matter so the matrix shows it.

| #   | Given / When                                           | Then                                                                       | Class      |
| --- | ------------------------------------------------------ | -------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 an entry saved, then published                      | 200; newest-first, and the events are `PUBLISH` then `SAVE`                | happy      |
| S2  | a freshly created entry — a different subject          | 200 with its creation version, not an empty list                           | happy      |
| S3  | each row                                               | carries `versionNumber`, `event`, `status` and an author summary           | happy      |
| S4  | 🔴 an unknown id, a malformed id, a soft-deleted entry | 404 (#866) — it answered `200 {versions: [], total: 0}` to all three       | notfound   |
| S4b | 🔴 every `GET` sub-resource of an entry, on those ids  | 404 — one assertion for the family, so a later divergence fails either way | notfound   |
| S4c | 🔒 an entry id belonging to another organisation       | 404, indistinguishable from an id that does not exist                      | ownership  |
| S6  | `pageSize` and `page` bounds                           | 400 `REQUEST_VALIDATION` naming the parameter                              | validation |
| S7  | no cookie; then a garbage token                        | 401 both times                                                             | unauth     |
| S8  | an admin holding `media:manage`; then a customer       | 403 both times                                                             | forbidden  |
| S9  | any successful read                                    | the author summary carries no credential material at any depth             | pii        |

**Not applicable:** `round-trip` (read-only), `conflict`, `ownership` (covered by S4c and
`entry-subresource-tenancy.test.ts`), `feature-gate` (unflagged), `locale` (versions are of one locale's entry),
`ratelimit` (admin default only).
