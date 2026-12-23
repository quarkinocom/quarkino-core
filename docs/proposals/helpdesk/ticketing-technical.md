# Ticketing: technical proposal for Quarkino Core

Status: proposal, 2026-12-22. Builds on `shared-foundations.md`, whose decisions F1–F8 and §3–§15
this document assumes. The chat-only models (widget, visitor, agent profile, translations) are in
`livechat-technical.md`. This document defines the **conversation core** that both features share.

Markers: **[code]** verified in this checkout, **[inference]** proposed or not verified.

---

## 1. Placement

- **Module** `helpdesk`, under `src/modules/helpdesk/`. It is opt-in (`optIn: true`), following the
  `chat_bots` precedent ([code] `src/modules/chat_bots/unit.ts`).
- **Features:**
  - `helpdesk_tickets`: the ticket routes, ticket jobs and ticket notification events;
  - `helpdesk_chat`: see the live-chat document;
  - `helpdesk_translation`: see the live-chat document;
  - `helpdesk_email`: later.
  - An instance can run tickets without chat, or chat without tickets. In the second case, offline
    messages need tickets, so without tickets they become unassigned chats.
- **Kernel additions** ship first, in their own pull requests:
  1. `Department` + `DepartmentMember` with admin routes (`shared-foundations.md` §3);
  2. the realtime visitor principal (chat only; §5.4 there);
  3. the `conversation_translation` usage purpose (phase 5).
- **Layering:** routes → controllers → services → repositories → Prisma, in feature folders named
  `helpdesk` in each layer (the `architecture` skill).

## 2. Data model

All tables are under `prisma/schema/helpdesk/`. Ids are cuid. Column names are snake_case through
`@map`, matching the repository.

### 2.1 Enums

```prisma
enum HelpdeskConversationType { TICKET CHAT }
enum HelpdeskChannel { PORTAL FORM CHAT EMAIL API AGENT MESSENGER }
enum HelpdeskStatusCategory { NEW OPEN PENDING ON_HOLD SOLVED CLOSED }
enum HelpdeskPriority { LOW NORMAL HIGH URGENT }
enum HelpdeskAuthorType { REQUESTER AGENT SYSTEM INTEGRATION }
enum HelpdeskVisibility { PUBLIC INTERNAL }
enum HelpdeskMessageKind { TEXT EVENT }
```

### 2.2 `HelpdeskConversation`

```prisma
model HelpdeskConversation {
  id               String   @id @default(cuid())
  organizationId   String   @map("organization_id")
  number           Int                                     // per organisation, from a counter (2.9)
  type             HelpdeskConversationType
  channel          HelpdeskChannel
  statusCategory   HelpdeskStatusCategory @default(NEW) @map("status_category")
  statusId         String?  @map("status_id")              // custom status (2.7); null = category default
  priority         HelpdeskPriority @default(NORMAL)
  subject          String?                                 // ≤ 250; chats may have none
  categoryId       String?  @map("category_id")
  departmentId     String?  @map("department_id")          // kernel Department; SetNull is refused by service (§11 product)
  assigneeId       String?  @map("assignee_id")            // User
  requesterUserId  String?  @map("requester_user_id")      // User, SetNull on erasure
  requesterVisitorId String? @map("requester_visitor_id")  // HelpdeskVisitor (chat doc)
  requesterName    String?  @map("requester_name")         // snapshot, scrubbed on erasure
  requesterEmail   String?  @map("requester_email")        // snapshot (guest), scrubbed on erasure
  requesterPhone   String?  @map("requester_phone")
  requesterLocale  String?  @map("requester_locale")
  customerLanguage String?  @map("customer_language")      // BCP 47, detected or chosen
  sourceType       String?  @map("source_type")            // form_submission | order | case | entry | conversation
  sourceId         String?  @map("source_id")
  widgetId         String?  @map("widget_id")
  tags             String[] @default([])
  customFields     Json     @default("{}") @map("custom_fields")
  lastSeq          Int      @default(0) @map("last_seq")          // every message (operators)
  lastPublicSeq    Int      @default(0) @map("last_public_seq")   // delivered public messages (requester)
  lastMessageAt    DateTime? @map("last_message_at")
  lastRequesterMessageAt DateTime? @map("last_requester_message_at")
  lastAgentReplyAt DateTime? @map("last_agent_reply_at")
  firstResponseAt  DateTime? @map("first_response_at")
  slaPolicyId      String?  @map("sla_policy_id")
  firstResponseDueAt DateTime? @map("first_response_due_at")
  nextResponseDueAt  DateTime? @map("next_response_due_at")
  resolutionDueAt    DateTime? @map("resolution_due_at")
  slaPausedAt      DateTime? @map("sla_paused_at")
  slaPausedSeconds Int      @default(0) @map("sla_paused_seconds")
  solvedAt         DateTime? @map("solved_at")
  closedAt         DateTime? @map("closed_at")
  reopenCount      Int      @default(0) @map("reopen_count")
  csatScore        Int?     @map("csat_score")
  csatComment      String?  @map("csat_comment")
  csatAt           DateTime? @map("csat_at")
  mergedIntoId     String?  @map("merged_into_id")
  followUpOfId     String?  @map("follow_up_of_id")
  isSpam           Boolean  @default(false) @map("is_spam")
  // chat-only columns (liveState, queuedAt, acceptedAt, endedAt, …) — livechat-technical.md §2
  createdById      String?  @map("created_by_id")          // agent or integration that opened it
  createdAt        DateTime @default(now()) @map("created_at")
  updatedAt        DateTime @updatedAt @map("updated_at")

  @@unique([organizationId, number])
  @@index([organizationId, statusCategory, lastMessageAt])          // queue lists
  @@index([organizationId, departmentId, statusCategory, lastMessageAt])
  @@index([organizationId, assigneeId, statusCategory, lastMessageAt])
  @@index([requesterUserId, lastMessageAt])                         // /me list
  @@index([requesterVisitorId])
  @@index([firstResponseDueAt]) @@index([nextResponseDueAt]) @@index([resolutionDueAt])   // SLA sweep (partial: WHERE status not solved/closed, in SQL)
  @@index([statusCategory, solvedAt])                               // auto-close sweep
  @@index([sourceType, sourceId])
  @@map("helpdesk_conversations")
}
```

