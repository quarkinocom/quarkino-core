# Milestone M7 — Leads & Newsletter completion (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). No feature code until the
> owner approves. This milestone **completes** an already-built, working
> form-builder + newsletter — it does not rebuild them.

## Recap

- **Goal (from → to):** The **form-builder is done and live** (dynamic field
  defs + forms + submissions + admin inbox + replies + ack emails + FILE upload
  - CSV export), and the **`concierge`** and **`contact-us`** forms are
    already **seeded & PUBLISHED** with rich fields (`prisma/seed.ts` → `seedForms`).
    The **newsletter** double opt-in is also live (`subscribe`/`confirm`, sources
    FOOTER/CHECKOUT/REGISTRATION/ADMIN). What's **missing** to call "Leads &
    Newsletter" complete: (1) a concierge submission is a **lead nobody in ops is
    told about** — only the submitter gets an ack; (2) submissions have no
    **triage status** (only `isRead`), so ops can't run a lead pipeline; (3) the
    **`JOURNAL`** newsletter source the roadmap calls for doesn't exist; (4) there's
    **no unsubscribe** (a GDPR gap — the project operates in Italy); (5) ops has
    **no way to see/segment/export** newsletter subscribers.
- **Effort:** ~1–1.5 weeks (6 tasks, mostly small — this is a completion pass).
- **Depends on:** the form-builder (M9-era, built), the newsletter service
  (built), the settings store (M4), `src/utils/csv.ts` (M4/T4.16), the
  transactional-email queue + `render.tsx` template map.

## Grounding (verified in code, 2026-08-10)

- **Form-builder — built.** `Form{slug,title,status,ackSubject/Headline/Body,
honeypotKey}` + `FormField`/`FormFieldDefinition` + `FormSubmission{userId?,
contactName/Email/Phone,valuesJson,isRead,ip,ua}` + `FormSubmissionReply`.
  Public `GET /forms/:slug`, `POST /forms/:slug` (`submitForm` — guest+auth,
  validation, honeypot, ack email), `POST /forms/:slug/upload/:fieldKey`.
  Admin `/admin/form-fields`, `/admin/forms`, `/admin/submissions` (list/filter
  by `formSlug`+`isRead`, detail, mark-read, reply→email) + CSV export.
- **Concierge lead form — seeded & PUBLISHED** (`prisma/seed.ts:169 seedForms`):
  `concierge` with `full_name,email,phone,budget_range,preferred_brand,
preferred_color,preferred_item_type,purchase_occasion,message`; `contact-us`
  with `full_name,email,phone,message`. Upsert-by-slug (never clobbers edits).
- **`submitForm` (`src/services/form-submission.service.ts`)** enqueues **only**
  the submitter ack (`form-submission-ack`); **no ops notification.**
- **`FormSubmission`** has `isRead` **only** — no status/pipeline column.
  `@@index([formId, isRead, createdAt])`.
- **Newsletter (`src/services/newsletter.service.ts`)** — `subscribe({email,
source})` (existing-user → instant subscribe + `setMarketingConsent`; new email
  → PENDING + double-opt-in link), `confirm(token)`. `NewsletterSource =
FOOTER|CHECKOUT|REGISTRATION|ADMIN` (**no `JOURNAL`**). **No unsubscribe.**
  **No admin newsletter routes** (subscribe/confirm are the only ones).
- **Reuse:** `transactionalEmailQueue` + `transactionalEmailJobId`; `render.tsx`
  `EmailTemplateDataMap`; `recordAudit` (`AuditAction`/`AuditTargetType`);
  `src/utils/csv.ts` RFC-4180 helpers; the settings store for config.

## ⭐ Owner decisions needed before coding (open questions)

1. **Lead-notification recipients (T7.1).** Where do "email ops on a new lead"
   addresses live — a **per-form column** `Form.notifyEmails String[]` (concierge
   → sales, contact → support; most flexible, needs a migration + admin form CRUD
   field) **or** a single global **setting** `lead_notification_emails` (group
   `notifications`; simplest)? _Proposed: per-form column with a global setting
   fallback._
