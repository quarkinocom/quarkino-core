# D-011 — The helpdesk: tickets and live chat on one conversation

- **Status:** accepted. The maintainer accepted the recommendations on 2026-12-22 and answered the
  four open questions on 2026-12-23; this document records them.
- **Author:** Quarkino Core maintainers
- **Date:** 2026-12-23
- **Design:** [`docs/proposals/helpdesk/`](../proposals/helpdesk/README.md) (`architecture.md` is
  the final design; `review.md` gives the reasons)
- **Issues:** the ADR issue and three epics, linked from `docs/STATUS.md`

## The question

The core had no way for a customer to ask an organisation something and follow the answer: no
ticket, no live chat, no department to route to. Cases (`src/services/case/`) are an operator's
record of work, forms are one-way, and remarks are internal. A product built on the core needed
both a ticket desk and a website chat, answered by the same operators, in one back office, across
a marketplace's seller organisations.

## What mature systems do **[cited]**

| Product    | Model                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| Zendesk    | A conversation and a ticket are separate objects; one conversation relates to one or more tickets, one open at a time [1] |
| Intercom   | Conversation and ticket are separate API objects joined by `linked_objects`; converting is an explicit endpoint [2]       |
| Zammad     | `tickets` and `chat_sessions` are separate tables; "create ticket" from a chat pastes a link, so the thread is lost [3]   |
| Freshworks | Two products, a chat conversation and a desk ticket; an agent converts or appends [4]                                     |
| Chatwoot   | One `conversations` table and no ticket at all; calls got a table of their own when they came [5]                         |
| Front      | One conversation with a ticket layer on it (`ticket_ids`, `status_category`) [6]                                          |

Departments: Zammad gives each agent access levels per group on top of the role permission [7];
osTicket gives an agent a role per department; Zendesk's role access is "tickets in the agent's
groups". None of them expresses a team as a role.

What they agree on, and this design takes: **the thread and the lifecycle are different things**.
The products that have both tickets and chat keep two lifecycles; the only one with a single row
has no tickets, and even it added a table for calls. Zammad shows the cost of keeping two threads:
conversion loses the history.

## The decisions

### 1. One conversation, two lifecycles on it (calls reserved as a third)

- `HelpdeskConversation` holds the thread and every access rule: organisation, requester,
  department, assignee, the two sequence counters, `isOpen`.
- `HelpdeskTicket` (0..1 per conversation) is the ticket lifecycle: number, subject, status,
  priority, SLA, satisfaction. `HelpdeskChatSession` (0..n, at most one not ended, by a partial
  unique index) is the chat lifecycle: queued, offered, active, ended, rated. `HelpdeskCall` is
  reserved by the design (`HelpdeskMessageKind.CALL`, `callId` on a message, a live stream kind)
  and not built.
- **Converting a chat to a ticket inserts a ticket row on the same conversation** and ends the
  session. No message is copied. A conversation that has a ticket takes no new chat session: a
  visitor's message there is a reply on the ticket.
- `isOpen` has one writer, `recomputeIsOpen`, called by the ticket and session services in the
  transaction that changes their state.
- The trade-off: a join when the desk filters on ticket status or priority, and one denormalised
  flag. The gain: each lifecycle is a small closed state machine with its own CHECKs, and one
  visibility predicate on one table guards both.

### 2. One opt-in module, `helpdesk`, with departments in the kernel

- The module is `src/modules/helpdesk/`, opt-in like `chat_bots`, with features `helpdesk_tickets`,
  `helpdesk_chat` and, later, `helpdesk_translation`. Layer folders are named `helpdesk`; tables
  are prefixed `helpdesk_`.
- `Department` and `DepartmentMember` are **kernel** tables, scoped to an organisation, with
  `/admin/departments` and the capability `departments:manage`. A role is instance-wide vocabulary
  and a membership holds one role, so a team cannot be a role. Other parts of the back office
  (forms, cases, the order desk) may route to a department later.
- A department membership is inert while the person's organisation membership is not active.

### 3. Access: verbs from the role, reach from the department

- Capabilities: `helpdesk:work` (membership-bound: the queues of your departments and whatever is
  assigned to you), `helpdesk:assign`, `helpdesk:oversee` (and `helpdesk:oversee@all_orgs`),
  `helpdesk:configure`, `helpdesk:moderate`, `helpdesk:reports`.
- System roles `support_agent` (`work`) and `support_lead` (`work`, `assign`, `oversee`,
  `moderate`, `reports`).
- One predicate, in a Prisma form and an SQL form, decides what an operator sees; every list,
  count, search, sub-resource and socket audience uses it. Out of scope answers 404.
- **O3 (a):** a conversation with no department is seen by every operator with `helpdesk:work`.
  The organisation setting `helpdesk_unrouted_visible_to` (`agents`, the default, or `leads`)
  restricts it.

### 4. Seller operators reach `/admin`, bounded by their organisation (O2 (a))

