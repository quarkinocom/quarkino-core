---
id: GET /admin/helpdesk/widgets/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/widget-get.test.ts
dependsOn:
  - GET /admin/helpdesk/widgets
settings: []
i18n: n/a
notes: "One of the organisation's chat widgets, revoked ones included; never its secret."
---

# GET /admin/helpdesk/widgets/{id} — scenarios

- **Auth:** admin; `helpdesk_settings.view` (`helpdesk:configure`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/widget-get.test.ts`

Answers `{ widget }`, the shape of the list's rows (#183 D2).

## The lenses

- **Super-admin.** 🔒 Another organisation's widget is the same 404 as a missing one, body for body (S3).
- **UI.** A revoked widget is read with `state: revoked`, so the screen shows it read-only (S2).
- **Customer, operator, UX.** Dismissed.

| #   | Given / When                                    | Then                                                  | Class      |
| --- | ----------------------------------------------- | ----------------------------------------------------- | ---------- |
| S1  | a widget with sites and a secret                | 200 as stored; `hasJwtSecret: true`; no sealed secret | happy      |
| S2  | a revoked widget                                | 200 `state: revoked`                                  | happy      |
| S3  | 🔒 another organisation's widget; a missing one | 404 `helpdesk.widget_not_found`, the same body        | notfound   |
| S4  | an id over 64 characters                        | 400 `REQUEST_VALIDATION`                              | validation |
| S5  | no session                                      | 401 `UNAUTHORIZED`                                    | unauth     |
| S6  | `helpdesk:work` alone                           | 403 `FORBIDDEN`                                       | forbidden  |

**Not applicable.** `round-trip`, `conflict`: a read. `ownership`: S3. `list`: one row. `pii`: no person; the secret's absence is S1. `locale`, `feature-gate`, `ratelimit`: none of its own.
