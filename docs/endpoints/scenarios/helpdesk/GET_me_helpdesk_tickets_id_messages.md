---
id: GET /me/helpdesk/tickets/{id}/messages
auth: user
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-tickets.test.ts
dependsOn:
  - POST /me/helpdesk/tickets
settings: []
i18n: n/a
notes: "Public messages only, by a gapless seq; never a note."
---

# GET /me/helpdesk/tickets/{id}/messages — scenarios

- **Auth:** user
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-tickets.test.ts`

## What the thread is

The PUBLIC text messages, by `publicSeq`, served as `seq`: from 1 with no gap, so a client that
holds `lastSeq` knows exactly what it is missing. An internal note has no `publicSeq` and is
filtered by visibility as well; neither condition alone holds it back. An operator is shown by
their display name in the organisation, never by id or address. Paged by `afterSeq` (the default,
from 0) or `beforeSeq`, not both, with `limit` up to 100.

| #   | Given / When                                        | Then                                                                                        | Class      |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------- |
| S1  | a ticket with an agent's reply and an internal note | 200; seq 1 and 2; the agent by display name; no note, no agent id or email, no `visibility` | happy      |
| S2  | `afterSeq=2&limit=1`, and `beforeSeq=3`             | [3], and [1, 2]                                                                             | list       |
| S3  | `afterSeq` and `beforeSeq` together                 | 400                                                                                         | validation |
| S4  | another requester's thread                          | 404                                                                                         | ownership  |
| S5  | no session                                          | 401                                                                                         | unauth     |
| S6  | any message                                         | no operator id, address or internal field                                                   | pii        |

**Not applicable:** `forbidden` (ownership is a 404), `round-trip`/`conflict` (read-only), `locale` (messages are the people's words), `ratelimit` (app default), `notfound` (the same 404 as ownership).
