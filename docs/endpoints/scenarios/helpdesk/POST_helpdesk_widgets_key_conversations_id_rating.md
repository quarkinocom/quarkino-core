---
id: POST /helpdesk/widgets/{key}/conversations/{id}/rating
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - POST /helpdesk/widgets/{key}/conversations/{id}/end
settings: []
i18n: n/a
notes: "Thumbs up or down for an ended chat, once, with an optional comment."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/rating — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

Stored on the chat session; exported with the requester; the comment erased with them.

| #   | Given / When                | Then                              | Class     |
| --- | --------------------------- | --------------------------------- | --------- |
| S1  | an ended chat               | 200 with the rating               | happy     |
| S2  | not ended                   | 409 `helpdesk.chat_not_ended`     | conflict  |
| S3  | twice                       | 409 `helpdesk.already_rated`      | conflict  |
| S4  | the widget offers no rating | 403 `helpdesk.widget_feature_off` | forbidden |
| S5  | another visitor's           | 404                               | ownership |

**Not applicable:** `list`, `locale`.
