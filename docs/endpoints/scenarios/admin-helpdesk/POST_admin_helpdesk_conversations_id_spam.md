---
id: POST /admin/helpdesk/conversations/{id}/spam
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-spam.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "helpdesk:moderate marks it spam, or takes the mark off; audited."
---

# POST /admin/helpdesk/conversations/{id}/spam — scenarios

- **Auth:** admin; `helpdesk_moderation.edit` (`helpdesk:moderate`), within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-spam.test.ts`

`{ isSpam = true }` → the conversation as read (#182 C5b). Setting what it already is writes nothing. Blocking a sender is not part of it: there is no block model yet.

| #   | Given / When                                             | Then                                      | Class      |
| --- | -------------------------------------------------------- | ----------------------------------------- | ---------- |
| S1  | mark; mark again                                         | 200; `isSpam`, version 1; one audit entry | round-trip |
| S2  | take the mark off                                        | 200; a second entry                       | happy      |
| S3  | work alone                                               | 403; unchanged                            | forbidden  |
| S4  | another team's, another organisation's                   | 404                                       | notfound   |
| S5  | `oversee@all_orgs` with moderate, another organisation's | 200; audited there                        | ownership  |
| S6  | `isSpam: "yes"`                                          | 400 on `isSpam`                           | validation |
| S7  | no session                                               | 401 `UNAUTHORIZED`                        | unauth     |

**Not applicable.** `conflict`: idempotent. `pii`, `locale`, `list`, `ratelimit`: none.