2. **Lead status set (T7.2).** What pipeline states? _Proposed:_
   `NEW → IN_PROGRESS → CLOSED` (+ `ARCHIVED`?) as a `FormSubmissionStatus` enum.
   Keep `isRead` as-is (orthogonal). Confirm the exact labels.
3. **Unsubscribe (T7.4).** In scope for M7 as a GDPR requirement (Italy)? _Proposed:
   yes_ — a public one-click token link + a `/newsletter/unsubscribe` endpoint,
   setting `consentStatus = UNSUBSCRIBED` (+ clear user marketing consent).
4. **Concierge → newsletter opt-in.** Should the concierge form offer a "keep me
   updated" opt-in that subscribes with a `CONCIERGE`/`JOURNAL` source? _Proposed:
   defer_ (candidate IDEA-7.1) unless you want it now.

## Entry criteria

- [ ] M6 merged + green (done — MR !19 @ `6be1296`).
- [ ] Owner has answered the 4 decisions above.

## Exit criteria (Milestone DoD)

- [ ] A concierge/contact submission **notifies ops** (per the chosen recipient
      source) with the lead's details, in addition to the submitter ack.
- [ ] Ops can **triage leads by status** in the admin inbox (filter + transition),
      not just read/unread.
- [ ] The **journal** newsletter opt-in is a first-class **`JOURNAL`** source,
      end to end (subscribe → confirm → attributed).
- [ ] A subscriber can **unsubscribe** via a tokenized link (GDPR), idempotently.
- [ ] Admin can **list + filter + CSV-export** newsletter subscribers.
- [ ] Full green gate; `/docs` documents every new route; docs + MCP + memory
      updated; **no AI trace**.

## Task dependency order

```
T7.1 lead notifications ─┐
T7.2 lead status pipeline ┼─ (both touch submissions; independent of each other)
T7.3 JOURNAL source ──────┤
T7.4 newsletter unsubscribe┤
T7.5 admin newsletter list + export
T7.6 OpenAPI + e2e + gate + docs  ◀── all
```

## Effort roll-up

| Task | Title                                            | Effort |
| ---- | ------------------------------------------------ | ------ |
| T7.1 | Lead notifications to ops (new-submission email) | M      |
| T7.2 | Lead status pipeline (triage in the admin inbox) | M      |
| T7.3 | `JOURNAL` newsletter source (wire end to end)    | S      |
| T7.4 | Newsletter unsubscribe (GDPR, tokenized)         | M      |
| T7.5 | Admin newsletter subscribers list + CSV export   | M      |
| T7.6 | OpenAPI + full e2e + green gate + docs           | M      |

---

### T7.1 — Lead notifications to ops `effort:M` · deps: none (decision 1)

**Goal / why:** A concierge lead that only thanks the customer is a lead lost —
ops must be told, with the lead's details, the moment it arrives.
**Personas:** 📊 Product · 🔒 Security · 🌐 API · ⚙️ DevOps
**Current state:** `submitForm` enqueues only the submitter `form-submission-ack`.
**Target state:** on a successful (non-honeypot, valid) submission, also enqueue a
**`form-lead-notification`** email to the configured recipients (per decision 1:
`Form.notifyEmails[]` and/or a `lead_notification_emails` setting) containing the
form title, submitter name/email/phone, and the submitted values (safe render).
Deduped per submission; never blocks or fails the submission if recipients are
unset (just skip). New template registered in `render.tsx`.
**Affected files (likely):** `src/services/form-submission.service.ts`,
`src/lib/email/templates/FormLeadNotificationEmail.tsx` + `render.tsx`, (if
per-form) `prisma/schema.prisma` + `form.repository.ts` + form admin
schemas/service, `prisma/seed.ts` (seed concierge recipients), settings seed.
**Acceptance Criteria (AC):**

1. A valid submission to a form with recipients configured enqueues exactly one
   `form-lead-notification` to those recipients (asserted via the queue mock).
