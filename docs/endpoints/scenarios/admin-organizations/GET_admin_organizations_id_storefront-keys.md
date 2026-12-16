---
id: GET /admin/organizations/{id}/storefront-keys
auth: admin
feature: "—"
permission: organizations.view
test: test/endpoint/admin/storefront-keys.test.ts
dependsOn:
  - POST /admin/organizations/{id}/storefront-keys
settings: []
i18n: per-locale
notes: "The key is public by design, so it is on the list and not only on the create answer (#1106)."
---

# GET /admin/organizations/{id}/storefront-keys — scenarios

- **Auth:** admin, `organizations.view`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/storefront-keys.test.ts`

## Scenarios

| #   | class             | actor          | expectation                                                                     |
| --- | ----------------- | -------------- | ------------------------------------------------------------------------------- |
| S1  | list · ownership  | platform admin | 200 — the organisation in the path and no other, in `total` as well as the rows |
| S2  | validation · list | platform admin | 400 — a page size beyond the maximum is refused, not clamped                    |
| S3  | unauth            | guest          | 401                                                                             |

## S1 shows the key on the list

A storefront key is shipped in a storefront's JavaScript, so it is not a secret. An operator
configuring a second storefront reads it off this list. Hiding it after creation, as a credential
would be hidden, would only send them to issue a new one each time.
