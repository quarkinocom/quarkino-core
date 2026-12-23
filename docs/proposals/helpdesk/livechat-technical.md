# Live chat: technical proposal for Quarkino Core

Status: proposal, 2026-12-22. It builds on `shared-foundations.md` (decisions F1–F8) and on the
conversation core in `ticketing-technical.md` §2: `HelpdeskConversation`, `HelpdeskMessage`,
`HelpdeskReadState`, the services, visibility and append. This document adds what chat needs on
top of that core.

Markers: **[code]** verified in this checkout, **[doc]** stated in a repository document,
**[ext]** external practice (sources in `research-notes.md`), **[inference]** proposed or not
verified.

---

## 1. Placement

- **Feature** `helpdesk_chat` of the `helpdesk` module. Chat routes are registered only when the
  feature is on; otherwise they answer 404 `feature.not_found`, like every gated route.
- **Feature** `helpdesk_translation` adds the translation routes and jobs. Every provider call is
  also gated by the global `content_automation` kill switch ([code]
  `src/services/automation/invoke.ts`).
- **Kernel changes**, each its own pull request before chat:
  1. **K1, the realtime visitor principal.** Changes `StreamSubject` and the ticket `Held`, adds a
     per-principal connection counter, and adds `realtimeApi.issueTicket()` for modules (§5).
  2. **K2, a read-only connection check.** `realtimeApi.isConnected(userId)` for presence (§6).
  3. **K3, a usage purpose.** Adds `conversation_translation` to `USAGE_PURPOSES` ([code]
     `usage.service.ts:30`).
  4. **K4, an optional `detect`** on `TranslationProvider`. Optional; local detection is the
     default (§8.3).

## 2. Data model additions

### 2.1 Chat columns on `HelpdeskConversation`

```prisma
  liveState      HelpdeskLiveState? @map("live_state")   // null for TICKET
  queuedAt       DateTime? @map("queued_at")
  offeredAt      DateTime? @map("offered_at")
  acceptedAt     DateTime? @map("accepted_at")            // first assignment to a human
  endedAt        DateTime? @map("ended_at")
  endedBy        String?   @map("ended_by")               // visitor | agent | idle | system
  missed         Boolean   @default(false)               // ended with no public agent message
  ratingUp       Boolean?  @map("rating_up")              // chat 👍/👎 (csatScore stays for tickets)
  translationMode String?  @map("translation_mode")       // per-conversation override: off | on_demand | automatic
  pageUrl        String?   @map("page_url")               // where the chat started (origin + path, query stripped)

enum HelpdeskLiveState { QUEUED OFFERED ACTIVE ENDED }
```

Additional indexes:

- `@@index([organizationId, liveState, departmentId, queuedAt])` for queue position and the live
  dashboard;
- `@@index([liveState, lastMessageAt])` for the idle sweep.

**The state machine** (`liveState`) is independent of `statusCategory`:

```mermaid
stateDiagram-v2
  [*] --> QUEUED: visitor starts (online)
  QUEUED --> OFFERED: routing offers to agent (accept mode, later)
  OFFERED --> QUEUED: declined / accept timeout
  QUEUED --> ACTIVE: assigned (auto) / claimed
  OFFERED --> ACTIVE: accepted
  ACTIVE --> QUEUED: transfer to department / agent released / agent removed
  ACTIVE --> ENDED: visitor ends / agent solves / idle timeout
  QUEUED --> ENDED: visitor leaves / all offline → offline message
  ENDED --> ACTIVE: visitor writes again within reopen window (re-routed if assignee unavailable)
  ENDED --> [*]
```

How the two vocabularies relate:

- `liveState = ENDED` together with the agent's solve gives `statusCategory = SOLVED`.
- **Convert to ticket** sets `type = TICKET` and `liveState = null`. `statusCategory` stays `OPEN`
  and the SLA starts.
- **Offline message:**
  - with tickets on, it creates `type = TICKET`, `channel = CHAT`, `statusCategory = NEW`;
  - with tickets off, it creates `type = CHAT` with `liveState = QUEUED` and is flagged `offline`.

### 2.2 `HelpdeskWidget`

```prisma
model HelpdeskWidget {
  id              String  @id @default(cuid())
  organizationId  String  @map("organization_id")
  key             String  @unique                       // public, random (like StorefrontKey), never re-issued
  name            String
  isActive        Boolean @default(true) @map("is_active")
  departmentIds   String[] @default([]) @map("department_ids")  // offered in pre-chat; empty = no choice
  config          Json                                   // appearance + texts (validated, §2.3)
  allowedOrigins  String[] @default([]) @map("allowed_origins")
  identityMode    String  @default("anonymous") @map("identity_mode") // anonymous | instance_session | jwt
  jwtSecret       String? @map("jwt_secret")             // secret-box ciphertext; never returned
  jwtSecretRotatedAt DateTime? @map("jwt_secret_rotated_at")
  offlineMode     String  @default("ticket") @map("offline_mode") // ticket | queued_chat
  revokedAt       DateTime? @map("revoked_at")
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")
  @@index([organizationId])
  @@map("helpdesk_widgets")
}
```

`key` follows the `StorefrontKey` precedent ([code] `organizations.prisma`): it is public, it names
the organisation and its widget, and it grants nothing. A revoked key is refused exactly as an
unknown one.

### 2.3 Widget `config` (a JSON schema in `src/models/helpdesk/widget-config.schemas.ts`)

