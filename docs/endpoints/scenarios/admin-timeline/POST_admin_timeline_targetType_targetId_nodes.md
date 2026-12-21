---
id: POST /admin/timeline/{targetType}/{targetId}/nodes
auth: admin
feature: "—"
permission: "—"
test: test/endpoint/admin/timeline-record.test.ts
dependsOn:
  - "GET /admin/timeline/{targetType}/{targetId}"
settings: []
i18n: error messages only
perf:
  notBenchable: "writes one row and one audit row per request; a load test would only fill the timeline"
notes: "A person records a declared step on an order, a case or an entry (F-231). Until it existed no flow wrote a node, so the confirmable steps could never be."
---

# POST /admin/timeline/{targetType}/{targetId}/nodes — scenarios

- **Auth:** admin; the gate is the target's `confirmPermission` (the same one that confirms a step)
  · **Test:** `test/endpoint/admin/timeline-record.test.ts`

Body: `kind`, `type` (one the target declares) and an optional `note` of at most 1000 characters. The note
is kept in the node's payload for colleagues. The customer's order tracker is built from the declared
kind and never from the payload, so the note does not reach it (S7).

## Scenarios

| #   | class         | actor             | expectation                                                                               |
| --- | ------------- | ----------------- | ----------------------------------------------------------------------------------------- |
| S1  | 🔴 round-trip | `super_admin`     | 201 with the node; it is in the next read, carries the note, can be confirmed, is audited |
| S2  | conflict      | `super_admin`     | 409 for a kind the target never declared; nothing written                                 |
| S3  | validation    | `super_admin`     | 400 for a note over 1000 characters                                                       |
| S4  | forbidden     | `orders:author`   | 403 for somebody who may read the timeline but not vouch on it; 401 with no cookie        |
| S5  | notfound      | operator of org A | 404 for another organisation's record and for one that does not exist                     |
| S6  | notfound      | `super_admin`     | 404 for a target type that keeps no timeline                                              |
| S7  | 🔒 pii        | customer          | the note is absent from `GET /me/orders/{id}/tracker`; the step itself is present         |
