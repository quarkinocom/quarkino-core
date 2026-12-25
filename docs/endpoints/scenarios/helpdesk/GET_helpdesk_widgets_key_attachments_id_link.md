---
id: GET /helpdesk/widgets/{key}/attachments/{id}/link
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - POST /helpdesk/widgets/{key}/conversations/{id}/attachments
settings: []
i18n: n/a
notes: "A short-lived link to a file on one of the visitor's public messages."
---

# GET /helpdesk/widgets/{key}/attachments/{id}/link — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

Through the helpdesk's door: the visitor's own conversation naming no account, a public message.

| #   | Given / When                 | Then              | Class     |
| --- | ---------------------------- | ----------------- | --------- |
| S1  | their file                   | 200 a signed link | happy     |
| S2  | another visitor's file       | 404               | ownership |
| S3  | a note's file, a missing one | 404               | ownership |

**Not applicable:** `validation`, `conflict`, `list`, `locale`, `ratelimit`.
