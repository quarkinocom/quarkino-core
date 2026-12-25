---
id: POST /admin/helpdesk/conversations/{id}/end
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-end.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings:
  - helpdesk_chat_reopen_minutes
i18n: n/a
notes: "Ends the live chat session (`agent`); the conversation stays open for the reopen window."
---

# POST /admin/helpdesk/conversations/{id}/end — scenarios

- **Auth:** admin, `helpdesk_conversations.process` (`helpdesk:work`); somebody else's chat also needs `helpdesk_assignments.edit` (`helpdesk:assign`), decided under the conversation's lock
- **Test:** `test/endpoint/admin/helpdesk/conversation-end.test.ts`; the visitor's end, the idle sweep and a reopen in `test/integration/helpdesk-chat-lifecycle.test.ts`

No body → the conversation as read (#183 D6, `livechat-technical.md` §4.5). The conversation's row is locked, then its live session; `nextChatState` ends it with `endedBy: agent`, `missed` (no public agent message in the session's own range of the thread) and `lastSeq` (its closing event). The thread takes a PUBLIC SYSTEM event `{ type: "chat_ended", by, missed }`: the visitor's "chat ended" and the widget's cue for the rating prompt. Audited as `helpdesk.chat.ended`.

## Why the conversation stays open

A visitor who writes again within `helpdesk_chat_reopen_minutes` continues the same thread in a new session, and the agent may still convert the chat to a ticket; C3's append refuses a closed conversation and C4 never reopens one. The idle sweep closes a ticketless conversation once its window has passed.

| #   | Given / When                                                | Then                                                                 | Class      |
| --- | ----------------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| S1  | its agent ends it                                           | 200; ENDED `agent`, missed, `lastSeq`; a public event; audited; open | round-trip |
| S2  | a lead with assign: somebody else's; a queued one           | 200; ended                                                           | happy      |
| S3  | somebody else's without assign                              | 409 `helpdesk.not_assigned_to_you`; nothing ends                     | conflict   |
| S4  | a second end; a conversation with no chat                   | 409 `helpdesk.chat_not_live`                                         | conflict   |
| S5  | oversee alone; `oversee@all_orgs` on another organisation's | 403; 403 `cross_organization_write`, nothing ends                    | forbidden  |
| S6  | another team's, another organisation's, a missing one       | 404                                                                  | notfound   |
| S7  | no session                                                  | 401 `UNAUTHORIZED`                                                   | unauth     |

**Not applicable.** `validation`: no body. `pii`, `locale`, `list`, `ratelimit`: none. The race with a conversion is the conversion's S4.