Notes:

- Two **partial indexes** are added in the migration's SQL, because Prisma cannot express them:
  - `(organization_id, department_id, last_message_at) WHERE assignee_id IS NULL AND status_category IN ('NEW','OPEN')`,
    for the "unassigned" queue;
  - `WHERE status_category NOT IN ('SOLVED','CLOSED')` on the three due columns.
- `tags` gets a GIN index, also in SQL.
- A `CHECK` constraint holds `requester_user_id IS NOT NULL OR requester_visitor_id IS NOT NULL OR requester_email IS NOT NULL`.
  Every conversation has a requester.
- `departmentId` is not a hard foreign key with `SetNull`. It is a foreign key with
  `onDelete: Restrict`, so deleting a department that is still used fails in the database as well
  as in the service.

### 2.3 `HelpdeskMessage`

```prisma
model HelpdeskMessage {
  id              String   @id @default(cuid())
  conversationId  String   @map("conversation_id")
  seq             Int                                      // all messages
  publicSeq       Int?     @map("public_seq")              // set when a PUBLIC message is delivered to the requester; null for INTERNAL and while held
  kind            HelpdeskMessageKind @default(TEXT)
  visibility      HelpdeskVisibility  @default(PUBLIC)
  authorType      HelpdeskAuthorType  @map("author_type")
  authorUserId    String?  @map("author_user_id")          // agent or signed-in requester
  authorVisitorId String?  @map("author_visitor_id")
  body            String?                                  // ≤ 20 000 chars; a restricted markdown subset, sanitised on render
  bodyLanguage    String?  @map("body_language")           // detected or the author's language
  event           Json?                                    // kind=EVENT: { type: "assigned", from, to, … }
  clientMessageId String?  @map("client_message_id")
  basedOnSeq      Int?     @map("based_on_seq")            // collision guard (§6.3)
  translationOf   Json?    @map("translation_of")          // outgoing: { originalText, originalLanguage } (chat doc §8)
  deliveryState   String   @default("sent") @map("delivery_state") // sending | sent | failed (translation path)
  editedAt        DateTime? @map("edited_at")
  redactedAt      DateTime? @map("redacted_at")
  redactedById    String?  @map("redacted_by_id")
  emailMessageId  String?  @map("email_message_id")        // phase 6
  createdAt       DateTime @default(now()) @map("created_at")

  @@unique([conversationId, seq])
  @@unique([conversationId, publicSeq])                    // NULLs are distinct in PostgreSQL
  @@unique([conversationId, clientMessageId])
  @@index([authorUserId])
  @@index([emailMessageId])
  @@map("helpdesk_messages")
}
```

- Attachments use the kernel `Attachment` with `ownerType = "helpdesk_message"`, `ownerId = message.id`
  and `group = "files"`, declared in `src/services/media/attachments/groups.ts` ([code]). No table
  of our own is needed.
- **Redaction** sets `body = null`, `redactedAt` and `redactedById`, and unlinks the attachments.
  It is audited. The message row stays, so `seq` keeps no gap.
- Requester **edits are not allowed** in the MVP. Agents may edit an internal note within 10
  minutes.

### 2.4 `HelpdeskReadState`

```prisma
model HelpdeskReadState {
  conversationId String @map("conversation_id")
  readerKey      String @map("reader_key")   // "user:<id>" | "visitor:<id>" | "requester"
  lastReadSeq    Int    @map("last_read_seq")
  updatedAt      DateTime @updatedAt @map("updated_at")
  @@id([conversationId, readerKey])
  @@map("helpdesk_read_states")
}
```

It is written by `POST …/read`, and the write only increases the value
(`GREATEST(last_read_seq, $1)`).

- For an operator the number is a `seq`, and their unread count is `lastSeq − lastReadSeq`.
- For a requester it is a `publicSeq`.
- When the visitor's "Seen" is shown to an operator, it is mapped back to the operator's `seq`
  through the message row.

### 2.5 `HelpdeskCategory`

`organizationId`, `key`, `name` (a per-locale Json map), `departmentId?` (the routing target),
`isActive`, `sortOrder`, and `requesterSelectable` (bool). Unique on `[organizationId, key]`.

### 2.6 `HelpdeskDepartmentSettings`

`departmentId` (primary key, foreign key to the kernel `Department` with cascade),
`assignmentMode` (`MANUAL | ROUND_ROBIN | LEAST_LOADED`), `calendarId?`, `slaPolicyId?`,
`offlineEmail?` (a notification recipient for messages left offline), `autoAssignTickets` (bool),
`autoAssignChats` (bool), `maxQueueLength?` (chat), and `greeting?` (Json, chat).

### 2.7 `HelpdeskStatus` (custom statuses, phase 4)

`organizationId`, `category`, `key`, `agentLabel` (Json), `requesterLabel` (Json), `isDefault`,
`isActive`, `sortOrder`. Unique on `[organizationId, key]`. A partial unique index allows one
`isDefault` per `(organization, category)`.

### 2.8 `HelpdeskCustomField` (phase 4)

`organizationId`, `key`, `type` (`text | number | select | date | checkbox`), `label` (Json),
`options` (Json), `visibleToRequester`, `editableByRequester`, `requiredToSolve`, `isActive`,
`sortOrder`. The values are stored in `HelpdeskConversation.customFields` and validated by the
existing field validation where it fits [inference: the `fields` service's validators;
`src/services/fields/`].

### 2.9 `HelpdeskCounter`

`organizationId` (primary key) and `nextNumber`. The number is allocated in the create transaction
by `UPDATE … SET next_number = next_number + 1 RETURNING next_number - 1`.

The `numbering` service ([code] `src/services/numbering/numbering.service.ts`) exists for fiscal
series and solves the same "never reuse" problem. Use it if its series model fits per-organisation
non-fiscal counters [inference: reading its API is step 1 of the implementing issue]. Otherwise use
this one-row counter. A rolled-back create does not burn a number, because the counter row is in
the same transaction.

### 2.10 `HelpdeskCannedReply`

