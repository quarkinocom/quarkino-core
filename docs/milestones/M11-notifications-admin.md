# Milestone M11 — Notifications Admin & Governance (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). Part **2 of 2** of the
> notifications program: **M10 = the engine + silent migration**
> (`M10-notifications-engine.md`); **M11 = putting admins in control** (this
> doc) — provider-config CRUD with test sends, per-event routing + channel
> toggles, admin-editable templates, the new admin-facing events (closing the
> deferred **T9.3**), and the OpenAPI/e2e/docs close-out.
>
> Same principles as M10 (secret-safe config, pure render, fail-safe delivery).
> M11 adds **no new delivery mechanics** — it exposes and governs the M10 engine.

## Recap

- **Goal (from → to):** After M10 every message flows through `notify()` and a
  seeded default SMTP config, but **nothing is admin-controllable** and the
  **admin-facing events don't exist**. M11 gives admins: named provider configs
  (e.g. `client@` and `order@` SMTP) with **connection test + test-send**;
  per-event **enable/disable, per-channel routing, and which config**; **editable
  subject/body** with safe preview + reset; and the **new admin events** (login
  success/failure, new paid order, new submission).
- **Effort:** ~2 weeks (**5 tasks**).
- **Depends on:** **M10 merged + green** (the engine, model, `notify()`, worker,
  registry, template layer), M9 RBAC (`requireCapability`), M4 audit + settings.
- **Companion:** `M10-notifications-engine.md`.

## Grounding (relies on M10 deliverables)

- `NotificationChannel` / `NotificationEvent` / `NotificationEventChannel` /
  `NotificationTemplate` / `NotificationDelivery` models (M10 T10.2).
- `resolveProvider(type)` + SMTP provider with `send`/`verify` (M10 T10.3).
- `syncNotificationEvents()` + the code event registry with `variables` (T10.4).
- Pure `interpolate` + sanitizer + Layout wrap + seeded defaults (T10.5).
- `notify(eventKey, context)` enqueue-only core (T10.6) + delivery worker (T10.7).
- `encryptSecret`/`decryptSecret` + `ENCRYPTION_KEY` (T10.1).
- RBAC: add capability **`notifications:manage`** to
  `src/services/authz/capabilities.ts` (mapped to SUPER_ADMIN by default; the
  M9 RBAC test matrix is extended to cover it).
- Ops recipients: a global `ops_notification_emails` Setting (+ reuse
  `lead_notification_emails`) — seeded here, read by the admin-audience events.

## Owner decisions (RESOLVED — "go with your proposals", 2026-08-10)

- **Template editing = hybrid** (fixed shell, sanitized `{{var}}` body).
- **Channels now = SMTP only** (seam ready for more).
- **Admin recipients = global `ops_notification_emails`** (+ lead reuse).
- **Audit→notify = explicit emit** (auto-bridge deferred, IDEA-10.2).

> **Status (2026-08-10): M11 COMPLETE, awaiting merge.** All 5 tasks
> (T11.1–T11.5) landed on `feat/notifications-admin`; gate green. Admins can
> CRUD provider channels (secrets encrypted + masked, connection test +
> test-send), toggle events + bind channel routes, edit/reset/preview templates
> (sanitized + variable-validated), and the **new admin events** — `admin.login.
succeeded/failed` + `order.paid.ops` — close the deferred **T9.3**. Capability
> `notifications:manage` (SUPER_ADMIN-only) guards it all; `ops_notification_emails`
> seeded. New-submission→ops is already delivered by `form.lead_notification`
> (T7.1), so it was not duplicated. **Next: owner push + merge → then M12 (menus).**

## Entry criteria

- [x] M10 merged + green (engine live; all 14 emails on `notify()`).

## Exit criteria (Milestone DoD)

- [ ] An admin can **CRUD named provider configs**, with secrets **encrypted +
      masked**, a **connection test**, and a **test-send to themselves**.
