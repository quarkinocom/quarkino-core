---
id: GET /admin/helpdesk/departments/{id}/settings
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/department-settings-get.test.ts
dependsOn:
  - GET /admin/departments/{id}
settings: []
i18n: n/a
notes: "How a team's queue is routed, its live-chat settings, and which strategies this instance composes."
---

# GET /admin/helpdesk/departments/{id}/settings — scenarios

- **Auth:** admin; `helpdesk_settings.view` (`helpdesk:configure`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/department-settings-get.test.ts`

→ `{ settings: { departmentId, routingStrategy, officeHours, maxQueueLength, maxConcurrentChats, updatedAt }, strategies: string[] }` (#182 C8, D-011 §5.5; the chat fields #183 D5, each null until set: always open, no queue limit, 3 chats per operator). `strategies` is every routing strategy this instance composes: `manual`, `round_robin`, `least_loaded`, and any a module adds through `helpdeskRoutingStrategies`; the panel's picker offers exactly these. A team never set is `manual` with `updatedAt: null`, and reading creates no row.

## The lenses

- **Operator.** An inactive team keeps its settings, so reactivating it routes as before.
- **Super-admin.** 🔒 Another organisation's team is the same 404 as a missing one (S3).
- **Customer, UX, UI.** Dismissed.

| #   | Given / When                                  | Then                                                             | Class      |
| --- | --------------------------------------------- | ---------------------------------------------------------------- | ---------- |
| S1  | a team never set                              | 200; `manual`, chat fields and `updatedAt` null; nothing written | happy      |
| S2  | a team set; an inactive one                   | its strategy; the inactive team's kept                           | happy      |
| S3  | 🔒 another organisation's team; a missing one | 404 `department.not_found`, the same                             | notfound   |
| S4  | an id over 64 characters                      | 400 `REQUEST_VALIDATION`                                         | validation |
| S5  | no session                                    | 401 `UNAUTHORIZED`                                               | unauth     |
| S6  | an agent with `helpdesk:work` only            | 403 `FORBIDDEN`                                                  | forbidden  |

**Not applicable.** `round-trip`: a read; the PUT reads its write back here. `ownership`: S3. `pii`: no person. `list`: one object. `conflict`, `locale`, `feature-gate`, `ratelimit`: none.
