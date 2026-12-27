---
id: POST /me/helpdesk/tickets
auth: user
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-tickets.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Opens a ticket, optionally about one of the caller's orders; idempotent on clientMessageId."
---

# POST /me/helpdesk/tickets — scenarios

- **Auth:** user
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-tickets.test.ts`

## Where the ticket goes

Without a source, to the organisation the request's storefront key names, else the root. With
`source: {type: "order", id}`, to the organisation the order was placed with, once the kernel's
`kernel.references.orders` says the order is the caller's: the helpdesk imports nothing of
commerce. With `source: {type: "ticket", id}` (#340), to the organisation of a closed ticket of the
caller's, which the new one follows: `followUpOf` here, `followUps` on the closed one. A ticket still open is
replied to, not followed. Another person's order answers what a missing order answers (`order.not_found`), and
nothing is opened.

## One opening per key

`clientMessageId` is the conversation's `externalThreadId` on the `portal` channel, under the unique
index C7's intake is idempotent on. A retry answers 200 with the first ticket and writes nothing;
the same key from another account is 409 `helpdesk.message_id_taken`, and the other ticket is not
handed back. The conversation always carries `requesterUserId`: a signed-in person's ticket is
reached by their export and erasure.

| #   | Given / When                                            | Then                                                                                                                   | Class      |
| --- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a subject and a body                                    | 201; the ticket `open`, `lastSeq` 1, `unread` 0; the conversation in the root with my id and name                      | happy      |
| S2  | the same with my own order as its source                | 201 in the order's organisation; the ticket's source is the order                                                      | happy      |
| S3  | the same key again                                      | 200 with the same ticket; one conversation, one message                                                                | conflict   |
| S4  | the same key from another account                       | 409 `helpdesk.message_id_taken`                                                                                        | conflict   |
| S5  | another person's order, and an id nobody has            | 404, the two bodies byte for byte equal; nothing opened                                                                | ownership  |
| S6  | an empty subject, or a key that is not a UUID           | 400 `REQUEST_VALIDATION`                                                                                               | validation |
| S7  | the row read back                                       | `requesterUserId`, `channel: portal`, `externalThreadId` the key                                                       | round-trip |
| S10 | a closed ticket of mine as the source                   | 201 in its organisation; each names the other; a retry 200 with the same one; the closed one purged, `followUpOf` null | round-trip |
| S11 | a ticket of mine that is not closed                     | 409 `helpdesk.follow_up_not_closed`; nothing opened                                                                    | conflict   |
| S12 | another requester's closed ticket, and an id nobody has | 404, the two bodies equal; nothing opened                                                                              | ownership  |
| S8  | no session                                              | 401                                                                                                                    | unauth     |
| S9  | more than ten openings in ten minutes                   | 429                                                                                                                    | ratelimit  |

**Not applicable:** `forbidden` (anyone signed in may ask for help), `locale` (the requester's language is recorded, nothing is translated), `list`, `feature-gate` (covered on the list: the group is gated as one).