- [ ] An admin can **list events**, **enable/disable** each, **toggle channels**,
      **choose the provider config** per channel, and **test-send** an event.
- [ ] An admin can **edit subject/body** per event (sanitized + variable-checked),
      **preview** safely, and **reset** to default.
- [ ] **New admin events** exist and deliver through the engine: admin login
      success/failure, new paid order, new submission (closes the deferred T9.3).
- [ ] Every `/admin/notifications/*` route is capability-guarded (403/401) +
      audited; secrets never returned/logged.
- [ ] Full green gate; OpenAPI + docs + MCP + memory updated; **no AI trace**.

## Task dependency order

```
T11.1 admin: provider configs CRUD + test/verify ─(deps M10)
T11.2 admin: events + routing + channel toggles ──(deps M10)
T11.3 admin: template edit + reset + safe preview ─(deps T11.2)
T11.4 new admin events (login/order/submission) ──(deps M10; parallel to 11.1–11.3)
T11.5 OpenAPI + full e2e + green gate + docs ─────(deps all)
```

## Effort roll-up

| Task  | Title                                              | Effort |
| ----- | -------------------------------------------------- | ------ |
| T11.1 | Admin API: provider configs CRUD + test/verify     | L      |
| T11.2 | Admin API: events + routing + channel toggles      | M      |
| T11.3 | Admin API: template edit + reset + safe preview    | M      |
| T11.4 | New admin events (login success/fail, order, lead) | M      |
| T11.5 | OpenAPI + full e2e + green gate + docs/MCP         | M      |

_(Full per-task detail follows.)_

---

### T11.1 — Admin API: provider configs CRUD + test/verify `effort:L` · deps: M10

**Goal / why:** Admins register named connections (e.g. an SMTP for
`client@folan.com` and another for `order@folan.com`), test them, and mark a
default — all with secrets safely handled.
**Personas:** 🔒 Security · 🌐 API · 📊 Product · ⚙️ DevOps
**Current state (post-M10):** one seeded default SMTP config exists; there is no
admin surface to manage configs.
**Target state:** `/admin/notifications/channels` CRUD (guarded by
`requireCapability("notifications:manage")`, audited):

- `POST` / `PATCH` accept `{name, type, config}`; **secret fields encrypted**
  (T10.1) on write; validated per type (SMTP: host/port/user/pass/fromEmail…).
- `GET` list/detail **masks secrets** (`pass: "••••"`, never the ciphertext or
  plaintext).
- `PATCH` may set `isDefault` (one default per type; demotes the previous).
- `POST /:id/verify` → runs the provider `verify()` (connection test), returns
  ok/failed without leaking credentials.
- `POST /:id/test` → sends a **test notification to the acting admin's own
  email** through this config.
- `DELETE` blocks if the config is the only enabled route for an enabled event
  (409) or detaches routes safely.

**Affected files:** `src/routes/admin/notification-channels.routes.ts`, controller, `src/services/notifications/channel-admin.service.ts`, repo, schemas, `capabilities.ts` (add `notifications:manage`).
**Acceptance Criteria (AC):**

1. Create with a secret → stored encrypted (DB shows ciphertext, not plaintext);
   read back masks the secret.
2. `verify` on good creds → 200 ok; on bad creds → a safe failure (no secret in
   the response/logs).
3. `test` sends exactly one message to the acting admin via the chosen config
   (asserted through the queue/provider mock).
4. Setting `isDefault` demotes the prior default of that type; at most one remains.
5. Non-`notifications:manage` admin → 403; unauthenticated → 401; every mutation
   is audited.
6. Deleting a config in active use is blocked (409) or safely detaches.

**DoD:** integration tests for AC1–AC6; secrets never returned/logged; the M9
RBAC matrix extended for `notifications:manage`; green gate.
**Test notes:** assert DB ciphertext ≠ plaintext; mask on read; capability matrix
(reuse the M9 RBAC test style).
**Risks:** secret exposure via error messages / audit metadata — assert
redaction; audit stores ids + name only, never config.

