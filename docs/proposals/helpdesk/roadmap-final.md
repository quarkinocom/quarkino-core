# Helpdesk: the final implementation plan

It replaces `roadmap.md` §2–§4. The design is in `architecture.md`; the reasons for each change
are in `review.md`.

Sizes: **S** under a day, **M** one to three days, **L** three to seven days, for one lane,
including tests and scenario documents. They are estimates, not measurements.

**Tests run on GitHub CI.** A lane runs, locally, at most the test file it is writing and the type
check. The suite and the gate run on the pull request and in the merge queue.

---

## 1. Order

```
P0 ADR ──► P1a kernel: departments, invitation reach ──► P2 conversation core + ticketing MVP ──┐
       └─► P1b kernel: realtime principals + live kinds ─────────────────────────────────────────┼─► P3 live chat MVP
                                                                                                 │
                                         P4 ticket depth (SLA, CSAT, reports) ◄──────────────────┤
                                         P5 translation ◄────────────────────────────────────────┤
                                         P6 email channel · P7 marketplace and channels · P8 calls
```

Changes from the proposal's order:

- **P1 is split.** Ticketing needs departments and the invitation change only. The realtime work
  is needed by chat only and runs in a second lane beside P2.
- **The conversation core is its own first step of P2**, built for both types from the start, so
  P3 adds tables and never alters P2's.
