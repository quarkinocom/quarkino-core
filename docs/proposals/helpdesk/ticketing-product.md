# Ticketing: product proposal

Status: proposal, 2026-12-22. Read `shared-foundations.md` first. This document uses its decisions
(F1–F8) and its vocabulary: conversation, desk, department, visitor. The sources behind "standard"
are in `research-notes.md`. Markers: **[ext]** external practice, **[inference]** this proposal.

## 1. The problem

An instance built on the core can receive contact forms (`FormSubmission`), and an operator can
reply by email. Nothing more exists:

- no request a customer can follow and answer;
- no owner, department, priority or due time;
- no way to see what is waiting, who is late, or how fast the team answers;
- no shared answers, and no internal discussion beside the customer's thread.

Every product built on the core ends up wanting this: a shop, a service business, a marketplace
whose sellers must answer buyers, and an app with a support screen.

A **ticket** is one customer request with an owner, a status, a priority and a thread. It is
handled by people organised in departments, inside one organisation.

## 2. Goals and non-goals

Goals:

- A standard ticket lifecycle that an operator coming from Zendesk, Freshdesk or Zammad recognises.
- It works the same for a single shop (one organisation, no departments) and for a marketplace (many
  organisations, each with departments).
- Every operator surface is a documented API, so the admin panel, a secondary tool and a mobile app
  all use the same contract.
- Persian and English from day one, RTL, and the operator's language independent of the customer's.

Non-goals for the first version:

- a knowledge base or help centre;
- ITSM (problem and change management, CMDB);
- telephony;
- AI auto-answers;
- multi-brand per organisation.

Each can come later without changing the core model.

## 3. Personas

| Persona                          | Who                                                                                         | Wants                                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Requester (customer)**         | A signed-in customer of the site, or a guest who left an email address                      | To ask once, get a reference number, be told when someone answers, answer back, and see the history                                          |
| **Agent (operator)**             | A member of an organisation with a support role, in one or more departments                 | One queue of what is theirs and what is unclaimed, fast replies, internal notes, and no two people answering the same ticket                 |
| **Department lead**              | An agent who is `isLead` in a department and holds `helpdesk:assign` and `helpdesk:reports` | To see the department's backlog and SLA risk, reassign work, and read the numbers                                                            |
| **Business owner (org admin)**   | Administers an organisation                                                                 | To set departments, hours, SLAs, canned replies and statuses; to see everything in the organisation; and to keep data only as long as needed |
| **Super admin / instance owner** | Runs the instance                                                                           | To turn the feature on or off, set instance defaults and limits, and in a marketplace to oversee and intervene                               |
| **Seller organisation**          | A tenant in a marketplace instance                                                          | The above for its own buyers, without seeing other sellers' tickets, and without the platform reading its tickets except by an audited path  |
| **Integration**                  | A service client (an ERP, a form tool, a mobile app back end)                               | To open a ticket on someone's behalf and receive events by webhook                                                                           |

## 4. Concepts

```mermaid
flowchart LR
  R[Requester<br/>user or guest] -- opens --> T[Ticket<br/>number, subject, status,<br/>priority, department, assignee]
  T -- thread --> M[Messages<br/>public reply or internal note<br/>+ attachments]
  T -- belongs to --> O[Organisation]
  T -- routed to --> D[Department]
  D -- members --> A[Agents]
  T -- governed by --> S[SLA policy<br/>+ business calendar]
  A -- use --> C[Canned replies]
```

- **Ticket.** A conversation of `type = TICKET`. It has a per-organisation number, shown as
  `#1042` with the prefix configurable per organisation (for example `SUP-1042`).
- **Message.** A **public reply**, which the requester sees, or an **internal note**, which only
  agents see. A **system event** records an assignment, a status change or a merge.
- **Status.** It has a fixed **category** and optional custom statuses inside it (§6).
- **Priority:** `low`, `normal`, `high` or `urgent`, a fixed vocabulary [ext: Zendesk and Freshdesk].
- **Type and category.** An organisation-editable list (for example "Order problem", "Refund",
  "Technical", "Sales question"). A category can **route** to a department, like osTicket help
  topics [ext].
- **Tags.** Free-form, for reports and filters.
- **Custom fields.** Typed fields per organisation: text, number, select, date, checkbox. Each has
  the flags "visible to requester", "editable by requester" and "required to solve".
