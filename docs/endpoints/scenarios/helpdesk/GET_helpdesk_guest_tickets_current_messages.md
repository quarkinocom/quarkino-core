---
id: GET /helpdesk/guest/tickets/current/messages
auth: public
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-guest.test.ts
dependsOn:
  - GET /helpdesk/guest/tickets/current
settings: []
i18n: n/a
notes: "The guest's public thread only."
---

# GET /helpdesk/guest/tickets/current/messages — scenarios

- **Auth:** public
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-guest.test.ts`

The same thread a signed-in requester reads, for the conversation the link names and no
other: no note, and nothing of another guest's ticket.

| #   | Given / When                                                     | Then                     | Class     |
| --- | ---------------------------------------------------------------- | ------------------------ | --------- |
| S1  | a live token, with a note on mine and a reply on another guest's | 200; my one message only | happy     |
| S2  | no token                                                         | 401                      | unauth    |
| S3  | another guest's reply                                            | never in my thread       | ownership |

**Not applicable:** `validation` (the window is the `/me` route's, tested there), `forbidden`, `round-trip`/`conflict`, `list` (paged by seq, tested on `/me`), `locale`, `ratelimit`.
