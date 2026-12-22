---
id: PATCH /admin/entries/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - POST /admin/entries/
settings: []
i18n: error messages only
notes: "A slug change on a published entry moves the public URL and leaves a redirect behind — the old URL 404s and a Redirect row appears."
---

# PATCH /admin/entries/{id} — scenarios

- **Auth:** admin · **Permission:** `content.*.edit`
- **Depends on:** `POST /admin/entries/`
- **Test:** `test/endpoint/admin/entries.test.ts`

## Field values are re-validated on every update, with the same 422

The create document explains the two-code split; it holds identically here. `PATCH { data: { score: 99 } }`
against a field configured `max: 10` returns `422 VALIDATION_FAILED` with
`details.fields.score`, and the row is unchanged. That is the second half of T30.31 AC3, and it is
asserted separately from the create rather than assumed from it — an update path that skipped
validation would be invisible to a create-only test, and it is a common place for exactly that to
happen.

## `data` is replaced, not merged, and that is how #825 destroys a value

Sending `data` rewrites the entry's values: keys the payload omits are dropped, and declared fields it
does not carry are written `null` (`onEmpty: "null"`). Omitting `data` entirely leaves the column
alone.

That behaviour is correct on its own and it is the mechanism behind **#825**, filed against
`PATCH /admin/content-fields/{id}`: when a field definition's `key` is renamed out from under stored
data, the values sit under a key no declaration claims, and the next save through _this_ endpoint
drops them. The defect is in the field rename, not here — but this is the endpoint where the loss
lands, and a reader arriving from #825 should find the mechanism written down on the endpoint that
performs it.

## Moving a live URL

Changing `slug` on a PUBLISHED entry succeeds, the public route serves the new URL, the old one 404s,
and a `Redirect` row is created so M47's redirect layer can carry the old link. Measured: old 404,
new 200, one redirect row.

`urlEncode` does **not** move with a title edit — it is frozen at create precisely so links persist.
Two identifiers with different stability rules on one row is the kind of thing that gets confused, so
S5 asserts both halves in one scenario.

## Lenses

- **customer** — claimed a bookmarked URL should keep working after an editor renames a page.
  Survives, and it does: S5 asserts the redirect row exists.
- **operator** — claimed a partial `data` payload should merge. It does not, and the replace semantics
  are what the field engine needs. Dismissed as a documented behaviour, written above.
- **ui** — claimed the panel needs the whole updated entry back. Served.
- **super-admin / ux** — dismissed.

| #   | Given / When                                                | Then                                                                          | Class              |
| --- | ----------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------ |
| S1  | `{ title: "…" }` on a draft                                 | 200; the title persisted, `slug` and `data` untouched                         | happy + round-trip |
| S2  | `{ data: { score: 3 } }` — a different payload              | 200; the value persisted and readable from `GET /{id}`                        | happy + round-trip |
| S3  | 🔴 `{ data: { score: 99 } }` against a field capped at 10   | 422 `VALIDATION_FAILED` naming `score`; the stored value is unchanged         | validation         |
| S4  | an unknown property; then an empty `title`                  | 400 `REQUEST_VALIDATION` with `details.fields` naming each                    | validation         |
| S5  | 🔴 `{ slug: "new" }` on a PUBLISHED entry                   | 200; the new public URL is 200, the old one 404s, and a `Redirect` row exists | round-trip         |
| S6  | a `slug` another entry of the type and locale holds         | 409 `CONFLICT`; both rows unchanged                                           | conflict           |
| S7  | an id that does not exist; then a soft-deleted entry        | 404 `NOT_FOUND` both times                                                    | notfound           |
| S8  | no cookie; then a garbage token                             | 401 both times, and the row is byte-identical afterwards                      | unauth             |
| S9  | an admin holding `media:manage` instead of `content:manage` | 403, and the row is byte-identical                                            | forbidden          |

**Not applicable:** `list`, `ownership` (org-scoped, covered by `entry-scope.test.ts`),
`feature-gate` (unflagged), `locale` (the entry's own locale is set at create), `pii`, `ratelimit`
(admin default only).

## A slug the public router has taken is refused here too (#959)

`slugify` is the one slug pipeline, so a rename onto `filters` or `by-url` answers **422** naming
`slug`, exactly as the create does — and it holds on this path because the two share the pipeline,
not because somebody remembered to add the check twice. Owned by `POST /admin/entries` S6b, which
asserts the rename as well as the create rather than restating it here.

## Two people with it open (#95)

The read answers a `version`; a change may send it back. When somebody saved since, the change is
refused with 409 `common.changed_since_read` and their save stands; the form reloads. Without
`version` the last save wins, as before. Two saves of one version at the same moment are one save
and one 409: the write is a claim on the id and the version, so the row lock lets one through.
Test: `test/integration/stale-saves.test.ts`.

The version is asked before the codes a value claims, so a refused edit has taken none, and again in
the write. A sale that changes the entry's availability and a renamed field both move the version, so
a form read before them cannot put a sold piece back on offer or write a field under its old name.