---

### T11.2 — Admin API: events + routing + channel toggles `effort:M` · deps: M10

**Goal / why:** The admin's control panel over the registry: see every event,
turn it on/off, enable/disable each channel, and pick which provider config
delivers it.
**Personas:** 📊 Product · 🌐 API · 🔒 Security
**Current state (post-M10):** events are synced to DB rows but nothing is
admin-togglable.
**Target state:** `/admin/notifications/events` (guarded, audited):

- `GET` lists events with label/description/audience, per-channel routing state,
  bound config, and declared variables.
- `PATCH /:key` toggles `isEnabled`.
- `PATCH /:key/channels/:channelType` toggles that channel + sets `channelId`
  (which provider config) + audience — validated against the event's registered
  channels.
- `POST /:key/test` sends a **test of that event to the acting admin** via the
  currently-routed config/channel, using sample/default context.

**Affected files:** `src/routes/admin/notification-events.routes.ts`, controller, `src/services/notifications/event-admin.service.ts`, repo, schemas.
**Acceptance Criteria (AC):**

1. `GET` returns every synced event with its routing + variables.
2. Disabling an event makes a subsequent `notify()` a no-op (end-to-end).
3. Binding a channel to a config routes future sends through it; binding to a
   non-existent/incompatible config → 400.
4. `test` delivers one message to the acting admin using the event's routing.
5. Capability-guarded (403/401) + audited.

**DoD:** integration tests (list, toggle-suppresses-send, bind-routes-send,
test-send, RBAC); green gate.
**Test notes:** reuse the M10 disabled-event assertion end-to-end here through
the HTTP layer.
**Risks:** routing to a disabled/absent config — validate at bind time and
degrade to `SKIPPED` at send time (already covered by the M10 engine).

---

### T11.3 — Admin API: template edit + reset + safe preview `effort:M` · deps: T11.2

**Goal / why:** Give copy to the admins — edit subject/body per event, preview
safely, reset to the seeded default.
**Personas:** 📊 Product · 🔒 Security · 🌐 API
**Current state (post-M10):** copy lives in seeded `NotificationTemplate` rows
(from the code defaults) with no edit surface.
**Target state:** `/admin/notifications/events/:key/templates/:channelType`
(guarded, audited):

- `GET` returns the current subject/body, `isCustomized`, and the event's allowed
  variables (for a UI reference list).
- `PUT` saves subject/body — **sanitized** (T10.5) and **variable-validated**
  (only declared vars) → sets `isCustomized=true`.
- `POST /reset` restores the seeded default (`isCustomized=false`).
- `POST /preview` returns a **rendered preview** from sample context (pure
  render; no send) so the admin sees the result safely.

**Affected files:** `src/routes/admin/notification-templates.routes.ts`, controller, `src/services/notifications/template-admin.service.ts`, repo, schemas.
**Acceptance Criteria (AC):**

1. `PUT` with a valid body persists it and marks customized; the next send uses
   it.
2. A body with an undeclared `{{var}}` or a disallowed tag → 400 (no save).
3. `reset` reverts to the seeded default and clears `isCustomized`.
4. `preview` renders sample context without sending and without executing any
   markup (escaping proven).
5. Capability-guarded (403/401) + audited.

**DoD:** integration tests (save→use, reject undeclared/disallowed, reset,
preview-safe, RBAC); green gate.
**Test notes:** feed a `<script>`/`onclick` body and assert reject; feed an
unknown var and assert 400; assert preview escapes values.
**Risks:** stored-XSS in an email client — the sanitizer + escaping + allowlist
are the guardrails; preview must use the same render path.

---

### T11.4 — New admin events: login success/fail, new order, new submission `effort:M` · deps: M10

