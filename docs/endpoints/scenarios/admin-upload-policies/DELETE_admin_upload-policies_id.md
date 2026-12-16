---
id: DELETE /admin/upload-policies/{id}
auth: admin
feature: "—"
permission: media.config
test: test/endpoint/admin/upload-policy-endpoints.test.ts
dependsOn:
  - "POST /admin/upload-policies/"
settings: []
i18n: error messages only
notes: "🔴 Three separate JSON-path queries back the in-use refusal; one wrong path returns an empty array and refuses nothing, silently, so all three kinds are referenced at once."
---

# DELETE /admin/upload-policies/{id} — scenarios

- **Auth:** admin, `media.config` · **Test:** `test/endpoint/admin/upload-policy-endpoints.test.ts`

## Scenarios

| #   | class       | actor          | expectation                                                   |
| --- | ----------- | -------------- | ------------------------------------------------------------- |
| S1  | happy       | `media:manage` | 204; the round-trip on a policy nothing names                 |
| S2  | conflict    | `media:manage` | 409 on a seeded system policy, and it survives                |
| S3  | 🔴 conflict | `media:manage` | 409 naming **all three** reference kinds and the count (AC 3) |
| S4  | notfound    | `media:manage` | 404 — an id that is not a policy                              |

## 🔴 S3 — why one reference is not enough to test three

`findPolicyReferences` runs three independent Prisma queries, each a JSON-path lookup:

| kind            | table                    | path                         |
| --------------- | ------------------------ | ---------------------------- |
| `content_field` | `ContentFieldDefinition` | `config.uploadPolicyKey`     |
| `form_field`    | `FormFieldDefinition`    | `config.uploadPolicyKey`     |
| `ugc_context`   | `ContentType`            | `config.ugc.uploadPolicyKey` |

A wrong path does not error — it returns an empty array and that arm silently refuses nothing. A
scenario creating only a content field would pass with the other two arms broken, and a policy a form
still names would be deleted, leaving that form's uploads to fall back to something looser. That is
exactly the failure T36.1b's "a missing policy is a refusal, never a fallback" exists to prevent,
arriving through the delete path instead.

So S3 references the policy from **all three** at once and asserts the message names all three, plus
the count. Sabotage confirms both halves catch it independently: misspelling the form-field path
reddened the `form_field` assertion, and the count fell from 3 to 2.