- **Department.** See `shared-foundations.md` §3.
- **Source.** Where the ticket came from: `portal` (the customer's ticket page), `form` (a contact
  form configured as a ticket intake), `chat` (a chat converted to a ticket, or an offline message),
  `email` (later), `api` (a service client) or `agent` (an operator opened it on someone's behalf,
  for example after a phone call).

## 5. User journeys

### 5.1 Customer opens a ticket from the site (signed in)

```mermaid
sequenceDiagram
  participant C as Customer
  participant API
  participant Agent
  C->>API: POST /me/helpdesk/tickets {subject, body, categoryId, attachments, orderId?}
  API-->>C: 201 {number: "SUP-1042", status: "open"}
  API->>C: email "We received your request SUP-1042"
  API->>Agent: routed to Sales → assigned (round robin) → push and in-app
  Agent->>API: POST /admin/helpdesk/conversations/{id}/messages {visibility: public}
  API->>C: email + in-app "Reply on SUP-1042"
  C->>API: POST /me/helpdesk/tickets/{id}/messages
  Agent->>API: PATCH status=solved
  API->>C: (after 24 h) CSAT request
  Note over API: 4 days later, closed by the job
```

### 5.2 Guest opens a ticket

1. The guest uses the contact form configured as a ticket intake, or the widget's "leave a
   message" form when chat is offline.
2. They give a name, an email address and the message. The instance's existing anti-abuse controls
   for public forms apply: rate limit, honeypot and captcha where the form already has them.
3. They receive an email with the number and a **magic link**: a signed, expiring link to the
   ticket's public page, where they can read and reply without an account.
4. Replying to the email adds to the ticket once email-in exists (phase 6). Until then the link is
   the way back.

The magic link token is stored hashed, single-purpose and scoped to one ticket. It expires after 30
days by default and is renewed by every agent reply email. It is the same credential discipline as
`OrganizationInvitation` [inference].

### 5.3 Agent works the queue

1. The desk opens on **Mine (open)**. The other views are **Unassigned in my departments**, **All
   in my departments**, **Mentioned**, **Waiting on customer**, **Solved recently** and **SLA at
   risk**.
2. Opening a ticket shows its thread, the requester panel (their previous tickets in this
   organisation, linked orders), the SLA clocks, and the people **viewing or typing** on the ticket
   (collision).
3. The agent replies publicly or as a note, inserts a canned reply, attaches files, sets the status
   in the same action ("Send and set pending"), and @mentions a colleague in a note.
4. If another agent sent a public reply while this one was typing, sending warns: "Ali replied 20
   seconds ago". The agent reviews, then confirms or discards. The API refuses a send that is based
   on a stale `lastSeq` unless the agent confirms (§9).

### 5.4 Lead rebalances

The lead filters "SLA at risk" in the department, bulk-reassigns five tickets from an absent agent,
moves one to Technical (a transfer note is required), and raises one to urgent.

### 5.5 Business owner sets it up (single shop, no departments)

1. They turn the feature on.
2. The organisation default calendar is "Sat–Wed 9–17, Asia/Tehran".
3. They set one SLA: first response in 8 business hours, resolution in 3 business days.
4. They add three canned replies.
5. They mark the contact form as a ticket intake.

Done: there are no departments, so every agent sees every ticket and assignment is manual.

### 5.6 Marketplace

1. A buyer opens a ticket from an order of seller X ("Contact the seller"). The ticket belongs to
   **X's organisation** and links to the order.
2. X's agents see it in their desk. The platform's agents do not, unless they hold
   `helpdesk:oversee:all_orgs`; each such view is audited.
3. The buyer can **escalate to the platform**. This opens a linked ticket in the platform
   organisation that references the seller ticket. The platform agent sees the seller thread
   read-only, through the oversight capability, and the read is audited.
4. Platform intervention in the seller's ticket (a note or a public reply) is a separate, audited
   act, and the thread shows "Platform support joined".

### 5.7 Integration

A service client with the scope `helpdesk:tickets.write` posts
`/service/helpdesk/tickets {organizationKey, requester: {email | userId}, subject, body}` and
receives `helpdesk.ticket.created` and `helpdesk.ticket.updated` webhooks.

## 6. Status model

