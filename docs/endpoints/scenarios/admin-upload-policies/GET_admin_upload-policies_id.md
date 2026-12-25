---
id: GET /admin/upload-policies/{id}
auth: admin
feature: "—"
permission: media.view
test: test/endpoint/admin/upload-policy-endpoints.test.ts
dependsOn:
  - "POST /admin/upload-policies/"
settings: []
i18n: error messages only
notes: "Gated on `media.view` in the source and on `media:manage` in practice — see #1024."
---

# GET /admin/upload-policies/{id} — scenarios

For an operator acting for one organisation `assetCount` is left out, since it counts everybody's (#222), covered by
`test/endpoint/_meta/instance-writes.test.ts`.

- **Auth:** admin, `media.view` · **Test:** `test/endpoint/admin/upload-policy-endpoints.test.ts`

## Scenarios

| #   | class    | actor          | expectation                                        |
| --- | -------- | -------------- | -------------------------------------------------- |
| S1  | happy    | `media:manage` | 200; the policy, and what a delete must answer for |
| S2  | notfound | `media:manage` | 404 — an id that is not a policy                   |

## Existing coverage

`upload-policies.test.ts` owns "the read carries what a deletion has to answer for" — the count of
assets accepted under the policy. Not repeated.
