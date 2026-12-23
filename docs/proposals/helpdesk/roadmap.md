# Helpdesk (ticketing and live chat): the plan from 0 to 100

Status: proposal, 2026-12-22. The design is in `shared-foundations.md`, `ticketing-*.md` and
`livechat-*.md`. The research behind it is in `research-notes.md`.

Sizes: **S** is under a day, **M** is one to three days, **L** is three to seven days. Each figure
is one focused lane and includes the tests and scenario documents, at this repository's pace.
These are [inference] estimates, not measurements.

---

## 1. Decisions the maintainer must make first

Each decision lists its options, my recommendation, and the trade-off. **D1, D2, D5 and D8 block
work**; the others have a default that can be changed later.

| #   | Decision                                                                                                                                                                                                                                           | Options                                                                                                                                                                                                                                                                                                                | Recommendation, and its trade-off                                                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **The marketplace.** The core records "one shop whose organisations own content, not a marketplace" (`src/services/settings/setting-overrides.ts` header; `docs/authorization.md`). Scenario (b) routes buyers' chats to **seller organisations**. | (a) Extend the decision for the helpdesk only: conversations are owned by organisations, seller widgets are named by a public key, and every other instance-wide rule stays. (b) Reopen the whole marketplace question (per-organisation storefront settings, payments and so on). (c) No marketplace chat, root only. | **(a).** It is additive. Organisations, the `StorefrontKey` precedent and the `:all_orgs` grant already exist. The trade-off: one module behaves "marketplace-like" while the rest of the core does not, and the ADR must say so explicitly, so nobody reads it as a general reversal. |
| D2  | **Departments: kernel or module**                                                                                                                                                                                                                  | (a) Kernel `Department` + `DepartmentMember`. (b) `HelpdeskDepartment` in the module. (c) Roles.                                                                                                                                                                                                                       | **(a)** (`shared-foundations.md` §3). It costs a kernel change, and gains one concept the whole back office can route to (forms, cases, the order desk). (c) is rejected.                                                                                                              |
| D3  | **One conversation model, or separate ticket and chat models**                                                                                                                                                                                     | (a) One `HelpdeskConversation` with `type` (Zendesk, Intercom and Chatwoot unify them [ext]). (b) Separate `Ticket` and `Chat`, with conversion by copying.                                                                                                                                                            | **(a).** Conversion is a type change rather than a copy, and there is one desk, one search and one set of reports. The cost is that some columns are null for one type, and the state machine has two axes (`statusCategory` and `liveState`).                                         |
| D4  | **Visitor realtime access**                                                                                                                                                                                                                        | (a) A kernel visitor principal with a module-issued, topic-bound ticket. (b) A guest `User` row per visitor. (c) A separate chat socket.                                                                                                                                                                               | **(a)** (`shared-foundations.md` §5.4). It costs a small, reviewed change to `src/services/realtime/`. (b) pollutes the person table and every flow over it. (c) duplicates the scaling, resume and shutdown work the layer already does.                                              |
| D5  | **Live translation as an egress of personal data.** `content-automation.md` §3 forbids sending personal data to a vendor, and fails closed.                                                                                                        | (a) Allow it as a new, opt-in egress class, per instance and then per organisation, with masking and a required notice. (b) Allow it only with a self-hosted or domestic provider. (c) Do not build it.                                                                                                                | **(a), with masking on by default and a notice required.** The trade-off: a third party sees visitor text. Mitigations: opt-in, masking, ledger and audit. The owner may additionally restrict providers per (b), as configuration.                                                    |
| D6  | **The translation spend policy** (rule 8: no hard ceiling)                                                                                                                                                                                         | (a) Translate on view (lazy) by default, with automatic as an option. (b) Translate every message on arrival.                                                                                                                                                                                                          | **(a).** Anonymous visitors cannot drive spend by sending, because cost follows what operators actually view. The trade-off: the first view waits a moment for the translation.                                                                                                        |
| D7  | **The outgoing translation failure default**                                                                                                                                                                                                       | (a) Hold, with one click to send the original. (b) Send the original with a notice.                                                                                                                                                                                                                                    | **(a)**, because a Persian message to an English-only visitor is rarely useful. The organisation can switch to (b).                                                                                                                                                                    |
| D8  | **Internal notes in a requester's data export**                                                                                                                                                                                                    | (a) Exclude them (the remarks precedent: internal working memory). (b) Include them.                                                                                                                                                                                                                                   | **(a)**, recorded as a decision in `privacy.md`. The trade-off: some jurisdictions read a DSAR to cover notes about the person. Owner-confirmed either way.                                                                                                                            |
| D9  | **The default retention of closed conversations**                                                                                                                                                                                                  | 365, 730 days, or retained.                                                                                                                                                                                                                                                                                            | **730 days, organisation-overridable, floor 30.** Support history is useful but personal.                                                                                                                                                                                              |
| D10 | **Email-to-ticket in the first release?**                                                                                                                                                                                                          | (a) Later (phase 6). (b) In the MVP.                                                                                                                                                                                                                                                                                   | **(a).** It is new inbound infrastructure (no inbound mail exists today), a provider slot, and threading. The portal and the magic link cover guests until then.                                                                                                                       |
| D11 | **A reference widget UI in the core?**                                                                                                                                                                                                             | (a) The core ships only the API, a documented contract and a minimal example client. (b) The core ships a JavaScript widget bundle.                                                                                                                                                                                    | **(a).** The core is a backend, and the front ends are separate applications (AGENTS.md). Build the widget as its own small package or repository.                                                                                                                                     |
| D12 | **Module naming**                                                                                                                                                                                                                                  | `helpdesk` vs `support` vs `ticketing` + `live_chat`.                                                                                                                                                                                                                                                                  | **`helpdesk`**, because "support session" (impersonation) and "inbox" (notifications) are taken.                                                                                                                                                                                       |
| D13 | **New system roles**                                                                                                                                                                                                                               | Add `support_agent` and `support_lead`, or only grant to `super_admin` and let operators make custom roles.                                                                                                                                                                                                            | **Add both.** Most instances need them on day one, and system roles are reference data, synced without a migration.                                                                                                                                                                    |
| D14 | **Message editing and deleting by authors**                                                                                                                                                                                                        | None, agents' notes only, or both sides with a time window.                                                                                                                                                                                                                                                            | **Agents may edit notes within 10 minutes. Public messages are immutable, and redaction is for moderators.** Support threads are records.                                                                                                                                              |

