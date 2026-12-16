# Milestone M10 — Notifications Engine (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). Part **1 of 2** of the
> notifications program: **M10 = the engine + a silent migration** (this doc);
> **M11 = admin config, templates, and new events**
> (`M11-notifications-admin.md`). M10 changes **nothing an end user or admin can
> see** — the same 14 emails still send — but re-plumbs everything through a
> multi-channel, provider-based core so M11 can put admins in control.
>
> **Inspiration:** the owner's Quark `notifier` module (deep-dive A5, tracker
> #53) + the "Legacy Platform — Notifications Engine" architecture artifact
> (`ac6dd371-…`). Core principles carried over verbatim:
>
> - **Enqueue-only hot path.** `notify()` never sends inline and never throws
>   into its caller — it resolves + renders + enqueues; delivery is always off
>   the request path.
> - **Provider registry (strategy).** One `send()` interface; a new channel is
>   one provider + one registration line; the core never changes.
> - **Render / route / deliver split.** _What to say_ (template) is separate from
>   _where_ (routing + recipients) and _how_ (provider).
> - **Pure, secret-safe render.** Turning an event into a message is a pure,
>   data-only interpolation over **sanitized, non-secret** context.
> - **Retry · backoff · dead-letter.** Delivery failure is expected; exhausted
>   jobs are retained as an inspectable trail, never lost.
> - **Secret-safe config.** Provider credentials are **encrypted at rest**,
>   masked on read, revealed to nobody through the API.

## Recap

- **Goal (from → to):** Today every transactional message is **email-only**,
  sent through **one global SMTP transport** (`SMTP_*` env, single `EMAIL_FROM`),
  with **subjects + copy hardcoded** in 14 React-Email `.tsx` files, triggered by
  **~10 services that each call `transactionalEmailQueue.add(...)` directly**.
  M10 replaces the plumbing with an engine where **each act self-registers as an
  event**, messages render through a **pure template layer**, and email is
  delivered by a **provider resolved from a config** behind a seam that later
  takes SMS / Telegram / API-email with no core change — **while every existing
  email still sends unchanged**.
- **Effort:** ~2 weeks (**8 tasks**, engine phase only). Admin surface + new
  events are **M11**.
- **Depends on:** M4 (Setting registry, `AuditLog`), M9 (RBAC), the existing
  BullMQ queue + React-Email toolchain.
- **Companion:** `M11-notifications-admin.md` (provider-config CRUD, event
  routing, template editing, new admin events, OpenAPI/e2e/docs).

## Reference architecture → first-client mapping

| Legacy-platform concept      | First-client realization (M10 engine)                                              |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `notify()` core (enqueue)    | `src/services/notifications/notify.ts` — resolve → render → enqueue, no throw      |
| Channel provider registry    | `src/services/notifications/providers/*` + `registry.ts` (`resolve(type)`)         |
| Email/Slack/Telegram/SMS…    | `ChannelType` enum; **only `EMAIL_SMTP` built now**, rest are the seam             |
| Subscriptions / routing      | `NotificationEvent` × channel routing rows (which provider config, on/off)         |
| Trigger/template (pure)      | `NotificationTemplate` rows + a pure `{{var}}` interpolator                        |
| Queue + worker               | reuse BullMQ; generalize the email worker into a delivery worker                   |
| Retry/backoff/dead-letter    | existing `defaultJobOptions` + a `NotificationDelivery` log/dead-letter table      |
| Encrypted-at-rest config     | **new** AES-256-GCM util + `ENCRYPTION_KEY` (no symmetric crypto exists yet)       |
| Tenant scope (platform/proj) | **N/A** — the first client is single-tenant; scope is global (drop this dimension) |

## Grounding (verified in code, 2026-08-10)

- **Send path.** `sendTransactionalEmail()` (`src/lib/email/send.ts`) →
  `renderEmail()` (`src/lib/email/render.tsx`, the typed `EmailTemplateDataMap`
  switch over 14 templates) → `getTransporter()` (`src/lib/email/transport.ts`,
  one lazy nodemailer transport from `SMTP_HOST/PORT/USER/PASS`, `From` =
  `EMAIL_FROM`). Logo is a CID attachment.
