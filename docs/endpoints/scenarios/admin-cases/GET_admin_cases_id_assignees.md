---
id: GET /admin/cases/{id}/assignees
auth: admin
feature: "—"
test: test/endpoint/admin/cases-and-documents.test.ts
dependsOn:
  - GET /admin/cases/{id}
settings: []
i18n: error messages only
notes: "Who a case may be given to: the assignment's own test (#349)."
perf:
  notBenchable: "who may work a case follows how many operators the instance has, which the benchmark's fixture of three accounts does not shape; each is one cached permission read"
---

# GET /admin/cases/{id}/assignees — scenarios

- **Auth:** admin · **Permission:** `cases.view`, and `cases.process` (403 without it)
- **Test:** `test/endpoint/admin/cases-and-documents.test.ts`

The candidates are the active operators with a role at the root or in the case's organisation, by name;
each is kept when `cases.process` is theirs over that organisation, the test `POST …/assign` refuses with
400 `case.the_assignee_must_be_an_admin`. `total` is exact.

| #   | Given / When                                                               | Then                                                              | Class      |
| --- | -------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------- |
| S1  | 🔴 two officers, one of them disabled later, an operator without the right | 200; the assignment is 200 for each listed and 400 for each other | round-trip |
| S2  | `pageSize=1&page=2`                                                        | the second by name, `total` 2                                     | list       |
| S3  | no such case                                                               | 404 `case.case_not_found`                                         | notfound   |
| S4  | an operator without cases; one who only reads them                         | 403                                                               | forbidden  |

**Not applicable.** `conflict`: a read. `validation`: the shared page parameters. `ratelimit`: the general admin limit.
