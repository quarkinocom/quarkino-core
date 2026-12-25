---
id: POST /helpdesk/widgets/{key}/conversations/{id}/end
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}
settings:
  - helpdesk_chat_reopen_minutes
i18n: n/a
notes: "The visitor ends the chat through D6's end; the conversation stays open for the reopen window."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/end — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

The visitor's end is D6's `endChatByRequester` (`lifecycle/end.service.ts`), the one writer of a chat's end: under the conversation's lock, then its live session's, the thread takes a PUBLIC SYSTEM event `{ type: "chat_ended", by: "requester", missed }` (the visitor's "this chat has ended" and the rating prompt's cue), the session ends with `endedBy: requester`, `missed` (no public agent message in its own range) and `lastSeq` (its closing event). The visitor's read place is raised to that event, so their own end leaves them nothing unread (the widget's thread lists text only, so an unread event could never be read there). After the commit the event is published and the desk told; a visitor's end is not audited (no operator acted).

The conversation stays open: a message within `helpdesk_chat_reopen_minutes` (default 60) continues it in a new session (`POST …/messages`), and D6's idle sweep closes it once that window has passed with no ticket. Before #183's reconcile the widget's end closed a ticketless conversation at once.

| #   | Given / When                                       | Then                                                                                    | Class      |
| --- | -------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------- |
| S1  | an open chat                                       | 200 ended, `isOpen: true`; one PUBLIC `chat_ended` event; `missed` when nobody answered | happy      |
| S2  | already ended                                      | 200 as it stands, no second event                                                       | round-trip |
| S3  | a ticket                                           | 409 `helpdesk.not_a_chat`                                                               | conflict   |
| S4  | another visitor's                                  | 404                                                                                     | ownership  |
| S5  | ended, past the reopen window, the idle sweep runs | the conversation closes                                                                 | round-trip |

**Not applicable:** `validation`, `list`, `locale`, `ratelimit`.
