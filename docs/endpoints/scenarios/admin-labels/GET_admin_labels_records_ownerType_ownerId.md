---
id: GET /admin/labels/records/{ownerType}/{ownerId}
auth: admin
feature: "—"
test: test/endpoint/admin/labels-read-and-rename.test.ts
dependsOn:
  - PUT /admin/labels/{key}/on/{ownerType}/{ownerId}
settings: []
perf:
  notBenchable: "reads the labels on one record by the assignment's own key; the list beside it is the one measured"
i18n: "the label's name in the request's language"
notes: "The labels on one record, each with whether the caller may apply it. Experimental (#133)."
---

# GET /admin/labels/records/{ownerType}/{ownerId} — what is on this record

- **Auth:** admin · **Gate:** the owner type's own capability, as putting a label on is; the record must be one the acting organisation reaches
- **Test:** `test/endpoint/admin/labels-read-and-rename.test.ts`

`applyLabelToRecord` and `removeLabelFromRecord` existed and nothing listed a record's current labels, so a
screen could not show them. This does: every label on the record in the order the team arranged them
(`sortOrder`, then key), each with `name`, `displayName` (the name in the request's language), `colour`,
`assignedAt` and `canApply`. A label kept for other operators is on the list with `canApply: false`, so an
operator can read the name of what a colleague put there; applying or removing it is still refused with 403.

The path starts with a static `records`, so it can be read as neither `/{id}/operators` nor
`/{key}/on/...`. The gate is the write's, in the same order: an unknown kind is 400, a kind the caller has
no desk for is 403, a record that is not there (or another organisation's) is 404.

## Not applicable

- **conflict**, **list**, **ratelimit**, **feature-gate**, **pii** — a read of one record's marks.

## Scenarios

| #   | Given / When                                                                        | Then                                                                        | Class                                              |
| --- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------- |
| S1  | A record with an open and a restricted label, read by an operator not on the latter | 200; both, the restricted with `canApply: false`; an unused label is absent | `happy` · `security`                               |
| S2  | An id that is not a record; an unknown kind; no desk for the kind; no cookie        | 404, 400, 403, 401                                                          | `notfound` · `validation` · `forbidden` · `unauth` |
