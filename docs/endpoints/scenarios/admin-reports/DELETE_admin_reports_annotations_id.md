---
id: DELETE /admin/reports/annotations/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/report-drill-through-endpoints.test.ts
dependsOn: ["POST /admin/reports/{key}/annotations"]
settings: []
i18n: error messages only
notes: "🔴 A second delete and an id that never existed are asserted to give the SAME answer — AC 5's equivalence, which is the property rather than the status."
---

# DELETE /admin/reports/annotations/{id} — removing your own note

- **Tier:** 3 · **Auth:** admin (the report's own permission, and the author's own note)
- **Test:** `test/endpoint/admin/report-drill-through-endpoints.test.ts`
- **Also covered by:** `test/integration/report-annotations.test.ts` — the author rule and the
  cross-organisation 404

## 🔴 The equivalence is the assertion, not the status

AC 5 asks that a note somebody may not touch and a note that does not exist be told apart by nothing.
S2 asserts the two answers **in one scenario**: delete once (204), delete again (404), delete an id
that never existed (404).

Written as three separate scenarios they would each pass against an implementation that answered 404
for one reason and 410 or 403 for the other — the property is that the answers are the **same**, and a
scenario that checks them apart cannot see it. The same reasoning as the payer-side enumeration rule on
the payment links: what protects the id space is that every refusal looks alike.

## 204 means no body, and that is asserted literally

S1 pins `[204, ""]`. A 204 carrying a body is a contract violation some clients treat as a parse error,
and `expect(res.statusCode).toBe(204)` alone would not see it.

| #   | Given / When                                 | Then                              | Class              |
| --- | -------------------------------------------- | --------------------------------- | ------------------ |
| S1  | the author removes their own note            | 204, empty body; the row is gone  | happy + round-trip |
| S2  | 🔴 a second delete; an id that never existed | 404 and 404 — **the same answer** | notfound           |
| S3  | no cookie; a garbage token                   | 401; 401; the row still there     | unauth             |

**Not applicable:** `list`, `feature-gate`, `ratelimit`, `conflict`, `pii`, `validation` — no body.
`ownership` and `forbidden` — covered against the service.

## Round 2 of #7

Deleting a note also deletes every answer under it, at any depth, in one transaction, and audits `report_annotation.delete` with the number of answers removed (F-572, `test/integration/report-annotations.test.ts`).
