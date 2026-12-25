---
id: POST /helpdesk/widgets/{key}/conversations
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-security.test.ts
dependsOn:
  - POST /helpdesk/widgets/{key}/visitors
settings: []
i18n: n/a
notes: "Opens a chat (or, offline in ticket mode, a ticket) with its first message."
---

# POST /helpdesk/widgets/{key}/conversations — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-security.test.ts`

One chat not ended per visitor, serialised on the visitor's row (a rendezvous test opens two at once). Signed in on an instance page, the visitor is linked first and the conversation is the account's.

Live or offline is D5's `chatStartPlan` for the chat's team (the pre-chat answer, else the widget's only team, else the unrouted queue), read afresh at the start, never from the page's cached availability: office hours, who is available, their capacity and the queue limit. Live (online or busy) queues a chat. Offline, the plan's outcome (the widget's `offlineMode`, a ticket only with `helpdesk_tickets` on): `ticket` opens D5's offline ticket (`openOfflineTicket`: NEW, its subject the first words, up to 250 characters) and needs an email, `queued_chat` queues the chat. Tested in `test/endpoint/helpdesk/widget-availability.test.ts`. Before #183's reconcile the start judged online by who was present alone.

| #   | Given / When                                                         | Then                                                                                                      | Class      |
| --- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | live (online or busy) or `queued_chat`                               | 201 a queued chat, routing asked                                                                          | happy      |
| S2  | offline (outside hours, nobody, queue full), `ticket` mode, an email | 201 a ticket; the guest link emailed (number and link, nothing typed; none past the address's five a day) | happy      |
| S3  | offline, `ticket` mode, no email                                     | 422 `preChat.email`                                                                                       | validation |
| S4  | a team not offered                                                   | 422 `departmentId`                                                                                        | validation |
| S5  | the same `clientMessageId`                                           | 200 the first answer                                                                                      | round-trip |
| S6  | a chat not ended                                                     | 409 `helpdesk.chat_already_open` with its id                                                              | conflict   |
| S7  | two at once                                                          | one 201, one 409                                                                                          | conflict   |
| S8  | a sixth an hour, or the 21st from one address                        | 429 `helpdesk.rate_limited`                                                                               | ratelimit  |
| S9  | signed in on an instance page                                        | the visitor linked; the conversation names the account                                                    | ownership  |
| S10 | signed in on the widget's site                                       | nothing linked                                                                                            | ownership  |

**Not applicable:** `list`, `locale` (the message is the visitor's text).