**Goal / why:** Closes the deferred **T9.3** and adds the security-relevant admin
login signals — all delivered through the engine (email now, other channels
later with zero code change). Independent of T11.1–T11.3, so it can run in
parallel.
**Personas:** 🔒 Security · 📊 Product · ⚙️ DevOps
**Current state:** ops gets per-form lead emails (T7.1) only; no new-order,
new-submission-to-ops, or admin-login notifications.
**Target state:** register + emit (via `notify()`), seed `ops_notification_emails`:

- `admin.login.succeeded` / `admin.login.failed` (audienceAdmin) from the admin
  auth flow — include ip/user-agent/time context (non-secret).
- `order.paid.ops` (audienceAdmin) from the Stripe webhook paid path — alongside
  the customer confirmation.
- `submission.created.ops` (audienceAdmin) — settle the T7.1 path onto the global
  `ops_notification_emails` fallback.
  All best-effort (never block the primary flow), deduped, suppressed when no
  recipients/disabled.

**Affected files:** admin auth service/controller, `checkout/stripe-webhook.service.ts`, `form-submission.service.ts`, new `*.events.ts` + default templates, settings seed.
**Acceptance Criteria (AC):**

1. A successful/failed admin login emits its event to ops (asserted via the queue
   mock), carrying non-secret context only.
2. A paid-order webhook emits `order.paid.ops` in addition to the customer email;
   a replayed webhook does not double-notify (dedupe).
3. A new submission notifies ops via the global fallback when set; none when
   unset — and the primary flow still succeeds either way.
4. Each new event is admin-togglable + editable like the rest (via T11.2/T11.3).
5. No admin event blocks or fails its host action (login/payment/submission).

**DoD:** integration tests per event (emit, dedupe, unset→none, non-blocking);
green gate.
**Test notes:** assert the login events don't leak the password/argon2 hash;
reuse the webhook-replay idempotency assertion.
**Risks:** login-failure events as a spam/oracle vector — rate-limit/aggregate is
IDEA-10.6; for M11 keep them simple + non-blocking.

---

### T11.5 — OpenAPI + full e2e + green gate + docs/MCP `effort:M` · deps: all

**Goal / why:** Document and prove the whole admin surface, then close the
notifications program.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Target state:** Swagger for every `/admin/notifications/*` route (tag
`admin-notifications`), `docs.test.ts` asserts the new tags/paths + cookieAuth
security; a full e2e: create SMTP config → verify → route an event → edit its
template → trigger the domain action → assert a delivery row + rendered content →
disable the event and assert suppression → a new-admin-event flow. Docs
(`README`, this doc), MCP doc 17, and memory updated → program done.
**Acceptance Criteria (AC):**

1. `/docs` documents all new routes with summaries + the error component; the
   docs test asserts them + their cookieAuth security.
2. The e2e covers config→route→template→trigger→deliver→disable + a new admin
   event, deterministically.
3. Full green gate; docs + MCP + memory updated; no AI trace.

**DoD:** green gate; docs/MCP updated; then push + merge (owner authorizes).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-10.1: Second live provider (Telegram / Resend / Postmark).** · next · M.
- **IDEA-10.2: Auto audit→notify bridge** (templated `recordAudit` → notify). ·
  later · M.
- **IDEA-10.5: Delivery dashboard + failure-rate alerts** over
  `NotificationDelivery`. · later · M.
- **IDEA-10.6: Login-failure throttling/aggregation** to avoid alert spam +
  account-enumeration signals. · next · S.
- **IDEA-10.7: Localized templates** (per-locale subject/body) once i18n lands. ·
  later · M.

## Risks & open questions

1. **Secret exposure** through admin reads / audit / errors — masking +
   redaction + audit-stores-ids-only are the guardrails (T11.1).
2. **Stored-XSS** via editable HTML bodies — sanitizer + escaping + allowlist +
   same-render preview (T11.3).
3. **Login-failure alert spam / enumeration** — kept simple + non-blocking in
   M11; throttling is IDEA-10.6.
4. **RBAC coverage** — the M9 role matrix is extended for `notifications:manage`
   so a restricted admin can't reach these routes.
