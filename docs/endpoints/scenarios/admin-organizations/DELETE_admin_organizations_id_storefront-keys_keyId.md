---
id: DELETE /admin/organizations/{id}/storefront-keys/{keyId}
auth: admin
feature: "—"
permission: organizations.edit
test: test/endpoint/admin/storefront-keys.test.ts
dependsOn:
  - POST /admin/organizations/{id}/storefront-keys
settings: []
i18n: per-locale
notes: "A revoke busts the cached resolution, so the next request is refused rather than the one after the TTL (#1106)."
---

# DELETE /admin/organizations/{id}/storefront-keys/{keyId} — scenarios

- **Auth:** admin, `organizations.edit`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/storefront-keys.test.ts`

## Scenarios

| #   | class              | actor              | expectation                                                                    |
| --- | ------------------ | ------------------ | ------------------------------------------------------------------------------ |
| S1  | happy · round-trip | platform admin     | 200; `REVOKED`, `revokedAt` stored, audited, and the row kept as history       |
| S2  | idempotent         | platform admin     | 200 on a revoked key, with the first `revokedAt` unchanged                     |
| S3  | 🔒 ownership · 404 | organisation admin | own organisation in the path, another's key in the second segment: 404, intact |
| S4  | unauth             | guest              | 401, **and nothing is revoked**                                                |

## The revoke reaches the storefront on the next request

The resolution is cached, so a revoke that only wrote the row would leave the storefront working for
the cache's TTL. The resolver scenario "revoking a key refuses it on the very next request" runs
against the Redis double, sees the key in the cache first, revokes, and asserts the next request is
the `400`.
