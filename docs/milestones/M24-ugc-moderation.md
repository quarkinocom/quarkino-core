# Milestone M24 — UGC & Moderation (task breakdown)

> STATUS: ✅ DONE — all 9 tasks (T24.1–T24.9) built, tested, and green. Phase C (UGC & Community).
> Follows **M23 — White-label** (merged, MR !37). Config decisions Q9/Q11/Q13 resolved 2026-08-14.

## Quark study (product distillation — what informed this design)

Quark split UGC across three modules; the **combination** is what we want, built as one clean generic engine:

- **`Remarks`** — a single generic polymorphic base table `remarks` (`model_name`+`model_id` target, `parent_id`
  - `grand_id`=thread-root, `user_id`, the field columns, a `flag` status = `new | approved | spam` + soft-delete).
    Both comments and reviews live in it. → validates our **one generic `UgcPost`**.
- **`Commenting`** — the content-facing feature layer on top: a per-content-type **feature** (`CommentingFeature`,
  group=content, slug=`commenting`) whose config is the crux:
  - **Field-requirement matrix** — each of `name, title, text, email, mobile (+country-code), website, attachment,
company_name, country, tel (+country-code)` is set to **`no_receive | optional | required`**. That's how one
    project asks name+email+text, another name+phone+text, another a website or a résumé upload — **no code change**.
  - Behavior toggles: `submit_active`, `display_active`, `setting_in_post` (**per-post override** of the type
    default), `auto_verify` (publish without approval), `can_send_private` (a comment visible only to admins),
    `submit_by_guest` (allow anonymous), `reply_by_users` (users may reply, not just admins), `max_layers` (nesting
    depth **1..5**), an `attachment upload-rule`, and a multi-select `notifications`.
- **`Rate`** — ratings, **combinable** with a remark → a "review" is just _a top-level remark that carries a rating_.

**Takeaways baked into this milestone:** (1) one generic `UgcPost`; (2) the **field-requirement matrix** is the
"customizable comment form without touching code"; (3) **two-level config** (content-type default + optional
per-entry override); (4) **configurable nesting** (1..5); (5) rating is an optional dimension of the same post
(a comment can also carry a rating); (6) guest-vs-login, auto-approve-vs-moderate, admin/user replies, and private
comments are all config; (7) logged-in users don't re-enter identity fields (auto-filled from the account); (8) a
user can list **their own** posts; (9) attachments reuse the M18 upload pipeline. We deliberately do **not** copy
Quark's per-project module-forking or its polymorphic sprawl — UGC targets a content **entry** only, and everything
is one testable engine gated by an M23 feature.

## Recap — goal (from → to), effort, deps

**Goal.** A generic, **moderation-first**, spam-resistant UGC engine: users post **comments** and **reviews**
(rating + text) on any UGC-enabled content entry; the **fields collected are a per-content-type configurable matrix**
(name/email/mobile/website/attachment/…, each off/optional/required); everything flows through one **PENDING →
APPROVED / REJECTED / SPAM** pipeline with ops + author notifications; opt-in **public profiles** give approved UGC a
face. All panel-configurable, all an M23 feature.

**Why.** Social proof + engagement for the storefront, and a **reusable** engine (the owner's north-star: clean core,
moderation-first, spam-resistant, low-coupling) that M25 Forums builds directly on. The field-matrix means a new
project configures its comment/review form from the panel — never a code change for "make phone required here".

**From.** No UGC. `Entry` (`schema.prisma:772`) has `author` but no comments/reviews; `User` has no public identity;
no moderation surface. Anti-automation (`src/services/security/anti-automation.service.ts`), `notify()`, M21 admin
registries, M23 feature flags, M18 upload pipeline all exist and are reused. Content-type config carries
`case`/`reverseRelations`/`specFormKey` (the two-level `normalize*`/`read*` pattern to copy).

**To.** A generic **`UgcPost`** (kind = REVIEW | COMMENT, `entryId` target, nullable `rating`, nullable `parentId`

- `rootId` thread-root, the collected **field columns**, nullable `attachmentAssetId`, `isPrivate`, `status`) +
  **`UgcReaction`** (like/dislike seam) + **`UgcReport`** (community flagging) + **`PublicProfile`** (moderated opt-in).
  A per-type **`config.ugc`** block (the field matrix + all toggles, two-level). Body accepts **plain / Markdown /
  limited HTML**, sanitized on the way in (no injection). Customer + public + admin endpoints; a `/admin/ugc`
  moderation queue under `ugc:manage`, wired into every M21 surface.

