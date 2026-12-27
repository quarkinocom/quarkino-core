# A requester's own helpdesk tickets

A signed-in person asks the team behind a shop for help, follows the answer, replies, sends a file
and says when it is solved. The helpdesk is an opt-in module (`helpdesk`, D-011); this file is the
requester's side of it (#182 C6). The operator's side is the panel's.

## Who, and what must be true first

- **A signed-in customer.** No capability: every operation here is about the caller's own tickets.
- The module `helpdesk` is composed and the feature `helpdesk_tickets` is on; otherwise every route
  answers 404.
- To write about an order, the order must be the caller's. The helpdesk asks the kernel's
  `kernel.references.orders` port, which commerce answers; with commerce off, no order resolves.
- Files go under the upload policy `helpdesk_attachment` (private; JPEG, PNG, WebP, PDF; 10 MB),
  which the reference sync writes.

## The map

```mermaid
flowchart LR
  open[Open a ticket] --> thread[Read the thread]
  thread --> reply[Reply, with files]
  reply --> thread
  thread --> solve[Mark it solved]
  solve -->|a reply| reopen[Open again]
  reopen --> thread
  closed[Closed by the team] -->|reply| refused[409 read-only: open a new ticket from it]
```

## Journeys

### J1. Ask the shop for help, about an order or not

**Where they are.** The help page, or an order's page with "contact the seller".

1. They write a subject and a message → `POST /me/helpdesk/tickets` with `clientMessageId` (a UUID
   the client keeps for this send), and `source: {type: "order", id}` from an order page → 201 with
   the ticket: `number`, `status: open`, `organization`, `lastSeq: 1`, `unread: 0`.
2. The help page lists their tickets → `GET /me/helpdesk/tickets` (optionally `?status=`), every
   organisation's, newest activity first, with `total`, `page` and `pageSize`.
3. They open one → `GET /me/helpdesk/tickets/{id}`.

**Result.** A conversation on the `portal` channel with the caller's account as requester, its first
public message, and a ticket NEW; with an order, in the order's organisation with the order as its
source, else in the storefront's organisation (the root without a storefront key).

**If, and else.**

| What is different                                            | Answer                                                     | What they see                     | Next                           |
| ------------------------------------------------------------ | ---------------------------------------------------------- | --------------------------------- | ------------------------------ |
| The same `clientMessageId` again                             | 200, the first ticket                                      | The same ticket                   | Nothing to do                  |
| The key was used by another account                          | 409 `helpdesk.message_id_taken`                            | "Already used"                    | Send again with a new key      |
| Another person's order, or none                              | 404 `order.not_found`, the same body                       | "Order not found"                 | Open a ticket without a source |
| Another person's ticket id                                   | 404 `helpdesk.conversation_not_found`                      | "Not found", as for a typo        | **Dead end**, by design        |
| A closed ticket of theirs as `source` `{type: "ticket", id}` | 201, in that ticket's organisation, `followUpOf` naming it | The new ticket, linked to the old | —                              |
| That ticket is not closed                                    | 409 `helpdesk.follow_up_not_closed`; nothing opened        | "Still open: write there"         | Reply on it (J2)               |
| An empty subject                                             | 400 `REQUEST_VALIDATION`                                   | The field marked                  | Fill it                        |
| More than ten openings in ten minutes                        | 429                                                        | "Try again later"                 | Wait                           |

