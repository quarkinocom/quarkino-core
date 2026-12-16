---
id: GET /admin/inventory/stocktakes
auth: admin
feature: "—"
permission: stocktake.list
test: test/endpoint/admin/stocktakes.test.ts
dependsOn:
  - POST /admin/inventory/stocktakes
settings: []
i18n: n/a
notes: "Newest first, with how many lines each has, how many were counted and how many the close adjusted."
---

# GET /admin/inventory/stocktakes — scenarios

- **Auth:** admin · **Permission:** `stocktake.list`
- **Test:** `test/endpoint/admin/stocktakes.test.ts`

Every stocktake of the organisation (D5 of #1470), the abandoned among them: _we started counting and stopped_ is an answer to _why does it say two_.

| #   | Given / When                             | Then                                                               | Class      |
| --- | ---------------------------------------- | ------------------------------------------------------------------ | ---------- |
| S1  | an open one and a completed one          | 200; the newest first, each with who opened it and its line counts | happy 200  |
| S2  | `state=COMPLETED`                        | that one, `total: 1`                                               | list       |
| S3  | `state=DONE`; an unknown parameter       | 400; 400                                                           | validation |
| S4  | a guest; an admin without the permission | 401; 403                                                           | 🔒 authz   |
| S5  | 🔒 an operator of another organisation   | 200 with none of them                                              | ownership  |

**Not applicable:** `conflict`, `round-trip` (a read), `locale`.
