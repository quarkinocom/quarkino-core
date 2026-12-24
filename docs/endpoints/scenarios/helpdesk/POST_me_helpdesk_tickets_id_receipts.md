---
id: POST /me/helpdesk/tickets/{id}/receipts
auth: user
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-tickets.test.ts
dependsOn:
  - GET /me/helpdesk/tickets/{id}/messages
settings: []
i18n: n/a
notes: "Raises the requester's read place; never lowers it; clamps to the thread."
---

# POST /me/helpdesk/tickets/{id}/receipts — scenarios

- **Auth:** user
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-tickets.test.ts`

## A read place that only moves forward

The requester's read state is one row per conversation, raised with `GREATEST`: a stale receipt
from a second tab never moves it back, and a `readSeq` past the thread is clamped to `lastSeq`.
`unread` on the ticket is the distance from it.

| #   | Given / When               | Then                               | Class      |
| --- | -------------------------- | ---------------------------------- | ---------- |
| S1  | `readSeq` 2 of 3           | 200 `{readSeq: 2}`; `unread` was 2 | happy      |
| S2  | then `readSeq` 1           | 200 `{readSeq: 2}`                 | round-trip |
| S3  | `readSeq` 99               | 200 `{readSeq: 3}`                 | happy      |
| S4  | another requester's ticket | 404                                | ownership  |
| S5  | no session                 | 401                                | unauth     |

**Not applicable:** `validation` beyond the schema's integer, `forbidden`, `conflict` (a receipt cannot conflict), `list`, `locale`, `ratelimit` (app default).
