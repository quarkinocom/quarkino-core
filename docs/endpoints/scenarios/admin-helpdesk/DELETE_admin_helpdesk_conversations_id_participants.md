---
id: DELETE /admin/helpdesk/conversations/{id}/participants
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-participants.test.ts
dependsOn:
  - POST /admin/helpdesk/conversations/{id}/participants
settings: []
i18n: n/a
notes: "Unfollow: idempotent."
---

# DELETE /admin/helpdesk/conversations/{id}/participants — scenarios

- **Auth:** admin; `helpdesk_conversations.edit` (`helpdesk:work`), within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-participants.test.ts`

→ `{ participants }` (#182 C5b). Removes the caller's own row, whatever its role; a second unfollow changes nothing and is not audited.

| #   | Given / When                                  | Then                                           | Class      |
| --- | --------------------------------------------- | ---------------------------------------------- | ---------- |
| S1  | followed, then unfollow                       | 200; empty; `helpdesk.conversation.unfollowed` | round-trip |
| S2  | unfollow again                                | 200; no second entry                           | happy      |
| S3  | followed, then moved out of the caller's team | 404                                            | ownership  |
| S4  | another organisation's                        | 404                                            | notfound   |
| S5  | oversee alone                                 | 403                                            | forbidden  |
| S6  | no session                                    | 401 `UNAUTHORIZED`                             | unauth     |

**Not applicable.** As the follow; the scenarios share its test file.
