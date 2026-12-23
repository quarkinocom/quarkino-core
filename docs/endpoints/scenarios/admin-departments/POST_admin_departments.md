---
id: POST /admin/departments/
auth: admin
feature: "—"
permission: departments.create
test: test/endpoint/admin/departments.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "A key is lower snake case and unique in the organisation, not in the instance; 409 department.key_taken otherwise."
---

# POST /admin/departments/ — scenarios

- **Auth:** admin, `departments.create` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## The key

A department's `key` is what a module stores and what a routing rule names, so it is stable, lower snake case (`^[a-z][a-z0-9_]{0,63}$`, also a database CHECK) and unique **within the organisation**: `sales` may exist once in every organisation. A taken key is a 409 naming it, never a 500 from the unique index. The `name` and `description` are locale maps.

## The lenses

- **Operator.** Audited as `department.create` in the organisation the team belongs to.
- **Super-admin.** The organisation comes from the acting context, never from the body: there is no field to aim it elsewhere.
- **UI, UX, customer.** Dismissed: one form, one call, no person in it.

| #   | Given / When                                                              | Then                                                                                                                     | Class      |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | a key, a name in two languages and a sortOrder                            | 201; the row stored in the acting organisation with those values and no description; one `department.create` audit entry | round-trip |
| S2  | the key `sales`, already held by another organisation, with a description | 201; two rows keyed `sales` in the instance                                                                              | happy      |
| S3  | a key this organisation already has                                       | 409 `CONFLICT`, key `department.key_taken`; still one row                                                                | conflict   |
| S4  | a key with a capital and a space; a name with no language                 | 400 `REQUEST_VALIDATION` naming `key`; 400; nothing written                                                              | validation |
| S5  | no session                                                                | 401 `UNAUTHORIZED`                                                                                                       | unauth     |
| S6  | an operator without `departments:manage`                                  | 403 `FORBIDDEN`, and no table changed                                                                                    | forbidden  |
| S7  | a customer's session                                                      | 403                                                                                                                      | forbidden  |

**Not applicable.** `notfound`: no id. `list`: a write. `ownership`: the organisation is the actor's own (super-admin lens). `pii`: no person. `feature-gate`: none. `locale`: the name is stored as given in each language. `ratelimit`: the admin surface's general limit.
