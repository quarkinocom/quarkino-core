---
id: PUT /admin/helpdesk/departments/{id}/settings
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/department-settings-put.test.ts
dependsOn:
  - GET /admin/helpdesk/departments/{id}/settings
settings: []
i18n: n/a
notes: "Sets a team's routing strategy; audited on change; a non-manual strategy routes the team's queue."
---

# PUT /admin/helpdesk/departments/{id}/settings — scenarios

- **Auth:** admin; `helpdesk_settings.edit` (`helpdesk:configure`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/department-settings-put.test.ts`

Body `{ routingStrategy }` → as the GET (#182 C8, D-011 §5.5). The first write creates the row. A change, or the first write, is audited `helpdesk.department_settings.updated` with `{ routingStrategy: { from, to } }`; writing the strategy it already has is not.

## What it sets off

A change to a strategy other than `manual` asks routing to hand out the team's queue at once (`helpdesk.route`), rather than at the next 30 s sweep. Back to `manual` routes nothing, and leaves what is already assigned where it is.

## The lenses

- **Operator.** A strategy is a key, not a closed list: a module can add one, and a key no composed strategy holds is 422 on `routingStrategy` (S3).
- **Super-admin.** 🔒 Another organisation's team is 404 and keeps its settings (S5). `departments:manage` alone does not configure the helpdesk (S7).
- **Customer, UX, UI.** Dismissed.

| #   | Given / When                                   | Then                                                             | Class      |
| --- | ---------------------------------------------- | ---------------------------------------------------------------- | ---------- |
| S1  | the first write, `round_robin`                 | 200; the row created; the GET reads it; audited; the team routed | round-trip |
| S2  | back to `manual`; the same strategy again      | nothing routed; not audited again                                | happy      |
| S3  | a strategy this instance does not compose      | 422 `helpdesk.routing_strategy_unknown` on `routingStrategy`     | validation |
| S4  | no strategy; a malformed one; an unknown field | 400 `REQUEST_VALIDATION`                                         | validation |
| S5  | 🔒 another organisation's team; a missing one  | 404 `department.not_found`; nothing written                      | notfound   |
| S6  | no session                                     | 401 `UNAUTHORIZED`                                               | unauth     |
| S7  | `departments:manage` alone                     | 403 `FORBIDDEN`                                                  | forbidden  |

**Not applicable.** `ownership`: S5. `conflict`: two writes at once leave the last, each audited. `pii`: no person. `list`, `locale`, `feature-gate`, `ratelimit`: none of its own.
