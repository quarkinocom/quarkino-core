---
id: POST /helpdesk/widgets/{key}/conversations/{id}/end
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}
settings: []
i18n: n/a
notes: "The visitor ends the chat; a conversation without a ticket closes with it."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/end — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

Writes an internal `chat_ended` event, ends the session (`endedBy: VISITOR`), marks it missed when no operator answered.

| #   | Given / When      | Then                       | Class      |
| --- | ----------------- | -------------------------- | ---------- |
| S1  | an open chat      | 200 ended, `isOpen: false` | happy      |
| S2  | already ended     | 200 as it stands           | round-trip |
| S3  | a ticket          | 409 `helpdesk.not_a_chat`  | conflict   |
| S4  | another visitor's | 404                        | ownership  |

**Not applicable:** `validation`, `list`, `locale`, `ratelimit`.
