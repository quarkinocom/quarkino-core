---
id: POST /helpdesk/widgets/{key}/conversations/{id}/transcript
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}
settings: []
i18n: n/a
notes: "Emails the public thread to the visitor's own address."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/transcript — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

The address the visitor gave, kept on the visitor; the first one given here is kept. Bounded: once per conversation an hour, five a day per visitor, twenty per address.

| #   | Given / When                      | Then                                    | Class      |
| --- | --------------------------------- | --------------------------------------- | ---------- |
| S1  | an address given                  | 202, one email to it                    | happy      |
| S2  | none known, none given            | 422 `email`                             | validation |
| S3  | another address than the kept one | 409 `helpdesk.transcript_address_fixed` | conflict   |
| S4  | again within the hour             | 429                                     | ratelimit  |
| S5  | the widget offers no transcript   | 403                                     | forbidden  |
| S6  | another visitor's                 | 404                                     | ownership  |

**Not applicable:** `list`; `locale`: the transcript's labels follow the request's locale.
