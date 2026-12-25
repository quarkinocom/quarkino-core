---
id: DELETE /admin/helpdesk/canned-replies/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/canned-reply-delete.test.ts
dependsOn:
  - GET /admin/helpdesk/canned-replies
settings: []
i18n: n/a
notes: "Delete a canned reply the caller may edit; 204. A team's deletion and an owner's erasure take theirs."
---

# DELETE /admin/helpdesk/canned-replies/{id} — scenarios

- **Auth:** admin; as `PATCH`: seen (else 404) and editable (else 403), a shared one with `helpdesk_settings.destroy` (`helpdesk:configure`)
- **Test:** `test/endpoint/admin/helpdesk/canned-reply-delete.test.ts`

→ 204 (#182 C11). A message once sent from the reply keeps its words: it holds the filled text, not a reference. A shared reply's deletion is audited with its title.

| #   | Given / When                                        | Then                                                 | Class      |
| --- | --------------------------------------------------- | ---------------------------------------------------- | ---------- |
| S1  | an agent deletes their own                          | 204; gone; a second delete is 404; not audited       | round-trip |
| S2  | a configurer deletes a team's reply                 | 204; audited with its title and team                 | happy      |
| S3  | another operator's own; another organisation's      | 404; both kept                                       | notfound   |
| S4  | an agent and the organisation's reply               | 403; kept                                            | forbidden  |
| S5  | no session                                          | 401 `UNAUTHORIZED`                                   | unauth     |
| S6  | the team is deleted; the owner's account is deleted | the team's replies go with it; the personal ones too | round-trip |

**Not applicable.** `validation`: no body. `conflict`: a delete. `pii`, `locale`, `list`: none. `feature-gate`: the module's. `ratelimit`: the admin default.