| Category  | Meaning                                      | Default statuses         | SLA resolution clock | Requester sees      |
| --------- | -------------------------------------------- | ------------------------ | -------------------- | ------------------- |
| `new`     | Nobody has acted on it                       | New                      | running              | Open                |
| `open`    | The team owes the next step                  | Open                     | running              | Open                |
| `pending` | Waiting on the requester                     | Waiting on you           | paused               | Awaiting your reply |
| `on_hold` | Waiting on a third party (supplier, courier) | On hold (off by default) | paused               | Open                |
| `solved`  | The team believes it is done                 | Solved                   | stopped              | Solved              |
| `closed`  | Terminal, and read-only                      | Closed                   | stopped              | Closed              |

Transitions, the boring standard [ext: Zendesk, Freshdesk, Zammad]:

- `new → open` happens on the first agent action (assignment, reply or status change). A ticket
  never returns to `new`.
- A requester reply moves `pending`, `on_hold` or `solved` to `open`, and increments `reopenCount`
  when the ticket was solved.
- `solved → closed` is done by a job after `helpdesk_auto_close_days` (default 4, per
  organisation).
- `pending` with no requester reply for `helpdesk_pending_auto_solve_days` (default 7, 0 = off)
  becomes `solved`, with a system note and the "we've closed this for now" email.
- `closed` is terminal. A requester reply to a closed ticket opens a **follow-up** ticket that
  links to it (`followUpOfId`) [ext: Zendesk].
- Agents cannot set `closed` by hand. A lead may close with `helpdesk:assign` to discard spam.

**Custom statuses** live inside a category. Each has an internal label and a requester label,
per locale. Example: "Waiting for courier" in `on_hold`. This follows Intercom and Zendesk [ext].

## 7. Feature list

| Area           | Feature                                                                                                                               | MVP | Later       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --- | ----------- |
| Intake         | Customer portal: create, list, view, reply, mark solved, rate                                                                         | ✔   |             |
|                | Form as ticket intake (`createsTicket` + department)                                                                                  | ✔   |             |
|                | Agent-created ticket on behalf of a requester                                                                                         | ✔   |             |
|                | Guest magic link                                                                                                                      | ✔   |             |
|                | Service API create                                                                                                                    | ✔   |             |
|                | Email-to-ticket, reply-by-email                                                                                                       |     | ✔ (phase 6) |
|                | Messenger (Telegram or Bale) to ticket through the `chat_bots` module                                                                 |     | ✔           |
| Classification | Priority, category with routing, tags                                                                                                 | ✔   |             |
|                | Custom fields                                                                                                                         |     | ✔ (phase 4) |
|                | Custom statuses                                                                                                                       |     | ✔ (phase 4) |
| Work           | Public reply, internal note, attachments                                                                                              | ✔   |             |
|                | Canned replies (personal, department, organisation) with placeholders                                                                 | ✔   |             |
|                | @mentions in notes                                                                                                                    | ✔   |             |
|                | Collision: viewing and typing, plus a stale-send guard                                                                                | ✔   |             |
|                | Bulk actions: assign, status, priority, tag, department                                                                               | ✔   |             |
|                | Merge (irreversible, with a note on both) and split (a message becomes a new ticket)                                                  |     | ✔           |
|                | Macros (reply + field changes)                                                                                                        |     | ✔           |
|                | Followers / CC (internal)                                                                                                             |     | ✔           |
|                | Linked tickets (parent / child, related)                                                                                              |     | ✔           |
|                | Snooze (remind me at)                                                                                                                 |     | ✔           |
| Routing        | Departments; manual, round-robin or least-loaded assignment; claim from the queue                                                     | ✔   |             |
|                | Agent capacity for tickets                                                                                                            |     | ✔           |
|                | Skills-based routing                                                                                                                  |     | ✔           |
| Time           | Business calendars, SLA policies, warning and breach notifications                                                                    |     | ✔ (phase 4) |
|                | Auto-close and auto-solve jobs                                                                                                        | ✔   |             |
| Quality        | CSAT (good / bad + comment, or 1–5) N hours after solve                                                                               |     | ✔ (phase 4) |
| Insight        | Reports: volume, backlog, first response time, resolution time, reopen rate, SLA compliance, CSAT, per agent, department and category |     | ✔ (phase 4) |
|                | Basic counters on the dashboard (open, unassigned, mine)                                                                              | ✔   |             |
| Translation    | Translate a ticket message on demand (the same engine as chat)                                                                        |     | ✔ (phase 5) |
| Data           | Retention per organisation, erasure, export                                                                                           | ✔   |             |
|                | Audit of configuration and assignments                                                                                                | ✔   |             |
| Integration    | Webhooks (created, updated, replied, solved)                                                                                          | ✔   |             |
| Anti-abuse     | Rate limits on portal and guest creation, spam status, block a requester per organisation                                             | ✔   |             |

