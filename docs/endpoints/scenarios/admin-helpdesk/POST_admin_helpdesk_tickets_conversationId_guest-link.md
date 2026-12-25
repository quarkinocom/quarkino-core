---
id: POST /admin/helpdesk/tickets/{conversationId}/guest-link
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/ticket-guest-link.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings:
  - helpdesk_guest_link_days
i18n: n/a
notes: "Email a guest a new link to their ticket; the old ones end once it is accepted. 503 when no email goes."
---

# POST /admin/helpdesk/tickets/{conversationId}/guest-link — scenarios

- **Auth:** admin; `helpdesk_conversations.process` (`helpdesk:work`), the conversation within the caller's scope and in the acting organisation
- **Test:** `test/endpoint/admin/helpdesk/ticket-guest-link.test.ts`

A guest lost their link, or it expired (#182 C11, D-011 §9.1, over C6's links): → 201 `{ guestLink: { expiresAt } }`. A new link is minted and emailed to the address the conversation holds, in the acknowledgement's copy (`helpdesk.ticket_received`), in the guest's language. The token is in the email alone: never in the answer, the audit entry or a log.

## What can go wrong that a status code does not describe

- **Settled after the send.** The link is minted with nothing revoked; once the instance accepts the email, every older link ends; if it does not (the requester's tickets switched off, no email channel, a refused send) the new link is dropped and the one the guest holds keeps working: 503 `helpdesk.guest_link_not_sent`. **Known gap**, C6's settle: two sends that overlap (two operators at once, or a re-send racing the reply email) each end every link but their own, so both delivered links may end. It is reported, not handled here.
- **The address is the conversation's.** A body is not read: nothing a request names can redirect the email (S3).
- **Not a guest's.** A ticket an account requested is reached by signing in; one with no address, or no ticket, has nothing to link to: 422 `helpdesk.not_a_guest_ticket`.
- **Abuse.** Each call emails somebody outside the organisation, so it is limited to 10 per operator in 10 minutes.

| #   | Given / When                                                            | Then                                                                      | Class        |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------ |
| S1  | a guest's ticket with a link                                            | 201; the new link opens it, the old one does not; one live link; audited  | round-trip   |
| S2  | a guest's ticket with none yet                                          | 201; their first                                                          | happy        |
| S3  | a body naming another address                                           | nothing is sent to it                                                     | validation   |
| S4  | no session                                                              | 401 `UNAUTHORIZED`                                                        | unauth       |
| S5  | oversee alone; `oversee@all_orgs` with work on another organisation's   | 403; 403 `helpdesk.cross_organization_write`; nothing sent                | forbidden    |
| S6  | another team's, another organisation's, a missing one                   | 404 `helpdesk.conversation_not_found`; nothing sent                       | notfound     |
| S7  | an account's ticket; a conversation with no ticket; one with no address | 422 `helpdesk.not_a_guest_ticket`; nothing sent                           | conflict     |
| S8  | no email channel                                                        | 503 `helpdesk.guest_link_not_sent`; the old link still opens; not audited | conflict     |
| S9  | the requester's tickets switched off                                    | 503; nothing sent; the old link stands                                    | feature-gate |
| S10 | the eleventh in ten minutes from one operator                           | 429                                                                       | ratelimit    |

**Not applicable.** `pii`: the answer is an expiry; the token, the address and the name are in the email alone. `locale`: the email is in the guest's language, as C6's. `list`: none. `ownership`: S5 and S6.
