---
id: GET /admin/export-presets/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/export-presets.test.ts
dependsOn:
  - POST /admin/export-presets/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Somebody else's id and an id that never existed are compared byte for byte, not merely both 404."
---

# GET /admin/export-presets/{id} — scenarios

- **Auth:** admin · **Permission:** none beyond being an administrator; the owner is the session
- **Test:** `test/endpoint/admin/export-presets.test.ts`

## 🔴 "Both 404" is not the assertion

Two responses that happen to agree today are not the same as two responses that must agree. A later
change adding a reason to one of them — "that preset is not yours", which reads like helpfulness —
turns a private record into a way to probe for ids, and a test asserting `404` twice would not
notice.

So S2 compares the bodies. It is the same method the download route's refusals use one bundle over,
and it exists for the same reason: distinguishing "not yours" from "never existed" is how an id space
gets walked.

The guard behind it is the repository's, not the service's. `findPresetForOwner` puts `ownerId` in
the `where` and there is no `findById(id)` in the file to reach for instead. Dropping the owner from
that `where` reddens S2 and nothing else in this file — the patch and delete routes have their own
owner-keyed writes underneath, so each of the three comparisons watches a different guard.

## Scenarios

| #   | Given / When                                              | Then                                                                             | Class      |
| --- | --------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------- |
| S1  | An operator reads their own preset                        | 200 with the id, name, exporter key and the columns in the order they were saved | happy      |
| S2  | 🔴 Another operator's id, and an id that was never issued | 404 for both, compared byte for byte                                             | ownership  |
| S3  | An id of 65 characters                                    | 400 `REQUEST_VALIDATION` — the path parameter declares `maxLength: 64`           | validation |
| S4  | 🔴 The body of any successful read                        | No owner id and no `ownerId` key, while the row demonstrably has one             | pii        |
| S5  | No session; a signed-in customer                          | 401; 403                                                                         | unauth     |

**Not applicable.** `round-trip` — a read; it is the read half of the create's round trip.
`conflict` — no write. `forbidden` — there is no 403 on this surface; a preset the caller does not
own does not exist as far as this route is concerned. `notfound` is folded into S2 rather than given
a row of its own, because asserting it separately is what the comparison exists to prevent.
`feature-gate` — not behind a flag. `locale` — the name is the operator's own text. `list` — a
single row. `ratelimit` — not metered.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