- **Enqueue.** `transactionalEmailQueue` (`src/lib/queue/queues.ts`, shared
  `defaultJobOptions`: 3 attempts, exp backoff 2s, keep-failed 7d);
  `transactional-email.worker.ts` consumes and calls `sendTransactionalEmail`.
  Idempotency via `transactionalEmailJobId(...)`.
- **14 events exist as templates:** otp-code, welcome, newsletter-confirm,
  form-submission-ack, form-admin-reply, email-verify, order-confirmation,
  order-handed-to-courier, order-shipped, order-out-for-delivery, order-delivered,
  order-cancelled, order-withdrawal, form-lead-notification. Trigger sites:
  `auth.service`, `google-auth.service`, `newsletter.service`,
  `form-submission.service`, `form-submission-admin.service`,
  `order/order-admin.service`, `order/order-cancel.service`,
  `checkout/stripe-webhook.service`, `admin-user.service`,
  `email-verification.service`.
- **Settings.** `Setting{key,group,label,type,value,config,isPublic,sortOrder}`
  — **single value per key**, so it fits _global_ toggles/recipients but **not**
  a collection of named provider configs → new tables are warranted.
- **Crypto.** `src/utils/crypto.ts` has hashing/HMAC only — **no reversible
  encryption**. Storing SMTP passwords needs a new AES-256-GCM util + key.
- **RBAC.** `fastify.requireCapability(cap)` (M9). The new capability
  `notifications:manage` is added in M11 (no admin routes in M10).

## Owner decisions (RESOLVED — "go with your proposals", 2026-08-10)

1. **Two milestones** — ✅ split approved: **M10 engine + silent migration**
   (this doc) and **M11 admin + new events**.
2. **Template editing** — ✅ **hybrid**: fixed branded React-Email shell; the
   subject + body are admin-editable as **sanitized HTML with `{{var}}`**
   placeholders (escaped, allowlisted, pure). Defaults seeded from today's copy.
   _(Engine groundwork here in T10.5; the admin edit surface is M11.)_
3. **Channels now** — ✅ **`EMAIL_SMTP` only**; the seam makes a 2nd provider a
   later one-provider add (IDEA-10.1).
4. **Audit→notify bridge** — ✅ **explicit emit** from services; auto-bridge is
   IDEA-10.2.
5. **Admin/ops recipients** — ✅ global `ops_notification_emails` setting (+
   reuse `lead_notification_emails`). _(Consumed in M11.)_
6. **`ENCRYPTION_KEY`** — ✅ new required env, runtime-injected (never baked into
   the image); rotation deferred (IDEA-10.3).

> **Status (2026-08-10): M10 COMPLETE, awaiting merge.** All 8 tasks
> (T10.1–T10.8) landed on `feat/notifications-engine`; **667 tests green**, gate
> clean. Every one of the 14 transactional emails now flows through `notify()`
> and a seeded default SMTP channel; the legacy `render.tsx`/`send.ts`/
> transactional-email worker + queue + 14 React templates were retired
> (grep-clean). Added deps: `sanitize-html`. New required env: `ENCRYPTION_KEY`.
> Two owner asks folded in: the **form admin-reply** email is a migrated event,
> and the future **commenting module** is captured as IDEA-10.9 (notify() gained
> an arbitrary-recipient path). **Next: owner push + merge → then M11.**

## Entry criteria

- [x] M9 merged + green (MR !22 @ `7e7f3e7`).
- [x] Owner approved the plan + the six recommendations.

## Exit criteria (Milestone DoD)

- [ ] Every transactional message flows through **`notify(eventKey, context)`**;
      no service calls `transactionalEmailQueue`/`sendTransactionalEmail`
      directly (grep-clean).
- [ ] Email is delivered by a **provider resolved from a `NotificationChannel`
      config** (encrypted secret), not the global env transport — with a default
      config seeded from the current `SMTP_*` env so behavior is unchanged.
