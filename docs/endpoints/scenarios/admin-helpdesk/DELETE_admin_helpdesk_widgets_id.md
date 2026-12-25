---
id: DELETE /admin/helpdesk/widgets/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/widget-revoke.test.ts
dependsOn:
  - GET /admin/helpdesk/widgets/{id}
settings: []
i18n: n/a
notes: "Revokes a chat widget for good; the row and its visitors stay; idempotent; audited once."
---

# DELETE /admin/helpdesk/widgets/{id} — scenarios

- **Auth:** admin; `helpdesk_settings.destroy` (`helpdesk:configure`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/widget-revoke.test.ts`

Answers 200 `{ widget }` with `state: revoked` (#183 D2). Nothing is deleted: the widget is stamped `revokedAt` and switched off, its key is never answered again, and its visitors and their conversations stay. Audited `helpdesk.widget.revoked` with the key, once.

## The lenses

- **Super-admin.** 🔒 Another organisation's widget is 404 and stays live (S3).
- **UX.** Asked twice it answers the same revoked widget, so a retried click is harmless (S2).
- **Customer, operator, UI.** Dismissed.

| #   | Given / When                                    | Then                                                                    | Class      |
| --- | ----------------------------------------------- | ----------------------------------------------------------------------- | ---------- |
| S1  | an active widget with a visitor                 | 200 revoked; the row and the visitor kept; its key now unknown; audited | round-trip |
| S2  | revoked again                                   | 200, the same `revokedAt`; one audit entry                              | conflict   |
| S3  | 🔒 another organisation's widget; a missing one | 404 `helpdesk.widget_not_found`; theirs still live                      | notfound   |
| S4  | no session                                      | 401 `UNAUTHORIZED`                                                      | unauth     |
| S5  | `helpdesk:work` alone                           | 403 `FORBIDDEN`; the widget still live                                  | forbidden  |

**Not applicable.** `happy` beyond S1: there is one way to revoke. `validation`: no body. `ownership`: S3. `pii`, `list`, `locale`, `feature-gate`, `ratelimit`: none.