`organizationId`, `ownerUserId?`, `departmentId?`, `shortcut` (`^[a-z0-9_-]{1,32}$`), `title`,
`body` (Json: locale → text), `createdById`, timestamps. Unique on
`[organizationId, ownerUserId, shortcut]`, with null owners treated as distinct by a partial unique
index for the shared ones.

### 2.11 `HelpdeskCalendar`, `HelpdeskSlaPolicy`, `HelpdeskSlaEvent` (phase 4)

- **`HelpdeskCalendar`:** `organizationId`, `name`, `timeZone`, `weekly` (Json:
  `{ "sat": [[540,1020]], … }`), `holidays` (Json: `[{ date: "2027-03-21", intervals?: [...] }]`),
  `isDefault`.
- **`HelpdeskSlaPolicy`:** `organizationId`, `name`, `position`, `conditions` (Json:
  `{ priority?: [...], departmentId?: [...], categoryId?: [...], type?: [...] }`), `targets` (Json:
  per priority `{ firstResponse, nextResponse, resolution }` in minutes), `businessHours` (bool),
  `calendarId?`, `isActive`.
- **`HelpdeskSlaEvent`:** `conversationId`, `target` (`first_response | next_response | resolution`),
  `kind` (`warning | breached | met`), `dueAt`, `at`. Unique on
  `[conversationId, target, kind, dueAt]`, so the sweep is idempotent.

### 2.12 `HelpdeskGuestLink`

`conversationId`, `tokenHash` (unique, SHA-256), `email`, `expiresAt`, `revokedAt`, `lastUsedAt`.
A guest's credential for one ticket, following `OrganizationInvitation` ([code]).

### 2.13 `HelpdeskBlock`

`organizationId`, `kind` (`email | domain | visitor | user | ip`), `valueHash` (an HMAC with the
instance secret, like `IpBlock`), `reason`, `expiresAt` (required: there is no permanent block, the
`IpBlock` rule), `createdById`. This is a per-organisation block, separate from the instance's
`IpBlock` ([code] `access.prisma`).

## 3. Registries each model owes (AGENTS.md rule 3)

Each model has one `defineModel({...})` in `src/modules/helpdesk/models.ts`, and one leakage row
factory in `test/helpers/leakage/helpdesk.ts`.

| Model                                                                            | scope                            | personalData                                                                                                                                                                                        | retention                                                                                          | export section | merge                                                                      | history                                                |
| -------------------------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ |
| `HelpdeskConversation`                                                           | `scoped()`                       | personal. Link by column `requesterUserId`, and `requesterEmail`. `erase: detach`; scrub `requesterName`, `requesterPhone`, `customFields`; replace `requesterEmail` → `@tombstone`. `export: full` | `purgeable` by age after `closedAt`, per-organisation days (`shared-foundations.md` §13), floor 30 | `support`      | `moves` (`requesterUserId`); `assigneeId` and `createdById` stay (acted)   | yes: status, priority, department and assignee changes |
| `HelpdeskMessage`                                                                | `scoped("HelpdeskConversation")` | personal. Link by parent. Requester-authored `body` → `@tombstone` on erasure; agent-authored kept. `export: full` (public only)                                                                    | follows the parent (cascade)                                                                       | `support`      | `moves` (`authorUserId` when the author is the requester); otherwise stays | no (the thread is the record)                          |
| `HelpdeskReadState`                                                              | `scoped("HelpdeskConversation")` | personal (`readerKey` names a person). `erase: delete`. `export: none`                                                                                                                              | cascade                                                                                            | —              | rewritten by a merge step                                                  | no                                                     |
| `HelpdeskCategory`                                                               | `scoped()`                       | `NO`                                                                                                                                                                                                | `retained`                                                                                         | —              | —                                                                          | yes                                                    |
| `HelpdeskDepartmentSettings`                                                     | `scoped("Department")`           | `NO`                                                                                                                                                                                                | `retained`                                                                                         | —              | —                                                                          | yes                                                    |
| `HelpdeskStatus`, `HelpdeskCustomField`, `HelpdeskCalendar`, `HelpdeskSlaPolicy` | `scoped()`                       | `NO`                                                                                                                                                                                                | `retained`                                                                                         | —              | —                                                                          | yes                                                    |
| `HelpdeskSlaEvent`                                                               | `scoped("HelpdeskConversation")` | `NO`                                                                                                                                                                                                | cascade                                                                                            | —              | —                                                                          | no                                                     |
| `HelpdeskCounter`                                                                | `scoped()`                       | `NO`                                                                                                                                                                                                | `retained`                                                                                         | —              | —                                                                          | no                                                     |
| `HelpdeskCannedReply`                                                            | `scoped()`                       | personal only for its owner link: `erase: delete` for personal replies, `detach` for shared ones                                                                                                    | `retained`                                                                                         | —              | `moves` (personal)                                                         | no                                                     |
| `HelpdeskGuestLink`                                                              | `scoped("HelpdeskConversation")` | personal (`email`). `erase: delete`. `export: none`                                                                                                                                                 | `purgeable` by age 90 days after expiry                                                            | —              | —                                                                          | no                                                     |
| `HelpdeskBlock`                                                                  | `scoped()`                       | personal (a hashed identifier). `erase: delete`. `export: none`                                                                                                                                     | `purgeable` at `expiresAt`                                                                         | —              | —                                                                          | no                                                     |
| kernel `Department`                                                              | `scoped()`                       | `NO`                                                                                                                                                                                                | `retained`                                                                                         | —              | —                                                                          | yes                                                    |
| kernel `DepartmentMember`                                                        | `scoped("Department")`           | personal (`userId`). `erase: delete`. `export: summary`                                                                                                                                             | `retained`                                                                                         | `account`      | `moves`                                                                    | yes                                                    |

Also owed:

- an `organizationDeleteSteps` entry, so deleting an organisation cascades or refuses explicitly;
- an `accountMergeSteps` entry for read states and visitor links;
- an `erasureDischargeSteps` entry that closes open conversations of an erased requester;
- `exporters` for the admin CSV export of conversations (phase 4).

