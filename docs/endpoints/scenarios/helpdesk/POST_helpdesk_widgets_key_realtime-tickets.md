---
id: POST /helpdesk/widgets/{key}/realtime-tickets
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-security.test.ts
dependsOn:
  - POST /helpdesk/widgets/{key}/conversations
settings: []
i18n: n/a
notes: "A one-use realtime ticket for the visitor's open conversations naming no account."
---

# POST /helpdesk/widgets/{key}/realtime-tickets — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-security.test.ts`

Bound to the page's origin; at most 16 topics. An account's conversations are followed with the account's own ticket.

| #   | Given / When                  | Then                                            | Class     |
| --- | ----------------------------- | ----------------------------------------------- | --------- |
| S1  | an open chat                  | 200 `{ticket, expiresInSeconds, topics}`        | happy     |
| S2  | a linked visitor, token alone | the account's conversation not among the topics | ownership |
| S3  | none open                     | 409 `helpdesk.chat_not_open`                    | conflict  |
| S4  | an eleventh in a minute       | 429                                             | ratelimit |

**Not applicable:** `validation`, `list`, `locale`.
