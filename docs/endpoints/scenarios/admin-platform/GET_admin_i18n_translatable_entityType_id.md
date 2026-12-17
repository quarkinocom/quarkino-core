---
id: GET /admin/i18n/translatable/{entityType}/{id}
auth: admin
feature: n/a
test: test/endpoint/admin/i18n-workbench.test.ts
dependsOn: []
settings: []
i18n: this endpoint IS the i18n surface — source text plus per-locale values
notes: "The scenario writes the translation row DIRECTLY, so a pass is the endpoint reading the table rather than echoing an earlier write of its own."
---

# GET /admin/i18n/translatable/{entityType}/{id} — a record's translatable fields

- **Auth:** admin (the entityType's own capability) · **Feature:** none
- **Test:** `test/endpoint/admin/i18n-workbench.test.ts`

## Already covered elsewhere

`test/integration/admin-i18n-ux.test.ts` (M28 T28.9) proves each field with its source, per-locale
values and enabled locales; the 404 on an unregistered `entityType`; the per-entityType capability
enforced with a wrong-capability admin getting 403; and that any registered model works with no new
endpoint. Referenced.

## The direction the fixture is written from

S1 creates the `Translation` row with Prisma rather than through the write endpoint. That is the
whole difference from the M28 scenario, which writes through the API and reads back through the API:
that pair passes for a mapper that stored nothing and served the submitted values from memory.

Writing the row from outside makes the read the only thing under test.

## Scenarios

| #   | Class    | Expect                                                            |
| --- | -------- | ----------------------------------------------------------------- |
| S1  | happy    | 200 — source text and the per-locale value, read from the row     |
| S2  | notfound | 404 — an entityType the registry does not declare                 |
| S3  | unauth   | 401 — no cookie                                                   |
| S4  | happy    | 200 — an entry answers its translation group and no field (#1328) |
| S5  | notfound | 404 — an entry that does not exist                                |

## A row behind its own capability (F-045)

The type's capability is not always the row's. A setting in a developer-only group (`instance`,
`locales`) is behind that group's capability, which `settings:manage` alone does not give, so its
label and option labels are **404** `translation.entity_not_found` here to an operator without it,
as `GET /admin/settings/{key}` is. A translatable says so with the surface's optional `allows`.
