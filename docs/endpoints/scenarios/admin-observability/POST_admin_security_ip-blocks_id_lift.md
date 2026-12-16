---
id: POST /admin/security/ip-blocks/{id}/lift
auth: admin
feature: n/a
test: test/endpoint/admin/security-observability.test.ts
dependsOn:
  - POST /admin/security/ip-blocks
settings: []
i18n: n/a
notes: "Lifted, not deleted — the row is the evidence that the block happened and that somebody undid it."
---

# POST /admin/security/ip-blocks/{id}/lift — lifting one

- **Auth:** admin (`security.edit` ← `security:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/security-observability.test.ts`

## Lifted, not deleted

S1 asserts both: the row survives with `liftedAt` set, and it stops appearing in the active list.
Deleting would erase the evidence that an address was blocked at all, which on a surface designed
around false positives is the record most worth keeping — the question that follows a lift is
usually "why was this blocked in the first place".

## Every refusal is asserted with the row

S3 and S4 read the block back after the refusal and assert `liftedAt` is still null. A forbidden
lift that lifted anyway is the failure this class exists to catch, and the status code cannot see it.

## Scenarios

| #   | Class              | Expect                                                 |
| --- | ------------------ | ------------------------------------------------------ |
| S1  | happy · round-trip | 200 — lifted, still present, gone from the active list |
| S2  | notfound           | 404 — an id that is not a block                        |
| S3  | forbidden          | 403 — and the block survives unlifted                  |
| S4  | unauth             | 401 — and the block survives unlifted                  |
