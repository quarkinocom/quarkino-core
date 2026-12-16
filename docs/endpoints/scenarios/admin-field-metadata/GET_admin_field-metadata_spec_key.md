---
id: GET /admin/field-metadata/spec/{key}
auth: admin
feature: "—"
permission: specs.view
test: test/endpoint/admin/field-metadata-endpoints.test.ts
dependsOn:
  - "POST /admin/spec-forms/"
  - "POST /admin/spec-forms/{id}/groups"
  - "POST /admin/spec-forms/{id}/groups/{groupId}/keys"
settings: []
i18n: per-locale
notes: "Forms and spec forms are different resources with different capabilities — a form administrator is refused here, which `asAdmin` cannot show because one system role holds both. Since W7.20 a machine key is unique per form (#913), so this flat list can no longer carry two fields under one key."
---

# GET /admin/field-metadata/spec/{key} — scenarios

- **Auth:** admin, `specs.view` · **Test:** `test/endpoint/admin/field-metadata-endpoints.test.ts`

## Scenarios

| #   | class     | actor          | expectation                                    |
| --- | --------- | -------------- | ---------------------------------------------- |
| S1  | happy     | `specs:manage` | 200; the same field signature as every surface |
| S2  | notfound  | `specs:manage` | 404 — a key that is not a spec form            |
| S3  | forbidden | `forms:manage` | 403                                            |
| S4  | unauth    | guest          | 401                                            |

The 5x5 matrix, the 403-before-404 ordering and the one-signature assertion cover this route and are
asserted once in `GET_admin_field-metadata_content_key.md`.

S3 is the sharpest cell in the matrix and the one most likely to be got wrong: a form and a spec form
are neighbouring ideas, they are separate resources with separate capabilities, and the system role
`editor` holds both — so an `asAdmin`-derived actor can never witness this refusal. It needs a minted
role holding `forms:manage` alone.

`findAssembledFormByKey(key, true)` takes the active form only, so S1's fixture creates the form, a
group and one key through the API rather than seeding rows.

## 🔴 The flat list is why the spec key's scope moved (#913)

This document has no group on its fields — `buildSpecFieldMetadata` flattens
`assembled.groups.flatMap(...)` and the spec group is not carried onto the field. A form holding two
keys called `ram` in two different groups therefore answered with **two fields under one `key`**,
differing only by their label, in the list an admin form renderer is built from.

The public spec sheet and the compare matrix nest their cells under the group, so both are still
tellable apart there, and the entry's admin spec write is keyed by the key's **id**. It is this
surface, and only this one, where the two became one name.

§6.10 took option A — `SpecKey` is `@@unique([formId, key])` since W7.20 — rather than qualifying the
key here as `group.key`, which would have changed the shape of a document every panel already reads.
The collision is now unconstructible: `POST .../groups/{other}/keys` answers 409, and the scenario
that used to assert the 201 asserts the refusal plus the flat document's key uniqueness.

Presentation stripping (#1015) reaches this surface too, though it never leaked: `readSpecKeyConfig`
is a whitelist and had been dropping the keys as a side effect of taking only what it knew. Asserted
here now rather than assumed, with `maxLength` as its control — the whitelist takes that one and not
`minLength`.
