---
id: GET /admin/field-metadata/setting/{key}
auth: admin
feature: "—"
permission: settings.view
test: test/endpoint/admin/field-metadata-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "The key is a GROUP, so 404 means the group holds no settings rather than that a row is missing — an empty group and an unknown one are the same answer."
---

# GET /admin/field-metadata/setting/{key} — scenarios

- **Auth:** admin, `settings.view` · **Test:** `test/endpoint/admin/field-metadata-endpoints.test.ts`

## Scenarios

| #   | class     | actor             | expectation                                    |
| --- | --------- | ----------------- | ---------------------------------------------- |
| S1  | happy     | `settings:manage` | 200; the same field signature as every surface |
| S2  | notfound  | `settings:manage` | 404 — a group with no settings in it           |
| S3  | forbidden | `content:manage`  | 403                                            |
| S4  | unauth    | guest             | 401                                            |

The 5x5 matrix, the 403-before-404 ordering and the one-signature assertion cover this route and are
asserted once in `GET_admin_field-metadata_content_key.md`.

The path segment names a **group**, not a setting. `settingFieldMetadata` pages the group and throws
`NotFoundError` when it comes back empty, so an unknown group and a real group that happens to be
empty are indistinguishable — deliberately, since a group is not a row and has no existence apart from
the settings in it.

## Existing coverage, referenced rather than repeated

`field-metadata.test.ts` owns `readOnly` (AC 5): a key the instance keeps to itself is flagged for a
tenant admin, the write path refuses the same key, and nothing is flagged at the instance where there
is nothing to override. The flag is derived from a refusal that already happens rather than declared
beside it, which is the property that keeps it from becoming a second source of truth about
permission. Not restated here.

## 🔴 Presentation in a stored config (#1015)

This surface spreads a definition's stored `config` into the metadata document, so a `width`, `icon`
or `cssClass` written into the row reached the wire — which AC 2 forbids at any depth, _including
inside a definition's stored config_. Repaired in W7.20 by stripping every presentation key in
`toFieldMetadata`, so the rule lives once rather than five times, and asserted against a poisoned
stored row in `test/endpoint/admin/field-metadata-endpoints.test.ts` for all five surfaces — with a
control per surface, because a document that carries no config at all would otherwise report green.