- **Calendars stay in P3** (chat's office hours need them); SLA in P4 reuses them.
- **Calls are P8**, reserved by the design and not scheduled.

Each phase ships by itself: after P2 an instance has a ticket desk; after P3, chat; P4–P7 are
independent of each other.

---

## 2. Phases

### P0. Decisions and the ADR (S)

1. The maintainer answers §5 (four questions). **S**
2. `docs/decisions/D-011-helpdesk.md`: the accepted decisions, the model verdict with its sources,
   the two realtime changes, the rule 8 statement for translation, the "helpdesk only"
   marketplace note. **S**
3. Open the issues in §4. **S**

### P1a. Kernel: people (about 5 days)

| #   | Step                                                                                                                                                                                | Size | Depends on | First, verify                                                                                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `Department`, `DepartmentMember`: models, registries, leakage rows, service, repository, `/admin/departments` and `/members`, `departments:manage`, audit, i18n, scenario documents | M    | P0         | how a kernel model declares its registries (they are in the registries' own files, not `defineModel`)                                        |
| 2   | A suspended or expired membership makes a department membership inert; handler on membership change                                                                                 | S    | 1          | `effectiveStatus` in the membership service                                                                                                  |
| 3   | K2: accepting an invitation with a role gives back-office reach; the reverse on removal; audit; setting `organization_members_reach_admin`                                          | M    | O2         | `acceptInvitation` and the guards near `membership-admin.service.ts:285`; what an `ADMIN` account with no root role can reach under `/admin` |

**Admin panel:** Settings → People → Departments (list, edit, members).

### P1b. Kernel: realtime (about 8 days, second lane, beside P2)

| #   | Step                                                                                                                                                                                                  | Size | Depends on | First, verify                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- | --------------------------------------------------------------------------------------------------- |
| 1   | K3 principals: `StreamSubject.principal`, the `realtimePrincipals` slot, `issuePrincipalTicket`, admission in `ws.ts` and `serve.ts`, seat holder in `limits.ts`, origin bound to the ticket, recheck | L    | P0         | `hub.ts` `open` and `serve.ts` end to end; that no caller assumes `userId !== null` after admission |
| 2   | K4 live kinds: `delivery: "live"`, `publish` branch, `rt:live:` channel, hub delivery                                                                                                                 | M    | O1         | the hub's subscriber `message` handler and `attach`                                                 |
| 3   | `docs/realtime.md` and `docs/realtime-kinds.md` updated; `quarkino doctor` unaffected                                                                                                                 | S    | 1, 2       | —                                                                                                   |

**Admin panel:** nothing.

### P2. Conversation core and ticketing MVP (about 27 days; about 14 with two lanes)

| #   | Step                                                                                                                                         | Size | Depends on |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- |
| 1   | Module skeleton: unit, features, capabilities, system roles, catalogues `en`/`fa`, empty routes, the queue                                   | S    | P0         |
| 2   | Core models and migration: conversation, message, read state, participant; registries; leakage rows; CHECKs and partial indexes              | M    | 1, P1a.1   |
| 3   | `operatorScope` and the visibility predicate (Prisma and SQL); the department matrix test; the route-enumeration meta-test                   | M    | 2          |
| 4   | Append service: both sequences, `clientMessageId`, collision guard, attachments, `publishedAt` and the republish job                         | M    | 3          |
| 5   | Ticket aggregate: `HelpdeskTicket`, counter, status machine (pure, table-tested), `recomputeIsOpen`, categories, department settings         | M    | 4          |
| 6   | Operator routes: lists, counts, get, messages, receipts, presence, claim, assign, release, tags, participants, note edit, redact, spam, bulk | L    | 5          |
| 7   | Requester routes `/me/helpdesk/tickets*`; attachments and the link route                                                                     | M    | 5          |
| 8   | Guest intake, guest link, guest routes                                                                                                       | M    | 5          |
| 9   | Form as ticket intake (event handler on `engagement.form.submitted`); order context through `commerce`'s public entry                        | S    | 5          |
| 10  | Routing for tickets (manual, round robin, least loaded), `helpdesk.route`, `unassign-departed`; operator heartbeat and status                | M    | 6, P1a.2   |
| 11  | Stream kinds `desk`, `agent`, `queue`, `thread` (signed-in requesters); the publisher; audiences with their caches                           | M    | 4          |
| 12  | Notifications: the dispatcher, the ticket events, templates `en`/`fa`, the delayed requester email                                           | M    | 6          |
| 13  | Canned replies                                                                                                                               | S    | 2          |
| 14  | Auto-close and pending-auto-solve                                                                                                            | S    | 5          |
| 15  | Service routes, client scopes, domain events and webhooks                                                                                    | S    | 6          |
| 16  | Erasure, export, merge steps, organisation delete, retention                                                                                 | M    | 5          |
| 17  | Admin search provider, dashboard tiles, `docs/helpdesk-operator-api.md`, generated documents                                                 | S    | all        |

Step 11 uses logged kinds only, so P2 does not wait for P1b. Typing for operators (collision)
arrives with `deskLive` when K4 lands; until then the `viewers` state is read by REST.

**Admin panel:** the desk (queue views, conversation view, composer, notes, canned replies,
attachments, collision), ticket settings, dashboard tiles.
**Product front end:** the customer's tickets page and the guest ticket page.

### P3. Live chat MVP (about 24 days; about 13 with two lanes)

| #   | Step                                                                                                                                                                 | Size | Depends on |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- |
| 1   | Feature `helpdesk_chat`; `HelpdeskChatSession`, widget, visitor, agent profile; migration; registries; the chat state machine (pure)                                 | M    | P2.5       |
| 2   | Widget admin CRUD, config schema, allowed origins, secret rotation                                                                                                   | M    | 1          |
| 3   | Visitor token, the `helpdesk_visitor` realtime principal resolver, linking on sign-in, merge step                                                                    | M    | 1, P1b.1   |
| 4   | Widget routes: config, availability, visitors, conversations, messages, receipts (delivered and read), typing, end, rating, transcript, attachments, realtime ticket | L    | 3          |
| 5   | Business calendars (pure arithmetic, Tehran and a DST zone) and availability                                                                                         | M    | P2         |
| 6   | Chat routing: capacity, queue position, expected wait, manual pickup, offline → ticket or queued                                                                     | M    | P2.10, 5   |
| 7   | Session lifecycle: idle warning and end, new session on the same thread, transfer, convert to ticket                                                                 | M    | 6          |
| 8   | Live kinds `threadLive`, `deskLive`; visitor audiences; the structural tests                                                                                         | M    | 4, P1b.2   |
| 9   | Chat notifications: the matrix rows, attention suppression, rate limits, K6 collapse key                                                                             | M    | 6          |
| 10  | Bans and visitor rate limits                                                                                                                                         | S    | 4          |
| 11  | JWT identity mode for third-party host apps                                                                                                                          | M    | 3          |
| 12  | A minimal example client (HTML and JS under `docs/` or `tools/`, not shipped) and the client contract page                                                           | S    | 4          |

**Admin panel:** chat tabs in the desk (concurrent chats from `agent.conversation`, typing,
delivered and seen, transfer, end, convert), the status switch, the live dashboard, the widget
editor, the notification permission flow.
**Separate repositories:** the widget package; the operator mobile app.

### P4. Ticket depth (about 15 days)

SLA policies, sweep, warning and breach on P3's calendars (**L**); CSAT (**S**); custom statuses
and fields (**M**); merge and split (**M**); full-text search (`searchVector`) (**S**); reports as
`reportDatasets` with a daily rollup (**L**); CSV export (**S**).
**Admin panel:** SLA, statuses and fields settings; SLA badges; reports; merge and split dialogs.

### P5. Translation (about 7 days, beside P4)

K5 purpose and the per-organisation spend filter (**S**); detection with the script pre-pass
(**S**); translation table, masking, incoming on view, `translation` event (**M**); the outbox for
outgoing (**M**); settings and the privacy-notice requirement (**S**); the ticket translate button
(**S**).
**Admin panel:** the translate toggle, show original, the "sent as" badge, the failed-item actions,
translation settings, the profile language fields.

### P6. Email channel (about 11 days)

The `helpdeskChannels` email adapter, an inbound provider slot with a generic MIME adapter and one
vendor (**M**); mailboxes, the inbound store, the ingest worker, threading (**L**); outbound
headers, which need the kernel email channel to accept headers (**M**, verify first); loop guard,
quote stripping, sanitising (**M**).

### P7. Marketplace and channels (about 9 days)

Moderation filter and reports queue (**M**); buyer escalation and platform intervention (**S**);
chat webhooks and the external routing strategy (**S**); proactive greeting (**S**); bot hand-off
(**M**); the `helpdesk_messengers` bridging unit for Telegram and Bale (**M**).

### P8. Calls (not scheduled)

`architecture.md` §11. Starts with its own research and ADR (media server versus a third-party
SFU, recording, consent).

**Total to the end of P3:** about 65 lane-days; with two lanes, about 33 working days.

---

## 3. Risks

| Risk                                                                   | Likelihood     | Impact | Mitigation                                                                                                                                        |
| ---------------------------------------------------------------------- | -------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| A path that skips the predicate (a count, a search, a socket audience) | medium         | high   | one predicate module, the route-enumeration meta-test, the department matrix, each guard seen failing                                             |
| An internal note reaches a requester                                   | low            | high   | operators never read `thread`; closed `thread` schemas; the CHECK tying `publicSeq` to `PUBLIC`; the schema scan                                  |
| K3 changes admission for every stream                                  | medium         | high   | its own pull request; every existing realtime test unchanged and green; the user path is not edited, only branched                                |
| K2 lets a seller's owner create back-office accounts                   | certain        | medium | reach is bounded by the acting organisation; the rank check at the mint stays; a setting; audit; O2                                               |
| Socket audiences resolve capabilities in the wrong organisation        | high if missed | high   | `operatorScope(userId, conversation.organizationId)`; tests for a seller operator with no root role and a root operator with no seller membership |
| `isOpen` drifts from the ticket and session states                     | medium         | medium | one writer function; a table test over every transition; a nightly reconcile job that logs a mismatch                                             |
| The ticket-status list is slow at volume (a join)                      | low–medium     | medium | measured at 1 M rows in P2.6; if over budget, copy `lastMessageAt` to the ticket                                                                  |
| Recheck load from audiences                                            | medium         | medium | the two 30 s caches; measured with 2000 connections in P3.8                                                                                       |
| Presence wrong, visitors wait                                          | medium         | medium | heartbeat TTL, `release-away`, the "busy" state, the offline path                                                                                 |
| Translation spend driven by traffic                                    | medium         | medium | translate on view, cache, length cap, alerts, the kill switch                                                                                     |
| The media signed links land late                                       | medium         | low    | the link route's contract does not depend on the mechanism                                                                                        |
| Two lanes editing shared pins and generated files                      | high           | low    | the merge drill in `docs/STATUS.md`                                                                                                               |

---

## 4. GitHub issues

One ADR issue, then three epics, each a checklist whose items are one pull request each.

```
#A  ADR D-011: helpdesk                                              [decision]   P0
#B  Epic: helpdesk kernel foundations
     B1  Departments in the kernel                                   P1a.1–2
     B2  Back-office reach by invitation (K2)                        P1a.3
     B3  Realtime: principals (K3)                                   P1b.1
     B4  Realtime: live kinds (K4)                                   P1b.2–3
     B5  Small kernel additions: usage purpose (K5), push collapse key (K6)
#C  Epic: conversation core and ticketing
     C1  Module skeleton and core models                             P2.1–2
     C2  Visibility and operator scope                               P2.3
     C3  Append, sequences, republish                                P2.4
     C4  Ticket aggregate and status machine                         P2.5
     C5  Operator API                                                P2.6
     C6  Requester and guest API, attachments                        P2.7–8
     C7  Intake from forms and orders                                P2.9
     C8  Routing, heartbeat, status                                  P2.10
     C9  Stream kinds and publisher                                  P2.11
     C10 Notifications                                               P2.12
     C11 Canned replies, auto-close, service routes, webhooks        P2.13–15
     C12 Data lifecycle: erasure, export, merge, retention           P2.16
     C13 Search provider, tiles, operator API handbook               P2.17
     C14 SLA and business time · C15 CSAT, statuses, fields, merge/split · C16 Reports   P4
     C17 Email channel                                               P6
#D  Epic: live chat
     D1  Sessions, widget, visitor, profile models                   P3.1–2
     D2  Visitor identity and the realtime principal                 P3.3
     D3  Widget API                                                  P3.4
     D4  Calendars and availability                                  P3.5
     D5  Chat routing and offline                                    P3.6
     D6  Session lifecycle, transfer, convert                        P3.7
     D7  Live kinds: typing and viewers                              P3.8
     D8  Chat notifications and push                                 P3.9
     D9  Bans, limits, JWT identity, example client                  P3.10–12
     D10 Translation                                                 P5
     D11 Marketplace moderation, webhooks, proactive, bot hand-off   P7
     D12 Messenger bridge unit                                       P7
#E  Admin panel: helpdesk screens (panel repository), one checklist item per phase
```

Each issue carries acceptance criteria in the `milestone-breakdown` form and the definition of
done: scenario documents, leakage rows, registries, `en`/`fa` parity, guards seen failing, and
"the gate passed" read from CI.

**First steps that are verifications**, to be done at the start of the named issue, because this
review did not check them:

| Issue | Verify                                                                                                                                                                                             |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1    | how kernel models are declared in the registries; the leakage row factory's shape                                                                                                                  |
| B2    | what an `ADMIN` account with no root role reaches under `/admin`; the removal path                                                                                                                 |
| B5    | whether the usage purpose column has a CHECK; whether web push supports a tag in the provider                                                                                                      |
| C1    | `checkRateLimits` at `automation/usage.service.ts:215`; `setting-overrides.ts` for the new organisation settings; the module layout (layer folders, or the `engagement/newsletter` in-module tree) |
| C2    | `pickActingOrganization` and `scopedCapabilitiesForContext`, to build the operator scope outside a request                                                                                         |
| C10   | whether an `ops_*` notification group accepts a `user`-audience event sent with `accounts`; how `fa` template rows are seeded                                                                      |
| C4    | whether `numbering.service.ts` accepts a non-fiscal series                                                                                                                                         |
| C6    | the state of the media signed links                                                                                                                                                                |
| C12   | how an existing cascade child of a purgeable parent is declared in `retention/policy.ts`; that a purge job leaves rows with a null age column alone                                                |
| C17   | whether the email channel accepts custom headers                                                                                                                                                   |

---

## 5. Decisions still open for the maintainer

Four. Everything else is decided in `architecture.md` and can start.

| #   | Decision                                                                                                                                                                                                      | Options                                                                                                                                                                                                                                                     | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1  | **Typing and viewers: a kernel "live" kind, or a short-lived logged kind?**                                                                                                                                   | (a) Add `delivery: "live"` to the realtime layer (K4): pub/sub only, never written. (b) Use the layer as it is: a Redis Stream entry kept at most 10 s, which a resuming client may be sent and must discard.                                               | **(a).** It is the only one that meets "never persisted", it removes one Redis write per typing burst, and calls need it for signalling later. The cost is a second delivery path in the hub (about two days, its own tests).                                                                                                                                                                                                                                                                     |
| O2  | **How a seller's operator gets into the back office.** Today accepting an invitation does not make the account an operator, so the accepted "seller operators reach `/admin`" cannot happen without a change. | (a) Accepting an invitation that carries a role grants back-office reach (K2), behind a setting that is on by default. (b) The platform promotes each seller operator by hand. (c) Drop the account-level gate and let `/admin` rest on capabilities alone. | **(a), on one condition.** Issue B2 first checks what an account flagged `ADMIN` with no root role can reach under `/admin` with no `X-Organization`. If the answer is "nothing", (a) is safe: reach stays bounded by the acting organisation, the rank check at the mint stays, and it is audited. If some route rests on the flag alone, that route is fixed first, or (b) applies until it is. (c) is cleaner in the long run and is a much larger change to the authorisation model; not now. |
| O3  | **Who sees conversations with no department.**                                                                                                                                                                | (a) Every operator with `helpdesk:work` (default), with a setting to restrict it to leads. (b) Leads only, always.                                                                                                                                          | **(a).** A small shop has no departments and every agent must see everything. The setting gives a marketplace seller the stricter mode. This replaces `helpdesk:work:own`, which the kernel cannot express for a module's model today.                                                                                                                                                                                                                                                            |
| O4  | **Retention horizon: per instance or per organisation.** The accepted 730 days / floor 30 stands either way.                                                                                                  | (a) One instance setting, `helpdesk_retention_days`, which the retention registry supports today. (b) A per-organisation horizon, which needs the registry extended.                                                                                        | **(a) now**, (b) when a seller asks.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The verdict on the model, option (c), is not listed: the maintainer asked for a decision on the
merits and `review.md` §1 gives it. If the maintainer prefers (a) after reading it, the change is
confined to `architecture.md` §4.2–4.4 and the list filters in §9.1; nothing else depends on it.
