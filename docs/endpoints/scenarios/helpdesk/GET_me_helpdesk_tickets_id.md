---
id: GET /me/helpdesk/tickets/{id}
auth: user
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-tickets.test.ts
dependsOn:
  - POST /me/helpdesk/tickets
settings: []
i18n: n/a
notes: "Somebody else's ticket and a guest's are the 404 of a missing one."
---

# GET /me/helpdesk/tickets/{id} — scenarios

- **Auth:** user
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-tickets.test.ts`

## The 404 that says nothing

A ticket is reached only where the conversation's `requesterUserId` is the caller. Another person's
ticket, a guest's conversation (even one naming the caller's own address: a typed address proves
nothing) and an id nobody has are one 404 `helpdesk.conversation_not_found`, compared byte for
byte, never a 403.

| #   | Given / When                           | Then                               | Class     |
| --- | -------------------------------------- | ---------------------------------- | --------- |
| S1  | my own ticket                          | 200 with its view                  | happy     |
| S2  | another requester's ticket             | 404, the same body as a missing id | ownership |
| S3  | a guest's conversation with my address | 404                                | ownership |
| S4  | an id nobody has                       | 404 in the envelope                | notfound  |
| S5  | no session                             | 401                                | unauth    |

**Not applicable:** `validation` (a path id only), `forbidden` (ownership is a 404), `round-trip`/`conflict` (read-only), `list`, `locale`, `ratelimit` (app default), `pii` (the schema scan holds every requester schema closed).
