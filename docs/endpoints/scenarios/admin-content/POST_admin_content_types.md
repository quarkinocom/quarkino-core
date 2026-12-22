---
id: POST /admin/content-types/
auth: admin
feature: "—"
test: test/endpoint/admin/content-types.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "`key` and `kind` are decided here and never again — there is no DELETE and PATCH refuses both, so a create is permanent."
perf:
  notBenchable: "`key` is unique instance-wide, so a load test either measures 409s or measures body generation"
---

# POST /admin/content-types/ — scenarios

- **Auth:** admin · **Permission:** `content_types.create`
- **Test:** `test/endpoint/admin/content-types.test.ts`

## The key grammar (#1144)

`key` takes `TYPE_KEY_PATTERN` (`src/models/content/type-key.ts`): a lowercase letter, then lowercase
letters, digits, `-` and `_`. It took `-` only until #1144. Every seed had written `_`, and the public
list refused those keys once W7.21 gave it this route's pattern. One constant now serves the write and
`/content/{typeKey}`, so they cannot drift again.

## The most permanent write in the CMS

There is **no** `DELETE /admin/content-types/{id}`, and `updateContentTypeBodySchema` accepts neither
`key` nor `kind` under `additionalProperties: false`. So a content type, once created, keeps its key
and its kind for the life of the instance. `isActive: false` is the only retirement available.

That is a deliberate and correct design — public routes resolve entries by their type's key, so a
rename would break every URL, and a delete would orphan every entry — and it makes the create the
single moment at which either can be got wrong. T30.30 AC4 asks for the rename and delete paths to be
refused or cascaded; the answer is that **neither path exists**, which is stronger than a refusal.
S8 asserts it rather than leaving it as a reading of the schema, because "the property is absent from
a schema" is exactly the kind of guarantee an later edit removes without noticing.

## The key patterns of the two neighbouring resources now agree on `_`

A content **type** key is `TYPE_KEY_PATTERN`, `^[a-z][a-z0-9_-]*$`: hyphens **and** underscores are
accepted (#1144). A content **field** key is `^[a-z][a-z0-9_]*$`, underscores only. So the two
grammars are no longer disjoint: `case_program` is a valid type key, and `case-program` is valid for a
type and not for a field.

The difference that remains is deliberate: a type key appears in public URLs, where a hyphen is the
convention, and a field key is a JSON object key addressed as `data.headline`, where a hyphen would
need quoting. Neither error message says so — both are `"Has an invalid format."` — which is why S4
names the property in `details.fields`. Capitals, dots, slashes and spaces are still refused for both.

## Config is validated in two passes, and only the second one needs a database

`normalizeContentTypeConfig` checks the shape; `assertRelationConfigRefs` then checks that every
reference names something real — `inheritsFrom.fieldKey` and `breadcrumbParentField` must be
REFERENCE fields **of this type**, `reverseRelations[]` must name a real type and a REFERENCE field on
it, `specFormKey` an active form, `case.formSlug` a published one.

Both run on `PATCH`, and **neither runs on `POST`**: `createContentTypeDef` writes `key`, `name`,
`kind`, `description`, `isRoutable` and `searchable` and does not accept `config` at all
(`createContentTypeBodySchema` has no `config` property). A type is therefore always born with an
empty config and acquires one through `PATCH`, which is where the reference checks live. Worth stating
because the asymmetry looks like an omission and is not: at create time the type has no fields yet, so
there is nothing for `inheritsFrom` to point at.

## Lenses

- **operator** — claimed there is no way back from a wrong `key`. Correct, and it is the design;
  `isActive: false` is the retirement. Recorded, not filed.
- **super-admin** — claimed a type is instance-wide. Confirmed: `ContentType` carries no organisation
  column and is not in `scoped-tables.ts`. One catalogue per instance.
- **ui / ux** — claimed the panel needs the created type back with its (empty) field list to navigate
  straight into the builder. Served; S1 asserts `fields: []`.
- **customer** — dismissed. No user object in the response.

| #   | Given / When                                                                        | Then                                                                                           | Class              |
| --- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a minimal COLLECTION                                                                | 201; the row exists with `isActive: true`, `isRoutable: false`, `fields: []`                   | happy + round-trip |
| S2  | a SINGLETON with `isRoutable` and `searchable` set — a different shape              | 201; both flags persisted, not silently defaulted                                              | happy + round-trip |
| S3  | a `key` another type already holds                                                  | 409 `CONFLICT`; still exactly one row with that key, and it is the original                    | conflict           |
| S4  | a bad `key` pattern (capitals, a dot, a space); a missing `name`; an unknown `kind` | 400 `REQUEST_VALIDATION` each, `details.fields` naming the property                            | validation         |
| S5  | an unknown property in the body                                                     | 400 naming it — the schema is `additionalProperties: false`                                    | validation         |
| S6  | 🔴 `config` sent at create time                                                     | 400 naming `config` — it is not a create-time property, and the type is born with an empty one | validation         |
| S7  | no cookie; then a garbage token                                                     | 401 both times; no row created                                                                 | unauth             |
| S8  | 🔴 the created type, then `PATCH { key }` and `PATCH { kind }`                      | 400 naming `key`, then `kind`; the row keeps both — the create is permanent                    | round-trip         |
| S9  | an admin holding `media:manage` instead of `content:manage`                         | 403; no row created                                                                            | forbidden          |

**Not applicable:** `notfound` (nothing addressed by id), `list`, `ownership` (no owner column),
`feature-gate` (unflagged), `locale` (the authored `name` is echoed), `pii` (no user object),
`ratelimit` (admin default only).
