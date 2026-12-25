# Ticketing and live chat: the shared foundations

Status: proposal, 2026-12-22. For the maintainer. Read this document first. The four feature
documents (`ticketing-*.md`, `livechat-*.md`) and `roadmap.md` build on the decisions made here
and do not repeat them.

Evidence markers:

- **[code]** I read it in this checkout (`fix/editorial-r2`, `096fcff4`). File paths are cited.
- **[doc]** It is stated in a document of this repository.
- **[ext]** It comes from outside research. The sources are in `research-notes.md`, which sits next
  to this file. Claims the digest marks **[3p]** or **UNCONFIRMED** keep that mark here.
- **[inference]** It is my reading or my proposal. Nothing was run.

---

## 1. The short version

| #   | Decision                                                                                                                                                                                                                                                                                                                | Recommendation |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| F1  | Ticketing and chat are **one opt-in module**, `helpdesk`, with separate features: `helpdesk_tickets`, `helpdesk_chat` and `helpdesk_translation`, plus `helpdesk_email` later.                                                                                                                                          | Recommended    |
| F2  | **One conversation model for both.** A `HelpdeskConversation` has `type ∈ {TICKET, CHAT}`, one message thread and one status vocabulary. A chat becomes a ticket by changing its type, and the thread is never copied.                                                                                                  | Recommended    |
| F3  | **Departments are a new concept.** They cannot be built from roles. A department is a scope (where an operator works). A role grants verbs (what the operator may do). Build it in the kernel as `Department` + `DepartmentMember`, owned by an organisation, so forms, cases and the order desk can route to it later. | Recommended    |
| F4  | Access is **role verbs × department scope × organisation**. It uses capabilities with the two scope suffixes that already exist (`:own`, `:all_orgs`), plus department membership applied in the query.                                                                                                                 | Recommended    |
| F5  | **Reuse the realtime layer** (`src/services/realtime/`). It needs one kernel addition: a **visitor principal**, so that an anonymous visitor can open a connection with a topic-bound ticket. The database stays the source of truth, with a per-conversation `seq` used for catch-up.                                  | Recommended    |
| F6  | Attachments are `Asset` + `Attachment` under a new private upload policy, `helpdesk_attachment`, and are downloaded through short-lived signed links. That is the storage rework's mechanism once it lands; until then the `CaseDownloadToken` pattern applies.                                                         | Recommended    |
| F7  | Translation goes through the existing metered AI path (`invokeProvider`) with a new usage purpose. It is behind its own feature and is also subject to `content_automation`. It is a **new egress class that needs an owner decision**, because chat text is personal data.                                             | Recommended    |
| F8  | Notifications use the existing `notify()` with `accounts` (operators by id) and `anonymous` (guests). Push reaches the operator's mobile app through `PUSH_FCM`. Nothing goes to the instance-wide ops inbox.                                                                                                           | Recommended    |

---

## 2. What the core already has, and what it lacks

### 2.1 Reusable as it is