The test that fails naming a missing registry entry ([code] `test/contract/model-slots.test.ts`)
holds all of this.

## 4. Services

| Service                          | Responsibility                                                                                                                                                                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation.service.ts`        | Create (any channel), read through the visibility predicate, update fields, status machine (§6), follow-up, spam                                                                                                                                                                      |
| `message.service.ts`             | Append (one transaction: lock the conversation row, `lastSeq + 1`, insert, update the `last*` timestamps and the status transitions), idempotency by `clientMessageId`, collision guard, redaction, attachment linking, publishing after commit                                       |
| `visibility.ts`                  | `conversationWhere(actor)` (Prisma) and `conversationSql(actor)` (SQL), the single source of the predicate (`shared-foundations.md` §4.2)                                                                                                                                             |
| `assignment.service.ts`          | Claim, assign, transfer and release, with capability checks and conditional updates                                                                                                                                                                                                   |
| `routing.service.ts`             | The engine (`shared-foundations.md` §9), run by the worker                                                                                                                                                                                                                            |
| `sla.service.ts` + `calendar.ts` | Pure functions: `addBusinessMinutes(calendar, from, minutes)`, `businessMinutesBetween`; policy matching; computing due times; pause and resume                                                                                                                                       |
| `canned-reply.service.ts`        | CRUD and rendering with placeholders                                                                                                                                                                                                                                                  |
| `guest-link.service.ts`          | Mint, verify (constant-time hash lookup), renew, revoke                                                                                                                                                                                                                               |
| `intake.service.ts`              | Form submission → ticket: an `eventHandlers` entry on the existing domain event `engagement.form.submitted` ([code] `src/modules/engagement/public/events.ts:19`), so the helpdesk depends on `engagement` only when that handler is enabled. Also the order "contact seller" context |
| `helpdesk-reports.service.ts`    | Metrics (phase 4)                                                                                                                                                                                                                                                                     |
| `merge.service.ts`               | Merge and split (phase 4)                                                                                                                                                                                                                                                             |
| `presence.service.ts`            | Viewers and typing on the desk (collision); shared with chat                                                                                                                                                                                                                          |

Repositories mirror these files. Only repositories import Prisma.

## 5. REST endpoints

Conventions follow the repository: the error envelope, `x-error-keys`, the list contract
(`docs/list-contract.md`) with `items`, `total`, page and limit, and sort and filter allow-lists.
Every route gets a scenario document under `docs/endpoints/scenarios/helpdesk/`.

### 5.1 Requester, signed in (`scope: "me"`, feature `helpdesk_tickets`)

| Method | Path                                 | Purpose                                          | Request (sketch)                                                                                                 | Response (sketch)                                                                                                    |
| ------ | ------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| GET    | `/me/helpdesk/tickets`               | My tickets, across organisations                 | `?status=open\|solved\|closed&page&limit`                                                                        | `{ items: [{id, number, organization:{key,name}, subject, status:{category,label}, lastMessageAt, unread}], total }` |
| POST   | `/me/helpdesk/tickets`               | Open a ticket                                    | `{ organizationKey?, subject, body, categoryKey?, source?: {type:"order",id}, attachmentIds?, clientMessageId }` | `201 { id, number, status }`                                                                                         |
| GET    | `/me/helpdesk/tickets/{id}`          | View                                             | —                                                                                                                | `{ id, number, subject, status, priority?, category, createdAt, customFields (requester-visible) }`                  |
| GET    | `/me/helpdesk/tickets/{id}/messages` | Thread (public only)                             | `?afterSeq&limit` or `?beforeSeq`                                                                                | `{ items: [{id, seq, author:{type,name}, body, attachments[], createdAt}], lastSeq }`                                |
| POST   | `/me/helpdesk/tickets/{id}/messages` | Reply                                            | `{ body, attachmentIds?, clientMessageId }`                                                                      | `201` / `200` (an idempotent repeat)                                                                                 |
| POST   | `/me/helpdesk/tickets/{id}/solve`    | Mark solved (if allowed)                         | —                                                                                                                | `200`                                                                                                                |
| POST   | `/me/helpdesk/tickets/{id}/csat`     | Rate                                             | `{ score, comment? }`                                                                                            | `200`; `409 helpdesk.csat_already_given`                                                                             |
| POST   | `/me/helpdesk/tickets/{id}/escalate` | Escalate to the platform (marketplace)           | `{ reason }`                                                                                                     | `201 { platformTicketId }`                                                                                           |
| POST   | `/me/helpdesk/attachments`           | Upload (multipart, policy `helpdesk_attachment`) | file                                                                                                             | `201 { id, name, size, mime, scanState }`                                                                            |
| GET    | `/me/helpdesk/attachments/{id}/link` | Signed download link                             | —                                                                                                                | `{ url, expiresInSeconds }`                                                                                          |

`organizationKey` is resolved like `X-Organization`, but for a requester it only **names** the
target. When it is absent, the ticket goes to the context's organisation (the order's, or the
storefront key's), else to root.

### 5.2 Guest (`scope: "public"`)

| Method | Path                                       | Purpose                                                                                                                                                                                                                       |
| ------ | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/helpdesk/tickets`                        | A guest opens a ticket: `{ organizationKey? or x-storefront-key, name, email, subject, body, categoryKey?, captcha? }` → `202` (the email carries the link; the response never says whether the email address has an account) |
| GET    | `/helpdesk/guest/tickets/current`          | With the header `X-Helpdesk-Guest: <token>`, the ticket the link names                                                                                                                                                        |
| GET    | `/helpdesk/guest/tickets/current/messages` | Thread                                                                                                                                                                                                                        |
| POST   | `/helpdesk/guest/tickets/current/messages` | Reply                                                                                                                                                                                                                         |
| POST   | `/helpdesk/guest/attachments`              | Upload, bound to the guest link                                                                                                                                                                                               |
| POST   | `/helpdesk/guest/tickets/current/csat`     | Rate                                                                                                                                                                                                                          |

