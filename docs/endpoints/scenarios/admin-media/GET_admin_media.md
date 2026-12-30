---
id: GET /admin/media/
auth: admin
feature: "—"
test: test/endpoint/admin/media-library.test.ts
dependsOn:
  - POST /admin/media/
settings: []
i18n: n/a
notes: "The library, paginated and filterable by kind, `q`, folder and MIME family. Sorted by the declared contract only; an undeclared sort is a 400 rather than a silent default."
---

# GET /admin/media/ — scenarios

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Auth:** admin · **Permission:** `media.list`
- **Depends on:** `POST /admin/media/`
- **Test:** `test/endpoint/admin/media-library.test.ts`

## The list contract is a declaration, and what is not declared is refused

`mediaListContract` names three sortable columns — `createdAt`, `name` (→ `originalName`) and `size`
(→ `sizeBytes`) — with `-createdAt` as the default, and one date range on `createdAt`. Anything else
is a `400 REQUEST_VALIDATION` naming the parameter.

Refusing rather than ignoring is the decision worth asserting. A sort parameter that is silently
dropped returns a correct-looking page in the wrong order, and the caller has no way to tell; a 400
says which of the two of you is wrong. `test/endpoint/_meta/list-filter-contract.test.ts` already holds
this endpoint to the contract's _shape_; what this document asserts is the behaviour of one instance of
it, which the meta test cannot see.

The date range is stem-based and civil-day: `?createdFrom=YYYY-MM-DD`, not `createdAtFrom` and not a
timestamp. Written down because the wrong spelling is accepted by nothing and looks like a filter that
does not work.

## `kind` is a filter, not part of the sort contract

`?kind=IMAGE|VIDEO|RAW|SVG` is its own enum-validated query property. An unknown kind is a 400 from the
schema, so the filter can never widen by being wrong — the failure mode a filter must not have is
returning _more_ rows when its argument is unrecognised.

## Searching, and what `q` reads (#1470 D3)

`q` matches the file name and the folder in any case, and an alt text, title or caption under any
**enabled** locale, in exact case (a JSON match has no case-insensitive form). `folder` is exact,
`unfiled=true` is the root, `mimeFamily` is the type before the slash. A `%` or `_` in `q` is a
character, not a pattern: `contains` hands the text to `LIKE` as written, so it is escaped, and S12
holds it on the file name and on the JSON match. The new filters are asserted in
`test/endpoint/admin/media-metadata.test.ts`, which also holds the cross-organisation case: a word,
a folder or a family never finds another organisation's asset.

## Every row is the same DTO the detail read returns

No `storageKey`, no bucket URL, and `url` is the proxy path. That matters more on a list than on a
detail, because a list is the response most likely to be logged whole, and one leaked field here is
one per asset in the library.

## Not applicable

- **round-trip**, **conflict** — a read.
- **ownership** — scoped by organisation, not by actor; the organisation scope is
  `test/integration/ownership-filter.test.ts`'s.
- **feature-gate**, **ratelimit**, **locale** — no flag, no limiter, nothing translatable.

## Scenarios

| #   | Given / When                                                  | Then                                                                            | Class            |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------- |
| S1  | Three assets of two kinds                                     | 200; all three, newest first, with `total`, `page` and `pageSize`               | `happy` · `list` |
| S2  | `?kind=SVG`                                                   | only the SVG; `total` is the filtered count, not the library's                  | `list`           |
| S3  | `?page=2&pageSize=2` on three                                 | one row, `total: 3`                                                             | `list`           |
| S4  | An empty library                                              | `200 {assets: [], total: 0}` — not a 404                                        | `list`           |
| S5  | `?sort=name` and `?sort=-name`                                | both orders, by `originalName`                                                  | `list`           |
| S6  | `?sort=checksum`; then `?order=asc`; then `?kind=PDF`         | 400 `REQUEST_VALIDATION` each, naming the parameter                             | `validation`     |
| S7  | `?createdFrom=<today>` and a date that excludes everything    | the whole library, then nothing                                                 | `list`           |
| S8  | Every row of the body                                         | no `storageKey`, no bucket URL, no credential                                   | `pii`            |
| S9  | No cookie, then a garbage token                               | 401 both                                                                        | `unauth`         |
| S10 | An admin holding `content:manage` only                        | 403                                                                             | `forbidden`      |
| S11 | `?q=` a file name, a folder, an alt text in two locales       | the matching asset only; no match is `200` with no rows                         | `list`           |
| S12 | `?q=%` and `?q=I_G`                                           | no rows: wildcards are text                                                     | `validation`     |
| S13 | `?folder=`, `?unfiled=true`, `?mimeFamily=`, combined         | each narrows, `total` is the filtered count                                     | `list`           |
| S14 | `folder` with `unfiled`; an unknown family; an empty `q`      | 400 each                                                                        | `validation`     |
| S16 | `?missingAltText=true`, alone, with `kind` and with `q`       | the pictures with none, or an empty one, in the default language; never a video | `list`           |
| S15 | Another organisation's asset, by `q`, folder and family       | never found                                                                     | `ownership`      |
| S17 | malware checking on, then off, read with `media:manage` alone | `scanningEnabled` true, then false                                              | happy            |
