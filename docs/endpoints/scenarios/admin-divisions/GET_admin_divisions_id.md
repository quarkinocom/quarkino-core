---
id: GET /admin/divisions/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/divisions.test.ts
dependsOn:
  - POST /admin/divisions/
settings: []
i18n: n/a
notes: "Carries the ancestors as a breadcrumb, and `path`/`depth` readable — which is what makes them derived rather than absent."
---

# GET /admin/divisions/{id} — scenarios

- **Auth:** admin · **Permission:** `divisions.view` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/divisions.test.ts`

## Readable, never writable

`path` and `depth` are on the response and in no request body. That asymmetry is the whole statement:
a panel drawing a breadcrumb needs them, and the absence of a matching request property is what makes
them the system's. The key set is pinned exactly so a column added to the model does not arrive here by
default.

The `ancestors` array is _enough to disambiguate and no more_ — id, name, level. A breadcrumb does not
need coordinates.

| #   | Given / When                                                    | Then                                                                          | Class              |
| --- | --------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------ |
| S0  | a place whose ancestors are translated, read in Persian         | `displayName` on it and on each ancestor, `name` as written, and `childCount` | locale             |
| S1  | a 65-character id                                               | 400 naming `id` — the column holds 64                                         | validation         |
| S2  | a province two levels down                                      | 200; the fourteen declared fields exactly; `path` a string and `depth` 2      | happy              |
| S3  | the same province                                               | the ancestors read `Asia, Iran` — in order, root first                        | happy              |
| S4  | an id the tree does not have                                    | 404 in the standard envelope                                                  | notfound           |
| S5  | an admin without `settings:manage`, then no cookie              | 403, then 401                                                                 | forbidden · unauth |
| S6  | a place with a Persian name, and one with none, read in English | `translations` is `{ fa: … }`, and `{}`                                       | happy              |

Rows S3–S5 are proved by the blocks this file already carried from M54 T54.4 (S5 through the
both-directions grant scenario) and are referenced rather than rewritten.

**Not applicable.** `round-trip` (a read), `conflict`, `list`, `feature-gate`, `pii`, `ratelimit`,
`ownership` (a gazetteer belongs to the instance; there is no per-operator scope here).
