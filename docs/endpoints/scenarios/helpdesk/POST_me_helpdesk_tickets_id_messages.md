---
id: POST /me/helpdesk/tickets/{id}/messages
auth: user
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-tickets.test.ts
dependsOn:
  - POST /me/helpdesk/tickets
settings: []
i18n: n/a
notes: "Reply; reopens a solved ticket; a closed one is read-only; a retry never moves the ticket twice."
---

# POST /me/helpdesk/tickets/{id}/messages — scenarios

- **Auth:** user
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-tickets.test.ts`

## One transaction

The conversation is locked; a retry of the same `clientMessageId` is answered before the ticket
moves; C4's `requester_replied` is applied (a solved ticket reopens, one awaiting the requester goes
back to open, a closed one is refused 409 `helpdesk.closed_read_only`); C3 appends; the named files
are attached and their upload intents spent. Any failure rolls back all of it. A follow-up ticket
for a closed one is not offered: the ticket has no link to one yet, and the requester opens a new
ticket.

| #   | Given / When                                                | Then                                                           | Class      |
| --- | ----------------------------------------------------------- | -------------------------------------------------------------- | ---------- |
| S1  | a reply on an open ticket                                   | 201; seq 2, author `requester`                                 | happy      |
| S2  | a reply on a solved ticket                                  | 201; the ticket `open` again, `solvedAt` null, `reopenCount` 1 | round-trip |
| S3  | the same key again                                          | 200 with the stored message; two rows, not three               | conflict   |
| S4  | a retried reply after the ticket was solved again           | 200; the ticket stays solved, `reopenCount` 1                  | conflict   |
| S5  | a closed ticket                                             | 409 `helpdesk.closed_read_only`; nothing stored                | conflict   |
| S6  | an attachment id that is not a file uploaded to this ticket | 422 with `attachmentIds`; nothing stored                       | validation |
| S7  | an empty body                                               | 400                                                            | validation |
| S8  | another requester's ticket                                  | 404; nothing stored on it                                      | ownership  |
| S9  | no session                                                  | 401                                                            | unauth     |
| S10 | more than 30 in a minute                                    | 429                                                            | ratelimit  |

**Not applicable:** `forbidden` (ownership is a 404), `list`, `locale`, `feature-gate` (the group is gated as one; tested on the list).
