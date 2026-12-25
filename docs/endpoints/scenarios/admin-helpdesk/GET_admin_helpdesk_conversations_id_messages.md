---
id: GET /admin/helpdesk/conversations/{id}/messages
auth: admin
feature: "—"
permission: helpdesk_conversations.view
test: test/endpoint/admin/helpdesk/conversation-messages.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "By seq, oldest first, notes included: afterSeq reads forward, beforeSeq alone reads back, neither the newest; hasMore and lastSeq."
---

# GET /admin/helpdesk/conversations/{id}/messages — scenarios

- **Auth:** admin, `helpdesk_conversations.view`, and the conversation within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-messages.test.ts`

The operator's thread (#182 C5a, §9.1, §6.5): every message, public and internal, by `seq`. It is the one list that is not paged by `page`: a thread is read from a point, so it takes `afterSeq`, `beforeSeq` and `limit` (1–100, 50 by default) and answers `{ messages, lastSeq, hasMore }`.

## The three reads

- `afterSeq` (with or without `beforeSeq`): the first `limit` after it. This is the catch-up after a reconnect: call until `hasMore` is false.
- `beforeSeq` alone: the `limit` just before it, scrolling back; `hasMore` says older ones remain.
- neither: the newest `limit`.

Each answer is oldest first. `lastSeq` is the conversation's as the read found it, so a client can tell a gap from the end.

## What can go wrong that a status code does not describe

The messages are read by conversation id. If the handler read them without first resolving the conversation through `findVisibleConversation`, every other route would still be safe and this one would hand any operator any thread. That is the second half of `helpdesk-visible-loads.test.ts`, seen failing on exactly that change, and S5 here.

A message carries its author as `{ id, firstName, lastName }` when an operator wrote it (`AGENT`, `SYSTEM`, `INTEGRATION`); a `REQUESTER` message, a signed-in one included, has `author: null` (#182 T1). The requester's account is the instance's: the desk names them by the conversation's `requesterName`, what they gave the organisation (S9). `publishedAt`, the visitor's id and a channel's external id are not part of the operator's shape.

| #   | Given / When                                                     | Then                                                                               | Class      |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------- |
| S1  | four messages, two of them notes                                 | 200; all four by `seq`, the note `INTERNAL` with `publicSeq: null` and its author  | happy      |
| S2  | `afterSeq` with `limit`, at the tail, `beforeSeq`, both, neither | each window, `hasMore` true or false as it should be                               | list       |
| S3  | an empty thread; `afterSeq` past the end                         | `messages: []`, `lastSeq: 0`, `hasMore: false`                                     | list       |
| S4  | `limit=101`; `afterSeq=-1`                                       | 400 `REQUEST_VALIDATION` on each                                                   | validation |
| S5  | another team's, another organisation's, a missing one            | 404 `NOT_FOUND`, one body                                                          | notfound   |
| S6  | `leads`: an agent who leads nothing, and a lead                  | 404; 200                                                                           | ownership  |
| S7  | no session                                                       | 401 `UNAUTHORIZED`                                                                 | unauth     |
| S8  | `helpdesk:reports` only                                          | 403 `FORBIDDEN`                                                                    | forbidden  |
| S9  | a signed-in customer's form message, named "Local" on the form   | `author: null`; nothing of the account's name in the body; `requesterName` "Local" | pii        |

**Not applicable.** `round-trip`, `conflict`: a read. `locale`: messages are what people wrote. `pii` beyond S9: what people wrote is the content an operator is there to read. `feature-gate`: held by the list's S11. `ratelimit`: the admin surface's general limit.

## Each message's files

Every message carries `attachments`: its files in the order they were sent, in the requester's own shape (`id`, `name`, `size`, `mime`, `state`), read in one query for the page. `pending` is a file the scan has not cleared. An infected one, or one whose scan failed, is never listed. A note's files are listed beside the note, for the desk alone. A file opens by `GET …/attachments/{attachmentId}/link`. All of this is proved in `test/endpoint/admin/helpdesk/conversation-attachment-link.test.ts` (the messages' S1–S3, the desk's realtime event included).

## The audit of a cross-organisation read

A read through `helpdesk:oversee@all_orgs` of another organisation's thread writes one audit entry per request, as the detail does (`read: messages`, the conversation and its organisation named); a read in the acting organisation writes nothing. Proved in `test/endpoint/admin/helpdesk/cross-organization-audit.test.ts` (S2, S3).
