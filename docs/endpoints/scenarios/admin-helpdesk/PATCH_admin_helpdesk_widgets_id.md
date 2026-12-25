---
id: PATCH /admin/helpdesk/widgets/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/widget-patch.test.ts
dependsOn:
  - GET /admin/helpdesk/widgets/{id}
settings: []
i18n: n/a
notes: "Changes a chat widget; each field replaces what was there; a revoked widget is 409; audited with what changed."
---

# PATCH /admin/helpdesk/widgets/{id} — scenarios

- **Auth:** admin; `helpdesk_settings.edit` (`helpdesk:configure`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/widget-patch.test.ts`

Body: any of the create's fields, at least one → 200 `{ widget }` (#183 D2). `config`, `allowedOrigins` and `departmentIds` are replaced whole, held to the create's rules. `isActive: false` switches the widget off: its key is answered as an unknown widget and its visitors' connections end at the next recheck. Audited `helpdesk.widget.updated` with each changed field's `from` and `to` (the config only as `configChanged`); the same values again are not audited.

## The lenses

- **Super-admin.** 🔒 Another organisation's widget is 404 and keeps its values (S6).
- **Operator.** A revoked widget is final: 409, nothing written (S3).
- **UX.** Switching off is reversible; revoking is not (S2, S3).
- **Customer, UI.** Dismissed.

| #   | Given / When                                                        | Then                                                                                      | Class      |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------- |
| S1  | sites, config and offline mode replaced                             | 200; the config replaced, not merged; the row and the GET agree; audited with `from`/`to` | round-trip |
| S2  | off, then on; the same teams twice                                  | `inactive`, `active`; the repeat not audited                                              | happy      |
| S3  | a revoked widget                                                    | 409 `helpdesk.widget_revoked`; nothing written                                            | conflict   |
| S4  | 🔒 a lookalike site and an `http:` one; another organisation's team | 422 naming `allowedOrigins.1` and `departmentIds.0`; nothing written                      | validation |
| S5  | an empty body, the key, an unknown mode, a blank name               | 400 `REQUEST_VALIDATION`; 422 on `name`                                                   | validation |
| S6  | 🔒 another organisation's widget; a missing one                     | 404 `helpdesk.widget_not_found`; theirs unchanged                                         | notfound   |
| S7  | no session                                                          | 401 `UNAUTHORIZED`, no field details                                                      | unauth     |
| S8  | `helpdesk:work` alone                                               | 403 `FORBIDDEN`; nothing written                                                          | forbidden  |

**Not applicable.** `ownership`: S6. `pii`: no person. `list`: one row. `locale`: as the create. `feature-gate`: the module is the switch. `ratelimit`: none of its own. Two writes at once leave the last, each audited; there is no `If-Match`.