2. A honeypot-tripped or invalid (422) submission enqueues **no** notification.
3. A form with **no** recipients configured still succeeds and simply sends no
   notification (no error).
4. The notification includes the submitter's name/email/phone + values; it is
   **not** sent to the submitter, and the ack still goes to the submitter.
5. Recipient addresses are validated; a malformed configured address is skipped
   (logged), never a 500.
   **DoD:** unit/integration tests (recipients set/unset, honeypot, invalid, ack
   still fires) + a render test for the template; green gate; audited if per-form
   recipients are editable via admin.
   **Test notes:** assert the queue mock’s calls (ack vs notification), honeypot path.
   **Risks:** leaking a lead to the wrong inbox — recipients come only from
   trusted config (settings/admin), never from the submission payload.

---

### T7.2 — Lead status pipeline `effort:M` · deps: none (decision 2)

**Goal / why:** Turn read/unread submissions into a workable **lead pipeline** so
ops can track a concierge request from arrival to close.
**Personas:** 📊 Product · 🗄️ Data · 🌐 API · 🔒 Security
**Current state:** `FormSubmission` has `isRead` only.
**Target state:** `enum FormSubmissionStatus { NEW, IN_PROGRESS, CLOSED }` (+
`ARCHIVED` per decision 2) + `status` column (default `NEW`) + migration + index.
Admin `PATCH /admin/submissions/:id/status { status }` (audited, event-like),
list **filter by status**, and the status in the submission DTOs. `isRead`
stays independent.
**Affected files:** `prisma/schema.prisma`, `src/repositories/form-submission.repository.ts`,
`src/services/form-submission-admin.service.ts`, `src/controllers/form-submission.controller.ts`,
`src/routes/admin/submissions.routes.ts`, `src/models/form-submission.{schemas,types}.ts`.
**Acceptance Criteria (AC):**

1. A new submission is `status = NEW`; the DTO exposes it.
2. `PATCH …/status` moves a submission to a valid status (audited); an invalid
   status → 400; an unknown id → 404.
3. `GET /admin/submissions?status=NEW` filters correctly and paginates; combining
   `status` + `formSlug` + `isRead` works together.
4. Replying/marking-read does not change `status` (orthogonal), and vice-versa.
   **DoD:** integration tests (default, transition + audit, filter, orthogonality)
   - migration; green gate.
     **Risks:** migration on an existing table — default `NEW` backfills cleanly.

---

### T7.3 — `JOURNAL` newsletter source `effort:S` · deps: none (decision aligned w/ roadmap)

**Goal / why:** The roadmap explicitly wants the journal opt-in attributed to its
own source so ops can segment journal readers.
**Personas:** 🗄️ Data · 🌐 API · 📊 Product
**Current state:** `NewsletterSource = FOOTER|CHECKOUT|REGISTRATION|ADMIN`.
**Target state:** add **`JOURNAL`** to the enum (+ migration), accept it in the
`POST /newsletter/subscribe` body schema (`newsletter.schemas.ts` enum + example),
and thread it through unchanged (`subscribe` already takes `source`).
**Affected files:** `prisma/schema.prisma`, `src/models/newsletter.schemas.ts`,
docs/example, `src/generated/prisma` (regenerated).
**Acceptance Criteria (AC):**

1. `POST /newsletter/subscribe { email, source: "JOURNAL" }` persists the
   subscriber with `source = JOURNAL` (pending or subscribed per existing rules).
2. An unknown `source` value is rejected by the schema (400).
3. Existing sources still work unchanged (no regression).
   **DoD:** integration test for the JOURNAL path + schema-reject test; migration;
   green gate.
   **Risks:** enum migration ordering — additive, safe.

---

### T7.4 — Newsletter unsubscribe (GDPR) `effort:M` · deps: none (decision 3)