| D15 | **Seller operators reaching `/admin`** (only with D1(a)). [code] `/admin` requires `User.role = ADMIN` (`src/plugins/auth.plugin.ts:492`). | (a) Accepting an organisation invitation that carries a role makes the account an operator, if that is not already so. (b) The platform promotes every seller operator by hand. | **(a), if it is not already the behaviour.** I have not verified what accepting an invitation does today. The trade-off: a seller's owner can create back-office accounts. Their reach is still limited to the seller organisation by the acting-organisation rule. |
| D16 | **A department-scoped grant** | (a) Unsuffixed `helpdesk:work` means "my departments", and `helpdesk:oversee` gives breadth. This departs from "unsuffixed = unscoped". (b) A third suffix, `:dept`, in the kernel. | **(a).** It leaves the kernel's two-value vocabulary and its CHECK constraint alone. The ADR records the deviation. |

The result goes into **one ADR**, `docs/decisions/D-011-helpdesk.md`, citing the sources in
`research-notes.md` (AGENTS.md rule 10).

---

## 2. Phases

```mermaid
flowchart LR
  P0[P0 Decisions + ADR<br/>~1 d] --> P1[P1 Kernel: departments,<br/>visitor principal, presence read<br/>~10 d]
  P1 --> P2[P2 Ticketing MVP<br/>~26 d]
  P2 --> P3[P3 Live chat MVP<br/>incl. calendars<br/>~25 d]
  P3 --> P4[P4 SLA, CSAT, reports,<br/>merge/split, statuses/fields<br/>~15 d]
  P3 --> P5[P5 Live translation<br/>~6 d]
  P4 --> P6[P6 Email-to-ticket<br/>~11 d]
  P4 --> P7[P7 Moderation, webhooks,<br/>proactive, bot hand-off, messenger<br/>~8 d]
```

