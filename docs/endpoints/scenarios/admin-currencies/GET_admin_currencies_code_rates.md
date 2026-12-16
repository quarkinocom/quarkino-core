---
id: GET /admin/currencies/{code}/rates
auth: admin
feature: "—"
test: test/endpoint/admin/currencies-and-sale-rules.test.ts
dependsOn:
  - POST /admin/currencies/{code}/rates
settings: []
i18n: error messages only
notes: "The history for a pair, newest first. Empty is a 200 with an empty array — a pair with no observations is not a 404."
---

# GET /admin/currencies/{code}/rates — scenarios

- **Auth:** admin · **Permission:** `currencies.view`
- **Depends on:** `POST /admin/currencies/{code}/rates`
- **Test:** `test/endpoint/admin/currencies-and-sale-rules.test.ts`

## The history is the audit

Rates are append-only, so this list is the whole record of what the instance believed and when. It
is what makes an old order's conversion reproducible and it is the only place an operator can see
that the rate in use is a year old — the live conversion path does not report the rate's age (see
`POST …/rates`).

Newest first, so the first row is the one in force.

## Scenarios

| #   | Class | Scenario                    | Expect           |
| --- | ----- | --------------------------- | ---------------- |
| 1   | 200   | two observations            | newest first     |
| 2   | 200   | a pair with no observations | `[]` — not a 404 |
| 3   | 401   | no cookie                   | 401              |
