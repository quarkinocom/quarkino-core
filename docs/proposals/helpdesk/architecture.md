# Helpdesk: the final architecture

For the engineer who implements it. It consolidates the proposal documents with the changes in
`review.md`. Where this document and a proposal document disagree, this one holds. Where it is
silent (product behaviour, edge cases, error-key lists, SLA arithmetic, calendar shape, canned
replies, search), the proposal documents hold.

Markers: **[V]** read in the code on `fix/editorial-r2`; **[I]** proposed here, not verified by
running anything.

Contents: 1 shape · 2 module tree · 3 kernel changes · 4 data model · 5 realtime · 6 protocol ·
7 notifications · 8 access · 9 API · 10 jobs · 11 extension room · 12 translation · 13 testing

---

## 1. The shape in one page

```
                       ┌────────────────────────────────────────────┐
                       │ HelpdeskConversation  (thread + access)     │
                       │ org · requester · department · assignee     │
                       │ lastSeq · lastPublicSeq · isOpen            │
                       └───────┬───────────────┬───────────────┬────┘
              0..1             │      0..n     │       0..n    │
        ┌──────────────┐  ┌────┴──────────┐  ┌─┴────────────┐  │ 1..n
        │HelpdeskTicket│  │HelpdeskChat-  │  │HelpdeskCall  │  │
        │number·status │  │Session        │  │(reserved)    │  ▼
        │priority·SLA  │  │state·queue·   │  └──────────────┘ HelpdeskMessage
        │csat          │  │rating         │                   seq·publicSeq·rev
        └──────────────┘  └───────────────┘                   + Attachment (kernel)
```

- **The conversation** is what people can see and write in. Every access rule, every realtime
  topic and every message hangs on it.
- **A ticket** is a lifecycle on a conversation: number, subject, status, priority, SLA, CSAT.
- **A chat session** is a lifecycle on a conversation: queued, active, ended, rated.
- **Convert chat to ticket** inserts a ticket row for the same conversation and ends the session.
  No message is copied.
- A returning visitor's new chat is a new session on the same conversation while the previous
  session ended less than `helpdesk_chat_thread_reuse_hours` ago (default 24) **and the
  conversation has no ticket**; otherwise a new conversation.
- A conversation that has a ticket takes no new chat session. The visitor's message there is a
  reply on the ticket (it reopens a solved ticket; on a closed one it opens a follow-up, as the
  ticket rules say), and an operator who is online simply answers it live on the same thread.
  "Convert" is therefore refused with `helpdesk.already_a_ticket` on a conversation that has a
  ticket, and the 0..1 cardinality holds.

Two processes, as everywhere in the core: the API appends, publishes and answers; the worker
routes, sweeps, translates and notifies.

---

## 2. Module tree

Layer folders named `helpdesk`, the module definition under `src/modules/helpdesk/` [V:
`docs/handbook/where-things-live.md` ("the layers" are `src/routes/`, `src/controllers/`,
`src/services/`, `src/repositories/`; a module is "grouped by its definition, not by folder"),
and the `architecture` skill, "add the matching `src/<layer>/<feature>/` folder in each layer"].
One precedent goes the other way: `src/modules/engagement/newsletter/` holds its own routes,
controllers, services and repositories [V]. The documented rule is followed here; if the
maintainer prefers the newsletter layout for new modules, the tree below moves under
`src/modules/helpdesk/` unchanged in shape.

```
src/modules/helpdesk/
  unit.ts            id "helpdesk", optIn: true, dependsOn: [], features, contributes
  module.ts          defineModule: routes, workers, schedules
  domain.ts          capabilities, notificationEvents, domainEvents, streamKinds, auditActions,
                     uploadPolicies, clientScopes, eventHandlers, accountMergeSteps,
                     erasureDischargeSteps, organizationDeleteSteps, adminSearch, bulkActions,
                     dashboardWidgets, referenceData (system roles), realtimePrincipals (§3 K3)
  models.ts          one defineModel per table (§4.9)
  slots.ts           helpdeskChannels, helpdeskRoutingStrategies (declared here)
  messages/{en,fa}/helpdesk.ts
  public/index.ts    what another module may import: appendMessage, openConversation,
                     channel adapter types, the domain events

src/routes/helpdesk/
  admin-conversations.routes.ts   admin-tickets.routes.ts   admin-chats.routes.ts
  admin-settings.routes.ts        admin-agent.routes.ts     admin-widgets.routes.ts
  me-tickets.routes.ts            guest-tickets.routes.ts   widget.routes.ts
  service.routes.ts
src/controllers/helpdesk/         one controller file per routes file
src/models/helpdesk/              JSON schemas: conversation, message, ticket, chat, widget-config,
                                  realtime-events (the stream kinds' event schemas)
src/services/helpdesk/
  core/        conversation.service.ts  message.service.ts  visibility.ts  operator-scope.ts
               read-state.service.ts    participant.service.ts  redaction.service.ts
  ticket/      ticket.service.ts  ticket-status.ts (pure)  guest-link.service.ts  intake.service.ts
  chat/        chat-session.service.ts  chat-state.ts (pure)  widget.service.ts
               visitor.service.ts  availability.service.ts
  routing/     assignment.service.ts  routing.service.ts  presence.service.ts
  realtime/    kinds.ts  publisher.ts  audiences.ts
  notify/      events.ts  dispatcher.ts  attention.ts
  sla/         calendar.ts (pure)  sla.service.ts            (phase 4)
  translation/ detect.ts  mask.ts  translation.service.ts  outbox.service.ts   (phase 5)
  channels/    define.ts  widget.channel.ts  portal.channel.ts
  lifecycle/   erasure.ts  export.ts  merge.ts  retention.ts  organization-delete.ts
src/repositories/helpdesk/        conversation, message, ticket, chat-session, read-state,
                                  participant, widget, visitor, agent-profile, settings,
                                  canned-reply, block, outbox  (only these import Prisma)
src/lib/queue/workers/helpdesk.worker.ts     one queue "helpdesk", job name dispatch
prisma/schema/helpdesk/           conversations.prisma  tickets.prisma  chat.prisma
                                  settings.prisma  translation.prisma
test/…                            §13
docs/helpdesk.md  docs/helpdesk-operator-api.md  docs/endpoints/scenarios/helpdesk/*
```

**Kernel versus module**

| Piece                                                                        | Lives in                                      | Why                                                   |
| ---------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------- |
| `Department`, `DepartmentMember`, `/admin/departments`, `departments:manage` | kernel                                        | The accepted decision; other modules will route to it |
| Realtime: principals, live kinds                                             | kernel (`src/services/realtime/`)             | Layer changes, useful to any module                   |
| Invitation acceptance promotes to the back office                            | kernel (`organization/invitation.service.ts`) | An account flag                                       |
| Usage purpose `conversation_translation`; push `collapseKey`                 | kernel                                        | Closed lists                                          |
| Everything else                                                              | module                                        |                                                       |

**Extension points the module declares** (`slots.ts`, `declareSlot` as in `chat_bots/slots.ts` [V]):

- `helpdeskChannels`: `{ key, capabilities: { typing, receipts, attachments, richText },
deliver(message, conversation): Promise<{ externalId? }> }`. The widget and the portal are the
  two built in (their `deliver` is a no-op: the socket is the delivery). Email, a messenger bridge
  and WhatsApp are later adapters.
- `helpdeskRoutingStrategies`: `{ key, pick(candidates, conversation) }`. `round_robin` and
  `least_loaded` are built in.

