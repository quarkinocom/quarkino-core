---
id: GET /admin/division-packs/
auth: admin
feature: "—"
test: test/endpoint/admin/division-packs.test.ts
dependsOn: []
settings: []
i18n: a pack's title and description in the request locale, else English; place names are not in this answer
notes: "Every pack the IMAGE carries, installed or not. The list comes from the files in the build, not from the database: a pack nobody installed is still offered."
---

# GET /admin/division-packs/ — scenarios

- **Auth:** admin · **Permission:** `division_packs.list` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/division-packs.test.ts`

## What the Packs tab draws from

Each item is the pack's file (key, title, country, levels, `requires`, licence, attribution, sources
with the day each was read, version, place count) and this instance's `install`, null until somebody
asked for it. `install.updateAvailable` says the image carries another version than the one installed.

| #   | Given / When                                        | Then                                                                                                   | Class     |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------- |
| S1  | not signed in                                       | 401, on every route of the folder                                                                      | auth      |
| S2  | an operator without `settings:manage` · one with it | 403 on every route · 200, and an install is accepted                                                   | forbidden |
| S3  | a fresh instance                                    | 200; `ir` and `ir-tehran-neighbourhoods`, in dependency order, `install: null`, Wikidata and CC0 named | happy     |

**Round-trip:** not applicable — read-only. **Not applicable.** `conflict`, `feature-gate`, `pii`
(no person in it), `ratelimit` (the global limit), `validation` (no input).

**Perf:** not benchable — the answer is the image's files plus one small table.
