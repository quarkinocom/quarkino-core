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

→ `{ conversation, ticket, related, session, requester, moved }`: as the read, with `moved: null` (#182 C5b). One's own in a team one is not on (they left it, or unrouted ones are for leads) leaves the caller's sight when given back: the answer is then every part null and `moved: { conversationId, assigneeId, departmentId, department: { id, name } }`, never a 404 (#333). Through the assignment service: `release` of one's own; `unassign` of another's when the caller has `helpdesk:assign`. The move is an internal assignment event and a `helpdesk.conversation.released` entry.

| #   | Given / When                               | Then                                          | Class      |
| --- | ------------------------------------------ | --------------------------------------------- | ---------- |
| S1  | the owner                                  | 200; unowned, in its team; an event; audited  | round-trip |
| S2  | a colleague without assign; an unowned one | 409 `helpdesk.not_assigned_to_you`            | conflict   |
| S3  | a lead with assign                         | 200; the event says `unassign`                | ownership  |
| S4  | another team's, another organisation's     | 404                                           | notfound   |
| S5  | oversee alone                              | 403                                           | forbidden  |
| S6  | no session                                 | 401 `UNAUTHORIZED`                            | unauth     |
| S7  | the owner, no longer on its team           | 200; every part null, `moved` set; again: 404 | ownership  |

**Not applicable.** `validation`: no body. `pii`, `locale`, `list`, `ratelimit`: as the read; none of its own.
