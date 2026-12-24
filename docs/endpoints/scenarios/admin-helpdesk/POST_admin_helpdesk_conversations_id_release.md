---
id: POST /admin/helpdesk/conversations/{id}/release
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-release.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "Back to the team's queue: one's own; another's with helpdesk:assign."
---

# POST /admin/helpdesk/conversations/{id}/release — scenarios

- **Auth:** admin; `helpdesk_conversations.process` (`helpdesk:work`), within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-release.test.ts`

→ `{ conversation, ticket, session }`, as the read (#182 C5b). Through the assignment service: `release` of one's own; `unassign` of another's when the caller has `helpdesk:assign`. The move is an internal assignment event and a `helpdesk.conversation.released` entry.

| #   | Given / When                               | Then                                         | Class      |
| --- | ------------------------------------------ | -------------------------------------------- | ---------- |
| S1  | the owner                                  | 200; unowned, in its team; an event; audited | round-trip |
| S2  | a colleague without assign; an unowned one | 409 `helpdesk.not_assigned_to_you`           | conflict   |
| S3  | a lead with assign                         | 200; the event says `unassign`               | ownership  |
| S4  | another team's, another organisation's     | 404                                          | notfound   |
| S5  | oversee alone                              | 403                                          | forbidden  |
| S6  | no session                                 | 401 `UNAUTHORIZED`                           | unauth     |

**Not applicable.** `validation`: no body. `pii`, `locale`, `list`, `ratelimit`: as the read; none of its own.
