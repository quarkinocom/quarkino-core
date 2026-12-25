---
id: GET /helpdesk/widgets/{key}/conversations/{id}
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-security.test.ts
dependsOn:
  - POST /helpdesk/widgets/{key}/conversations
settings: []
i18n: n/a
notes: "One of the visitor's conversations: chat state, queue place, agent, ticket, unread."
---

# GET /helpdesk/widgets/{key}/conversations/{id} — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-security.test.ts`

Another visitor's, another widget's, a missing one and an account's without its session are one 404.

| #   | Given / When                                                      | Then                                            | Class     |
| --- | ----------------------------------------------------------------- | ----------------------------------------------- | --------- |
| S1  | their conversation                                                | 200                                             | happy     |
| S2  | another visitor's, an account's on the token alone, a missing one | 404 `helpdesk.conversation_not_found`, one body | ownership |

**Not applicable:** `validation`, `conflict`, `list`, `locale`, `ratelimit`.