## 8. Settings

### 8.1 Instance (super admin)

| Setting                                                 | Default               | Overridable by an organisation    |
| ------------------------------------------------------- | --------------------- | --------------------------------- |
| Feature `helpdesk_tickets`                              | off                   | no (a feature)                    |
| `helpdesk_ticket_attachment_policy` (upload policy key) | `helpdesk_attachment` | no (safety)                       |
| `helpdesk_guest_tickets_enabled`                        | true                  | yes                               |
| `helpdesk_guest_link_days`                              | 30                    | no (a credential lifetime)        |
| `helpdesk_max_open_tickets_per_requester` (anti-abuse)  | 20                    | no (safety)                       |
| `helpdesk_retention_days_after_close` ceiling           | 730                   | yes, within the floor and ceiling |

### 8.2 Organisation (business owner, `helpdesk:configure`)

- Ticket number prefix.
- Default calendar.
- Auto-close days and pending auto-solve days.
- Whether a requester may reopen a solved ticket.
- Whether a requester may mark their own ticket solved.
- CSAT on or off, its delay and its scale.
- Categories, with their routing.
- Custom statuses and fields.
- Shared canned replies.
- Departments' helpdesk settings: assignment mode, calendar, SLA policy and notification
  recipients.
- Retention days.
- Default language of agent replies (for translation, later).
- Which channels open tickets (portal, forms, chat offline, API).

### 8.3 Agent (self)

- Notification preferences, per event, through the existing preference mechanism.
- Signature, per locale.
- Personal canned replies.
- Language: the read and write language for translation.
- The default view.

## 9. Permissions matrix

The capabilities are defined in `shared-foundations.md` §4.1. ✔ means allowed, "scope" means
within the visibility predicate, and "—" means not allowed.