```jsonc
{
  "appearance": { "primaryColor": "#0B5FFF", "textColor": "#FFFFFF", "position": "bottom-right" | "bottom-left",
                  "launcherIcon": "chat" | "help" | "assetId:<id>", "avatarAssetId": "…", "offsetX": 20, "offsetY": 20 },
  "texts": { "<locale>": { "title": "…", "greeting": "…", "offlineGreeting": "…", "queueText": "…",
                           "inputPlaceholder": "…", "privacyNotice": "…" } },          // every enabled locale optional; fallback = default locale
  "preChat": { "enabled": true, "fields": [ { "key": "name", "type": "text", "required": false },
                                            { "key": "email", "type": "email", "required": "offline_only" },
                                            { "key": "department", "type": "department" },
                                            { "key": "<custom>", "type": "text|select|phone", "label": {"en":"…","fa":"…"}, "options": [...] } ] },
  "features": { "attachments": true, "rating": true, "transcript": true, "typingIndicator": true,
                "readReceipts": true, "showAgentNames": true, "showQueuePosition": true },
  "proactive": { "enabled": false, "delaySeconds": 30, "urlPatterns": [] }      // later
}
```

The schema is closed (`additionalProperties: false`), colours match `^#[0-9A-Fa-f]{6}$`, and texts
are bounded. Text that the visitor sees is the organisation's own content, in mapping form. That is
data, not hard-coded text (rule 6).

### 2.4 `HelpdeskVisitor`

```prisma
model HelpdeskVisitor {
  id              String   @id @default(cuid())
  organizationId  String   @map("organization_id")       // a visitor is per organisation (privacy between sellers)
  widgetId        String?  @map("widget_id")
  tokenHash       String   @unique @map("token_hash")    // SHA-256 of the 256-bit visitor token
  externalId      String?  @map("external_id")           // jwt identity mode
  userId          String?  @map("user_id")               // linked account (sign-in or instance_session)
  name            String?
  email           String?
  phone           String?
  locale          String?
  language        String?                                // last confident detection
  ipHash          String?  @map("ip_hash")               // HMAC, like IpBlock
  userAgent       String?  @map("user_agent")            // truncated
  firstSeenAt     DateTime @default(now()) @map("first_seen_at")
  lastSeenAt      DateTime @default(now()) @map("last_seen_at")
  revokedAt       DateTime? @map("revoked_at")
  @@unique([organizationId, externalId])
  @@index([organizationId, userId])
  @@index([lastSeenAt])
  @@map("helpdesk_visitors")
}
```

A visitor with no conversation is purged after 30 days. A visitor with conversations follows its
conversations' retention.

### 2.5 `HelpdeskAgentProfile`

```prisma
model HelpdeskAgentProfile {
  organizationId     String  @map("organization_id")
  userId             String  @map("user_id")
  status             String  @default("OFFLINE")         // ONLINE | AWAY | OFFLINE (declared)
  statusChangedAt    DateTime @default(now()) @map("status_changed_at")
  availableOnMobile  Boolean @default(false) @map("available_on_mobile")
  mobileHeartbeatAt  DateTime? @map("mobile_heartbeat_at")
  maxConcurrentChats Int?    @map("max_concurrent_chats") // null → department/org default
  maxOpenTickets     Int?    @map("max_open_tickets")
  lastAssignedAt     DateTime? @map("last_assigned_at")
  language           String?                              // "my language" (read/write)
  alsoReads          String[] @default([]) @map("also_reads")
  autoTranslate      String  @default("inherit") @map("auto_translate") // inherit | on | off
  signature          Json?                                // locale → text
  displayName        String? @map("display_name")         // shown to visitors; null → first name
  avatarAssetId      String? @map("avatar_asset_id")
  updatedAt          DateTime @updatedAt @map("updated_at")
  @@id([organizationId, userId])
  @@index([organizationId, status])
  @@map("helpdesk_agent_profiles")
}
```

The profile is per organisation: one person can be an operator in two seller organisations with a
different status in each.

### 2.6 `HelpdeskMessageTranslation`

```prisma
model HelpdeskMessageTranslation {
  messageId      String   @map("message_id")
  targetLanguage String   @map("target_language")
  sourceLanguage String?  @map("source_language")
  text           String?                                  // null while pending / on failure
  state          String   @default("pending")             // pending | done | failed | skipped
  errorClass     String?  @map("error_class")             // closed vocabulary from ProviderError
  providerKey    String?  @map("provider_key")
  usageId        String?  @map("usage_id")                // ModelUsage row
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")
  @@id([messageId, targetLanguage])
  @@map("helpdesk_message_translations")
}
```

For an **outgoing** translated message, the row that the visitor received is the message's
**body**: what was sent is what the record says was sent. The operator's original lives in
`HelpdeskMessage.translationOf = { originalText, originalLanguage }`. The reason [inference]: the
public thread, the export, an email copy and any later dispute all read `body`, which is what the
customer saw. The operator's view shows the original from `translationOf` with "sent as English".

### 2.7 `HelpdeskReport` (moderation, later)

Fields: `conversationId`, `messageId?`, `reporterKind` (`visitor | agent`), `reporterId`, `reason`,
`state` (`open | dismissed | actioned`), `handledById`, `handledAt`.

### 2.8 Registries (rule 3)

