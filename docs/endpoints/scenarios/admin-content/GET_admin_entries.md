---
id: GET /admin/entries/
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - POST /admin/entries/
settings: []
i18n: error messages only
notes: "Templates are listed BY DEFAULT — a deliberate choice; soft-deleted entries are listed only through `deleted`, which needs `content.*.destroy` (#1103)."
---

# GET /admin/entries/ — scenarios

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Auth:** admin · **Permission:** `content.*.list`
- **Depends on:** `POST /admin/entries/`
- **Test:** `test/endpoint/admin/entries.test.ts`

## Two "hidden" categories, one of them on purpose and one of them a defect

**Templates are included by default.** `isTemplate` takes `true` for only them, `false` for only real
entries, and absent means both. The schema says why, at length, and the reasoning is worth repeating
because it is the opposite of what most catalogues do: hiding templates unless asked for makes them
invisible to an operator who does not know the feature exists, and the first thing that happens then
is somebody rebuilding one that already exists.

One wrinkle in testing that default, now historical: a template could not be **created** as one until
#860 — `POST /admin/entries/` dropped `isTemplate` — so S7 marks it through `PATCH` to keep the
scenario about the list's behaviour rather than the create's. Keeping it that way is now deliberate:
S7 exercises the update path and S7b the create, and the list answers the same either way.

**Soft-deleted entries are excluded unless the trash asks for them.** They were excluded with no way
to include them, while each deleted row kept its slug for good (#858). `deleted=only` now lists the trash
and `deleted=include` lists both, each row carrying `deletedAt`. The parameter needs
`content.*.destroy` on top of the list permission: whoever may put an entry back is whoever may take
one away, and a list-only reader was never shown deleted rows (#1103, #858 AC5). Both branches apply
it, the Prisma one and the raw-SQL `?q` one, because the soft-delete rule was written separately in
each (the #675 shape).

## The filters that exist

`contentTypeId`, `status`, `isTemplate`, `q` (search), `deleted` (the trash), plus the shared list contract's sort,
`ids`/`notIds`, date range and pagination. `additionalProperties: false`, so an unknown parameter is a
400 naming it rather than a silently ignored filter — which matters more here than on most lists,
because a mis-typed filter that is ignored returns _more_ rows than the caller asked for and looks
like it worked.

## Lenses

- **operator** — claimed there is no way to see what is scheduled. True; no scheduled filter exists.
  Recorded here and in the schedule document, not filed: the field is on each record.
- **customer** — no lens; admin-only.
- **super-admin** — claimed entries are organisation-scoped. They are, and that axis has its own
  coverage in `entry-scope.test.ts` and the leakage matrix, so it is not restated here.
- **ui** — claimed a table needs the total to page. Served.

| #   | Given / When                                                                                                                      | Then                                                                                                                                                                                             | Class      |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | three entries across two content types                                                                                            | 200; all three, `total: 3`                                                                                                                                                                       | happy      |
| S2  | `?contentTypeId=…`; then `?status=DRAFT`                                                                                          | only the matching rows each time — two different inputs                                                                                                                                          | happy      |
| S3  | no entries at all                                                                                                                 | 200 `{ entries: [], total: 0 }` — an empty set, not a 404                                                                                                                                        | list       |
| S4  | `pageSize=2` over three, then page 2                                                                                              | 2 then 1; `total: 3` on both; the union is all three, none twice                                                                                                                                 | list       |
| S5  | `page=0`; `pageSize=99999`; `bogus=1`; `status=WAT`                                                                               | 400 `REQUEST_VALIDATION` each, `details.fields` naming the parameter                                                                                                                             | validation |
| S6  | 🔴 an entry that has been soft-deleted                                                                                            | absent from the list, and the total reflects that                                                                                                                                                | list       |
| S6b | 🔴 `?deleted=only`; `?deleted=include`; each with `?q`                                                                            | the trash alone, then both, `deletedAt` set on the deleted row; the search branch agrees (T1)                                                                                                    | list       |
| S6c | 🔒 `?deleted=only` as `content:author`; `?deleted=everything`                                                                     | 403, while their ordinary list is still 200; then 400 naming `deleted` (T2)                                                                                                                      | forbidden  |
| S7  | 🔴 a template alongside a real entry                                                                                              | **both** listed by default; `?isTemplate=false` returns only the real one                                                                                                                        | list       |
| S7b | 🔴 the same, with the template made at **create** time                                                                            | the same answer; S7 keeps the `PATCH` path exercised and this one the create's (#860 closed)                                                                                                     | list       |
| S8  | `page` far beyond the end                                                                                                         | 200, empty page, true `total` — never a 404                                                                                                                                                      | list       |
| S9  | no cookie; then a garbage token                                                                                                   | 401 both times                                                                                                                                                                                   | unauth     |
| S10 | an admin holding `media:manage`; then a customer                                                                                  | 403 both times                                                                                                                                                                                   | forbidden  |
| S22 | a draft with a date to go live, one without, a published entry with a date to be taken down                                       | 200; `schedule=publish` and `schedule=unpublish` keep one each, beside `status`; `counts=` answers `drafts`, `published`, `toPublish`, `toUnpublish` (`test/endpoint/admin/list-counts.test.ts`) | happy      |
| S23 | 🔴 `?q=` for a Persian title on an English instance; the same with `locale=fa`, then `locale=en`; a word two sister entries share | 200; found, found, not found; both sisters, each once, and `total: 2`                                                                                                                            | happy      |
| S24 | a child in a type that composes its addresses; a declared canonical path; a type with a pattern; a type with no pages; a template | `parentId` and `path` `/hub/piece`; `/about-us`; `/news/today`; null; null; and the list costs the same number of queries for two rows as for twelve                                             | happy      |

**Not applicable:** `round-trip` (read-only), `notfound` (a collection is empty, never missing),
`conflict`, `ownership` (org-scoped, covered by `entry-scope.test.ts`), `feature-gate` (unflagged),
`locale` (rows carry their own locale; the sisterhood view is a different endpoint), `pii`,
`ratelimit` (admin default only).