**Module boundaries.** [doc] `docs/module-boundaries.md` counts imports of another module's
internals and reads of another module's tables. `source: {type:"order"}` and the requester panel's
"recent orders" reach into `commerce`. They must go through commerce's **public entry**
(`src/modules/commerce/public/`), and only when commerce is composed. A `fieldOptionSources`- or
`decoratables`-style seam can keep `helpdesk` free of a hard `dependsOn: ["commerce"]` [inference].
Without commerce, the order panel is simply absent.

The magic link opens the storefront's page `/support/t#<token>`. The **fragment** is not sent to
servers or logged by proxies. The page reads it and sends it as a header, so it never appears in a
URL the API logs (the realtime ticket rule).

### 5.3 Operator (`scope: "admin"`, acting organisation by `X-Organization`)

| Method                       | Path                                                                        | Guard                                                     | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET                          | `/admin/helpdesk/conversations`                                             | `helpdesk:work` \| `helpdesk:oversee`                     | List. `?view=mine\|unassigned\|department\|all\|mentioned\|sla_at_risk&type&status&priority&departmentId&assigneeId&categoryId&tag&channel&q&createdFrom&createdTo&sort=lastMessageAt\|priority\|dueAt\|createdAt`. Items are summary rows with `unread` and `sla:{nextDueAt, state}`.                                                                                                                                                           |
| GET                          | `/admin/helpdesk/conversations/counts`                                      | same                                                      | `{ mine, unassigned, department:{[id]:n}, mentioned, slaAtRisk }`, narrowed                                                                                                                                                                                                                                                                                                                                                                      |
| POST                         | `/admin/helpdesk/conversations`                                             | `helpdesk:work`                                           | An agent creates one on behalf of a requester: `{ requester:{userId\|email,name}, subject, body, visibility, departmentId?, priority?, categoryId? }`                                                                                                                                                                                                                                                                                            |
| GET                          | `/admin/helpdesk/conversations/{id}`                                        | visible                                                   | Full: fields, requester panel (`{user?, previousCount, recentOrders[]}`), SLA, followers, links                                                                                                                                                                                                                                                                                                                                                  |
| PATCH                        | `/admin/helpdesk/conversations/{id}`                                        | `helpdesk:work`                                           | `{ status?, priority?, categoryId?, tags?, customFields?, subject? }`. Concurrency follows `docs/concurrency-contract.md`: idiom A, the conditional write (`WHERE status_category = <read value>`), for status moves, and the repository's existing precondition mechanism for whole-record edits if it has one. Otherwise an `If-Match` on `updatedAt` gives `409 helpdesk.conflict`. Which one applies is confirmed in the implementing issue. |
| GET                          | `/admin/helpdesk/conversations/{id}/messages`                               | visible                                                   | `?afterSeq\|beforeSeq&limit`, public and internal                                                                                                                                                                                                                                                                                                                                                                                                |
| POST                         | `/admin/helpdesk/conversations/{id}/messages`                               | `helpdesk:work`                                           | `{ body, visibility, attachmentIds?, cannedReplyId?, setStatus?, basedOnSeq, clientMessageId, force? }`                                                                                                                                                                                                                                                                                                                                          |
| POST                         | `/admin/helpdesk/conversations/{id}/claim`                                  | `helpdesk:work`                                           | `200`; `409 helpdesk.already_claimed`                                                                                                                                                                                                                                                                                                                                                                                                            |
| POST                         | `/admin/helpdesk/conversations/{id}/assign`                                 | `helpdesk:assign`                                         | `{ assigneeId?, departmentId?, note? }` (assign or transfer; a note is required when the department changes)                                                                                                                                                                                                                                                                                                                                     |
| POST                         | `/admin/helpdesk/conversations/{id}/release`                                | `helpdesk:work` (own)                                     | Back to the queue                                                                                                                                                                                                                                                                                                                                                                                                                                |
| POST                         | `/admin/helpdesk/conversations/{id}/read`                                   | visible                                                   | `{ seq }`                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| POST                         | `/admin/helpdesk/conversations/{id}/presence`                               | visible                                                   | `{ state: "viewing"\|"typing"\|"left" }`, rate-limited, not stored                                                                                                                                                                                                                                                                                                                                                                               |
| POST                         | `/admin/helpdesk/conversations/{id}/merge`                                  | `helpdesk:assign`                                         | `{ intoId }` (phase 4)                                                                                                                                                                                                                                                                                                                                                                                                                           |
| POST                         | `/admin/helpdesk/conversations/{id}/messages/{mid}/split`                   | `helpdesk:assign`                                         | `201 { id }` (phase 4)                                                                                                                                                                                                                                                                                                                                                                                                                           |
| POST                         | `/admin/helpdesk/conversations/{id}/messages/{mid}/redact`                  | `helpdesk:moderate`                                       | `{ reason }`                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| POST                         | `/admin/helpdesk/conversations/{id}/spam`                                   | `helpdesk:moderate`                                       | `{ block?: true }`                                                                                                                                                                                                                                                                                                                                                                                                                               |
| POST                         | `/admin/helpdesk/conversations/{id}/guest-link`                             | `helpdesk:work`                                           | Re-send or revoke the guest link                                                                                                                                                                                                                                                                                                                                                                                                                 |
| POST                         | `/admin/helpdesk/conversations/bulk`                                        | per action                                                | Through the existing `bulkActions` slot: assign, status, priority, tag, department                                                                                                                                                                                                                                                                                                                                                               |
| GET/POST/PATCH/DELETE        | `/admin/helpdesk/categories[/{id}]`                                         | `helpdesk:configure`                                      | Categories                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET/PUT                      | `/admin/helpdesk/departments/{id}/settings`                                 | `helpdesk:configure`                                      | Routing mode, calendar, SLA, offline email                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET/POST/PATCH/DELETE        | `/admin/helpdesk/canned-replies[/{id}]`                                     | `helpdesk:work` (personal), `helpdesk:configure` (shared) | Canned replies; `?q` searches shortcut and title                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET/POST/PATCH/DELETE        | `/admin/helpdesk/statuses`, `/custom-fields`, `/calendars`, `/sla-policies` | `helpdesk:configure`                                      | Phase 4                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET                          | `/admin/helpdesk/reports/{report}`                                          | `helpdesk:reports`                                        | Phase 4, also as `reportDatasets`                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET/PUT                      | `/admin/helpdesk/me`                                                        | `helpdesk:work`                                           | My agent profile: signature, language, status, capacity (read-only for capacity)                                                                                                                                                                                                                                                                                                                                                                 |
| GET/POST/DELETE              | `/admin/helpdesk/blocks`                                                    | `helpdesk:moderate`                                       | Blocks                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| kernel GET/POST/PATCH/DELETE | `/admin/departments[/{id}]`, `/admin/departments/{id}/members`              | `departments:manage`                                      | Departments and membership                                                                                                                                                                                                                                                                                                                                                                                                                       |

