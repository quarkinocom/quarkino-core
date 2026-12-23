---
id: POST /admin/helpdesk/conversations/{id}/messages
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-message-post.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}/messages
settings: []
i18n: n/a
notes: "A reply or a note through C3's append; a public reply drives C4's agent_replied. 201 new, 200 replay."
---

# POST /admin/helpdesk/conversations/{id}/messages — scenarios

- **Auth:** admin; `helpdesk_conversations.create` (`helpdesk:work`), and the conversation must be within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-message-post.test.ts`

An operator's reply or note (#182 C5b, D-011 §9.1): `{ body, visibility, clientMessageId, basedOnSeq?, force?, setStatus? }` → `{ message, ticket }`. The message is appended by C3's `appendMessageInTransaction` and the ticket moved by C4's `applyTicketEvent` in the same transaction: `agent_replied` for a public reply, `set` for a note with `setStatus`, `agent_acted` otherwise. The event is published after commit through C3's outbox.

## What can go wrong that a status code does not describe

- **A status and a reply, in order.** A SOLVED ticket's conversation is closed, and a closed conversation takes no message (`helpdesk.closed_read_only`). A reply that reopens it (`setStatus` other than SOLVED) moves the ticket first and appends after; a reply that solves it appends first and closes after. The reply is always on the thread, and the status event follows the message that caused it.
- **A double submit.** `clientMessageId` is the idempotency key: a retry, a parallel one included, answers the same message with 200 and writes no second row, ticket event or audit entry.
- **The requester's copy.** A note has no `publicSeq`, moves neither `lastPublicSeq` nor the preview, and is absent from the requester's own read (`findConversationsOfRequester`). The author is answered as `{ id, firstName, lastName }`: an operator's email never reaches a reply.
- **Another organisation.** `oversee@all_orgs` with `helpdesk:work` may write into another organisation's conversation (§8.3); it is audited twice, as the post and as `helpdesk.conversation.intervened` in that organisation's log.

| #   | Given / When                                                                           | Then                                                                                                                             | Class      |
| --- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a public reply on a one-message thread                                                 | 201; seq and publicSeq 2; the preview and lastAgentMessageAt move; read back; `helpdesk.message.posted` audited without the body | round-trip |
| S2  | a public reply on a NEW ticket, then another                                           | OPEN, firstResponseAt set once; one status event                                                                                 | happy      |
| S3  | `setStatus: SOLVED`                                                                    | the reply, then the SOLVED event at the next seq; the conversation closes                                                        | round-trip |
| S4  | a reply on a SOLVED, closed conversation; then with `setStatus: OPEN`                  | 409 `helpdesk.closed_read_only`; then 201, OPEN, open again                                                                      | conflict   |
| S5  | an `INTERNAL` note                                                                     | no publicSeq, no preview; absent from the requester's copy                                                                       | pii        |
| S6  | the same clientMessageId twice, in parallel                                            | one 201, one 200, the same message; one row, one event, one entry                                                                | conflict   |
| S7  | `basedOnSeq` behind a newer message; then `force`                                      | 409 `helpdesk.stale_reply` naming `latestSeq`; then 201                                                                          | conflict   |
| S8  | `setStatus: PENDING` on a CLOSED ticket                                                | 409 `helpdesk.invalid_transition`; nothing written                                                                               | conflict   |
| S9  | an empty or 10 001-character body, an unknown visibility, a clientMessageId not a UUID | 400 `REQUEST_VALIDATION` naming the field                                                                                        | validation |
| S10 | another team's, another organisation's, a missing one                                  | 404 `NOT_FOUND`; nothing written                                                                                                 | notfound   |
| S11 | `helpdesk:oversee` alone                                                               | 403 `FORBIDDEN`                                                                                                                  | forbidden  |
| S12 | `oversee@all_orgs` with the write verb, on another organisation's conversation         | 201; `helpdesk.conversation.intervened` in that organisation's log                                                               | ownership  |
| S13 | no session                                                                             | 401 `UNAUTHORIZED`                                                                                                               | unauth     |

**Not applicable.** `locale`: a message is stored as written. `list`: none. `feature-gate`: the module's, held by the list's S11. `ratelimit`: not limited; the idempotency key holds a double submit. `attachmentIds` is not taken: there is no helpdesk attachment model yet.
