# The helpdesk desk: what an operator writes

What an operator does at the desk once they have read a conversation (#182 C5b, D-011 §9.1):
answer it or write a note, take it, hand it on, tag it, follow it, mark it spam, set its ticket's
status and priority, open a ticket for somebody who called, and do some of it to many at once.
Reading is told in [helpdesk-desk.md](helpdesk-desk.md).

For a client other than the panel, [the operator API handbook](../../helpdesk-operator-api.md)
gathers the desk's reads and writes, the stream kinds and catch-up, presence, routing, the refusals and
the scope rules in one place.

## Who, and what must be true first

| Who                                              | What they may write                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Agent (`helpdesk:work`)                          | Replies and notes, claim and release, tags, follow, ticket fields, a ticket for somebody     |
| Agent, on the live chat they serve               | Hand it over to a colleague (`assign`), without `helpdesk:assign`                            |
| Lead or dispatcher (`helpdesk:assign`)           | Assign and transfer anything they can see; take a conversation from its owner                |
| Moderator (`helpdesk:moderate`)                  | Redact a message's text; mark spam                                                           |
| Overseer (`helpdesk:oversee`) alone              | Nothing: 403 on every write                                                                  |
| The instance's `oversee@all_orgs`, another org's | A reply or a note (audited as an intervention), a redaction, a spam mark; nothing else (403) |

- Every write first resolves the conversation through the same predicate as the reads: one the
  operator may not see is 404 `helpdesk.conversation_not_found`, never 403.
- Every write is audited, in the conversation's organisation's log, with no message text.
- `oversee@all_orgs` reaches another organisation only for an operator of the instance (acting at
  the root). Granted through an organisation's role, it is that organisation's `oversee`: a seller's
  operators never reach another seller's conversations (#182 T1).
- A write that answers with the conversation answers the same requester panel as the read
  ([helpdesk-desk.md](helpdesk-desk.md), J2): a seller's operator sees what the customer gave the
  seller, never the customer's account. A requester's message in an answer has `author: null`.

## The map

```mermaid
flowchart TD
  U["Unassigned"] -->|"claim"| O["Owned"]
  O -->|"release"| U
  O -->|"assign, with a note to another team"| O2["Owned by somebody else, or another team's queue"]
  O --> R["Reply or note"]
  R -->|"agent_replied"| S["Ticket: OPEN, PENDING, SOLVED"]
  S -->|"auto_close from SOLVED"| Z["CLOSED: read only"]
```

## Journeys

### J1. Take a conversation, and give it back

**Where they are.** A queue, on an unassigned row.

1. Take it → `POST /admin/helpdesk/conversations/{id}/claim` → the conversation, now theirs.
2. Later, give it back → `POST …/release` → unowned, in its team's queue.

**Result.** One owner; an internal assignment event on the thread; a NEW ticket becomes OPEN.

**If, and else.**

| What is different                                  | Answer                                                                                                     | What the person sees       | Next              |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------- |
| A colleague claimed it a moment ago                | 409 `helpdesk.already_claimed`                                                                             | "Somebody took it"         | Refresh the queue |
| They claim one they already own                    | 200, nothing written                                                                                       | Nothing changes            | —                 |
| A waiting live chat (#183 D5)                      | 200; its session is served by them                                                                         | The chat opens             | Answer it         |
| A chat, at their chat limit                        | 409 `helpdesk.over_capacity`                                                                               | "Finish a chat first"      | End one first     |
| The conversation is closed                         | 409 `helpdesk.closed_read_only`                                                                            | "Closed"                   | —                 |
| They release one that is not theirs                | 409 `helpdesk.not_assigned_to_you`                                                                         | "Not yours"                | Ask a lead        |
| A lead (`assign`) releases another's               | 200; the event says `unassign`                                                                             | Back in the queue          | —                 |
| They give one back in a team they are no longer on | 200; `conversation: null`, `moved: { conversationId, assigneeId, departmentId, department: { id, name } }` | "Given back"; the row goes | The next one      |

**What else changes.** `helpdesk.conversation.claimed` or `.released` in the audit log. After the
commit the open screens are told (C9): the desk's `conversation` (its new owner), `agent.assigned` on
the new owner's topic and `agent.unassigned` on the old one's, and the conversation's line in its
team's queue. Best effort: a lost event never undoes the claim, and the internal assignment event on
the thread reaches the desk at least once. A claim notifies nobody: the claimer is the actor
(#182 C10).

**Order and time.** Two claims at once: one wins, the other is 409. Nothing is held for later.

**Can it be taken back.** Release undoes a claim; a lead may unassign.

### J2. Answer, or write a note

**Where they are.** A conversation, its thread shown up to `seq` n.

1. Write → `POST …/messages { body, visibility: PUBLIC | INTERNAL, clientMessageId, basedOnSeq: n }`
   → 201 `{ message, ticket }`. A retry with the same `clientMessageId` answers 200 with the same.
2. Optionally with `setStatus` (`OPEN`, `PENDING`, `ON_HOLD`, `SOLVED`): the ticket moves with it.
   From a canned reply ([helpdesk-canned-replies.md](helpdesk-canned-replies.md)), with its
   `cannedReplyId`: the composer sends the reply's text as `body`, and the server fills its
   `{{requester.name}}`, `{{agent.name}}` and `{{conversation.number}}` from the conversation and
   the operator before it is stored (#182 C11).
3. With a file (#329): each one first → `POST …/attachments` (multipart `file`; 404 before the file
   is read where they may not see the conversation) → 201
   `{ id, name, size, mime, state }`; then the message names them in `attachmentIds`, at most 5.
4. Within ten minutes, the note's author may correct it → `PATCH …/messages/{mid} { body }`.

**Result.** The message at the next `seq`. A public reply is the requester's to read, with the
operator named by first and last name only; a note never reaches the requester. Every message
these writes answer (the post, the note's correction) carries its files as the thread lists them
(`attachments`), the operator's own included. A reply's file the requester opens as their own; a
note's only the desk does. A redaction answers none, since its files go with it (J5).

**If, and else.**

| What is different                                                            | Answer                                                                   | What the person sees         | Next                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------- | --------------------- |
| The requester wrote after `basedOnSeq`                                       | 409 `helpdesk.stale_reply`, `latestSeq`                                  | "New messages"               | Read; "send anyway"   |
| The ticket was auto-closed after SOLVED                                      | 409 `helpdesk.closed_read_only`                                          | "Closed"                     | A new ticket          |
| `setStatus` on a CLOSED ticket                                               | 409 `helpdesk.invalid_transition`                                        | "Closed tickets stay closed" | A new ticket          |
| Editing a note after ten minutes                                             | 409 `helpdesk.note_not_editable`                                         | "Too late to edit"           | Write another note    |
| A file that is not theirs, not this conversation's, sent already or infected | 422 `helpdesk.attachment_not_usable` on `attachmentIds`; nothing written | "Attach it again"            | Upload and send again |
| A file type the policy refuses; one over 10 MB                               | 422 `upload.type_not_allowed`; 422 `MEDIA_TOO_LARGE`                     | The refusal, beside the file | Another file          |
| A canned reply they may not use                                              | 404 `helpdesk.canned_reply_not_found`                                    | "That reply is gone"         | Pick another          |
| A canned reply filled past a message                                         | 422 `helpdesk.canned_reply_too_long`                                     | The composer marked          | Shorten it            |
| Editing a public reply, or another's note                                    | 409; 403 `helpdesk.not_message_author`                                   | No edit button               | —                     |

**What else changes.** The first public reply sets the ticket's `firstResponseAt`. The message is
published after commit, at least once (C9): to the desk's topic, and a public reply also to the
requester's thread; a note never reaches the thread. Then `desk.ticket` carries the ticket's status,
and `thread.ticket` the status the requester is shown, only when that one changed (a public reply that
leaves the ticket waiting on them); a note, a claim of a NEW ticket or a priority tells them nothing. `helpdesk.message.posted` in the audit log. A public reply tells
the requester (#182 C10): an account's devices at once by push, without the words
(`helpdesk.reply_waiting`), unless they have it open now (#340); then one email after `helpdesk_email_delay_seconds` (120 by default)
quoting up to the three newest answers, and **none if the requester has read them meanwhile**. A
guest's email is `helpdesk.reply_waiting_guest`, with a new link to the ticket that ends the older
ones once it is delivered. A note notifies nobody.
On a **live chat** (no ticket, a session not ended, #183 D8) a public reply tells a signed-in
requester instead by `helpdesk.chat_agent_replied`: a push **ten seconds later**, without the words
and only for answers their chat has not received, never while the chat is open in their widget, at
most once in 30 s; then the same delayed email. Both still go if the chat ended meanwhile. A **guest** who
left an address and is away is told by email alone (`helpdesk.chat_reply_waiting_guest`, #340), after the
same delay: a link that opens the chat and none of the words, since nobody proved the address. **Once per
absence**: however many answers follow, nothing more until they come back. Not while they have the chat
open, and not with `helpdesk_tickets` off, whose page
the link opens.

**A file's life.** Uploaded, it is private to nobody but the store: no reader opens it until a message
carries it, and only whoever uploaded it can send it, once. A retry of the message links nothing twice.
One never sent goes with the conversation when retention purges it. An overseer's upload into another
organisation's conversation is audited there as an intervention, as their reply is.

**Order and time.** A reply is on the thread before the status event it caused. A SOLVED ticket's
conversation stays open: a reply to it is taken, and the ticket moves as C4's machine says.
Two sweeps move a ticket with nobody acting (#182 C11, hourly): a ticket SOLVED for
`helpdesk_auto_close_days` (4; the organisation's own) is CLOSED, and its conversation with it; a
ticket PENDING with no public agent reply and no change for `helpdesk_pending_auto_solve_days` (7;
the organisation's own, 0 off) is SOLVED, with an internal system event in the thread, and the
requester is emailed that it was (`helpdesk.ticket_auto_solved`, a guest's with a new link:
`helpdesk.ticket_auto_solved_guest`). A reply or a move that lands while a sweep runs wins: the
sweep re-reads the ticket under its lock and leaves it. Each move is a webhook
(`helpdesk.ticket.statusChanged`, with `helpdesk.ticket.created`, `.assigned` and
`helpdesk.message.created` for a public message: ids, the organisation, the number and statuses,
never the requester's name, address or words).

**Can it be taken back.** A note, for ten minutes. A public reply, never: a moderator may redact it.
A note's edit reaches the open desks as `desk.message_updated`, with its new body and `rev`.

### J3. Hand it on

**Where they are.** A conversation they may assign, or the live chat they serve.

1. To another team: `GET /admin/helpdesk/departments` → the active teams, `{ id, name }`, for whoever
   works a conversation. The dialog asks who may take it → `GET /admin/helpdesk/operators?conversationId={id}` (with
   `departmentId` for another team): whoever is listed may work it there, which is the assignment's
   own test (`canWorkIn`), so for a lead (`helpdesk:assign`) everyone offered is accepted and anyone
   else is the 422 below. An agent handing over the live chat they serve is held to the transfer's
   test as well: only a row with `takesChatNow` is taken. Told
   with the transfer in [helpdesk-chat-lifecycle.md](helpdesk-chat-lifecycle.md) J4 (#183).
2. To a person → `POST …/assign { assigneeId }`; to a team → `{ departmentId, note }`; or both.

**Result.** The new owner or the new team's queue. A team change keeps the owner only if they are
on the new team. The note is on the thread for the next team, not in the audit log.

**If, and else.**

| What is different                                                                                                                          | Answer                                                                                                                                      | What the person sees             | Next                        |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | --------------------------- |
| The person is not on that team, or cannot work                                                                                             | 422 `helpdesk.assignee_not_eligible`                                                                                                        | "Cannot take it"                 | Pick another                |
| The team is inactive or another organisation's                                                                                             | 422 `helpdesk.department_inactive`                                                                                                          | "No such team"                   | —                           |
| The team is being deactivated at that moment                                                                                               | Waits, then 422 `helpdesk.department_inactive`                                                                                              | "No such team"                   | Pick another team           |
| A team change without a note                                                                                                               | 422 `helpdesk.transfer_note_required`                                                                                                       | "Say why"                        | Add a note                  |
| `work` alone, their own live chat, to a colleague who is away, absent or at their limit; to another team where nobody else can take a chat | 422 `helpdesk.transfer_target_unavailable`                                                                                                  | The field marked                 | Pick another, or ask a lead |
| `work` alone, not their own live chat                                                                                                      | 403 `helpdesk.transfer_not_allowed`                                                                                                         | No assign                        | Ask a lead                  |
| It goes where they do not see it: a team they are not on, without `helpdesk:oversee`                                                       | 200; `conversation`, `ticket`, `session`, `requester` null; `moved: { conversationId, assigneeId, departmentId, department: { id, name } }` | "Moved to Billing"; the row goes | The next one                |

**Moved out of sight.** The answer is the conversation as the caller sees it after the move, with
`moved: null`; where they see it no more, `moved` says where it went. A 404 here always means they did
not see it before, and nothing was written (#333; until 1.0.0-rc.4 a move out of sight was done and
answered 404, and the bulk counted it as failed).

**The limit.** A lead's assignment does not count the operator's chat limit: going past it is what
`helpdesk:assign` allows. An agent's hand-over meets the transfer's own test (`canTakeChat`,
`teamCanTakeChat`), so it is no way round a transfer just refused. Naming nobody is not tested: they
take the chat off themselves, as a release does, or move it to another of their own teams and go on
serving it. The bulk assignment asks `helpdesk:assign` for the whole request.

**What else changes.** `helpdesk.conversation.assigned` in the audit log. Routing (C8) moves
conversations through the same service, as `system`. As J1, the open screens are told after the
commit; a move to another team also says `queue.removed` on the team it left. The new assignee is told
(`helpdesk.assigned`, inbox and push, #182 C10), unless they assigned it to themselves or have the
conversation open (a live `hd:attending` field).
A live chat's new agent is told by `helpdesk.chat_assigned` (inbox and push, #183 D8) on the same
terms; the push names nobody, the inbox row names the visitor. That notice opens the agent's 30 s
window on the chat, so a visitor's message a moment later is folded into the next notice.

**Can it be taken back.** Assign it back.

### J4. Keep it in order: tags, follow, spam, the ticket's fields

1. Tags → `PATCH /admin/helpdesk/conversations/{id} { tags }` with `If-Match: "<version>"`.
2. Follow → `POST …/participants`; unfollow → `DELETE …/participants`. `conversation.following` of the
   read says which of the two to offer.
3. Spam → `POST …/spam { isSpam }` (`moderate`).
4. Ticket → `PATCH /admin/helpdesk/tickets/{conversationId} { status, priority, subject }` with
   `If-Match: "<updatedAt>"`.

**Result.** Each read back on the conversation. SOLVED leaves the conversation open; only CLOSED, reached by `auto_close`, closes it (C4).

**If, and else.**

| What is different                  | Answer                            | What the person sees | Next             |
| ---------------------------------- | --------------------------------- | -------------------- | ---------------- |
| Somebody changed it since the read | 409 `helpdesk.conflict`           | "Changed meanwhile"  | Reload, re-apply |
| A status the machine refuses       | 409 `helpdesk.invalid_transition` | The option disabled  | —                |
| No ticket on the conversation      | 404 `helpdesk.ticket_not_found`   | No ticket panel      | —                |

**What else changes.** One audit entry per change; tags before and after, the subject never.
Following never widens what the operator may see. New tags reach the open desk as its
`conversation` event, and a ticket's status or priority as `desk.ticket`, after the commit; the
requester's `thread.ticket` only when the status they are shown moved (OPEN to PENDING, never a
priority or ON_HOLD).

**Can it be taken back.** Each by its opposite write, except CLOSED.

### J5. Redact what should not be there

1. `POST …/messages/{mid}/redact { reason }` (`moderate`) → the message with no body and no files
   (`attachments: []`). A message with files and no text is redacted the same way.

**Result.** The text is gone for good; the row, its place in the thread and who redacted it stay.
Its files go with the text, in the same transaction (D-011 §4.5): the photo of a card or of an
identity document is what a redaction is most often for. No thread lists them again, the desk's,
the account's, the guest's or the visitor's, and no link opens them: a new one is the 404 of a file
that does not exist, and one minted before the redaction, by anyone, is the 404 of a dead link
(`media.private_link_invalid`), since the kernel asks the helpdesk again when a link is opened. A
file still waiting for its scan goes too. After the commit each file is deleted with its stored
bytes, unless another message still holds the same file: that message keeps it, and it opens there
as before. (This closes the gap the desk-files lane recorded: until now the files stayed, listed
and openable.) The audit entry has the reason and `files`, how many files were taken off the
message (not how many assets were deleted: one another message holds is taken off and kept), never
the text or a file's name. The media layer's `media.deleted` entry for each asset that is deleted
does not name it either: it says `cause: "redaction"`, the file's type and size. Redacting again is 409. After the commit the message's earlier events are taken out of its
`desk` and `thread` logs, so no reconnecting client, from any cursor, is handed the text again;
then both are told `message_updated` with no body and no files (the thread only for a public
message). A screen that already showed the text replaces it; a client that
received it before the redaction still has it, which nothing can undo.

**Can it be taken back.** No: confirm before sending.

### J6. Many at once, and a ticket for somebody

1. Many → `POST /admin/helpdesk/conversations/bulk { action, ids, params }` → one result per id; one
   moved out of the caller's sight is `ok: true`.
2. A caller on the phone → `POST /admin/helpdesk/tickets { requester: { userId } | { email, name },
subject, body, clientMessageId }` → 201 `{ conversationId, ticket }`, OPEN.

**Result.** Bulk: each id done or refused on its own, in the order sent; one out of scope fails as
a missing one. A new ticket: the operator is its creator, not its owner. Its `requesterName` is the
name the operator typed for an address, and none for an account: never the account's name.

**Who a seller may open a ticket for.** A marketplace seller's operator may name an account
(`userId`) only for one of the seller's people: somebody tied to it by what they did there
themselves, as the kernel's `personRelations` answer it (#306, `person-reach.ts`), such as an
invitation they accepted, a message they wrote to its helpdesk while signed in, or an order they
placed. An invitation still waiting, or a conversation in which only an operator wrote, ties nobody.
Anybody else, and an id that does not exist, get the same answer, so a seller cannot find out which
accounts exist or reach a stranger with a notification (#182 T1). An operator of the instance may name any account.

**If, and else.**

| What is different                                            | Answer                                                | What the person sees    | Next            |
| ------------------------------------------------------------ | ----------------------------------------------------- | ----------------------- | --------------- |
| Bulk: the action's verb missing                              | 403                                                   | No bulk action          | —               |
| Bulk: the params the action needs are missing                | 422 `helpdesk.bulk_params_invalid`                    | A client bug            | —               |
| Ticket: an unknown account, or one this seller does not know | 422 `helpdesk.requester_not_found`, one body for both | "No such customer here" | Use the address |
| Ticket: the same `clientMessageId` again                     | 200, the first ticket                                 | The same ticket         | —               |

**What else changes.** A guest address is stored as given and never matched to an account. A
public opening message is an answer to the requester, told as J2's public reply is (#182 C10).
Its team is told of the ticket at once, and with no team whoever may assign it is, but never the
operator who opened it (#340).

## Seen as a product

1. No mentions, custom fields or categories yet.
2. Spam does not block the sender: there is no block list yet.
3. Bulk has no undo; its results say what was done.

## Operations told here

| Operation                                                       | Journey | Scenario document                                                                                                |
| --------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| `POST /admin/helpdesk/conversations/{id}/claim`                 | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_claim.md)               |
| `POST /admin/helpdesk/conversations/{id}/release`               | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_release.md)             |
| `POST /admin/helpdesk/conversations/{id}/messages`              | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_messages.md)            |
| `POST /admin/helpdesk/conversations/{id}/attachments`           | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_attachments.md)         |
| `PATCH /admin/helpdesk/conversations/{id}/messages/{mid}`       | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/PATCH_admin_helpdesk_conversations_id_messages_mid.md)       |
| `POST /admin/helpdesk/conversations/{id}/assign`                | J3      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_assign.md)              |
| `PATCH /admin/helpdesk/conversations/{id}`                      | J4      | [scenario](../../endpoints/scenarios/admin-helpdesk/PATCH_admin_helpdesk_conversations_id.md)                    |
| `POST /admin/helpdesk/conversations/{id}/participants`          | J4      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_participants.md)        |
| `DELETE /admin/helpdesk/conversations/{id}/participants`        | J4      | [scenario](../../endpoints/scenarios/admin-helpdesk/DELETE_admin_helpdesk_conversations_id_participants.md)      |
| `POST /admin/helpdesk/conversations/{id}/spam`                  | J4      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_spam.md)                |
| `PATCH /admin/helpdesk/tickets/{conversationId}`                | J4      | [scenario](../../endpoints/scenarios/admin-helpdesk/PATCH_admin_helpdesk_tickets_conversationId.md)              |
| `POST /admin/helpdesk/conversations/{id}/messages/{mid}/redact` | J5      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_messages_mid_redact.md) |
| `POST /admin/helpdesk/conversations/bulk`                       | J6      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_bulk.md)                   |
| `POST /admin/helpdesk/tickets`                                  | J6      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_tickets.md)                              |
| `GET /admin/helpdesk/departments`                               | J3      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_departments.md)                           |