- [ ] Provider secrets are **encrypted at rest**; a rendered message can never
      carry a secret.
- [ ] Delivery **retries with backoff** and **dead-letters** on exhaustion, with
      an inspectable `NotificationDelivery` trail; a dead channel never affects
      the request that triggered it.
- [ ] **All 14 existing emails still send unchanged** (backward compatible); full
      green gate; docs + MCP + memory updated; **no AI trace**.

## Task dependency order

```
T10.1 encryption util + ENCRYPTION_KEY ──────(deps none)
T10.2 data model (channels/events/routes/
      templates/deliveries) ─────────────────(deps 10.1)
T10.3 provider registry + SMTP provider ─────(deps 10.2)
T10.4 event registry (self-register) ────────(deps 10.2)
T10.5 template engine + seeded defaults ─────(deps 10.2, 10.4)
T10.6 notify() core ─────────────────────────(deps 10.3, 10.4, 10.5)
T10.7 delivery worker + retry/dead-letter ───(deps 10.6)
T10.8 migrate 14 emails → notify() + close ──(deps 10.6, 10.7)
```

## Effort roll-up

| Task  | Title                                               | Effort |
| ----- | --------------------------------------------------- | ------ |
| T10.1 | AES-256-GCM secret box + `ENCRYPTION_KEY`           | S      |
| T10.2 | Prisma model: channels/events/routes/templates/log  | L      |
| T10.3 | Provider registry + interface + SMTP provider       | M      |
| T10.4 | Event registry (self-registration) + typed context  | M      |
| T10.5 | Pure template engine (`{{var}}`) + seeded defaults  | M      |
| T10.6 | `notify()` core (resolve → render → enqueue)        | L      |
| T10.7 | Delivery worker + retry/backoff/dead-letter/log     | M      |
| T10.8 | Migrate the 14 emails to `notify()` + M10 close-out | L      |

_(Full per-task detail follows.)_

---

### T10.1 — AES-256-GCM secret box + `ENCRYPTION_KEY` `effort:S` · deps: none

**Goal / why:** Provider configs hold live SMTP passwords (and future API keys /
bot tokens). They must be encrypted at rest so a DB leak never exposes a
credential. No reversible-encryption primitive exists in the repo yet.
**Personas:** 🔒 Security · 🗄️ Data · ⚙️ DevOps
**Current state:** `src/utils/crypto.ts` has SHA-256 / HMAC / opaque-token
helpers only — all one-way.
**Target state:** `src/lib/crypto/secret-box.ts` — `encryptSecret(plaintext) →
string` and `decryptSecret(blob) → string` using **AES-256-GCM** with a random
per-message 12-byte IV and the auth tag, output as a self-describing string
(`v1:<iv>:<tag>:<ciphertext>`, base64url parts). Key = a new **required**
`ENCRYPTION_KEY` env (32 bytes, base64) validated in `env.schema` (fail-fast on
missing/short). Added to `.env.example` with generation guidance.
**Affected files:** `src/lib/crypto/secret-box.ts` (+ test), `src/config/env.schema.ts`, `.env.example`.
**Acceptance Criteria (AC):**

1. Given a plaintext, When `encryptSecret` then `decryptSecret`, Then the exact
   plaintext returns (round-trip), and two encryptions of the same input differ
   (random IV).
2. Tampering with any part of the blob (ciphertext/iv/tag) → `decryptSecret`
   throws (GCM auth failure), never returns wrong plaintext.
3. Decrypting with a different key throws.
4. Boot with a missing/short `ENCRYPTION_KEY` fails fast at env-validation with a
   clear message; a valid 32-byte base64 key passes.
5. The blob format is versioned (`v1:`) so a future algo change is detectable.

**DoD:** unit tests for AC1–AC4; env.schema test updated; `.env.example`
documents key generation (`openssl rand -base64 32`); no key or plaintext ever
logged; green gate.
**Test notes:** pure unit tests; property-style round-trip + explicit tamper
cases. Do not commit any real key.
**Risks:** losing the key = unrecoverable configs — documented as an ops note;
rotation is a candidate idea, not this task.

