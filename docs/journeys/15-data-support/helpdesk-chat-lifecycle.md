# The helpdesk chat: ending, idling out, reopening, transferring, becoming a ticket

What happens to a live chat once an agent has it (#183 D6, `livechat-technical.md` §4.5–4.6,
D-011 §1): the agent or the visitor ends it, the idle sweep ends a quiet one, a visitor who writes
again continues the same conversation, an agent hands it on, or the chat becomes a ticket. Starting a
chat and routing it are the widget's and routing's (D3, D5); taking and assigning by hand are in
[helpdesk-desk-writes.md](helpdesk-desk-writes.md).

## Who, and what must be true first

| Who                         | What they may do                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------- |
| Agent (`helpdesk:work`)     | End, transfer and convert the chat they serve                                           |
| Lead (`helpdesk:assign`)    | End and transfer anybody's chat in their scope, a queued one included                   |
| Visitor (the widget, D3)    | End their chat; write again after its end                                               |
| The system                  | Every minute: warn a quiet chat, end it, close a conversation past its reopen window    |
| `helpdesk:oversee@all_orgs` | Sees another organisation's chat; none of these writes (403 `cross_organization_write`) |

- A conversation has at most one chat session that has not ended; a session that ended never comes
  back: a message after the end opens a new session on the same conversation.
- A conversation with a ticket takes no new chat session.

## The map

```mermaid
stateDiagram-v2
  [*] --> QUEUED: visitor starts (D3)
  QUEUED --> ACTIVE: routed, claimed, transferred to an agent
  ACTIVE --> QUEUED: transferred to a team
  ACTIVE --> ACTIVE: transferred to an agent
  ACTIVE --> ENDED: agent / visitor / idle / converted
  QUEUED --> ENDED: agent (lead) / visitor / converted
  ENDED --> [*]
  note right of ENDED: within the reopen window a visitor's message opens a NEW session;\nafter it the conversation closes
```

## Journeys

### J1. The agent ends a chat

**Where they are.** The desk, in a live chat.

1. They end it → `POST /admin/helpdesk/conversations/{id}/end` → the conversation as read, with no
   live session.

**Result.** The session is ENDED (`endedBy: agent`), with `missed` when no agent wrote publicly in
it. The visitor sees "chat ended" (a public `chat_ended` event, the widget's cue for the rating
prompt). The conversation stays open, and its assignee stays who served it.

**If, and else.**

| What is different                           | Answer                             | What the person sees | Next              |
| ------------------------------------------- | ---------------------------------- | -------------------- | ----------------- |
| Somebody else's chat, without assign        | 409 `helpdesk.not_assigned_to_you` | Nothing ends         | Ask a lead        |
| Already ended, or never a chat              | 409 `helpdesk.chat_not_live`       | The chat as it is    | —                 |
| Another organisation's (`oversee@all_orgs`) | 403 `cross_organization_write`     | Read only            | Its own operators |
| Outside their scope                         | 404                                | Not found            | —                 |

**What else changes.** `helpdesk.chat.ended` in the audit log (session, `missed`).

**Order and time.** Under the conversation's lock, behind any message being written to it.

**Can it be taken back.** No; the visitor's next message within the reopen window continues the
conversation in a new session (J3), or the agent converts it (J5).

### J2. A chat goes quiet

**Where they are.** Nowhere: the sweep runs every minute (`helpdesk.chat-idle`).

1. Nobody has written for `helpdesk_chat_idle_minutes` less `helpdesk_chat_idle_warning_minutes`
   (25 by default) → the visitor gets a public `chat_idle_warning` event, once per quiet spell.
2. Nobody writes for the whole `helpdesk_chat_idle_minutes` (30) → the session ends `idle`, as J1.
3. `helpdesk_chat_reopen_minutes` (60) after a chat ended, with no ticket and no new session → the
   conversation closes: out of the open desk, onto the retention clock.

**If, and else.**

