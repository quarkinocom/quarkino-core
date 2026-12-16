# Milestone M22 — Case engine (پرونده) — a generic, reusable per-user record (task breakdown)

> STATUS: ✅ DONE — all 7 tasks (T22.1–T22.7) built + committed + green on branch `feat/user-case`. Approved 2026-08-14; D1–D7 + Q-A (WS via @fastify/websocket + Redis pub/sub) + Q-B (dashboard_announcement content type) locked.
> Phase B (Platform / Admin). Follows **M21 — Admin-panel enablement** (merged, MR !35).

## Recap — goal (from → to), effort, deps

**Goal.** Build a **generic, white-label "Case" engine** — a per-user record attached to any
**case-enabled content type** — with **per-type dynamic fields** (reusing the form-builder), **document
upload + admin review**, an **in-app + WebSocket notification feed**, **saved articles**, a
**profile-completion** signal, and a **dashboard composite** — plus the admin **CRM** to review cases
and documents, wired into the M21 admin surfaces.

**⚠️ The owner's framing (D1):** this is **not** an immigration-specific "Application". A **content type**
is flagged **case-enabled**, and a user opens a **Case** against an entry of that type, filling a
**per-type custom form** whose fields _are_ that user's record/profile for that type. Immigration
"پرونده" is one configured instance; a different white-label project might enable it on "Course" or
anything else. **Nothing case-specific is hard-coded** — types, statuses, required docs, and guest
access are all **configuration**, changeable without a migration.

**From.** A customer today has only a profile + address book (M4) and orders (M6). No case/record
concept, no document review, no in-app notifications, no saved articles. The second client's `/dashboard` is
fully mocked (front spec §5).

**To.** A generic case lifecycle: a user opens a case for a case-enabled entry → fills the **type's**
dynamic form (reusing M9 `Form` + `validateSubmission`) → uploads typed documents (reusing the M18
Asset/RAW pipeline, **privately owned, signed short-lived downloads**) → submits → an officer moves it
through a **configurable** status set and reviews documents, each transition appending a **timeline**
event and firing an **in-app (WS + REST) + email** notification. Admin gets `/admin/cases` CRM under a
new `cases:manage` capability, and the `cases` / `case_documents` resources plug into M21 navigation,
search, saved-views, bulk actions, and dashboard widgets.

**Effort.** 7 tasks (M/M/L/L/L/L/M). **Deps:** M4 profile/User + `fastify.authenticate`, M9
form-builder (`Form`/`FormField`/`FormFieldDefinition` + `validateSubmission`), M14 content-type config

- relations, M18 Asset/RAW + admin-editable MIME allow-list + `DownloadGrant` (signed single-use),
  M10 `notify()`, M9 RBAC, M21 admin-resources/registries. **New dep (owner-approved):**
  `@fastify/websocket` (live notification stream).

## Entry criteria

- `main` green at M21 merge (208 files / 1172 tests); branch `feat/user-case` off `main`.
- Reuse verified: `validateSubmission` (`src/services/form/validation.ts`), customer routes behind
  `fastify.authenticate`, Asset RAW + `media_document_allowed_mime` + `DownloadGrant` (M18),
  content-type `config` blob + admin config validation (M14/M15), `notify()`, M21 `admin-resources.ts`.

## Locked decisions (owner, 2026-08-14)

- **D1 — Generic & reusable:** a **content-type feature toggle** (`config.case`) turns any type into a
  case type. The model + code are named generically (`Case`, not `Application`); the immigration پرونده
  is a seeded configuration. (Aligns with M23 white-label feature toggles.)
- **D2 — Configurable statuses (no hard-code):** status is a **string** validated against the type's
  configured status set (`config.case.statuses`, with `initial`/`terminal` + optional transitions). A
  sensible **default flow is seeded** (`draft → submitted → under_review → needs_info → approved →
rejected → finalized`) but is **editable in the panel without a migration**.
- **D3 — In-app notifications = feed + WebSocket + REST fallback:** a clean `UserNotification` store; a
  **WS stream** pushes live, and a **REST feed** is the fallback fetch when the socket can't connect.
- **D4 — Guest tracking is configurable** (`config.case.guestTracking`): some case types allow a
  code+email public status lookup, others require login.