**Effort.** 9 tasks (M/L/L/M/M/M/L/M/M). **Deps:** M9 auth; M1/M13 content entries + `…/page` composition; M10
`notify()`; M18 upload pipeline (`getMediaUploadPolicy`, `Asset`, magic-byte) for attachments/avatars; M20
anti-automation + `recordAudit`; M21 admin registries + `admin-resources.ts`; M22 the closest engine precedent
(moderated, notified, feature-gated, content-type-config'd, admin-CRM'd — copy its shape); M23 feature registry +
`requireFeature`.

## Entry criteria

- `main` green at M23 merge (225 files / 1253 tests); branch `feat/ugc-moderation` off `main`.
- Reuse verified read-only: `content-relations.config.ts` (`normalizeCaseConfig` = the two-level config template),
  `readContentTypeConfig`, `anti-automation.service.ts`, `notify()`/`notifyUser`, `getMediaUploadPolicy` +
  `magic-bytes.ts` (M22 T22.4), `admin-resources.ts` + M21 registries, `requireFeature`, `recordAudit`, an HTML
  sanitizer + Markdown renderer (new deps — Q9).

## Locked decisions (owner-confirmed + Quark-informed)

- **D1 — One generic `UgcPost`** (kind discriminator) ✅ owner-confirmed. `rating` nullable (a review requires it;
  a comment may optionally carry one — "هم نظر هم امتیاز"); `parentId`+`rootId` nullable (nesting).
- **D2 — Status = a Prisma enum** `UgcStatus { PENDING, APPROVED, REJECTED, SPAM }` (fixed pipeline; Quark used
  new/approved/spam + soft-delete → we add an explicit REJECTED and keep a soft `deletedAt`).
- **D3 — Per-content-type `config.ugc`** with a **field-requirement matrix** + behavior toggles, **two-level**
  (type default + optional per-entry override), editable in the panel with **no migration** — the Quark model.
- **D4 — Configurable nesting depth `maxDepth` 1..5** (default 1), with a `rootId` thread-root column for O(1)
  thread fetch (revised from "one-level only" after the Quark study). `replyByUsers` toggles user-vs-admin-only replies.
