# The helpdesk's operator API

For anyone building an operator client of the helpdesk: the admin panel, a desktop app, a mobile app
for agents, a bot that works a queue. It tells, in one place, what the desk reads and writes, how to
stay live and catch up, how an operator says they are there, how conversations are handed out, the
refusals a client must handle, and the rules of who sees what.

It describes the API as built (D-011, #182). Where it and the OpenAPI document (`GET /docs/json`)
disagree on a shape, the document is right. The journeys tell each operation step by step, refusals
included: [the desk's reads](journeys/15-data-support/helpdesk-desk.md),
[its writes](journeys/15-data-support/helpdesk-desk-writes.md) and
[routing](journeys/15-data-support/helpdesk-routing.md). The panel's screens are in
[admin-panel/screens.md](admin-panel/screens.md#helpdesk-desk).

The helpdesk is an **opt-in module**: an instance has it only where `QUARKINO_MODULES` names it.
Where it is not composed, none of the routes below exist (404), the stream kinds are unknown, and the
search box and the dashboard have no helpdesk in them.

## Signing in and acting in an organisation

An operator client is a back-office client. It signs in as the panel does (`POST /admin/auth/login`,
a cookie session; see [authorization.md](authorization.md)) and sends `X-Organization: <key>` to act
in one organisation. Without the header the account acts at the root organisation when it is a
member there, or in its only organisation. `GET /me/organizations` lists the ones it may switch to.

Everything an operator may see or do is decided **in the acting organisation, from their membership
there**: the role held in that organisation, never the account's role elsewhere.

## Who sees what

### Capabilities

| Capability           | What it adds                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `helpdesk:work`      | Work the queues of one's teams and what is assigned to one: read, reply, note, claim, release, a ticket's status |
| `helpdesk:assign`    | Give a conversation to somebody, or move it to another team, within what one sees                                |
| `helpdesk:oversee`   | See every conversation of the acting organisation                                                                |
| `helpdesk:configure` | The teams' helpdesk settings, an operator's own chat limit, shared canned replies and the chat widgets           |
| `helpdesk:moderate`  | Redact a message, mark spam; list, ban and lift the widget's visitors' bans                                      |
| `helpdesk:reports`   | Metrics over what one sees (later steps)                                                                         |

The kernel's system roles `support_agent` (work) and `support_lead` (everything but configure) hold
them. A grant scoped `@own` adds nothing: what is assigned to an operator is theirs to see anyway.

### The one predicate

Every read, count, search, tile and stream audience asks the same question of a conversation:

```
visible :=  (conversation.organization = acting organisation, or the operator oversees every organisation)
        AND (  the operator oversees
            OR it is assigned to the operator
            OR ( the operator works the desk
                 AND ( it is routed to one of their teams
                    OR it is routed to no team, and the organisation lets agents see those ) ) )
```

- **Teams** are the kernel's departments (`/admin/departments`). A deactivated team, an expired or
  suspended membership, or a suspended organisation gives no place, on the next request.
- **Unrouted** conversations are seen by every agent unless the organisation's setting
  `helpdesk_unrouted_visible_to` is `leads`; then only a team's leads (and overseers) see them.
- **Every organisation** is reached only by `helpdesk:oversee@all_orgs` held **acting at the root**.
  The same grant held through an organisation's role is that organisation's `oversee`. Every read of
  another organisation's conversation by such an operator is audited (one row per detail or thread
  read, one per list or count).
- **Out of scope is "not found".** A conversation the operator may not see answers exactly as one
  that does not exist: 404 `helpdesk.conversation_not_found`. Never show "no access"; show "not
  found". A filter for another team's id or another person's assignee answers an empty page, never a 403.

### The marketplace rule: an organisation sees its own customers

On an instance with many organisations (a marketplace), a customer's account is the instance's, and
an organisation's operators see only what the customer gave **that** organisation:

- **The requester panel** (`GET …/conversations/{id}` → `requester`) shows the name, email, phone and
  language written on the conversation: what the person gave this organisation when they wrote. A
  portal ticket opened from a signed-in account carries the name it was opened under and no email
  or phone; the client must not offer "email the customer" where `email` is null.
- **A requester's message** has `author: null`, on REST and on the stream: name it by the
  conversation's `requesterName`. For an organisation's operator that is what the requester typed, else the
  name their site gave for them (a `jwt` widget), and never an account's: null where only the account has one.
- **Opening a ticket for somebody** (`POST /admin/helpdesk/tickets` with `requester.userId`) is
  allowed only for a customer the organisation already knows: one who wrote as the requester in one
  of its conversations, or who accepted an invitation into it. Any other id is the 422
  `helpdesk.requester_not_found` of an id that does not exist.
- **The search box** matches an email or a phone only where the organisation's own conversation
  holds it. An address that belongs to an account elsewhere, or to another organisation's customer,
  answers byte for byte as an address nobody holds: the search never confirms that a person exists.
- **Earlier conversations** in the requester panel count only the operator's own visible ones.

An operator who **speaks for the instance** (acting at the root, or holding the grant `:all_orgs`
there) sees the account as the instance holds it: its name, email, phone and language fill a field
the conversation left empty, the search matches the account's name, email and phone, and they may
open a ticket for any existing account. A shop of one organisation is always in this case.

## The desk's reads

All under `/admin/helpdesk`. The list's filters only narrow.

| Operation                                                                | Permission                                        | What it answers                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/helpdesk/conversations`                                      | `helpdesk_conversations.list`                     | `{ conversations, total, page, pageSize }`. `view=mine\|unassigned\|department\|all`, `isOpen`, `departmentId`, `assigneeId`, `channel`, `tag`, `kind`, `status`, `priority`, `sessionState`, `q`, sort, dates                                                                                                                                             |
| `GET /admin/helpdesk/conversations/counts`                               | `helpdesk_conversations.list`                     | `{ mine, unassigned, department, all, byDepartment, chatsWaiting }`: each the open total of its view                                                                                                                                                                                                                                                       |
| `GET /admin/helpdesk/conversations/{id}`                                 | `helpdesk_conversations.view`                     | `{ conversation, ticket, related, session, requester }`. `related` (#340): `followUpOf` and `followUps`, each `{ conversationId, number }` and only where the caller sees it. Operators appear as `{ id, firstName, lastName }` only. `requester.identity` (`account`, `site`, `typed`) says who vouches for the name and email shown                      |
| `GET /admin/helpdesk/conversations/{id}/messages`                        | `helpdesk_conversations.view`                     | `{ messages, lastSeq, hasMore }`, by `seq`, notes included. `afterSeq` to catch up, `beforeSeq` to scroll back, at most 100 a page. Each message carries its files, `attachments` `{ id, name, size, mime, state }`                                                                                                                                        |
| `GET /admin/helpdesk/conversations/{id}/attachments/{attachmentId}/link` | `helpdesk_conversations.view`                     | `{ url, expiresAt, expiresInSeconds, variant }`: a signed link, good for a few minutes, to one file of the conversation, a note's included. Open `url` at once, without a session; ask again on every click                                                                                                                                                |
| `GET /admin/helpdesk/me`                                                 | `helpdesk_conversations.view`                     | The operator's own desk state: `{ agent: { status, present, …, chat: { load, own, limit, limitSource }, departments: [{ …, chat }] }, heartbeat: { intervalSeconds } }`                                                                                                                                                                                    |
| `GET /admin/helpdesk/departments`                                        | `helpdesk_conversations.list` and `helpdesk:work` | `{ departments: [{ id, name }] }`: the active teams a conversation may be moved to, `name` by locale                                                                                                                                                                                                                                                       |
| `GET /admin/helpdesk/operators`                                          | `helpdesk_conversations.list` and `helpdesk:work` | Who may take it (#183): `?conversationId=`, `?departmentId=`, paged. `{ operators: [{ id, firstName, lastName, displayName, status, present, takesChatNow, chat: { load, limit, limitSource } }], departmentId, team, total, page, pageSize }`. Listed is the assignment's own test; `takesChatNow` and `team.takesChatNow` are the transfer's. Names only |

Two small writes record the operator's own reading and attention. They ask the read permission:

| Operation                                          | What it does                                                                                                                                                                                         |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/helpdesk/conversations/{id}/receipts` | `{ readSeq }`: what the operator has read. Only rises; `unread` in the list follows it                                                                                                               |
| `POST /admin/helpdesk/conversations/{id}/presence` | `{ state: viewing\|typing\|left }`: see [Presence and heartbeat](#presence-and-heartbeat) below                                                                                                      |
| `POST /admin/helpdesk/conversations/{id}/typing`   | `{ active, target: reply\|note }`: 204, said live on `helpdesk.deskLive` (and a reply's typing on `helpdesk.thread` live as `helpdesk.threadLive`); never stored. At most one `active: true` per 2 s |

## The desk's writes

| Operation                                                       | Permission                       | What it does                                                                                                                                                                                                                      |
| --------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/helpdesk/conversations/{id}/messages`              | `helpdesk_conversations.create`  | `{ body, visibility: PUBLIC\|INTERNAL, clientMessageId, basedOnSeq, setStatus?, force?, attachmentIds? }`: a reply or a note. A retry with the same `clientMessageId` answers 200 with the same message                           |
| `POST /admin/helpdesk/conversations/{id}/attachments`           | `helpdesk_conversations.create`  | Multipart `file` (JPEG, PNG, WebP, PDF; 10 MB) → 201 `{ id, name, size, mime, state }`: a file for the caller\'s own next reply or note here, sent by naming it in `attachmentIds` (at most 5)                                    |
| `PATCH /admin/helpdesk/conversations/{id}/messages/{mid}`       | `helpdesk_conversations.edit`    | `{ body }`: a note, by its own author, for ten minutes. A public reply never changes                                                                                                                                              |
| `POST /admin/helpdesk/conversations/{id}/messages/{mid}/redact` | `helpdesk_moderation.edit`       | `{ reason }`: takes a message's text and files away, for good. Confirm it first                                                                                                                                                   |
| `POST /admin/helpdesk/conversations/{id}/claim`                 | `helpdesk_conversations.process` | Take it, if nobody has. A 409 `helpdesk.already_claimed` means somebody was quicker                                                                                                                                               |
| `POST /admin/helpdesk/conversations/{id}/release`               | `helpdesk_conversations.process` | Give it back to its team's queue. Answers as the assignment does                                                                                                                                                                  |
| `POST /admin/helpdesk/conversations/{id}/assign`                | in the handler                   | `{ assigneeId?, departmentId?, note? }`. `helpdesk:assign` may do any of it; `helpdesk:work` alone may hand over only a chat it is serving, to somebody who can take it now, as a transfer. A move to another team needs a `note` |
| `PATCH /admin/helpdesk/conversations/{id}`                      | `helpdesk_conversations.edit`    | `{ tags }`, with `If-Match: "<version>"`                                                                                                                                                                                          |
| `POST /admin/helpdesk/conversations/{id}/participants`          | `helpdesk_conversations.edit`    | Follow it                                                                                                                                                                                                                         |
| `DELETE /admin/helpdesk/conversations/{id}/participants`        | `helpdesk_conversations.edit`    | Stop following                                                                                                                                                                                                                    |
| `POST /admin/helpdesk/conversations/{id}/spam`                  | `helpdesk_moderation.edit`       | `{ isSpam }`                                                                                                                                                                                                                      |
| `POST /admin/helpdesk/conversations/bulk`                       | in the handler                   | `{ action: assign\|release\|status\|priority\|tag\|spam, ids, params }`: one result per id. Show each failure beside its row, never as one error                                                                                  |
| `POST /admin/helpdesk/tickets`                                  | `helpdesk_conversations.create`  | A ticket for somebody: `{ requester: { userId } \| { email, name? }, subject, body, visibility, priority?, departmentId?, clientMessageId }`                                                                                      |
| `PATCH /admin/helpdesk/tickets/{conversationId}`                | `helpdesk_conversations.edit`    | `{ status, priority, subject }`, with `If-Match: "<updatedAt>"`                                                                                                                                                                   |
| `POST /admin/helpdesk/conversations/{id}/end`                   | `helpdesk_conversations.process` | Ends the live chat the operator serves; with `helpdesk:assign` anybody's, even one still queued. The conversation stays open for the reopen window (`helpdesk_chat_reopen_minutes`)                                               |
| `POST /admin/helpdesk/conversations/{id}/transfer`              | in the handler                   | `{ toAgentId?, toDepartmentId?, note }`, the note required: hands the live chat to an agent who can take it now, or back to a team's queue. `helpdesk:assign`, or `helpdesk:work` for the chat one serves                         |
| `POST /admin/helpdesk/conversations/{id}/convert-to-ticket`     | `helpdesk_conversations.create`  | `{ subject, … }`: the conversation gains a ticket and keeps its thread; a live chat ends `converted`                                                                                                                              |

**What a move answers.** `assign` and `release` answer `{ conversation, ticket, related, session, requester, moved }`:
the conversation as the operator now sees it, with `moved: null`. A move to where they do not see it (a
team they are not on, without `helpdesk:oversee`) is done all the same: then the first four are null and
`moved: { conversationId, assigneeId, departmentId, department: { id, name } }` says where it went, as a transfer's `{ transfer }`
does. Say so and drop the row. In a bulk such a row is `ok: true`. A 404 always means it was not theirs
to see before, and nothing was written.

**Who can take it.** Fill the transfer and assignment dialogs from `GET /admin/helpdesk/operators`
with the conversation (and the destination team, if it changes). It decides nothing of its own: a
row is listed exactly when `POST …/assign` would accept that person from a lead (`helpdesk:assign`), and `takesChatNow` is exactly
what `POST …/transfer` decides for them (ONLINE, present, able to work it there, under their
limit), so offer what the list offers and the action takes it, unless somebody went away meanwhile
(the 422 still names the field). The load bar (`chat.load` of `chat.limit`, `limitSource` own, team
or default) is the limit routing, a claim and the transfer all count: a row shown full is never
`takesChatNow`. A lead who means to go past it assigns (`POST …/assign`), which does
not count it for them. An agent without `helpdesk:assign` who hands over the chat they serve by that
route meets the transfer's test, with the same 422.

**Concurrency.** A conversation's `version` and a ticket's `updatedAt` are the `If-Match` tokens. A
409 `helpdesk.conflict` means somebody else changed it: read it again, re-apply, send again. A new
message never raises `version`, so a tag edit read before a new message still matches.

**Stale replies.** Send the `seq` the operator last saw as `basedOnSeq`. A 409 `helpdesk.stale_reply`
(`details.latestSeq`) means the requester wrote meanwhile: show what is new, and offer "send anyway"
(`force: true`).

**Ticket statuses.** `NEW`, `OPEN`, `PENDING`, `ON_HOLD`, `SOLVED`, `CLOSED`. A reply may set one
(`setStatus`). `SOLVED` keeps the conversation open: the requester may still answer, which reopens it.
`CLOSED` is reached only by `auto_close` from `SOLVED` (or an erasure), is final, and read only (409
`helpdesk.closed_read_only` on a write). A move the ticket cannot make is 409
`helpdesk.invalid_transition`.

**Across organisations.** An operator who oversees every organisation may read another's
conversation, and may step in: a public reply, a note (and its correction), a file for either, a
redaction and a spam mark are allowed to whoever holds their permission, and audited in that
organisation's log (a reply, a note or a file also as `helpdesk.conversation.intervened`). The queue's work is refused, 403
`helpdesk.cross_organization_write`: claim, release, assign, transfer, end, convert, tags, following,
the ticket's fields and a guest's new link are for its own operators.

## Live: the stream kinds, and catching up

The helpdesk speaks on the kernel's realtime layer (`/ws` or Server-Sent Events, [realtime.md](realtime.md#the-helpdesk);
every event's shape is in [realtime-kinds.md](realtime-kinds.md)). Where `realtime` is off, nothing is
live: poll the counts and the open thread instead.

| Kind                  | Topic id                               | Who may read it                                                                | Events                                                                                                                                          |
| --------------------- | -------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `helpdesk.desk`       | the conversation's id                  | The operators who may see it, as `GET …/conversations/{id}`                    | `message`, `message_updated`, `conversation`, `ticket`                                                                                          |
| `helpdesk.agent`      | `<organizationId>_<userId>`            | That operator, while they hold `helpdesk:work` there                           | `conversation`, `assigned`, `unassigned`                                                                                                        |
| `helpdesk.queue`      | a team's id, or `org_<organizationId>` | Whoever would see an unassigned conversation waiting in that team, or unrouted | `conversation`, `removed`                                                                                                                       |
| `helpdesk.thread`     | the conversation's id                  | Its signed-in requester only. Never an operator                                | `message`, `message_updated`, `ticket`                                                                                                          |
| `helpdesk.deskLive`   | the conversation's id                  | As `helpdesk.desk`                                                             | `typing { side, userId, active, target }` (the requester's `userId` is null), `viewers { viewing, typing }`. Live only: not logged, no catch-up |
| `helpdesk.threadLive` | the conversation's id                  | As `helpdesk.thread`                                                           | `typing { side: "agent", active, name }` for a reply only, `viewers { agents: [{ name }] }`. Live only                                          |

An operator client follows its `agent` topic, one `queue` per team (and the unrouted one where it
sees them), and the `desk` of the conversation it has open. Who may read is asked in the
conversation's organisation from the membership there, the same answer as REST, and asked again at
every recheck: a lost grant loses the topic within 90 s.

**Catching up.** Every event is said after its write commits, at least once.

1. On a first open, or after `rt.reset`: read the list, the counts and the open thread by REST, then
   subscribe.
2. Keep the highest `seq` per conversation. On `desk` the `seq` is dense: on a gap, wait a second,
   then read `GET …/messages?afterSeq=<last>`.
3. Drop a message `id` you already have unless its `rev` is higher. `message_updated` replaces a
   message already shown: a note's edit, or a redaction (no body, `redacted: true`, `attachments: []`).
4. A `message` with `truncated: true` carries the first 8 KB only: read it by REST.
5. Reconnect with the last event's id (`Last-Event-ID`, or `?cursor=`): one id resumes every topic.
   Expect `rt.reauth` every access-token lifetime (15 minutes by default) and treat it as routine.

The operator's own writes come back on the stream too: apply events by `seq`, and keep the REST
answer for the row being edited.

## Presence and heartbeat

Two different things, both in Redis with a lifetime, never in the database:

- **Attention on one conversation**: `POST …/conversations/{id}/presence { state }` with `viewing`
  or `typing`, at most once every 2 s per conversation (else 429 `helpdesk.rate_limited`, with
  `Retry-After`), and `left` on closing it (never refused). A state not posted again lapses after
  30 s, so a closed laptop shows nobody. Who else is looking is said live, as `viewers` on `helpdesk.deskLive`.
- **Being at the desk**: `POST /admin/helpdesk/me/heartbeat` every `heartbeat.intervalSeconds` from
  `GET /admin/helpdesk/me` (30 s) while any client window is open. A beat lasts 75 s, so a throttled
  background tab keeps the operator present. At most one per 10 s: a 429
  `helpdesk.heartbeat_too_frequent` means another tab beat first; wait `Retry-After`.
- **Status**: `PUT /admin/helpdesk/me/status` with `{ status: ONLINE|AWAY|OFFLINE }`, per organisation.
  Routing hands work only to an operator who is `ONLINE` **and** present (a live heartbeat). Show
  "connecting" while `status` is `ONLINE` and `available` is false. Going `AWAY` keeps what the
  operator already owns.

## Routing

A team's strategy decides how a conversation waiting in its queue is handed out:

| Strategy       | Who gets it                                             |
| -------------- | ------------------------------------------------------- |
| `manual`       | Nobody: agents claim. The default, for a team never set |
| `round_robin`  | The available member who was assigned longest ago       |
| `least_loaded` | The available member with the fewest open conversations |

**An operator's own chat limit** (#183): `PUT /admin/helpdesk/operators/{userId}/chat-limit` with
`{ maxConcurrentChats: 1..100 | null }` (`helpdesk_settings.edit`, so `helpdesk:configure`) sets how
many live chats one operator serves at once in the organisation. Routing and a claim count it
first, and with null the team's `maxConcurrentChats`, else 3; a transfer counts the same limit
(the team's being the one the chat goes to). A 404 `helpdesk.operator_not_found` is somebody who cannot work this organisation's helpdesk. The
operator reads theirs on `GET /admin/helpdesk/me` (`chat`, and each team's in `departments[].chat`,
each with `limitSource`: `own`, `team` or `default`).

`GET /admin/helpdesk/departments/{id}/settings` (`helpdesk_settings.view`) answers the team's
`{ settings, strategies }`; `PUT /admin/helpdesk/departments/{id}/settings` with `{ routingStrategy }`
(`helpdesk_settings.edit`) saves one. A 422 `helpdesk.routing_strategy_unknown` means the picker is
stale: reload it. "Available" is a member of the team who holds `helpdesk:work`, is `ONLINE` and
present. Routing runs in the worker: when a conversation comes back into a team's queue (a release,
a move), a ticket is opened into a team, an operator comes online or a strategy is saved, and in a
sweep every 30 s that also picks up new conversations. It assigns only while the conversation is still unassigned, so a claim and a
hand-out never both win. Somebody who may no longer work a conversation (a membership ended, a team
left) has it released back to the queue.

Deactivating a team that still holds open conversations is refused (409 `department.has_open_work`
with the count) unless the same request names a team to move them to.

## Canned replies, a guest's new link, the chat widgets and their bans

| Operation                                                  | Permission                                                                   | What it does                                                                                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/helpdesk/canned-replies`                       | in the handler: `helpdesk:work`                                              | The replies the operator may use: their own, the organisation's shared ones and their teams'. Each says `editable`                                                             |
| `POST /admin/helpdesk/canned-replies`                      | in the handler: `helpdesk:work`; `helpdesk_settings.create` for a shared one | `{ shortcut, title, body per language, shared, departmentId }`. A team only on a shared reply                                                                                  |
| `PATCH /admin/helpdesk/canned-replies/{id}`                | in the handler: its owner; `helpdesk_settings.edit` for a shared one         | Change a reply the operator may edit                                                                                                                                           |
| `DELETE /admin/helpdesk/canned-replies/{id}`               | in the handler: its owner; `helpdesk_settings.destroy` for a shared one      | 204. A message already sent keeps its words                                                                                                                                    |
| `POST /admin/helpdesk/tickets/{conversationId}/guest-link` | `helpdesk_conversations.process`                                             | Email a guest a new link to their ticket; the older links end only once it is delivered                                                                                        |
| `GET /admin/helpdesk/widgets`                              | `helpdesk_settings.list`                                                     | The organisation's chat widgets, with their `state`                                                                                                                            |
| `POST /admin/helpdesk/widgets`                             | `helpdesk_settings.create`                                                   | A widget: its name, exact `https://` sites, teams, identity mode, offline mode and `config`                                                                                    |
| `GET /admin/helpdesk/widgets/{id}`                         | `helpdesk_settings.view`                                                     | One widget. The signing secret never appears                                                                                                                                   |
| `PATCH /admin/helpdesk/widgets/{id}`                       | `helpdesk_settings.edit`                                                     | Change it; `isActive: false` switches it off, reversibly                                                                                                                       |
| `DELETE /admin/helpdesk/widgets/{id}`                      | `helpdesk_settings.destroy`                                                  | Revoke it, for good                                                                                                                                                            |
| `POST /admin/helpdesk/widgets/{id}/rotate-secret`          | `helpdesk_settings.config`, with a fresh step-up                             | A new signing secret, shown in this answer only; the previous one stops verifying at once                                                                                      |
| `GET /admin/helpdesk/bans`                                 | `helpdesk_moderation.list`                                                   | The organisation's visitor bans, newest first; `state` (`active`, `expired`), `visitorId`. Each names its visitor and what it covers, never an address                         |
| `POST /admin/helpdesk/bans`                                | `helpdesk_moderation.block`                                                  | `{ visitorId, covers, reason, expiresAt }`: ban a visitor, and with `covers` its last address or that address's /64, from the next request. An address ban ends within 30 days |
| `DELETE /admin/helpdesk/bans/{id}`                         | `helpdesk_moderation.block`                                                  | 204. Lift it, from the next request; the audit log keeps it                                                                                                                    |

A message sent with `cannedReplyId` on `POST …/conversations/{id}/messages` has its placeholders
filled by the server from the conversation (`{{requester.name}}`, `{{agent.name}}`,
`{{conversation.number}}`).

## The back office's search box and dashboard

The helpdesk contributes to two kernel surfaces, under the same predicate and the same marketplace
rule:

- **`GET /admin/search?q=…`** has a `helpdesk_conversations` group (with `types=helpdesk_conversations`
  to ask for it alone), for whoever holds `helpdesk:work` or `helpdesk:oversee`. It finds a
  conversation by ticket number (`12` or `#12`, exactly), subject, the requester's name, and the
  email or phone the conversation itself holds, open or closed. Each hit is labelled in the reader's
  language (`Ticket #12: subject`, the requester's name and the ticket's status) and carries
  `adminPath: /engagement/helpdesk/{id}`, the desk's screen for it. A search over every
  organisation is audited as the list is (`read: search`).
- **The dashboard** offers three tiles under the `helpdesk.desk` heading: `helpdesk.open`,
  `helpdesk.unassigned` and `helpdesk.mine`, read with `GET /admin/dashboard/widgets/{key}`. Each is
  the desk's own badge (`all`, `unassigned`, `mine` of `…/conversations/counts`) for the operator
  reading it, cached per operator for 30 s. They need `helpdesk:work`.

## Refusals a client must handle

Every error has the standard envelope ([api-contract-standards.md](api-contract-standards.md)); the
`code` is stable and the `message` is in the request's language.

| Code                                   | Status | Means                                                                                                                                                                                                                                                                                 | What to do                                                          |
| -------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `helpdesk.conversation_not_found`      | 404    | No such conversation, or one the operator may not see: the two are one answer                                                                                                                                                                                                         | Show "not found"; drop it from local state                          |
| `helpdesk.ticket_not_found`            | 404    | The conversation has no ticket                                                                                                                                                                                                                                                        | Hide the ticket panel                                               |
| `helpdesk.message_not_found`           | 404    | No such message in this conversation                                                                                                                                                                                                                                                  | Reload the thread                                                   |
| `helpdesk.closed_read_only`            | 409    | The conversation is closed                                                                                                                                                                                                                                                            | Show it read only                                                   |
| `helpdesk.stale_reply`                 | 409    | The requester wrote after `basedOnSeq` (`details.latestSeq`)                                                                                                                                                                                                                          | Show what is new; offer "send anyway"                               |
| `helpdesk.message_id_taken`            | 409    | The `clientMessageId` belongs to another author's message                                                                                                                                                                                                                             | Make a new id                                                       |
| `helpdesk.already_claimed`             | 409    | Somebody took it first                                                                                                                                                                                                                                                                | Refresh the row                                                     |
| `helpdesk.not_assigned_to_you`         | 409    | A release of a conversation that is not the operator's                                                                                                                                                                                                                                | Refresh the row                                                     |
| `helpdesk.conflict`                    | 409    | The `If-Match` token is stale                                                                                                                                                                                                                                                         | Read again, re-apply                                                |
| `helpdesk.invalid_transition`          | 409    | The ticket cannot move to that status                                                                                                                                                                                                                                                 | Offer only the statuses it can take                                 |
| `helpdesk.note_not_editable`           | 409    | Not a note, or older than ten minutes                                                                                                                                                                                                                                                 | Hide the edit action                                                |
| `helpdesk.message_not_redactable`      | 409    | An event, or already redacted                                                                                                                                                                                                                                                         | Hide the redact action                                              |
| `helpdesk.transfer_not_allowed`        | 403    | `helpdesk:work` alone may hand over only a chat it serves                                                                                                                                                                                                                             | Hide "assign" without `helpdesk:assign`                             |
| `helpdesk.cross_organization_write`    | 403    | The queue's work on another organisation's conversation: claim, release, assign, transfer, end, convert, tags, following, the ticket, a guest's new link. A reply, a note, a redaction and a spam mark are allowed                                                                    | Hide those actions; keep reply, note, redact and spam               |
| `helpdesk.not_message_author`          | 403    | A note's edit by somebody else                                                                                                                                                                                                                                                        | Hide the edit action                                                |
| `helpdesk.transfer_note_required`      | 422    | A move to another team without a `note`                                                                                                                                                                                                                                               | Ask why                                                             |
| `helpdesk.assignee_not_eligible`       | 422    | The person may not work it: no `helpdesk:work` there, or no place on its team                                                                                                                                                                                                         | Offer only eligible assignees                                       |
| `helpdesk.department_inactive`         | 422    | Not one of the organisation's active teams                                                                                                                                                                                                                                            | Reload the team picker                                              |
| `helpdesk.requester_not_found`         | 422    | No customer known here has this id (the marketplace rule)                                                                                                                                                                                                                             | Fall back to a guest address                                        |
| `helpdesk.routing_strategy_unknown`    | 422    | No composed strategy has that key                                                                                                                                                                                                                                                     | Reload the picker                                                   |
| `helpdesk.chat_not_live`               | 409    | No chat is going on in this conversation                                                                                                                                                                                                                                              | Refresh the conversation                                            |
| `helpdesk.chat_transfer_refused`       | 409    | The chat is offered to an agent who has not answered yet                                                                                                                                                                                                                              | Wait, then try again                                                |
| `helpdesk.transfer_target_unavailable` | 422    | On a transfer, or an agent's assignment of the chat they serve: nobody there can take a chat now (offline, away, at their limit or unable to work it)                                                                                                                                 | Offer another agent or team; a lead may assign past the limit       |
| `helpdesk.ticket_exists`               | 409    | The conversation is a ticket already                                                                                                                                                                                                                                                  | Open the ticket                                                     |
| `helpdesk.typing_too_frequent`         | 429    | A second `active: true` within 2 s (`Retry-After`)                                                                                                                                                                                                                                    | Send typing at most every 2 s                                       |
| `helpdesk.chat_already_open`           | 409    | The widget's side only: the visitor already has a chat open on this widget                                                                                                                                                                                                            | Carry on in it                                                      |
| `helpdesk.chat_ended`                  | 409    | The widget's side only: the chat has ended and its reopen window passed                                                                                                                                                                                                               | Start a new conversation                                            |
| `helpdesk.chat_not_ended`              | 409    | The widget's side only: a rating before the chat ended                                                                                                                                                                                                                                | Offer the rating at the end                                         |
| `helpdesk.not_a_chat`                  | 409    | The widget's side only: the conversation is a ticket, not a chat                                                                                                                                                                                                                      | Show it as a request                                                |
| `helpdesk.already_rated`               | 409    | The widget's side only: the chat was rated already                                                                                                                                                                                                                                    | Hide the rating                                                     |
| `helpdesk.offline_email_required`      | 422    | The widget's side only: nobody can answer now, and no email was given                                                                                                                                                                                                                 | Ask for an email address                                            |
| `helpdesk.widget_feature_off`          | 403    | The widget's side only: the widget does not offer that (rating, transcript, files)                                                                                                                                                                                                    | Hide the action                                                     |
| `helpdesk.transcript_address_fixed`    | 409    | The widget's side only: another address than the one given before                                                                                                                                                                                                                     | Leave the field empty                                               |
| `helpdesk.transcript_email_required`   | 422    | The widget's side only: no address to send a transcript to                                                                                                                                                                                                                            | Ask for one                                                         |
| `helpdesk.chat_not_open`               | 409    | The widget's side only: no open chat to follow                                                                                                                                                                                                                                        | Start a chat                                                        |
| `helpdesk.transcript_account_no_email` | 422    | The widget's side only: the signed-in account has no email                                                                                                                                                                                                                            | Ask them to add one to their account                                |
| `helpdesk.transcript_awaits_answer`    | 409    | The widget's side only: a transcript to an unproved address before the team answered                                                                                                                                                                                                  | Offer it once an operator has written                               |
| `helpdesk.follow_up_not_closed`        | 409    | The requester's side only: a new ticket that follows one still open                                                                                                                                                                                                                   | Never seen by an operator                                           |
| `helpdesk.canned_reply_not_found`      | 404    | No such canned reply, or one the operator may not use                                                                                                                                                                                                                                 | Reload the picker                                                   |
| `helpdesk.canned_shortcut_taken`       | 409    | The shortcut is used by another reply                                                                                                                                                                                                                                                 | Mark the shortcut field                                             |
| `helpdesk.canned_team_needs_shared`    | 422    | A team on a personal reply                                                                                                                                                                                                                                                            | Ask to share it                                                     |
| `helpdesk.canned_reply_too_long`       | 422    | The reply, its placeholders filled, is longer than a message may be                                                                                                                                                                                                                   | Shorten it                                                          |
| `helpdesk.not_a_guest_ticket`          | 422    | A new guest link for a conversation whose requester signs in, or with no address or ticket                                                                                                                                                                                            | Hide the action                                                     |
| `helpdesk.guest_link_not_sent`         | 503    | The new link could not be emailed; the old one still works                                                                                                                                                                                                                            | Try again later                                                     |
| `helpdesk.widget_not_found`            | 404    | No such widget of the organisation                                                                                                                                                                                                                                                    | Reload the list                                                     |
| `helpdesk.widget_revoked`              | 409    | A write to a revoked widget                                                                                                                                                                                                                                                           | Show it read only                                                   |
| `helpdesk.widget_config_invalid`       | 422    | Some entries refused, each named by index in the fields                                                                                                                                                                                                                               | Mark each line                                                      |
| `helpdesk.widget_name_blank`           | 422    | No name                                                                                                                                                                                                                                                                               | Mark the field                                                      |
| `helpdesk.widget_department_invalid`   | 422    | Not one of the organisation's active teams                                                                                                                                                                                                                                            | Reload the team picker                                              |
| `helpdesk.widget_origin_invalid`       | 422    | A site that is not one exact `https://` origin                                                                                                                                                                                                                                        | Mark that line                                                      |
| `helpdesk.widget_field_duplicate`      | 422    | Two pre-chat fields with one key                                                                                                                                                                                                                                                      | Mark the second                                                     |
| `helpdesk.widget_field_options`        | 422    | A select field without choices, or choices on another kind                                                                                                                                                                                                                            | Mark the field                                                      |
| `helpdesk.visitor_token_invalid`       | 401    | The widget's side only: the visitor token opens nothing                                                                                                                                                                                                                               | The widget starts anew                                              |
| `helpdesk.origin_not_allowed`          | 403    | The widget's side only: a page on a site the widget does not list                                                                                                                                                                                                                     | Add the site to the widget                                          |
| `helpdesk.visitor_linked_elsewhere`    | 409    | The widget's side only: the visitor's chats belong to another account                                                                                                                                                                                                                 | Sign in with that account, or start anew                            |
| `helpdesk.visitor_start_limited`       | 429    | The widget's side only: too many new visitors from one address                                                                                                                                                                                                                        | Wait a minute                                                       |
| `helpdesk.visitor_not_found`           | 404    | A ban of a visitor that is not one of the organisation's                                                                                                                                                                                                                              | Reload the conversation                                             |
| `helpdesk.ban_not_found`               | 404    | No such ban of the organisation, or one lifted already                                                                                                                                                                                                                                | Reload the list                                                     |
| `helpdesk.ban_invalid`                 | 422    | Some of the ban refused, each named in `details.fields`: `expiresAt` with `helpdesk.ban_expiry_past` (not ahead) or `helpdesk.ban_address_needs_end` (an address ban with no end, or one over 30 days), `covers` with `helpdesk.ban_address_unknown` (no address of the visitor kept) | Mark the field; offer 1 hour, 1 day, 1 week, 30 days for an address |
| `helpdesk.over_capacity`               | 409    | A claim of a waiting chat by an operator at their chat limit (`details { load, capacity }`)                                                                                                                                                                                           | Finish a chat first                                                 |
| `helpdesk.office_hours_invalid`        | 422    | A team's office hours that do not add up (`fieldParams { issue, at }`)                                                                                                                                                                                                                | Mark the day                                                        |
| `helpdesk.attachment_not_usable`       | 422    | A file named in a message is not the caller's, not this conversation's, sent already or infected                                                                                                                                                                                      | Upload it again                                                     |
| `media.media_not_found`                | 404    | A file link: the file is not on this conversation, is not scanned yet, was found infected, or does not exist                                                                                                                                                                          | Refresh the thread                                                  |
| `media.private_link_invalid`           | 404    | A file link opened after it expired, or after the operator lost the conversation                                                                                                                                                                                                      | Ask for a new link, or go back to the queue                         |
| `helpdesk.bulk_params_invalid`         | —      | In a bulk's per-id result: the action needs a value it was not given                                                                                                                                                                                                                  | Show it beside the row                                              |
| `helpdesk.rate_limited`                | 429    | Presence posted again within 2 s                                                                                                                                                                                                                                                      | Wait `Retry-After`                                                  |
| `helpdesk.heartbeat_too_frequent`      | 429    | A heartbeat within 10 s of another                                                                                                                                                                                                                                                    | Wait `Retry-After`                                                  |

Two more belong to the requester's side, not the desk: `helpdesk.guest_link_invalid` (401, a guest's
link that no longer opens a request) and `helpdesk.guest_tickets_off` (403, guests may not open
tickets here).
