---
id: POST /admin/helpdesk/conversations/{id}/transfer
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-transfer.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
  - PUT /admin/helpdesk/me/status
  - POST /admin/helpdesk/me/heartbeat
settings: []
i18n: n/a
notes: "To an agent who can take a chat now, or to a team with somebody who can; through the assignment service."
---

# POST /admin/helpdesk/conversations/{id}/transfer — scenarios

- **Auth:** admin; the handler asks `helpdesk_assignments.edit` (`helpdesk:assign`), or `helpdesk_conversations.process` (`helpdesk:work`) to hand over the chat one serves (`x-authorization: target`)
- **Test:** `test/endpoint/admin/helpdesk/conversation-transfer.test.ts`

`{ toAgentId?, toDepartmentId?, note }` → `{ transfer: { conversationId, to, assigneeId, departmentId, sessionState, changed } }` (#183 D6, `livechat-technical.md` §4.6). Not the conversation's detail: an agent who sends a chat to a team they are not on can no longer see it.

## How it decides

1. **Availability first** (Redis, so outside the transaction): an agent target must be ONLINE, present, able to work it in the team it ends up with, and under their chat limit: their own `maxConcurrentChats`, else that of the team the chat goes to (`toDepartmentId`, else the conversation's), else 3, the one routing and a claim count (`chatRoomsOf`); a team target must have somebody other than the caller who is. Else 422 `helpdesk.transfer_target_unavailable` on the field. A lead who means to go past the limit assigns (`POST …/assign`), which does not count it.
2. **Under the conversation's lock:** a live session (409 `helpdesk.chat_not_live`), the caller serving it unless they hold assign (409 `helpdesk.not_assigned_to_you`), a state the machine can move (an offered chat: 409 `helpdesk.chat_transfer_refused`).
3. **C5b's `assign`** in the same transaction moves owner and team (share lock on the team, `assignee_not_eligible`, the internal event with the note), then the session moves: to an agent it stays (or becomes) ACTIVE with them; to a team it is QUEUED there, unowned, and routed. The visitor sees a PUBLIC `chat_transferred` event (the team's id and name; never the agent's identity). Audited `helpdesk.conversation.assigned` and `helpdesk.conversation.transferred`, neither with the note.

| #   | Given / When                                                                   | Then                                                                   | Class      |
| --- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ---------- |
| S1  | its agent, to an available teammate                                            | 200; ACTIVE with them; events; both audits, no note                    | round-trip |
| S2  | to a team                                                                      | 200; QUEUED there, unowned; routed (not back to the giver); team named | round-trip |
| S3  | a lead moves a queued chat to an agent on another team                         | 200; ACTIVE, `acceptedAt` stamped                                      | happy      |
| S4  | target with no profile, no heartbeat, at their limit, off the team; empty team | 422 `transfer_target_unavailable`; nothing moves                       | validation |
| S5  | an inactive team                                                               | 422                                                                    | validation |
| S6  | not theirs without assign; nothing live; an offered chat                       | 409 `not_assigned_to_you`; `chat_not_live`; `chat_transfer_refused`    | conflict   |
| S7  | its agent sends two transfers at once (rendezvous on the row lock)             | one 200, one 409 `not_assigned_to_you`; one move, one public event     | conflict   |
| S8  | oversee alone; `oversee@all_orgs` with assign on another organisation's        | 403; 403 `cross_organization_write`                                    | forbidden  |
| S9  | another team's, another organisation's, a missing one                          | 404                                                                    | notfound   |
| S10 | no target; no note                                                             | 400 `REQUEST_VALIDATION`                                               | validation |
| S11 | no session                                                                     | 401 `UNAUTHORIZED`                                                     | unauth     |
| S12 | none of their own, the team's 2: serving 1, then 2; then the lead assigns      | 200; then 422 `transfer_target_unavailable`; the assign 200            | validation |
| S13 | no limit anywhere: serving 2, then 3                                           | 200; then 422: the default 3                                           | validation |
| S14 | their own 3 above the team's 1, serving 1                                      | 200: their own wins                                                    | happy      |
| S15 | to an agent in another team, the two teams' limits 1 and 2, both ways          | the destination's limit counts: 200 into room, 422 into full           | happy      |

**Not applicable.** `pii`, `locale`, `list`, `ratelimit`: none.
