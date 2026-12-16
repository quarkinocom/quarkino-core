---
id: GET /admin/field-sets/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/field-sets.test.ts
dependsOn:
  - POST /admin/field-sets/
settings: []
i18n: n/a
notes: "`usedBy` counts content definitions AND spec keys — the number an operator reads before editing."
---

# GET /admin/field-sets/{id} — scenarios

- **Auth:** admin · **Permission:** `content_types.view` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/field-sets.test.ts`

## `usedBy` is the blast radius, and it has two surfaces

A set is applied by **copy** into each owner's item slot, and there are two kinds of owner: a content
field definition and a spec key. `usedBy` counts both. Counting only the content definitions would
understate the reach of an edit on exactly the surface where the second copy lives — and the same
count is what the delete guard uses, so an undercount there would delete a set a spec key still holds.

One sabotage covers all of it: narrowing the count to content definitions reddens this endpoint's S1,
the rename scenario, and the delete refusal for a spec-only owner.

## What the response does not carry

The row holds `createdAt` and `updatedAt`; neither is a fact about the shape, and the response schema is
what keeps them off the wire. S2 pins the seven fields exactly, so a field added to the model does not
arrive here by default.

| #   | Given / When                                                      | Then                                                                    | Class              |
| --- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------ |
| S1  | nothing applies it; then a content field; then a spec key as well | `usedBy` 0, then 1, then **2**                                          | happy              |
| S2  | a set with a member carrying `config`                             | 200; exactly seven fields; no `createdAt`; the member's `config` intact | happy · pii        |
| S3  | an id that does not exist                                         | 404 in the standard envelope                                            | notfound           |
| S4  | an admin without `content:manage`, then no cookie                 | 403, then 401                                                           | forbidden · unauth |

**Not applicable.** `validation` (one string path parameter), `round-trip` (a read), `conflict`, `list`,
`feature-gate`, `locale`, `ratelimit`.
