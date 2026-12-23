---
id: POST /admin/departments/{id}/members
auth: admin
feature: "—"
permission: departments.edit
test: test/endpoint/admin/departments.test.ts
dependsOn:
  - GET /admin/departments/{id}/members
settings: []
i18n: n/a
notes: "Only a person whose membership of the organisation is ACTIVE and unexpired may be added: 422 on userId otherwise."
---

# POST /admin/departments/{id}/members — scenarios

- **Auth:** admin, `departments.edit` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## Who may be put on a team

A team is part of an organisation, so its members are that organisation's members, in force when added. A person with no membership of it, or a suspended or expired one, is refused on `userId` (422 `department.member_not_in_organization`), and the two refusals have one key, so the answer does not say whether the person exists elsewhere. Twice is a 409.

## The lenses

- **Operator.** Audited as `department.member_add`.
- **Super-admin.** 🔒 S4, and S2's outsider is a member of another organisation.
- **UI, UX, customer.** Dismissed.

| #   | Given / When                                              | Then                                                                                     | Class      |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| S1  | an active member of the organisation, as lead             | 201; the row stored with `isLead: true`; `departmentsOf` names the team; one audit entry | round-trip |
| S2  | a member of another organisation only; a suspended member | 422 `VALIDATION_FAILED` on `userId` both; nothing written                                | validation |
| S3  | the same person twice                                     | 201, then 409 `CONFLICT` `department.already_a_member`; one row                          | conflict   |
| S4  | 🔒 another organisation's team                            | 404; nothing written                                                                     | notfound   |
| S5  | no body; no session; an operator without the grant        | 400 naming `userId`; 401; 403                                                            | unauth     |

**Not applicable.** `list`: a write. `ownership`: S4. `pii`: the response's member carries email and name only. `feature-gate`: none. `locale`: none. `ratelimit`: general. `happy` has one input beyond S1's lead: the body has two fields.
