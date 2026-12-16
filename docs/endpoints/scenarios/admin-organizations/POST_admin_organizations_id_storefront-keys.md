---
id: POST /admin/organizations/{id}/storefront-keys
auth: admin
feature: "—"
permission: organizations.edit
test: test/endpoint/admin/storefront-keys.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "A key names a storefront and grants nothing; it is not a credential (#1106)."
---

# POST /admin/organizations/{id}/storefront-keys — scenarios

- **Auth:** admin, `organizations.edit`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/storefront-keys.test.ts`

## Scenarios

| #   | class              | actor              | expectation                                                               |
| --- | ------------------ | ------------------ | ------------------------------------------------------------------------- |
| S1  | happy · round-trip | platform admin     | 201; a random `sf_` key, stored for the organisation in the path; audited |
| S2  | validation         | platform admin     | 400 on an empty label, **and nothing is written**                         |
| S3  | 🔒 ownership · 404 | organisation admin | another organisation in the path is 404, as one that does not exist       |
| S4  | happy              | organisation admin | 201 for the organisation they act in                                      |
| S5  | unauth             | guest              | 401, **and nothing is written**                                           |

## What the key decides, and what it does not

A public request that sends `x-storefront-key` reads this organisation's catalogue and content, and
its cart belongs here. That is all. No admin or account route reads the key, so possessing it grants
nothing a visitor to the storefront could not already see. The resolver's own scenarios are in the
same test file, under `x-storefront-key`.
