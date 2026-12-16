# Milestone M51 — Notification Preferences & Delivery Truth (task breakdown)

**Lane C of the 2026-09-02 round.** Read
[R5-shared-lane-contract.md](R5-shared-lane-contract.md) and
[R5-C-m51-notification-preferences.md](R5-C-m51-notification-preferences.md) beside this.

Issues: **#344, #341, #343, #342, #346, #350, #349, #228, #317** (nine; there is no epic issue —
the GitLab milestone is the container).

---

## Recap — goal (from → to)

- **From:** an engine that routes 101 registered events over four channel kinds and records what it
  **tried**. A recipient's only instrument is `src/services/account/preferences/notification.preferences.ts`
  — **two** boolean switches naming eleven event keys between them, with everything else protected
  by prefix in `silenceable.ts`. Events carry no grouping, so the admin screen is a flat list of 101
  rows. `NotificationDelivery.status` tops out at `SENT`, which means "the provider accepted it":
  a number disconnected six months ago is indistinguishable from one that received the message.
- **To:** every event declares a **group**; a recipient decides **per group per channel** what
  reaches them, with a closed mandatory set they cannot switch off; provider delivery callbacks move
  an attempt to a terminal state and feed channel health; opens and clicks are tracked as
  classified personal data a recipient may be excluded from; several events inside a window become
  one digest; an operator can preview a template and send one to themselves; spend is a report.

**Effort:** L. **Deps:** M41 (the engine, the channel-kind registry, the usage ledger), M43 (the
report registry and its scheduler), M37 (`Remark`), M40 (`Claim`), M34 (the preference registry this
milestone supersedes). **Blocks:** nothing in this round — M49 merges last and absorbs whatever
endpoints land here.

## Entry criteria

- `origin/main` at `48f1fc0a`, worktree isolated on its own databases (`qc_r5c`, `qc_r5c_test`) and
  its own Redis (`qc-r5c-redis`, :6391), isolation self-test green.
- Block allocation from the shared contract: bundle ids **T30.135–T30.139**, migration timestamps
  **20260902400000–20260902409999**. Both verified free — see "Registry positions" below.

## Exit criteria (milestone DoD)

- [ ] Every AC of the nine issues verified, or reported unverified **with the reason**.
- [ ] Every new guard verified by sabotage: break it, watch it fail naming the problem, restore with
      `git checkout --` from a committed tree, `sha256sum` before and after.
- [ ] Full gate green with the exit code read, not the summary line.
- [ ] Registries: `personal-data.ts`, `scoped-tables.ts`, `retention/policy.ts`,
      `organization-leakage-matrix.test.ts` (factory, if `scopingColumns()` yields the model),
      `catalog.ts`, both message catalogues, `bundle-map.ts`, `endpoint-bundles.test.ts`.
- [ ] Pinned counts reported with old and new values.
- [ ] `docs/mr/<branch>.md` written in the same commits as the work.
- [ ] No AI trace anywhere.

---

## Decisions taken

Recorded here because a reader six months from now will otherwise assume the default answer was
taken. **D51.1–D51.4 are the owner's**, from the lane brief. **D51.5–D51.9 are consequences** of
those decisions meeting the code that already exists; they are flagged to the coordinator rather
than settled in this worktree, and each says what happens if the coordinator rules the other way.

### D51.1 — What a recipient may never switch off: **security and money only** (owner)

The closed mandatory set is exactly: **suspicious sign-in, password change, email change, second
factor enabled or disabled, payment receipt, payment failure, refund.**

Everything else is suppressible, **order lifecycle included**. The owner considered adding order
confirmation, shipment and delivery and declined: a customer who does not want those messages should
be able to stop them.

Declared **in code as one closed list with a doc comment justifying each member**, not as a flag each
event sets for itself. The per-event flag was considered and declined: the boundary drifts a
milestone at a time and nobody ever sees the whole list.

### D51.2 — Marketing defaults to OFF (owner)

Anything `consent.ts` classifies as marketing — which in this codebase means an event definition
carrying `transactional: false` — defaults to **off** in the preference surface and must be switched
on explicitly. Opt-in, never opt-out.

#### Refined at T51.2c: the opt-in is the CONSENT RECORD, not a second switch

Found by sabotage, not by reading. Breaking `defaultEnabledFor` failed the endpoint test and left
the **send-path** tests green, which said the branch was either dead or reachable only in a case
nothing covered. It was the second, and the case was the one that matters: this instance already
collects an explicit marketing opt-in — a `NewsletterSubscriber` row with a double opt-in behind it —
and the send path checks it two lines after the preference resolver returns.

So a literal "no row ⇒ refuse" would have meant marketing needs **two** opt-ins, and every subscriber
this milestone inherited would have gone quiet with no diff to point at. That is not a stricter
reading of the owner's ruling; it is a broken newsletter.

What is built instead, and it satisfies the ruling exactly:

- **Nothing marketing reaches anybody without an explicit opt-in** — `hasMarketingConsent()`, the
  gate that was already there, unchanged.
- **A subscriber's marketing switch reads ON**, because that is what they chose. Showing OFF would
  tell somebody who subscribed that they had not, and the switch they then moved would write a row
  that changed nothing.
- **The switch turns it off**, per channel, and a stored `enabled: false` beats the consent record —
  it is the more specific and the more recent thing the person said.
- A patch that sets only a `cadence` writes the same default the screen showed, so tuning a
  frequency never silently revokes a consent.

Two tests, deliberately a pair: a subscriber who never touched the switch is delivered to, and the
same subscriber with the switch off is not. Either alone is satisfied by a resolver that is simply
wrong in the other direction.

### D51.3 — Build open and click tracking, not delivery receipts alone (owner)

#342 AC8 said the default answer was no unless the owner said otherwise. **The owner has said
otherwise.** It is built, with the obligations that come with it:

1. 🔒 The tracking data is **personal data**: classified in `personal-data.ts`, in a person's own
   data export, removed on erasure.
2. 🔒 Its retention window is **shorter than the message's own** (`NotificationDelivery` /
   `NotificationAttempt` are 90 days) — the aggregate has lasting value, the per-person event does
   not. **30 days, floor 1.**
3. 🔒 It is **classified under `consent.ts`** alongside the marketing classification, and a recipient
   can be excluded from it. An excluded recipient's message carries **no pixel and unrewritten
   links** — asserted, not assumed.
4. 🔒 A rewritten click URL resolves **only to the destination stored with the message**. A
   caller-supplied target is refused. This has its own test.
5. 🔒 The tracking endpoints are **public and unauthenticated**, carry the `public-unauthenticated`
   rate-limit tier, and a request for an unknown token answers **byte-identically** to one for a
   known token. Never an oracle.

### D51.4 — #349 is a control, not a convenience (owner)

The metered-provider policy deliberately has **no hard spend ceiling** (the owner's explicit call,
risk stated — do not "fix" it). That makes this report the control the missing ceiling assumes. It
must **agree with the two alerts** `usage.service.ts` already raises, and a test asserts they agree.

### D51.5 — The group is the single source of mandatory-ness, and `silenceable.ts` is derived

**Ruled by the coordinator on 2026-09-02: the principle stands, and the mandatory set gains a third
category — see D51.10.** The escape hatch at the end of this decision was not taken.

`src/services/account/preferences/silenceable.ts` already answers "what may a person never switch
off" — with a prefix map far wider than D51.1: `auth.`, `account.`, `organization.`, `wallet.`,
`case.`, `newsletter.`, `order.confirmation`, `order.cancelled`, `order.withdrawal`,
`content.gated_download`, `form.submission_ack`, plus a rule that every **admin-audience** event is
unsilenceable.

D51.1 and that file cannot both be the answer. The codebase's own rule settles which way it
resolves — `preferences/registry.ts` refuses two switches for one notification because "two switches
for one notification disagree the first time either is used" — so **`NEVER_SILENCED` stops being a
list and becomes a projection of the groups' `mandatory` flag** (T51.1c). One list, D51.1's, with a
doc comment per member.