| What is different                                   | Answer                                         | What the person sees | Next              |
| --------------------------------------------------- | ---------------------------------------------- | -------------------- | ----------------- |
| Either side writes after the warning                | The clock restarts; a later spell warns again  | The chat goes on     | —                 |
| The visitor's message commits while the sweep waits | Read under the lock; the chat goes on          | Their message        | —                 |
| The sweep ends it first                             | The message lands after the end, on the thread | "Chat ended"         | J3                |
| A queued chat, nobody answering                     | Never idle                                     | The queue            | Routing (D5)      |
| The conversation has a ticket                       | Never closed by this sweep                     | —                    | The ticket's life |

**What else changes.** Nothing audited: the sweep's events are on the thread.

**Order and time.** Every minute; the warning and the end are idempotent across two sweeps. The
quiet clock is the requester's and the agent's last public message (and when an agent took it),
never the warning or a transfer's line. Each organisation's own timings, and the sweep reads only
the chats due by them: another organisation's chats not yet due, however many, hold up none of
these. At most 500 a pass; the rest the next minute.

**Can it be taken back.** A closed conversation is not reopened; the visitor starts a new one.

### J3. The visitor writes again after the end

**Where they are.** The widget, after "chat ended" (D3 calls the reopen before it appends).

1. Within `helpdesk_chat_reopen_minutes` → a new QUEUED session on the same conversation, with an
   internal `chat_reopened` event. If the agent who served it can take a chat now (under their
   limit: their own, else the team's, else 3), the session is ACTIVE with them; otherwise the
   conversation is taken back from them by the system and routed. A chat with **no team** takes the
   widget's only offered team, as a new chat does, and is routed there (#340); where the widget offers
   none or several it waits unrouted, and the online operators who may take it are told
   (`helpdesk.chat_waiting`).
2. After the window → no session; the message starts a new conversation (D3).

**If, and else.**

| What is different                     | Answer                          | Next                  |
| ------------------------------------- | ------------------------------- | --------------------- |
| A session that has not ended is there | That session, nothing new       | The message joins it  |
| Two reopens at once (two tabs)        | One new session, both answer it | —                     |
| The conversation has a ticket         | `ticket`                        | A reply on the ticket |
| The conversation is closed            | `closed`                        | A new conversation    |

### J4. The agent hands the chat on

**Where they are.** The desk, in a live chat.

1. The transfer dialog asks who can take it → `GET /admin/helpdesk/operators?conversationId={id}`
   (with `departmentId` for another team) → each operator who may work it there, with their status,
   presence, chats against their limit (`limitSource`: own, team or the default 3) and
   `takesChatNow`; for a team, `team.takesChatNow`. Those two flags are the transfer's own tests
   (`canTakeChat`, `teamCanTakeChat`), so a row the dialog greys is a 422 below, and one it offers
   is taken (#183).
2. To a colleague → `POST /admin/helpdesk/conversations/{id}/transfer` with `toAgentId` and a
   `note` → `{ transfer }`: ACTIVE with them.
3. Or to a team → the same with `toDepartmentId` → QUEUED in that team, unowned, routed (not back
   to the giver for ten minutes).

**Result.** The note is on the thread for the next agent (internal); the visitor sees "transferred"
(a public `chat_transferred` event, naming the team, never the agent).

**If, and else.**

| What is different                                                         | Answer                                                                            | What the person sees | Next           |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------- | -------------- |
| The colleague is offline, away, absent, at their limit                    | 422 `helpdesk.transfer_target_unavailable`                                        | The field marked     | Choose another |
| The colleague is at their limit and a lead wants them to have it anyway   | The lead assigns instead: `POST …/assign` does not count it for `helpdesk:assign` | Theirs               | —              |
| The picker: a conversation they cannot see; another organisation's team   | 404 (`helpdesk.conversation_not_found`, `department.not_found`)                   | Not found            | —              |
| The picker without `helpdesk:work` (configure or oversee alone)           | 403                                                                               | No dialog            | Ask for it     |
| Nobody on the team but the giver can take a chat                          | 422 `helpdesk.transfer_target_unavailable`                                        | The field marked     | Another team   |
| The team is inactive                                                      | 422                                                                               | The field marked     | Another team   |
| The colleague cannot work it in that team                                 | 422 `helpdesk.transfer_target_unavailable`                                        | The field marked     | —              |
| Not their chat, without assign; or their second transfer racing the first | 409 `helpdesk.not_assigned_to_you`                                                | Refreshed chat       | —              |
| Nothing live                                                              | 409 `helpdesk.chat_not_live`                                                      | —                    | —              |
| A chat being offered (accept mode, later)                                 | 409 `helpdesk.chat_transfer_refused`                                              | —                    | Wait           |

**What else changes.** `helpdesk.conversation.assigned` and `helpdesk.conversation.transferred` in
the audit log, neither with the note.

**Order and time.** Availability is read before the transaction (presence is Redis); the rest
under the conversation's lock. The picker is a reading of the same tests a moment earlier: an operator
who goes away between the two is the 422, which still names the field.

**The limit.** The transfer counts the limit routing and a claim count (`chatRoomsOf`): the
operator's own, else that of the team the chat goes to (`toDepartmentId`, else the conversation's),
else 3. With none of their own, the team's holds: at it the transfer is the 422 above. An own limit
above the team's wins. The picker shows that same limit, so a row shown full is never
`takesChatNow`. Before, one setting meant three things: with no limit of their own an
operator was full for routing and a claim at the team's limit, yet a transfer counted none; that is
gone. A lead (`helpdesk:assign`) who means to go past the limit assigns (`POST …/assign`), a deliberate
act that does not count it. The same route is no way past it for the agent: handing over the chat they
serve, they meet this test there too.

**Can it be taken back.** Transfer it again.

### J5. The chat becomes a ticket

**Where they are.** The desk, in a chat that needs a follow-up.

1. They convert it → `POST /admin/helpdesk/conversations/{id}/convert-to-ticket` with a `subject`
   and an optional `priority` → 201, the conversation with its ticket.

**Result.** A ticket (numbered next, OPEN, source `chat`) on the same conversation; no message
copied. A live session ends `converted`; the visitor sees "we'll follow up" (a public
`chat_converted` event with the number). From then on the visitor's messages are replies on the
ticket.

**If, and else.**

| What is different                          | Answer                               | Next              |
| ------------------------------------------ | ------------------------------------ | ----------------- |
| The chat already ended (within its window) | 201, converted all the same          | —                 |
| Ended while the conversion waited          | 201; the end keeps its own `endedBy` | —                 |
| A ticket already                           | 409 `helpdesk.ticket_exists`         | Work the ticket   |
| The conversation is closed                 | 409 `helpdesk.closed_read_only`      | Open a new ticket |
| Somebody else's live chat, without assign  | 409 `helpdesk.not_assigned_to_you`   | Ask a lead        |

**What else changes.** `helpdesk.conversation.converted_to_ticket` in the audit log; the ticket's
NEW → OPEN move written as an internal event.

**Can it be taken back.** No: a conversation keeps its ticket.

## Seen as a product

1. An ended chat stays in the agent's open desk until its reopen window passes (60 minutes by
   default), then closes.
2. Capacity is one limit everywhere a chat is handed to somebody: the agent's own
   `maxConcurrentChats`, else the team's, else 3 (D5's `chatRoomsOf`). Routing, a claim, a transfer
   and a reopen count it; a lead's assignment does not.
3. No accept step for an agent-to-agent transfer yet; it is ACTIVE with them at once.
4. The visitor's side (ending, writing again) is the widget's (D3); this lane gives it the services.

## Operations told here

| Operation                                                   | Journey | Scenario document                                                                                              |
| ----------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `POST /admin/helpdesk/conversations/{id}/end`               | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_end.md)               |
| `POST /admin/helpdesk/conversations/{id}/transfer`          | J4      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_transfer.md)          |
| `GET /admin/helpdesk/operators`                             | J4      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_operators.md)                           |
| `POST /admin/helpdesk/conversations/{id}/convert-to-ticket` | J5      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_conversations_id_convert-to-ticket.md) |