| Model                        | scope                            | personalData                                                                                                                              | retention                                                                       | export    | merge              |
| ---------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------- | ------------------ |
| `HelpdeskWidget`             | `scoped()`                       | `NO` (the secret is not personal; it is a credential through the secret box)                                                              | `retained`                                                                      | —         | —                  |
| `HelpdeskVisitor`            | `scoped()`                       | personal. Link by column `userId`, and `email`. `erase: delete`. `export: full`                                                           | `purgeable`: 30 days without conversations; otherwise follows its conversations | `support` | `moves` (`userId`) |
| `HelpdeskAgentProfile`       | `scoped()`                       | personal (`userId`). `erase: delete`. `export: summary`                                                                                   | `retained`                                                                      | `account` | `moves`            |
| `HelpdeskMessageTranslation` | `scoped("HelpdeskMessage")`      | personal (it is the person's words). Follows the message: deleted when the message body is tombstoned. `export: full` for public messages | cascade                                                                         | `support` | —                  |
| `HelpdeskReport`             | `scoped("HelpdeskConversation")` | personal (`reporterId`). `erase: detach`                                                                                                  | `purgeable` 365 days after handling                                             | —         | stays (acted)      |

Each also gets a leakage row factory, an `organizationDeleteSteps` entry, and an
`accountMergeSteps` entry for the visitor and the profile.

## 3. Endpoints

### 3.1 Widget and visitor (`scope: "public"`, feature `helpdesk_chat`)

Visitor authentication is the header **`X-Helpdesk-Visitor: <token>`**. It is never put in a query
string. CORS for these routes allows exactly the widget's `allowedOrigins`. A route resolves the
widget from `{key}` and refuses with `helpdesk.widget_not_found` (404) when the key is unknown,
revoked or inactive, or when the organisation is suspended.

| Method | Path                                      | Purpose                                                                                                                                                                                                                                                              | Notes                                                                                                                                                |
| ------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/helpdesk/widgets/{key}`                 | Config for rendering + `availability: { state: online\|busy\|offline, departments: [{id, name, state}], expectedWaitSeconds?, agents: [{displayName, avatarUrl}]? }`                                                                                                 | Cacheable for 15 s (`Cache-Control: public, max-age=15`). Availability is computed (§6) and cached per widget for 5 s. `?locale=` selects the texts. |
| POST   | `/helpdesk/widgets/{key}/visitors`        | Start or resume a visitor: `{ token? }` → `{ token, visitorId }`. With a valid token it resumes and returns the same visitor. With a signed-in session (`identityMode = instance_session`) it links `userId`. With `jwt` mode the body carries `{ jwt }`.            | Rate-limited per IP: 10 per minute. A token is returned only on creation.                                                                            |
| GET    | `/helpdesk/widgets/{key}/conversations`   | The visitor's conversations in this organisation (recent first)                                                                                                                                                                                                      |                                                                                                                                                      |
| POST   | `/helpdesk/widgets/{key}/conversations`   | Start: `{ body, preChat: {name?, email?, phone?, departmentId?, fields?}, pageUrl?, attachmentIds?, clientMessageId, language? }` → `201 { conversation: {id, liveState, queuePosition?}, message: {id, seq} }`. When offline it creates the offline message (§4.4). | Refused when the visitor has more than N open chats (default 1 per widget; resume instead).                                                          |
| GET    | `/helpdesk/conversations/{id}/messages`   | `?afterSeq\|beforeSeq&limit`; public messages only, with `translatedFrom` when the visitor received a translation                                                                                                                                                    | Visitor auth                                                                                                                                         |
| POST   | `/helpdesk/conversations/{id}/messages`   | `{ body, attachmentIds?, clientMessageId }` → `201` or `200` (repeat)                                                                                                                                                                                                | Visitor rate limit                                                                                                                                   |
| POST   | `/helpdesk/conversations/{id}/typing`     | `{ active, preview? }`. `preview` is accepted only if the organisation enabled sneak peek, and it is truncated to 200 characters.                                                                                                                                    | 1 per 2 s                                                                                                                                            |
| POST   | `/helpdesk/conversations/{id}/read`       | `{ seq }`                                                                                                                                                                                                                                                            |                                                                                                                                                      |
| POST   | `/helpdesk/conversations/{id}/end`        | The visitor ends the chat                                                                                                                                                                                                                                            |                                                                                                                                                      |
| POST   | `/helpdesk/conversations/{id}/rating`     | `{ up: boolean, comment? }`                                                                                                                                                                                                                                          | Once                                                                                                                                                 |
| POST   | `/helpdesk/conversations/{id}/transcript` | `{ email? }`. Emails the public thread to the visitor's own email address only (the stored one, or a newly given one that is then stored).                                                                                                                           | 1 per conversation per hour                                                                                                                          |
| POST   | `/helpdesk/conversations/{id}/report`     | `{ reason }` (marketplace, later)                                                                                                                                                                                                                                    |                                                                                                                                                      |
| POST   | `/helpdesk/attachments`                   | Upload (multipart, policy `helpdesk_attachment`)                                                                                                                                                                                                                     | Visitor quota                                                                                                                                        |
| GET    | `/helpdesk/attachments/{id}/link`         | Signed link                                                                                                                                                                                                                                                          |                                                                                                                                                      |
| POST   | `/helpdesk/realtime-tickets`              | → `{ ticket, expiresInSeconds: 60, topics: ["helpdesk.thread:<id>", "helpdesk.typing:<id>", …] }`. The topics are the visitor's open conversations only.                                                                                                             | K1                                                                                                                                                   |

The **signed-in customer** uses the same widget routes. When the request carries a session and the
widget allows `instance_session`, the conversation's `requesterUserId` is set. The customer's
realtime ticket comes from the existing `POST /realtime/tickets` ([doc] `realtime.md`), because
they are a user. `/me/helpdesk/tickets` (ticketing) lists their chats as well, filtered by
`type=chat`.

### 3.2 Operator (`scope: "admin"`, in addition to `ticketing-technical.md` §5.3)

| Method                | Path                                                              | Guard                                           | Purpose                                                                                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET/PUT               | `/admin/helpdesk/me/status`                                       | `helpdesk:work`                                 | `{ status, availableOnMobile }` → the effective state                                                                                                                                                              |
| POST                  | `/admin/helpdesk/me/heartbeat`                                    | `helpdesk:work`                                 | Mobile availability heartbeat, rate-limited to 1 per 20 s                                                                                                                                                          |
| GET                   | `/admin/helpdesk/live`                                            | `helpdesk:work`                                 | Live dashboard: `{ agents: [{id, name, status, effective, activeChats, max}], queues: [{departmentId, length, longestWaitSeconds}], activeChats }`, narrowed to my departments or the organisation under `oversee` |
| POST                  | `/admin/helpdesk/conversations/{id}/typing`                       | visible                                         | Operator typing                                                                                                                                                                                                    |
| POST                  | `/admin/helpdesk/conversations/{id}/end`                          | `helpdesk:work`                                 | End or solve the chat                                                                                                                                                                                              |
| POST                  | `/admin/helpdesk/conversations/{id}/convert-to-ticket`            | `helpdesk:work`                                 | `{ subject, priority?, departmentId? }`                                                                                                                                                                            |
| POST                  | `/admin/helpdesk/conversations/{id}/transfer`                     | `helpdesk:work` (own chat) or `helpdesk:assign` | `{ toAgentId? , toDepartmentId?, note }`                                                                                                                                                                           |
| POST                  | `/admin/helpdesk/conversations/{id}/messages/{mid}/translate`     | visible + feature                               | `{ targetLanguage? }` (default: mine) → `200 { text, state }` or `202` (pending, delivered as `translation_ready`)                                                                                                 |
| POST                  | `/admin/helpdesk/conversations/{id}/messages/preview-translation` | `helpdesk:work` + feature                       | `{ body }` → `{ text, targetLanguage }`. Review before sending; recorded in the ledger.                                                                                                                            |
| POST                  | `/admin/helpdesk/conversations/{id}/messages/{mid}/send-original` | `helpdesk:work`                                 | For a held outgoing message: send the original                                                                                                                                                                     |
| GET/POST/PATCH/DELETE | `/admin/helpdesk/widgets[/{id}]`                                  | `helpdesk:configure`                            | Widgets. The response never contains `jwtSecret`.                                                                                                                                                                  |
| POST                  | `/admin/helpdesk/widgets/{id}/rotate-secret`                      | `helpdesk:configure`                            | Returns the new secret **once** (`Cache-Control: no-store`), following the service-key precedent; audited                                                                                                          |
| GET/PUT               | `/admin/helpdesk/translation-settings`                            | `helpdesk:configure`                            | Organisation translation settings (overlay keys)                                                                                                                                                                   |
| GET/POST/DELETE       | `/admin/helpdesk/visitors/{id}/ban`                               | `helpdesk:moderate`                             | A ban with a required expiry                                                                                                                                                                                       |

The operator's `POST …/messages` (ticketing §5.3) gains `{ translate?: boolean }`. It defaults to
the organisation's and the operator's settings. With translation, the response is `202` with
`deliveryState: "sending"`.

### 3.3 The API is the contract for every operator client

- Every operation is in OpenAPI (`x-stability: experimental` at first), has a scenario document,
  and is generated into the panel's client ([doc] `admin-panel/README.md`).
- The mobile app uses `POST /me/push-devices` ([doc] `push-notifications.md`) and the realtime
  ticket flow. There are no private endpoints.
- A page in the handbook, `docs/helpdesk-operator-api.md`, says in what order a client calls what:
  - sign in, then select the organisation (`X-Organization`);
  - `GET /admin/helpdesk/me/status`, then subscribe to `helpdesk.agent:<me>` and the department
    queues;
  - open a conversation (`desk` and `typing` topics);
  - catch up on reconnect;
  - register push and send heartbeats on mobile.

## 4. Flows in detail

### 4.1 Starting a chat

All of this runs in one transaction unless noted:

1. Resolve the widget and the visitor. Check bans (`HelpdeskBlock` on the visitor, the hashed
   email or the IP).
2. Count the rate limits (`limitsApi.hit`): per visitor and per IP.
3. Choose the department: from the pre-chat answer (it must be in `widget.departmentIds`), else the
   widget's single department, else none.
4. Compute availability (§6). If it is offline, go to §4.4.
5. Insert the conversation (`type = CHAT`, `channel = CHAT`, `liveState = QUEUED`,
   `queuedAt = now`), and append the first message (seq 1) and a system event "chat started"
   (internal).
6. After commit:
   - publish `queue:<dept>` `conversation`;
   - enqueue `helpdesk.route` with job id `route:<conversationId>`;
   - answer with the queue position.

### 4.2 Routing for chat

- It is the shared engine (`shared-foundations.md` §9) with capacity = `maxConcurrentChats`. The
  `ACTIVE` chats assigned to the agent are counted.
- **On assignment:** a conditional update `WHERE live_state = 'QUEUED' AND assignee_id IS NULL`
  sets `liveState = ACTIVE`, `assigneeId`, and `acceptedAt` on the first assignment. It also
  updates the agent's `lastAssignedAt`. Then publish:
  - `agent:<id>` `assigned`;
  - `thread` `agent_joined` (display name and avatar only);
  - `queue` `conversation`.
- **Queue position:** the rank of `queuedAt` among `QUEUED` in the same department. It is published
  to the `thread` topic of every queued conversation of that department when the queue changes,
  debounced to 1 per 3 s per department.
- **Expected wait** [inference]: the median wait of the last 20 chats of the department in the last
  hour × position. It is hidden when there are fewer than 5 samples.
- **Manual mode:** no auto-assignment. The queue topic tells the members, and the first to claim
  wins.

### 4.3 Message delivery and receipts

- A send by either side is a REST append (`ticketing-technical.md` §6.1). It publishes:
  - a public message to `thread` and `desk`;
  - an internal note to `desk` only.
- **Delivery state for the sender:** the 201 response means stored. The widget shows "sent".
- **Read:** `POST …/read {seq}` updates `HelpdeskReadState`, then publishes `read` to the other side.
  The visitor sees "Seen" when an operator's read `seq` reaches their message, and operators see
  the visitor's read. The setting `readReceipts` can hide it from the visitor.
- **Typing:** `POST …/typing` publishes to `helpdesk.typing:<id>` (TTL 60 s, `drop_oldest`). The
  side is `visitor` or `agent`. The agent's name is shown to the visitor only if `showAgentNames`
  is on. A client clears the indicator after 6 s without a refresh.

### 4.4 Offline

1. Availability is `offline` when **outside the calendar**, or when **no agent is effectively
   available** in the target department, or when the queue is longer than `maxQueueLength`.
2. The widget shows the offline form, with email required.
3. `POST …/conversations` while offline creates a conversation with `type = TICKET` (if tickets are
   on, `widget.offlineMode = ticket`) or `liveState = QUEUED` with `offline: true`.
4. It notifies the department's offline recipients and members (push and in-app) and sends the
   acknowledgement to the visitor (guest capable).
5. When an operator later replies, the visitor is emailed (after the delay) and sees the reply in
   the widget on their next visit, because the visitor token finds the conversation.

### 4.5 Idle, end and reopen

`helpdesk.chat-idle` runs every 60 s:

- it selects `liveState = ACTIVE` with `lastMessageAt < now − (idle − 5 min)` and sends the warning
  system message once (a flag in `event`);
- past the idle limit, it ends the chat with `endedBy = idle`.

On end:

- `missed = (no public agent message)`;
- if the agent had not solved it, `statusCategory` becomes `SOLVED`;
- a rating prompt is published.

A visitor's message within `reopenMinutes` after the end sets `ENDED → ACTIVE` when the assignee is
available, else `ENDED → QUEUED` and re-routes. After that window it starts a new conversation with
`followUpOfId`.

### 4.6 Transfer

1. A conditional update: the requesting agent must be the assignee (or hold `helpdesk:assign`).
2. The target department must be active and have at least one available agent. Otherwise
   `422 helpdesk.transfer_target_unavailable` is returned and the agent chooses otherwise.
3. For an agent target: available and under capacity.
4. A system event (public: "Transferred to Technical"; internal: the note).
5. `liveState` becomes `QUEUED` (department) or `ACTIVE` with the new assignee.

The MVP has no accept step for agent-to-agent transfers. Accept and decline come later through the
`OFFERED` state.

## 5. Realtime (kernel K1 and the module's kinds)

### 5.1 K1: the visitor principal, the concrete change

1. `StreamSubject` gets `principal?: { type: "visitor"; id: string; organizationId: string }`.
   `userId` stays null for a visitor, `isOperator` is false, and `can()` is false.
2. The ticket store's `Held` accepts `{ principal }` instead of `userId` for module-issued tickets.
   `issueTicket` is exposed through `src/modules/kernel/public/realtime.ts` only. The HTTP
   `POST /realtime/tickets` stays user-only.
3. In `authoriseTopics`, `needsSubject` is false when a principal is present. Audiences:
   - `public`: allowed;
   - `owner`: refused;
   - `capability`: refused;
   - `authorize`: receives the subject with its principal.
4. WebSocket admission: a valid visitor ticket opens the socket, with the origin checked against
   the widget's `allowedOrigins` as well as `CORS_ORIGIN` [inference: the origin allow-list is
   instance-wide today ([doc] `realtime.md` "Opening"); per-widget origins need the ticket to carry
   the allowed origin].
5. The connection limit is keyed `visitor:<id>` (`realtime_max_connections_per_visitor`, default
   3). The per-process ceiling still applies.
6. A recheck (`subjectStillStands`) for a visitor:
   - the visitor is not revoked or banned;
   - the widget is active;
   - the organisation is active.
     A failure sends `rt.reauth`, and the widget asks for a new ticket.
7. The ticket's topics are fixed. A subscribe to anything else is `rt.denied`, already enforced
   for ticket-bound topic lists ([doc] `realtime.md` "A ticket …").

Tests: `test/integration/realtime-visitor.test.ts` covers:

- connect, subscribe, the topic bound, a foreign topic denied, a replayed ticket refused;
- a banned visitor ends on recheck;
- the limit per visitor;
- shutdown and resume;
- a visitor's subject never passing an `owner` or `capability` audience.

### 5.2 Kinds and audiences

The kinds are defined in `shared-foundations.md` §5.2: `helpdesk.thread`, `helpdesk.desk`,
`helpdesk.typing`, `helpdesk.queue`, `helpdesk.agent`. Their `authorize` functions:

```ts
// thread / typing
async authorize(subject, conversationId) {
  const c = await findConversationAccess(conversationId);         // id, orgId, requesterUserId, requesterVisitorId, departmentId, assigneeId
  if (!c) return false;
  if (subject.principal?.type === "visitor") return c.requesterVisitorId === subject.principal.id;
  if (subject.userId && c.requesterUserId === subject.userId) return true;
  return operatorCanSee(subject.userId, c);                         // membership in c.organizationId + visibility predicate (§4.2 shared)
}
// desk: operatorCanSee only.  queue: department member or oversee in that org.  agent: owner.
```

`operatorCanSee` resolves the operator's capabilities **in the conversation's organisation**: their
membership role there, plus `instance:manage` / `:all_orgs`. The socket has no acting organisation
([code] `authorize.ts` `subjectFor`), so the audience must not rely on `subject.can()`, which holds
the root-context set. This is a correctness point the implementing issue must test: a seller
operator with no root role must still read their organisation's desk topics, and a root operator
without seller membership must not, unless they hold oversight.

The answer is cached per `(subject, topic)` for the layer's recheck interval [inference: the layer
re-asks on recheck], so a removed department member loses the topic at the next recheck.

### 5.3 Event schemas

Every event is closed and bounded (`define.ts` refuses anything else).

`thread.message`:

```json
{
  "id": "cm…",
  "seq": 12,
  "authorType": "AGENT",
  "authorName": "Sara",
  "authorAvatarUrl": null,
  "body": "…",
  "language": "en",
  "translatedFrom": "fa",
  "attachments": [
    { "id": "…", "name": "…", "mime": "image/png", "size": 1234, "scanState": "clean" }
  ],
  "createdAt": "…"
}
```

`desk.message` carries the same fields, plus:

```json
{
  "visibility": "INTERNAL",
  "authorUserId": "…",
  "original": { "text": "…", "language": "fa" },
  "deliveryState": "sending"
}
```

In `thread.message`, `seq` is the `publicSeq`. In `desk.message` it is the `seq`, and the desk
event also carries `publicSeq` (null while held). Payloads carry no requester email, phone or IP. The desk reads the requester panel from REST.

### 5.4 Catch-up contract (documented for clients)

1. Keep the last sequence per open conversation (requester: `publicSeq`; operator: `seq`) and the
   realtime cursor.
2. On reconnect, resume with the cursor.
3. On `rt.reset`, on a gap (`seq > last + 1`; both sequences are gapless for their reader), or after
   more than 60 s offline, call `GET …/messages?afterSeq=last`.
4. Deduplicate by message `id`, and order by `seq`.
5. For the operator's lists, re-read `GET /admin/helpdesk/conversations?view=…` after `rt.reset`
   on a queue topic.

### 5.5 Capacity

| Limit                          | Value                                                                                                                                           | Consequence                                                                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Connections per process        | `realtime_max_connections_per_process` (2000 by default) [doc]                                                                                  | Each visitor with the widget open holds a connection. A shop with 3000 concurrent visitors who **opened** the widget needs 2 API processes.    |
| When the widget connects       | Only once the visitor has an **open conversation**. Merely loading the page needs no socket: config and availability are REST, cached for 15 s. | Keeps the connection count to visitors who are actually chatting                                                                               |
| Anonymous connection-open rate | 10 per minute per address [doc]                                                                                                                 | Does not apply to visitor tickets, which have their own per-visitor and per-IP limits (K1). A campus or a carrier NAT would otherwise trip it. |
| Fallback                       | `GET /realtime/topics/{topic}/events?after=` long-polling [doc], usable with a visitor ticket                                                   | Polling every 3 s for clients behind a hostile proxy                                                                                           |

## 6. Presence and availability

`effective(agent, org)`:

```
  declared(agent, org) = ONLINE
  AND ( realtimeApi.isConnected(agent.userId)                       // K2: any live connection
        OR (availableOnMobile AND mobileHeartbeatAt > now − 3 min AND agent has a push device) )
  AND membership ACTIVE AND has helpdesk:work in org
```

- Declared `ONLINE` with no connection for `helpdesk_auto_away_seconds` reads as `AWAY`. Nothing is
  written; it is computed. When the declared status changes, `agent:<id>` gets `presence`.
- **Widget availability** for a department:
  - `online` if some eligible agent is effective and under capacity;
  - `busy` if effective agents exist but all are at capacity (the queue is open);
  - `offline` otherwise, or when outside the calendar.
- It is cached per widget for 5 s in Redis.
- [inference] K2 needs the realtime layer's per-user connection count to be readable. It is kept
  in Redis across processes ([doc] `realtime.md` "How many connections"), and the exact key is to
  be read in `src/services/realtime/limits.ts` / `connection.ts` in the implementing issue.

## 7. Background jobs

| Job                         | Schedule or trigger                       | Work                                                                              |
| --------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------- |
| `helpdesk.route`            | event, plus a 30 s sweep                  | §4.2                                                                              |
| `helpdesk.chat-idle`        | 60 s                                      | §4.5                                                                              |
| `helpdesk.queue-positions`  | debounced per department                  | Publish `queue` events                                                            |
| `helpdesk.release-away`     | 60 s (if enabled)                         | Chats of agents away for more than M minutes → queue                              |
| `helpdesk.translate`        | per message (§8)                          | Translate and publish                                                             |
| `helpdesk.notify-requester` | delayed by `helpdesk_email_delay_seconds` | Email an agent reply if the visitor has not read it (a `HelpdeskReadState` check) |
| `helpdesk.transcript`       | on request                                | Render and email                                                                  |
| `helpdesk.visitor-purge`    | the retention registry                    | Visitors without conversations older than 30 days                                 |

## 8. Live translation

### 8.1 Settings resolution

```
enabled  = feature(helpdesk_translation) AND feature(content_automation) AND orgSetting(helpdesk_translation_enabled)
incoming = conversation.translationMode ?? agent.autoTranslate(inherit→org) ?? org.helpdesk_translation_incoming   // off | on_demand | automatic
outgoing = org.helpdesk_translation_outgoing AND conversation.customerLanguage ∉ {agent.language} ∪ agent.alsoReads
target(incoming, agent) = agent.language ?? org default agent language
```

Settings keys (organisation-overridable through the overlay [code] `setting-overrides.ts`; to be
added to the pinned overridable set):

- `helpdesk_translation_enabled`;
- `helpdesk_translation_incoming`;
- `helpdesk_translation_outgoing`;
- `helpdesk_translation_on_failure` (`hold | send_original`);
- `helpdesk_translation_show_original_to_visitor`;
- `helpdesk_translation_default_agent_language`;
- `helpdesk_translation_mask_contacts` (the instance can force it on: the instance-only half).

### 8.2 Incoming

1. On append, a requester message gets `bodyLanguage` from detection (§8.3), with no provider call.
2. **automatic:** when the message is published to the desk, translation jobs are enqueued for the
   distinct target languages of the operators **currently subscribed** to the desk or queue topics
   of that conversation, plus its assignee. Only languages that differ from the source and from
   their `alsoReads` count.
3. **on_demand:** nothing is enqueued. The desk shows a button, which calls
   `POST …/messages/{mid}/translate`.
4. In both modes, a cached `done` row is returned immediately.
5. The job (`helpdesk.translate`, job id `tr:<messageId>:<lang>`):
   - masks contacts;
   - calls `invokeProvider` with `purpose: "conversation_translation"`,
     `targetType: "helpdesk_message"`, `organizationId` and `actorKind: "system"` (automatic) or the
     operator (on demand);
   - unmasks and verifies the placeholders;
   - writes the row and publishes `desk.translation_ready`.
6. Text with no letters (emoji, numbers, URLs only) is `skipped` with no call.

### 8.3 Detection

The order of signals:

1. an explicit visitor choice (widget language menu);
2. the visitor's `locale` from the widget page as a prior;
3. a local detector on the text, with a script pre-pass:
   - Arabic script that contains پ چ ژ گ or Persian ی/ک points to `fa`;
   - Arabic script with ي/ك and no Persian letters points to `ar`;
   - Latin script goes to the trigram detector;
4. below the confidence threshold or under 12 characters, the conversation's current language.

**Library:** `franc` (MIT) or `cld3` bindings (Apache-2.0). The choice belongs to the `tooling`
skill [inference]. It is offline, nothing leaves the process, and it takes under 1 ms per message.

### 8.4 Outgoing

1. The operator's send with translation on stores the message with:
   - `body` = the original (temporarily);
   - `translationOf = null`;
   - `deliveryState = "sending"`;
   - `visibility = PUBLIC`;
   - a `seq`, so it is in the desk's order;
   - **no `publicSeq`**.
     It is published to the **desk only**, not to the thread. The requester's API and topic do not
     see it until delivery.
2. A job translates it with a timeout of `helpdesk_translation_timeout_ms` (default 6000).
3. **Success:** in one transaction, under the conversation's row lock:
   - `body` becomes the translation;
   - `translationOf = { originalText, originalLanguage }`;
   - `bodyLanguage = customerLanguage`;
   - `deliveryState = "sent"`;
   - `publicSeq = lastPublicSeq + 1`.

   Then `thread.message` is published with that `publicSeq`, so the visitor sees it now, and
   `desk.message_updated`.

4. **Failure or timeout:**
   - `hold`: `deliveryState = "failed"`, and the desk shows "translation failed: retry, edit, or
     send original";
   - `send_original`: the original is sent with `event.notice = "untranslated"`. The widget renders
     a localised notice from its own catalogue key (`helpdesk.widget.untranslated_notice`), so
     nothing is hard-coded.
5. **Ordering** (decided): `publicSeq` is allocated at delivery, so the requester's sequence has no
   gaps and never skips a held message.
   - While a public message of a conversation is held (`deliveryState = "sending"` or `"failed"`),
     later public agent messages in that conversation are held behind it. They get their
     `publicSeq` in `seq` order once the earlier one is delivered or discarded.
   - A visitor reply is not held: its turn order relative to the held message is what the visitor
     actually experienced.
   - Discarding a held message (the operator edits and resends) marks it `deliveryState = "discarded"`.
     It never gets a `publicSeq`, and the desk shows it struck through.
6. **Preview mode:** an operator who wants to review uses `preview-translation` first, edits, and
   sends the reviewed text with `translate: false` and `translationOf` provided. The ledger records
   the preview call.

### 8.5 Cost and latency [inference]

- Machine translation APIs answer in roughly 0.2–1.5 s for short texts. LLM-based providers take
  roughly 1–4 s.
- Outgoing translation therefore adds visible latency, so the desk shows "sending (translating)".
- Incoming automatic translation is asynchronous and does not block delivery.
- Cost scales with characters. Lazy, view-based translation plus caching per
  `(message, language)` bounds it to "messages an operator actually saw".
- The ledger, alerts (monthly figure and rate anomaly) and circuit breaker are the existing ones
  ([doc] `content-automation.md` §4). Add a per-organisation filter to the spend widget so a seller
  organisation can see its own usage.

### 8.6 Privacy

- This is a new egress class that needs owner approval (decision D5 in `roadmap.md`).
- The masking set: emails, phone numbers (Persian and Latin digits), card-like 16-digit groups,
  IBAN (`IR\d{24}` and the generic form), and URLs with query strings.
- The privacy notice text in the widget config is required when translation is on (a validation
  error otherwise).
- Translations are personal data and are erased with the message.
- No translation of internal notes unless an operator explicitly presses translate on a note.

## 9. Notifications

These are added to the ticketing events (group `support`, feature `helpdesk_chat`):

| Key                             | Audience                             | Channels                            | Variables                                                       |
| ------------------------------- | ------------------------------------ | ----------------------------------- | --------------------------------------------------------------- |
| `helpdesk.chat_waiting`         | user (operators)                     | IN_APP, WEB_PUSH, PUSH_FCM          | `departmentName, visitorName, excerpt?, deskUrl`                |
| `helpdesk.chat_assigned`        | user (operator)                      | IN_APP, WEB_PUSH, PUSH_FCM          | same                                                            |
| `helpdesk.chat_visitor_message` | user (operator)                      | WEB_PUSH, PUSH_FCM                  | `visitorName, deskUrl` (no body unless `helpdesk_push_preview`) |
| `helpdesk.chat_offline_message` | user (operators, offline recipients) | IN_APP, PUSH_FCM, EMAIL_SMTP        | `visitorName, visitorEmail, excerpt, deskUrl`                   |
| `helpdesk.chat_agent_replied`   | user (guestCapable)                  | EMAIL_SMTP, PUSH_FCM (customer app) | `agentName, replyBody, conversationUrl`                         |
| `helpdesk.chat_transcript`      | user (guestCapable)                  | EMAIL_SMTP                          | `transcriptHtml` (rendered public thread)                       |
| `helpdesk.chat_missed_digest`   | user (leads)                         | IN_APP, EMAIL_SMTP                  | `count, departmentName, reportUrl`                              |

Push suppression for operators: no push while the operator's desk topic for that conversation has a
live subscriber [inference: needs K2 with per-topic granularity, or a Redis presence key set by
`POST …/presence`; the latter needs no kernel change].

## 10. i18n and error keys (chat-specific)

| Key                                    | Status | When                                                                     |
| -------------------------------------- | ------ | ------------------------------------------------------------------------ |
| `helpdesk.widget_not_found`            | 404    | Unknown, revoked or inactive key, or a suspended organisation            |
| `helpdesk.visitor_token_invalid`       | 401    | Missing, unknown or revoked token                                        |
| `helpdesk.identity_invalid`            | 401    | JWT bad, expired or replayed (`jti`)                                     |
| `helpdesk.origin_not_allowed`          | 403    | Origin not in the widget's list                                          |
| `helpdesk.chat_offline`                | 409    | Live-only action while offline (the client should show the offline form) |
| `helpdesk.chat_already_open`           | 409    | The visitor already has an open chat (`details.conversationId`)          |
| `helpdesk.chat_ended`                  | 409    | Sending to an ended chat outside the reopen window                       |
| `helpdesk.transfer_target_unavailable` | 422    |                                                                          |
| `helpdesk.over_capacity`               | 409    | Assigning to an agent at their limit without `force`                     |
| `helpdesk.translation_unavailable`     | 503    | Kill switch off, feature off, or breaker open (`details.reason`)         |
| `helpdesk.translation_failed`          | 502    | Provider error (`details.errorClass`)                                    |
| `helpdesk.translation_not_needed`      | 409    | Same language                                                            |
| `helpdesk.privacy_notice_required`     | 422    | Translation on without a notice text                                     |
| `helpdesk.widget_config_invalid`       | 422    | `details.fields`                                                         |

Widget-side texts (queue text, offline notice, untranslated notice) are catalogue keys under
`helpdesk.widget.*`, returned **resolved** in `GET /helpdesk/widgets/{key}?locale=`. The widget
renders server-supplied strings, so a new language is a catalogue file (the i18n skill). Organisation
overrides come from `config.texts`.

## 11. Audit actions (chat-specific)

- `helpdesk.widget.{created,updated,revoked,secret_rotated}`
- `helpdesk.translation_settings.updated`
- `helpdesk.visitor.{banned,unbanned}`
- `helpdesk.conversation.{transferred,converted_to_ticket,taken_over}`
- `helpdesk.agent.status_forced` (a lead sets an agent offline)
- `helpdesk.moderation.{held,released,report_actioned}`

## 12. Migration plan

1. **K1–K3** (the kernel): code only, no migration, except K3 if the purposes list is enforced by
   a CHECK constraint (to verify in `translation.prisma`).
2. **Helpdesk chat migration:** the `HelpdeskLiveState` enum, the chat columns on
   `helpdesk_conversations` (additive, nullable), `helpdesk_widgets`, `helpdesk_visitors`,
   `helpdesk_agent_profiles`. If tickets have shipped already, adding nullable columns causes no
   table rewrite, so no `ANALYZE` is needed.
3. **Translation migration:** `helpdesk_message_translations`; `translation_of` and
   `delivery_state` on messages (or add them from the start in the core migration, which is
   preferable).
4. The upload policy `helpdesk_attachment` arrives through the `uploadPolicies` contribution
   (reference data), not a migration.

## 13. Test plan (chat-specific)

1. **Visitor isolation:**
   - visitor A's token cannot read B's conversation (404), cannot subscribe to it (`rt.denied`),
     and cannot link B's attachment;
   - a visitor of organisation X does not exist in organisation Y (the same token at Y's widget
     creates a new visitor).
2. **The structural guarantee:** the `helpdesk.thread` kind's schema has no internal fields, and a
   test publishes a note and asserts that the visitor's socket receives nothing. Break it by
   adding a `visibility` field to thread: the kind definition test must fail.
3. **Audience correctness across organisations:** a seller operator with no root role reads seller
   desk topics. A root operator without membership is denied unless they hold `oversee:all_orgs`.
   A suspended membership loses the topic at recheck.
4. **The realtime path end to end:**
   - SSE and WebSocket with a visitor ticket;
   - a deploy shutdown mid-chat, then resume from the cursor, with no loss and no duplicate
     (`seq`);
   - `rt.reset`, then REST catch-up.
5. **Routing:**
   - least-loaded and round-robin fairness over 100 assignments;
   - capacity respected under 10 concurrent new chats (one routing lock);
   - an agent going away mid-routing is skipped;
   - manual claim race.
6. **Offline:**
   - outside hours (with the `Asia/Tehran` calendar);
   - no agent online;
   - queue over its maximum;
   - each produces the configured offline outcome and notification.
7. **Idle:** the warning, then the end, are idempotent across two sweeps.
8. **Translation** (echo provider [code] `providers/echo.provider.ts`):
   - automatic, on demand and cache hit;
   - the outgoing success path;
   - timeout → `hold`, and → `send_original` with the notice;
   - the breaker open;
   - the kill switch off → 503 and no ledger "OK" row, but a "REFUSED" row (the existing ledger
     rule);
   - masking round trip;
   - an emoji-only message skipped;
   - Persian and Arabic detection cases;
   - **no reordering** of outgoing messages under a slow translation.
9. **Rate limits:** visitor messages, conversations, typing, ticket issue, upload quota.
10. **Push:** an operator event goes to `PUSH_FCM` when a device is registered, and the body is
    absent unless the preview setting is on.
11. **Erasure:**
    - deleting a visitor's data removes the visitor, scrubs their messages and translations, and
      keeps the agent messages;
    - erasure of a linked user covers the visitor rows.

## 14. Performance

- **Hot path send:** one transaction (row lock and insert), then publishing to two to three topics.
  Target p95 under 120 ms excluding translation.
- **Widget config and availability:** cached for 5–15 s. They must not hit the database per page
  view: a shop's every page loads the widget.
- **Queue positions:** debounced publishing, one query per department per tick.
- **Translation:** asynchronous. Per-message jobs are cheap. Batch the automatic jobs that arrive
  within 300 ms for one conversation into one provider call (`translate` takes a batch [code]).
- **Realtime memory:** typing events use `drop_oldest` with tiny retention. Thread topics keep 500
  events for 24 h. A busy instance with 10k active conversations a day stays within the Redis
  budget [inference: measure with the layer's `stats.ts`].