**How the phase totals are counted.** Each total is the sum of its steps' sizes, with S = 0.5 d,
M = 2 d and L = 5 d, worked by **one lane**. The steps inside P2 and P3 are largely independent
after their first three steps, so two lanes (the repository's usual setup, STATUS.md) roughly halve
those two phases: about 13 days each.

- P5 can run in parallel with P4 in a second lane. P6 and P7 can run in parallel with each other.
- In total, about 100 lane-days, or roughly 55–60 calendar working days with two lanes [inference].

### P0. Decisions and the ADR (S)

1. The maintainer answers D1 to D16. **S**
2. Write ADR D-011, and an STATUS.md entry. **S**
3. Open the GitHub issues (§4). **S**

The admin panel builds nothing yet.

### P1. Kernel foundations (about 10 lane-days)

| #   | Step                                                                                                                                                                                                            | Size | Depends on     |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------- |
| 1   | `Department` + `DepartmentMember`: models, registries, leakage rows, service and repository, admin routes `/admin/departments` and `/members`, capability `departments:manage`, audit, i18n, scenario documents | M    | D2             |
| 2   | Effective-membership check for department members (suspended or expired members are inert); event handler on membership change                                                                                  | S    | 1              |
| 3   | Realtime K1: the visitor principal, `realtimeApi.issueTicket`, per-principal connection limit, origin per ticket, recheck hook, tests                                                                           | L    | D4             |
| 4   | Realtime K2: `realtimeApi.isConnected(userId)`, read-only                                                                                                                                                       | S    | —              |
| 5   | The `support` notification group; confirm that operator events go by `accounts`                                                                                                                                 | S    | —              |
| 6   | Private attachments: adopt the storage rework's signed links when they land; otherwise a `HelpdeskDownloadToken` on the `CaseDownloadToken` pattern                                                             | S–M  | storage rework |

**Ships:** departments usable by any module, and the realtime layer usable by anonymous principals.

**Admin panel:** a departments screen (list, create and edit, members), under Settings → People.

### P2. Ticketing MVP (about 26 lane-days; about 13 with two lanes)

| #   | Step                                                                                                                                                         | Size | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ---------- |
| 1   | Module skeleton `helpdesk`: unit, features (`helpdesk_tickets`), capabilities, system roles, messages (en and fa), empty routes                              | S    | P0         |
| 2   | Core models: conversation, message, read state, category, department settings, counter, canned reply, guest link, block; migration; registries; leakage rows | M    | 1, P1.1    |
| 3   | The visibility predicate (Prisma and SQL), with the scope test matrix                                                                                        | M    | 2          |
| 4   | Append service: seq, idempotency, collision guard, status machine, attachments link, publishing after commit                                                 | M    | 3          |
| 5   | Operator routes: list with views and filters, counts, get, patch, messages, claim, assign, transfer, release, read, presence, spam, redact, bulk             | L    | 4          |
| 6   | Requester routes: `/me/helpdesk/tickets*`, attachments                                                                                                       | M    | 4          |
| 7   | Guest intake, the magic link and the guest routes                                                                                                            | M    | 4          |
| 8   | Form as ticket intake (event handler) and the order "contact seller" context                                                                                 | S    | 4          |
| 9   | Routing engine (manual, round robin, least loaded for tickets), `helpdesk.route` job, release on membership change                                           | M    | 5, P1.2    |
| 10  | Canned replies and placeholders                                                                                                                              | S    | 2          |
| 11  | Stream kinds `desk`, `thread`, `queue`, `agent` (user requesters only; visitors come in P3)                                                                  | M    | 4          |
| 12  | Notification events (requester and operator), templates in en and fa                                                                                         | M    | 5          |
| 13  | Auto-close and pending-auto-solve jobs                                                                                                                       | S    | 4          |
| 14  | Service routes and client scopes; domain events → webhooks                                                                                                   | S    | 5          |
| 15  | Erasure, export, merge steps, organisation delete step, retention purge                                                                                      | M    | 2          |
| 16  | Admin search provider, dashboard widgets (open, unassigned, mine)                                                                                            | S    | 5          |
| 17  | Operator API handbook page; scenario documents complete; `gen:*` regenerated                                                                                 | S    | all        |

**Ships:** a working ticket desk, a customer portal, guest tickets, departments, routing,
notifications and push to the operator app.

**Admin panel:**

- the desk (queue views, conversation view, composer with canned replies, notes, attachments,
  collision indicator);
- ticket settings (categories, department routing, canned replies);
- the dashboard tiles.

**Product front end:** the customer portal's tickets page, and the guest ticket page.

### P3. Live chat MVP (about 25 lane-days including calendars; about 13 with two lanes)

| #   | Step                                                                                                                                             | Size | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ---------- |
| 1   | Feature `helpdesk_chat`; chat columns, `HelpdeskLiveState`; widget, visitor and agent profile models; migration; registries                      | M    | P2.2       |
| 2   | Widget admin CRUD, config schema, allowed origins, secret rotation (JWT identity can be added in step 12)                                        | M    | 1          |
| 3   | Visitor session and identity (anonymous and instance session), linking on sign-in, `accountMergeSteps`                                           | M    | 1          |
| 4   | Public widget routes: config, availability, start, messages, typing, read, end, rating, transcript, attachments, realtime ticket                 | L    | 3, P1.3    |
| 5   | Presence and availability (declared, connected, mobile heartbeat), `/admin/helpdesk/me/status`, the live dashboard                               | M    | P1.4       |
| 6   | Chat routing with capacity, queue position and expected wait, manual pickup                                                                      | M    | P2.9, 5    |
| 7   | Offline handling → ticket or queued chat, offline notifications                                                                                  | S    | 4, P2      |
| 8   | Idle and end, reopen window, convert to ticket, transfer                                                                                         | M    | 6          |
| 9   | The `typing` kind; visitor audiences on `thread` and `typing`; structural tests (notes never reach a visitor)                                    | M    | 4, P1.3    |
| 10  | Chat notifications and push batching                                                                                                             | S    | 6          |
| 11  | Bans and rate limits for visitors                                                                                                                | S    | 4          |
| 12  | JWT identity mode (third-party host apps)                                                                                                        | M    | 3          |
| 13  | Reference client example (a minimal HTML+JS page in `docs/` or `tools/`, not shipped) and the client contract documentation (catch-up and so on) | S    | 4          |
| 14  | Business calendars (time zone, weekly hours, holidays, business-time arithmetic). Chat needs them for office hours; P4's SLA reuses them         | M    | P2         |

**Ships:** a chat widget contract, an operator desk for chats, offline, transfer, presence, and
mobile push.

**Admin panel:**

- chat tabs in the desk (concurrent chats, typing, seen, transfer, end, convert);
- a status switch in the header;
- the live dashboard;
- the widget editor with a live preview;
- the mobile and desktop notification permission flow.

**Separate:** the widget package (D11) and the operator mobile app, both against this API.

### P4. Depth: SLA, quality, reports (about 15 lane-days)

| #   | Step                                                                                                                                                                                    | Size | Depends on |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- |
| 2   | SLA policies, due-time computation, pause, sweep, warning and breach events, recompute job (on P3.14's calendars)                                                                       | L    | P3.14      |
| 3   | CSAT for tickets (delayed job), chat rating already in P3                                                                                                                               | S    | P2         |
| 4   | Custom statuses (internal and requester labels) and custom fields                                                                                                                       | M    | P2         |
| 5   | Merge and split                                                                                                                                                                         | M    | P2         |
| 6   | Reports as `reportDatasets`: volume, backlog, first response, resolution, reopen, SLA compliance, CSAT, chats, missed, wait, duration; per agent, department and category; daily rollup | L    | 2          |
| 7   | Export of conversations (CSV) through `exporters`                                                                                                                                       | S    | P2         |

**Admin panel:**

- calendars, SLA policies, statuses and fields settings;
- SLA badges in the desk;
- the reports pages;
- merge and split dialogs.

### P5. Live translation (about 6 lane-days, can run in parallel with P4)

| #   | Step                                                                                                                | Size | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------- | ---- | ---------- |
| 1   | K3: the `conversation_translation` purpose; per-organisation filter in the spend views                              | S    | D5, D6     |
| 2   | Local language detection (dependency chosen through the `tooling` skill), the Persian/Arabic script pre-pass, tests | S    | —          |
| 3   | Translation table, settings resolution, masking, the incoming job (automatic and on demand), `translation_ready`    | M    | 1, 2, P3   |
| 4   | Outgoing translation: pending outgoing, timeout, hold or send original, ordering guarantee, preview endpoint        | M    | 3          |
| 5   | Agent language profile and organisation settings; the privacy notice requirement                                    | S    | 3          |
| 6   | Tickets: an on-demand translate button on ticket messages (the same service)                                        | S    | 3          |

**Admin panel:**

- in the desk: the translation toggle, show original, the "sent as English" badge, and the
  hold-or-retry UI for a failed translation;
- organisation translation settings;
- the agent profile language fields.

### P6. Email-to-ticket (about 11 lane-days)

1. The `inboundMailProviders` slot, a generic MIME POST adapter plus one vendor adapter, and the
   webhook route with signature verification. **M**
2. Mailboxes, the inbound store (exactly once), the ingest worker, and threading (token, then
   headers, then subject). **L**
3. Outbound headers (`Message-ID`, `References`, a tokenised `Reply-To`), which needs the kernel
   email channel to accept headers [to confirm]. **M**
4. Loop and auto-reply guard (RFC 3834), quote stripping, HTML sanitising, `.eml` retention. **M**

**Admin panel:** mailbox settings, and the email view of a message (headers, original).

### P7. Platform and growth (about 8 lane-days)

1. Marketplace moderation filter (a `filterPoints` hook on an inbound message: flag, warn or hold),
   reports queue, moderator routes. **M**
2. Buyer escalation to the platform (a linked ticket) and platform intervention UX. **S**
3. Webhooks for chat events, and a `strategySlots` external routing hook. **S**
4. Proactive greeting rules. **S**
5. Bot hand-off seam: an assistant answers first and passes control to a human, in the
   Sunshine Conversations switchboard idea [ext]. **M**
6. Telegram and Bale as a conversation channel through the `chat_bots` module's
   `chatUpdateHandlers` slot. **M**

---

## 3. Risks

| Risk                                                                                                                             | Likelihood         | Impact | Mitigation                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| A cross-organisation or cross-department leak through one path that skipped the predicate (a count, search, a realtime audience) | medium             | high   | A single predicate module, a route-enumeration meta test, the leakage matrix, the department scope matrix, and guards seen failing (rule 2) |
| An internal note reaching a visitor                                                                                              | low                | high   | Two topic kinds with closed schemas, a requester DTO with no internal fields, and a scan test                                               |
| The realtime kernel change (K1) destabilises existing streams                                                                    | medium             | high   | Its own pull request with the full realtime suite; the visitor path is additive, and the user path is unchanged                             |
| Socket audiences resolve capabilities in the root context, not the conversation's organisation                                   | high if missed     | high   | An explicit `operatorCanSee(userId, org)` that never uses `subject.can()`, with tests for a seller operator with no root role               |
| Translation spend driven by traffic                                                                                              | medium             | medium | Lazy translation, cache, length cap, per-conversation cap, the existing alerts, and the kill switch                                         |
| Translation of personal data to a third party                                                                                    | certain if enabled | medium | Opt-in (D5), masking, notice, audit; erased with the message                                                                                |
| Presence wrong (agents shown online but gone), so visitors wait                                                                  | medium             | medium | Computed effective presence, auto-away, the mobile heartbeat, the "assignee away" flag, and optional auto-release                           |
| Connection capacity on busy shops                                                                                                | low–medium         | medium | Connect only with an open conversation, cached config, 2000 per process, horizontal API processes, long-polling fallback                    |
| The storage rework is late                                                                                                       | medium             | low    | The `CaseDownloadToken` pattern as a fallback                                                                                               |
| Email threading mistakes (wrong ticket)                                                                                          | medium (P6)        | medium | Token first, a sender check on the subject reference, unique Message-IDs; deferred to P6                                                    |
| Scope creep (bots, voice, a help centre)                                                                                         | high               | medium | Non-goals stated; P7 is optional                                                                                                            |
| Two parallel lanes editing the shared pins (inventory counts, boot cost, generated documents)                                    | high               | low    | Follow STATUS.md's merge drill (merge `main`, regenerate, set the pins)                                                                     |

---

## 4. GitHub issue breakdown

**Recommendation:** one ADR issue, then **three epics**:

- foundations, because they are kernel and reused;
- ticketing;
- live chat, with translation as its own sub-issue.

Each epic is a checklist of the steps above, and each step is one pull request. The alternative,
one epic per feature, would hide the kernel work inside ticketing, where it would be reviewed as a
ticketing detail. The alternative of one combined epic would be too long to track.

```
#A  ADR D-011: helpdesk (decisions D1–D16)                               [decision]
#B  Epic: Helpdesk foundations (kernel)                                   P1.1–P1.6
     ├─ Departments in the kernel
     ├─ Realtime: visitor principal (K1) + isConnected (K2)
     └─ Private attachment links for the helpdesk
#C  Epic: Ticketing                                                       P2.1–P2.17, P4.*, P6.*
     ├─ Ticketing MVP (P2)
     ├─ SLA and business hours (P4.1–2)
     ├─ CSAT, custom statuses and fields, merge/split (P4.3–5)
     ├─ Reports and export (P4.6–7)
     └─ Email-to-ticket (P6)
#D  Epic: Live chat                                                       P3.*, P5.*, P7.*
     ├─ Live chat MVP (P3)
     ├─ Live translation (P5)
     └─ Marketplace moderation, webhooks, proactive, bot hand-off, messenger channel (P7)
#E  Admin panel: helpdesk screens (in the panel repository; refs #20)
```

Every issue states its acceptance criteria in the `milestone-breakdown` skill's form, and its
definition of done (the `definition-of-done` skill):

- scenario documents;
- leakage rows;
- i18n parity;
- registries;
- guards seen failing;
- the gate passed.

---

## 5. What "done" looks like (100%)

- **A single shop** can turn on tickets and chat, set hours, put the widget on its site, answer
  from the panel or a phone, and handle offline visitors by email.
- **A marketplace** gives every seller its own widget, departments and operators. The platform
  oversees with audited reads, moderates, and compares seller responsiveness.
- **An operator who reads only Persian** serves English and Arabic visitors. Originals and
  translations are stored and shown, the spend is visible in the ledger, and a failure never sends
  garbage silently.
- **Data is governed:** every model is in every registry, the leakage matrix passes, erasure,
  export and retention work, and every configuration change is audited.
- **The API is documented** (OpenAPI, scenario documents, `realtime-kinds.md`, the operator API
  handbook page) so a third-party operator tool can be built without reading the code.