**What else changes.** The message is published to the conversation's realtime topics after the
commit (the republish sweep retries a failed publish). The requester's inbox gets a row
acknowledging the ticket (`helpdesk.ticket_received`, inbox only: its email is a guest's link,
#182 C10); no email goes to a signed-in requester here. A ticket opened here has no team, so whoever
may assign conversations in its organisation (`helpdesk:assign`) and sees the unrouted ones is told of
it by `helpdesk.unrouted_waiting` (#340), from the worker: one inbox row for the ticket, and a push.

**Order and time.** Two sends with one key at once open one ticket: the loser meets the unique index
and is answered the winner's ticket.

**Can it be taken back.** No; a ticket is not deleted by its requester.

### J2. Follow the answer, reply, send a file

**Where they are.** The ticket's page.

1. The thread → `GET /me/helpdesk/tickets/{id}/messages` → the public messages by `seq` (1, 2, …
   with no gap), each with its author (`requester`, `agent` by display name, `system`) and its files.
   `afterSeq` pages forward; `beforeSeq` scrolls back.
2. They mark what they have read → `POST /me/helpdesk/tickets/{id}/receipts` `{readSeq}` → the read
   place recorded (never lowered, clamped to the thread). It also says the page is open, for 75 s: while
   it is on screen the page sends its last receipt again every 30 s.
3. They attach a file → `POST /me/helpdesk/tickets/{id}/attachments` (multipart `file`) → 201
   `{id, name, size, mime, state}`.
4. They reply with it → `POST /me/helpdesk/tickets/{id}/messages` `{body, clientMessageId,
attachmentIds}` → 201 with the message, its file listed.
5. They open a file → `GET /me/helpdesk/attachments/{id}/link` → a signed link for a few minutes,
   opened without a session.
6. While the page is open, the answer arrives by itself → subscribe `helpdesk.thread:<id>`
   ([real-time](../../realtime.md#the-helpdesk)): each public message as `message` (the same view
   as step 1, `seq` its place, not dense: a status notice takes a number and is not a message here),
   a redacted one again as `message_updated` with no body, and the status as `ticket`. Nobody
   else's account is let in, and no note or internal event is ever said there. After a reconnect with the cursor it hands over what
   was missed; after `rt.reset`, step 1 again with `afterSeq`.

**Result.** The reply is the next public message; a ticket awaiting the requester, on hold or
solved is open again (from solved, `reopenCount` goes up and `solvedAt` is cleared).

**If, and else.**

| What is different                                   | Answer                          | What they see           | Next                                     |
| --------------------------------------------------- | ------------------------------- | ----------------------- | ---------------------------------------- |
| The ticket is closed                                | 409 `helpdesk.closed_read_only` | "This ticket is closed" | Open a new ticket from it (J1, `source`) |
| A file not uploaded to this ticket, or sent already | 422 `attachmentIds`             | "Upload it again"       | Upload and send again                    |
| A file type the policy refuses                      | 422 `upload.type_not_allowed`   | The refusal             | Another file                             |
| A file on an operator's note, or another's          | 404                             | "Not found"             | **Dead end**, by design                  |
| The same `clientMessageId` again                    | 200, the stored message         | The message once        | Nothing                                  |

**What else changes.** The file's upload intent is spent in the reply's transaction. A file not yet
scanned is listed as `pending`; an infected one is never listed. The ticket's assignee is told by
push (`helpdesk.requester_replied`, #182 C10); while nobody owns it, its team's members who can work
it are, at most once a minute each, from the worker (`helpdesk.notify-team`, one job per message,
read again when it runs: a ticket taken meanwhile tells its team nothing). With no team either, whoever
may assign it is told, on the same terms (`helpdesk.unrouted_waiting`, #340). Nobody with the conversation open is pushed. An agent's answer
reaches the requester by push at once, unless they have the page open (#340), and by email after `helpdesk_email_delay_seconds`, up to
three answers in one email; a receipt (step 2) that covers them means no email.

**Order and time.** A retried reply is answered before the ticket moves, and if two race, the
append's unique index rolls the loser back, its ticket event with it: a retry never reopens twice.
A signed file link is checked again when opened; a file moved onto a note since stops opening,
and so does a file whose message the team redacted: a redaction takes the message's files with it,
and the thread lists them no more (`message_updated` says so, with `attachments: []`).

**Can it be taken back.** No; a sent message stays.

### J3. Say it is solved

1. → `POST /me/helpdesk/tickets/{id}/solve` → 200, `status: solved`, `solvedAt` set. Again → the
   same answer. A closed ticket → 409.

**What else changes.** After the commit an open desk is told the new status (`desk.ticket`), and the
requester's other tabs theirs (`thread.ticket`). A reply that reopens the ticket (J2) says the same;
a reply to a ticket that was already open moves nothing and says no ticket event.

**Can it be taken back.** Yes: a reply reopens it (J2).

## Seen as a product

1. **Fixed (#340):** a ticket opened from a closed one names it as its `source`, and each names the
   other: `followUpOf` and `followUps` here, `related` on the desk.
2. **Fixed (C4):** the conversation's `isOpen` is written when its ticket closes (`closeConversation`, src/repositories/helpdesk/ticket.repository.ts), by an operator or by the clock. The requester routes leave it alone, so a requester's "solved" does not make the ticket read-only to operators.
3. Attachments on the first message of a ticket are not offered; the requester sends them in a
   reply.
4. Their tickets are in their copy (`support`, `POST /me/data-export`): each ticket's number, subject and
   status, its public thread with each file by name, type, size and its own link, and its chats;
   never a note. Erasing the account closes what is still open and blanks what they wrote (#182 C12,
   [copy and erasure](../00-whole-journeys/data-copy-and-erasure.md)).

## Operations told here

| Operation                                    | Journey | Scenario document                                                                         |
| -------------------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `GET /me/helpdesk/tickets`                   | J1      | [scenario](../../endpoints/scenarios/helpdesk/GET_me_helpdesk_tickets.md)                 |
| `POST /me/helpdesk/tickets`                  | J1      | [scenario](../../endpoints/scenarios/helpdesk/POST_me_helpdesk_tickets.md)                |
| `GET /me/helpdesk/tickets/{id}`              | J1      | [scenario](../../endpoints/scenarios/helpdesk/GET_me_helpdesk_tickets_id.md)              |
| `GET /me/helpdesk/tickets/{id}/messages`     | J2      | [scenario](../../endpoints/scenarios/helpdesk/GET_me_helpdesk_tickets_id_messages.md)     |
| `POST /me/helpdesk/tickets/{id}/messages`    | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_me_helpdesk_tickets_id_messages.md)    |
| `POST /me/helpdesk/tickets/{id}/receipts`    | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_me_helpdesk_tickets_id_receipts.md)    |
| `POST /me/helpdesk/tickets/{id}/attachments` | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_me_helpdesk_tickets_id_attachments.md) |
| `GET /me/helpdesk/attachments/{id}/link`     | J2      | [scenario](../../endpoints/scenarios/helpdesk/GET_me_helpdesk_attachments_id_link.md)     |
| `POST /me/helpdesk/tickets/{id}/solve`       | J3      | [scenario](../../endpoints/scenarios/helpdesk/POST_me_helpdesk_tickets_id_solve.md)       |
