---
id: GET /helpdesk/guest/tickets/current
auth: public
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-guest.test.ts
dependsOn:
  - POST /helpdesk/tickets
settings:
  - helpdesk_guest_link_days
i18n: n/a
notes: "The one ticket the X-Helpdesk-Guest token opens; dead links are one 401."
---

# GET /helpdesk/guest/tickets/current — scenarios

- **Auth:** public
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-guest.test.ts`

## A link is a credential

The token comes in the `X-Helpdesk-Guest` header, which the log redacts; a token in the query
string is not read. No token, an unknown one, a revoked one and an expired one answer one 401
`helpdesk.guest_link_invalid` with one body. A newer link revokes the older; C12's erasure of the
address revokes its links; a conversation that has since become an account's is no longer the
guest's. Each use stamps the link's `lastUsedAt` (at most once a minute).

| #   | Given / When                      | Then                                                 | Class     |
| --- | --------------------------------- | ---------------------------------------------------- | --------- |
| S1  | a live token                      | 200 with the ticket, no address in it; `no-referrer` | happy     |
| S2  | none, unknown, revoked, expired   | 401, one body                                        | unauth    |
| S3  | the token in `?token=`            | not read: 400 or 401                                 | unauth    |
| S4  | an older link after a new one     | 401; the new one 200                                 | ownership |
| S5  | the address erased                | 401                                                  | ownership |
| S6  | the conversation now an account's | 401                                                  | ownership |
| S7  | the response                      | no address, no token                                 | pii       |

**Not applicable:** `validation` (no body or query), `forbidden`, `round-trip`/`conflict`, `list`, `locale`, `ratelimit` (app default).
