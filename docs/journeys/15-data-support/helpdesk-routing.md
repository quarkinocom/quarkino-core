# The helpdesk desk: being on duty, and how a queue is handed out

How an operator tells the desk they are working, and how a team's queue reaches them without
anybody claiming by hand (#182 C8, D-011 §5.5). Taking and giving back by hand is told in
[helpdesk-desk-writes.md](helpdesk-desk-writes.md).

For a client other than the panel, [the operator API handbook](../../helpdesk-operator-api.md)
gathers the desk's reads and writes, the stream kinds and catch-up, presence, routing, the refusals and
the scope rules in one place.

## Who, and what must be true first

| Who                                     | What they may do                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| Agent (`helpdesk:work`)                 | Read their own desk state, beat, declare ONLINE, AWAY or OFFLINE                     |
| Overseer (`helpdesk:oversee`) alone     | Read their own desk state; never available, no beat, no status                       |
| Configurer (`helpdesk:configure`)       | Read and set how each team's queue is routed; set an operator's own chat limit       |
| Organisation operator (`departments:*`) | Deactivate a team, moving its open conversations (`reassignTo`)                      |
| The system                              | Route, every 30 s and on each trigger; give back what nobody may own                 |
| The system (chat)                       | Hand a waiting chat to somebody with room; turn a chat nobody can take into a ticket |

- Routing hands a conversation only to somebody who holds `helpdesk:work` in the organisation, is on
  the conversation's team, has declared `ONLINE` there and has a live heartbeat.
- Every hand-out goes through the assignment service, conditional on the conversation still being
  unassigned: a claim by hand at the same moment wins, and routing passes over it.
- A live chat (#183 D5) is handed out by chat capacity instead: only to somebody serving fewer
  chats than their limit (their own profile's, else the team's `maxConcurrentChats`, else 3), with
  `least_loaded` counting chats, not open tickets. Its session follows the owner the assignment
  service writes, whichever path wrote it.

## The map

```mermaid
flowchart TD
  OFF["OFFLINE or AWAY"] -->|"PUT /me/status ONLINE"| ON["ONLINE"]
  ON -->|"POST /me/heartbeat every 30 s"| AV["Available: ONLINE and present"]
  AV -->|"75 s without a beat"| ON
  Q["Unassigned in a team's queue"] -->|"helpdesk.route: strategy picks an available member"| O["Owned"]
  O -->|"membership or team place ends; nightly"| Q
```

## Journeys

### J1. An agent goes on duty

**Where they are.** The panel, signed in, acting in their organisation.

1. The panel reads their state → `GET /admin/helpdesk/me` → `status`, `present`, `available`,
   their teams, their live chats against their limit (`chat`, and each team's, #183), and the heartbeat's cadence (every 30 s, lives 75 s, which outlives a hidden tab's throttled timer).
2. They switch on → `PUT /admin/helpdesk/me/status` with `ONLINE` → the same view.
3. While the tab is open the panel beats → `POST /admin/helpdesk/me/heartbeat` → 204, every 30 s.

**Result.** Available: routing may hand them conversations from each of their teams' queues. The
beat that makes them present, while `ONLINE`, routes those queues at once.

**If, and else.**

| What is different                  | Answer                                | What the person sees      | Next                       |
| ---------------------------------- | ------------------------------------- | ------------------------- | -------------------------- |
| They beat again within 10 s        | 429 `helpdesk.heartbeat_too_frequent` | Nothing: the client waits | Beat after `Retry-After`   |
| `ONLINE` before any beat           | 200, `available: false`               | "Connecting"              | The first beat             |
| They switch to `AWAY` or `OFFLINE` | 200; out of routing at once           | Their switch              | What they own stays theirs |
| The tab closes                     | No beat; absent 75 s later            | —                         | —                          |
| No `helpdesk:work`                 | 403                                   | No desk                   | Ask for it                 |

**What else changes.** The status is stored per organisation, not audited. Presence is a Redis key
with a 75 s life, never a database row.

What the status and the beat decide about **live chat notices** (#183 D8, all in `support_desk`,
switchable per kind in the agent's preferences, and dropped while `helpdesk_chat` is off):

- A visitor's chat waiting in one of their teams, not picked up after **10 s**, pushes
  `helpdesk.chat_waiting` to the team's operators who are `ONLINE` and present only, and who may
  see it. One taken meanwhile tells nobody. A chat with **no team** is told, on the same terms, to the
  organisation's `ONLINE` and present operators who may see unrouted chats, and the first message
  counts (#340: it told nobody before the second).
- A visitor's messages in a chat they serve push `helpdesk.chat_visitor_message` **10 s** after the
  first, as one notice with the unread count ("Unread chat messages: 3"), unless they declared
  `OFFLINE` (no push: status is their quiet hours) or have read them.
- **Nobody is told of a conversation they are looking at**: an `hd:attending` field younger than
  30 s (the desk's `POST …/presence`), read when the notice is sent, so one that waited is dropped
  if they opened the chat meanwhile.
- **At most one notice per person per chat in 30 s.** One that falls inside the window waits for
  its end and then tells everything still unread, once. This throttles noise, not spend: a push's
  cost is never counted here.
- A push carries **no visitor's words and no visitor's name**, unless the instance and the
  organisation both turned `helpdesk_push_preview` on; then the newest message's first 80
  characters, nothing more.

**Order and time.** At most one beat per 10 s counts; a lost beat does not make them absent.

**Can it be taken back.** Any status, any time.

### J2. A configurer chooses how a team's queue is handed out

**Where they are.** A team's helpdesk settings.

1. They read them → `GET /admin/helpdesk/departments/{id}/settings` → `routingStrategy` and the
   `strategies` this instance composes (`manual`, `round_robin`, `least_loaded`, and any a module
   adds).
2. They choose one → `PUT /admin/helpdesk/departments/{id}/settings` with `routingStrategy` → the
   same view.
3. For live chat they may also set, in the same `PUT`, `officeHours` (a business calendar: an IANA
   zone, weekly hours, holidays), `maxQueueLength` and `maxConcurrentChats`. Absent keeps what is
   stored; null clears it.

**Result.** `manual`: nobody is handed anything; agents claim. `round_robin`: the available member
assigned longest ago (or never). `least_loaded`: the one who owns the fewest open conversations, then
as round robin. A change to a non-manual strategy routes the queue at once.

**If, and else.**

| What is different                      | Answer                                  | What the person sees | Next               |
| -------------------------------------- | --------------------------------------- | -------------------- | ------------------ |
| A key this instance does not compose   | 422 `helpdesk.routing_strategy_unknown` | The field marked     | Pick from the list |
| Office hours the calendar cannot read  | 422 `helpdesk.office_hours_invalid`     | The field marked     | Fix the hours      |
| A limit out of range                   | 400                                     | The field marked     | —                  |
| Another organisation's team            | 404 `department.not_found`              | Not found            | —                  |
| `departments:manage` without configure | 403                                     | No settings tab      | Ask for it         |

**What else changes.** `helpdesk.department_settings.updated` in the audit log, with `from` and
`to`, and `chatSettings` naming the chat fields that changed; writing the same values again is not
audited. A higher chat limit routes the queue at once.

**Order and time.** Routing runs on a conversation's creation with a team, on a release, when an
agent becomes available, on a strategy change, and every 30 s. One pass per team at a time.

**Can it be taken back.** Back to `manual`; what was handed out stays where it is.

### J3. Somebody leaves, or a team is switched off

**Where they are.** The organisation's members, or its Teams tab.

1. An operator suspends or removes a member, or takes them off a team (the existing
   `PATCH`/`DELETE /admin/organizations/{id}/members/{userId}` and
   `DELETE /admin/departments/{id}/members/{userId}`). Each states `kernel.membership.changed`.
2. The helpdesk sweeps that person: every open conversation they own that they may no longer work is
   released to its team's queue, and routed there. The same sweep runs nightly for everybody.
3. An operator deactivates a team → `PATCH /admin/departments/{id}` with `isActive: false` → 409
   `department.has_open_work`, naming how many, while it holds open conversations.
4. They name where they go → the same with `reassignTo` → 200: the conversations move to that team,
   kept by their owner where the owner is on it, otherwise in its queue.

**If, and else.**

| What is different                              | Answer                                   | What the person sees  | Next         |
| ---------------------------------------------- | ---------------------------------------- | --------------------- | ------------ |
| `reassignTo` names an inactive or foreign team | 422 `department.reassign_target_invalid` | The field marked      | Another team |
| `reassignTo` without deactivating              | 422 `department.reassign_target_invalid` | A client bug          | —            |
| The team holds nothing open                    | 200 without `reassignTo`                 | The team switched off | —            |

**What else changes.** Each move is an internal assignment event and an audit entry by the system;
the deactivation's `department.update` entry carries `reassignedTo` and `moved`.

**Order and time.** A release by the sweep is asynchronous: seconds after the change, at least once.

**Can it be taken back.** Reactivate the team; the conversations stay where they were moved.

### J4. A visitor's chat waits for an agent, or for nobody (#183 D5)

**Where they are.** The website's chat widget (D3); an agent at the desk.

1. Before the chat starts the widget asks whether the team takes chats now: `online` (somebody
   available has room), `busy` (everybody available is at their limit: the chat waits), or
   `offline` (the team is switched off, outside its office hours, nobody is available, or busy
   with `maxQueueLength` chats already waiting).
2. Live, the chat waits in its team's queue. The widget can tell the visitor their place (1: next)
   and, once five chats were taken in the last hour, an expected wait (their median wait × place).
3. Routing hands it out at once, and on every trigger, to an available member with room; a member
   picks it up by hand → `POST /admin/helpdesk/conversations/{id}/claim` (told in
   [helpdesk-desk-writes.md](helpdesk-desk-writes.md) J1) → 200, the chat served by them.
4. Offline, the widget's `offlineMode` decides: `ticket` (the default) opens the visitor's message
   as a NEW ticket from chat; `queued_chat` queues it for whoever comes back. With the instance's
   tickets off (`helpdesk_tickets`) it always queues: the visitor could never read a ticket.

**If, and else.**

| What is different                                      | Answer                                           | What the person sees  | Next                  |
| ------------------------------------------------------ | ------------------------------------------------ | --------------------- | --------------------- |
| The agent already serves their limit                   | 409 `helpdesk.over_capacity`, `{load, capacity}` | "Finish a chat first" | End one, then pick up |
| Somebody picked it up first                            | 409 `helpdesk.already_claimed`                   | It leaves the queue   | —                     |
| Everybody leaves while it waits (`offlineMode` ticket) | After 3 minutes' wait, a NEW ticket              | The chat is a ticket  | Answered by email     |
| The office hours end while it waits                    | Nothing: whoever is there still serves it        | —                     | —                     |
| Tickets off, or presence unreadable (Redis away)       | The sweep converts nothing; the chat waits       | —                     | —                     |

**What else changes.** A chat turned into a ticket ends its session as `converted` (`missed` when no
agent answered), writes an internal `chat_offline` event with the reason, and is routed as a ticket.
While nobody owns the ticket its team is pushed about it (`helpdesk.requester_replied`, #340), or with no
team whoever may assign it is.
No message is copied.

**Order and time.** The offline sweep runs every minute (`helpdesk.chat-offline`). It asks a queue at
a time whether anybody is left, and reads chats only from the queues nobody is: another
organisation's chats that wait (a full team's, a `queued_chat` widget's), however many, hold up none
of these. At most 500 conversions a run; one that fails is logged and the rest go on. A conversion
and an agent taking the chat meet at the conversation's row lock: one wins, the other does nothing.

**Can it be taken back.** A ticket is not a chat again.

### J5. A lead sets how many chats one operator serves at once (#183)

**Where they are.** The helpdesk's settings, on a team's operators, holding `helpdesk:configure`.

1. They see each operator's limit and where it comes from → `GET /admin/helpdesk/operators?departmentId={id}`
   → `chat.limit` and `chat.limitSource` (`own`, `team`, `default`) per row (this read asks
   `helpdesk:work`).
2. They set one → `PUT /admin/helpdesk/operators/{userId}/chat-limit` with `{ maxConcurrentChats }`
   (1 to 100, or null) → `{ chatLimit }`.
3. The operator sees it → `GET /admin/helpdesk/me` → `chat { load, own, limit, limitSource }`, and
   each of `departments` with its own `chat { limit, limitSource }`.

**Result.** Their own limit, in this organisation, whatever team a chat comes from: routing and a
claim hand them no chat past it, a transfer to them is refused at it. Null removes it: routing, a
claim and a transfer take the team's `maxConcurrentChats` (J2), else 3.

**If, and else.**

| What is different                                                | Answer                            | What the person sees | Next                         |
| ---------------------------------------------------------------- | --------------------------------- | -------------------- | ---------------------------- |
| 0, over 100, not a whole number                                  | 400                               | The field marked     | 1 to 100, or empty           |
| Somebody with no `helpdesk:work` here, or another organisation's | 404 `helpdesk.operator_not_found` | Not found            | —                            |
| `helpdesk:assign` without `helpdesk:configure` (a stock lead)    | 403                               | No limit field       | Ask for `helpdesk:configure` |
| The operator for themselves                                      | 403                               | Read only on `/me`   | Ask a lead                   |
| The same value again                                             | 200, nothing written to the log   | —                    | —                            |

**What else changes.** `helpdesk.operator.chat_limit_updated` in the audit log, with `from` and `to`
(null: none of their own). A change routes the operator's teams at once: a raised limit may hand
them what waits.

**Order and time.** At once; a chat they already serve is never taken away by a lower limit.

**Can it be taken back.** Set it back, or null for the team's.

## Seen as a product

1. A conversation with no team (from the portal, a form, an import) is never routed: a lead assigns it.
   Whoever may assign it is told (`helpdesk.unrouted_waiting`, #340).
   A chat with no team waits for a pickup by anybody who may work unrouted conversations.
   A new ticket that has a team already (an offline message's, a waiting chat's that nobody took, one an
   operator opened) tells that team at once, by the push its requester's next message would send
   (`helpdesk.requester_replied`, #340); never the operator who opened it.
2. No capacity cap on tickets, no skills yet. Chats have a cap (an operator's own, J5, else the
   team's, else 3); a lead's assignment may exceed it.
3. A busy pass waits for the next sweep, at most 30 s.
4. Somebody who gives a conversation back is not handed it again by routing for ten minutes
   (`hd:route-not:<conversationId>`), even when nobody else is available; a lead may still assign it
   to them.
5. Deactivating a team moves its open work in one transaction, so a very large team may time out.

## Operations told here

| Operation                                           | Journey | Scenario document                                                                                      |
| --------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------ |
| `GET /admin/helpdesk/me`                            | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_me.md)                          |
| `PUT /admin/helpdesk/me/status`                     | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/PUT_admin_helpdesk_me_status.md)                   |
| `POST /admin/helpdesk/me/heartbeat`                 | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_me_heartbeat.md)               |
| `GET /admin/helpdesk/departments/{id}/settings`     | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_departments_id_settings.md)     |
| `PUT /admin/helpdesk/departments/{id}/settings`     | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/PUT_admin_helpdesk_departments_id_settings.md)     |
| `PUT /admin/helpdesk/operators/{userId}/chat-limit` | J5      | [scenario](../../endpoints/scenarios/admin-helpdesk/PUT_admin_helpdesk_operators_userId_chat-limit.md) |
