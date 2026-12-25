---
id: POST /helpdesk/widgets/{key}/conversations/{id}/typing
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}
settings: []
i18n: n/a
notes: "Tells the operators the visitor is typing; never stored."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/typing — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

Handed to D7's publisher seam, once per two seconds per conversation; the rest dropped quietly.

| #   | Given / When             | Then                      | Class     |
| --- | ------------------------ | ------------------------- | --------- |
| S1  | an open chat             | 204, published once       | happy     |
| S2  | again within two seconds | 204, not published        | ratelimit |
| S3  | an ended chat            | 409 `helpdesk.chat_ended` | conflict  |
| S4  | another visitor's        | 404                       | ownership |

**Not applicable:** `list`, `locale`, `round-trip`.
