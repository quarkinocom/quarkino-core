---
id: POST /helpdesk/tickets
auth: public
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-guest.test.ts
dependsOn: []
settings:
  - helpdesk_guest_tickets_enabled
  - helpdesk_guest_link_days
i18n: n/a
notes: "A guest opens a ticket; always 202; the link is emailed, hashed at rest."
---

# POST /helpdesk/tickets — scenarios

- **Auth:** public
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-guest.test.ts`

## One answer, whatever the address

A guest's ticket names the address they gave and no account, even when an account has that
address: a typed address proves nothing, and filing it under the account would let anybody write
into somebody else's history. The answer is 202 `{accepted: true}` either way. The link is emailed
to the conversation's own address through `helpdesk.ticket_received`; its token is 48 random
bytes, stored as its sha256, carried in the link's fragment (`/support/t#…`), which no browser
sends to a server. The email carries the ticket's number and the link and nothing the guest typed
(no subject, body or name), as the address is unproved. One address gets at most five helpdesk emails
a day (these and widget transcripts, by a keyed digest of the address, across organisations); past
that the ticket opens and answers 202, with no email and no link. A retry with the same
`clientMessageId` opens and sends nothing. An
organisation may refuse guests (`helpdesk_guest_tickets_enabled`, 403).

With `source: {type: "ticket", id}` the ticket follows a closed one (#340): the one the `X-Helpdesk-Guest`
token opens. It is that ticket's requester's, so its organisation, name and address are the closed
ticket's and the body's are not used: otherwise a link holder could tie a stranger's address to the thread.

| #   | Given / When                                                            | Then                                                                                                                        | Class        |
| --- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | a name, an address, a subject, a body                                   | 202; a NEW ticket, no `requesterUserId`, one live link, its hash stored; the email's link carries the token in its fragment | happy        |
| S2  | an address that has an account                                          | 202 with the same body; no conversation filed under the account                                                             | happy        |
| S3  | the same key twice                                                      | 202; one conversation, one email                                                                                            | conflict     |
| S4  | an address that is not one, or no subject                               | 400; no email                                                                                                               | validation   |
| S5  | guest tickets switched off                                              | 403 `helpdesk.guest_tickets_off`; nothing opened                                                                            | forbidden    |
| S10 | a closed ticket's token and its id as the source, another address typed | 202; linked both ways; the closed ticket's address and name                                                                 | round-trip   |
| S11 | no token; another ticket's id; a ticket still open                      | 401; 404; 409 `helpdesk.follow_up_not_closed`; nothing opened                                                               | ownership    |
| S6  | `helpdesk_tickets` off                                                  | 404                                                                                                                         | feature-gate |
| S7  | a sixth opening from one address in ten minutes                         | 429                                                                                                                         | ratelimit    |
| S8  | a sixth ticket to one email address in a day                            | 202; the ticket opens; no email, no link                                                                                    | ratelimit    |
| S9  | a subject, a body and a name chosen to be relayed                       | 202; the email carries the number and the link only                                                                         | security     |

**Not applicable:** `unauth` (public by design), `ownership` (nothing is read back), `notfound`, `list`, `locale` (the request's language is recorded for the email).
