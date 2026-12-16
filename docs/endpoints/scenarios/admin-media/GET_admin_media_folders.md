---
id: GET /admin/media/folders
auth: admin
feature: "—"
test: test/endpoint/admin/media-metadata.test.ts
dependsOn:
  - PATCH /admin/media/{id}
settings: []
i18n: n/a
perf:
  notBenchable: "a grouped read of one organisation's labelled assets, paged in memory, that feeds a picker; a load test would measure the database's GROUP BY on a fixture, not an endpoint anyone waits on"
notes: "The folders in use with their asset counts, for a picker. A folder is a label on assets, so a folder with nothing in it is not here. Experimental."
---

# GET /admin/media/folders — scenarios

- **Auth:** admin · **Permission:** `media.list`
- **Depends on:** `PATCH /admin/media/{id}`
- **Test:** `test/endpoint/admin/media-metadata.test.ts`

## Read off the assets, because a folder has no row

The names are grouped from the acting organisation's assets and paged in memory: the number of
distinct folders is as small as an operator's filing system, and the page slices a list that is
already sorted by name. The count is the point for a picker: "Print (12)" tells an operator what
deleting its label would orphan before they do it.

## Not applicable

- **round-trip**, **conflict**, **notfound**, **pii**, **feature-gate**, **ratelimit**, **locale** — a
  read of no record, no id, no flag.

## Scenarios

| #   | Given / When                                                   | Then                                                             | Class                  |
| --- | -------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------- |
| S1  | An empty library; then four assets in two folders and one none | `[]`; then each folder once with its count; `?page=2&pageSize=1` | `happy` · `list`       |
| S2  | `pageSize=500`                                                 | 400 `REQUEST_VALIDATION` naming `pageSize`                       | `validation`           |
| S3  | The same folder name in two organisations                      | only the acting organisation's count                             | `ownership`            |
| S4  | No cookie; a garbage token; an admin without media list        | 401, 401, 403                                                    | `unauth` · `forbidden` |