It also fills existing kernel slots: `filterPoints` (an inbound-message filter for moderation,
later), `fieldOptionSources` (departments as a form field's options).

---

## 3. Kernel changes

Each is its own pull request with its own tests. K1 and K2 block ticketing; K3 and K4 block chat
only; K5 and K6 are small.

| #   | Change                                         | Files and functions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | Departments                                    | `prisma/schema/kernel/departments.prisma`; `src/services/department/`; `src/repositories/department/`; `src/routes/admin/departments.routes.ts`; capability `departments:manage`; registries; leakage rows. Model as in `shared-foundations.md` §3.4, unchanged.                                                                                                                                                                                                                                                                  |
| K2  | Back-office reach by invitation                | `organization/invitation.service.ts` `acceptInvitation`: inside the existing transaction, when the invitation's role holds at least one capability and the organisation setting `organization_members_reach_admin` is on, set `User.role = "ADMIN"`. Audit `account.admin_reach_granted` with the invitation id. Removing the last role-bearing membership of an account that holds no root role assignment sets it back (`membership-admin.service.ts`, the removal path). Needs owner confirmation (`roadmap-final.md` §5, O2). |
| K3  | Realtime principals                            | §5.1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| K4  | Realtime live kinds                            | §5.2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| K5  | `conversation_translation` in `USAGE_PURPOSES` | `automation/usage.service.ts:30` [V]; check for a CHECK constraint on the column first                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| K6  | Push collapse key (optional)                   | `NotifyOptions.collapseKey?: string`; `providers/push-fcm.provider.ts` sets `android.collapseKey` and `apns-collapse-id`; `providers/push.provider.ts` sets the web-push `tag`                                                                                                                                                                                                                                                                                                                                                    |

---

## 4. Data model

Tables are prefixed `helpdesk_`. Ids are cuid. Columns are snake_case through `@map` (omitted
below for width). Every table has `createdAt`; mutable ones have `updatedAt`.

### 4.1 Enums

```prisma
enum HelpdeskTicketStatus   { NEW OPEN PENDING ON_HOLD SOLVED CLOSED }
enum HelpdeskPriority       { LOW NORMAL HIGH URGENT }
enum HelpdeskChatState      { QUEUED OFFERED ACTIVE ENDED }
enum HelpdeskAuthorType     { REQUESTER AGENT SYSTEM INTEGRATION }
enum HelpdeskVisibility     { PUBLIC INTERNAL }
enum HelpdeskMessageKind    { TEXT EVENT CALL }
```

`channel` is a string, validated against the `helpdeskChannels` slot: `portal`, `widget`, `form`,
`api`, `agent`, later `email`, `telegram`, `whatsapp`.

### 4.2 `HelpdeskConversation`

```prisma
model HelpdeskConversation {
  id                     String   @id @default(cuid())
  organizationId         String
  channel                String                    // origin channel key
  widgetId               String?
  externalThreadId       String?                   // a channel's own thread id (email, messenger)

  requesterUserId        String?                   // SetNull on erasure
  requesterVisitorId     String?
  requesterName          String?                   // snapshot; scrubbed on erasure
  requesterEmail         String?
  requesterPhone         String?
  requesterLocale        String?
  customerLanguage       String?                   // BCP 47

  departmentId           String?                   // kernel Department, onDelete: Restrict
  assigneeId             String?                   // the one current owner
  isOpen                 Boolean  @default(true)   // any open ticket or session not ENDED
  closedAt               DateTime?                 // set when isOpen turns false, cleared when it turns true
  isSpam                 Boolean  @default(false)
  tags                   String[] @default([])
  mergedIntoId           String?

  lastSeq                Int      @default(0)
  lastPublicSeq          Int      @default(0)
  lastMessageAt          DateTime?
  lastRequesterMessageAt DateTime?
  lastAgentMessageAt     DateTime?
  lastPreview            String?                   // ≤ 140 chars of the last PUBLIC message
  lastEmailedPublicSeq   Int      @default(0)      // §7.3
  searchVector           Unsupported("tsvector")?  // phase 4

  createdById            String?
  createdAt              DateTime @default(now())
  updatedAt              DateTime @updatedAt

  @@index([organizationId, isOpen, departmentId, lastMessageAt])
  @@index([organizationId, assigneeId, isOpen, lastMessageAt])
  @@index([requesterUserId, lastMessageAt])
  @@index([requesterVisitorId, lastMessageAt])
  @@unique([organizationId, channel, externalThreadId])   // NULLs distinct
  @@map("helpdesk_conversations")
}
```

In the migration's SQL:

- `CHECK (requester_user_id IS NOT NULL OR requester_visitor_id IS NOT NULL OR requester_email IS NOT NULL)`;
- a partial index `(organization_id, department_id, last_message_at) WHERE assignee_id IS NULL AND is_open`
  for the unassigned queue;
- a GIN index on `tags`.

`isOpen` is written only by `ticket.service.ts` and `chat-session.service.ts`, in the transaction
that changes their own state: `isOpen = (ticket.status NOT IN (SOLVED, CLOSED)) OR EXISTS(session
NOT ENDED)`. One function, `recomputeIsOpen(tx, conversationId)`, is the only writer; a test
enumerates the status transitions and asserts it.

### 4.3 `HelpdeskTicket`

```prisma
model HelpdeskTicket {
  conversationId     String   @id                 // 0..1 per conversation
  organizationId     String                       // copied; for the number and the status index
  number             Int
  subject            String                       // ≤ 250
  status             HelpdeskTicketStatus @default(NEW)
  statusId           String?                      // custom status, phase 4
  priority           HelpdeskPriority @default(NORMAL)
  categoryId         String?
  customFields       Json     @default("{}")
  sourceType         String?                      // form_submission | order | case | chat
  sourceId           String?
  firstResponseAt    DateTime?
  slaPolicyId        String?
  firstResponseDueAt DateTime?
  nextResponseDueAt  DateTime?
  resolutionDueAt    DateTime?
  slaPausedAt        DateTime?
  slaPausedSeconds   Int      @default(0)
  solvedAt           DateTime?
  closedAt           DateTime?
  reopenCount        Int      @default(0)
  csatScore          Int?
  csatComment        String?
  csatAt             DateTime?
  followUpOfId       String?                      // a closed ticket's conversation id
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt

  @@unique([organizationId, number])
  @@index([organizationId, status, priority])
  @@index([status, solvedAt])                     // auto-close sweep
  @@index([sourceType, sourceId])
  @@map("helpdesk_tickets")
}
```

Partial indexes in SQL on the three due columns `WHERE status NOT IN ('SOLVED','CLOSED')`.
`number` comes from `HelpdeskCounter(organizationId, nextNumber)`, incremented in the create
transaction (`UPDATE … RETURNING`), so a rollback burns nothing. Check first whether
`numbering.service.ts` takes a non-fiscal series; use it if it does.

### 4.4 `HelpdeskChatSession`

```prisma
model HelpdeskChatSession {
  id             String   @id @default(cuid())
  conversationId String
  organizationId String
  departmentId   String?                          // at queue time; for the queue index and reports
  state          HelpdeskChatState @default(QUEUED)
  agentId        String?                          // who served it; kept after the end
  firstSeq       Int                              // the conversation seq range it covers
  lastSeq        Int?
  queuedAt       DateTime @default(now())
  offeredAt      DateTime?
  acceptedAt     DateTime?
  endedAt        DateTime?
  endedBy        String?                          // requester | agent | idle | system | converted
  missed         Boolean  @default(false)
  ratingUp       Boolean?
  ratingComment  String?
  pageUrl        String?                          // origin + path, query stripped
  idleWarnedAt   DateTime?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt

  @@index([organizationId, state, departmentId, queuedAt])
  @@index([state, updatedAt])                     // idle sweep
  @@index([conversationId, createdAt])
  @@map("helpdesk_chat_sessions")
}
```

A partial unique index in SQL: `(conversation_id) WHERE state <> 'ENDED'`. State machine as in
`livechat-technical.md` §2.1, without the `ENDED → ACTIVE` edge: a message after the end opens a
new session on the same conversation.

### 4.5 `HelpdeskMessage`

```prisma
model HelpdeskMessage {
  id              String   @id @default(cuid())
  conversationId  String
  seq             Int
  publicSeq       Int?                            // set iff visibility = PUBLIC
  kind            HelpdeskMessageKind @default(TEXT)
  visibility      HelpdeskVisibility  @default(PUBLIC)
  authorType      HelpdeskAuthorType
  authorUserId    String?
  authorVisitorId String?
  body            String?                         // ≤ 20 000 chars; null when redacted
  bodyLanguage    String?
  event           Json?                           // kind EVENT: { type, … } closed per type
  callId          String?                         // kind CALL
  channel         String                          // the channel it arrived or left by
  clientMessageId String?
  externalId      String?                         // a channel's id for it (email Message-ID …)
  translationOf   Json?                           // { originalText, originalLanguage }
  rev             Int      @default(0)            // +1 on edit, redaction, translation change
  editedAt        DateTime?
  redactedAt      DateTime?
  redactedById    String?
  publishedAt     DateTime?                       // realtime publish succeeded (§5.6)
  createdAt       DateTime @default(now())

  @@unique([conversationId, seq])
  @@unique([conversationId, publicSeq])
  @@unique([conversationId, clientMessageId])
  @@unique([conversationId, externalId])
  @@index([authorUserId])
  @@map("helpdesk_messages")
}
```

In SQL: `CHECK ((visibility = 'PUBLIC') = (public_seq IS NOT NULL))`, and a partial index
`(created_at) WHERE published_at IS NULL` for the republish sweep.

- **Ordering.** Both counters are taken under the conversation's row lock in the append
  transaction. They are gapless per reader.
- **Idempotency.** `clientMessageId` (a UUID from the client) for the widget, the portal and the
  panel; `externalId` for channels. Insert first, catch the unique violation, return the original
  with 200. The kernel `Idempotency-Key` store cannot serve a visitor: its owner is a `userId` or
  a `clientId` [V: `idempotency/idempotency-store.ts`].
- **Immutability.** A public message is never edited. An internal note may be edited by its
  author for 10 minutes: `body` changes, `editedAt` set, `rev + 1`, `message_updated` published.
  No revision table in the first release.
- **Redaction** (`helpdesk:moderate`): `body = null`, `redactedAt`, `redactedById`, attachments
  unlinked, `rev + 1`, audited. The row and both sequence numbers stay.
- **Soft delete.** There is none. A conversation leaves by retention, a message by redaction or
  erasure.

### 4.6 `HelpdeskReadState`, `HelpdeskParticipant`

```prisma
model HelpdeskReadState {
  conversationId String
  readerKey      String          // "requester" | "user:<id>"
  deliveredSeq   Int @default(0) // requester: publicSeq; operator: seq
  readSeq        Int @default(0)
  updatedAt      DateTime @updatedAt
  @@id([conversationId, readerKey])
  @@map("helpdesk_read_states")
}

model HelpdeskParticipant {
  conversationId String
  userId         String
  role           String          // follower | mentioned | collaborator
  createdAt      DateTime @default(now())
  @@id([conversationId, userId])
  @@index([userId])
  @@map("helpdesk_participants")
}
```

Writes are `GREATEST(old, new)`. A participant row never grants visibility: the predicate does.

### 4.7 Chat, settings and the rest

Unchanged from the proposal unless listed:

| Model                                                                                                                            | Source                             | Change                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HelpdeskWidget`                                                                                                                 | `livechat-technical.md` §2.2       | none                                                                                                                                                                 |
| `HelpdeskVisitor`                                                                                                                | §2.4 there                         | none                                                                                                                                                                 |
| `HelpdeskAgentProfile`                                                                                                           | §2.5 there                         | drop `mobileHeartbeatAt`, `availableOnMobile` (presence is Redis, §5.5)                                                                                              |
| `HelpdeskMessageTranslation`                                                                                                     | §2.6 there                         | none                                                                                                                                                                 |
| `HelpdeskOutboxItem`                                                                                                             | new, §12                           | `id, conversationId, authorUserId, position, body, attachmentIds, translate, state (pending \| translating \| failed \| sent \| discarded), errorClass?, messageId?` |
| `HelpdeskCategory`, `HelpdeskDepartmentSettings`, `HelpdeskCounter`, `HelpdeskCannedReply`, `HelpdeskGuestLink`, `HelpdeskBlock` | `ticketing-technical.md` §2.5–2.13 | none                                                                                                                                                                 |
| `HelpdeskStatus`, `HelpdeskCustomField`, `HelpdeskCalendar`, `HelpdeskSlaPolicy`, `HelpdeskSlaEvent`                             | §2.7–2.11 there                    | `HelpdeskSlaEvent` keys on the ticket                                                                                                                                |
| `HelpdeskCall`                                                                                                                   | §11 here                           | reserved, not built                                                                                                                                                  |

### 4.8 Retention, erasure, export

- **Retention.** `HelpdeskConversation` is `purgeable(reason, { by: "age", days: 730, settingKey:
"helpdesk_retention_days", floorDays: 30 })` [V: the `PurgeWindow` shape in
  `retention/policy.ts`], aged from `closedAt`. A purge job names one column and takes no filter
  [V: `retention/registry.ts` `PurgeJobDefinition`], and rows with a null column must be left
  alone: confirm that for a nullable column before relying on it, or the job needs a filter. Children
  go by foreign-key cascade and are declared the way existing cascade children are (read one in
  `policy.ts` first; several say "goes … by cascade"). Spam with no agent reply: 30 days.
  `HelpdeskVisitor` with no conversation: 30 days.
- **Erasure** of a requester: conversation `detach` and scrub the snapshot columns; the
  requester's message bodies become the tombstone; their translations and attachments are
  deleted; agent messages, timestamps and ticket and session rows stay; the visitor row is
  deleted. An `erasureDischargeSteps` entry closes their open tickets and ends their sessions.
- **Export** section `support`: the requester's conversations, tickets, sessions and public
  messages. Internal notes are not exported (accepted).

### 4.9 Registries (`src/modules/helpdesk/models.ts`)

| Model                  | scope                                                                                | personalData                                                                | retention                | merge                                                         |
| ---------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------- |
| `HelpdeskConversation` | `scoped()`                                                                           | personal; link `requesterUserId`; export `full`; erase `detach` + scrub     | purgeable 730 / floor 30 | `moves` (`requesterUserId`); `assigneeId`, `createdById` stay |
| `HelpdeskTicket`       | `scoped("HelpdeskConversation")`                                                     | personal by parent; export `full` (requester-visible fields)                | cascade                  | —                                                             |
| `HelpdeskChatSession`  | `scoped("HelpdeskConversation")`                                                     | personal by parent; `agentId` stays; export `summary`                       | cascade                  | `stays` (`agentId`, acted)                                    |
| `HelpdeskMessage`      | `scoped("HelpdeskConversation")`                                                     | personal; export `full` for PUBLIC; erase: tombstone the requester's bodies | cascade                  | `moves` (`authorUserId`)                                      |
| `HelpdeskReadState`    | `scoped("HelpdeskConversation")`                                                     | personal; export `none`; erase `delete`                                     | cascade                  | `{ step: "helpdesk.read_states" }`                            |
| `HelpdeskParticipant`  | `scoped("HelpdeskConversation")`                                                     | personal (`userId`); export `none`; erase `delete`                          | cascade                  | `moves`                                                       |
| `HelpdeskOutboxItem`   | `scoped("HelpdeskConversation")`                                                     | personal (`authorUserId`); export `none`; erase `delete`                    | purgeable 7 / floor 1    | `stays`                                                       |
| the rest               | as the proposal's tables (`ticketing-technical.md` §3, `livechat-technical.md` §2.8) |                                                                             |                          |                                                               |

Each scoped model owes a leakage row factory in `test/helpers/leakage/helpdesk.ts` and a
`TRUNCATE` entry if it has no foreign key.

---

## 5. Realtime

### 5.1 K3: principals (the visitor)

The layer learns a second kind of subject, which is not a user.

| File                                                     | Function                                                                         | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `define.ts`                                              | `StreamSubject`                                                                  | Add `readonly principal: { readonly type: string; readonly id: string } \| null`. A user's subject has `principal: null`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| new `principals.ts` + a kernel slot `realtimePrincipals` | —                                                                                | A module declares `{ type, stillStands(id): Promise<boolean>, maxConnections: number }`. The kernel never imports a module's table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `tickets.ts`                                             | `Held`, new `issuePrincipalTicket(principal, topics, { origin })`, `spendTicket` | `Held` becomes a union. A principal ticket has a non-empty `topics` list (never null) and the `Origin` of the request that asked for it. `spendTicket` builds `{ userId: null, principal, isOperator: false, can: () => false }` and asks the resolver's `stillStands`. Exported through `src/modules/kernel/public/realtime.ts`; the HTTP `POST /realtime/tickets` stays user-only.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `authorize.ts`                                           | `subjectStillStands`, `mayRead`, `authoriseTopics`                               | `stillStands` asks the resolver for a principal. `owner` and `capability` audiences refuse a principal. `needsSubject` is false when a principal is present.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ws.ts`                                                  | `admitWs`, `requireHub`, `checkHandshakeOrigin`                                  | Admit when `userId !== null \|\| principal !== null`. Seat holder key is `userId ?? "p:<type>:<id>"`. `checkHandshakeOrigin` runs in `onRequest`, before the ticket is spent, so it cannot know the principal. Change: when the request carries `?ticket=` and its `Origin` is not on the instance allow-list, `checkHandshakeOrigin` does not refuse; it records "origin unvetted" on the request. `admitWs`, after spending the ticket, then requires: a user ticket → refuse an unvetted origin (today's behaviour); a principal ticket → the `Origin` must equal the one stored in the ticket. A cookie-only handshake is refused in `onRequest` exactly as today. This is safe because a ticket is not ambient authority: it was issued to a request that passed the widget's CORS allow-list with the visitor header. |
| `limits.ts`                                              | `ConnectionSeats.take`, `Seat`                                                   | Rename `userId` to `holder`, take the ceiling as a parameter (`maxPerUser` for a user, the resolver's `maxConnections` for a principal, default 3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `serve.ts`                                               | `serveSse`                                                                       | Same admission rule, so SSE works with a principal ticket.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

A principal's connection has no token expiry, so it ends at `realtime_max_connection_minutes`
(60) with `rt.reauth` [V: `settings.ts` `connectionEndsAt`]. The widget mints a new ticket and
resumes with its cursor.

Tests (`test/integration/realtime-principal.test.ts`): connect; topic bound; a foreign topic
denied; a replayed ticket refused; a wrong `Origin` refused; a principal never passes `owner` or
`capability`; `stillStands` false ends the connection at the next recheck; the per-principal
ceiling; shutdown and resume; every existing realtime test still passes unchanged.

### 5.2 K4: live kinds (typing, viewers, call signalling)

`StreamKind` gains `delivery?: "logged" | "live"` (default `logged`).

| File                           | Change                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `define.ts` `assertStreamKind` | A live kind has `terminal: []`, no `coalesce`; `retention` is ignored and may be omitted.                                                                                                                                                                                                                                                                                                    |
| `api.ts` `publish`             | For a live kind: validate as now, then `PUBLISH rt:live:<topic>` with `{ n: name, d: json }`. No `appendEvent`. Returns offset 0. `read()` refuses a live kind.                                                                                                                                                                                                                              |
| `keys.ts`                      | `liveChannel(topic)`, `LIVE_PREFIX`.                                                                                                                                                                                                                                                                                                                                                         |
| `hub.ts` `connect`, `attach`   | The subscriber's `message` handler today treats a message as a contentless wake and reads the log [V: "a wake carries nothing"]. Add a branch on `LIVE_PREFIX`: decode and hand the event to every local reader of the topic, with offset 0 and no cursor change. `attach` subscribes to `liveChannel` for a live kind and skips the log read. A reader that cannot keep up drops the event. |

Properties: nothing is written, nothing is replayed, a client that reconnects simply receives the
next one. If the maintainer declines K4, the fallback is a logged kind with `{ maxEvents: 4,
ttlSeconds: 10 }` and an `at` timestamp the client uses to discard stale events; that is weaker
than "never persisted" and costs one `XADD` per keystroke burst.

### 5.3 Kinds, topics and audiences

Topic ids match `[A-Za-z0-9_-]{1,64}` [V: `keys.ts`]. `User` and `Organization` ids are cuids [V:
`identity.prisma`, `organizations.prisma`]: 25 characters, no underscore. `<orgId>_<userId>` is 51
characters and `_` is a safe separator.

| Kind                  | Delivery | Topic id                          | Audience (`authorize`)                                                                                                | Retention   | Slow reader   |
| --------------------- | -------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------- | ------------- |
| `helpdesk.thread`     | logged   | conversation id                   | the requester (user or visitor principal) of it; **not** operators                                                    | 500 / 24 h  | `disconnect`  |
| `helpdesk.threadLive` | live     | conversation id                   | same                                                                                                                  | —           | drop          |
| `helpdesk.desk`       | logged   | conversation id                   | operators who can see it (§8.2)                                                                                       | 1000 / 24 h | `disconnect`  |
| `helpdesk.deskLive`   | live     | conversation id                   | same                                                                                                                  | —           | drop          |
| `helpdesk.agent`      | logged   | `<orgId>_<userId>`                | that user, with an active membership holding `helpdesk:work` in that organisation                                     | 500 / 24 h  | `disconnect`  |
| `helpdesk.queue`      | logged   | `<departmentId>` or `org_<orgId>` | department members with `helpdesk:work`; `helpdesk:oversee` holders; for `org_…`, whoever may see the unrouted bucket | 1000 / 24 h | `drop_oldest` |
| `helpdesk.call`       | live     | call id                           | reserved (§11)                                                                                                        | —           | drop          |

All logged kinds declare `terminal: []`. All carry `feature: "helpdesk_tickets"` or
`"helpdesk_chat"` so the kind follows its feature [V: `StreamKind.feature`].

Operators read `desk`, never `thread`, so the requester topic's schema cannot be widened "for the
desk" by mistake. The publisher writes a public message to both.

**Connection budget** (16 topics, 5 connections per person [V]):

- Requester: `thread` + `threadLive` per open conversation. Normally 2.
- Operator: `agent` (1) + one `queue` per department (1–8) + `desk` and `deskLive` of the
  **focused** conversation (2). Other assigned conversations are followed through
  `agent.conversation` summary events, so five concurrent chats cost no extra topic.

**Audience cost.** The layer re-asks every topic every `realtime_recheck_seconds` (60) with no
cache [V: `ws.ts` `revalidate`]. `audiences.ts` therefore answers from two in-process caches with
a 30 s lifetime: `operatorScope(userId, orgId)` (capabilities in that organisation, plus department ids) and
`conversationAccess(conversationId)` (organisation, department, assignee, requester ids). A
revoked operator therefore loses a topic within 90 s; the REST routes deny at once.

### 5.4 Events

Every schema is closed and bounded. `seq` on `thread` events is the `publicSeq`; on `desk` events
it is the `seq`, with `publicSeq` beside it.

**`helpdesk.thread`**

| Event              | Data                                                                                                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `message`          | `{ id, seq, rev, kind, author: { type, name, avatarUrl }, body, language, translatedFrom, attachments: [{ id, name, mime, size, scanState }], clientMessageId, createdAt }` |
| `message_updated`  | `{ id, seq, rev, body, redacted }`                                                                                                                                          |
| `receipt`          | `{ side: "agent", readSeq }`                                                                                                                                                |
| `session`          | `{ id, state, queuePosition, estimatedWaitSeconds, agent: { name, avatarUrl } \| null, endedBy }`                                                                           |
| `ticket`           | `{ number, statusCategory, statusLabel }` (the requester-facing label only)                                                                                                 |
| `rating_requested` | `{ sessionId }`                                                                                                                                                             |

**`helpdesk.desk`**

| Event             | Data                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| `message`         | thread's fields + `{ publicSeq, visibility, authorUserId, original: { text, language } \| null, channel }`           |
| `message_updated` | `{ id, seq, rev, body, redacted, editedAt }`                                                                         |
| `receipt`         | `{ side: "requester", deliveredPublicSeq, readPublicSeq }` or `{ side: "agent", userId, readSeq }`                   |
| `conversation`    | `{ assigneeId, departmentId, isOpen, tags }`                                                                         |
| `ticket`          | `{ status, statusId, priority, categoryId, sla: { firstResponseDueAt, nextResponseDueAt, resolutionDueAt, state } }` |
| `session`         | `{ id, state, agentId, queuedAt, acceptedAt, endedAt, endedBy }`                                                     |
| `translation`     | `{ messageId, language, state, text }`                                                                               |
| `outbox`          | `{ id, state, position, errorClass }`                                                                                |
| `participants`    | `{ userIds }`                                                                                                        |

**`helpdesk.threadLive`**: `typing { side: "agent", active }`.

**`helpdesk.deskLive`**: `typing { side, userId, active, target: "reply" | "note", preview }`,
`viewers { viewing: [userId], typing: [userId] }`. `preview` is the visitor's text, only when the
organisation enabled it, capped at 200 characters.

**`helpdesk.agent`**

| Event                    | Data                                                                                                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation`           | `{ id, kind: "ticket" \| "chat", number, lastSeq, lastPreview, lastMessageAt, unread, requesterName, isOpen, sessionState, ticketStatus }` — one per change to a conversation assigned to me |
| `assigned`, `unassigned` | `{ conversationId, by }`                                                                                                                                                                     |
| `mentioned`              | `{ conversationId, messageId, by }`                                                                                                                                                          |
| `transfer_offered`       | `{ conversationId, from, note }`                                                                                                                                                             |
| `presence`               | `{ status, effective }`                                                                                                                                                                      |
| `sla`                    | `{ conversationId, target, kind: "warning" \| "breached", dueAt }`                                                                                                                           |

**`helpdesk.queue`**: `conversation { id, kind, number, departmentId, assigneeId, isOpen,
lastMessageAt, lastPreview, priority, sessionState, queuedAt }`, `removed { id }`, `length { n,
longestWaitSeconds }`.

No event carries a requester's email, phone or IP. The desk reads the requester panel over REST.

### 5.5 Presence

Not from the socket (see `review.md` R5). In Redis, written by REST:

| Key                                                     | Written by                                                                                                                                                                                  | TTL            | Meaning                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------- |
| `hd:presence:<orgId>:<userId>`                          | `POST /admin/helpdesk/me/heartbeat` every 30 s, from any client (panel tab, mobile app in foreground, or a mobile app that declared "available in background" and renews on each push wake) | 75 s           | The operator is reachable                                       |
| `hd:attending:<conversationId>` (hash `userId → state`) | `POST …/conversations/{id}/presence { viewing \| typing \| left }`                                                                                                                          | 30 s per field | The operator is looking at it (collision, and push suppression) |
| `hd:req-online:<conversationId>`                        | the widget's `POST …/receipts` and a 30 s ping while open                                                                                                                                   | 75 s           | The requester has the thread open                               |

`effective(agent, org) = declared ONLINE AND presence key alive AND membership ACTIVE AND holds
helpdesk:work`. Declared status is `HelpdeskAgentProfile.status`, set by `PUT
/admin/helpdesk/me/status`. A stale key reads as AWAY; nothing is written on expiry. Scale: one
`SET … EX` per operator per 30 s and one `MGET` per routing pass; it works across any number of
API processes because no process holds the state.

Widget availability per department: `online` if an effective agent is under capacity; `busy` if
effective agents exist and all are at capacity; `offline` otherwise or outside the calendar.
Cached 5 s per widget in Redis.

### 5.6 Delivery guarantees

- **Source of truth:** the database. The socket only tells a client to look.
- **Order:** `seq` under the conversation row lock. Two concurrent sends may publish out of order;
  a client orders by `seq`.
- **At-least-once to connected clients:** the append commits, then publishes with `strict: true`
  and sets `publishedAt`. If the publish fails (Redis unreachable answers offset 0 [V:
  `api.ts`]), `publishedAt` stays null. The job `helpdesk.republish` (every 30 s) republishes
  rows with `published_at IS NULL AND created_at < now() - 5 s` from the row. Clients
  de-duplicate by message `id` and `rev`. The sweep stops for a row in three cases, each of which
  sets `publishedAt` so it is not retried: the realtime feature or the kind's feature is off
  (nobody is listening, and REST catch-up covers a later reader); the publish is refused as
  invalid (logged as an error: it is a bug, not an outage); the row is older than the kind's
  24 h retention.
- **Back-pressure:** the layer's own (`disconnect` then resume for logged kinds; drop for live
  ones; `rt.lagging` [V: `hub.ts`]). An event is capped at 16 KB of UTF-8 and `publish()` throws above it [V: `api.ts`
  `MAX_EVENT_BYTES`]; Persian text is two bytes a character. The publisher therefore measures
  **bytes**: when `body` plus `original.text` exceed 8 KB, both are cut at a character boundary
  and the event carries `truncated: true`; the client fetches the message by REST.
- **Rate limits** (`limitsApi.hit`): visitor messages 20/min and 200/h; visitor conversations
  3/h per visitor and 10/h per IP; typing 1 per 2 s per sender per conversation; receipts 1 per
  second; presence 1 per 2 s; principal tickets 6/min per visitor and 30/min per IP; operator
  messages 60/min.
- **Deploy or restart:** the hub sends `rt.shutdown` with a jittered retry and gives seats back
  [V: `hub.ts` `stop`, `limits.ts` `releaseAll`]. Clients reconnect to another process with their
  cursor. Presence keys survive (they are in Redis), so no agent flips to away and no chat is
  re-queued by a deploy. The worker's jobs carry stable job ids and are idempotent.

---

## 6. The client protocol

### 6.1 Connecting

| Client                           | How                                                                                                                                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operator (panel, mobile, a tool) | `POST /realtime/tickets { topics }` with the session → `wss://…/realtime/ws?ticket=…`; or the session cookie directly. Topics may be changed while connected (`subscribe`, `unsubscribe`).                       |
| Signed-in requester              | the same routes, topics `helpdesk.thread:<id>`, `helpdesk.threadLive:<id>`                                                                                                                                       |
| Anonymous visitor                | `POST /helpdesk/realtime-tickets` with `X-Helpdesk-Visitor` → `{ ticket, expiresInSeconds: 60, topics }` → the same WebSocket or SSE URL. Topics are fixed by the ticket: the visitor's open conversations only. |

### 6.2 Frames (the layer's, unchanged [V: `ws.ts` `wsFrame`, `parseOp`])

```json
→ { "op": "subscribe", "topics": ["helpdesk.desk:cm1…"], "cursor": "<last cursor>" }
→ { "op": "unsubscribe", "topics": ["…"] }
→ { "op": "ping" }
← { "type": "event", "name": "message", "topic": "helpdesk.desk:cm1…", "offset": 41,
    "data": { … }, "cursor": "…" }
← { "type": "rt.subscribed" | "rt.denied" | "rt.reset" | "rt.reauth" | "rt.shutdown" | "rt.lagging" | "rt.error", … }
```

A live kind's event has `"offset": 0` and does not move the cursor. Everything a person _does_ is
a REST call.

### 6.3 Sending

```
POST …/messages { body, attachmentIds?, clientMessageId, visibility?, basedOnSeq? }
  201 { message }      first time
  200 { message }      same clientMessageId again
```

The client shows the message as `sending` from its own `clientMessageId`, and replaces it when
either the response or the `message` event arrives (both carry `clientMessageId`).

### 6.4 Receipts

```
POST …/receipts { deliveredSeq?, readSeq? }     204
```

- The widget posts `deliveredSeq` when a `message` event arrives (coalesced, at most one per
  second) and `readSeq` when the thread is visible.
- Message state shown to an operator: `sent` (stored) → `delivered` (`deliveredPublicSeq ≥` its
  `publicSeq`) → `read`.
- Shown to a requester: `sent` → `seen` (`receipt.readSeq`), if the organisation enabled it.
- For a channel with its own receipts (WhatsApp, a messenger), the adapter writes the same two
  numbers. A per-message delivery table is added only when a channel reports failures per message.

### 6.5 Resume and catch-up

1. Keep, per conversation, the highest `seq` seen (requester: `publicSeq`), and the connection
   cursor.
2. **Reconnect within the log** (24 h, 500–1000 events): send the cursor; the layer replays what
   followed, then goes live. No REST call.
3. **`rt.reset`**, a first open, or more than 24 h away: call
   `GET …/messages?afterSeq=<n>&limit=100` until `items` is empty, then go live. For the lists,
   re-read `GET /admin/helpdesk/conversations?view=…` and `…/counts`.
4. **A gap** (`seq > last + 1`): wait 1 s for the missing event (concurrent publishes), then
   fetch `afterSeq=last`.
5. De-duplicate by `id`; for the same `id`, the higher `rev` wins.
6. **No socket at all** (a hostile proxy): poll `GET …/messages?afterSeq=` every 3 s while the
   thread is open, and `…/counts` every 15 s on the desk. Typing is simply absent.
7. `rt.reauth` is routine: refresh the session (or mint a visitor ticket), reconnect with the
   cursor.

---

## 7. Notifications

### 7.1 Rules

1. **The socket is not a notification.** It updates open screens. A notification is for someone
   who is not looking.
2. **One decision point.** `notify/dispatcher.ts` decides, per recipient, which kinds to send, and
   calls `notify(eventKey, context, { accounts | anonymous, onlyKinds, dedupeKey, origin,
collapseKey })` once [V: `NotifyOptions`]. Channel routing, templates, preferences, consent and
   locale stay the notification system's.
3. **Attention suppresses push and email.** An operator with a live `hd:attending` field for the
   conversation gets nothing but the socket. A requester whose `deliveredSeq` already covers the
   message gets no email.
4. **Status is the operator's quiet hours.** An operator declared OFFLINE gets in-app rows and
   email, never push. `notify()` has no quiet hours outside reminders [V], and this needs none.
5. **Batching is by key.** `dedupeKey` makes a replay a no-op; `collapseKey` (K6) makes a newer
   push replace an older one on the device; `limitsApi.hit` caps the rate.
6. **No message body in a push** unless `helpdesk_push_preview` is on.
7. **Groups** [V: `events/groups.ts`]: requester events are `enquiries`; "something came in and
   needs a person" is `ops_inbox`; person-to-person is `ops_collaboration`. Operators are
   addressed by account id (`accounts`), never through `ops_notification_emails`; see the
   verification note in §7.2.

### 7.2 Events (`defineNotificationEvent`)

Built-in copy in code is English only [V: `events/define.ts` `BUILT_IN_COPY_LOCALE = "en"`]; the
Persian copy ships as template rows with locale `fa`, the way other events' translations do.

**To verify in the notifications issue.** The comment above the `ops_*` groups says they are
"operator audiences" [V: `events/groups.ts`], and the one existing person-to-person operator event
declares `audience: { admin: true }` [V: `remark.events.ts`]. Whether an event in an `ops_*` group
may declare `audience: { user: true }` and be sent with `accounts` was not checked. If it may not,
the fallback is one new group, `support_desk` (not mandatory, not marketing, not digestible), for
the operator events; the requester events stay in `enquiries` either way.

| Key                            | Group             | transactional | guestCapable | Kinds routed by default |
| ------------------------------ | ----------------- | ------------- | ------------ | ----------------------- |
| `helpdesk.ticket_received`     | enquiries         | yes           | yes          | email, inbox            |
| `helpdesk.reply_waiting`       | enquiries         | yes           | yes          | email, push; sms off    |
| `helpdesk.ticket_solved`       | enquiries         | yes           | yes          | email, inbox            |
| `helpdesk.csat_request`        | enquiries         | no            | yes          | email, inbox            |
| `helpdesk.chat_transcript`     | enquiries         | yes           | yes          | email                   |
| `helpdesk.queue_new`           | ops_inbox         | no            | no           | inbox, push             |
| `helpdesk.chat_waiting`        | ops_inbox         | no            | no           | push                    |
| `helpdesk.offline_message`     | ops_inbox         | no            | no           | inbox, push, email      |
| `helpdesk.requester_replied`   | ops_inbox         | no            | no           | push                    |
| `helpdesk.sla_warning`         | ops_inbox         | no            | no           | inbox, push             |
| `helpdesk.sla_breached`        | ops_inbox         | no            | no           | inbox, push, email      |
| `helpdesk.missed_chats_digest` | ops_inbox         | no            | no           | inbox, email            |
| `helpdesk.assigned`            | ops_collaboration | no            | no           | inbox, push             |
| `helpdesk.mentioned`           | ops_collaboration | no            | no           | inbox, push             |
| `helpdesk.transfer_offered`    | ops_collaboration | no            | no           | inbox, push             |
| `helpdesk.escalated`           | ops_inbox         | no            | no           | inbox, push             |

"push" is the kind: web push and FCM both, whichever devices the account registered.

### 7.3 The matrix

S = socket event (always, if connected). I = in-app inbox row. P = push. E = email. M = SMS.

| Event                               | Visitor (anonymous)          | Requester (account)                     | Assigned operator                                                             | Department operators                                         | Lead             | Owner / platform                            |
| ----------------------------------- | ---------------------------- | --------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------- | ------------------------------------------- |
| Ticket created                      | E (ack, with the guest link) | S · I · E (ack)                         | —                                                                             | S(queue) · I · P, one P per operator per minute with a count | —                | —                                           |
| Agent public reply                  | S; else E after the delay    | S; else P at once and E after the delay | —                                                                             | —                                                            | —                | —                                           |
| Requester message on a ticket       | —                            | —                                       | S(agent) · P if not attending                                                 | if unassigned: S(queue) · P rate-limited                     | —                | —                                           |
| Requester message in a chat         | —                            | —                                       | S(agent, desk) · P if not attending, one per conversation per 30 s, collapsed | —                                                            | —                | —                                           |
| Chat waiting, not picked up in 10 s | S(session, queue position)   | S                                       | —                                                                             | S(queue) · P to effective operators only                     | —                | —                                           |
| Nobody online (offline message)     | E (ack)                      | I · E (ack)                             | —                                                                             | I · P · E to members and the department's offline address    | I                | —                                           |
| Assigned to me / transferred to me  | S(session: agent joined)     | S                                       | S(agent) · I · P                                                              | S(queue: removed)                                            | —                | —                                           |
| Mentioned in a note                 | —                            | —                                       | S(agent) · I · P (the mentioned operator)                                     | —                                                            | —                | —                                           |
| SLA warning                         | —                            | —                                       | S(agent) · I · P                                                              | if unassigned: I                                             | —                | —                                           |
| SLA breached                        | —                            | —                                       | S(agent) · I · P                                                              | —                                                            | I · P · E        | —                                           |
| Ticket solved                       | E                            | S · I · E                               | —                                                                             | —                                                            | —                | —                                           |
| CSAT request                        | E                            | I · E                                   | —                                                                             | —                                                            | —                | —                                           |
| Chat ended, transcript asked        | E                            | E                                       | —                                                                             | —                                                            | —                | —                                           |
| Chats missed                        | —                            | —                                       | —                                                                             | —                                                            | I · E, one a day | —                                           |
| Buyer escalated (marketplace)       | —                            | —                                       | —                                                                             | —                                                            | —                | S(queue) · I · P to the platform department |
| Visitor banned, message redacted    | —                            | —                                       | —                                                                             | —                                                            | —                | audit only                                  |

**When, in detail**

- **Requester email after the delay.** An agent's public reply enqueues `helpdesk.notify-requester`
  with job id `nr:<conversationId>` and a delay of `helpdesk_email_delay_seconds` (default 120;
  0 for a ticket whose requester has no thread open). One job per conversation: a second reply
  inside the window does not add a job. When it fires it sends one `helpdesk.reply_waiting`
  email with every public agent message whose `publicSeq > max(deliveredSeq,
lastEmailedPublicSeq)`, then sets `lastEmailedPublicSeq`. If nothing qualifies, it sends
  nothing. `dedupeKey = reply:<conversationId>:<lastPublicSeq>`.
- **Requester push** (a customer mobile app) goes at once when `hd:req-online` is absent, with
  `onlyKinds: ["push"]`; the email still follows the delay rule, so a person who opens the push
  and reads gets no email.
- **SMS** is never default. An operator may route `helpdesk.reply_waiting` to SMS in the event's
  channel settings; it then follows the email rule, only for a requester with a phone and no
  email. SMS is a metered provider and stays under rule 8 as it is.
- **Operator push** is skipped when the operator attends the conversation, when their declared
  status is OFFLINE, or when their membership is not active. An operator with the app in the
  background has no attending key, so the push goes.
- **Operator inbox rows** are written for things to act on later (assignment, mention, transfer,
  SLA, offline message, new ticket in queue). Chat messages write none: the desk's unread
  (`lastSeq − readSeq`) is the record.
- **Preferences.** All operator events are switchable by the operator through the existing
  preference system. `ticket_received`, `reply_waiting`, `ticket_solved` are transactional.

---

## 8. Access control

### 8.1 Capabilities

| Capability                    | Meaning                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `helpdesk:work`               | Work the queues of the departments you are a member of, and whatever is assigned to you: read, reply, note, claim, release, change ticket status and priority, end a chat, convert. Defined as membership-bound; it takes no `:own` suffix in the first release.                                                                                           |
| `helpdesk:assign`             | Assign or transfer to somebody else, take over, merge, split, close by hand, within what you can see                                                                                                                                                                                                                                                       |
| `helpdesk:oversee`            | See every conversation of the acting organisation. With the `all_orgs` scope, of every organisation; each such read is audited. The stored grant is `helpdesk:oversee@all_orgs`: the scope separator is `@`, because the capability already holds a colon [V: `authz/capability-resolver.ts` `parseScopedCapability`]. The proposal writes it `:all_orgs`. |
| `helpdesk:configure`          | Widgets, department helpdesk settings, categories, shared canned replies, SLA, calendars, statuses, fields, translation settings                                                                                                                                                                                                                           |
| `helpdesk:moderate`           | Redact, mark spam, block and unblock                                                                                                                                                                                                                                                                                                                       |
| `helpdesk:reports`            | Metrics for what you can see                                                                                                                                                                                                                                                                                                                               |
| `departments:manage` (kernel) | Departments and their members                                                                                                                                                                                                                                                                                                                              |

System roles (reference data, synced): `support_agent` = `work`; `support_lead` = `work`,
`assign`, `oversee`, `moderate`, `reports`; `super_admin` = all.

### 8.2 The predicate (`services/helpdesk/core/visibility.ts`)

```
canSee(operator, conversation) :=
      org(conversation) = actingOrg                       -- or any org, with oversee@all_orgs
  AND ( has(helpdesk:oversee)
     OR conversation.assigneeId = operator
     OR ( has(helpdesk:work)
          AND ( conversation.departmentId IN departmentsOf(operator, actingOrg)
             OR ( conversation.departmentId IS NULL AND unroutedVisibleToAgents(actingOrg) ) ) ) )
```

- Two forms from one source: `conversationWhere(scope)` (Prisma) and `conversationSql(scope)`
  (raw SQL), as `visibility.ts` does for entries.
- `scope = operatorScope(userId, orgId)`: `{ orgId, allOrgs, oversee, work, departmentIds }`.
  REST builds it from the request's acting organisation; the socket audiences build it from the
  conversation's organisation. Both go through `scopedCapabilitiesForContext(globalScoped,
acting)` [V: `organization/acting-organization.ts`; it takes the account's global grants and an
  `ActingOrganization`, not a request, and outside the root it reads the **membership's** role],
  so the socket and REST cannot disagree. The socket side builds the `ActingOrganization` from
  the operator's membership in the conversation's organisation (`pickActingOrganization`; read it
  first).
- `helpdesk_unrouted_visible_to` (organisation setting): `agents` (default) or `leads`. With
  `leads`, an operator in no department sees only what is assigned to them, which is what `:own`
  was for.
- Used by: list, get, counts, every sub-resource (messages, attachments, receipts, presence),
  search, reports, bulk, and the four operator audiences. Out of scope is 404
  `helpdesk.conversation_not_found`.
- A meta-test enumerates the admin helpdesk routes and fails on a handler that loads a
  conversation by id without `findVisibleConversation()`.
- A mention of somebody who cannot see the conversation is refused; it never widens visibility.

### 8.3 Permission matrix

✔ allowed within the predicate; — refused (404 where the record is invisible, 403 where the verb
is missing).

| Action                                 | Requester        | Visitor          | `work`            | + `assign` | + `oversee`             | `configure` | `moderate`   | `oversee@all_orgs`      |
| -------------------------------------- | ---------------- | ---------------- | ----------------- | ---------- | ----------------------- | ----------- | ------------ | ----------------------- |
| Open a ticket / start a chat           | ✔ own            | ✔ own            | ✔ on behalf       | ✔          | ✔                       | —           | —            | —                       |
| Read a conversation                    | own, public only | own, public only | dept + assigned   | same       | whole org               | —           | visible ones | all orgs, audited       |
| Public reply, note                     | reply only       | reply only       | ✔                 | ✔          | ✔ if also `work`        | —           | —            | audited intervention    |
| Claim, release own                     | —                | —                | ✔                 | ✔          | —                       | —           | —            | —                       |
| Assign, transfer to another, take over | —                | —                | transfer own chat | ✔          | —                       | —           | —            | —                       |
| Ticket status, priority, tags          | solve, reopen    | —                | ✔                 | ✔          | —                       | —           | —            | —                       |
| End chat, convert to ticket            | end own          | end own          | ✔                 | ✔          | —                       | —           | —            | —                       |
| Merge, split, close by hand            | —                | —                | —                 | ✔          | —                       | —           | —            | —                       |
| Redact, spam, block                    | —                | —                | —                 | —          | —                       | —           | ✔            | ✔                       |
| Widgets, settings, SLA, shared replies | —                | —                | personal replies  | —          | —                       | ✔           | —            | instance-level          |
| Departments and members                | —                | —                | —                 | —          | —                       | —           | —            | `departments:manage`    |
| Reports                                | —                | —                | —                 | —          | org-wide with `reports` | —           | —            | all orgs with `reports` |
| Translate on demand                    | —                | —                | ✔                 | ✔          | ✔                       | —           | —            | —                       |

### 8.4 Requesters

- Signed in: `requesterUserId = me`, under `/me/helpdesk/…`, across organisations.
- Visitor: the conversation's `requesterVisitorId` equals the visitor the token names, and the
  widget's organisation equals the conversation's.
- Guest: one conversation, named by the guest link's token.
- The requester mappers and the `thread` schemas have no internal field. A scan test over the
  requester response schemas and the `thread` kinds fails on `visibility`, `authorUserId`,
  `assigneeId`, `seq` beside `publicSeq`, or any internal event type.

### 8.5 Seller operators

After K2: the seller's owner invites an operator with a role (`support_agent`); accepting gives
the account back-office reach. With `X-Organization: <seller>` their capabilities are that
membership's and nothing else (the acting organisation replaces, it does not add). A seller
operator with no root role holds nothing at the root.

### 8.6 Leakage tests

- A row factory per scoped model; organisation A's operator against organisation B's rows: list,
  get, count, search, bulk, report, realtime subscribe. Every answer equals "does not exist".
- The department matrix: {no dept, in dept, other dept, assigned in other dept, unrouted} ×
  {`work`, `work`+`assign`, `oversee`, `oversee@all_orgs`, nothing} × {list, get, messages,
  counts, subscribe `desk`, subscribe `queue`, search, bulk}.
- Requester isolation: user A / user B; visitor A / visitor B; a visitor token at another
  organisation's widget; a guest link on another ticket; a note never on `thread`.
- Seller operator with no root role reads the seller's `desk` topic; a root operator with no
  seller membership is denied; a suspended membership loses the topic at recheck.
- Each guard is seen failing once (rule 2): drop the department clause from the predicate and the
  matrix must name the cell.

---

## 9. API

Conventions for every operator client (panel, mobile app, a secondary tool):

- Session auth; `X-Organization` selects the acting organisation.
- The error envelope and `messageKey` from the registry; out of scope is 404.
- Lists follow `docs/list-contract.md` (`items`, `total`, `page`, `limit`, allow-listed `sort`
  and filters). Message lists are the one exception: `afterSeq` / `beforeSeq` and `limit`, with
  `lastSeq` in the answer.
- Every write that creates a message takes `clientMessageId`; other writes take the kernel
  `Idempotency-Key`.
- Every operation is in OpenAPI with `x-stability: experimental` at first, has a scenario
  document, and nothing is panel-only.
- `docs/helpdesk-operator-api.md` gives the call order: sign in → choose the organisation →
  `GET /admin/helpdesk/me` → start the heartbeat → open the socket (`agent`, `queue` topics) →
  lists and counts → open a conversation (`desk`, `deskLive`, presence) → catch up on reconnect →
  register a push device (`POST /me/push-devices`).

### 9.1 Operator (`/admin/helpdesk`, scope `admin`)

| Method and path                                                                                                                                      | Guard                                                           | Notes                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/conversations`                                                                                                                                 | `work` or `oversee`                                             | `view=mine\|unassigned\|department\|all\|following\|mentioned`, `kind=ticket\|chat`, `isOpen`, `departmentId`, `assigneeId`, `tag`, `channel`, `q`; ticket filters `status`, `priority`, `categoryId`, `sla=at_risk\|breached`; chat filter `sessionState`. Each item embeds `ticket` and `session` summaries and `unread`. |
| GET `/conversations/counts`                                                                                                                          | same                                                            | `{ mine, unassigned, byDepartment, mentioned, chatsWaiting, slaAtRisk }`                                                                                                                                                                                                                                                    |
| GET `/conversations/{id}`                                                                                                                            | visible                                                         | conversation + `ticket` + `session` + requester panel + participants                                                                                                                                                                                                                                                        |
| GET `/conversations/{id}/messages`                                                                                                                   | visible                                                         | `afterSeq`, `beforeSeq`, `limit`                                                                                                                                                                                                                                                                                            |
| POST `/conversations/{id}/messages`                                                                                                                  | `work`                                                          | `{ body, visibility, attachmentIds, clientMessageId, basedOnSeq, force, cannedReplyId, setTicketStatus, translate }`; 201 / 200; 202 `{ outboxItem }` when `translate` applies                                                                                                                                              |
| PATCH `/conversations/{id}/messages/{mid}`                                                                                                           | author of a note, 10 min                                        | `{ body }`                                                                                                                                                                                                                                                                                                                  |
| POST `/conversations/{id}/messages/{mid}/redact`                                                                                                     | `moderate`                                                      | `{ reason }`                                                                                                                                                                                                                                                                                                                |
| POST `/conversations/{id}/receipts`                                                                                                                  | visible                                                         | `{ readSeq }`                                                                                                                                                                                                                                                                                                               |
| POST `/conversations/{id}/presence`                                                                                                                  | visible                                                         | `{ state }`                                                                                                                                                                                                                                                                                                                 |
| POST `/conversations/{id}/typing`                                                                                                                    | visible                                                         | `{ active, target }`                                                                                                                                                                                                                                                                                                        |
| POST `/conversations/{id}/claim` · `/release`                                                                                                        | `work`                                                          | 409 `helpdesk.already_claimed`                                                                                                                                                                                                                                                                                              |
| POST `/conversations/{id}/assign`                                                                                                                    | `assign` (or `work` to transfer one's own chat)                 | `{ assigneeId?, departmentId?, note }`                                                                                                                                                                                                                                                                                      |
| PATCH `/conversations/{id}`                                                                                                                          | `work`                                                          | `{ tags }`                                                                                                                                                                                                                                                                                                                  |
| POST `/conversations/{id}/participants` · DELETE                                                                                                     | `work`                                                          | follow, unfollow                                                                                                                                                                                                                                                                                                            |
| POST `/conversations/{id}/spam`                                                                                                                      | `moderate`                                                      |                                                                                                                                                                                                                                                                                                                             |
| POST `/conversations/bulk`                                                                                                                           | per action                                                      | the `bulkActions` slot                                                                                                                                                                                                                                                                                                      |
| POST `/tickets`                                                                                                                                      | `work`                                                          | create on behalf of a requester                                                                                                                                                                                                                                                                                             |
| PATCH `/tickets/{conversationId}`                                                                                                                    | `work`                                                          | `{ status, priority, categoryId, subject, customFields }` with `If-Match`                                                                                                                                                                                                                                                   |
| POST `/tickets/{conversationId}/merge` · `/split`                                                                                                    | `assign`                                                        | phase 4                                                                                                                                                                                                                                                                                                                     |
| POST `/tickets/{conversationId}/guest-link`                                                                                                          | `work`                                                          | re-send or revoke                                                                                                                                                                                                                                                                                                           |
| POST `/chats/{conversationId}/end`                                                                                                                   | `work`                                                          | ends the open session                                                                                                                                                                                                                                                                                                       |
| POST `/chats/{conversationId}/convert`                                                                                                               | `work`                                                          | `{ subject, priority?, departmentId? }` → 201 `{ ticket }`                                                                                                                                                                                                                                                                  |
| GET `/live`                                                                                                                                          | `work`                                                          | agents, queues, active chats, narrowed                                                                                                                                                                                                                                                                                      |
| GET · PUT `/me`                                                                                                                                      | `work`                                                          | profile: display name, signature, language, `alsoReads`                                                                                                                                                                                                                                                                     |
| PUT `/me/status`                                                                                                                                     | `work`                                                          | `{ status }`                                                                                                                                                                                                                                                                                                                |
| POST `/me/heartbeat`                                                                                                                                 | `work`                                                          | 204; at most one per 20 s                                                                                                                                                                                                                                                                                                   |
| CRUD `/widgets`, POST `/widgets/{id}/rotate-secret`                                                                                                  | `configure`                                                     | the secret is answered once                                                                                                                                                                                                                                                                                                 |
| CRUD `/categories`, `/canned-replies`, `/blocks`; GET · PUT `/departments/{id}/settings`                                                             | `configure`; `moderate` for blocks; `work` for personal replies |                                                                                                                                                                                                                                                                                                                             |
| CRUD `/statuses`, `/custom-fields`, `/calendars`, `/sla-policies`; GET `/reports/{report}`                                                           | `configure`; `reports`                                          | phase 4                                                                                                                                                                                                                                                                                                                     |
| POST `/conversations/{id}/messages/{mid}/translate`; POST · DELETE `/outbox/{id}/{retry\|send-original\|discard}`; GET · PUT `/translation-settings` | `work`; `configure`                                             | phase 5                                                                                                                                                                                                                                                                                                                     |
| kernel: CRUD `/admin/departments`, `/admin/departments/{id}/members`                                                                                 | `departments:manage`                                            |                                                                                                                                                                                                                                                                                                                             |

### 9.2 Requester

| Surface                                                                    | Routes                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signed in (`/me/helpdesk`, feature `helpdesk_tickets`)                     | GET · POST `/tickets`; GET `/tickets/{id}`; GET · POST `/tickets/{id}/messages`; POST `/tickets/{id}/receipts`, `/solve`, `/csat`; POST `/attachments`; GET `/attachments/{id}/link`                                                                                                                      |
| Guest (`/helpdesk/guest`, header `X-Helpdesk-Guest`)                       | POST `/helpdesk/tickets` (202); GET `/tickets/current`; GET · POST `/tickets/current/messages`; POST `/tickets/current/receipts`, `/csat`; POST `/attachments`                                                                                                                                            |
| Widget (`/helpdesk`, header `X-Helpdesk-Visitor`, feature `helpdesk_chat`) | GET `/widgets/{key}`; POST `/widgets/{key}/visitors`; GET · POST `/widgets/{key}/conversations`; GET · POST `/conversations/{id}/messages`; POST `/conversations/{id}/typing`, `/receipts`, `/end`, `/rating`, `/transcript`; POST `/attachments`; GET `/attachments/{id}/link`; POST `/realtime-tickets` |

A signed-in customer in the widget uses the widget routes with their session; the conversation
gets `requesterUserId`.

### 9.3 Service clients and webhooks

- `/service/helpdesk/tickets` (POST, GET `{id}`), `/service/helpdesk/conversations/{id}/messages`
  (POST, as `INTEGRATION`), scopes `helpdesk:tickets.read`, `helpdesk:tickets.write`.
- Domain events, delivered as signed webhooks by the existing mechanism:
  `helpdesk.conversation.created`, `helpdesk.message.created` (public only, unless the endpoint's
  scope includes notes), `helpdesk.ticket.created`, `helpdesk.ticket.status_changed`,
  `helpdesk.ticket.assigned`, `helpdesk.chat.started`, `helpdesk.chat.ended`,
  `helpdesk.chat.missed`, `helpdesk.csat.received`. Payloads carry ids and the minimum fields.

### 9.4 Attachments

Policy `helpdesk_attachment` (private, 10 MB, images, PDF, text, office documents, zip; no
executables). `Attachment(ownerType = "helpdesk_message", group = "files")`. Download is
`GET …/attachments/{id}/link`, which checks the reader's access to the message and answers a
short-lived signed URL from the media layer (the other session's work; until it lands, a
single-use token on the `CaseDownloadToken` pattern behind the same route, so the contract does
not change). A file not yet scanned shows a placeholder; an infected one is withheld.

---

## 10. Jobs (one queue `helpdesk`, worker process)

| Job                                                                        | Trigger                                                        | Work                                                                        | Idempotency                                 |
| -------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------- |
| `helpdesk.route`                                                           | created, released, session queued, agent available; sweep 30 s | one pass per department under `limitsApi.withLock("helpdesk:route:<dept>")` | conditional update on `assignee_id IS NULL` |
| `helpdesk.republish`                                                       | every 30 s                                                     | §5.6                                                                        | by message id and rev                       |
| `helpdesk.notify-requester`                                                | delayed, per conversation                                      | §7.3                                                                        | job id `nr:<conversationId>`; `dedupeKey`   |
| `helpdesk.chat-idle`                                                       | every 60 s                                                     | warn, then end idle sessions                                                | `idleWarnedAt`; conditional update on state |
| `helpdesk.queue-positions`                                                 | debounced 3 s per department                                   | publish `session` to queued threads, `length` to the queue                  | —                                           |
| `helpdesk.release-away`                                                    | every 60 s, if enabled                                         | sessions of agents away for N minutes go back to the queue                  | conditional                                 |
| `helpdesk.auto-close`, `helpdesk.pending-auto-solve`                       | hourly                                                         | ticket status moves                                                         | conditional on status                       |
| `helpdesk.unassign-departed`                                               | membership or department-member change; nightly                | release what a departed operator held                                       | conditional                                 |
| `helpdesk.transcript`                                                      | on request                                                     | render and send                                                             | `dedupeKey`                                 |
| `helpdesk.missed-digest`                                                   | daily per organisation                                         | one event per lead                                                          | `dedupeKey` by date                         |
| `helpdesk.sla-sweep`, `helpdesk.sla-recompute`, `helpdesk.csat-request`    | phase 4                                                        | as the proposal                                                             | as the proposal                             |
| `helpdesk.translate`, `helpdesk.outbox`                                    | phase 5                                                        | §12                                                                         | job id per (message, language) / per item   |
| retention `helpdesk_conversations`, `helpdesk_visitors`, `helpdesk_outbox` | the retention scheduler                                        | purge                                                                       | the registry's                              |

Every scheduled job has a stable job id and a test that it can be enqueued (the F-196 lesson).

---

## 11. Room left, with no rework

| Later feature                                  | What it adds                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | What is already in place                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Voice and video calls**                      | `HelpdeskCall { id, conversationId, kind, state (RINGING, ACTIVE, ENDED, MISSED, DECLINED, FAILED), startedById, answeredById, startedAt, answeredAt, endedAt, providerKey, providerRoomId, recordingAssetId }`; REST `POST …/calls`, `…/calls/{id}/signal { type: offer \| answer \| candidate \| hangup, payload }`, `…/calls/{id}/join`; a `callProviders` slot for a media server or a third-party SFU (metered: multi-provider, ledger, kill switch, no ceiling, per rule 8) | `HelpdeskMessageKind.CALL` and `callId` on the message put the call in the thread; the `helpdesk.call` live kind carries signalling out (K4; 16 KB per event holds an SDP); signalling in is REST, so the socket keeps its subscribe-only rule; the push matrix gains one row (incoming call: P, high priority) |
| **Reactions**                                  | `HelpdeskMessageReaction (messageId, reactorKey, emoji)`; event `reaction` on `thread` and `desk`                                                                                                                                                                                                                                                                                                                                                                                 | `rev` orders updates                                                                                                                                                                                                                                                                                            |
| **Edits of public messages** (if ever allowed) | `HelpdeskMessageRevision`; a time window setting                                                                                                                                                                                                                                                                                                                                                                                                                                  | `rev`, `editedAt`, `message_updated`                                                                                                                                                                                                                                                                            |
| **Email channel**                              | adapter `email` in `helpdeskChannels`; `HelpdeskMailbox`; an inbound provider slot; threading                                                                                                                                                                                                                                                                                                                                                                                     | `externalId`, `externalThreadId`, `channel` on the message                                                                                                                                                                                                                                                      |
| **Telegram, Bale**                             | a separate unit `helpdesk_messengers` with `dependsOn: ["helpdesk", "chat_bots"]` that fills `chatUpdateHandlers` and registers a channel adapter                                                                                                                                                                                                                                                                                                                                 | the helpdesk's `public/index.ts` (`openConversation`, `appendMessage`)                                                                                                                                                                                                                                          |
| **WhatsApp**                                   | an adapter and its webhook                                                                                                                                                                                                                                                                                                                                                                                                                                                        | receipts map to `deliveredSeq` / `readSeq`                                                                                                                                                                                                                                                                      |
| **Bot before human**                           | an `INTEGRATION` author and a hand-off event                                                                                                                                                                                                                                                                                                                                                                                                                                      | `authorType`, the `OFFERED` state                                                                                                                                                                                                                                                                               |
| **Department access levels**                   | a `level` column on `DepartmentMember`                                                                                                                                                                                                                                                                                                                                                                                                                                            | the predicate reads membership in one place                                                                                                                                                                                                                                                                     |

---

## 12. Translation (phase 5)

As the proposal (`shared-foundations.md` §8, `livechat-technical.md` §8) with these points fixed:

- **Path:** `invokeProvider` with `purpose: "conversation_translation"` (K5), `organizationId`,
  `targetType: "helpdesk_message"`. Any configured `TranslationProvider`.
- **Switches:** `content_automation` (the kill switch) **and** the feature
  `helpdesk_translation` **and** the organisation setting. Off by default.
- **Rule 8:** multi-provider through the existing registry, every call in the ledger, the kill
  switch, alerts, **no spend ceiling**. The optional per-purpose hourly limit is a rate limit; the
  ADR says so.
- **Incoming:** translate on view (accepted). The desk asks when an operator whose language
  differs opens the conversation or receives the message while attending it. One row per
  (message, target language), cached. Contact details masked before the call and restored after.
- **Outgoing** (changed): the operator's send with `translate` creates a `HelpdeskOutboxItem`
  (202). The worker translates and then appends a normal public message whose `body` is the
  translation and `translationOf` the original; the item becomes `sent`. Items of one
  conversation are sent in `position` order. While an item of a conversation is pending, the same
  operator's further public sends join the outbox behind it, so order is kept. On failure:
  `hold` (default) leaves the item `failed` and the desk offers retry, send original or discard;
  `send_original` appends the original with an "untranslated" marker. The message table never
  holds an undelivered public message.
- **Detection:** local and offline, with the Persian/Arabic script pre-pass. The library is
  chosen through the `tooling` skill.
- **Notes and attachments** are never sent automatically.

---

## 13. Testing

**Where tests run.** The full suite and the gate run on GitHub CI only: static checks and three
shards on a pull request, the whole gate in six shards in the merge queue [V:
`.github/workflows/ci.yml`]. On the workstation, run at most the single test file being written
and the type check; never the suite, never the gate. A guard is seen failing (rule 2) by running
its one file against the deliberately broken code.

| Layer                                   | What                                                                                                                                                                                                                                                                                                      | Where                                                                                               |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Unit (pure)                             | ticket status table; chat state table; `recomputeIsOpen`; calendar and SLA arithmetic (Tehran and a DST zone); masking round trip; script detection; routing pick; the dispatcher's channel decision as a table over (attending, status, delivered, device)                                               | `test/unit/helpdesk/`                                                                               |
| Integration (real PostgreSQL and Redis) | append: 20 parallel sends give `seq` 1..20; the same `clientMessageId` twice in parallel gives one row; claim race; convert keeps the thread and adds a ticket; one open session per conversation; republish sweep after a forced publish failure; erasure, export, merge, retention, organisation delete | `test/integration/helpdesk-*.test.ts`                                                               |
| Realtime                                | K3 and K4 tests (§5.1, §5.2); a note never reaches `thread`; a public message reaches `thread` and `desk`; resume from a cursor after a hub stop, with no loss and no duplicate; `rt.reset` then REST catch-up; a live event is not replayed; audiences across organisations and departments              | `test/integration/realtime-principal.test.ts`, `realtime-live.test.ts`, `helpdesk-realtime.test.ts` |
| Endpoint                                | a scenario document per operation with the thirteen classes, including 404-for-invisible, idempotent repeat, rate limit, feature off, module not composed                                                                                                                                                 | `docs/endpoints/scenarios/helpdesk/`, `test/endpoint/helpdesk/`                                     |
| Contract and meta                       | every model in every registry; leakage rows; the route enumeration over `findVisibleConversation`; the requester-schema scan; each job can be enqueued; `en`/`fa` parity; error keys registered; kinds in `docs/realtime-kinds.md`                                                                        | `test/contract/`                                                                                    |
| Notifications                           | operator events go to `accounts`, never to the ops inbox; `onlyKinds` honoured; one delayed email for three replies; no email after a delivered receipt; no push while attending                                                                                                                          | `test/integration/helpdesk-notify.test.ts`                                                          |
| Performance                             | list, get and messages p95 under 150 ms; send under 200 ms; the ticket-status list at 1 M conversations (the join in §4.3)                                                                                                                                                                                | `test/performance/`, the `performance-budget` skill                                                 |

No test calls a vendor: the echo translation provider, fake push and SMTP providers.
