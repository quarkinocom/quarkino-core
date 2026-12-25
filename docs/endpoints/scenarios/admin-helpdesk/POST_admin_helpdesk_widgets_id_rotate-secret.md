---
id: POST /admin/helpdesk/widgets/{id}/rotate-secret
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/widget-rotate-secret.test.ts
dependsOn:
  - GET /admin/helpdesk/widgets/{id}
settings: []
i18n: n/a
notes: "Makes a widget's JWT signing secret: answered once, sealed by the secret box, no grace for the previous one; fresh step-up."
---

# POST /admin/helpdesk/widgets/{id}/rotate-secret — scenarios

- **Auth:** admin; `helpdesk_settings.config` (`helpdesk:configure`) and a fresh step-up, in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/widget-rotate-secret.test.ts`

No body → 200 `{ widget, secret }` with `Cache-Control: no-store` (#183 D2, livechat-technical §2.2). `secret` is 256 random bits, base64url, for a host application to sign its users' HS256 tokens (`identityMode: jwt`). It is stored sealed by the secret box, since verifying needs it back, and answered here only: never by the list, the GET, an audit row or a log. The previous secret stops verifying at once; the design names no grace window. Audited `helpdesk.widget.secret_rotated` with `hadSecret`.

## The lenses

- **Super-admin.** 🔒 Another organisation's widget is 404 and gets no secret (S4). A stolen session cannot mint one without a fresh step-up (S5).
- **Operator.** Rotating again makes another; the host application must switch at once (S2).
- **Customer, UX, UI.** Dismissed.

| #   | Given / When                                    | Then                                                                                     | Class      |
| --- | ----------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔒 a widget without a secret, stepped up        | 200, `no-store`; the row sealed and opening to it; not in the GET, the list or the audit | round-trip |
| S2  | rotated again                                   | another secret; the row opens to the new one only; `hadSecret: true`                     | happy      |
| S3  | a revoked widget                                | 409 `helpdesk.widget_revoked`; no secret stored                                          | conflict   |
| S4  | 🔒 another organisation's widget; a missing one | 404 `helpdesk.widget_not_found`; theirs keeps none                                       | notfound   |
| S5  | 🔒 no fresh step-up                             | 403 `STEP_UP_REQUIRED`; no secret stored                                                 | forbidden  |
| S6  | no session                                      | 401 `UNAUTHORIZED`                                                                       | unauth     |
| S7  | `helpdesk:work` alone, stepped up               | 403 `FORBIDDEN`                                                                          | forbidden  |

**Not applicable.** `validation`: no body. `ownership`: S4. `pii`: no person; the secret's containment is S1. `list`, `locale`, `feature-gate`: none. `ratelimit`: behind a fresh step-up; none of its own.