- **D5 — `cases:manage`** granted to **SUPPORT + SUPER_ADMIN** (grantable to more later).
- **D6 — In M22:** SavedArticle + ProfileCompletion **+ a `/me/dashboard` composite** (case summary,
  unread notifications, saved count, completion, an **announcements slideshow**, and **contextual FAQ**
  — both reusing existing content, near-free). **Testimonial submission deferred to M24/M26 UGC.**
- **D7 — Document security is paramount (legal exposure):** private per-case ownership; **signed,
  short-lived, single-use** download tokens (reuse the M18 `DownloadGrant` pattern); never the public
  `/media` proxy; forced-attachment + nosniff; **every document access is audited**; assetId never
  exposed to the client; rely on storage-level encryption (S3 SSE). Best-practice hardening throughout.

## Exit criteria = Milestone DoD (expanded)

- [ ] A user opens a case for a case-enabled entry, fills the **type-specific** dynamic form (shared
      validator), uploads/sees/deletes documents, submits, and tracks status + timeline — strictly own.
- [ ] Statuses/required-docs/guest-access are **configuration** on the content type, editable in the
      panel; changing them needs **no migration**.
- [ ] An officer (`cases:manage`) lists/filters/assigns cases, changes status (→ timeline + notify),
      requests info, and approves/rejects documents with a note.
- [ ] Notifications reach the user **live over WS** and **via a REST feed fallback**, plus email.
- [ ] Documents are private (owner or `cases:manage`), served only via a **signed single-use** link,
      forced-attachment, audited, never via `/media`.
- [ ] `cases` + `case_documents` are first-class M21 resources (nav+badges, search, saved-views, bulk,
      widgets).
- [ ] Full green gate, OpenAPI + `docs.test`, full e2e, README/MCP/memory, **no AI attribution**.

## Task dependency order

```
T22.1 (Case model + repos + cases:manage)
   └─► T22.2 (content-type case config: toggle + form + statuses + required docs + resolve/validate)
          └─► T22.3 (customer case API /me/cases)
                 ├─► T22.4 (documents: upload + signed download + review, hardened)
                 └─► T22.5 (in-app feed + WS stream + saved articles + completion + /me/dashboard)
   T22.6 (admin CRM + assignment + wire cases/case_documents into M21)  ◄── needs T22.3/T22.4
   T22.7 (seed + settings + OpenAPI + e2e + close-out) ◄── all
```

## Effort roll-up

| Task  | Title                                                                                                   | Effort |
| ----- | ------------------------------------------------------------------------------------------------------- | ------ |
| T22.1 | Generic `Case` model + repos + `cases:manage` capability                                                | M      |
| T22.2 | Content-type **case config** (toggle + form + configurable statuses + required docs) + resolve/validate | M      |
| T22.3 | Customer case API (`/me/cases`: create/submit/list/get/update) + configurable guest tracking            | L      |
| T22.4 | Case documents — upload + **signed single-use download** + admin review (hardened, audited)             | L      |
| T22.5 | In-app feed + **WebSocket stream** + REST fallback + saved articles + completion + `/me/dashboard`      | L      |
| T22.6 | Admin CRM + **officer assignment** + wire `cases`/`case_documents` into M21 surfaces                    | L      |
| T22.7 | Seed (immigration config) + settings + OpenAPI + docs-test + full e2e + green gate + close-out          | M      |

---

### T22.1 — Generic `Case` model + repos + capability `effort:M` · deps: none

**Goal / why:** The reusable foundation — generically named tables (no immigration terms) and the admin
capability.

**Personas:** 🏗️ Architect · 🗄️ Data · 🔒 Security · 🧭 Product.

**Target state (proposed, generic + config-driven — no status enum):**

```
Case {
  id, userId (User Cascade),
  contentTypeId (→ ContentType),          // the case-enabled type
  entryId String?,                        // the chosen entry (e.g. a program) — nullable
  status String @default("draft"),        // validated against config.case.statuses (D2)
  trackingCode String @unique,
  data Json @default("{}"),               // the per-type custom form = the user's record/profile
  submittedAt DateTime?, createdAt, updatedAt
  @@index([userId, status]) @@index([contentTypeId, status]) @@index([status])
}
CaseEvent { id, caseId (Cascade), type String, fromStatus String?, toStatus String?,
            note String?, actorId String?, metadata Json?, createdAt @@index([caseId, createdAt]) }
CaseDocument { id, userId (Cascade), caseId String? (SetNull), type String,
               assetId String (→ Asset), status String @default("pending"),
               reviewerNote String?, reviewedById String?, reviewedAt DateTime?, createdAt
               @@index([userId]) @@index([caseId, status]) }
UserNotification { id, userId (Cascade), kind String, title String, body String,
                   data Json?, readAt DateTime?, createdAt @@index([userId, readAt, createdAt]) }
SavedArticle { id, userId (Cascade), entryId (→ Entry), createdAt @@unique([userId, entryId]) }
```

