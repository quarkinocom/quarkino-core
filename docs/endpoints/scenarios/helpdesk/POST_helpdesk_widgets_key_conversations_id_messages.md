---
id: POST /helpdesk/widgets/{key}/conversations/{id}/messages
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}
settings: []
i18n: n/a
notes: "Appends the visitor's message; on a ticket, their reply."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/messages — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

A chat takes messages until it ends; a ticket takes them as replies that reopen it as tickets do.

| #   | Given / When                  | Then                      | Class      |
| --- | ----------------------------- | ------------------------- | ---------- |
| S1  | an open chat                  | 201 the message           | happy      |
| S2  | the same `clientMessageId`    | 200 the stored one        | round-trip |
| S3  | an ended chat                 | 409 `helpdesk.chat_ended` | conflict   |
| S4  | a 21st in a minute            | 429                       | ratelimit  |
| S5  | another visitor's             | 404                       | ownership  |
| S6  | signed in on an instance page | the visitor linked first  | ownership  |

**Not applicable:** `list`, `locale`.
