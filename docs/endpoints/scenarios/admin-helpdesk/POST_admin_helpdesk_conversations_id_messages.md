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

- **From a canned reply (#182 C11).** With `cannedReplyId`, `body` is the reply's text as the composer holds it, and its placeholders are filled on the server: `{{requester.name}}` from the conversation (what the requester gave, never their account), `{{agent.name}}` from the operator, `{{conversation.number}}` from the ticket; one it does not know stays as written. The reply must be one the operator may use, in the conversation's organisation, else 404 `helpdesk.canned_reply_not_found`; a filled body longer than a message is 422 `helpdesk.canned_reply_too_long`. The stored message is the filled text: deleting the reply later changes nothing sent.

- **A status and a reply, in order.** The reply is appended first and the ticket moved after it, in one transaction, so the status event follows the message that caused it. Whether the conversation is open is C4's: a SOLVED ticket's conversation stays open, so a reply to it is taken and the machine decides the status (`agent_replied`, with `setStatus` or not); only a CLOSED one (after `auto_close`) refuses, with C3's `helpdesk.closed_read_only`.
- **A double submit.** `clientMessageId` is the idempotency key: a retry, a parallel one included, answers the same message with 200 and writes no second row, ticket event or audit entry.
- **The requester's copy.** A note has no `publicSeq`, moves neither `lastPublicSeq` nor the preview, and is absent from the requester's own read (`findConversationsOfRequester`). The author is answered as `{ id, firstName, lastName }`: an operator's email never reaches a reply.
- **Another organisation.** `oversee@all_orgs` with `helpdesk:work` may write into another organisation's conversation (§8.3); it is audited twice, as the post and as `helpdesk.conversation.intervened` in that organisation's log.

| #   | Given / When                                                                                                            | Then                                                                                                                             | Class      |
| --- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a public reply on a one-message thread                                                                                  | 201; seq and publicSeq 2; the preview and lastAgentMessageAt move; read back; `helpdesk.message.posted` audited without the body | round-trip |
| S2  | a public reply on a NEW ticket, then another                                                                            | OPEN, firstResponseAt set once; one status event                                                                                 | happy      |
| S3  | `setStatus: SOLVED`                                                                                                     | the reply, then the SOLVED event at the next seq; the conversation stays open                                                    | round-trip |
| S4  | `setStatus: OPEN` on a SOLVED ticket                                                                                    | 201; OPEN; the move recorded                                                                                                     | round-trip |
| S5  | an `INTERNAL` note                                                                                                      | no publicSeq, no preview; absent from the requester's copy                                                                       | pii        |
| S6  | the same clientMessageId twice, in parallel                                                                             | one 201, one 200, the same message; one row, one event, one entry                                                                | conflict   |
| S7  | `basedOnSeq` behind a newer message; then `force`                                                                       | 409 `helpdesk.stale_reply` naming `latestSeq`; then 201                                                                          | conflict   |
| S8  | `setStatus: PENDING` on a CLOSED ticket                                                                                 | 409 `helpdesk.invalid_transition`; nothing written                                                                               | conflict   |
| S9  | an empty or 10 001-character body, an unknown visibility, a clientMessageId not a UUID                                  | 400 `REQUEST_VALIDATION` naming the field                                                                                        | validation |
| S10 | another team's, another organisation's, a missing one                                                                   | 404 `NOT_FOUND`; nothing written                                                                                                 | notfound   |
| S11 | `helpdesk:oversee` alone                                                                                                | 403 `FORBIDDEN`                                                                                                                  | forbidden  |
| S12 | `oversee@all_orgs` with the write verb, on another organisation's conversation                                          | 201; `helpdesk.conversation.intervened` in that organisation's log                                                               | ownership  |
| S13 | no session                                                                                                              | 401 `UNAUTHORIZED`                                                                                                               | unauth     |
| S14 | solved by a reply, then a plain reply; then `auto_close`, then a reply                                                  | 201, still SOLVED, the conversation open; then 409 `helpdesk.closed_read_only`                                                   | conflict   |
| S20 | `cannedReplyId` of a reply the operator may use, with `{{requester.name}}`, `{{agent.name}}`, `{{conversation.number}}` | 201; the body sent is filled from the conversation (never the requester's account) and the operator                              | happy      |
| S21 | the same braces without `cannedReplyId`                                                                                 | 201; sent as typed                                                                                                               | happy      |
| S22 | another operator's own reply, another organisation's, another team's                                                    | 404 `helpdesk.canned_reply_not_found`; nothing written                                                                           | notfound   |

**Not applicable.** `locale`: a message is stored as written. `list`: none. `feature-gate`: the module's, held by the list's S11. `ratelimit`: not limited; the idempotency key holds a double submit. `attachmentIds` is not taken yet: the files are the kernel's `Attachment` rows, and the operator has no upload route (D-011 §9.1 names one; it is not built).

**The message's files.** The answer's `message` carries `attachments`, the files the desk lists for it (`id`, `name`, `size`, `mime`, `state`). A new reply has none, since the operator cannot attach one yet, so it is `[]`. That is proved in `test/endpoint/admin/helpdesk/conversation-attachment-link.test.ts` (the messages' S2).