| Need                       | What exists                                                                                                                                                                                                                                                                                                                                                                | Evidence                                                                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Multi-tenancy              | `Organization` and `Membership`. The latter holds **one role per person per organisation**, plus status and expiry. `X-Organization` selects the acting organisation, which **replaces** the capability set rather than adding to it.                                                                                                                                      | [code] `prisma/schema/kernel/organizations.prisma`; [doc] `docs/authorization.md` "The acting organisation"                 |
| Capabilities               | Roles are data (`Role`, `RoleCapability`, `RoleAssignment`). A module declares its capabilities in `contributes.capabilities`, and the system roles' grants are reference data. A grant's scope suffix is **exactly** `own` or `all_orgs`, enforced by a CHECK constraint.                                                                                                 | [code] `prisma/schema/kernel/access.prisma` (`RoleCapability.scope`); [doc] `authorization.md` §"Declaring a capability"    |
| Query-level scoping        | `scopedWhere()`. An out-of-scope record answers **404, never 403**.                                                                                                                                                                                                                                                                                                        | [doc] `authorization.md` "Record-level scope", "Per-entry visibility"                                                       |
| Data registries            | `defineModel({ scope, personalData, retention, exportSection, purge, history, merge })` in `src/modules/<id>/models.ts`. The gate names anything missing.                                                                                                                                                                                                                  | [code] `src/data/models/define.ts`, `src/modules/engagement/models.ts`                                                      |
| Leakage matrix             | One row factory per scoped model.                                                                                                                                                                                                                                                                                                                                          | [code] `test/helpers/leakage/*.ts`, `test/fixtures/modules/sample/leakage.ts`                                               |
| Realtime                   | Topics `<kind>:<id>`. The per-topic log is a Redis Stream with its own offset and epoch, so it works across processes. SSE and WebSocket, cursor resume, `rt.reset`, `rt.reauth`, connection limits, and graceful shutdown. A module declares a `streamKind` with an audience of `owner`, `authorize`, `capability` or `public`, and publishes with `realtimeApi.publish`. | [code] `src/services/realtime/{define,log,authorize,tickets}.ts`; [doc] `docs/realtime.md`                                  |
| Notifications              | Event definitions (`defineNotificationEvent`). Channels are email, SMS, in-app inbox, `WEB_PUSH`, `PUSH_FCM` and chat bots. Recipients can be addressed by account id (`accounts`) or as guests (`anonymous`, for `guestCapable` events). Locale is fixed at send time.                                                                                                    | [code] `src/services/notifications/notify.ts` (`NotifyOptions`), `events/define.ts`; [doc] `docs/push-notifications.md`     |
| Metered AI                 | `invokeProvider()`. Its controls are a kill switch (`content_automation`), rate limits per actor and per instance, a ledger (`ModelUsage`, scoped per organisation), alerts, and a circuit breaker per provider. There is deliberately **no** spend ceiling. `TranslationProvider.translate()` translates a batch.                                                         | [code] `src/services/automation/invoke.ts`, `providers/types.ts`, `usage.service.ts`; [doc] `docs/content-automation.md` §4 |
| Media                      | `UploadPolicy`, with one enforcement path that checks magic bytes and enforces a size ceiling while streaming. Policies can be private. `Attachment(ownerType, ownerId, group)`. A malware scan service exists.                                                                                                                                                            | [code] `src/services/media/{policy-enforcement,attachments/,scan/}`; [doc] `docs/media-policies.md`                         |
| Private download tokens    | `CaseDownloadToken`: single-use, SHA-256 at rest, bound to who minted it, and short-lived.                                                                                                                                                                                                                                                                                 | [code] `prisma/schema/engagement/cases.prisma`                                                                              |
| Per-organisation settings  | The `OrganizationSetting` overlay. It is opt-out: a key is overridable unless `setting-overrides.ts` names it.                                                                                                                                                                                                                                                             | [code] `src/services/settings/setting-overrides.ts`                                                                         |
| Naming a seller publicly   | `StorefrontKey`: a public key that **names** an organisation and grants nothing.                                                                                                                                                                                                                                                                                           | [code] `organizations.prisma` (`StorefrontKey`, #1106)                                                                      |
| Counters and locks         | `limitsApi.hit()` (a fixed window) and `withLock` / `acquire`, both in Redis.                                                                                                                                                                                                                                                                                              | [doc] `docs/limits.md`                                                                                                      |
| Outbound webhooks          | Domain events become signed Standard Webhooks with retries.                                                                                                                                                                                                                                                                                                                | [doc] `docs/webhooks.md`                                                                                                    |
| Integrations               | Service clients (`/service/...`, scoped keys, audited).                                                                                                                                                                                                                                                                                                                    | [doc] `docs/service-clients.md`                                                                                             |
| Internal remarks           | `remark.service.ts`: attributed notes on orders, entries, users and cases that a customer never sees.                                                                                                                                                                                                                                                                      | [code] `src/services/remarks/remark.service.ts`                                                                             |
| Ordered inbound processing | The chat-bot update pipeline: exactly-once by a unique id, and in order per chat through a lease.                                                                                                                                                                                                                                                                          | [doc] `docs/chat-bots.md` "Receiving"                                                                                       |

### 2.2 Missing, with evidence

| Gap                                                       | Evidence                                                                                                                                                                                                                                                                                     | Consequence                                                                                                                                        |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| No team, group or department concept                      | [code] A case-insensitive word search for `team\|department` across `prisma/schema` and `src` finds only comments.                                                                                                                                                                           | A new concept is needed (§3)                                                                                                                       |
| An anonymous visitor cannot hold a live connection        | [code] The WebSocket refuses nobody (401, `docs/realtime.md`). SSE serves nobody only for `public` kinds. A ticket is issued only to a session (`tickets.ts`, `Held.userId: string`). `authoriseTopics` sets `needsSubject` for any non-public kind when `userId === null` (`authorize.ts`). | A kernel addition is needed (§5)                                                                                                                   |
| A socket has no acting organisation                       | [code] `subjectFor()` resolves `resolveCapabilities(userId)` with no organisation (`src/services/realtime/authorize.ts`).                                                                                                                                                                    | Helpdesk kinds must use an `authorize` audience that checks membership and department per topic, not a `capability` audience                       |
| Socket frames are subscribe-only                          | [doc] "You send subscriptions here and nothing else: what a person does is a `POST`" (`realtime.md`)                                                                                                                                                                                         | Sending, typing and read receipts are REST calls (§5.3)                                                                                            |
| No inbound email                                          | [code] `src/lib/email/` holds only `theme.ts`. A search for `imap` or inbound mail finds nothing.                                                                                                                                                                                            | Email-to-ticket is new infrastructure and belongs in a later phase                                                                                 |
| Notifications to organisation staff                       | [doc] "Per-organisation notification recipients are an organisation-level settings overlay (IDEA-33.6), not a narrowing of this one" (`authorization.md`, "Notifications stay on the instance's inbox")                                                                                      | The helpdesk addresses its operators **by account id**, which `notify({ accounts })` already supports, and never through `ops_notification_emails` |
| Language detection                                        | [code] `TranslationProvider` has `translate()` only (`providers/types.ts`)                                                                                                                                                                                                                   | Detect locally, or add an optional `detect` (§8)                                                                                                   |
| The usage ledger's purposes are a closed list             | [code] `USAGE_PURPOSES = ["translation", "assist", "vision"]` (`usage.service.ts:30`)                                                                                                                                                                                                        | Add `conversation_translation`, a small kernel change                                                                                              |
| Machine translation never sends personal data             | [doc] "The never-send list is DERIVED from `personal-data.ts` … fails closed at boot" (`content-automation.md` §3)                                                                                                                                                                           | Live translation contradicts that rule by design: an **owner decision** (§8)                                                                       |
| The instance is recorded as "one shop, not a marketplace" | [code] `setting-overrides.ts` header: "one shop whose organisations own CONTENT, not a marketplace". [doc] `authorization.md` makes the same point.                                                                                                                                          | Marketplace chat (seller organisations) extends a recorded owner decision: **roadmap decision D1**                                                 |
| Private files through signed links                        | [code] The parallel storage rework (`.claude/worktrees/media-storage-dfb8fa`) has one uncommitted change to `media.service.ts`. Nothing is committed yet.                                                                                                                                    | [inference] Design against the interface "a private asset → a short-lived signed URL", and fall back to the `CaseDownloadToken` pattern            |

### 2.3 What exists and is not a ticket

- **`FormSubmission` + `FormSubmissionReply`** [code] `prisma/schema/engagement/forms.prisma` is a
  lead pipeline: a status of `NEW…`, guest contact details, and a reply thread emailed out. It has
  no assignee, no department, no inbound reply, no SLA and no requester portal.
  **Keep it.** Let a form be configured as a **ticket intake**: the form setting `createsTicket`,
  with a department. The submission stays the lead record, and the ticket links to it through
  `sourceType = form_submission`. Do not migrate submissions into tickets.
- **`Case`** [code] `prisma/schema/engagement/cases.prisma` is a dossier bound to a content type,
  with per-type statuses, a form payload, documents and one assignee. Its retention is "statutory,
  retained". It is a different object: an application, not a request for help. **Coexist.** A
  ticket may reference a case (`sourceType = case`). Do not reuse `Case` for tickets: it requires a
  `contentTypeId`, and its erasure rule (`retain`) is wrong for support chat.
- **"Support session"** already means the M34 impersonation sessions (`authorization.md` §T34.*,
  the notification event `account.support_access`), and **"inbox"** already means the in-app
  notification inbox (`kernel.inbox`). To avoid both collisions, the module is called **`helpdesk`**,
  its records are **conversations** (type ticket or chat), and the operator's screen is the
  **desk**.

---

## 3. Departments: a new concept

### 3.1 The question

The maintainer wants departments such as technical, sales, support and content, and asked whether
roles can express them.

### 3.2 Why roles cannot express them

1. **A role is global vocabulary.** `Role` is instance-wide by a written decision: "the vocabulary
   that defines scoping cannot itself be scoped … per-tenant roles would fork the vocabulary"
   ([doc] `authorization.md`, "Which tables an organisation owns"). A seller organisation in a
   marketplace that creates a "Sales" department would have to create an instance-wide role, which
   every other tenant's role editor would see.
2. **A membership holds exactly one role** ([code] `Membership.roleId`, "One role, not a set").
   An operator who is in both Sales and Support, and who is also a content editor, cannot be
   expressed without the join table the schema comment says nobody has needed yet.
3. **Roles carry verbs; a department is a scope.** The grant scope vocabulary is `own | all_orgs`,
   CHECK-enforced ([code] `RoleCapability.scope`). "Only my departments' conversations" is neither:
   it is a third axis that has to be applied in the query.
4. **A department has properties a role cannot have:** business hours, an SLA, a routing mode, an
   offline email, a widget it serves, a lead, and a transfer target.
5. **Every mature product separates them** [ext]:
   - Zammad gives each agent per-group access levels (read, create, change, overview, full) on top
     of the role permission `ticket.agent`. I verified this on its admin documentation,
     https://admin-docs.zammad.org/en/latest/manage/groups/group-permissions.html.
   - osTicket gives an agent a role per department.
   - Zendesk's role ticket access is "tickets in the agent's groups".
   - Rocket.Chat uses departments as routing and transfer targets.
   - Chatwoot uses inboxes and teams.

### 3.3 The trade-off

| Option                                                                           | For                                                                                                                                                                                   | Against                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. Kernel `Department` (per organisation) + `DepartmentMember`** (recommended) | One concept for the whole back office. A form, a case type or the order desk can route to a department later without a second "team" table. Org-scoped like everything a tenant owns. | It is a kernel change: a migration, registries, admin routes and leakage rows. The kernel grows by one concept.                                                                                                                |
| B. `HelpdeskDepartment`, owned by the helpdesk module                            | Smaller blast radius, and it is removed with the module.                                                                                                                              | When the maintainer's "content department" or "sales department" needs anything outside the helpdesk (lead routing, case assignment), a second concept appears. The user's own example list includes a non-support department. |
| C. Roles named per department (`sales_agent`, `support_agent`)                   | No new table.                                                                                                                                                                         | Global role names leak across tenants, one role per membership, no place for hours, SLA or routing, and a role explosion (departments × verbs). Rejected.                                                                      |

**Recommendation: A.** The kernel owns the record and its membership. The helpdesk module owns
everything support-specific about a department, in `HelpdeskDepartmentSettings`: routing mode,
calendar, SLA, offline behaviour and auto-assignment. The kernel table stays small and generic.

### 3.4 Shape

```prisma
model Department {                       // kernel, scoped()
  id             String   @id @default(cuid())
  organizationId String   @map("organization_id")
  key            String                   // stable per organisation: "sales"
  name           Json                     // locale → label (mapping pattern, i18n skill)
  description    Json?
  isActive       Boolean  @default(true)  @map("is_active")
  sortOrder      Int      @default(0)     @map("sort_order")
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt      @map("updated_at")
  members        DepartmentMember[]
  @@unique([organizationId, key])
  @@index([organizationId, isActive])
  @@map("departments")
}

model DepartmentMember {                 // kernel, scoped("Department")
  departmentId String   @map("department_id")
  userId       String   @map("user_id")
  isLead       Boolean  @default(false) @map("is_lead")
  createdAt    DateTime @default(now()) @map("created_at")
  @@id([departmentId, userId])
  @@index([userId])
  @@map("department_members")
}
```

Rules:

- A member must hold an **ACTIVE membership** in the department's organisation. This is checked on
  write. On read, a suspended membership makes the department membership inert, because the
  existing `effectiveStatus` is applied. Membership is **never cached with the session**, the same
  rule `authorization.md` sets for memberships.
- Deactivating a department never deletes conversations. It stops routing to it and makes it
  invalid as a transfer target.
- Deleting a department that conversations still reference is **refused, naming the count**,
  following the media precedent (D36.2). The other paths are deactivating it or reassigning first.
- `DepartmentMember` personal data: `link by column userId`, `erase: delete`, `export: summary`.
  Membership in a team is a fact about the person.

Later, and not now: per-department access levels in Zammad's style (view, reply, full) on
`DepartmentMember`. Start with role verbs × membership (§4) and add a level only when a real
deployment asks for "can see Sales tickets but not reply".

---

## 4. Access: organisation × role verbs × department scope

### 4.1 Capabilities the module declares

These are declared in `contributes.capabilities` [doc] (`authorization.md` §"Declaring a
capability"). The naming follows the existing `<domain>:<verb>` style (`cases:manage`,
`forms:manage`).

| Capability           | Grants                                                                                                                                                                               | Scope suffix meaning                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `helpdesk:work`      | Read, reply, add internal notes, claim, change status and priority. The agent's verb set.                                                                                            | Unsuffixed: conversations of **my departments**, plus those assigned to me, plus those with no department. `:own`: only those **assigned to me** (or that I created). |
| `helpdesk:assign`    | Assign or transfer to another agent or department, merge, split.                                                                                                                     | Unsuffixed: within what `helpdesk:work` reaches.                                                                                                                      |
| `helpdesk:oversee`   | Read **every** conversation of the acting organisation, regardless of department, and its reports. Each oversight read of a conversation outside the reader's work scope is audited. | `:all_orgs`: every organisation, which is platform oversight in a marketplace. Audited per read.                                                                      |
| `helpdesk:configure` | Departments' helpdesk settings, widgets, SLA, calendars, shared canned replies, custom statuses and fields, translation settings.                                                    | —                                                                                                                                                                     |
| `helpdesk:moderate`  | Ban or unban visitors, mark spam, redact a message, handle reports.                                                                                                                  | —                                                                                                                                                                     |
| `helpdesk:reports`   | Read metrics.                                                                                                                                                                        | Unsuffixed: my departments. Holding `helpdesk:oversee` as well widens it to the whole organisation.                                                                   |
| `departments:manage` | (kernel) Create and edit departments and their members.                                                                                                                              | —                                                                                                                                                                     |

**A deviation from the house rule, stated.** `authorization.md` says that a grant with no suffix
means unscoped. Here, unsuffixed `helpdesk:work` is limited to the operator's departments, and
breadth comes from a **separate** capability, `helpdesk:oversee`. The alternative was to add a
third suffix (`:dept`), which would mean changing the CHECK constraint and `parseGrant` for one
module. I chose the deviation instead: it keeps the kernel vocabulary as it is, and the department
axis lives in the module's own query predicate.

- [code] `:all_orgs` is resolved for any permission by `orgScopeFor()` / `scopedWhere()`
  (`src/services/authz/scope.ts:22–58`), and `cross-organization.ts` records each time it is
  exercised. A module capability can therefore carry it.
- The ADR must record the deviation.

**Seller operators and `/admin`.** [code] `authenticateAdmin` requires `User.role === "ADMIN"` on
the account (`src/plugins/auth.plugin.ts:492`) before any membership is looked at. A seller's
operator must therefore be an admin-flagged account. Their capabilities then come from their
membership role in the seller organisation (`X-Organization`). Their root membership grants them
nothing unless it carries a role.

The marketplace needs an onboarding path where the seller's owner invites operators without the
platform hand-promoting each account. The existing `OrganizationInvitation` with a role is the
likely route, but **whether accepting it sets `User.role = ADMIN` is unverified**. This is a
prerequisite to check under decision D1.

Default grants (`grantedTo`) [inference]:

- `super_admin` gets all of them.
- A new **system role `support_agent`**, level 40 like the operational roles, gets
  `helpdesk:work`.
- A **`support_lead`** gets `work`, `assign`, `oversee`, `moderate` and `reports`.

Custom roles remain the operator's.

### 4.2 The visibility predicate, in the query

```
visible(conversation, operator, acting org) :=
     conversation.organizationId = actingOrg            -- or any org with helpdesk:oversee:all_orgs
 AND ( has(helpdesk:oversee)
    OR conversation.assigneeId = me
    OR ( has(helpdesk:work, unscoped)
         AND ( conversation.departmentId IN myDepartments(actingOrg)
            OR conversation.departmentId IS NULL ) ) )
```

- It is built as a Prisma `where` fragment **and** an SQL predicate, following the same two-form
  rule as `visibility.ts` [doc] (`authorization.md`, "Per-entry visibility"), because the list
  search and the reports will use raw SQL.
- A single conversation outside it answers **404** (`helpdesk.conversation_not_found`), never 403.
- **Counts narrow the same way.** Queue badges, "unassigned (12)" and report totals all use the
  predicate. The cache key carries the organisation and the operator's department set, as the rule
  in "What a number discloses" requires.
- **An @mention never widens visibility.** This is the Freshdesk behaviour [ext]. A mention of
  someone who cannot see the conversation is refused with
  `helpdesk.mention_target_cannot_see`, so the author knows.

### 4.3 The requester's side

- A **signed-in customer** sees conversations where `requesterUserId = me`, under `/me/helpdesk/...`,
  across organisations, because that is their own data.
- An **anonymous visitor** sees only conversations whose `requesterVisitorId` is the visitor bound
  to the presented visitor token (§6), within that widget's organisation.
- A requester **never** receives a message with `visibility = INTERNAL`, a system event marked
  internal, an agent's private profile, or another requester's data. This is enforced structurally:
  - the requester DTO mapper has no internal fields;
  - the requester-facing stream kind's event schema has no `visibility` field and no internal-event
    names (§5.2);
  - a scan test over the requester surface follows the remarks precedent (T37.3b).

### 4.4 Marketplace

Owner decision D1 in `roadmap.md` applies here.

- A conversation is owned by exactly one organisation. A seller's widget belongs to the seller's
  organisation, so its conversations do too.
- The seller's operators act with `X-Organization: <seller key>` and see only the seller's data.
  This is the existing replacement semantics, so their root rights do not leak in.
- Platform staff need `helpdesk:oversee:all_orgs`. Every read of another organisation's
  conversation writes `helpdesk.conversation.oversight_viewed` to the audit log. Writes by platform
  staff into a seller's conversation are a separate audited act, `helpdesk.conversation.intervened`,
  and show in the thread as a system event ("Platform support joined").

---

## 5. Realtime: reuse the layer, and add a visitor principal

### 5.1 Reuse or build a separate gateway

| Criterion                         | Reuse `src/services/realtime/`                                                              | A separate chat gateway                     |
| --------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Scaling across processes          | Already solved: the Redis Stream log plus a pub/sub wake [code] `log.ts`                    | Rebuild it                                  |
| Reconnect and catch-up            | Already solved: a cursor over every topic, `rt.reset` when the log is gone, `Last-Event-ID` | Rebuild it                                  |
| Deploys                           | Already solved: `rt.shutdown` with jittered retry, and connection places returned           | Rebuild it                                  |
| Limits and abuse                  | Already solved: per user, per process, and a per-minute connection-open rate                | Rebuild it                                  |
| Proxy configuration and `doctor`  | Already documented                                                                          | A second path for the operator to configure |
| Anonymous visitors                | **Missing**: needs a visitor principal (5.4)                                                | Can be designed in from the start           |
| Client → server frames            | Subscribe only. Sends are REST.                                                             | Could send over the socket                  |
| Per-reader filtering of one topic | None: a topic is broadcast to its readers                                                   | Possible                                    |

**Recommendation: reuse it** [inference]. Everything the layer lacks can be added in small,
reviewable steps (5.4), and sending over REST is the better contract anyway:

- every send goes through the same validation, rate limits, idempotency key, audit and OpenAPI
  document;
- the mobile app and any secondary tool get a documented contract;
- the socket stays a notification pipe that "never tells you something the API would not", which is
  the layer's own rule.

The per-reader filtering gap is solved by publishing to **two topics per conversation** (5.2), not
by filtering.

### 5.2 Stream kinds

| Kind              | Topic id                                                     | Audience                                                                               | Events                                                                                                                                                                                                                                                                                                                                       | Retention          | Slow reader                                              |
| ----------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------- |
| `helpdesk.thread` | conversation id                                              | `authorize`: the requester user or the bound visitor, **and** operators who can see it | `message` (public messages only: `{id, seq, authorType, authorName, body, language, translatedFrom?, attachments[], createdAt}`), `message_updated` (redaction or edit), `status` (the **external** label category only), `agent_joined`, `read` (`{by: "agent"\|"requester", seq}`), `queue` (`{position, estimatedWaitSeconds?}`), `ended` | 500 events / 24 h  | `disconnect`                                             |
| `helpdesk.desk`   | conversation id                                              | `authorize`: operators who can see it (4.2)                                            | Everything on `thread` plus `note` (internal), `assigned`, `department_changed`, `status` (internal key), `priority`, `sla`, `viewers` (collision: `{viewing[], typing[]}`), `translation_ready` (`{messageId, language}`)                                                                                                                   | 1000 events / 24 h | `disconnect`                                             |
| `helpdesk.typing` | conversation id                                              | `authorize`: both sides                                                                | `typing` (`{side, active, preview?}`). `preview` appears only on the desk-side topic variant, if typing preview is enabled.                                                                                                                                                                                                                  | 20 events / 60 s   | `drop_oldest`                                            |
| `helpdesk.queue`  | department id, or `org:<orgId>` for the no-department bucket | `authorize`: members of the department, plus oversee holders                           | `conversation` (a summary row: `{id, type, status, priority, assigneeId, departmentId, lastMessageAt, unread, preview?}`), `removed`                                                                                                                                                                                                         | 1000 events / 24 h | `drop_oldest`, because the list is re-read on `rt.reset` |
| `helpdesk.agent`  | user id                                                      | `owner`                                                                                | `assigned`, `mentioned`, `transfer_offered`, `presence` (my own status changed elsewhere)                                                                                                                                                                                                                                                    | 200 events / 24 h  | `disconnect`                                             |

All five kinds declare `terminal: []`. A chat that has ended can be reopened (livechat §4.5), and a
terminal event would close the topic for good: the layer refuses any later publish ([doc]
`realtime.md`, "A retry does not continue a topic"). `ended` is therefore an ordinary event.

On the `thread` kind, `message.seq` is the message's `publicSeq`.

Why two thread topics: the layer broadcasts a topic to every reader, and a reader-level filter would
be the "careful mapper" the remarks precedent refuses. The requester topic's **schema** cannot carry
an internal note. `defineStreamKind` refuses an event the kind does not declare ([code] `define.ts`),
so the guarantee is structural.

**An operator's connection budget** [doc] is 16 topics per connection and 5 connections per person.
A desk screen subscribes to:

- `helpdesk.agent:<me>`;
- one `helpdesk.queue` per department, typically 1 to 5;
- the open conversation's `desk` and `typing`;

which comes to 3 to 8 topics. An agent in more than about 12 departments opens a second
connection. That is acceptable, and the panel documentation must say so.

### 5.3 Ordering, catch-up and idempotency

- **The database is the source of truth, and there are two sequences per conversation:**
  - `seq` numbers **every** message, including internal notes and events. Operators use it.
  - `publicSeq` numbers only what the requester **has been delivered**. The requester side uses it.

  If there were only one counter, a requester would see gaps wherever a note was written. Gap
  detection would then refetch after every note, and the size of each gap would tell the requester
  how many internal notes there are. Both counters are incremented under the conversation's row lock
  (`UPDATE … SET last_seq = last_seq + 1 … RETURNING`), which is idiom C of
  `docs/concurrency-contract.md`. Each is unique per conversation, so the order is total and has no
  gaps even with concurrent senders.

- `publicSeq` is allocated **at delivery**, not at write. A public message held back for
  translation (`livechat-technical.md` §8.4) has a `seq` and no `publicSeq` until it is sent. It is
  therefore impossible for a requester to catch up past a message and miss it.
- Publishing happens **after commit**. A lost publish is harmless: the next event's `seq` exposes
  the gap, and the client fetches `GET …/messages?afterSeq=<n>`.
- The realtime offset and the message `seq` are different counters. Clients order and deduplicate
  by `seq` and message `id`, never by the stream offset.
- On `rt.reset`, after reconnecting, or when a gap is seen, the client calls
  `GET …/messages?afterSeq=` with its last sequence: `publicSeq` on the requester's routes, `seq` on
  the operator's. This is the boring standard [ext]; it is the same idea as Discord's resume.
- **Idempotent send:** every send carries a client-generated `clientMessageId` (a UUID).
  `@@unique([conversationId, clientMessageId])` makes a retry return the original message with 200
  instead of creating another (201 on the first send). This is idiom B of the concurrency contract:
  insert first, then catch the violation.
  - The kernel's `Idempotency-Key` store ([code] `src/services/idempotency/idempotency-store.ts`)
    keys its rows per person. A visitor is not a person there, so the store does not fit the widget.
  - The operator and `/me` routes may _also_ accept `Idempotency-Key`, for consistency with the
    other write routes.
- Typing, viewing and presence are **never stored**. They are rate-limited per sender through
  `limitsApi.hit`, at one per two seconds.

### 5.4 The kernel addition: a visitor principal

The realtime layer knows only users. Two ways to add anonymous visitors:

| Option                                                                                                                                                                                                                                                                                                  | For                                                                                                                                                                                                                                        | Against                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. A module-issued, topic-bound visitor ticket** (recommended). `realtimeApi.issueTicket({ principal: { type: "visitor", id }, topics, ttl })` is callable only by a module. The connection's subject is `{ userId: null, principalId: "visitor:<id>", … }`, and an `authorize` audience receives it. | The ticket mechanism already exists and is one-use, 60 s, hashed, and topic-bound ([code] `tickets.ts`). No `User` row is created for anonymous traffic. The topics are fixed at issue, so a visitor can never subscribe to anything else. | It touches the kernel: `StreamSubject` gains an optional principal, `Held` accepts a non-user, the connection counter needs a key per principal, and WebSocket admission accepts a visitor ticket. It needs its own tests in `test/integration/realtime-*`. |
| B. Guest users: a `User` row with a guest status for every visitor                                                                                                                                                                                                                                      | No realtime change                                                                                                                                                                                                                         | Millions of rows in the person table. Every user list, count, merge, erasure and export flow has to exclude them. That is the "persons" confusion the organisations milestone refused. The 10-per-minute anonymous limit would also apply.                  |

**Recommendation: A.** The details [inference]:

- A visitor's connections count under the key `visitor:<id>`. The limit is
  `realtime_max_connections_per_visitor`, default 3.
- Ticket issue is limited per visitor and per IP address.
- A visitor ticket's topics must belong to that visitor, which is checked at issue **and** again by
  the audience at every recheck.
- `subjectStillStands` for a visitor checks that the visitor is not banned and that its token has
  not been revoked.

### 5.5 Presence

- **Declared status** comes from `HelpdeskAgentProfile.status ∈ {ONLINE, AWAY, OFFLINE}`, set by
  the agent through REST.
- **Effective availability** is declared ONLINE **and** the agent has at least one live connection
  holding `helpdesk.agent:<me>`, **and** they are under their concurrency limit.
- The layer already counts a person's live connections across processes in Redis and frees a dead
  server's places within three heartbeats [doc] (`realtime.md`, "How many connections"). Expose it
  read-only as `realtimeApi.isConnected(userId)` [inference: that the counter can be read this way
  is to be confirmed in `limits.ts` / `connection.ts`]. An agent whose last connection drops is
  treated as AWAY after `helpdesk_auto_away_seconds` (default 120). This auto-away follows Intercom
  [ext]; the LiveChat equivalent is UNCONFIRMED.
- A **mobile operator app in the background** has no socket. If the agent declares themselves
  available on mobile ("receive chats on this device"), they count as available while their push
  device is registered and they have acknowledged within the last N minutes
  (`POST /admin/helpdesk/me/heartbeat`). Otherwise they are AWAY. This is an explicit setting, not
  a guess.

---

## 6. Requester identity

| Requester                                                   | How they are identified                                                                                                                                                                                                                                                                                                                                                             | Continuity                                                                     |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Signed-in customer of this instance                         | The normal session (cookie or bearer)                                                                                                                                                                                                                                                                                                                                               | Across devices: their conversations are keyed by `userId`                      |
| Anonymous visitor                                           | `POST /helpdesk/widgets/{key}/visitors` returns an **opaque visitor token** of 256 bits. It is stored as SHA-256 only, kept by the widget in `localStorage`, and sent as the header `X-Helpdesk-Visitor`, **never** in a URL. It is scoped to the widget's organisation.                                                                                                            | Same browser only                                                              |
| A user of a **third-party host app** that embeds the widget | A **short-lived JWT** (HS256) signed with the widget's secret: `{ sub: externalId, email?, name?, exp ≤ 10 min, iat, jti }`. The secret goes through the secret box. A `jti` is replay-guarded for its lifetime. This follows Zendesk and Intercom's current recommendation [ext]. A bare HMAC is deliberately not used, because it never expires (the Chatwoot issue #5479 [ext]). | Across devices: `HelpdeskVisitor.externalId` is unique per widget organisation |

**Linking on sign-in.** A visitor who signs in on this instance, while presenting the visitor
token, can have their visitor's conversations attached to the account
(`requesterUserId := me`). This is allowed only when both the token and the session are presented,
it is audited, and it is controlled by the setting `helpdesk_link_visitor_on_sign_in` (default on).
Account merge uses the existing `accountMergeSteps` slot: the helpdesk conversations of an absorbed
account move.

**Sign-out** resets the widget: it drops the visitor token. That is a client rule, and it is
documented.

---

## 7. Attachments

- They use `Asset` through the one enforcement path, under a new policy `helpdesk_attachment`
  (contributed through `uploadPolicies`): private, a 10 MB default, and allowed types images, PDF,
  plain text, office documents and zip.
- **Executables are refused by default.** The maintainer mentioned "zip, exe" for _content_
  attachments; support chat is a different policy, and an operator who wants executables changes
  the policy.
- An `Attachment` row has `ownerType = helpdesk_message` and `group = files`, declared in
  `attachments/groups.ts`.
- **Download** goes through `GET …/attachments/{id}/link`, which checks the reader's visibility of
  the message (requester or operator, 4.2–4.3) and returns a **short-lived signed URL** (the storage
  rework's mechanism; until then a `CaseDownloadToken`-style single-use token). An internal-note
  attachment is never linkable by a requester.
- **Scan before delivery.** The scan service exists ([code] `src/services/media/scan/`). A message
  whose attachment is still `scanning` shows a placeholder. A file found `infected` is withheld from
  both sides and flagged to `helpdesk:moderate`. This follows Zendesk's malware handling [ext].
- **Visitor uploads** are limited by count and bytes per visitor per day through `limitsApi`.

---

## 8. Translation (shared by chat, and later by tickets)

### 8.1 Path

- The text goes through `invokeProvider()` with `purpose: "conversation_translation"`. That purpose
  is added to `USAGE_PURPOSES`, a one-line kernel change that the ledger and reports pick up.
- A call needs **two switches** to be on: the global kill switch `content_automation` ("Off means
  no call reaches a provider … for every purpose") **and** the new feature `helpdesk_translation`,
  which is default off.
- The ledger row carries `organizationId`, `targetType = helpdesk_message` and `targetId`, so a
  seller organisation's spend is visible to it and to the platform.
- Any configured `TranslationProvider` serves. The vendor stays behind the interface. Glossary
  placeholders work as they do for content.

### 8.2 Language detection

- **Default:** a local, offline detector, which costs nothing, sends nothing out and is fast. The
  candidate is `franc` (MIT, trigram-based); pick it through the `tooling` skill. It needs one
  addition: Persian and Arabic are told apart by script letters (پ چ ژ گ ک ی) before the trigram
  vote, because they share a script and short messages are ambiguous [inference].
- **Hints, in order:** the requester's explicit language choice in the widget, then the widget page
  locale, then detection with a confidence threshold. Below the threshold, keep the conversation's
  current `customerLanguage`.
- An optional provider-side `detect` may be added to `TranslationProvider` later.

### 8.3 Egress: an owner decision

`content-automation.md` §3 says personal data never leaves the system and fails closed at boot.
A visitor's chat message is personal data. Live translation therefore needs an explicit, recorded
exception. The proposal:

- It is **off by default** and turned on per instance, and then per organisation (the overlay).
- The organisation's privacy text must say that messages may be processed by a translation
  provider. The widget shows a "messages may be machine-translated" notice when it is on.
- **Redaction before sending:** email addresses, phone numbers, card-like numbers, IBANs and URLs
  are replaced with placeholders (`⟦1⟧`) and restored afterwards, using the same placeholder
  mechanism the glossary path uses. The placeholders are verified on return.
- **Internal notes are never sent automatically.** Attachments are never sent.
- Translations are stored with the message, are erased with it, and are exported with it.

### 8.3b The shared rate limit

[code] `checkRateLimits()` (`src/services/automation/usage.service.ts:215`) counts **every** ledger
row against `instanceCallsPerHour`, whatever its purpose. An actor with no id (a job) is held only
by that instance-wide count.

Chat translation would therefore spend from the same hourly allowance as content translation and
assist, and a busy chat day could starve the editors. Proposal: the per-purpose limit is checked
_before_ the shared one, not instead of it, so the shared one stays a backstop.

- Add an optional per-purpose instance limit, `automation_limits.conversation_translation_per_hour`.
- When a translation is refused for the limit, the desk shows "translation paused (limit)" and the
  message is kept untranslated. It is never dropped.

### 8.4 Cost bound for anonymous traffic

Rate limits are per actor, so an auto-translate-on-arrival rule would let anonymous visitors drive
spend that has no ceiling (by design). The default is therefore **translate on view**:

- the text is translated only when an operator who reads a different language opens the
  conversation or receives the message on their open desk;
- it is translated once per `(message, target language)`, then cached;
- a message longer than `helpdesk_translation_max_chars` (default 2000) is truncated for
  translation, with a marker;
- there is a per-conversation cap per hour, and rate-anomaly alerts per organisation on top of the
  existing instance alerts.

The details are in `livechat-technical.md` §8.

---

## 9. Assignment and routing (one engine for both)

`HelpdeskDepartmentSettings.assignmentMode ∈ {MANUAL, ROUND_ROBIN, LEAST_LOADED}`. A department
with no settings row is manual. The engine is the boring standard [ext]: Rocket.Chat queue types,
Chatwoot capacity and Freshdesk Omniroute.

- **Eligible:** members of the conversation's department who hold `helpdesk:work`, have an ACTIVE
  membership, are effectively available (5.5), and are under their capacity:
  - chats: `HelpdeskAgentProfile.maxConcurrentChats`, default 3;
  - tickets: optional `maxOpenTickets`, default unlimited; only tickets in an SLA-running status
    count.
- **ROUND_ROBIN:** the eligible agent with the oldest `lastAssignedAt`.
- **LEAST_LOADED:** the fewest active items, with ties broken by `lastAssignedAt`.
- **Nobody eligible:** the conversation stays **unassigned in the department queue**, visible to
  every member, who can claim it. Chat shows a queue position (livechat).
- **Claim** is a conditional update (`WHERE assigneeId IS NULL`). Two agents racing get one 200 and
  one 409 `helpdesk.already_claimed`. It is never check-then-act.
- **Concurrency of the engine:** one routing pass per department at a time, under
  `limitsApi.withLock("helpdesk:route:<deptId>")`. It runs on the worker (`helpdesk.route` job),
  triggered by: created, released, agent became available, agent dropped below capacity, and a
  sweep every 30 s as a safety net.
- **Later:** skills (language, product) as a filter on eligibility. Language is the first skill,
  and the translation feature makes it less necessary. An `external` mode calls a strategy slot.

---

## 10. Business hours and SLA (built once)

- `HelpdeskCalendar` (organisation-scoped): `timeZone` (IANA), `weekly` (per weekday, a list of
  `[start, end)` in local minutes) and `holidays` (dates, with an optional partial-day interval).
  A holiday entry without `intervals` is closed all day; one with `intervals` gives that day's
  **opening** hours (a special day, as "special hours" are modelled by most desks and by business
  listings): `{ "date": "2027-03-21" }` is closed all day, and
  `{ "date": "2027-03-19", "intervals": [[540, 780]] }` is open 09:00–13:00 only. The API
  description of the field says the same, so the panel builds that form (decided for #183 D4).
  Business time is real elapsed time: on a DST autumn night the repeated hour is counted twice
  as wall-clock time but once per real minute, so 02:00–04:00 open is 180 minutes.
  It handles DST through IANA rules. Tests must include the Tehran zone (no DST since 2022) and a
  DST zone [inference].
- A department points at a calendar, or else the organisation default calendar, or else 24/7.
- **Chat uses the calendar for being "open"** (widget online/offline). **Tickets use it for SLA
  business time.**
- `HelpdeskSlaPolicy` is ordered; the first match on conditions (priority, department, type,
  channel) wins. Its targets are `firstResponseMinutes`, `nextResponseMinutes` and
  `resolutionMinutes`, each in business or calendar time. The timer **pauses** in the `pending` and
  `on_hold` categories for resolution. Reply targets do not pause, which is the Zendesk semantic
  [ext].
- The computed due times are **stored on the conversation** (`firstResponseDueAt`,
  `nextResponseDueAt`, `resolutionDueAt`) and recomputed on every relevant change. A sweep every
  minute over indexed due columns emits `sla_warning` (at 80% or N minutes before) and
  `sla_breached` once per target per cycle. Each breach is recorded once in
  `HelpdeskSlaEvent` for the reports.

---

## 11. Canned replies

- `HelpdeskCannedReply`: organisation-scoped. Its `ownerUserId` is null for shared replies, and a
  reply can be limited to a `departmentId`. It has a `shortcut` (`/refund`), a `title`, and
  per-locale `body` (the mapping pattern) with placeholders `{{requester.name}}`,
  `{{agent.name}}`, `{{conversation.number}}`, … rendered by the same pure template engine
  notifications use [inference].
- Visibility: personal replies are seen only by their owner. Department replies are seen by
  department members. Organisation-wide replies are seen by everyone with `helpdesk:work`.
- "Macros" in Zendesk's sense (a reply plus field changes) come later, as an optional `actions`
  list on the same row.

---

## 12. Notifications (shared rules)

- Operators are addressed by **account id** (`notify(..., { accounts })`), never through
  `ops_notification_emails`. That would send a seller's chats to the platform's ops inbox, against
  the recorded rule.
- Push to the operator app uses `PUSH_FCM` and `WEB_PUSH`, which already exist. The payload carries
  `{conversationId, organizationKey}` for a deep link and **never the message body** by default,
  because the lock screen leaks it. The setting `helpdesk_push_preview` is default off.
- **Requesters:**
  - users by account;
  - guests through `anonymous`, for events declared `guestCapable`;
  - email only while the requester has no live widget connection, or after a delay
    (`helpdesk_email_delay_seconds`, default 120), so a person chatting live is not also emailed.
- Every event is a `defineNotificationEvent` with a group, `transactional`, channels and defaults
  in `en` and `fa`. The list is in each technical document.

---

## 13. Audit, history, retention, export, erasure

- **Audit** (`auditActions` slot): every configuration change, every assignment and transfer, merge
  and split, status change by an operator, ban, redaction, oversight read, export, translation
  setting change, and widget secret rotation. Message sends are not audited: they are the record.
- **Retention.** Conversations are `purgeable` **per organisation setting**:
  - `helpdesk_retention_days_after_close`, default 730 days, floor 30;
  - `helpdesk_retention_unanswered_spam_days`, default 30.
    A purge job `helpdesk_conversations` deletes closed conversations past the window, cascading to
    messages, translations and attachments (the assets are unlinked, and orphans are swept).
    [doc] `retention.md` has exactly two classes, `retained` and `purgeable`. A child table
    (messages, translations, read states) is therefore declared in whatever form the registry
    requires for a child whose parent is purged. The child is deleted by the parent's cascade, and
    "cascade" in the tables of the technical documents is shorthand for that. The exact declaration
    is to be confirmed against an existing child of a purgeable parent.
    [inference] The retention registry's `{ by: "age" }` shape may need a per-organisation horizon;
    if it cannot express one, the job reads the overlay itself and registers with the instance
    ceiling as `days`.
- **Erasure:**
  - `HelpdeskConversation` uses `erase: "detach"` with columns scrubbed (requester name, email,
    phone, IP hash, user agent, custom fields).
  - `HelpdeskMessage` bodies written by the requester are **replaced** with `@tombstone`.
  - Agent messages stay; they are the organisation's words.
  - Translations of scrubbed messages are deleted.
  - Attachments uploaded by the requester are deleted.
  - Metrics survive: timestamps and status spans hold no personal data.
  - `HelpdeskVisitor` is deleted.
- **Export:** a section `support` with the requester's conversations and public messages,
  including translations they received. Attachments are listed by signed reference, never as
  embedded bytes (the `CaseDocument` precedent). Internal notes are **not** exported. Notes about
  a person are a DSAR judgement call: owner decision D8, with the recommendation to exclude them,
  following the precedent that `Remark` notes are internal working memory [inference].

---

## 14. Search

- **MVP:** filters over indexed columns (status, priority, department, assignee, type, channel,
  tags, dates). Add an exact match on `number` and on the requester's email address, and a prefix
  match on `subject`.
- **Full-text** uses the repository's existing approach: a weighted `tsvector` column maintained
  for the search, as `Entry.searchVector` and taxonomy already do ([code]
  `prisma/schema/content/entries.prisma:107`, `src/repositories/content/search-sql.ts`).
  - On `HelpdeskConversation`: the subject (weight A) and the requester name (weight B).
  - On `HelpdeskMessage`: the body (weight C), using the `simple` configuration, because the text
    is multilingual.
  - It is queried through the visibility predicate's SQL form.
  - `pg_trgm` is not used anywhere in the repository today (I checked), so it is not proposed.
- The `adminSearch` provider contributes conversations to the global search, with the visibility
  predicate applied.

---

## 15. Where the code goes

```
src/modules/helpdesk/            module.ts, unit.ts, domain.ts, models.ts, messages/{en,fa}/, slots.ts
src/routes/helpdesk/             public widget routes, /me routes, /admin routes, /service routes
src/controllers/helpdesk/
src/services/helpdesk/           conversation, message, routing, sla, calendar, canned, widget,
                                 visitor, translation, presence, csat, reports, retention
src/repositories/helpdesk/
src/models/helpdesk/             schemas
prisma/schema/helpdesk/*.prisma
src/lib/queue/workers/helpdesk-*.worker.ts
kernel: prisma/schema/kernel/departments.prisma, src/services/department/, realtime visitor principal
```

- The module is opt-in (`optIn: true`), like `chat_bots`. It has no `dependsOn` for tickets and
  chat. `helpdesk_email` later needs an inbound-mail provider slot.
- The kernel part (departments and the visitor principal) ships first and is useful on its own.