---

### T10.2 — Data model: channels, events, routes, templates, deliveries `effort:L` · deps: T10.1

**Goal / why:** The whole engine hangs off a clear schema: named provider
configs, registered events, per-event channel routing, editable templates, and a
delivery log/dead-letter trail.
**Personas:** 🗄️ Data · 🔒 Security · 🌐 API · 📊 Product
**Current state:** none of these exist; the "registry" of messages is the TS
`EmailTemplateDataMap` union.
**Target state (Prisma + migration `add_notifications`):**

- `enum ChannelType { EMAIL_SMTP }` (extensible; future EMAIL_API/SMS_*/TELEGRAM).
- `NotificationChannel` — a **named provider config / connection**:
  `{ id, name (unique), type ChannelType, config Json (ENCRYPTED blob string
inside), isActive, isDefault Boolean, createdAt, updatedAt }`. Secret fields
  live encrypted inside `config`; non-secret fields (host, port, fromEmail) may
  stay plain for display. At most one `isDefault` per `type` (enforced in
  service, not DB).
- `NotificationEvent` — the DB mirror of the code registry:
  `{ key @id, label, description, audienceUser Boolean, audienceAdmin Boolean,
isEnabled Boolean @default(true), createdAt, updatedAt }`. Upserted from code
  (T10.4), never free-created by admins.
- `NotificationEventChannel` — **routing** (event × channel-kind):
  `{ id, eventKey → Event, channelType ChannelType, isEnabled, channelId →
NotificationChannel? (which config), audience enum USER|ADMIN|BOTH,
@@unique([eventKey, channelType, audience]) }`.
- `NotificationTemplate` — editable copy (event × channel-kind × audience):
  `{ id, eventKey, channelType, audience, subject String, body String,
isCustomized Boolean @default(false), updatedAt,
@@unique([eventKey, channelType, audience]) }`.
- `NotificationDelivery` — log / dedupe / dead-letter:
  `{ id, eventKey, channelType, channelId?, audience, recipient String,
status enum QUEUED|SENT|FAILED|SKIPPED, dedupeKey String? @unique, attempts Int,
error String?, createdAt, sentAt? }`, indexed by `(eventKey, createdAt)` and
  `(status, createdAt)`.

**Affected files:** `prisma/schema.prisma`, migration dir, `src/generated/prisma`.
**Acceptance Criteria (AC):**

1. `migrate diff` + `migrate deploy` apply cleanly on a fresh `_test` DB; client
   generates; typecheck passes.
2. `NotificationChannel.name` is unique; `NotificationEventChannel` and
   `NotificationTemplate` uniqueness constraints hold (duplicate insert → error).
3. `NotificationDelivery.dedupeKey` is unique (nullable) — a second insert with
   the same key fails, enabling idempotent dedupe.
4. All enums map to snake_case (`@@map`) consistent with the codebase style.
5. No secret column stores plaintext — the `config` secret parts are the T10.1
   blob (asserted at the service layer in later tasks).

**DoD:** migration committed (non-interactive `migrate diff` flow); schema
matches neighbor conventions (`@map`/`@@map`, `createdAt/updatedAt`); repo green.
**Test notes:** covered indirectly by repo tests in later tasks; add a light
repository round-trip test here (create channel/event/template/delivery).
**Risks:** over-modeling — keep audience on routing+template rows rather than
exploding into per-recipient config; single-tenant, so no scope columns.

---

### T10.3 — Provider registry + interface + SMTP provider `effort:M` · deps: T10.2

