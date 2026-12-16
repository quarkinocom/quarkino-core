---
id: POST /admin/upload-policies/
auth: admin
feature: "—"
permission: media.config
test: test/endpoint/admin/upload-policy-endpoints.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Bounds are validated as bounds, not merely as numbers — an inverted range is refused by name rather than silently normalised."
---

# POST /admin/upload-policies/ — scenarios

- **Auth:** admin, `media.config` · **Test:** `test/endpoint/admin/upload-policy-endpoints.test.ts`

## Scenarios

| #   | class      | actor          | expectation                                        |
| --- | ---------- | -------------- | -------------------------------------------------- |
| S1  | happy      | `media:manage` | 201; the round-trip, bounds stored as given        |
| S2  | conflict   | `media:manage` | 409 on a key already taken, and nothing is written |
| S3  | validation | `media:manage` | 4xx on an inverted bound, naming the field (AC 5)  |

S2 asserts the row count either side of the refusal. A conflict that returns 409 and writes anyway is
the failure worth testing for, and the status alone cannot see it.

## Existing coverage

`upload-policies.test.ts` owns the rest of AC 5 — a fractional size refused at the schema before the
validator sees it, and an unparseable MIME type — plus the audit pair AC 4 asks for. Not repeated.