What actually changes for a recipient: the rest of `case.`, the rest of `organization.`,
`form.submission_ack`, the newsletter's own sends and the order-lifecycle keys become
**suppressible**. The owner authorised that in general terms ("everything else is suppressible —
order lifecycle included") but named only the mandatory set, not these consequences. **Three of the
keys this paragraph originally listed are not in that group** — D51.10 says why.

**The admin-audience rule is kept and is orthogonal.** It is not about the content being mandatory;
it is about the recipient being a list an organisation names rather than a person who may leave it
(#153). A personal opt-out has no business editing an ops recipient list. #317's alert is
admin-audience and is therefore outside the preference surface entirely.

> **The escape hatch, not taken, recorded because it was offered.** Had the coordinator ruled that
> D51.1 governs only the new group×channel surface and `NEVER_SILENCED` stands, T51.1c would have
> shrunk to a reconciliation test and left the codebase with two answers to one question.

### D51.10 — The mandatory set has a third category: the message that IS the thing

**The coordinator's extension, 2026-09-02, recorded as its own decision because a reader who sees
only D51.1 would otherwise think somebody widened the owner's list by accident.**

D51.1's seven members are security and money. They are not the whole set, and the gap is not the
owner contradicting themselves — it is that the owner was asked about **notifications**, and three
of these keys are not notifications. They are the mechanism itself. **A message that IS the thing
the person is owed, rather than news about it, is mandatory**, and there are exactly three:

| key                                  | category                | why                                                                                                |
| ------------------------------------ | ----------------------- | -------------------------------------------------------------------------------------------------- |
| `content.gated_download`             | money, in another shape | the grant is the goods. Somebody paid; suppressing this means they never receive what they bought. |
| `organization.invitation`            | the mechanism itself    | suppress it and the invitation cannot be accepted. The feature does not degrade, it **stops**.     |
| the newsletter double opt-in confirm | consent, and compliance | it **is** the consent record. A consent mechanism you can switch off is not a consent mechanism.   |

Note the two narrowings this makes: **`organization.invitation` only**, not the rest of
`organization.`; and the **confirmation** only, not the newsletter's own sends. The prefix map this
replaces could not express either, which is part of why it had to go.

The coordinator's reasoning for extending rather than asking: keeping something mandatory is the
safe error and making it suppressible is the unsafe one, and these three fail closed the wrong way.
The owner has been told the extension and its three members, so it can be overruled cheaply.

**Ten members total**, then: D51.1's seven plus these three, each with a doc comment naming its
category. T51.1a AC 7 and T51.1c AC 1 assert against this combined list.

### D51.6 — Neither #317 nor #346 adds a queue

**Confirmed by the coordinator, 2026-09-02: the brief was wrong and this resolution is right.** The
lane brief says both ("#317 and #346 both add one") **and** says #317 reuses M43's existing
scheduler. Those are in tension, and the specific instruction wins because it cites a precedent that
is real: **T43.3c** rode `notificationReminderQueue` with a third job name rather than installing a
second scheduler, and `queues.ts` documents why — "one queue because it is one CLOCK: splitting
time-triggered work across queues gives an operator several things to watch where one is the truth".

Both of this milestone's time-triggered jobs are on that clock:

| job                 | queue                       | job name        |
| ------------------- | --------------------------- | --------------- |
| claim ageing sweep  | `notificationReminderQueue` | `claim-sla`     |
| digest window close | `notificationReminderQueue` | `digest-window` |

**Consequence: `test/helpers/queue-mocks.ts` is NOT touched.** That file is keyed by the _export_ of
`src/lib/queue/queues.ts`, asserted against the real module by `conventions.test.ts`; riding an
existing queue adds no export. The shared contract lists it as a file M51 edits — it is not, and the
coordinator should not expect a diff there.

### D51.7 — Preferences are a table, not the existing JSON bag

`User.preferences` is a JSON column projected through `preferences/registry.ts`. It is right for a
handful of global booleans and wrong for a matrix of (group × channel), which is 4 kinds × ~14
groups per person and needs to be queried from the send path. #341's own DoD asks for a migration
and for the four privacy registries, which a JSON column cannot satisfy.

**Both survive.** The M34 bag keeps its two switches and its endpoint; the new table is the
group×channel matrix. They are not two answers to one question because `eventSilencedFor` is
reimplemented in T51.2c as **one resolver reading both**, in a fixed order, with the mandatory check
in front of both. A person who set `notifications.order_updates=false` under M34 keeps that answer.

### D51.8 — Digest cadence is per (group × channel), and lives on the same row

The wider practice (below) settles this: the preference row carries a **cadence** — `realtime`,
`hourly`, `daily`, `off` — rather than a separate digest opt-in, because "the batching logic must
read user preferences at batch-open time". One row answers "do you want this" and "how often",
which is one decision a person makes once.

### D51.9 — The receipt webhook parks the early callback rather than retrying blindly

#342 AC5's race — a callback arriving before the send transaction commits — is resolved with the
pattern the webhook literature converges on: **verify, deduplicate on the provider's event id,
persist, answer 202, resolve asynchronously.** A callback naming an attempt that does not yet exist
is stored as an **unresolved receipt** and re-resolved by the same sweep that closes digest windows,
rather than being retried by the provider or dropped. A receipt still unresolved after 24 hours is
terminal and visible.

---

## What the wider practice says

The owner's standing rule (2026-08-22) — research best practice and others' experience before
deciding, and cite it — applied to the three genuine architectural choices here.

**Preference shape.** The practice converges on exactly three levels: **category, channel, cadence**
("a practical approach uses three levels: category … channel … and cadence (real-time, daily digest,
off)"), and on reading the preference at **batch-open** time so the window length is the category's
rather than a global default ([SuprSend][1], [Courier][2]). That is D51.8, and it is why the cadence
belongs on the preference row rather than in a second digest table. The same sources make the
product argument for D51.1's narrowness: "if users trust they can turn off one type without losing
everything, they'll leave more on" — which is the owner's reasoning arrived at independently.

**Where the practice disagrees with this repo:** it groups digests by the _context_ a user cares
about (Slack groups by channel, not globally). This milestone groups by **(recipient × channel ×
group)** and not by the underlying record, because the notification engine has no concept of a
thread — an event's context is a free-form render context. Grouping by record would need a
subject key on every event definition, which is a larger change than #346 and belongs to a later
milestone. Recorded as IDEA-51.4 rather than smuggled in.

**Click tracking.** The mechanism is universal — the link is swapped for a tracking URL that records
and then redirects ([Braze][3], [AWS SES][4]) — and so is the failure: the redirector is an open
redirect unless the destination comes from storage rather than from the request. SES's own guidance
adds that the tracking host should be a **dedicated subdomain**, which this codebase cannot honour
(one host, no per-feature DNS) and which is therefore recorded as a deliverability limitation in
T51.4c rather than pretended away. The consent question is not optional in the EU
([securemailmerge][5]) — which is D51.3's obligation 3, and why exclusion is a tested behaviour and
not a setting nobody reads.

**Webhook receipts.** The check-then-insert race is the canonical webhook bug: "two duplicate
requests arriving simultaneously might both pass the existence check before either inserts", fixed
by a **unique constraint on the provider's event id** and treating the violation as a duplicate
([Svix][6], [Hookdeck][7]). The out-of-order callback is the same literature's second lesson —
"verify the signature, deduplicate on the event ID, persist the raw event to a durable queue, and
return 200 or 202 immediately" — and the status-tracking refinement ("store a status … and let
retries re-attempt events stuck in processing past a deadline") is exactly D51.9's unresolved
receipt. This repo already has the shape: `WebhookEvent` is a bare `(id, type, createdAt)` table
whose primary key is the provider's own event id, and the three `src/routes/webhooks/*.routes.ts`
files already parse the raw body so a signature is verified before the payload is trusted.

[1]: https://www.suprsend.com/post/notification-batching-and-digest
[2]: https://www.courier.com/guides/how-to-build-a-notification-center/chapter-3-best-practices-for-notification-centers
[3]: https://www.braze.com/docs/user_guide/channels/email/email_setup/open_pixel_and_click_tracking
[4]: https://docs.aws.amazon.com/ses/latest/dg/configure-custom-open-click-domains.html
[5]: https://www.securemailmerge.com/knowledge/email-open-click-tracking-consent-rules-europe/
[6]: https://www.svix.com/resources/webhook-university/reliability/idempotency-and-deduplication/
[7]: https://hookdeck.com/webhooks/guides/implement-webhook-idempotency

## What the Quark precedent shows

Nothing usable. The reference codebase's notification layer is a mail-only sender with no
per-recipient preference beyond a newsletter flag, no delivery callback, and no digest — the
grievance list (`user-vision-quark-grievances`) names exactly this as one of the eight faults. The
precedent that _is_ load-bearing is internal: M41's channel-kind registry, M34's preference registry
shape (a declaration validated at module load, refusing three specific mistakes), and M43's
"one clock, several job names".

---

## Registry positions — verified, not assumed

| what                 | position                                                                             |
| -------------------- | ------------------------------------------------------------------------------------ |
| bundle ids           | **T30.135** (done), **T30.136** planned; **137–139** → `SKIPPED_BY_BLOCK_ALLOCATION` |
| migration timestamps | `20260902400000`, `20260902400010`, `20260902400020` (within block)                  |
| pinned count         | `registry.test.ts:135` `notificationEvents` **101 → 103** (#228, #317)               |
| pinned-ish assertion | `preference-registry.test.ts:62` silenceable `< length/4` — see T51.1c               |

**The block was corrected before this milestone wrote a line of it.** The shared contract's original
allocation gave M49 `T30.120–124` and M50 `T30.125–129`, and both were already spent — `120`/`121`
are M48's live bundles, `122–124` are permanently skipped, `125` is M43's tail. M49 and this lane
found it independently while breaking down; the coordinator fixed it on `main` in `06f03ae3`, which
also retired M43's stale `126–129` reservation to the permanent list. **M51 moved from `130–134` to
`135–139`**, and M50 took `130–134`. Nothing further is owed here; the entry stays because a reader
comparing this document to the original contract will otherwise think the block was chosen wrongly.

**Rate-limit tiers cost this milestone one declaration, not one per endpoint.** M49's D49.4 derives
`public-unauthenticated`, `authenticated-read`, `authenticated-write` and `webhook` from an
operation's existing `auth` and its method. Only **`metered`** cannot be derived, so every endpoint
added here answers one question — _does this spend money or a provider quota?_ — and only the test
send (T51.3b) says yes. The tracking endpoints (T51.4c) are public and unauthenticated, which
derives on its own, and the receipt webhook (T51.4b) derives as `webhook`.

---

## Task dependency order

```
T51.1a  group vocabulary + declaration          (#344)
  └── T51.1b  grouped admin event surface       (#344 AC3)
  └── T51.1c  mandatory + marketing, one source (#344 AC4, #341 AC3/AC6)  ← D51.5
        └── T51.2a  preference model + migration      (#341)
              ├── T51.2b  preference endpoints        (#341)  T30.135
              └── T51.2c  the send path honours it    (#341)
                    ├── T51.5a  digest declaration + accumulation   (#346)
                    │     └── T51.5b  window close under a lock     (#346)
                    ├── T51.7a  remark mentions                     (#228)
                    └── T51.8a  claim SLA + ageing sweep            (#317)
T51.3a  template preview                        (#343)   ← independent of the chain
  └── T51.3b  test send                         (#343)
T51.4a  receipts: terminal states + support matrix (#342)
  └── T51.4b  the receipt webhook               (#342)   ← independent of the chain
        └── T51.4c  open + click tracking       (#342)  T30.136
              └── T51.9a  provider cost report  (#349)
T51.6a  localised sender identity               (#350)   ← independent
```

## Effort roll-up

| Task   | Effort | Task   | Effort |
| ------ | ------ | ------ | ------ |
| T51.1a | M      | T51.4b | M      |
| T51.1b | S      | T51.4c | L      |
| T51.1c | M      | T51.5a | M      |
| T51.2a | M      | T51.5b | M      |
| T51.2b | M      | T51.6a | M      |
| T51.2c | M      | T51.7a | M      |
| T51.3a | M      | T51.8a | M      |
| T51.3b | S      | T51.9a | M      |
| T51.4a | M      |        |        |

**1 L + 13 M + 3 S**, seventeen tasks over nine issues.

---

### T51.1a — The group vocabulary, and every event declaring one `effort:M` · deps: none

**Goal / why:** a preference per individual event does not scale past 101 events. The group is the
unit #341 addresses and #346 reads, so it is built first and everything else stands on it.

**Personas:** 🔒 Security · 🌍 i18n · 📊 Product · 🧪 QA

**Current state:** `src/services/notifications/events/define.ts` validates a definition at module
load and throws on a mistake (key pattern, empty audience, unknown channel kind, missing
`transactional`). It has no notion of a group. The 101 definitions live in seventeen `*.events.ts`
files aggregated by `events/registry.ts`, whose `buildRegistry` re-runs `defineNotificationEvent`
over every definition — so a guard added in `define.ts` is enforced twice and cannot be bypassed by
a definition that skipped the helper.

**Target state:** a closed group vocabulary in its own file; `group` is a required field on every
definition; a definition without one **throws at module load** naming the event.

**Affected files (likely):** `src/services/notifications/events/groups.ts` (new),
`events/define.ts`, all seventeen `events/*.events.ts`, `events/registry.test.ts`,
`src/i18n/messages/{en,fa}/notification-preferences.ts` (new domain file per the registry protocol),
`src/i18n/messages/{en,fa}/index.ts`.

**Sub-tasks:**

- [ ] `groups.ts`: `NOTIFICATION_GROUPS` as a `const` object keyed by group key, each carrying a doc
      comment saying what belongs in it, `mandatory: boolean`, `marketing: boolean`,
      `digestible: false | { windowMinutes }`, `labelKey`, `descriptionKey`.
- [ ] `defineNotificationEvent` requires `group` and refuses one the vocabulary does not declare.
- [ ] Assign a group to all 101 events, working file by file.
- [ ] Message keys for every group's label and one-line description, both locales, single-brace.

**Acceptance Criteria (AC):**

1. **Given** the event registry, **then** every one of the 101 events declares exactly one group,
   and a definition with none **throws at module load** with a message naming the event key.
   _(#344 AC1, AC5)_
2. **Given** a definition naming a group the vocabulary does not declare, **then** it throws naming
   both the event and the unknown group — a group is a deliberate edit, never a free string.
   _(#344 AC2)_
3. **Given** `groups.ts`, **then** each group carries a doc comment saying what belongs in it, and
   the set is closed — `NOTIFICATION_GROUPS` is `as const` and the group type is derived from it, so
   a new group is a compile-visible edit.
4. **Given** a group, **then** it declares `mandatory` and `marketing`, so the classification lives
   with the group and cannot drift per event. _(#344 AC4)_
5. **Given** both catalogues, **then** every group has a label and a description in each, and
   `message-catalog.test.ts` passes including its `{param}` dialect guard. _(#344 AC6)_
6. **Given** this task alone, **then** no event's send behaviour changes: the notification
   integration tests are untouched and green, and `notifications-sync.test.ts` still mirrors
   `notificationEvents.length` rows. _(#344 AC7)_
7. **Given** a group whose declared `mandatory` is `true`, **then** every event in it is a member of
   D51.1's closed set — asserted, so the group flag cannot widen the mandatory boundary by adding an
   event to a mandatory group. _(the guard that makes D51.1 durable)_

**Definition of Done (DoD):**

- [ ] All ACs verified; **AC 1 and AC 2 by sabotage** — add an event with no group and one with a
      bogus group, watch each throw naming the event, restore with `git checkout --` from a
      committed tree, `sha256sum -c`.
- [ ] The group set was agreed **before** the events were assigned; the vocabulary is a recipient's
      mental model, not a description of the code's file layout.
- [ ] The `{{param}}` dialect is not used in any i18n message added (it is what made `main` red on
      2026-09-02); template `defaults` keep their `{{var}}` form, which is a different interpolator.
- [ ] Style matches `define.ts`'s neighbours — the throw messages say what the developer did and
      why it is refused, in that file's voice.
- [ ] No AI trace.

**Test notes:** unit, in `events/registry.test.ts` and a new `groups.test.ts`. AC 1 and AC 5 are the
structural pair; AC 7 needs D51.1's set as data so both tests read one list.

**Risks / edge cases:** seventeen files edited at once is the largest single diff in the milestone —
it must be mechanical and reviewable. The pinned `toHaveLength(101)` is **not** changed by this task
(no events added yet).

---

### T51.1b — The admin event surface returns groups `effort:S` · deps: T51.1a

**Goal / why:** a flat list of 101 rows is the screen this milestone exists to replace.

**Personas:** 🌐 API · 🌍 i18n · 🎨 Admin experience

**Current state:** `src/services/notifications/event-admin.service.ts` lists events flat and paginated
(`f7c2d40f` had to walk the pages to test it); the route is
`src/routes/admin/notification-events.routes.ts`.

**Target state:** events are returned grouped, each group carrying its localised label and
description; the ungrouped flat list is removed.

**Affected files (likely):** `event-admin.service.ts`, `src/controllers/notifications/admin-notification-event.controller.ts`,
`src/models/notifications/notification.schemas.ts`, `src/routes/admin/notification-events.routes.ts`.

**Acceptance Criteria (AC):**

1. **Given** the admin event screen, **then** events are returned grouped, each group with its
   localised label and description in the caller's negotiated locale. _(#344 AC3)_
2. **Given** the response, **then** the flat ungrouped list is gone — no endpoint returns 101 rows
   with no grouping, asserted by the schema refusing the old shape.
3. **Given** a locale with no translation for a group, **then** the fallback locale's label is used
   and the response still succeeds — a missing translation is never a failed read.
4. **Given** the grouped response, **then** it obeys the response contract and the pagination rules
   of #531: the groups are the page unit, not the events, and the meta says so.
5. **Given** an operator without the notification-management capability, **then** the read is refused
   at the route gate exactly as it is today.

**DoD:** all ACs by endpoint tests under `test/endpoint/admin/`; `gen:inventory:check` green (the
route's shape changed, not its path); both catalogues carry every group label; no AI trace.

**Test notes:** the locale-fallback case (AC 3) is the one that silently regresses.

**Risks / edge cases:** an admin panel reads this shape. The change is breaking by construction and
is the point of #344 AC3 — it is called out in the MR description rather than softened.

---

### T51.1c — Mandatory and marketing, from one source `effort:M` · deps: T51.1a

**Goal / why:** D51.5. Two lists answering "what may a person never switch off" disagree the first
time either is used, and this codebase already refuses that pattern elsewhere.

**Personas:** 🔒 Security · 📊 Product · 🧪 QA

**Current state:** `src/services/account/preferences/silenceable.ts` holds `NEVER_SILENCED`, an
eleven-entry prefix map, plus the admin-audience rule. `preferences/registry.ts` calls
`protectionFor()` at module load and refuses any preference naming a protected event.
`test/unit/preference-registry.test.ts:62` asserts the silenceable count is
`< notificationEvents.length / 4`.

**Target state:** `NEVER_SILENCED` is derived from the groups' `mandatory` flag. `silenceable.ts`
keeps its function signature, its admin-audience rule and its quoted reasons; what changes is where
the answer comes from.

**Affected files (likely):** `src/services/account/preferences/silenceable.ts`,
`src/services/notifications/events/groups.ts`, `src/services/notifications/consent.ts` (marketing
classification helper), `test/unit/preference-registry.test.ts`.

**Acceptance Criteria (AC):**

1. **Given** D51.1's closed set, **then** it is declared **once**, in `groups.ts`, as the groups
   flagged `mandatory`, with a doc comment on each justifying the member. _(#341 AC3, #344 AC4)_
2. **Given** `protectionFor(eventKey)`, **then** it returns a reason **only** for an event in a
   mandatory group or an admin-audience event, and `null` for everything else — asserted over the
   whole registry, not over an example.
3. 🔒 **Given** an attempt to widen the mandatory set by flagging another group `mandatory`, **then**
   T51.1a AC 7's test fails naming the group — the boundary cannot drift a milestone at a time.
4. **Given** the admin-audience rule, **then** it is **kept and unchanged**: an ops event goes to a
   recipient list an organisation names (#153), which is a different layer from a personal
   preference and is not what D51.1 is about. The reason string says so.
5. **Given** an event whose definition carries `transactional: false`, **then** the marketing
   classification agrees with its group's `marketing` flag, and a disagreement fails a test naming
   the event — one fact, two declarations, reconciled rather than trusted. _(#341 AC6, #344 AC4)_
6. **Given** the M34 preferences that survive (`notifications.order_updates`,
   `notifications.community_replies`), **then** they still build, still silence the same events, and
   `preference-registry.test.ts` is green with its `< length/4` assertion **re-derived rather than
   re-pinned** — see the risk below.
7. 🔒 **Given** the events D51.5 makes newly suppressible — the rest of `case.`, the rest of
   `organization.` (**not** `organization.invitation`), `form.submission_ack`, the newsletter's own
   sends (**not** its double opt-in confirmation) and the order lifecycle — **then** each one's new
   status is asserted explicitly in a test naming it, so the consequence of D51.5 is visible in the
   suite rather than implied by an absence.
8. 🔒 **Given** D51.10's three, **then** each is asserted **mandatory** by the same test, beside the
   seven — the narrowings (`organization.invitation` but not `organization.`, the confirmation but
   not the newsletter) are exactly what a prefix map could not express and are what would regress
   first.

**DoD:**

- [ ] All ACs verified; **AC 3 by sabotage** (flag a non-D51.1 group `mandatory`, watch the named
      failure, restore).
- [ ] AC 5's reconciliation test reads both declarations and names the event on a mismatch.
- [ ] The change to `NEVER_SILENCED` is called out in the MR description as a **behaviour change**,
      with D51.5's escape hatch quoted.
- [ ] No AI trace.

**Test notes:** AC 2 and AC 7 are registry-wide sweeps, not examples. AC 6 is where a pinned count
hides: `< notificationEvents.length / 4` is a proportion, and widening what is silenceable pushes
the numerator up. If it fails, the fix is to state the real proportion with the reason — **not** to
raise the divisor quietly. Reported to the coordinator either way.

**Risks / edge cases:** this is the milestone's one behaviour change to existing sends. If the
coordinator rules the other way (D51.5's escape hatch), this task becomes a reconciliation test only
and T51.2c's resolver keeps `NEVER_SILENCED` in front of the group check.

---

### T51.2a — The preference model and its migration `effort:M` · deps: T51.1c

**Goal / why:** a queryable (person × group × channel × cadence) matrix the send path can read.

**Personas:** 🔒 Security · 🗄️ Data · 🧪 QA

**Current state:** no model, no endpoint, no read in the send path. `User.preferences` is a JSON bag
(D51.7).

**Target state:** `NotificationPreference` — `userId`, `groupKey`, `channelKind`, `enabled`,
`cadence` — unique on `(userId, groupKey, channelKind)`, plus a `trackingOptOut` column on `User`
for D51.3's obligation 3.

**Affected files (likely):** `prisma/schema.prisma` (appended block, milestone named in the comment),
`prisma/migrations/20260902400000_m51_notification_preferences/`,
`src/repositories/notifications/notification-preference.repository.ts` (new),
`src/services/privacy/personal-data.ts`, `src/services/authz/scoped-tables.ts`,
`src/services/retention/policy.ts`, `test/integration/organization-leakage-matrix.test.ts`.

**Acceptance Criteria (AC):**

1. **Given** a user with no rows, **then** every group reads as its declared default and **no row is
   required** — the absence of a preference is not the absence of a notification. _(#341 AC4)_
2. **Given** a row, **then** `(userId, groupKey, channelKind)` is unique, and a second write for the
   same triple updates rather than inserting.
3. **Given** a group key or channel kind the registries do not know, **then** the write is refused —
   the column is open, the vocabulary is not.
4. 🔒 **Given** the model, **then** it is classified in `personal-data.ts` as `holds: "personal"`,
   `link: { by: "column", via: "userId" }`, `export: "full"`, `erase: "delete"` — a person's own
   choices are theirs, and a detached preference row would be a choice belonging to nobody.
   _(#341 AC9)_
5. 🔒 **Given** the model, **then** it is declared in `scoped-tables.ts` and given a
   `retention/policy.ts` entry; a preference is `retained()` while the account exists, because it is
   the person's own standing instruction and not an event log.
6. 🔒 **Given** `scopingColumns()`, **then** a **row factory** exists in
   `organization-leakage-matrix.test.ts` if and only if the model carries its own organisation
   column — and if it does not, that is stated, since the matrix passing is not coverage of a model
   scoped through a parent.
7. **Given** the generated migration SQL, **then** it is **read before committing** and creates only
   this milestone's objects — no table another lane is creating is referenced (registry protocol,
   dangerous case 1).
8. **Given** a group added in a later milestone, **then** it appears in the surface with its declared
   default and **no migration is needed** — the row is per (person, group), never per event.
   _(#341 AC8)_
9. ~~**Given** `User.trackingOptOut`…~~ **Moved to T51.4c.** The column belongs to the milestone's
   tracking half and its default is a privacy decision that should be taken beside the pixel it
   governs, not two tasks earlier in a migration about something else. T51.4c adds it.

**DoD:**

- [ ] All ACs verified; the **model-level gate block** run per model
      (`scoped-tables`, `personal-data`, `retention-policy`, `entry-copy`, `layout-copy`,
      `field-copy`, `history-registry`, `conformance-rules`, `endpoint-bundles`,
      `policy-enforcement-meta`) — ten files, ~11 s, before anything else.
- [ ] `history/registry.ts` considered and the opt-in decision recorded (D42.8): a preference is the
      person's own and its history is not an operator audit trail — **out**, stated in the model's
      doc comment.
- [ ] Migration timestamp inside the M51 block; generated SQL read.
- [ ] No AI trace.

**Test notes:** the four-registry sweep is the part that catches lanes. Run it the moment the model
exists, not at the end.

**Risks / edge cases:** `prisma format` over the whole schema turns a 30-line diff into an
800-line one that cannot be merged. Append only; never reformat.

---

### T51.2b — The preference endpoints `effort:M` · deps: T51.2a

**Goal / why:** a recipient cannot choose what reaches them without a surface to choose it on.

**Personas:** 🌐 API · 🔒 Security · 🌍 i18n

**Current state:** `/me/preferences` serves the M34 flat bag
(`test/endpoint/account/preferences.test.ts`).

**Target state:** `GET`/`PATCH /me/notification-preferences` — the group×channel matrix, self-
describing, in the caller's locale. Bundle **T30.135**.

**Affected files (likely):** `src/routes/account/me-notification-preferences.routes.ts` (new),
a controller and a service beside their neighbours, `scripts/endpoint-inventory/bundle-map.ts`,
`test/unit/endpoint-bundles.test.ts`, `docs/endpoints/INVENTORY.md` (generated).

**Acceptance Criteria (AC):**

1. **Given** a signed-in user, **when** they read their preferences, **then** they receive **every**
   group with its available channels and their current setting, in their locale. _(#341 AC1)_
2. 🔒 **Given** an attempt to switch off a **mandatory** group, **then** the API **refuses with a
   specific error** naming the group — never accepts and ignores. _(#341 AC3)_
3. 🔒 **Given** a group `consent.ts` classifies as marketing, **then** it reads as **off** for a
   person who has never answered, and turning it on is an explicit write. _(#341 AC6, D51.2)_
4. **Given** an unknown group key, an unknown channel kind or a wrong-typed value, **then** the
   refusal **names the offending key**, in the shape `updatePreferences` already uses — a 422 saying
   "invalid" leaves the client guessing.
5. 🔒 **Given** a guest, **then** both endpoints are 401 — the preference system does not apply to a
   recipient with no account. _(#341 AC7)_
6. 🔒 **Given** a caller, **then** there is **no route parameter naming a person**: every read and
   write is scoped by the authenticated user in the query, following the `/me/notifications`
   precedent.
7. **Given** a channel kind an event's group never routes to, **then** it is absent from that
   group's channel list rather than present-and-inert.
8. **Given** the endpoints, **then** they are declared in the inventory and belong to bundle
   **T30.135**; `gen:inventory:check` and `gen:bundles:check` are green. _(#341 AC10)_
9. **Given** the response, **then** it obeys the response contract: the error envelope, a stable
   error code, and nothing user-facing hardcoded.

**DoD:** all ACs by endpoint tests; **AC 2 by sabotage** (remove the mandatory check, watch the
refusal test fail, restore); bundle appended as **phase 3** and never inserted; both catalogues
carry the new messages; no AI trace.

**Test notes:** AC 3 is the one that quietly regresses into opt-out. Assert the **stored** state as
well as the read: a marketing group must not be written as `enabled: true` by a PATCH that did not
name it.

---

### T51.2c — The send path honours the preference `effort:M` · deps: T51.2b

**Goal / why:** a preference nothing reads is a switch wired to nothing.

**Personas:** 🔒 Security · 📊 Product · 🧪 QA

**Current state:** `resolveGroupRecipients` in `notify.ts` calls `eventSilencedFor(eventKey,
profile.preferences, group.kind)` and writes a `SKIPPED` delivery with the reason. That is the
insertion point and it already does the right thing with the outcome.

**Target state:** one resolver — mandatory check, then the group×channel row, then the M34 bag
(D51.7) — returning a decision and a reason.

**Affected files (likely):** `src/services/account/preferences.service.ts`,
`src/services/notifications/notify.ts`, `notification-preference.repository.ts`.

**Acceptance Criteria (AC):**

1. **Given** a user who turns off SMS for one group, **when** an event in that group fires for them,
   **then** **no SMS is queued**, the other channels still deliver, and the suppression is a
   recorded `SKIPPED` delivery with its reason — visible as a decision, not as an absent row.
   _(#341 AC2, AC5)_
2. **Given** every channel of a non-mandatory group off, **then** nothing is sent and every kind
   records its own skip, so "why did this person not get it" is answerable per channel.
3. 🔒 **Given** a mandatory event and a stored row that would suppress it, **then** it **still
   sends** — the resolver checks mandatory first, so a row written before a group became mandatory
   cannot suppress it. _(#341 AC3)_
4. **Given** a person who answered under M34 (`notifications.order_updates = false`), **then** that
   answer is still honoured after this milestone. _(D51.7 — no silent migration of a person's
   choice)_
5. **Given** a guest recipient with no account, **then** the preference system does not apply and the
   existing guest path is unchanged. _(#341 AC7)_
6. **Given** the resolver, **then** it is **one function** called from one place in `notify.ts`; a
   second call site would be the second answer this design exists to prevent.
7. 🔒 **Given** a recipient with no preference rows at all, **then** the send is unchanged from
   today — asserted against the existing notification integration tests, which must stay green
   without modification.

**DoD:**

- [ ] All ACs verified; **AC 1 and AC 3 by sabotage** — remove the preference read, watch AC 1 fail;
      move the mandatory check after the row read, watch AC 3 fail. Restore each with
      `git checkout --` **from a committed tree**, `sha256sum` before and `sha256sum -c` after.
- [ ] 🔒 **AC 1's assertion is over the SKIPPED row and the queue mock's calls, never over a global
      `notificationDeliveries` count** — the four database triggers are not on this table, but the
      send path itself writes several delivery rows per notify and a global count cannot see which
      one is missing.
- [ ] No AI trace.

**Test notes:** integration, against a real database. A break that does **not** fail the test is a
finding: check that the event under test actually routes to more than one kind, or AC 1's "the other
channels still deliver" half is vacuous.

---

### T51.3a — Template preview `effort:M` · deps: none

**Goal / why:** templates are currently tested in production, on customers.

**Personas:** 🔒 Security · 🎨 Admin experience · 🌍 i18n

**Current state:** `template-admin.service.ts` has a `verify` action checking placeholders resolve.
`render/for-contract.ts` renders a template against a context for a contract; the routes are
`src/routes/admin/notification-templates.routes.ts` (four handlers), inside the existing bundle that
already lists that route file — **no new bundle**.

**Target state:** `POST …/preview` — render against sample context derived from the event's declared
`variables`, return subject and body, **send nothing**.

**Acceptance Criteria (AC):**

1. **Given** a template and a channel, **when** an operator previews it, **then** the rendered
   subject and body are returned for the requested locale, using sample context **derived from the
   event's declared `variables`** rather than hand-written fixtures — so a new event gets a preview
   for free. _(#343 AC1)_
2. **Given** an unresolved placeholder, **then** the preview surfaces it as a **named warning**, not
   an empty string. _(#343 AC2)_
3. 🔒 **Given** a preview request, **then** **nothing is sent, nothing is queued and nothing is
   billed** — asserted by the provider mock receiving no call **and** by there being no
   `NotificationAttempt` row for this template and this operator. Not `db-snapshot.ts` (not on
   `main`) and not a global count either: the specific rows the preview would have written are the
   only ones whose absence proves anything. _(#343 AC3)_
4. **Given** a template that has never been saved, **then** preview works against the **unsaved
   draft** in the request body — previewing before saving is the point. _(#343 AC7)_
5. 🔒 **Given** the draft body from the request, **then** it is sanitised on the same path a saved
   template is (`render/sanitize.ts`) — a preview that renders unsanitised operator input is a
   stored-XSS surface with an extra step.
6. 🔒 **Given** a caller without the template-editing capability, **then** it is refused at the route
   gate. _(#343 AC8)_
7. **Given** a locale with no template row, **then** the preview follows the same
   `resolveTemplateForSend` fallback chain the send path uses — one chain, not a second one that can
   diverge.

**DoD:** all ACs; **AC 3 by an integration test** and by sabotage (make the preview call the
provider, watch it fail); the endpoint added to the inventory, `gen:inventory:check` green; no
AI trace.

**Risks / edge cases:** AC 7's chain is implemented once in `notify.ts` and must be **reused**, not
copied. Two copies of it diverge and the symptom is a message in the wrong language, which nobody
reports as a bug.

---

### T51.3b — Test send `effort:S` · deps: T51.3a

**Goal / why:** the other half — one real message, to the operator, on that channel.

**Personas:** 🔒 Security

**Current state:** there is a channel-level connection test; there is no template-level test send.

**Target state:** `POST …/test-send` — one real message to the requesting operator's **own verified**
address or device on that channel.

**Acceptance Criteria (AC):**

1. 🔒 **Given** a test send, **then** the **only** permitted destination is the requesting operator's
   own verified address or device on that channel. A caller-supplied destination is **refused
   outright** — this endpoint must never become a way to send arbitrary messages to arbitrary people.
   _(#343 AC4)_
2. 🔒 **Given** the request schema, **then** there is **no destination field at all**: the address is
   read server-side from the acting operator, following the `AnonymousRecipient` doc comment's rule
   that "an endpoint that mails an address somebody posted is a spam relay".
3. 🔒 **Given** an operator whose address on that channel is **not verified**, **then** the send is
   refused with a specific error rather than sent to an unverified address.
4. **Given** a test send, **then** it is rate-limited per operator, **counted against the usage
   ledger like any other message**, and recorded as a test send so it does not pollute delivery
   analytics. _(#343 AC5)_
5. **Given** a metered channel with the kill switch engaged, **then** it is refused with the **same**
   error an ordinary send gets — `isChannelKillSwitchOn()`, not a second check. _(#343 AC6)_
6. 🔒 **Given** no template-editing capability, **then** refused at the route gate. _(#343 AC8)_

**DoD:**

- [ ] All ACs; **AC 1 by sabotage that supplies a foreign destination and watches the refusal** —
      the specific sabotage the lane brief asks for, recorded in the commit and the running report.
- [ ] AC 4's ledger assertion is over the attempt row's `costMinor`/`units`, not over a count.
- [ ] No AI trace.

**Risks / edge cases:** AC 2 is stronger than AC 1 and is the one worth building: an endpoint with no
destination field cannot be tricked into accepting one.

---

### T51.4a — Delivery receipts: terminal states and the support matrix `effort:M` · deps: none

**Goal / why:** "sent" means "the provider accepted it". Channel health currently reads acceptance
and calls it delivery.

**Personas:** 🗄️ Data · 📊 Product · 🧪 QA

**Current state:** `NotificationAttempt.outcome` is `OK` / `FAILED` / `REFUSED`, written at send.
`NotificationChannelHealth` counts successes and failures from those. Providers report delivery
asynchronously over a webhook and **nothing receives it**.

**Target state:** an attempt carries a delivery state and the time the provider reported it; each
provider **declares** whether it reports receipts at all.

**Affected files (likely):** `prisma/schema.prisma` (+ migration `20260902400010_…`),
`src/services/notifications/providers/types.ts`, the four provider modules,
`src/services/notifications/channel-health.service.ts`, `src/services/retention/policy.ts`.

**Acceptance Criteria (AC):**

1. **Given** a provider delivery callback for a known attempt, **then** the attempt records
   `DELIVERED` — or the provider's failure with **its own reason code** — and the time the provider
   reported. _(#342 AC1)_
2. **Given** a provider that reports **no** delivery status, **then** its attempts stay in their
   current terminal state and nothing regresses. Support is **declared per provider** on the
   provider definition, never inferred. _(#342 AC6)_
3. **Given** the support matrix, **then** "no receipt expected" is distinguishable from "not
   delivered" in the data and in the operator surface — the distinction is the whole point.
4. **Given** delivery data, **then** channel health uses it, and a channel whose sends are **accepted
   but never delivered** is visibly unhealthy. _(#342 AC7)_
5. **Given** a channel whose provider reports no receipts, **then** its health is computed from
   acceptance exactly as today — the new signal never makes a supported-nothing channel look sick.
6. 🔒 **Given** the provider's raw reason string, **then** it is **redacted** before storage on the
   same rule `NotificationAttempt.error` already states: a vendor error string can carry a
   credential back.

**DoD:** all ACs; **AC 4 by sabotage** (a channel with 100 accepted and 0 delivered must read
unhealthy — break the health read, watch it fail); the support matrix documented in the provider
module doc comments _and_ asserted by a test over the registry so a new provider must answer; no
AI trace.

---

### T51.4b — The receipt webhook `effort:M` · deps: T51.4a

**Goal / why:** the callback has to land somewhere that cannot be turned into an oracle or a replay.

**Personas:** 🔒 Security · 🧪 QA

**Current state:** `src/routes/webhooks/{stripe,carrier,payment}.routes.ts` all keep the **raw body**
so a signature is verified before the payload is trusted, answer `202`, and distinguish 401/404/503.
`WebhookEvent` is `(id, type, createdAt)` keyed by the provider's own event id. That is the pattern.

**Target state:** `POST /webhooks/notifications/:providerKey`, following it exactly, plus D51.9's
unresolved-receipt parking.

**Affected files (likely):** `src/routes/webhooks/notification.routes.ts` (new),
a controller beside its neighbours, `prisma/schema.prisma` (+ migration `20260902400020_…` for the
receipt table), `scripts/endpoint-inventory/bundle-map.ts` (**append the route file to the existing
"Signed machine webhooks" bundle** — a new bundle for one webhook would give two bundles a claim on
one area).

**Acceptance Criteria (AC):**

1. 🔒 **Given** a callback whose signature does not verify, **then** it is refused with **no state
   change** and no information about whether the referenced attempt exists, and **HMAC verification
   happens before the payload is parsed**. _(#342 AC2)_
2. 🔒 **Given** a callback for an attempt id that does not exist, **then** the response is
   **byte-identical** — status, headers and body — to one for an attempt that does. Asserted by
   comparing the two responses, not by reading both and judging them similar. _(#342 AC3)_
3. **Given** a callback that arrives **twice**, **then** the attempt is not double-counted; the
   handler is idempotent on the **provider's own event id**, enforced by a **unique constraint** and
   a caught violation — never by check-then-insert, which is the canonical webhook race. _(#342 AC4)_
4. 🔒 **Given** a callback that arrives **before the send transaction commits**, **then** it is
   **parked as an unresolved receipt and re-resolved later**, never lost. A test covers exactly that
   race. _(#342 AC5, D51.9)_
5. **Given** an unresolved receipt whose attempt appears within 24 hours, **then** the sweep applies
   it and the attempt reaches the same state it would have reached had the callback arrived after
   the commit — asserted by comparing against the in-order case.
6. **Given** an unresolved receipt older than 24 hours, **then** it is terminal and visible, not
   retried forever.
7. 🔒 **Given** an unknown provider key, **then** 404; **given** a configured provider with no
   webhook secret, **then** 503 — the two distinguishable, neither leaking whether the payload was
   well-formed (the existing bundle's extra AC, inherited).
8. **Given** the handler, **then** it makes **no Admin API call** from inside it and does its work
   after answering, per the standing webhook rule.

**DoD:**

- [ ] All ACs; **ACs 1, 2 and 4 by integration tests**; AC 1 by sabotage (parse before verifying,
      watch the test fail); AC 2 by sabotage (return 404 for the unknown attempt, watch the
      byte-identity assertion fail).
- [ ] 🔒 AC 4's test races the **smallest unit that carries the property** — the receipt insert
      against the attempt insert — not two high-level calls under `Promise.all`, which serialise on
      the connection pool and look like concurrency while being none.
- [ ] The receipt table takes the four-registry checklist and the model-level gate block.
- [ ] No AI trace.

**Risks / edge cases:** AC 2's byte-identity is the one that decays. A later change adding a
`reason` to the 202 body for known attempts would reopen the oracle; the assertion is a comparison,
so it catches that.

---

### T51.4c — Open and click tracking `effort:L` · deps: T51.4b

**Goal / why:** D51.3. The owner chose this over the narrower option, knowing what it costs.

**Personas:** 🔒 Security · 🗄️ Data · 🌐 API · 📊 Product

**Current state:** nothing. Email bodies are rendered by `render/for-contract.ts` and sanitised by
`render/sanitize.ts`.

**Target state:** a `NotificationTrackingEvent` model; an open pixel and a click redirector on
public unauthenticated routes; link rewriting at render time; and a recipient who can be excluded.
Bundle **T30.136**.

**Affected files (likely):** `prisma/schema.prisma` (+ migration),
`src/services/notifications/tracking/` (new: token minting, link rewriting, the recorder),
`src/routes/public/notification-tracking.routes.ts` (new), `render/for-contract.ts`,
`src/services/notifications/consent.ts`, `src/services/privacy/personal-data.ts`,
`src/services/privacy/export-sections.ts`, `src/services/retention/policy.ts`,
`src/services/authz/scoped-tables.ts`, `scripts/endpoint-inventory/bundle-map.ts`.

**Acceptance Criteria (AC):**

1. **Given** an email delivery, **then** an open pixel is embedded and every link is rewritten to the
   click redirector, each carrying an opaque token bound to that delivery.
2. **Given** a request to the open pixel with a valid token, **then** a tracking event is recorded
   once per (delivery, kind) and a 1×1 image is returned.
3. 🔒 **Given** a request to the click redirector, **then** it resolves **only to the destination
   stored with the message**. A caller-supplied target — as a query parameter, a fragment, or an
   extra path segment — is **refused**, not followed. This has its own test. _(D51.3.4)_
4. 🔒 **Given** an **unknown** token on either endpoint, **then** the response is **byte-identical**
   to the response for a known one (the pixel returns the same image; the redirector redirects to
   the instance's own base URL). Never an oracle. _(D51.3.5)_
5. 🔒 **Given** a recipient excluded from tracking (`User.trackingOptOut`, or a recipient
   `consent.ts` says may not be tracked), **then** their message carries **no pixel and unrewritten
   links** — asserted over the rendered body, per channel. _(D51.3.3)_
6. 🔒 **Given** the tracking model, **then** it is classified in `personal-data.ts` as personal,
   appears in a person's **own data export**, and is **deleted on erasure** — an open is a record of
   a person's behaviour. _(D51.3.1)_
7. 🔒 **Given** the retention policy, **then** the tracking window is **shorter than
   `NotificationDelivery`'s 90 days** — **30 days, floor 1** — with the reason recorded: the
   aggregate has lasting value, the per-person event does not. _(D51.3.2)_
8. 🔒 **Given** the two endpoints, **then** they carry the **`public-unauthenticated` rate-limit
   tier** and are declared in bundle **T30.136**. _(D51.3.5)_
9. 🔒 **Given** a token, **then** it is signed and **not enumerable**, and it identifies a delivery
   rather than a person — the same discipline `consent.ts`'s unsubscribe token uses, compared in
   constant time.
10. **Given** a repeated open of the same message, **then** it is recorded idempotently rather than
    inflating the figure once per image load — the pixel is fetched by every proxy in the chain.
11. **Given** the deliverability limitation, **then** the doc comment records that the practice
    recommends a dedicated tracking subdomain and this instance has one host — a known limitation,
    not an oversight.

**DoD:**

- [ ] All ACs; **AC 3, AC 4 and AC 5 by sabotage** — accept a query target and watch the
      open-redirect test fail; return 404 for the unknown token and watch the byte-identity fail;
      drop the exclusion check and watch the "no pixel, unrewritten links" assertion fail.
- [ ] The model takes the **full** checklist: `personal-data.ts`, `scoped-tables.ts`,
      `retention/policy.ts`, and a **row factory** in `organization-leakage-matrix.test.ts` if
      `scopingColumns()` yields it.
- [ ] The export section is added so AC 6 is a real bundle entry, not a classification alone.
- [ ] Bundle **T30.136** appended as phase 3; `gen:inventory:check` and `gen:bundles:check` green.
- [ ] No AI trace.

**Test notes:** AC 5 is asserted over the **rendered body bytes**, per channel — an SMS carries no
pixel by construction, and asserting on email alone would leave the rule unproven where it matters.

**Risks / edge cases:** link rewriting runs inside the render path, which is shared with the digest
(T51.5b) and the preview (T51.3a). A preview must **not** rewrite links — it would mint tracking
tokens for a message nobody receives. Explicit AC on the preview side.

---

### T51.5a — Digest: the declaration and the accumulation `effort:M` · deps: T51.2c

**Goal / why:** twenty events for one recipient in an hour are twenty messages, which is the
difference between a useful channel and a muted one.

**Personas:** 📊 Product · 🌍 i18n · 🧪 QA

**Current state:** T41.5c coalesces **reminders** — the narrow case. The general case is unhandled.

**Target state:** a group declares `digestible: { windowMinutes }`; a preference row's `cadence`
(D51.8) overrides it per person per channel; pending items accumulate against an open window.

**Acceptance Criteria (AC):**

1. **Given** a group declared digestible, **when** several of its events fire for one recipient
   inside the window, **then** they accumulate against **one** open window per (recipient, channel,
   group), in the order they occurred. _(#346 AC1)_
2. 🔒 **Given** an event in a **mandatory** group, **then** it is **never** digested and delivers
   immediately — and the list it reads is D51.1's, the same closed set #341 uses, **not a second
   one**. _(#346 AC3)_
3. **Given** a recipient whose cadence for that (group, channel) is `realtime`, **then** they receive
   individual messages, honoured per channel. _(#346 AC5)_
4. **Given** a recipient whose cadence is `off`, **then** nothing accumulates and nothing is sent —
   the preference is checked before the window opens, not after it closes.
5. **Given** the window length, **then** it is the **group's** declared window unless the person's
   cadence names another — read at **batch-open** time, per the practice cited above.
6. **Given** an item accumulated, **then** each contained event keeps **its own delivery row**, so
   analytics does not lose the individual events inside the wrapper. _(#346 AC8)_

**DoD:** all ACs; **AC 2 by sabotage** (make a mandatory-group event digestible, watch it fail); the
pending-item model takes the four-registry checklist; no AI trace.

---

### T51.5b — The window closes, once `effort:M` · deps: T51.5a

**Goal / why:** a digest sent twice is worse than no digest, and "1 update" as a wrapper is the
reader-facing failure.

**Personas:** 🔒 Security · 🧪 QA · 🌍 i18n

**Current state:** `notificationReminderQueue` runs a repeatable `scan` and claims occurrences by an
**INSERT against a unique key**, because "checking first and inserting second leaves a window two
schedulers both pass through". That is the mechanism to reuse (D51.6): a **`digest-window` job
name**, no new queue.

**Acceptance Criteria (AC):**

1. **Given** a window that closes with **one** pending item, **then** it delivers as an **ordinary
   message, not as a digest of one** — the reader must never receive "1 update" as a wrapper.
   _(#346 AC2)_
2. **Given** a window that closes with several items, **then** **exactly one** message is delivered
   containing all of them, in the order they occurred. _(#346 AC1)_
3. 🔒 **Given** two workers closing the same window concurrently, **then** exactly one send happens
   — proven by a **genuinely concurrent** test, not a sequential loop, asserting over the delivery
   rows that window would write.

   The instrument is a **partial unique index**, not a lock: `ON (userId, groupKey, channelKind)
WHERE closedAt IS NULL`, on the `reservations_one_active_per_unit` precedent M50 pointed at. A
   lock is a convention that holds while everybody remembers it; a partial index is a constraint the
   database enforces against code nobody has written yet. The claim is then an INSERT that one racer
   loses, which is the same shape `claimOccurrence` already uses for reminders.

   `db-snapshot.ts` is **not** used: it is not on `main` (it lives on M42's branch), and writing a
   second copy would be the "second answer to one question" this project refuses. Asserting over the
   specific delivery rows is stronger anyway — a global `sum(xmin)` says something moved, and this
   says what.

4. **Given** a crash mid-send, **then** the window is not sent twice — the claim is the idempotency
   guarantee, as it is for a reminder occurrence.
5. **Given** an item whose underlying record was **deleted** before the window closed, **then** the
   digest **omits it gracefully** rather than failing the whole send, and the omission is recorded.
   _(#346 AC7)_
6. **Given** the digest message, **then** it renders from **both catalogues** in the recipient's
   locale with a **correct plural form** for the count, in the **single-brace `{param}` dialect**.
   _(#346 AC6)_
7. **Given** each contained event, **then** it is recorded as delivered against **its own attempt**.
   _(#346 AC8)_
8. **Given** the job, **then** it rides `notificationReminderQueue` under the job name
   `digest-window` — no second queue, no second clock, and `queue-mocks.ts` unchanged. _(D51.6)_

**DoD:**

- [ ] All ACs; **AC 3 with the concurrency test and the snapshot proving exactly one send**.
- [ ] 🔒 AC 3 races the **claim**, not two high-level `sendDigest()` calls — two whole operations
      under `Promise.all` serialise on the connection pool and pass for the wrong reason. If the
      sabotage (remove the lock) does **not** fail, that is a **finding**, not a pass: find the
      serialising thing before recording it verified.
- [ ] Both catalogues; `message-catalog.test.ts` green including the dialect guard.
- [ ] No AI trace.

**Risks / edge cases:** the plural form (AC 6) differs between `en` and `fa`; the catalogue has no
plural machinery, so the honest implementation is two message keys chosen by count, not a
`{count} updates` string that reads wrong at one.

---

### T51.6a — Localised sender identity per channel `effort:M` · deps: none

**Goal / why:** a shop sending in two languages sends from one identity, so half its recipients get
a sender name in a language they do not read.

**Personas:** 🌍 i18n · 🔒 Security · 🎨 Admin experience

**Current state:** `NotificationChannel.config` is JSON with secret fields secret-boxed **inside**
it; `channel-admin.service.ts` validates it at save. One identity per channel.

**Target state:** per-locale sender identity inside that same config; validated at **configuration**
time.

**Acceptance Criteria (AC):**

1. **Given** a channel with a per-locale identity, **when** a message is sent to a recipient in that
   locale, **then** that identity is used. _(#350 AC1)_
2. **Given** a locale with no configured identity, **then** the channel's default is used and the
   send **succeeds** — a missing override is never a failed send. _(#350 AC2)_
3. 🔒 **Given** an SMS sender id, **then** it is validated against the provider's constraints
   (length, alphanumeric rules) at **configuration** time, not at send time: a configuration that
   would fail every send is refused when it is **saved**. _(#350 AC3)_
4. **Given** an email from-name with a display name, **then** it is correctly encoded for non-Latin
   scripts, and a test asserts **the encoded header bytes** for a Persian display name specifically —
   not the rendered string. _(#350 AC4)_
5. 🔒 **Given** the configuration, **then** it is stored with the channel's existing mechanism and
   **a sender identity is not encrypted as a credential** — credentials continue through the
   secret-box, an identity does not. _(#350 AC5)_
6. **Given** a locale added later, **then** **no migration** is needed to add its identity.
   _(#350 AC6)_
7. **Given** the admin channel screen, **then** the identities are readable and editable under the
   **existing** channel-configuration capability. _(#350 AC7)_
8. **Given** the standing rule, **then** **no new env var** — this configuration is DB-stored and
   seeded.

**DoD:** all ACs; **AC 3 and AC 4 by tests**, AC 4 asserting encoded bytes; **AC 3 by sabotage**
(save an over-length SMS sender id, watch the refusal); no AI trace.

**Risks / edge cases:** AC 5 is easy to get backwards — the config blob already holds secrets, and
adding a non-secret beside them invites secret-boxing it "for consistency", which makes it
unreadable on the admin screen for no gain.

---

### T51.7a — Remark mentions `effort:M` · deps: T51.2c

**Goal / why:** #228 is a **disclosure feature wearing a convenience's clothes**. A mention notifies
someone about a record; if they cannot read that record, they must not be notified.

**Personas:** 🔒 Security · 📊 Product · 🌍 i18n

**Current state:** `src/services/remarks/remark.service.ts` already has the exact check this needs:
`assertTargetReadable(targetType, targetId, actor)` covers the four `REMARKABLE` types — `order`,
`entry`, `user`, `case` — each with its own capability and its own organisation-narrowed read, and
throws 404 rather than 403 so the surface is not a disclosure oracle.

**Target state:** an `@username` in a remark resolves to an operator and notifies them **through the
same authorisation check**, or tells the author it did not deliver.

**Affected files (likely):** `src/services/remarks/mentions.ts` (new — parsing and resolution in one
place), `remark.service.ts`, `src/services/notifications/events/ugc.events.ts` or a new
`remark.events.ts`, both catalogues.

**Acceptance Criteria (AC):**

1. **Given** a remark body containing `@username` for an existing operator, **when** it is saved,
   **then** that operator receives a notification carrying the record, the author and a reference to
   the remark. _(#228 AC1)_
2. 🔒 **Given** the mentioned operator **cannot read the record**, **then** they are **not
   notified**, and the author is told the mention did not deliver. Tested **per remark target type**
   — `order`, `entry`, `user`, `case` — since readability differs by target. _(#228 AC2)_
3. 🔒 **Given** the "did not deliver" message to the author, **then** it does not reveal **why** —
   an author learning that marco lacks `orders:manage` is a smaller leak than the record, but it is
   still one.
4. **Given** an `@` string matching no operator, **then** it is left as plain text and nothing is
   sent. _(#228 AC3)_
5. **Given** the same operator mentioned twice in one remark, **then** they are notified **once**.
   _(#228 AC4)_
6. **Given** an operator mentioning **themselves**, **then** nothing is sent. _(#228 AC5)_
7. **Given** a remark **edited** to add a mention, **then** the newly mentioned operator is notified
   and the previously mentioned one is **not notified again**. _(#228 AC6)_
8. **Given** the notification, **then** it is a **declared event** with a group (T51.1a), honours
   preferences (T51.2c), and renders from **both** catalogues. _(#228 AC7)_
9. 🔒 **Given** the notification body, **then** it carries **a reference and a short excerpt**, not
   the full remark — a notification travels to an inbox and possibly an email. _(#228 AC9)_
10. **Given** a record with many watchers, **then** mentions are the **only** trigger — this task
    adds no subscription mechanism. _(#228 AC8)_

**DoD:**

- [ ] All ACs; **AC 2 by an integration test per target type** — four tests, not one example.
- [ ] **AC 2 by sabotage**: resolve a mention without the readability check and watch each of the
      four fail.
- [ ] Mention parsing and resolution live in **one** file whose doc comment states that resolution
      is **authorisation-checked, not merely a lookup**.
- [ ] Pinned count `registry.test.ts` 101 → 102 reported.
- [ ] No AI trace.

**Risks / edge cases:** AC 7's "not notified again" needs the previous mention set, which the remark
row does not store. Deriving it from the pre-edit body inside the update transaction is the cheap
answer; storing a mention set is the expensive one and is not needed.

---

### T51.8a — Claim SLA thresholds and the ageing sweep `effort:M` · deps: T51.2c

**Goal / why:** M40's claim queue has an age filter and nothing watches it. A queue with a filter and
no alarm is a queue where old claims are visible to whoever thinks to filter for them.

**Personas:** 📊 Product · 🔒 Security · 🧪 QA

**Current state:** `ClaimState` carries `category` (`RAISED`/`PROCESSING`/`RESOLVED`/`REJECTED`/
`CANCELLED`), `isTerminal`, and behaviour flags. `Claim` carries `stateKey`, `raisedAt`,
`receivedAt`, `resolvedAt`, `deadlineAt`. Nothing sweeps.

**Target state:** per-state thresholds as **configuration**; a sweep on the existing clock raising an
**operator-audience** alert; ageing data recorded, not only alerted on.

**Acceptance Criteria (AC):**

1. **Given** a claim in a non-terminal state older than its configured threshold, **when** the sweep
   runs, **then** an alert names the claim, its age, its state and its customer. _(#317 AC1)_
2. **Given** the same claim on the **next** sweep, **then** it is **not re-alerted** until it crosses
   the next escalation threshold — asserted by a test that **runs the sweep twice**. _(#317 AC2)_
3. **Given** thresholds, **then** they are **per claim state** and stored as configuration, not
   hard-coded — a claim awaiting a customer's return shipment ages differently from one awaiting an
   operator's decision. _(#317 AC3)_
4. **Given** a claim that reaches a **terminal** state, **then** no further alerts are raised for it
   — read from `ClaimState.isTerminal`, never from a key comparison. _(#317 AC4)_
5. 🔒 **Given** two workers sweeping concurrently, **then** the work is claimed **under a lock** so
   both do not alert; the concurrency test is **genuinely concurrent**. _(#317 AC5)_
6. **Given** no overdue claims, **then** the sweep **sends nothing** — silence is the correct output
   and a test asserts it. _(#317 AC6)_
7. **Given** the alert, **then** it is a **declared event** with a group, routed to an **operator
   audience** rather than to the customer, and rendered from both catalogues. _(#317 AC7)_
8. 🔒 **Given** the alert is admin-audience, **then** it is outside the personal preference surface
   by D51.5's kept rule — an ops recipient list is not a person's preference (#153).
9. **Given** the SLA data, **then** "how long do claims take, by reason" is **answerable**: the
   ageing is **recorded**, not only alerted on, so M59's reporting can use it. _(#317 AC8)_
10. **Given** the sweep, **then** it rides `notificationReminderQueue` under the job name
    `claim-sla` — **M43's precedent, no second scheduler**, and `queue-mocks.ts` unchanged. _(D51.6)_

**DoD:**

- [ ] All ACs; **AC 2 and AC 5 by tests, AC 5 concurrent**; AC 2 by sabotage (remove the
      already-alerted guard, run the sweep twice, watch it fire twice).
- [ ] 🔒 AC 6's "sends nothing" is asserted over the **notify mock's calls for this event key**, not
      over a global delivery count — the send path writes rows for other reasons.
- [ ] Pinned count 102 → **103** reported.
- [ ] No AI trace.

**Risks / edge cases:** AC 2's "next escalation threshold" implies more than one threshold per state.
The configuration shape must express a list, or the second half of the AC is unimplementable.

---

### T51.9a — Provider cost reporting `effort:M` · deps: T51.4c

**Goal / why:** D51.4. The policy has no ceiling; this report is the control the absent ceiling
assumes.

**Personas:** 💰 Finance · 🔒 Security · 📊 Product

**Current state:** `NotificationAttempt` carries `units`, `unitKind`, `costMinor`, `currencyCode`,
indexed on `(channelId, createdAt)` and `(createdAt)`. `usage.service.ts` reads it through
`spendSince()` and `countAttemptsSince()` for the two alerts. There is no report.

**Target state:** a **declared** report in `src/services/reports/definitions/`, following the shape
the five existing definition files use.

**Acceptance Criteria (AC):**

1. **Given** the usage ledger, **when** the report runs for a period, **then** it returns spend per
   provider per channel, in the provider's own currency **and** the instance's, with the exchange
   rate and date used. _(#349 AC1)_
2. **Given** a provider whose unit cost changed mid-period, **then** each message is costed at the
   rate **in effect when it was sent**, not the current one — and a test **seeds exactly that case**.
   _(#349 AC2)_
3. **Given** a message with **no recorded cost**, **then** it is counted **separately as uncosted**,
   never as zero. Zero is a lie that hides a configuration gap. _(#349 AC3)_
4. **Given** the report, **then** it is a **declared report** with its filters, columns, cache policy
   and permission in the definition — **not a bespoke endpoint**. _(#349 AC4)_
5. 🔒 **Given** the report, **then** it requires **its own capability**: spend is commercially
   sensitive and not something every operator holds. _(#349 AC5)_
6. 🔒 **Given** that capability, **then** a test **builds an operator who holds it and passes the
   gate** — a fine-grained permission no role's capabilities expand to is a gate nobody can pass,
   indistinguishable from one that works until somebody needs it. Never an assertion that the string
   is in `catalog.ts`.
7. 🔒 **Given** the capability's migration, **then** it **does not insert blind** (#552).
8. **Given** the two alerts `usage.service.ts` raises, **then** this report and those alerts **read
   the same numbers**, and a test **asserts they agree** — two sources for one figure is how a
   dashboard and an alarm end up disagreeing. _(#349 AC6, D51.4)_
9. **Given** a period with **no sends**, **then** the report returns **zero rows** rather than
   failing. _(#349 AC7)_
10. **Given** M43's freshness metadata, **then** it is populated. _(#349 AC8)_

**DoD:**

- [ ] All ACs; **AC 2 and AC 6 and AC 8 by tests**.
- [ ] AC 8 is satisfied by the report **calling `spendSince()`/`countAttemptsSince()`** rather than
      writing a second query — the test then asserts agreement of two callers of one function, which
      is a weaker claim than agreement of two queries and is the **right** one: the design goal is
      that there is only one query.
- [ ] The **metered-provider policy note** in `limits.ts` is updated to say this report is the
      visibility the missing ceiling relies on.
- [ ] Registered in `src/services/reports/definitions/notification.reports.ts`; capability in
      `catalog.ts`; no new endpoint.
- [ ] No AI trace.

**Risks / edge cases:** AC 1's second currency needs `ExchangeRate`, which is an append-only series
read at the newest rate whose `effectiveAt` has passed. Converting a **past** period at **today's**
rate would contradict AC 2 in a different dimension — the conversion date is part of the answer and
is returned, per AC 1.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-51.1: Digest grouped by the record, not only by the group.** The practice groups by the
  context a user cares about (Slack groups by channel). Doing that here needs a subject key on every
  event definition — a larger change than #346. · M59 or a notification follow-up · effort M.
- **IDEA-51.2: Retire the M34 preference bag once the matrix is proven.** D51.7 keeps both
  deliberately, but two stores for "what do you want to hear about" is a debt with a shelf life. A
  later milestone migrates the two switches into groups and deletes the bag. · effort M.
- **IDEA-51.3: A dedicated tracking subdomain.** T51.4c AC 11 records the deliverability limitation;
  fixing it is DNS and configuration, not code. · effort S.
- **IDEA-51.4: Bounce classification feeding address hygiene.** T51.4a gives the system real
  delivery failure for the first time; a hard bounce should retire an address rather than be retried
  forever. · effort M.
- **IDEA-51.5: A `notify()` decision log.** #341 AC5's "why did this person not get it" is answered
  by `SKIPPED` rows today. A single queryable decision trail across preference, consent, kill switch
  and destination match would answer it in one read. · effort M.

## Risks & open questions

1. **D51.5 is ruled and D51.10 extends it.** The mandatory set is ten, not seven, and the two
   narrowings inside D51.10 (`organization.invitation` but not `organization.`; the double opt-in
   confirmation but not the newsletter) are the part a later reader will flatten back into a prefix.
   T51.1c AC 8 is what stops that.
2. **The bundle-block finding is fixed** on `main` in `06f03ae3`; this lane moved to `T30.135–139`.
3. **D51.6 is confirmed: no diff will appear in `queue-mocks.ts`,** and the MR says so explicitly so
   a reviewer holding the original brief does not read the absence as a missed registry.
4. **Pinned counts:** `notificationEvents` 101 → 103, and the proportional assertion in
   `preference-registry.test.ts` moves with T51.1c. Both reported with old and new values.
5. **T51.1a touches seventeen event files at once** — the largest single diff. Mechanical by
   construction, and it lands as its own commit so a rebase conflict there is separable.
