---
id: GET /admin/roles
auth: admin
feature: "—"
permission: roles.list
test: test/endpoint/roles/role-endpoints.test.ts
dependsOn:
  - POST /admin/roles
settings: []
i18n: per-locale
notes: "`roles.list` is not separable: all six `/admin/roles` permissions expand from `users:manage` alone (#956), so no 403 here can be attributed to the permission it names."
---

# GET /admin/roles — scenarios

- **Auth:** admin, `roles.list` · **Test:** `test/endpoint/roles/role-endpoints.test.ts`

## What this surface already had, and what was missing

`roles.test.ts`, `role-guards.test.ts` and `grant-expiry.test.ts` carry 941 lines between them and
between them meet every acceptance criterion of T30.65. None of it is repeated here.

What was missing was the **endpoint shape**. `conventions.test.ts` reads endpoints out of describe
titles of the form `METHOD /path — free text`, and not one title in those three files has it — so all
six `INVENTORY.md` rows for `/admin/roles` were mapped to no test at all. The behaviour was proved;
the per-endpoint contract was not written anywhere a reader could reach from the inventory.

## Scenarios

| #   | class             | actor          | expectation                                                                                                                                                            |
| --- | ----------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy · list      | `users:manage` | 200; the page envelope, and every row carries its grant count                                                                                                          |
| S2  | validation · list | `users:manage` | 400 — `pageSize` beyond the declared maximum is **refused, not clamped**                                                                                               |
| S3  | forbidden         | bare admin     | 403                                                                                                                                                                    |
| S4  | unauth            | guest          | 401                                                                                                                                                                    |
| S5  | i18n              | `users:manage` | a system role with its seeded name, in Persian and in English: `label` in each, whichever language the row holds; one an operator renamed: as written, `labelKey` null |

S2 is the pagination contract as this repository writes it: `PAGE_SIZE_MAX` lives in
`src/models/common.schemas.ts`, and an oversized page is an error rather than a silent truncation, so
a client asking for more than it may have is told rather than handed a short page it will misread.

## 🔴 S3 proves less than its title suggests, and this is the reason

Expanding all 42 capabilities and asking which of them yields each of the six permissions these
routes declare gives one answer six times: `users:manage`.

| permission      | capabilities that grant it |
| --------------- | -------------------------- |
| `roles.list`    | `users:manage`             |
| `roles.view`    | `users:manage`             |
| `roles.create`  | `users:manage`             |
| `roles.edit`    | `users:manage`             |
| `roles.destroy` | `users:manage`             |
| `roles.permit`  | `users:manage`             |

So **no actor can hold `roles.list` without also holding `roles.permit`** — the right to grant rights.
A `forbidden` scenario here can only say that an admin holding nothing is refused; it cannot attribute
its 403 to the permission in its own title, and a route accidentally declaring the wrong one of the
six would be invisible to any actor-driven test. That is #956, measured on this surface, and the last
describe in the test file asserts the collapse directly so that narrowing the alias later goes red at
exactly the routes that changed hands.
