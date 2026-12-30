---
id: GET /admin/helpdesk/departments
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/teams-list.test.ts
dependsOn:
  - POST /admin/helpdesk/conversations/{id}/assign
settings: []
i18n: n/a
notes: "The teams a conversation may be moved to, for whoever may assign or transfer."
---

# GET /admin/helpdesk/departments — scenarios

- **Auth:** admin; `helpdesk_conversations.list`, and `helpdesk:work` (refused in the service, so an overseer is 403), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/teams-list.test.ts`

→ `{ departments: [{ id, name }] }`, `name` by locale as on `GET /admin/helpdesk/me`. The first choice of the desk's transfer and assignment dialogs, before `GET /admin/helpdesk/operators?departmentId=` says who is on it. An agent has no `departments.list`, and `GET /admin/helpdesk/me` lists only the teams they are on.

It offers what the action takes: an active team of the acting organisation. S2 sends the assignment to one listed and to two left out.

| #   | Given / When                                                                  | Then                                                         | Class      |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------- |
| S1  | an agent; two active teams, one closed, one of another organisation           | 200; the two, by the organisation's order, nothing but names | happy      |
| S2  | 🔴 a conversation assigned to one listed; to the closed one; to a foreign one | 200; 422; 422                                                | round-trip |
| S3  | an organisation with no team                                                  | 200; an empty list                                           | list       |
| S4  | no session                                                                    | 401 `UNAUTHORIZED`                                           | unauth     |
| S5  | `helpdesk:oversee` or `departments:manage` alone                              | 403 `FORBIDDEN`                                              | forbidden  |

**Not applicable.** `validation` and `notfound`: it takes nothing. `conflict`: a read. `pii`: teams, no person. `locale`: every name is given. `ratelimit`: the general admin limit.