### 5.4 Service clients (`scope: "service"`, `clientScopes: helpdesk:tickets.write`, `helpdesk:tickets.read`)

- `POST /service/helpdesk/tickets` creates a ticket.
- `POST /service/helpdesk/tickets/{id}/messages` adds a public or internal message as the
  integration (`authorType = INTEGRATION`).
- `GET /service/helpdesk/tickets/{id}` reads it.

## 6. Behaviour details

### 6.1 Appending a message

All of it happens in one transaction:

```
lock conversation row (SELECT … FOR UPDATE)
if clientMessageId seen → return existing (200)
if author is agent & visibility PUBLIC & basedOnSeq < (last PUBLIC agent/requester seq by someone else) & !force → 409 helpdesk.stale_reply {latest: [...]}
seq = lastSeq + 1; if PUBLIC and deliverable now (no translation hold, no earlier held public message): publicSeq = lastPublicSeq + 1
insert message; link attachments (must be the author's own, unlinked, scan not infected)
update conversation: lastSeq, lastMessageAt, last{Requester|AgentReply}At, firstResponseAt (first public agent reply),
                     status transition (requester reply: pending/on_hold/solved → open; agent public reply with setStatus),
                     SLA recompute (next response due: set on requester message, cleared on agent public reply)
commit → publish (thread/desk/queue topics) → enqueue notifications → domain event helpdesk.message.created
```

- An agent's first action on a `NEW` conversation moves it to `OPEN`.
- A requester reply to `CLOSED` creates a follow-up instead (§6.2).

### 6.2 Status machine

The transitions are a pure function, `nextStatus(current, event, actor, settings)`, tested as a
table. Every transition writes a `kind = EVENT` message, which is internal unless it is a
requester-visible category change, and a history row.

### 6.3 Collision

- **Presence:** `POST …/presence` calls `limitsApi.hit("helpdesk:presence:<user>", 1/2s)`. The
  state is held in a Redis hash with a TTL of 30 s, keyed per conversation, and the change is
  published as `viewers` on the desk topic.
- **Stale-send guard:** `basedOnSeq` (§6.1). The panel shows the new messages and lets the agent
  resend with `force: true`.

### 6.4 Visibility on every path

`conversationWhere(actor)` is ANDed into:

- list, get and count;
- every sub-resource (messages, attachments, read, presence);
- search, reports and bulk;
- the realtime `authorize` audiences.

A test enumerates the admin routes and fails if a handler resolves a conversation without going
through `findVisibleConversation()` [inference: the same idea as `policy-enforcement-meta.test.ts`].

## 7. Realtime

