---
id: POST /helpdesk/widgets/{key}/conversations/{id}/messages
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}
settings:
  - helpdesk_chat_reopen_minutes
i18n: n/a
notes: "Appends the visitor's message; an ended chat within the reopen window continues in a new session; on a ticket, their reply."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/messages — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

A ticket takes messages as replies that reopen it as tickets do (C6's `replyAsRequester`). A chat's message goes through D6's reopen (`reopenChatInTransaction`), in the send's own transaction, after the replay check (a retry never opens a session):

- a session that has not ended takes it;
- an ended chat within `helpdesk_chat_reopen_minutes` (default 60) takes a NEW session on the same conversation (an internal `chat_reopened` event opens its range), then the message. The one who served the last session gets it if they can take a chat now; otherwise it waits QUEUED in the conversation's team. The reopen is published and routed after the commit, before the message;
- past the window, on a conversation the idle sweep closed, or one that never had a chat: 409 `helpdesk.chat_ended`, and the widget starts a new conversation;
- a ticket opened under it since the first read: the message is the reply on the ticket.

A reopen never gives the visitor a second chat not ended: with another of theirs live it is 409 `helpdesk.chat_already_open` with `details.conversationId`, decided under the visitor's row (held first, as the opening holds it), then the conversation's. Before #183's reconcile any message after the end was 409 `helpdesk.chat_ended`.

| #   | Given / When                                                  | Then                                       | Class      |
| --- | ------------------------------------------------------------- | ------------------------------------------ | ---------- |
| S1  | an open chat                                                  | 201 the message                            | happy      |
| S2  | the same `clientMessageId`                                    | 200 the stored one                         | round-trip |
| S3  | ended a minute ago                                            | 201, same conversation, a new session      | happy      |
| S3a | ended past the window, or closed                              | 409 `helpdesk.chat_ended`                  | conflict   |
| S3b | ended, another chat of theirs live                            | 409 `helpdesk.chat_already_open` naming it | conflict   |
| S3c | a retry after the reopen, or of a message sent before the end | 200 the stored one, no new session         | round-trip |
| S4  | a 21st in a minute                                            | 429                                        | ratelimit  |
| S5  | another visitor's                                             | 404                                        | ownership  |
| S6  | signed in on an instance page                                 | the visitor linked first                   | ownership  |

**Not applicable:** `list`, `locale`.