(Statuses/doc-statuses are **strings**, not enums, so a project customizes them via config without a
migration — D2. A small seeded default set backs them.)

**Sub-tasks:**

- [ ] 5 models + migration (hand-authored SQL; deploy+generate; no drift).
- [ ] Repos under `src/repositories/case/*` (own-scoped/status-scoped/indexed).
- [ ] `cases:manage` capability → SUPPORT + SUPER_ADMIN (RBAC matrix + tests).
- [ ] Config-driven `trackingCode` generator (prefix from config/Settings, collision-safe retry).

**Acceptance Criteria:**

1. Migration applies, no drift; deleting a user cascades cases/documents/notifications/saved (GDPR).
2. `trackingCode` unique + prefix-configurable; a collision retries, never 500s.
3. `cases:manage` is real; SUPER_ADMIN + SUPPORT hold it, others don't.
4. No column encodes a fixed status list (statuses live in config) — verified by schema review.
5. Every repo read is user-/status-/type-scoped and index-backed.

**DoD:** models + migration + repos + capability with coverage; no drift; no AI trace.

---

### T22.2 — Content-type **case config** + form + configurable statuses + required docs `effort:M` · deps: T22.1

**Goal / why:** The heart of the generic design (D1/D2) — turning a content type into a case type is
**pure configuration**, and the per-type form reuses the form-builder (owner ask #11).

**Personas:** 🏗️ Architect · 🧭 Product · 🔒 Security.

**Current state:** Content types carry a `config` blob (M14/M15 attach `specFormKey`, `reverseRelations`).
`validateSubmission` already validates form payloads (M9).

**Target state:** A `config.case` block on the content type:

```
config.case = {
  enabled: boolean,
  label?: string,                     // e.g. "پرونده مهاجرت"
  formSlug?: string,                  // a form-builder Form (per-entry override allowed)
  statuses: string[],                 // the allowed set (D2)
  initialStatus: string, terminalStatuses: string[],
  transitions?: Record<string,string[]>,   // optional guided flow; default = any→any within the set
  requiredDocTypes?: { key: string; label: string }[],
  guestTracking?: boolean             // D4
}
```

`resolveCaseConfig(entry)` merges entry-override → type default; `validateCaseData(config, data)` wraps
`validateSubmission`; `assertStatusAllowed`/`assertTransition` enforce the configured set/flow. A public
`GET /content/:type/:slug/case-form` returns the resolved form + status labels + required-doc checklist
so the frontend renders the dynamic fields.

**Sub-tasks:**

- [ ] Accept + validate `config.case` on content-type edit (form exists, statuses non-empty, initial ∈
      statuses, transitions reference known statuses).
- [ ] `resolveCaseConfig` (entry-override → type default) + `validateCaseData` (reuse `validateSubmission`).
- [ ] Status guards (`assertStatusAllowed`, `assertTransition`) driven by config.
- [ ] Public case-form read (field defs + statuses + required docs), cached + ETag.

**Acceptance Criteria:**

1. Flagging a type case-enabled with a `formSlug` + `statuses` makes it a case type; a bad `formSlug`
   or `initialStatus ∉ statuses` → 400 at config time.
2. `validateCaseData` returns a per-field 422 for a missing required field; a valid payload passes.
3. A configured transition is enforced (illegal move → 409); with no `transitions`, any status in the
   set is reachable (but never one outside it).
4. Public case-form read exposes only field defs + labels + required-doc checklist (no internal ids).
5. Changing statuses/required-docs in config takes effect immediately with **no migration**.

**DoD:** config-validation + resolve + validate + guards + public read covered (unit + integration);
reuses `validateSubmission`; no AI trace.

---

### T22.3 — Customer case API (`/me/cases`) `effort:L` · deps: T22.2

**Goal / why:** The user-facing lifecycle — open, fill, submit, track — own-scoped, plus configurable
guest tracking (D4).

**Personas:** 🧭 Product · 🔒 Security (ownership) · 🎨 Frontend-contract · 🔔 Notifications.

**Target state:** Under `fastify.authenticate`: `POST /me/cases` (pick a case-enabled entry → resolve
config → validate `data` → create at `initialStatus`), `PATCH /me/cases/:id` (edit `data` while in a
pre-submit status), `POST /me/cases/:id/submit` (→ next status per config, mint `trackingCode`, append
event, notify user + ops), `GET /me/cases` + `GET /me/cases/:id` (own only, with timeline + resolved
entry title + document summary). Public **`POST /cases/track`** (trackingCode + email → status +
timeline) **only when the type's `guestTracking` is enabled**, else 404/authenticated-only.

**Sub-tasks:**

- [ ] `/me/cases` controller/service/routes/schemas; ownership guard on every op (foreign id → 404).
- [ ] Eligibility: only a case-enabled entry can open a case (else 400).
- [ ] Status guards from config (edit only pre-submit; submit only from an allowed status).
- [ ] Configurable public `POST /cases/track`; `case.submitted` (user) + `case.submitted.ops` events.

**Acceptance Criteria:**

1. Create → `initialStatus` with validated `data`; invalid `data` → 422; a non-case entry → 400.
2. Submit mints a unique `trackingCode`, advances per config, appends a timeline event, notifies once.
3. Editing `data` after submit (non-editable status) → 409; a foreign case id → 404.
4. `POST /cases/track` works for a `guestTracking:true` type (correct code+email → status+timeline;
   wrong pair → 404) and is disabled for a `guestTracking:false` type.
5. Detail returns timeline (newest-first) + resolved entry title + doc summary, own-scoped.

**DoD:** lifecycle + ownership + guest-tracking-toggle covered by integration; no AI trace.

---

### T22.4 — Case documents: hardened upload + signed download + review `effort:L` · deps: T22.3

**Goal / why:** The document flow the owner flagged as **legally sensitive** — maximum-security private
storage, a required-docs checklist, and admin review.

**Personas:** 🔒 Security (primary) · 🧭 Product · 🗄️ Data · 🔔 Notifications.

**Current state:** M18 gives Asset RAW upload + admin-editable MIME allow-list + forced-attachment +
the `DownloadGrant` single-use signed pattern — but only for public/lead album downloads.

**Target state (D7 — best-practice hardening):** A user uploads a typed document for their case
(reusing the M18 RAW pipeline + `media_document_allowed_mime` + size cap + magic-byte sniff), sees a
**checklist** of the type's required doc types, and deletes an own `pending` doc. Download is **never a
static URL**: `POST …/documents/:docId/download-token` mints a **short-lived, single-use, IP-bound
signed grant** (reuse `DownloadGrant`), then `GET …/download?token=…` streams forced-attachment +
nosniff to the **owner or a `cases:manage` admin only**. **Every document view/download and every
review is audit-logged.** The client never receives the `assetId`; the file is unreachable via
`/media/:id`. An officer reviews (approve/reject + `reviewerNote`) → notify user + timeline event.

**Sub-tasks:**

- [ ] Customer upload (typed, MIME allow-list + magic-byte + size), list + checklist, delete own pending.
- [ ] Signed single-use download-token endpoint + guarded stream (owner/`cases:manage`), audited.
- [ ] Admin review route (status + note) → notify + timeline.
- [ ] Access-audit (`case_document.viewed`/`downloaded`/`reviewed`) via `recordAudit`.

**Acceptance Criteria:**

1. Upload of an allowed doc → `pending` tied to the case; a disallowed MIME/oversize/failed magic-byte → 415/422.
2. The checklist shows each required type with its status (missing/pending/approved/rejected).
3. Owner deletes only an own `pending` doc; a reviewed/foreign doc → 403/404.
4. A download requires a fresh signed token; a reused/expired/foreign-IP token → 410/403; anyone without
   ownership/`cases:manage` → 403; the file is never reachable via `/media/:id`.
5. Every view/download/review writes an audit row; the client payload never contains `assetId`.
6. An officer approve/reject appends a `document_reviewed` timeline event and notifies the owner.

**DoD:** upload/checklist/delete/token/stream/review covered by integration incl. the full privacy
matrix (2nd user + no-capability admin denied, token single-use/expiry/IP); reuses M18; audited; no AI
trace. Note web-searched best practices applied (signed URLs, least-privilege, audit, SSE-at-rest).

**Risks:** AV scanning is a follow-up (M18 IDEA-18.6); note it. Bound file size + count per case.

---

### T22.5 — In-app feed + WebSocket stream + saved articles + completion + `/me/dashboard` `effort:L` · deps: T22.3

**Goal / why:** The dashboard from front §5 — live notifications (D3), saved articles, profile
completion, and a single composite bootstrap incl. an **announcements slideshow** and **contextual FAQ**
(D6).

**Personas:** 🧭 Product · 🔒 Security · 🔔 Notifications · 🎨 Frontend-contract · ⚡ Performance.

**Target state:** A `UserNotification` feed: `GET /me/notifications` (paginated + `unreadCount`), `POST
/me/notifications/read`. A **WebSocket** `GET /me/notifications/stream` (via `@fastify/websocket`,
authenticated) pushes new rows live; the REST feed is the fallback. A `notifyUser(userId, {...})` helper
writes the row + publishes to the socket; case services call it alongside `notify()` for email.
`SavedArticle` CRUD (`/me/saved-articles`, dedup, published-article only). `GET /me/profile-completion`
(computed %). `GET /me/dashboard` composite: latest case + status, `unreadCount`, saved count,
completion %, an **announcements slideshow** (reads a `dashboard_announcement` content type), and
**contextual FAQ** (reads existing FAQ content) — all cached/own-scoped.

**Sub-tasks:**

- [ ] Feed API (list + unread count + mark-read), own-scoped.
- [ ] `@fastify/websocket` plugin + authenticated `/me/notifications/stream` + a Redis pub/sub bridge so
      multi-instance pushes reach the right socket; `notifyUser` publishes.
- [ ] Saved-articles CRUD (dedup; entry must be a published article).
- [ ] `profile-completion` reader + `/me/dashboard` composite (announcements + contextual FAQ reuse content).

**Acceptance Criteria:**

1. A case status change writes a `UserNotification`, bumps `unreadCount`, **and** pushes over the WS to
   the owner's connected client; another user never receives it; mark-read clears it.
2. If the socket is down, the REST feed returns the same notifications (fallback parity).
3. Saving an article dedups (2nd save = no-op), lists title/slug, removes cleanly; a non-article/
   unpublished entry → 400.
4. `profile-completion` returns 0–100 rising as profile + case data fill.
5. `/me/dashboard` returns the composite in one call, own-scoped, with announcements + FAQ present.
6. The WS endpoint rejects an unauthenticated/foreign token; a client only ever gets its own user's feed.

**DoD:** feed + WS (auth + isolation) + REST fallback + saved + completion + dashboard covered by
integration; no cross-user leakage; no AI trace.

**Risks:** WS auth (reuse the JWT cookie; reject `purpose`-tagged tokens); scale via Redis pub/sub, not
in-process only; cap feed size.

---

### T22.6 — Admin CRM + officer assignment + wire into M21 `effort:L` · deps: T22.3, T22.4

**Goal / why:** The officer workflow (front §7) + making cases first-class M21 citizens, plus
**officer assignment** (folded-in idea).

**Personas:** 🧭 Product · 🔒 Security · 🏗️ Architect · 🔔 Notifications.

**Target state:** `/admin/cases` (list/filter by status/type/tracking/assignee, detail with `data` +
documents + timeline), `PATCH /admin/cases/:id/status` (config-guarded → timeline + notify), the
document-review route (T22.4), and `POST /admin/cases/:id/assign` (assign to a `cases:manage` admin +
a "my cases" filter) — all under `cases:manage`. Register `cases` + `case_documents` in
`admin-resources.ts` so **saved views** + **bulk actions** work for free; add **nav items** (+ badges:
open cases, pending doc reviews), **search providers** (by tracking code / user email), and **dashboard
widgets** (open cases, pending doc reviews, recent cases).

**Sub-tasks:**

- [ ] `/admin/cases` list/detail/status/assign endpoints (`cases:manage`, config-guarded transitions).
- [ ] `admin-resources.ts` += `cases`, `case_documents` (saved-views + bulk auto-work).
- [ ] Bulk: `cases.set_status`; `case_documents.approve`/`reject` (D1 posture — suppress per-user email,
      one ops summary).
- [ ] Nav items + 2 badges; search providers; dashboard widgets (self-registering, capability-gated).

**Acceptance Criteria:**

1. An officer lists/filters/opens a case (full `data` + docs + timeline) and assigns it; "my cases"
   filter works.
2. A config-valid status change appends a timeline event + notifies the user (WS + email); an illegal
   transition → 409.
3. A non-`cases:manage` admin: 403 on every case route, and `cases`/`case_documents` never appear in
   their nav/search/saved-views/bulk.
4. Bulk `cases.set_status` runs partial-success + suppressed per-user emails + one ops summary.
5. Nav badges show open-case / pending-doc counts (fail-soft); widgets resolve typed data.

**DoD:** admin CRM + assignment + five M21 wirings covered by integration (capability gating end-to-end,
bulk partial success, badges); transition rules shared by single + bulk paths; no AI trace.

---

### T22.7 — Seed + settings + OpenAPI + docs-test + full e2e + green gate + close-out `effort:M` · deps: T22.1–T22.6

**Goal / why:** Ship it, and prove the generic engine with the **immigration configuration** as the seed.

**Personas:** 🧭 Product · 🔒 Security · 📚 Docs · ✅ QA.

**Target state:** Settings (`case_tracking_prefix` default, reuse `media_document_allowed_mime`,
completion weights, ws toggle); an **idempotent seed** configuring a case-enabled type (the immigration
"Program/Method" with a demo case form, the default status flow, required docs) + a demo case +
`dashboard_announcement` samples; swagger tags (`cases`, `admin-cases`); `docs.test` (paths, own-scoped/
capability posture, 422 on bad data, signed-download posture); one full e2e (user opens → fills →
uploads → submits → officer assigns + reviews a doc + advances status → the user sees the timeline +
gets the WS/feed notification); README "Case engine (پرونده)" + API rows; MCP + memory; new notify-event
count bump; full gate.

**Acceptance Criteria:**

1. `/docs` shows the new tags; `docs.test` passes with the right posture.
2. The e2e drives the full user↔officer round-trip green (incl. a document review + a live notification).
3. Full gate green; endpoint-count + notify-event count updated; no drift.
4. The seed proves the engine is **generic** (immigration is data, not code); no AI attribution.

**DoD:** gate green; OpenAPI + docs-test + e2e; seed idempotent; MCP + memory; branch ready to push
(ASK first).

---

## Candidate ideas

**Folded INTO M22 (owner: "do the doable ones now"):** officer **assignment** + "my cases" (T22.6);
**`/me/dashboard` composite** with **announcements slideshow** + **contextual FAQ** (T22.5).

**Deferred to later milestones (bigger):**

- **IDEA-22.1 — Case ↔ officer messaging thread** (reuse the submission-reply pattern). · M · next.
- **IDEA-22.2 — Case SLA / aging + reminder worker** (nudge idle NEEDS_INFO cases; reuse M16 sweep). · M.
- **IDEA-22.3 — Case summary PDF export** (data + docs + timeline). · M.
- **IDEA-22.4 — Payment-linked case** (tie to an order/deposit; advance on payment — M6). · M.
- **IDEA-22.5 — Multi-language case forms** (locale-scoped resolution; ties to M17). · S.
- **IDEA-22.6 — Document versioning / re-upload** (keep prior rejected versions, not delete). · S.
- **IDEA-22.7 — E-signature / consent capture** on submit (reuse the M6 consent snapshot). · S.
- **IDEA-22.8 — AV / magic-byte deep scan** on document upload (M18 IDEA-18.6). · S · security follow-up.
- **IDEA-22.9 — Testimonial submission from the dashboard** (front §5) → **M24/M26 UGC** (needs
  moderation). ·

## Risks & open questions (remaining)

- **Q-A (WS transport) — recommend:** `@fastify/websocket` with a **Redis pub/sub** bridge so a
  notification published on any instance reaches the user's socket on any other; the REST feed is the
  always-available fallback. Confirm the dep + Redis-bridge approach.
- **Q-B (announcements source) — recommend:** a seeded `dashboard_announcement` **content type** (reuses
  the whole CMS: scheduling, media, i18n) rather than a bespoke table. Confirm.

_(D1–D7 locked above; no other open questions.)_
