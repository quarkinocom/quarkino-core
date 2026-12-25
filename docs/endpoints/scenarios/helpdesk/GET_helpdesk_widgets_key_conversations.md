---
id: GET /helpdesk/widgets/{key}/conversations
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-security.test.ts
dependsOn:
  - POST /helpdesk/widgets/{key}/visitors
settings: []
i18n: n/a
notes: "The visitor's conversations; an account's only beside its session."
---

# GET /helpdesk/widgets/{key}/conversations — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-security.test.ts`

Loaded by visitor, widget and organisation (rule 6); a conversation naming an account only when the request carries that account's session from an instance origin (rules 1, 2).

| #   | Given / When                                     | Then                                    | Class      |
| --- | ------------------------------------------------ | --------------------------------------- | ---------- |
| S1  | the visitor's token                              | 200, their conversations newest first   | happy      |
| S2  | a linked visitor, the token alone                | 200 without the account's conversations | ownership  |
| S3  | the same, with the session from an instance page | 200 with them                           | ownership  |
| S4  | the same session sent from the widget's site     | 200 without them                        | ownership  |
| S5  | another visitor's token                          | 200, none of the first's                | ownership  |
| S6  | `?token=`                                        | 400                                     | validation |
| S7  | no token                                         | 401                                     | unauth     |

**Not applicable:** `forbidden`, `conflict`, `locale`.
