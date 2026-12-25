---
id: GET /helpdesk/widgets/{key}/conversations/{id}/messages
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}
settings: []
i18n: n/a
notes: "The public thread by `seq`; never a note or an event."
---

# GET /helpdesk/widgets/{key}/conversations/{id}/messages — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

`afterSeq` pages forward (the reconnect catch-up), `beforeSeq` back.

| #   | Given / When           | Then                    | Class     |
| --- | ---------------------- | ----------------------- | --------- |
| S1  | their conversation     | 200 the public messages | happy     |
| S2  | an internal note in it | not in the answer       | pii       |
| S3  | another visitor's      | 404                     | ownership |

**Not applicable:** `conflict`, `locale`, `ratelimit`.