**Goal / why:** The one seam that touches the outside world. Everything else
drives a channel without knowing which one.
**Personas:** 🔒 Security · 🌐 API · ⚙️ DevOps
**Current state:** the only transport is the global env nodemailer in
`transport.ts`.
**Target state:** `src/services/notifications/providers/types.ts` defines
`NotificationChannelProvider { type: ChannelType; send(config, message):
Promise<void>; verify(config): Promise<void> }` where `message` is
`{ subject?, html?, text, to }`. `registry.ts` maps type → provider with
`resolveProvider(type)`. `smtp.provider.ts` builds a nodemailer transport **from
a decrypted per-config** `{ host, port, user, pass, fromName, fromEmail, replyTo
}` (bounded by a send timeout; TLS enforced as today), and `verify()` runs
nodemailer `transporter.verify()`. Decryption uses T10.1 at the edge; secrets are
never logged.
**Affected files:** `src/services/notifications/providers/{types,registry,smtp.provider}.ts` (+ tests).
**Acceptance Criteria (AC):**

1. `resolveProvider("EMAIL_SMTP")` returns the SMTP provider; an unregistered
   type throws a clear typed error.
2. `send()` builds the transport from the **decrypted config** and calls
   `sendMail` with the config's From/reply-to (not the env `EMAIL_FROM`).
3. `verify()` resolves when the connection succeeds and rejects on failure —
   surfaced without leaking credentials.
4. A send timeout aborts a hung connection rather than hanging the worker.
5. Secrets never appear in logs or thrown error messages (redaction asserted).

**DoD:** unit tests with a mocked nodemailer (send ok / verify ok / verify fail /
timeout / redaction); interface documented; green gate.
**Test notes:** mock `nodemailer.createTransport`; assert the transport options
come from decrypted config; assert no `pass` in serialized errors.
**Risks:** per-send transport creation cost — cache transports per channel
config id/version if profiling shows it matters (candidate idea).

---

### T10.4 — Event registry (self-registration) + typed context `effort:M` · deps: T10.2

**Goal / why:** "All important acts must register themselves, safely and by
their own module." A code-owned registry is the single source of truth; the DB
`NotificationEvent` rows are a mirror admins toggle (in M11).
**Personas:** 🌐 API · 📊 Product · 🔒 Security
**Current state:** the implicit registry is the `EmailTemplateDataMap` union;
there is no notion of audience, default channels, or variables.
**Target state:** `defineNotificationEvent({ key, label, description, audience:
{user, admin}, channels: ChannelType[], variables: string[] })` +
`src/services/notifications/events/registry.ts` that collects definitions.
Each domain registers its own events in a co-located
`*.events.ts` (e.g. `order.events.ts`) imported by a single `events/index.ts`
(explicit import list — no dynamic fs scan, keeps it safe/deterministic).
`syncNotificationEvents()` upserts definitions into `NotificationEvent` (and
seeds default `NotificationEventChannel` + `NotificationTemplate` rows on first
sight, `isCustomized=false`), run at boot like the settings seed. `variables`
declares the allowed placeholder names for that event (drives T10.5 validation
and, in M11, the admin variable-reference list).
**Affected files:** `src/services/notifications/events/{define,registry,index}.ts`, per-domain `*.events.ts`, a boot hook.
**Acceptance Criteria (AC):**

1. Registering two events with the same key → a startup error (no silent
   overwrite).
2. `syncNotificationEvents()` upserts a row per defined event; re-running is
   idempotent (no duplicates, preserves `isEnabled`/customized templates).
3. A newly added event auto-creates its default routing + template rows on first
   sync without touching existing customized rows.
4. Each event's `variables` list is retrievable for validation (and the M11 UI).
5. Audience flags drive whether user/admin routing rows are created.

**DoD:** unit tests (dup-key guard, idempotent sync, new-event backfill,
preserve-customized); the 14 existing messages are expressed as definitions here
(data only — wiring is T10.8); green gate.
**Test notes:** run sync twice against the test DB; assert stable rows and that a
hand-edited template survives a re-sync.
**Risks:** import order / circular deps — keep `*.events.ts` pure data (no
service imports).

---

### T10.5 — Pure template engine (`{{var}}`) + seeded defaults `effort:M` · deps: T10.2, T10.4