- **D5 — Public profile = separate `PublicProfile` model** ✅ owner-confirmed; email never exposed.
- **D6 — Guest vs login is config** (`requireLogin` / `allowGuests`): a logged-in user's identity fields are
  **auto-filled from the account** (never re-asked — owner's point); a guest fills whatever the matrix marks
  required. Default = login-required.
- **D7 — One `ugc:manage` capability** (SUPPORT + SUPER_ADMIN).
- **D8 — Body accepts plain / Markdown / limited HTML, sanitized on input** ✅ owner-confirmed ("امنیت فول"): render
  Markdown → sanitize the resulting HTML against a strict allow-list (no script/style/iframe/on*), store both the
  raw source and the safe HTML; output is safe by construction (no injection).
- **D9 — Reactions (like/dislike) shipped as a small first-class table `UgcReaction`** (owner: "بعداً لایک/دیسلایک")
  — the model + a minimal endpoint land now so the seam exists; richer reaction types are IDEA-24.2.

## Exit criteria = Milestone DoD (expanded)

- [ ] Enabling `config.ugc` on a type with a chosen field matrix makes the public UGC form collect exactly those
      fields at their required levels; a logged-in user isn't re-asked identity fields; a guest is (when allowed).
- [ ] A user posts a comment (nested up to `maxDepth`) and a review (rating + text, one per user); both enter the
      pipeline per `auto_verify`; edits within the window re-enter moderation; a foreign post → 404; `/me/ugc` lists
      the user's own posts across statuses.
- [ ] Public reads return only **APPROVED, non-private** UGC (threaded, paginated) + an aggregate rating on the entry
      page; nothing else leaks; body is rendered safe (no injection).
- [ ] A moderator (`ugc:manage`) works `/admin/ugc`: approve/reject/spam (+ note), reply as admin, toggle private →
      author notified + audited; bulk moderate; community reports roll up to a threshold that auto-holds a post.
- [ ] Anti-abuse: one review per user per entry, rate-limit + PoW on post, spam heuristics route to SPAM, reactions
      dedupe per user, reporting can't be self-served.
- [ ] Opt-in moderated public profiles; `GET /profiles/:handle` = approved profile + the user's approved UGC.
- [ ] `reviews` / `comments` / `public_profiles` are M23 features (404 + surface-drop when off); `ugc` is a
      first-class M21 resource. Full green gate, OpenAPI + `docs.test`, e2e, README, MCP + memory, **no AI trace**.

## Task dependency order

```
T24.1 (UgcPost + UgcReaction + UgcReport + PublicProfile models + repos + ugc:manage)
   └─► T24.2 (config.ugc: field-requirement matrix + toggles + two-level resolve + public ugc-form read)
          └─► T24.3 (customer post/edit/delete + /me/ugc + body sanitize/render + attachments)
                 ├─► T24.4 (anti-abuse: spam heuristics + rate-limit + PoW + reactions + community reports)
                 └─► T24.6 (admin moderation CRM + admin replies + wire into M21) ◄── also needs T24.1
   T24.5 (public reads: approved threaded lists + aggregate rating) ◄── needs T24.3
   T24.7 (public profiles: opt-in + moderated + GET /profiles/:handle) ◄── needs T24.1
   T24.8 (feature flags + ugc.* notify events + entry-page aggregate + settings) ◄── needs T24.5/T24.6
   T24.9 (seed + OpenAPI + docs-test + full e2e + green gate + close-out) ◄── all
```

## Effort roll-up

| Task  | Title                                                                                  | Effort |
| ----- | -------------------------------------------------------------------------------------- | ------ |
| T24.1 | UGC + reaction + report + public-profile models + repos + `ugc:manage`                 | M      |
| T24.2 | `config.ugc` field-requirement matrix + toggles + two-level resolve + public form read | L      |
| T24.3 | Customer post/edit/delete + `/me/ugc` + body sanitize/render + attachments             | L      |
| T24.4 | Anti-abuse: spam heuristics + rate-limit + PoW + reactions + community reports         | M      |
| T24.5 | Public reads: approved threaded lists + aggregate rating                               | M      |
| T24.6 | Admin moderation CRM + admin replies + wire `ugc` into M21                             | L      |
| T24.7 | Public user profiles (opt-in, moderated, `GET /profiles/:handle`)                      | M      |
| T24.8 | Feature flags + `ugc.*` notify events + entry-page aggregate + settings                | M      |
| T24.9 | Seed + OpenAPI + docs-test + full e2e + green gate + close-out                         | M      |

---

### T24.1 — UGC + reaction + report + public-profile models + repos + `ugc:manage` `effort:M` · deps: none

**Goal / why:** The generic foundation (Quark's `remarks` base, modernized) — one polymorphic-lite UGC table + the
reaction/report/profile satellites + the moderation capability.

**Personas:** 🏗️ Architect · 🗄️ Data · 🔒 Security · 🧭 Product.

**Target state (proposed):**

```
enum UgcKind   { REVIEW, COMMENT }
enum UgcStatus { PENDING, APPROVED, REJECTED, SPAM }

UgcPost {
  id, kind UgcKind, entryId (→ Entry, Cascade),
  userId String?,                       // null = a guest post (config-gated)
  parentId String?, rootId String?,     // nesting + thread root (fast thread fetch); COMMENT only
  rating Int?,                          // 1..scale — a review requires it; a comment may carry one
  title String?, bodySource String, bodyHtml String,   // raw source + sanitized rendered HTML (D8)
  bodyFormat String @default("markdown"),               // plain | markdown | html
  // collected identity fields (matrix-driven; auto-filled from account for a logged-in user)
  authorName String?, authorEmail String?, authorMobile String?, authorTel String?,
  authorWebsite String?, authorCompany String?, authorCountry String?,
  attachmentAssetId String?,            // an uploaded file (résumé, image), via M18
  isPrivate Boolean @default(false),    // admin-only visibility (Quark can_send_private)
  status UgcStatus @default(PENDING),
  moderatedById String?, moderatedAt DateTime?, moderationNote String?,
  likeCount Int @default(0), dislikeCount Int @default(0), reportCount Int @default(0),
  ip String?, userAgent String?, editedAt DateTime?, deletedAt DateTime?, createdAt, updatedAt
  @@index([entryId, kind, status]) @@index([rootId]) @@index([userId]) @@index([status, createdAt]) @@index([parentId])
}
UgcReaction { id, postId (Cascade), userId (Cascade), value Int, createdAt @@unique([postId, userId]) } // +1/-1
UgcReport   { id, postId (Cascade), reporterId (Cascade), reason String, createdAt @@unique([postId, reporterId]) }
PublicProfile { id, userId (unique, Cascade), handle @unique, displayName?, bio?, avatarAssetId?,
                isPublic Boolean @default(false), profileStatus UgcStatus @default(PENDING),
                moderatedById?, moderatedAt?, moderationNote?, createdAt, updatedAt }
```

Migration `add_ugc`. Repos `src/repositories/ugc/*` (own-/status-/entry-scoped; `ratingSummary(entryId)`,
`listApprovedThread(entryId)`, `listForModeration(filter)`, reaction upsert, report insert). `ugc:manage` →
SUPPORT + SUPER_ADMIN. Add reverse relations + the new tables to the `test/helpers/db.ts` TRUNCATE list.

**Acceptance Criteria:**

1. Migration applies, no drift; deleting a user nulls their posts' `userId` (keep the content, GDPR-scrub PII) OR
   cascades — **confirm (Q11)**; deleting an entry cascades its UGC; reactions/reports cascade with the post.
2. A REVIEW carries a `rating`; a COMMENT may nest (`parentId`/`rootId`) and optionally carry a rating — enforced.
3. `ratingSummary(entryId)` averages **APPROVED, non-private** reviews only; `listApprovedThread` fetches a whole
   thread by `rootId` in one indexed query (no N+1).
4. `UgcReaction` is unique per (post, user); a flipped reaction updates in place; `likeCount`/`dislikeCount` stay
   consistent.
5. `handle` unique; a duplicate → caught (never 500). `ugc:manage` real (SUPER_ADMIN + SUPPORT only).

**DoD:** models + migration + repos + capability with coverage; no drift; no AI trace.

**Risks:** GDPR on user delete (Q11 — null-and-scrub vs cascade); `rootId` maintenance on nested inserts (set from
the parent's `rootId ?? parentId`).

---

### T24.2 — `config.ugc` field-requirement matrix + toggles + two-level resolve + public form read `effort:L` · deps: T24.1 ✅ DONE

**Goal / why:** The heart of the Quark study — turning UGC on for a content type and **shaping its form from the
panel** (which fields, at what requirement) with zero code, plus all behavior toggles, at two levels.

> **Impl note:** `resolveUgcConfig(typeConfig, entryOverride?)` is a pure two-level merge (the entry override is
> applied only when `perEntryOverride` and merges just the keys the entry specifies). The _storage_ of a per-entry
> override is wired when entry-level UGC authoring lands (admin, T24.7); the merge itself is covered now by unit
> tests passing an override directly. `getUgcFormView` currently resolves at the type level.

**Personas:** 🏗️ Architect · 🧭 Product · 🔒 Security.

**Target state:** a `config.ugc` block:

```
config.ugc = {
  enabled: boolean,
  submitActive: boolean, displayActive: boolean,
  perEntryOverride: boolean,                 // Quark SETTING_IN_POST — an entry may override the type default
  moderation: "auto" | "manual",             // Quark AUTO_VERIFY
  requireLogin: boolean, allowGuests: boolean,
  allowUserReplies: boolean,                 // Quark REPLY_BY_USERS
  allowPrivate: boolean,                     // Quark CAN_SEND_PRIVATE
  maxDepth: 1..5,                            // Quark MAX_LAYERS_COUNT
  rating: { enabled: boolean, scale: number, required: boolean },   // Rate module, combinable
  fields: {                                  // the requirement matrix — each: "off"|"optional"|"required"
    name, title, text, email, mobile, tel, website, company, country, attachment
  },
  attachmentMime?: string[],                 // reuse media_document_allowed_mime by default
  editWindowMinutes: number,
  notify?: string[]                          // which ugc.* events fire for this type
}
```

`normalizeUgcConfig` (strict: matrix values ∈ {off,optional,required}, `text` may not be `off`, `maxDepth` 1..5,
rating scale ≥2) + `readUgcConfig` (tolerant); `resolveUgcConfig(entry)` (entry-override → type default, gated by
`perEntryOverride`); `assertUgcEnabled(entry, kind)`. Public `GET /content/:type/:slug/ugc-form` returns the
**resolved field matrix + which fields are pre-filled for the viewer (from their account) + rating settings +
whether the viewer may post/reply** — so the frontend renders the exact form.

**Acceptance Criteria:**

1. Setting `fields.email:"required"` makes a post missing email → 422; `"optional"` accepts absence; `"off"`
   ignores/strips it. `text` can't be `off` (400 at config time). `maxDepth` outside 1..5 → 400.
2. `perEntryOverride:false` ignores an entry's `config.ugc` (type default wins); `true` merges the entry override.
3. `moderation:"auto"` → new posts `APPROVED`; `"manual"` → `PENDING`.
4. `GET .../ugc-form` returns the resolved matrix + rating settings + pre-fill map (a logged-in user's name/email
   marked prefilled, so the UI hides them); no internal ids; cached + ETag (304).
5. Changing any of it takes effect immediately — **no migration**.

**DoD:** config-validation + two-level resolve + public form read covered (unit + integration); no AI trace.

**Risks:** matrix × auth × guest is combinatorial — a single `resolveCollectionPlan(config, viewer)` pure function
(which fields to collect, which to pre-fill, which to require) keeps the API + validation honest and testable.

---

### T24.3 — Customer post/edit/delete + `/me/ugc` + body sanitize/render + attachments `effort:L` · deps: T24.2 ✅ DONE

**Goal / why:** The authoring lifecycle — post per the collection plan (identity auto-filled for members), edit in
window, delete own, list own — with the body safely rendered and optional attachments.

**Personas:** 🧭 Product · 🔒 Security (sanitize/ownership) · 🔔 Notifications · 🎨 Frontend-contract.

**Target state:** `POST /content/:type/:slug/comments` and `.../reviews` (validate against the resolved collection
plan; a member's identity fields come from the account, a guest supplies required ones; nested comment respects
`maxDepth`; a review is one-per-user + rating-required; body = plain/markdown/limited-html → **rendered + sanitized**
to `bodyHtml`; optional attachment via the M18 pipeline gated by `attachmentMime`+magic-byte; status per
`moderation`). `PATCH`/`DELETE /me/ugc/:id` (own; editable within `editWindowMinutes` while `PENDING`; edit →
re-`PENDING`). `GET /me/ugc` (the user's own posts across statuses — owner's ask). Fires `ugc.submitted.ops`.

**Acceptance Criteria:**

1. A member posting omits identity fields → they're taken from the account (never re-asked, D6); a guest missing a
   required matrix field → 422; posting when `requireLogin` and unauthenticated → 401.
2. A review with rating out of `1..scale` → 422; a second review by the same user on the same entry → 409; a comment
   nested beyond `maxDepth`, or a reply when `allowUserReplies:false` (non-admin) → 400/403.
3. Body sanitization: `<script>`/`onerror`/`javascript:`/`<iframe>` are stripped from `bodyHtml`; markdown renders
   (bold/link/list) safely; the raw `bodySource` round-trips.
4. Attachment: a disallowed MIME / oversize / failed magic-byte → 415/422; a stored attachment is private (never
   the public `/media` proxy unless approved-public — confirm Q12).
5. `GET /me/ugc` returns only the caller's posts (any status), paginated; editing after the window or once
   non-`PENDING` → 409; a foreign id → 404.

**DoD:** lifecycle + collection-plan + sanitization + attachment + own-list covered by integration; no AI trace.

**Risks:** sanitizer/markdown dep choice (Q9); private attachments before approval (reuse M22's private-asset +
signed-download posture — Q12).

---

### T24.4 — Anti-abuse: spam heuristics + rate-limit + PoW + reactions + community reports `effort:M` · deps: T24.3 ✅ DONE

> **Impl notes:** react/report live at `POST /ugc/:id/react` + `POST /ugc/:id/report` (authenticated, mounted at
> `/ugc`) — not under `/me/ugc` (those are the caller's _own_ posts; react/report act on _others'_). SPAM is masked to
> `PENDING` in every author-facing DTO (create response + `/me/ugc`) so a spammer gets no oracle. PoW reuses the M20
> `pow` lib, IP-bound, **Settings-gated (`ugc_pow_bits`, default 0 = off)**; when on, a post without a valid solution
> → **428** with a fresh challenge. Rate-limit is per-route (`10/10min` on comments/reviews, in-memory in test).

**Goal / why:** The spam-resistance the owner flagged as core, plus like/dislike and community flagging.

**Personas:** 🔒 Security (primary) · 🧭 Product · 🔔 Notifications.

**Target state:** pure `screenForSpam(body)` (banned words from `ugc_banned_words`, link cap `ugc_max_links`, dup of
the author's recent post) → a hit stores `SPAM` (kept out of public, no oracle to the author); **rate-limit** (per
user+IP) + **PoW** (reuse `anti-automation`) on the post endpoints. `POST /me/ugc/:id/react` (like/dislike, dedupe
via `UgcReaction`, flip/clear supported). `POST /content/.../:id/report` (a **different** user flags with a reason;
one per reporter; crossing `ugc_report_threshold` auto-holds the post → `PENDING`/`SPAM` + `ugc.reported.ops`).

**Acceptance Criteria:**

1. `screenForSpam` flags banned words / >N links / a near-dup → `SPAM`; the author still gets a neutral "submitted".
2. Bursting past the rate-limit → 429; a required-but-missing PoW → the documented challenge/refusal.
3. Reacting like→dislike flips in place (counts stay consistent); reacting twice the same way is a no-op; a guest
   can't react (401).
4. Reporting another's post once increments `reportCount`; a second report by the same reporter → 409; self-report
   → 400; crossing the threshold auto-holds the post + fires `ugc.reported.ops` once.
5. Heuristics/threshold are Settings-driven (no hard-coded list); toggling takes effect with no deploy.

**DoD:** heuristics (unit vectors) + rate-limit/PoW + reactions + report-threshold covered (integration); no AI
trace. 🔒 mandatory (anti-oracle: never tell the author _why_ it was flagged).

---

### T24.5 — Public reads: approved threaded lists + aggregate rating `effort:M` · deps: T24.3 ✅ DONE

**Goal / why:** The read side the storefront renders — approved comments (threaded) + approved reviews + an aggregate.

**Personas:** 🧭 Product · ⚡ Performance · 🔒 Security · 🎨 Frontend-contract.

**Target state:** `GET /content/:type/:slug/comments` (APPROVED, non-private, **threaded by `rootId`** to `maxDepth`,
paginated at the root level, sort newest/oldest) and `.../reviews` (APPROVED, paginated, sort recent/top-rated/most-
helpful) — each item carries display fields + reaction counts + (for a member) their own reaction. `ratingSummary`
`{average, count, breakdown[1..5]}`. No email/private/internal-id leakage; a private comment is invisible publicly.

**Acceptance Criteria:**

1. Only `APPROVED` + non-private items appear; `PENDING`/`REJECTED`/`SPAM`/private never do; a thread returns a root
   - its approved descendants to `maxDepth` in **one** query (no N+1).
2. Reviews expose `{average, count, breakdown}`; a text-less star-only review counts toward the aggregate (Q8).
3. Sorts work (newest/oldest/top-rated/most-helpful); pagination is stable; ETag/short-cache on reads.
4. A member sees their own reaction on each item; no other user's email/PII is present.

**DoD:** public read + threading + aggregate + no-leak covered by integration; single-query thread verified; no AI
trace.

---

### T24.6 — Admin moderation CRM + admin replies + wire `ugc` into M21 `effort:L` · deps: T24.3, T24.1 ✅ DONE

> **Impl note:** an admin reply is distinguished via a new `UgcPost.isOfficial` column (migration `add_ugc_official`),
> surfaced in the public read DTO. All five M21 wirings landed (admin-resources `ugc`, bulk `ugc.approve|reject|spam`,
> `ugc.search`, nav items+badges `ugc.pending`/`ugc.reported`, widgets pending/recent/top-reported). New author events
> `ugc.approved`/`ugc.rejected` (registry 34→36). `public_profiles` resource wiring lands with T24.7.

**Goal / why:** The moderator workflow + admin replies + making UGC a first-class back-office citizen.

**Personas:** 🧭 Product · 🔒 Security · 🏗️ Architect · 🔔 Notifications.

**Target state:** `/admin/ugc` (list/filter by status/kind/entry/user/reporter, detail with the post + thread +
reports + attachment), `PATCH /admin/ugc/:id/moderate` (approve/reject/spam + note → author notify + audit),
`POST /admin/ugc/:id/reply` (an **admin/official** reply, distinguished), `PATCH /admin/ugc/:id/private` (toggle
visibility). Register `ugc` (+ `public_profiles`) in `admin-resources.ts`; bulk `ugc.approve|reject|spam` (suppress
per-author email + one ops summary); `ugc.search.ts` provider (body snippet / author email); nav items + **badges**
(pending, reported); dashboard widgets (pending-moderation, recent-UGC, top-reported). All under `ugc:manage`.

**Acceptance Criteria:**

1. A moderator lists/filters and moderates (approve→public+author notified; reject/spam→hidden+author notified+
   audited); an admin reply appears distinguished in the thread; a non-`ugc:manage` admin → 403 everywhere and no
   `ugc` in their nav/search/saved-views/bulk/widgets.
2. Bulk `ugc.approve` = partial-success + suppressed per-author emails + one ops summary.
3. Approving a `PENDING` review makes it public **and** updates the entry aggregate; rejecting a live one removes it.
4. Nav badges show pending + reported counts (fail-soft); widgets resolve typed data.

**DoD:** admin CRM + replies + five M21 wirings covered by integration (capability gating, bulk, badges); transitions
shared single+bulk; no AI trace.

---

### T24.7 — Public user profiles (opt-in, moderated, `GET /profiles/:handle`) `effort:M` · deps: T24.1 ✅ DONE

> **Impl note:** `GET/PUT /me/profile/public` (handle lowercased + format/reserved/unique-checked, any change →
> PENDING, avatar must be an IMAGE asset) + public `GET /profiles/:handle` (approved+public only, the user's approved
> UGC, no email/id leak, avatar via `/media`). Profile moderation added to the admin surface
> (`GET /admin/ugc/profiles`, `PATCH /admin/ugc/profiles/:userId/moderate`); `public_profiles` added to admin-resources.
> Feature-gating by the `public_profiles` M23 feature lands in T24.8.

**Goal / why:** An opt-in, moderated public identity so approved UGC has a face; email never exposed.

**Personas:** 🧭 Product · 🔒 Security (PII) · 🎨 Frontend-contract.

**Target state:** `GET/PUT /me/profile/public` (opt in; set handle/displayName/bio/avatar; any free-text change →
`profileStatus:"PENDING"`; handle unique+lowercased+reserved-word/format checked). Public `GET /profiles/:handle` →
the **approved + public** profile + a page of the user's **approved** UGC (deep-linked); pending/private/unknown →
404; avatar via the M18 asset pipeline (image-only); email/private fields never present.

**Acceptance Criteria:**

1. Fresh handle → `PENDING`, not public; approval (T24.6) makes `GET /profiles/:h` return it; duplicate/reserved/
   malformed handle → 409/400; a bio/name change re-sets `PENDING`.
2. `GET /profiles/:handle` returns display fields + approved UGC only for an approved+public profile; else 404; the
   payload **never** contains email or internal ids.
3. Avatar must be an existing IMAGE asset (else 400) → `/media` URL; feature-gated by `public_profiles` (off → 404).

**DoD:** opt-in + moderation + public read + PII-safety covered by integration; no AI trace.

---

### T24.8 — Feature flags + `ugc.*` notify events + entry-page aggregate + settings `effort:M` · deps: T24.5, T24.6 ✅ DONE

> **Impl note:** 3 M23 features `reviews`/`comments`/`public_profiles` (engagement, default on). Comments & reviews
> toggle **independently** via a per-route `onRequest` gate (they share one plugin); profiles gated via `featureGated`.
> The admin moderation surface stays capability-gated (a moderator can clean up existing content when new posting is
> off). Events: added `ugc.replied`, `profile.approved`, `profile.rejected` (registry 36→39, wired). Page aggregate
> `{reviews:{average,count,breakdown}, comments:{count}}` folded into M14 `…/page` (only when `displayActive`), busted
> on a moderation change. `ugc` settings group seeded (`ugc_report_threshold`, `ugc_banned_words`, `ugc_max_links`,
> `ugc_pow_bits`).

**Goal / why:** Make UGC togglable, wire notifications, and surface the aggregate where the storefront reads a page.

**Personas:** 🔔 Notifications · 🧭 Product · ⚡ Performance.

**Target state:** three M23 features — `reviews`, `comments`, `public_profiles` (group engagement, default on, public,
`ugc:manage` capability for the first two) — gating their route groups (404 off) + dropping their M21 surfaces.
`ugc.*` events: `ugc.submitted.ops`, `ugc.approved`, `ugc.rejected`, `ugc.replied` (parent author + admin-reply
target), `ugc.reported.ops`, `profile.approved`/`profile.rejected` → registry + `registry.test` bump. Aggregate
`{reviews:{average,count,breakdown}, comments:{count}}` folded into the M14 `…/page` (cached + busted on a moderation
change). Settings group `ugc` (`ugc_report_threshold`, `ugc_banned_words`, `ugc_max_links`,
`ugc_default_edit_window_minutes`).

**Acceptance Criteria:**

1. Disabling `comments` 404s comment routes + drops comment rows/surfaces (reviews unaffected); re-enable restores.
2. Each transition/new-post/reply/report fires exactly the right `ugc.*` event once (author vs ops audience);
   `registry.test` count updated.
3. `…/page` includes the aggregate; approving/rejecting a review busts the page cache so it's fresh.
4. Settings drive thresholds/word-list/edit-window with no deploy.

**DoD:** feature gating + events + aggregate + settings covered by integration; no AI trace.

---

### T24.9 — Seed + OpenAPI + docs-test + full e2e + green gate + close-out `effort:M` · deps: T24.1–T24.8 ✅ DONE

> **Impl note:** idempotent `prisma/seed/ugc.ts` (review-product + comment-article types, sample APPROVED/PENDING
> posts, a nested official reply, a reaction + report, an approved public profile). `docs.test` asserts the `ugc`/
> `admin-ugc`/`profiles` tags + key paths + posture. Full `ugc-e2e.test.ts` (member↔guest↔moderator↔community). README
> "UGC & moderation" section + API-surface rows added.

**Goal / why:** Ship it and prove the whole UGC + moderation loop end to end.

**Personas:** 🧭 Product · 🔒 Security · 📚 Docs · ✅ QA.

**Target state:** idempotent seed — a **review-enabled** product type + a **comment-enabled** article type (each with
a realistic field matrix; one demonstrating a contact-style name+email+attachment form), sample APPROVED+PENDING
posts, a nested reply, a reaction, a report, and an approved public profile; swagger tags (`ugc`, `admin-ugc`,
`profiles`); `docs.test` (public approved-only posture, own-scoped edit, `ugc:manage` gating, feature-gated 404s,
sanitized body); one full e2e (member posts a review → ops notified → PENDING/absent → moderator approves → public +
author notified + aggregate rises + admin reply; a guest posts a comment with a required-phone matrix; a third user
reports it past threshold → auto-held + ops alerted); README "UGC & moderation" + MCP + memory; notify-event bump;
full gate.

**Acceptance Criteria:**

1. `/docs` shows the new tags; `docs.test` passes with the right posture.
2. The e2e drives the full member↔guest↔moderator↔community round-trip (incl. the field-matrix form + sanitization).
3. Full gate green; endpoint + notify-event counts updated; no drift; seed idempotent; no AI attribution.

**DoD:** gate green; OpenAPI + docs-test + e2e; seed idempotent; MCP + memory; branch ready to push (ASK first).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-24.1 — Verified-purchase badge** on a review (tie to a paid `Order` line; "verified buyer"). · M.
- **IDEA-24.2 — Rich reactions** (beyond like/dislike: 👍❤️😂; the `UgcReaction.value` seam already supports it). · S.
- **IDEA-24.3 — "Most helpful" ranking** from reactions on reviews. · S.
- **IDEA-24.4 — AI toxicity/spam classifier** behind `screenForSpam` (pluggable). · M · security follow-up.
- **IDEA-24.5 — Moderation email digest** (pending-queue summary on a schedule; reuse M16 sweep + M10). · S.
- **IDEA-24.6 — Shadow-ban / reputation** (low-rep users auto-hold; trusted users auto-approve). · M.
- **IDEA-24.7 — Rating breakdown UI already in scope (T24.5); "mentioned keywords" summary** from review text. · S.
- **IDEA-24.8 — CSV export of UGC / reports** (reuse the M4 CSV pattern). · S.
- **IDEA-24.9 — Contact-us as a UGC preset** (a comment-enabled "page" type with a name+email+message matrix, private,
  auto-notify ops) — Quark literally did this; a seed + a preset, near-free once T24.2 lands. · S.
- **IDEA-24.10 — M25 Forums/Discussions** builds on this generic `UgcPost` (threads = top-level posts + the same
  moderation/reactions) — the natural next milestone.

## Risks & open questions

**Owner-resolved:** D1 (generic model) · D5 (PublicProfile model) · D8 (plain/markdown/html + sanitize). And per the
Quark study: field-requirement matrix + two-level config + configurable nesting + rating-combinable + guest/login
config + reactions seam are all **in**.

**Owner-resolved this session (2026-08-14):**

- **Q9 (deps) — ✅ `sanitize-html` (strict allow-list) + `marked`.** Body stored as source + rendered `bodyHtml`;
  Markdown→HTML via `marked`, then `sanitize-html` with a hard allow-list (no `script`/`iframe`/`on*`/`style`/inline
  URLs beyond http(s)/mailto). Both maintained + permissive (architecture principle 2).
- **Q11 (GDPR on user delete) — ✅ null-and-scrub PII, keep content.** On user delete: `userId=null`, wipe the author
  identity columns, author shows as `[removed]`; APPROVED posts/reviews stay so threads + rating aggregates don't
  break. Wire into the existing M4 `T4.6` user-delete PII-scrub path.
- **Q13 (config granularity) — ✅ one unified `config.ugc`.** Comments + reviews share the field matrix; reviews add a
  `rating` block. Mirrors Quark's single `Commenting` feature + combinable `Rate`.

**Still to confirm (build proceeds on the recommended default unless owner says otherwise):**

- **Q8 (rating shape)** — reviews require a rating + optional text; a comment may optionally carry a rating (matrix
  `rating`). Default: a text-less star-only review is allowed and counts toward the aggregate.
- **Q12 (attachment visibility)** — before approval an attachment is private (M22 private-asset + signed single-use
  download); after approval on a public post, images become public `/media`, documents stay signed-download.
- **Q14 (reactions now vs later)** — ship the `UgcReaction` table + a minimal like/dislike endpoint in T24.4 now
  (owner said "بعداً", but the seam is cheap and avoids a later migration).

_(D1–D9 + Q9/Q11/Q13 locked; Q8/Q12/Q14 build on the stated default.)_
