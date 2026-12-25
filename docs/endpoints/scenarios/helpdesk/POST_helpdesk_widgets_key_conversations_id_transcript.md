---
id: POST /helpdesk/widgets/{key}/conversations/{id}/transcript
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}
settings: []
i18n: n/a
notes: "Emails the public thread to the requester's own address: the account's, or the visitor's once an operator has answered."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/transcript — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

Where it goes: for a conversation that names an account, the account's own address (the body's and
the visitor's are not read); otherwise the address the visitor gave, kept on the visitor, the first
one given here being kept. An address nobody proved (typed, or an account's unverified one) receives
the thread only once an operator has written a public message in it, so the shop's mail server never
relays only what a stranger typed. Bounded: once per conversation an hour, five a day per visitor,
twenty per network address, and five helpdesk emails a day per recipient (transcripts and ticket
acknowledgements together, counted by a keyed digest of the address across organisations).

| #   | Given / When                                                | Then                                       | Class      |
| --- | ----------------------------------------------------------- | ------------------------------------------ | ---------- |
| S1  | an address given                                            | 202, one email to it                       | happy      |
| S2  | none known, none given                                      | 422 `email`                                | validation |
| S3  | another address than the kept one                           | 409 `helpdesk.transcript_address_fixed`    | conflict   |
| S4  | again within the hour                                       | 429                                        | ratelimit  |
| S5  | the widget offers no transcript                             | 403                                        | forbidden  |
| S6  | another visitor's                                           | 404                                        | ownership  |
| S7  | an account's conversation, a guest's address on the visitor | 202, to the account's address              | happy      |
| S8  | an account with no address                                  | 422 `helpdesk.transcript_account_no_email` | validation |
| S9  | a typed address, no operator answer yet                     | 409 `helpdesk.transcript_awaits_answer`    | conflict   |
| S10 | the recipient has had five helpdesk emails today            | 429 `helpdesk.rate_limited`                | ratelimit  |

**Not applicable:** `list`; `locale`: the transcript's labels follow the request's locale.