**Goal / why:** Admin-editable copy (the surface is M11) without a templating
engine or any I/O — "pure, data-only, secret-safe render," reconciled with React
Email. M10 builds the render layer + defaults; M11 exposes editing.
**Personas:** 🔒 Security · 📊 Product · 🌐 API
**Current state:** subjects + copy are hardcoded in `.tsx` components.
**Target state:** `src/services/notifications/render/interpolate.ts` — a pure
`interpolate(template, context)` that substitutes `{{var}}` **only** from a
flat, sanitized context map, **HTML-escaping** values for email bodies, leaving
unknown placeholders as a visible marker (or erroring in strict mode). Stored
templates are **sanitized on write** (allowlisted tags for HTML bodies; plain
text for other channels). Email bodies are wrapped in the **existing React-Email
`Layout`** (branded chrome, logo CID) so only the body slot is editable. Default
subject+body strings are extracted from today's 14 templates and seeded via
T10.4 (`isCustomized=false`). No loops/conditionals/logic — deliberately not a
Turing-complete templating language.
**Affected files:** `src/services/notifications/render/{interpolate,sanitize,wrap}.ts`, default copy under `events/*.events.ts`, reuse `src/lib/email/templates/Layout.tsx`.
**Acceptance Criteria (AC):**

1. `interpolate("Hi {{firstName}}", {firstName:"A"})` → `"Hi A"`; a value
   containing `<script>` is HTML-escaped in an HTML body.
2. A placeholder not in the event's declared `variables` is rejected (used by the
   M11 save path) — you can't reference undeclared/secret data.
3. Rendering only ever reads the provided context — no DB/network/fs access
   (enforced by design + asserted: pure function, no imports with side effects).
4. An HTML body with a disallowed tag/attribute (e.g. `onclick`, `<script>`) is
   stripped/rejected by the sanitizer.
5. Email output is the editable body wrapped in the branded Layout; plain-text
   output is produced for the text part and non-email channels.
6. Defaults reproduce the current emails' wording closely enough that migration
   (T10.8) is not a visible copy regression.

**DoD:** unit tests (interpolation, escaping, undeclared-var reject, sanitizer,
layout wrap, text render); snapshot the seeded defaults; green gate.
**Test notes:** table-driven interpolation/escaping cases; sanitizer allow/deny
matrix; assert purity (no async I/O).
**Risks:** React-Email + editable-HTML seam — keep the Layout as the only
component; the body is a sanitized HTML string injected into a single slot.

---

### T10.6 — `notify()` core (resolve → render → enqueue) `effort:L` · deps: T10.3, T10.4, T10.5

**Goal / why:** The single front door every producer calls. Enqueue-only,
fire-and-forget, never throws into the caller.
**Personas:** 🌐 API · 🔒 Security · ⚙️ DevOps · 📊 Product
**Current state:** producers call `transactionalEmailQueue.add(...)` directly
with a template name + data.
**Target state:** `notify(eventKey, context, recipients)` in
`src/services/notifications/notify.ts`:

1. Load the event (registry + DB row); if `isEnabled=false` → no-op.
2. Resolve enabled `NotificationEventChannel` rows; for each, resolve the bound
   `NotificationChannel` config (or the type default); skip (status `SKIPPED`,
   no retry) if none/disabled.
3. Resolve **recipients** by audience: `USER` → the passed user address;
   `ADMIN` → the ops recipients (global setting; consumed here, populated in
   M11); `BOTH` → both sets.
4. Render **once per (channel,audience)** via T10.5 into `{subject,html,text}`.
5. Enqueue **one delivery job per (channel, recipient)** on the notifications
   queue with a **dedupe key**; write a `NotificationDelivery` row (`QUEUED`).