The kinds are defined in `shared-foundations.md` §5.2. Ticketing uses `helpdesk.desk`,
`helpdesk.thread` (the customer portal's live updates), `helpdesk.queue` and `helpdesk.agent`.
It publishes from the request after commit and from the jobs. Each kind gets a row in the generated
`docs/realtime-kinds.md` (`npm run gen:realtime`).

## 8. Background jobs (worker)

| Job / schedule                     | Trigger                                               | Work                                                                                                  | Idempotency                                                                          |
| ---------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `helpdesk.route`                   | create, release, agent available; a sweep every 30 s  | Assign per department under a lock                                                                    | A conditional update on `assigneeId IS NULL`                                         |
| `helpdesk.sla-sweep`               | every 60 s                                            | Due within the warning window or past due → insert a `HelpdeskSlaEvent` (unique) → notify and publish | The unique `(conversation, target, kind, dueAt)`                                     |
| `helpdesk.auto-close`              | hourly                                                | `SOLVED` and `solvedAt < now − N days` (per organisation) → `CLOSED`                                  | A conditional update on status                                                       |
| `helpdesk.pending-auto-solve`      | hourly                                                | `PENDING` and `lastAgentReplyAt < now − N days` → `SOLVED` + email                                    | Conditional                                                                          |
| `helpdesk.csat-request`            | delayed job at solve + N hours                        | Send the survey if still solved and not yet rated                                                     | The job id is `csat:<conversationId>:<solvedAt>` (the repository's job-id rule, #24) |
| `helpdesk.sla-recompute`           | on calendar or policy change                          | Recompute the due times of open conversations in that organisation, in batches of 500                 | Deterministic                                                                        |
| `helpdesk.unassign-departed`       | membership or department-member change event; nightly | Release conversations of agents who can no longer work                                                | Conditional                                                                          |
| retention `helpdesk_conversations` | the retention scheduler                               | Purge closed conversations past the window                                                            | The registry's                                                                       |
| `helpdesk.email-ingest`            | phase 6                                               | See §12                                                                                               |                                                                                      |

Each scheduled job declares a stable `jobId`. The F-196 to F-198 lesson ("three background jobs can
never be queued", `docs/STATUS.md`) applies: test that each job can be enqueued.

## 9. Notification events

These are declared with `defineNotificationEvent` in `src/modules/helpdesk/` and contributed
through `notificationEvents`. The group is `support` (a new group; the groups list,
[code] `events/groups.ts`, must accept it). The feature is `helpdesk_tickets`.

| Key                                | Audience                    | guestCapable | transactional | Channels                               | Variables                                          |
| ---------------------------------- | --------------------------- | ------------ | ------------- | -------------------------------------- | -------------------------------------------------- |
| `helpdesk.ticket_received`         | user                        | yes          | yes           | EMAIL_SMTP, IN_APP                     | `number, subject, organizationName, ticketUrl`     |
| `helpdesk.agent_replied`           | user                        | yes          | yes           | EMAIL_SMTP, IN_APP, PUSH_FCM           | `number, subject, replyBody, agentName, ticketUrl` |
| `helpdesk.ticket_solved`           | user                        | yes          | yes           | EMAIL_SMTP, IN_APP                     | `number, subject, ticketUrl`                       |
| `helpdesk.ticket_auto_solved`      | user                        | yes          | yes           | EMAIL_SMTP                             | same                                               |
| `helpdesk.csat_request`            | user                        | yes          | no            | EMAIL_SMTP, IN_APP                     | `number, rateUrl`                                  |
| `helpdesk.agent_new_in_queue`      | user (operators by account) | no           | no            | IN_APP, PUSH_FCM, WEB_PUSH             | `number, subject, departmentName, deskUrl`         |
| `helpdesk.agent_assigned`          | user (operator)             | no           | no            | IN_APP, PUSH_FCM, WEB_PUSH, EMAIL_SMTP | same                                               |
| `helpdesk.agent_requester_replied` | user (operator)             | no           | no            | IN_APP, PUSH_FCM, WEB_PUSH             | same                                               |
| `helpdesk.agent_mentioned`         | user (operator)             | no           | no            | IN_APP, PUSH_FCM, WEB_PUSH             | `number, authorName, excerpt`                      |
| `helpdesk.sla_warning`             | user (operator)             | no           | no            | IN_APP, PUSH_FCM                       | `number, target, dueAt`                            |
| `helpdesk.sla_breached`            | user (operator and lead)    | no           | no            | IN_APP, PUSH_FCM, EMAIL_SMTP           | same                                               |
| `helpdesk.escalated`               | user (platform operators)   | no           | no            | IN_APP, PUSH_FCM                       | `number, sellerName, reason`                       |

[inference] Operator events use the **user** audience with `accounts` ids, because the **admin**
audience resolves to `ops_notification_emails` ([code] `notify.ts`, `NotifyOptions.admin`), which
must not be used here. Default templates are in `en` and `fa`.

## 10. i18n and error keys

Catalogues are in `src/modules/helpdesk/messages/{en,fa}/helpdesk.ts`. The parity test requires
both languages.

Error keys (`messageKey`; the coarse `code` comes from `ERROR_CODES`):

| Key                                                                                     | Status          | When                                                            |
| --------------------------------------------------------------------------------------- | --------------- | --------------------------------------------------------------- |
| `helpdesk.conversation_not_found`                                                       | 404             | Missing **or not visible**                                      |
| `helpdesk.already_claimed`                                                              | 409             | Claim race lost                                                 |
| `helpdesk.stale_reply`                                                                  | 409             | Collision guard (`details.latestSeq`)                           |
| `helpdesk.conflict`                                                                     | 409             | Optimistic `version` mismatch                                   |
| `helpdesk.invalid_transition`                                                           | 422             | A status move not allowed (`details.from`, `details.to`)        |
| `helpdesk.closed_read_only`                                                             | 409             | Writing to a closed conversation as an agent                    |
| `helpdesk.department_inactive`                                                          | 422             | Routing or transfer to an inactive department                   |
| `helpdesk.department_in_use`                                                            | 409             | Delete or deactivate with open conversations (`details.count`)  |
| `helpdesk.assignee_not_eligible`                                                        | 422             | Target not in the department, no `work`, or membership inactive |
| `helpdesk.mention_target_cannot_see`                                                    | 422             | @mention of an agent outside visibility                         |
| `helpdesk.attachment_not_usable`                                                        | 422             | Not the author's, already linked, or infected                   |
| `helpdesk.attachment_not_found`                                                         | 404             |                                                                 |
| `helpdesk.csat_already_given`                                                           | 409             |                                                                 |
| `helpdesk.csat_not_open`                                                                | 409             | Not solved, or the window has passed                            |
| `helpdesk.requester_cannot_solve`                                                       | 403             | The setting is off                                              |
| `helpdesk.guest_link_invalid`                                                           | 401             | Expired, revoked or unknown: one answer                         |
| `helpdesk.blocked`                                                                      | 403             | Requester blocked: a generic message, no reason disclosed       |
| `helpdesk.too_many_open_tickets`                                                        | 429             | Anti-abuse ceiling                                              |
| `helpdesk.rate_limited`                                                                 | 429             | Send or presence limits, with `Retry-After`                     |
| `helpdesk.merge_not_allowed`                                                            | 422             | Across organisations, into closed, or into itself               |
| `helpdesk.canned_shortcut_taken`                                                        | 409             |                                                                 |
| `helpdesk.sla_policy_invalid`                                                           | 422             | Field errors in `details.fields`                                |
| `helpdesk.calendar_invalid`                                                             | 422             | Overlapping intervals or a bad zone                             |
| `department.not_found`, `department.key_taken`, `department.member_not_in_organization` | 404 / 409 / 422 | Kernel                                                          |

Other catalogue entries:

- the default status and priority labels;
- the system event texts ("{agent} assigned this to {assignee}");
- the default canned-reply examples, which are seeded neutrally with no brand
  (`neutrality:check`);
- the email subjects.

## 11. Audit actions

Contributed through `auditActions`:

- **Configuration:**
  `helpdesk.category.{created,updated,deleted}`, `helpdesk.department_settings.updated`,
  `helpdesk.canned_reply.{created,updated,deleted}` (shared only),
  `helpdesk.status.{created,updated,deleted}`, `helpdesk.custom_field.*`, `helpdesk.calendar.*`,
  `helpdesk.sla_policy.*`.
- **Conversation work:**
  `helpdesk.conversation.{assigned,transferred,released,merged,split,closed_manually,spam_marked}`,
  `helpdesk.message.redacted`, `helpdesk.guest_link.{reissued,revoked}`,
  `helpdesk.block.{created,removed}`.
- **Platform reach:** `helpdesk.conversation.oversight_viewed`, `helpdesk.conversation.intervened`.
- **Kernel:** `department.{created,updated,deleted}`, `department.member.{added,removed}`.

## 12. Email-to-ticket (phase 6)

1. **Inbound.** A new slot, `inboundMailProviders`, is multi-provider in the spirit of rule 8 but
   not metered: Mailgun routes, Postmark inbound, SES with SNS, and a generic MIME POST. Each posts
   to `POST /webhooks/helpdesk/mail/{mailboxId}` with a signature check. The raw message is stored
   in an inbound table (exactly-once by `Message-ID` and mailbox, following the chat-bot updates
   pattern), and the worker processes it.
2. **`HelpdeskMailbox`:** `organizationId`, `address`, `departmentId?`, `inboundProviderKey`,
   `secret` (secret box).
3. **Threading order** [ext]:
   1. the reply token in `Reply-To` (`support+<opaque>@inbound-domain`);
   2. `In-Reply-To` / `References` against `HelpdeskMessage.emailMessageId`;
   3. `[#SUP-1042]` in the subject, only when the sender's email address matches the requester;
   4. otherwise a new ticket.
4. **Outbound** replies need a unique `Message-ID`, `References` and `Reply-To` per message.
   [inference] `notify()` probably does not accept custom headers today. This is a kernel addition
   to the email channel, to be confirmed in the implementing issue.
5. **Loop guard (RFC 3834):** no auto-reply to `Auto-Submitted` other than `no`, to
   `Precedence: bulk|list`, or to our own addresses. Our own auto-mail is sent with
   `Auto-Submitted: auto-replied`. There is an auto-reply rate limit per sender.
6. **Body parsing:** strip the quoted history (the "On … wrote:" markers in `en` and `fa`, and
   `>` quoting), keep the original as an attachment (`.eml`), and sanitise the HTML.

## 13. Migration plan

1. **Kernel migration:** `departments`, `department_members`. Additive. No backfill.
2. **Module migration:** every helpdesk table, enum, partial index, GIN index and CHECK. Additive.
   Tables are created whether or not the module is composed; registries govern them either way
   ([doc] `define.ts` header).
3. There is no data migration from `FormSubmission`.
4. The system roles `support_agent` and `support_lead` are reference data synced on install and
   upgrade, never by an `INSERT` into `role_capabilities`
   ([doc] `authorization.md`, `migration-conventions.test.ts`).
5. Each later phase (statuses, fields, SLA, mailboxes) is its own additive migration.
6. Released migrations are locked (rule 4). A table rewrite ends with `ANALYZE` (no rewrite is
   expected).
7. A new no-FK table must be added to the `TRUNCATE` list in `test/helpers/db.ts` (the architecture
   skill).

## 14. Test plan

Following the `testing` and `endpoint-testing` skills: a real PostgreSQL and Redis, no vendor
calls.

1. **Scenario documents.** One per endpoint, with the thirteen classes
   (`docs/endpoints/scenarios/helpdesk/`). Each must include 404-for-invisible, idempotent repeat,
   rate limit, feature off (404 `feature.not_found`) and module not composed.
2. **Leakage matrix:** a row factory for every scoped model. Organisation A's operator can neither
   list, read, count, search, bulk-act on, report on nor subscribe to organisation B's
   conversations. The answers are indistinguishable from "does not exist".
3. **Department scope matrix:**
   - `work:own` × `work` × `oversee` × `oversee:all_orgs`;
   - in department, out of department, no department, assigned to me in another department;
   - for list, get, messages, counts, realtime authorize, search and bulk;
   - every unlisted path must return 404.
4. **Requester isolation:**
   - user A cannot read user B's ticket;
   - a guest link reaches exactly one ticket;
   - internal notes, internal events and internal custom fields never appear in a `/me`, guest or
     `thread` payload (a structural scan test over the requester schemas);
   - attachments on internal notes cannot be linked by a requester.
5. **Concurrency** (rendezvous, not delays, per AGENTS.md "Methods"):
   - two claims, where one wins;
   - twenty parallel sends give consecutive `seq` 1..20 with no duplicates;
   - the same `clientMessageId` sent twice in parallel gives one row;
   - a solve racing a requester reply ends `open`.
6. **Status machine:** a table-driven unit test over every `(category, event, actor)`.
7. **SLA and calendar** unit tests:
   - business-minute arithmetic across weekends, holidays, partial-day holidays and a DST zone,
     plus `Asia/Tehran`;
   - pause and resume;
   - policy order and first match;
   - recompute after a calendar change.
8. **Jobs:** each one can be enqueued (the job-id lesson) and is idempotent when run twice (sweeps,
   auto-close, CSAT).
9. **Notifications:**
   - operator events go to accounts, never to `ops_notification_emails`;
   - a guest gets guest-capable events only;
   - preferences are respected.
10. **Erasure and export:**
    - erasing a requester scrubs the snapshot columns and the requester's message bodies, keeps
      agent messages and metrics, deletes read states, links and the visitor;
    - the export contains public messages only.
11. **Retention:** the purge respects the per-organisation days and the floor.
12. **i18n:** `fa` and `en` parity, and the error keys are registered (`gen:error-keys`).
13. **Guards seen failing** (rule 2):
    - break the visibility predicate, and the leakage and scope tests fail naming the route;
    - remove a registry entry, and the gate names the model.

## 15. Performance

- **List queries** use the composite and partial indexes in §2.2. The list returns at most 100 per
  page, and uses the repository's page and limit contract. `docs/list-contract.md` has no keyset
  cursor today (I checked). Keyset paging on `(lastMessageAt, id)` for the desk would be an
  addition to that contract, so propose it there rather than invent it here.
- **Counts** for the queue badges are one grouped query per request, cached 5 s per
  `(org, operator department set)` (the cache key rule) and invalidated by the queue topic events
  on the client.
- **Append** is one row lock, one insert and one update. The lock serialises a single conversation
  only; contention is per conversation, which is naturally low.
- **The SLA sweep** uses the partial indexes on the due columns: O(due soon), not O(open).
- **Reports** read raw timestamps. For large instances, a nightly rollup table
  (`helpdesk_daily_stats`) comes in phase 4.
- **Thread fetches** are paged by `seq`. Attachments' signed links are minted on demand, never in
  the list response.
- **Budgets** follow the `performance-budget` skill: p95 under 150 ms for list, get and messages,
  and under 200 ms for send (excluding notification fan-out, which is queued).
