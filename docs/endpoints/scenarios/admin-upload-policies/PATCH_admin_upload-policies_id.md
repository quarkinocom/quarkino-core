---
id: PATCH /admin/upload-policies/{id}
auth: admin
feature: "—"
permission: media.config
test: test/endpoint/admin/upload-policy-endpoints.test.ts
dependsOn:
  - "POST /admin/upload-policies/"
settings: []
i18n: error messages only
notes: "🔴 AC 2 — the key is refused BY NAME rather than ignored, because ignoring it would leave the caller believing a policy had been re-pointed."
---

# PATCH /admin/upload-policies/{id} — scenarios

- **Auth:** admin, `media.config` · **Test:** `test/endpoint/admin/upload-policy-endpoints.test.ts`

## Scenarios

| #   | class         | actor          | expectation                                                 |
| --- | ------------- | -------------- | ----------------------------------------------------------- |
| S1  | happy         | `media:manage` | 200; the round-trip on the label fields                     |
| S2  | 🔴 validation | `media:manage` | 400 — the key is refused, not ignored, and unchanged (AC 2) |

## 🔴 Why "refused" and not "ignored" is the whole of AC 2

The key is the address every field configuration points at — a content field, a form field or a
content type's UGC block names it as a string, and `assertPolicyUnreferenced` resolves it the same
way. A PATCH that silently dropped the property would answer 200, leave the caller believing the
policy had been renamed, and leave every reference pointing at the old key. The schema refuses the
property by name, and the scenario asserts **both** halves: the 400, and the stored key afterwards.

The stored-key assertion is not redundant with the 400. They fail independently — a service that
accepted the key while the schema refused it would still be caught, and so would a schema that passed
it through to a service that ignored it.