6. Wrap everything in try/catch — a failure is logged + isolated per channel and
   **never propagates** to the caller (matches the artifact's fail-safe rule).

**Affected files:** `src/services/notifications/notify.ts`, `src/lib/queue/queues.ts` (new `NotificationDelivery` queue) + `queue-names.ts`, repositories for the new tables, ops-recipients reader.
**Acceptance Criteria (AC):**

1. A disabled event → `notify()` returns without enqueuing (asserted via the
   queue mock) and writes no delivery rows.
2. An enabled event with two channels enqueues the right number of jobs (one per
   channel×recipient) with correct `to`/rendered content.
3. A missing/disabled provider config for a channel → that channel is `SKIPPED`
   (recorded), others still enqueue.
4. `notify()` never throws even if rendering or enqueue fails for one channel —
   the caller's flow is unaffected (asserted by forcing an internal error).
5. Re-invoking with the same dedupe key does not double-enqueue (idempotent).
6. The rendered job payload carries **no secret** (only `to` + rendered strings +
   ids).

**DoD:** integration tests (disabled no-op; multi-channel fan-out; skip on no
config; never-throw; dedupe; secret-free payload); green gate.
**Test notes:** mock the queue (as existing tests do); assert enqueued job
shapes and delivery-row writes; force a provider-resolution error to prove
isolation.
**Risks:** partial fan-out semantics — per-channel isolation is explicit;
document that "enqueued" ≠ "delivered" (worker owns delivery).

---

### T10.7 — Delivery worker + retry/backoff/dead-letter/log `effort:M` · deps: T10.6

**Goal / why:** The async side: consume jobs, resolve the provider, decrypt the
config, send, and record the outcome — with retries and a dead-letter trail.
**Personas:** ⚙️ DevOps · 🔒 Security · 🧪 QA
**Current state:** `transactional-email.worker.ts` renders + SMTP-sends a
template job; no per-delivery record, no provider abstraction.
**Target state:** `src/lib/queue/workers/notification-delivery.worker.ts`
consumes the notifications queue: load the `NotificationDelivery` + channel
config → `resolveProvider(type).send(decrypt(config), message)` → mark `SENT`
(`sentAt`); on error, let BullMQ retry (existing `defaultJobOptions` backoff);
on final failure mark `FAILED` with the error (dead-letter row retained). A
disabled/missing channel at delivery time → `SKIPPED`, no retry. Register the
worker in `src/worker.ts` alongside the others.
**Affected files:** `notification-delivery.worker.ts`, `src/worker.ts`, delivery repository.
**Acceptance Criteria (AC):**

1. A queued job for a healthy channel sends via the resolved provider and marks
   the delivery `SENT` with `sentAt`.
2. A transient send error retries per backoff; a success on retry marks `SENT`.
3. Exhausted attempts mark the delivery `FAILED` with the (redacted) error and
   retain the row as an inspectable dead-letter.
4. A channel disabled/deleted between enqueue and delivery → `SKIPPED`, no retry.
5. Worker failures never crash the process; secrets never logged.

**DoD:** integration tests (send ok; retry-then-ok; exhaust→FAILED; skip);
worker registered; green gate.
**Test notes:** mock the provider; drive attempts via BullMQ job mock or a
direct processor-function call with `attemptsMade`.
**Risks:** double-send on retry — the provider send must be the last step;
mark-SENT only after success; dedupeKey guards re-enqueue, not provider retries.

---

### T10.8 — Migrate the 14 emails to `notify()` + M10 close-out `effort:L` · deps: T10.6, T10.7

**Goal / why:** The "side-effect on existing features": every current email now
flows through the engine — **without changing what users receive** — and the
engine milestone is closed out. A default SMTP channel seeded from the existing
`SMTP_*` env keeps delivery identical on day one.
**Personas:** 🌐 API · 🧪 QA · 📊 Product · 🔒 Security
**Current state:** ~10 services call `transactionalEmailQueue.add(...)` with a
template name + typed data.
**Target state:** each call site becomes `notify(eventKey, context, {user})`;
the 14 templates are the registered events (T10.4) with seeded defaults (T10.5);
a **seed** creates a default `EMAIL_SMTP` `NotificationChannel` from the current
`SMTP_*`/`EMAIL_FROM` env and routes every event's email channel to it. The old
`transactionalEmailQueue`/worker/`sendTransactionalEmail`/`render.tsx` path is
removed once all sites are migrated. `EmailTemplateDataMap` context shapes are
preserved as the per-event `context` types.
**Affected files:** the 10 trigger services listed in Grounding; `render.tsx`,
`send.ts`, `transactional-email.worker.ts` (retire); `events/*.events.ts`; a
notifications seed; `docs/milestones/README.md`, this doc, MCP doc 17, memory.
**Acceptance Criteria (AC):**

1. Each of the 14 messages still sends, with equivalent subject/body, now via
   `notify()` (asserted per event through the queue + render path).
2. No service imports `transactionalEmailQueue` or `sendTransactionalEmail`
   after this task (grep-clean); the old worker is removed/retired.
3. Idempotency previously provided by `transactionalEmailJobId` is preserved via
   `notify()` dedupe keys (e.g. no double order-confirmation on webhook replay).
4. All existing email tests pass (updated to the new path) — backward compatible.
5. A seeded default SMTP channel makes delivery work out-of-the-box with no admin
   action (M11 lets admins add/override configs).
6. **The form-builder admin-reply email** (`form-admin-reply`, sent from
   `form-submission-admin.service.ts` when an admin replies to a submission) is
   one of the 14 and is explicitly migrated to a registered `notify()` event —
   so a future admin can toggle/route/edit it like any other (owner ask,
   2026-08-10).

**DoD:** all prior email tests migrated + green; dead code removed; grep shows no
direct queue use; a domain-spanning e2e (auth OTP · order confirmation ·
newsletter confirm) green; docs/MCP/memory updated; full green gate; **then the
M10 MR** (owner authorizes push/merge).
**Test notes:** convert existing `send.test.ts`/service tests to assert `notify`
enqueues; keep one end-to-end per domain.
**Risks:** a missed call site → an email silently stops; the grep-clean AC + a
per-event test guard against it. Sequence carefully, one domain at a time.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-10.1: Second live provider (Telegram or Resend/Postmark API-email)** to
  prove the seam beyond SMTP. · M11 or later · M.
- **IDEA-10.2: Auto audit→notify bridge** — a templated mapping from
  `recordAudit` actions to notifications, so business code never imports the
  notification layer (the artifact's bridge). · later · M.
- **IDEA-10.3: Secret rotation** — re-encrypt all configs under a new
  `ENCRYPTION_KEY` via a one-shot script + key-version column. · later · S–M.
- **IDEA-10.4: Per-recipient preferences / unsubscribe for non-critical
  notifications** (marketing vs. transactional). · later · M.
- **IDEA-10.5: Delivery dashboard + alerts** — admin view of the
  `NotificationDelivery` trail, failure-rate alerting. · later · M.
- **IDEA-10.9: Commenting module (planned)** — a future feature letting users
  comment on posts/products (either via the form-builder or a dedicated
  mechanism). It is **notification-heavy**: new comment → notify the content
  owner + ops; reply to a comment → notify the parent commenter; moderation
  (approve/reject/flag) → notify the author. The engine's audience model
  (USER/ADMIN/BOTH) + per-event routing is designed to absorb these as new
  registered events with **zero core change** — the reason notifications ship
  first. Keep this in mind when shaping the event context/recipient resolution
  (a "notify an arbitrary user, not just the acting one" path). · own
  milestone · L. (Owner foresight, 2026-08-10.)
- **IDEA-10.8: Transport caching** per channel-config version if per-send
  transport creation shows up in profiling. · later · S.

## Risks & open questions

1. **Template editing model** — the hybrid sanitized-body approach; the render
   groundwork is T10.5, the edit surface is M11.
2. **Silent migration** (T10.8) — a missed call site stops an email; the
   grep-clean AC + per-event tests + the seeded default channel are the guards.
   This is exactly why the engine ships as its own milestone before the admin
   surface.
3. **Secret handling** — encryption at rest + redaction in logs/errors; the
   recurring 🔒 thread across T10.1/T10.3.
4. **Key management** — losing `ENCRYPTION_KEY` orphans configs; documented ops
   note; rotation is IDEA-10.3.
