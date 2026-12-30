# The helpdesk desk: what an operator reads

An organisation's support operators work the conversations people opened with it: tickets and
live chats, in one thread each, with internal notes beside the public messages. This file tells
what an operator reads at the desk (#182 C5a, D-011 §9.1): the queues, their badges, one
conversation, its thread, and the two small writes that say what the operator has read and is
looking at, and the live signal that they are typing. Answering, assigning, tagging and the rest of what an operator writes are told in
[helpdesk-desk-writes.md](helpdesk-desk-writes.md) (C5b).

For a client other than the panel, [the operator API handbook](../../helpdesk-operator-api.md)
gathers the desk's reads and writes, the stream kinds and catch-up, presence, routing, the refusals and
the scope rules in one place.

## Who, and what must be true first

| Who                             | What they reach                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Agent (`helpdesk:work`)         | The conversations of their teams, the unrouted ones (unless the organisation keeps them to leads), and their own |
| Lead of a team                  | The same, and the unrouted ones when `helpdesk_unrouted_visible_to` is `leads`                                   |
| Overseer (`helpdesk:oversee`)   | Every conversation of the acting organisation; with `@all_orgs`, of every organisation                           |
| Operator with an `@own` grant   | Only what is assigned to them                                                                                    |
| Anybody else in the back office | Nothing: 403 on every route, even on a conversation assigned to them                                             |

- The `helpdesk` module is opt-in: where `QUARKINO_MODULES` does not name it, these paths do not
  exist (404).
- The acting organisation is the one `X-Organization` names. A conversation outside what the
  operator may see answers exactly as one that does not exist: 404 `helpdesk.conversation_not_found`.
- Teams are the kernel's [departments](../03-governance/departments.md); a suspended membership or a
  deactivated team gives no reach on the next request.

## The map

```mermaid
flowchart TD
  C["Counts: the badges"] --> L["A queue: mine, unassigned, department, all"]
  L --> D["One conversation: ticket, chat, requester"]
  D --> M["Its thread, notes included"]
  M -->|"as it is shown"| R["Receipt: readSeq"]
  R -->|"unread falls"| L
  D -->|"while open, every few seconds"| P["Presence: viewing, typing"]
  P -->|"on closing it"| X["Presence: left"]
  D -->|"while they type"| T["Typing: reply or note"]
  P -.->|"live, kept nowhere"| V["Colleagues and the requester see who is looking"]
  T -.->|"live, kept nowhere"| V
```

## Journeys

### J1. See what is waiting, and pick a queue

**Where they are.** The desk, just opened in an organisation.

1. The badges → `GET /admin/helpdesk/conversations/counts` → `{ mine, unassigned, department, all,
byDepartment, chatsWaiting }`, each over open conversations the operator may see.
2. A queue → `GET /admin/helpdesk/conversations?view=unassigned&isOpen=true` → a page of rows, each
   with its ticket summary, the chat session that has not ended, the assignee by name, the last
   public preview and the operator's own `unread`. Filters (`departmentId`, `assigneeId`, `tag`,
   `channel`, `kind`, `status`, `priority`, `sessionState`, `q`) narrow the page.

**Result.** The operator sees each queue's size and its rows; each badge equals the total of the
list's view of the same name with `isOpen=true`.

**If, and else.**

| What is different                                | Answer                           | What the person sees                 | Next               |
| ------------------------------------------------ | -------------------------------- | ------------------------------------ | ------------------ |
| A filter names another team or another person    | 200, an empty page               | "Nothing here"                       | Clear the filter   |
| The organisation keeps the unrouted to its leads | 200, without them                | The unassigned badge leaves them out | A lead routes them |
| The operator has neither `work` nor `oversee`    | 403 `FORBIDDEN`                  | No desk                              | Ask for the role   |
| The module is not on this instance               | 404                              | No desk in the menu                  | —                  |
| A conversation with no public message yet        | 200, last under the default sort | At the bottom                        | —                  |