| Action                                                                            | Requester (own)      | Agent `work:own` | Agent `work`              | Lead (+`assign`, `reports`)       | Org admin (+`configure`, `oversee`) | Platform `oversee:all_orgs` | Super admin |
| --------------------------------------------------------------------------------- | -------------------- | ---------------- | ------------------------- | --------------------------------- | ----------------------------------- | --------------------------- | ----------- |
| Create a ticket                                                                   | ✔                    | ✔                | ✔                         | ✔                                 | ✔                                   | ✔ (in own org)              | ✔           |
| See a ticket                                                                      | own only             | assigned         | dept + assigned + no-dept | same + `oversee`, if held         | all in org                          | all orgs, audited           | all         |
| Public reply                                                                      | ✔ (as requester)     | ✔                | ✔                         | ✔                                 | ✔                                   | audited intervention        | ✔           |
| Internal note                                                                     | —                    | ✔                | ✔                         | ✔                                 | ✔                                   | audited intervention        | ✔           |
| Claim unassigned                                                                  | —                    | —                | ✔                         | ✔                                 | ✔                                   | —                           | ✔           |
| Assign to someone else, transfer, merge, split                                    | —                    | —                | —                         | ✔                                 | ✔                                   | —                           | ✔           |
| Change status or priority                                                         | solve / reopen only  | ✔                | ✔                         | ✔                                 | ✔                                   | —                           | ✔           |
| Close by hand                                                                     | —                    | —                | —                         | ✔                                 | ✔                                   | —                           | ✔           |
| Configure (departments' helpdesk settings, SLA, statuses, fields, shared replies) | —                    | —                | —                         | —                                 | ✔                                   | —                           | ✔           |
| Manage departments and members (kernel)                                           | —                    | —                | —                         | — (lead: own dept members, later) | ✔ (`departments:manage`)            | —                           | ✔           |
| Reports                                                                           | —                    | own stats        | own stats                 | department                        | organisation                        | all orgs                    | all         |
| Block a requester, mark spam, redact                                              | —                    | —                | —                         | ✔ (`moderate`)                    | ✔                                   | ✔ (platform moderation)     | ✔           |
| Export or erase a requester's data                                                | own (account export) | —                | —                         | —                                 | via the existing privacy tools      | —                           | ✔           |

## 10. Notifications

| Event                                    | To                               | Channels                           | Default      | Note                                                 |
| ---------------------------------------- | -------------------------------- | ---------------------------------- | ------------ | ---------------------------------------------------- |
| Ticket received (acknowledgement)        | Requester                        | email (guest capable), in-app      | on           | Includes the number and, for a guest, the magic link |
| Agent replied                            | Requester                        | email, in-app, push (customer app) | on           | Body included in the email; the attachments as links |
| Status changed to solved                 | Requester                        | email, in-app                      | on           |                                                      |
| Pending auto-solved                      | Requester                        | email                              | on           |                                                      |
| CSAT request                             | Requester                        | email, in-app                      | on (if CSAT) | Once per solve                                       |
| New ticket in my department, unassigned  | Department members               | in-app, push                       | on           | Batched: at most one push per agent per minute       |
| Assigned to me                           | Assignee                         | in-app, push, email                | on           |                                                      |
| Requester replied on my ticket           | Assignee (or department if none) | in-app, push                       | on           |                                                      |
| Mentioned in a note                      | The mentioned agent              | in-app, push                       | on           | Only if they can see the ticket                      |
| SLA warning                              | Assignee (or department)         | in-app, push                       | on           |                                                      |
| SLA breached                             | Assignee and department lead     | in-app, push, email                | on           |                                                      |
| Escalated by the requester (marketplace) | Platform department              | in-app, push                       | on           |                                                      |

All of them go through the notification preference system. The "transactional" ones (the
acknowledgement, a reply) cannot be silenced by the requester. Agent events are preferences.

## 11. Edge cases

1. **Two agents reply at once.** The second send is refused with 409 `helpdesk.stale_reply` when
   its `basedOnSeq` is behind a public message written by someone else, unless `force: true`.
   Notes never conflict.
2. **Two agents claim at once.** A conditional update: one wins, and the other gets 409
   `helpdesk.already_claimed`.
3. **The assignee leaves the organisation, or their membership is suspended.** Their open tickets
   become unassigned in the department queue (an event handler on membership change, plus the
   nightly sweep). The lead is notified.
4. **A department is deactivated while it holds open tickets.** Deactivation is refused until the
   tickets are moved, or it is done with `?moveTo=<deptId>`, which is audited.
5. **A requester's account is erased.** The ticket stays with a tombstone requester and scrubbed
   bodies (`shared-foundations.md` §13). An open ticket is closed with a system note.
6. **A requester replies to a closed ticket** through the portal or the magic link. A follow-up
   ticket is created, and the old one is linked.
7. **Merge across organisations, or into a closed ticket.** Refused.
8. **A ticket is opened from an order of another organisation** (marketplace). It is owned by the
   order's organisation, not the buyer's acting organisation.
9. **Spam flood from a guest.** Rate limits per IP and per email address. A `spam` status hides the
   ticket from the queues and sends no acknowledgement. A per-organisation block list covers email,
   domain and visitor.
10. **The guest magic link is forwarded to someone else.** It grants exactly one ticket's
    requester view. It is renewable, and the agent can revoke it ("send a new link").
11. **Attachment infected.** It is withheld from everyone, and a placeholder says "file removed by
    the security scan". Moderators can see the verdict.
12. **A huge thread** (1000+ messages). Messages are paged by `seq`. The thread is never sent whole.
13. **Status set to solved while a requester reply arrives.** The reply wins. A conditional update
    on `lastSeq` reopens the ticket.
14. **The SLA calendar changes.** Open tickets' due times are recomputed by a job, and completed
    cycles are not recalculated [ext: Jira Service Management].
15. **Time zones.** Every timestamp is stored in UTC. Due times are computed in the calendar's
    zone. The client shows them in the viewer's zone.
16. **A deleted canned reply that is still used in a macro.** Not applicable in the MVP; macros
    come later.
17. **Requester language differs from the agent's.** In the MVP the agent sees the original and
    can press "Translate" once phase 5 exists.
