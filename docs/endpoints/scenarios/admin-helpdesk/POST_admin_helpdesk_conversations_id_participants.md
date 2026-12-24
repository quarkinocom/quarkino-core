---
id: POST /admin/helpdesk/conversations/{id}/participants
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-participants.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "Follow: the caller's participant row. Idempotent. Never grants visibility."
---

# POST /admin/helpdesk/conversations/{id}/participants — scenarios

- **Auth:** admin; `helpdesk_conversations.edit` (`helpdesk:work`), within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-participants.test.ts`

→ `{ participants: [{ user, role, createdAt }] }` (#182 C5b, D-011 §4.6). An existing mention or collaborator row is kept as it is.

A participant row never widens what the caller may see: once the conversation leaves their team it is a 404 to them, followed or not (S3).

| #   | Given / When                                  | Then                                                     | Class      |
| --- | --------------------------------------------- | -------------------------------------------------------- | ---------- |
| S1  | follow; follow again                          | 200; the caller listed by name; one row; one audit entry | round-trip |
| S2  | unfollow afterwards                           | the row gone                                             | happy      |
| S3  | followed, then moved out of the caller's team | 404 on the read and on unfollow                          | ownership  |
| S4  | another organisation's                        | 404; no row                                              | notfound   |
| S5  | oversee alone                                 | 403                                                      | forbidden  |
| S6  | no session                                    | 401 `UNAUTHORIZED`                                       | unauth     |

**Not applicable.** `validation`: no body. `conflict`: idempotent. `pii`: names only. `list`: a handful of rows on one record, exempted in `list-pagination-contract`. `locale`, `ratelimit`: none.