**What else changes.** Nothing, in the acting organisation. With `helpdesk:oversee@all_orgs`, held
by an operator of the instance (acting at the root), both span every organisation, and each request writes one audit entry naming the scope
(`authz.cross_organization_read`, `read: list` or `counts`), never one per conversation.

**Order and time.** The badges are read live, not cached. Between two reads a conversation may be
claimed by a colleague and leave `unassigned`; the panel re-reads the counts and the list after a
realtime reset.

**Can it be taken back.** Nothing to take back.

### J2. Open a conversation and read it

**Where they are.** A queue, on a row.

1. The conversation → `GET /admin/helpdesk/conversations/{id}` → the conversation, its ticket or
   null, its chat session that has not ended or null, and the requester panel (name, email, phone,
   locale and how many other conversations of theirs the operator may see). The panel shows what
   the conversation holds: what the person gave this organisation when they wrote. An operator of
   the instance (acting at the root, or with `helpdesk:oversee@all_orgs`) also sees the person's
   account fill what is missing; a seller's operator in a marketplace never sees the account.
   `requester.identity` says who vouches for the name and email shown: `account`, `site` (a `jwt`
   widget's site user, named by its token) or `typed`, the weaker of the two, so a chat typed
   at a pre-chat form and linked by a later sign-in still reads `typed` beside its `userId`.
   The list and the conversation call the requester what the panel does (`requesterName`): the name
   they gave, else their site's, else, for an operator of the instance, their account's. The realtime
   summary, search, a push and a canned reply stop at the site's, for they have no one reader to ask. None carries an `identity`:
   the operator judges who wrote in the conversation itself, so the panel draws no mark on a list row.
2. The thread → `GET /admin/helpdesk/conversations/{id}/messages` → the newest 50 by `seq`, oldest
   first, notes marked `INTERNAL`, with `lastSeq` and `hasMore`. An operator's message names them
   (`author`); a requester's message has `author: null`, and the panel names them by the
   conversation's `requesterName`. Scrolling back → `?beforeSeq=<first shown>`; after a
   reconnect → `?afterSeq=<last seen>` until `hasMore` is false. Each message carries its files
   (`attachments`: `id`, `name`, `size`, `mime`, `state`), as the requester's thread lists them:
   `pending` until the scan clears one, an infected one never listed. A note's files are listed
   beside the note, for the desk alone.
   Opening one → `GET …/attachments/{attachmentId}/link` → a signed link (`url`, `expiresAt`,
   `expiresInSeconds`, `variant`), good for a few minutes (`media_private_link_ttl_seconds`), which
   opens without a session. A note's file opens here; the requester never reaches it. The link
   is asked again when it is opened: an operator who has left the team, lost the assignment or
   had their membership suspended since gets the 404 of a dead link, and so does anyone once the
   message is redacted, whose files go with its text ([desk writes](helpdesk-desk-writes.md), J5).
3. As the thread is shown → `POST …/receipts { readSeq: <last shown> }` → 204.
4. While it is open, it stays current by itself → subscribe `helpdesk.desk:<id>`, beside their
   `helpdesk.agent:<org id>_<their id>` and one `helpdesk.queue:<team id>` per team
   ([real-time](../../realtime.md#the-helpdesk)): every message, notes included, as `message` by
   `seq`, a requester's with `author: null` as on REST, with its files as REST lists them; who has it and its tags as `conversation`;
   the ticket as `ticket`. They are let in by the
   same rule as step 1, in the conversation's organisation: what step 1 answers 404 the socket
   refuses (`rt.denied`), and a grant taken away loses the topic within 90 s.

**Result.** The operator's `readSeq` is the last `seq` shown; the row's `unread` and the
conversation's fall to what came after it.

**If, and else.**

| What is different                               | Answer                                | What the person sees                                                           | Next              |
| ----------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------ | ----------------- |
| Another team's, another organisation's, or gone | 404 `helpdesk.conversation_not_found` | "Not found"                                                                    | Back to the queue |
| A `readSeq` older than the one stored           | 204, nothing lowered                  | Nothing changes                                                                | —                 |
| A `readSeq` past the last message               | 204, held at `lastSeq`                | Nothing changes                                                                | —                 |
| A `limit` over 100                              | 400 `REQUEST_VALIDATION`              | —                                                                              | A client bug      |
| A file not yet scanned, or found infected       | 404 `media.media_not_found`           | The file stays marked "being checked", or is not listed at all                 | Wait for the scan |
| A file of another conversation, or none         | 404 `media.media_not_found`           | "Not found"                                                                    | —                 |
| A file link opened after access was withdrawn   | 404 `media.private_link_invalid`      | "This link has expired"                                                        | Back to the queue |
| A seller's operator, a signed-in customer       | 200, the conversation's own details   | The name the customer gave; no email or phone unless they gave this seller one | —                 |
| An operator of the instance, the same customer  | 200, the account behind the gaps      | The account's email, phone and language                                        | —                 |

**What else changes.** One read-state row of the operator's own, and no event. Opening or reading
another organisation's conversation through `helpdesk:oversee@all_orgs` writes one audit entry per
request, naming the conversation and its organisation (D-011 §8.1); a read in the acting
organisation writes none. A link to one of that conversation's files writes one more, `read:
attachment`; opening the link writes nothing more.

**Order and time.** Two tabs posting receipts at once leave the higher one. A colleague's receipt
never moves this operator's `unread`.

**Can it be taken back.** A receipt only rises; there is no "mark unread" yet.

### J3. Say that they are looking, and that they have left

**Where they are.** A conversation, open.

1. While it is open, every few seconds → `POST …/presence { state: "viewing" }`, or `"typing"` while
   they type → 204.
2. On closing it → `POST …/presence { state: "left" }` → 204.

**Result.** Their state is held for 30 s in Redis, never in the database; `left` removes it at once.
Each post also says the whole set of who has the conversation open, live and kept nowhere (#183 D7):

- to the colleagues on its desk (`helpdesk.deskLive` `viewers { viewing: [userId], typing: [userId] }`),
  for the collision warning;
- to its signed-in requester (`helpdesk.threadLive` `viewers { agents: [{ name }] }`), by the display
  name the thread's messages carry and nothing else: no id, and no "typing", since a presence
  `typing` does not say whether it is the reply or a note.

Push suppression reads the same hash.

**If, and else.**

| What is different                        | Answer                                     | What the person sees | Next          |
| ---------------------------------------- | ------------------------------------------ | -------------------- | ------------- |
| Two posts within 2 s on one conversation | 429 `helpdesk.rate_limited`, `Retry-After` | Nothing              | The next tick |
| `left` right after `viewing`             | 204, never refused                         | Nothing              | —             |
| Redis is away                            | 204, nothing held                          | Nobody sees them     | —             |
| The realtime layer is off                | 204, held, nothing said                    | Nobody is told       | —             |

**What else changes.** Nothing stored. The `viewers` events are live: a reconnect replays none, and
nothing is said when a field lapses, so a client treats each `viewers` as the whole set and drops it
30 s after the last one.

**Order and time.** A state not posted again lapses after 30 s: a closed laptop shows nobody. The
next post by anyone says the set without them.

**Can it be taken back.** `left`.

### J4. Say that they are typing

**Where they are.** A conversation, open, the composer in front of them.

1. As they type, at most every 2 s → `POST …/typing { active: true, target: "reply" | "note" }` → 204.
2. When they stop, send, or switch to the other composer → `POST …/typing { active: false, target }`
   → 204.

**Result.** Said live and kept nowhere (#183 D7, D-011 K4): not in the database, not in a topic's log.

- The colleagues on its desk are told `helpdesk.deskLive` `typing { side: "agent", userId, active,
target }`.
- For `target: "reply"` only, its signed-in requester is told `helpdesk.threadLive` `typing { side:
"agent", active, name }`, by display name. A note's typing reaches the desk and nobody else.
- A requester's own typing (the widget's route, D3) reaches the desk as `typing { side: "requester",
userId: null, target: "reply" }`.

**If, and else.**

| What is different                                      | Answer                                              | What the person sees         | Next              |
| ------------------------------------------------------ | --------------------------------------------------- | ---------------------------- | ----------------- |
| A second `active: true` within 2 s                     | 429 `helpdesk.typing_too_frequent`, `Retry-After`   | Nothing: the indicator holds | The next tick     |
| `active: false` right after `active: true`             | 204, never refused                                  | Nothing                      | —                 |
| No `target`, or one that is not `reply` or `note`      | 400 `REQUEST_VALIDATION` on `target`                | Nothing                      | Fix the client    |
| Another team's or organisation's, or a missing one     | 404 `helpdesk.conversation_not_found`; nothing said | "Not found"                  | Back to the queue |
| The realtime layer, or the requester's feature, is off | 204; nothing said on that side                      | Nobody is told               | —                 |

**What else changes.** Nothing stored. `target` is required, so a client that forgets it never tells
the requester of a note.

**Order and time.** A client lapses an indicator it has not been told again within a few seconds,
so a closed tab does not leave a typist on the other side.

**Can it be taken back.** `active: false`.

## Seen as a product

1. The badges have no `mentioned` and no `slaAtRisk` yet: mentions and SLA are later steps.
2. There is no "mark as unread"; a receipt only rises.
3. A seller's operator cannot see a customer's account email or phone, even when the customer
   wrote without giving one: the account is the instance's (#182 T1). Contact details a seller
   holds on its own orders do not reach the panel yet: the kernel's order port carries none.
4. The detail says whether the reader follows it (`conversation.following`), and does not list the
   participants or who is viewing. Following answers the participants
   ([helpdesk-desk-writes.md](helpdesk-desk-writes.md), J4); who is viewing is said live (J3), not
   read, so a desk opened between two posts learns it at the next one, within 2 s to 30 s.
5. There is no typing preview ("sneak peek") of the requester's text: the design gives it a per
   organisation setting, which does not exist yet.
6. A ticket can close without an operator: when its requester's account is erased (`requester_erased`,
   #182 C12), and an open guest conversation, answered or not, is purged by the retention backstop once
   its last public message is older than `helpdesk_retention_days`, after a notice to the organisation's
   ops inbox 30 days before. A reply restarts its clock; only closing it moves it to the closed clock,
   so a ticket left open after an answer still goes in the end.

7. The back office's search box finds a conversation by ticket number, subject, requester name and
   the email or phone the conversation holds, and the dashboard shows the badges as tiles (#182 C13,
   [panel-shell.md](../04-instance/panel-shell.md) J3, [dashboard.md](../04-instance/dashboard.md)).
   A seller's operator finds nobody by an address the seller was not given.

## Operations told here

| Operation                                                                | Journey | Scenario document                                                                                                         |
| ------------------------------------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/helpdesk/conversations/counts`                               | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_conversations_counts.md)                           |
| `GET /admin/helpdesk/conversations`                                      | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_conversations.md)                                  |
| `GET /admin/helpdesk/conversations/{id}`                                 | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_conversations_id.md)                               |
| `GET /admin/helpdesk/conversations/{id}/messages`                        | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_conversations_id_messages.md)                      |
| `GET /admin/helpdesk/conversations/{id}/attachments/{attachmentId}/link` | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_conversations_id_attachments_attachmentId_link.md) |
| `POST /admin/helpdesk/conversations/{id}/receipts`                       | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_receipts.md)                     |
| `POST /admin/helpdesk/conversations/{id}/presence`                       | J3      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_presence.md)                     |
| `POST /admin/helpdesk/conversations/{id}/typing`                         | J4      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_typing.md)                       |