**Goal / why:** Operating in Italy, a one-click **unsubscribe** is a legal
must-have and completes the opt-in ↔ opt-out lifecycle.
**Personas:** 🔒 Security · 🗄️ Data · 🌐 API · 📊 Product
**Current state:** subscribe + confirm only; `NewsletterConsentStatus` has no
UNSUBSCRIBED path exposed; no endpoint.
**Target state:** a tokenized unsubscribe: every marketing email carries an
unsubscribe link (`{PUBLIC_APP_URL}/newsletter/unsubscribe/:token`), and
`GET/POST /newsletter/unsubscribe/:token` sets `consentStatus = UNSUBSCRIBED`
(+ clears the linked user's marketing consent), then redirects to a branded page
(mirroring `confirm`'s outcome→redirect). Idempotent (a second click is still
"unsubscribed", not an error). Confirm whether `UNSUBSCRIBED` already exists on
`NewsletterConsentStatus` or needs adding (migration).
**Affected files:** `prisma/schema.prisma` (if enum value missing),
`src/services/newsletter.service.ts`, `src/repositories/newsletter-subscriber.repository.ts`,
`src/routes/newsletter.routes.ts`, `src/controllers/newsletter.controller.ts`,
`src/lib/email/templates/*` (add unsubscribe link to the footer).
**Acceptance Criteria (AC):**

1. A valid unsubscribe token sets `consentStatus = UNSUBSCRIBED` and (if linked)
   clears the user's marketing consent; redirects to the branded "unsubscribed"
   page.
2. Re-clicking the same link is idempotent (still unsubscribed, no error).
3. An invalid/unknown token → the branded "invalid" outcome (no 500).
4. A previously unsubscribed email that re-subscribes goes back through the normal
   opt-in (no silent re-subscribe).
   **DoD:** integration tests (valid, idempotent replay, invalid, re-subscribe) +
   the link present in a rendered marketing email; green gate.
   **Risks:** token reuse — the unsubscribe token can be long-lived (unlike confirm)
   but must be unguessable (hashed, like the confirm token).

---

### T7.5 — Admin newsletter subscribers list + CSV export `effort:M` · deps: T7.3, T7.4

**Goal / why:** Ops needs to see, segment, and export the subscriber base
(by source/status) — today there's no admin visibility at all.
**Personas:** 🌐 API · 🔒 Security · ⚙️ DevOps · 📊 Product
**Current state:** no `/admin/newsletter` surface.
**Target state:** admin-guarded `GET /admin/newsletter/subscribers` (filter by
`source` + `consentStatus`, paginate; safe DTO — email, source, status, dates)
and `GET /admin/newsletter/subscribers/export` → text/csv (reuse
`src/utils/csv.ts`; safe columns, no tokens). New route/controller/service +
repo query. Swagger tag `admin-newsletter`.
**Affected files:** `src/routes/admin/newsletter.routes.ts` (new) + register in
`src/routes/admin/index.ts`, `src/controllers/admin-newsletter.controller.ts`,
`src/services/newsletter-admin.service.ts`, `src/repositories/newsletter-subscriber.repository.ts`,
`src/models/newsletter.{schemas,types}.ts`, `swagger.plugin.ts`.
**Acceptance Criteria (AC):**

1. ADMIN-only (401/403); list paginates and filters by `source` and
   `consentStatus` (incl. the new `JOURNAL`/`UNSUBSCRIBED`).
2. The export streams RFC-4180 CSV with safe columns only (**never** the
   confirmation/unsubscribe token hashes).
3. An empty/invalid filter returns an empty page (200), never an error.
   **DoD:** e2e (guards, filter, export columns/CSV-safety); Swagger tag; green
   gate.
   **Risks:** exporting PII — admin-only + minimal columns; GDPR-aligned.

---

### T7.6 — OpenAPI + full e2e + green gate + docs `effort:M` · deps: all

**Goal / why:** Close the milestone: document everything and prove the two flows
end to end.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Target state:** Swagger tags (`admin-newsletter`) + summaries on every new
route; extend `test/integration/docs.test.ts` to assert the new tags + paths
(`/admin/submissions/{id}/status`, `/newsletter/unsubscribe/{token}`,
`/admin/newsletter/subscribers`, `…/export`). Two e2e flows: **(a) lead** —
submit concierge → ops notified + submitter ack + status NEW → admin transitions
status; **(b) newsletter** — subscribe `JOURNAL` → confirm → admin list/export →
unsubscribe (idempotent). Docs (`README`, this doc) + MCP + memory marked done;
roadmap → M8 next.
**Acceptance Criteria (AC):**

1. `/docs` lists every new route with a summary + the error component; the docs
   test asserts the new tags + key paths.
2. Both e2e flows pass deterministically (email queue mocked).
3. Full green gate; docs + MCP + memory updated; **no AI trace**.
   **DoD:** green gate; docs/MCP updated; then push + merge (glab MR like !19).

---

## Delivery notes (2026-08-10) — M7 DONE, T7.1–T7.6 on `feat/leads-and-newsletter`

All six tasks shipped, per-task committed, **581 tests green** (lint + typecheck +
build + prettier + tests). Owner approved the proposed decisions (per-form
recipients + global fallback; NEW/IN_PROGRESS/CLOSED/ARCHIVED; unsubscribe in
scope; concierge opt-in deferred = IDEA-7.1). Highlights & notes:

- **Lead notifications (T7.1):** `Form.notifyEmails[]` (validated, admin CRUD) with
  a global `lead_notification_emails` setting fallback; `FormLeadNotificationEmail`
  to ops in addition to the submitter ack; skipped when unset, never on
  honeypot/invalid.
- **Lead status (T7.2):** `FormSubmissionStatus` (default NEW), `PATCH
/admin/submissions/:id/status` (audited `submission.status_change`), list filter,
  status added to the CSV export. Orthogonal to `isRead`.
- **`JOURNAL` source (T7.3):** enum + subscribe schema. **Note:** `/newsletter/
subscribe` is rate-limited `max:5/10min`; the suite shares one client IP, so the
  unknown-source rejection is asserted at the schema level, not via a 6th POST.
- **Unsubscribe (T7.4):** durable **hashed** `unsubscribeToken` (not consumed →
  idempotent), branded redirect, clears the linked account's marketing consent,
  link in the confirmation email; re-subscribe goes back through double opt-in.
- **Admin newsletter (T7.5):** list (filter source + consent status) + CSV export;
  **never** exposes token hashes (asserted). Tag `admin-newsletter`.
- **Closer (T7.6):** docs test asserts the new tag + 4 paths; a two-flow M7 e2e
  (`m7-e2e.test.ts`) covers lead→notify→triage and journal opt-in→confirm→
  list/export→unsubscribe.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-7.1: Concierge → newsletter opt-in** — a "keep me updated" checkbox on
  the concierge form that subscribes with a `CONCIERGE`/`JOURNAL` source. · M7/M8 ·
  small.
- **IDEA-7.2: Lead assignment / owner** — assign a lead to a specific admin;
  belongs with M9 RBAC. · M9 · small–medium.
- **IDEA-7.3: Admin new-order/new-submission dashboard notifications** (in-app,
  not just email) — M9 Ops. · M9 · medium.
- **IDEA-7.4: Spam/rate hardening on public submit** beyond the honeypot
  (per-IP throttle, timing checks). · M9 · small.
- **IDEA-7.5: Double opt-in analytics** (open/confirm rates by source). · later ·
  small.

## Risks & open questions

1. **Recipient source (T7.1)** — per-form column vs global setting: see decision 1.
2. **Status labels (T7.2)** — confirm the exact set: see decision 2.
3. **Unsubscribe in scope (T7.4)** — GDPR says yes; confirm: see decision 3.
4. **`UNSUBSCRIBED` enum value** — RESOLVED: `NewsletterConsentStatus` already
   has `PENDING|SUBSCRIBED|UNSUBSCRIBED`, so T7.4 needs **no** enum migration —
   only the tokenized endpoint + the email footer link (a token column may be
   reused/added on the subscriber; verify at task start).
5. **Concierge opt-in (IDEA-7.1)** — include now or defer: see decision 4.