- A marketplace seller's owner invites an operator with a role; **accepting an invitation whose
  role holds a capability grants the account back-office reach** (`User.role = ADMIN`), behind the
  organisation setting `organization_members_reach_admin`, on by default. It is audited, and
  removing the last role-bearing membership of an account with no root role takes it back.
- The condition the maintainer set: first check what an account flagged `ADMIN` with no root role
  can reach under `/admin`, and fix any route that rests on the flag alone. That check is a test
  that enumerates every `/admin` operation, so it keeps holding.
- With `X-Organization: <seller>` such an operator holds that membership's capabilities and nothing
  at the root.

### 5. Marketplace routing for the helpdesk only

Conversations belong to an organisation, and a seller's widget is named by a public key of its own.
**This is not a general marketplace decision.** The core stays "one shop whose organisations own
content": storefront settings, payments and catalogues are unchanged. A later product decision may
extend it; this one does not.

### 6. Realtime: two kernel changes to the layer

- **K3, principals.** The realtime layer admits a subject that is not a user: a module declares a
  principal type through the `realtimePrincipals` slot (`stillStands`, a connection ceiling). The
  widget's visitor is the first. A principal ticket is bound to its topics and to the `Origin` of
  the request that asked for it; owner and capability audiences refuse a principal.
- **K4, live kinds (O1 (a)).** A stream kind may declare `delivery: "live"`: published over Redis
  pub/sub, **never written and never replayed**. Typing and "who is viewing" use it; call
  signalling will. The other side only needs to know that someone is typing now.
- Presence is not taken from the socket: an operator's heartbeat is a Redis key with a TTL, per
  organisation, the same from the panel and a mobile app.

### 7. Messages

- Public messages cannot be changed. An internal note may be edited by its author for 10 minutes.
  Redaction (`helpdesk:moderate`) empties the body and keeps the row and its sequence numbers.
- Two counters per conversation, `seq` (everything) and `publicSeq` (what the requester sees), both
  gapless for their reader, so a requester's numbering never reveals how many notes exist.
- A message with a client id (`clientMessageId`) or a channel id (`externalId`) is stored once.
- The database is the source of truth; the socket tells a client to look. A publish that failed is
  retried by a sweep from the row (`publishedAt`).

### 8. Translation (phase 5), and rule 8

- Opt-in, translated **when an operator views** the message, with contact details masked before the
  call and restored after. Off by default behind the kill switch `content_automation`, the feature
  `helpdesk_translation` and an organisation setting.
- **Rule 8 holds as it is:** any configured translation provider through the existing registry,
  every call in the usage ledger, the kill switch, alerts, and **no spend ceiling**. The optional
  per-purpose hourly limit is a **rate limit**, not a spend ceiling; nobody should read it as the
  ceiling the rule forbids.
- An outgoing translated reply waits in an outbox item, not as a stored public message, so the
  message table never holds a public message nobody was sent.

### 9. Data lifecycle

- **Retention (O4 (a)):** closed conversations are purged 730 days after `closedAt`, set by one
  instance setting, `helpdesk_retention_days`, floor 30. A per-organisation horizon needs the
  retention registry extended and waits for a seller who asks.
- **Export:** a requester's conversations, tickets, sessions and public messages. **Internal notes
  are not exported**, on the remarks precedent: they are the organisation's working memory.
- **Erasure:** the conversation is detached and its snapshot of the requester scrubbed; the
  requester's message bodies become a tombstone; operator messages stay.

### 10. What the core does not ship

No widget UI: the core ships the API, the client contract and a minimal example client outside the
build. The widget package and an operator mobile app are separate repositories.

## Consequences

- The kernel grows by one concept (departments), one account rule (reach by invitation) and two
  realtime capabilities (principals, live kinds). Each is its own pull request with its own tests.
- Every new table owes its registries (privacy class, tenant scope with a leakage row factory,
  retention, history, export), as for any model.
- The work is in phases: P0 this record, P1 the kernel, P2 the ticket desk, P3 live chat, then
  SLA and reports, translation, email, marketplace channels and calls, each shippable by itself.

## Sources

1. Zendesk, conversations key concepts,
   https://developer.zendesk.com/documentation/conversations/getting-started/key-concepts/ ; chat
   API, https://developer.zendesk.com/api-reference/live-chat/chat-api/chats/
2. Intercom, convert a conversation to a ticket,
   https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/convertconversationtoticket.md
3. Zammad, `db/migrate/20120101000010_create_ticket.rb` and `app/models/chat/session.rb`,
   https://github.com/zammad/zammad
4. Freshworks, resolving a conversation and creating a ticket,
   https://crmsupport.freshworks.com/support/solutions/articles/50000004540-resolving-a-conversation-and-creating-ticket
5. Chatwoot, `db/schema.rb`, https://github.com/chatwoot/chatwoot
6. Front, conversations, https://dev.frontapp.com/reference/conversations.md
7. Zammad, group permissions,
   https://admin-docs.zammad.org/en/latest/manage/groups/group-permissions.html
