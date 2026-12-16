# Milestone M44 — Content Engagement & Statistics (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 28 of 28 issues closed. The status line below is the one this document carried while the milestone was built.
>
> Status: **APPROVED and briefed, 2026-08-30.** Every open question is answered in
> `## Decisions taken` and folded into the task it affects. Ready for a parallel session:
> `/do-milestone M44` — but T44.5b requires M47 T47.1c on `main` first (D47.3).
>
> Issues #93–#99 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T44.<n><letter>`, where `<n>` matches the product-scope task it expands.

## Recap — goal (from → to)

- **From:** a content engine that can model and publish anything and knows nothing about how any of
  it is received. No view count and no visit record. `UgcReaction` reacts to a `UgcPost` and nothing
  else. `SavedArticle` saves an entry and is named and scoped for articles. `Entry.sortOrder` orders
  but does not pin. Entries are flat — no parent. And filtering lives in two closed modules,
  `src/services/content/content-filter.ts` and `src/services/catalog/product-query.service.ts`, each
  of which must be **edited** to gain a filter.
- **To:** views counted honestly and privately, reactions and saves generalised to any entry, pins
  with a lifetime, real hierarchies with integrity, and a filter registry a new content type extends
  by declaration.

**Effort:** L. **Deps:** M28 multilingual content (done) — every count here must aggregate correctly
across sister locales, which is a design constraint rather than a refinement. **Needed by:** M43's
content reporting, which currently has no input at all.

Six of these are individually cheap and all six are awkward to retrofit once more content types
exist. That, rather than urgency, is the argument for doing them together.

## What the Quark precedent actually shows

`Modules/Relations`, `Modules/Rate`, `Modules/Content` and `Modules/Tagging` cover five of the six
product tasks between them, and two of them settle a design question outright.

### Take

| Finding                                                                                                                                                                    | Where                               | Why it matters                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔑 **`relations(related_model, related_id, relative_model, relative_id, type)`** — a fully polymorphic typed edge, as its own module                                       | `relations`                         | **T44.3's exact proposal, in production for six years.** "One typed edge table instead of six bespoke ones" is not a theory here; it is what the precedent settled on and built a module around.          |
| **`pinned_at`, `pinned_by`, `pinned_order` on the post**                                                                                                                   | `content_posts`                     | T44.4's design confirmed down to the field list — a pin carries its actor, its time and **its own ordering**, separate from the ordinary sort. What it lacks is an expiry, which is the one thing we add. |
| **`parent_id` on the post, added in 2022** — two years after the table                                                                                                     | `content_posts`                     | Hierarchy was retrofitted, which is precisely #99's "awkward to retrofit" argument, demonstrated.                                                                                                         |
| **`sisterhood` as a first-class column** — the translation-group key, indexed                                                                                              | `content_posts`                     | The sister-locale question is structural, not incidental. Every count in this milestone needs the equivalent.                                                                                             |
| **Statistics as a per-content-type feature** — `$model->type->has(StatisticFeature::FEATURE_SLUG)` gates whether a count is even shown                                     | `PostsGrid.php:343`                 | Matches our feature-toggle system, and confirms that engagement should be opt-in per type rather than global — which is also T44.0a's question.                                                           |
| **`tagging_folders` declares its own capabilities** — `nested`, `attachable`, `statistics`, `quick`, `color`, `image` — and `tagging_labels.parent_id` gives nested labels | `tagging_folders`, `tagging_labels` | A container declaring what it supports is the same shape T44.6 wants for filters, and the same shape M35's field registry uses.                                                                           |
| **`tracker_actions(slug, allowed_count, blacked_time, period)` + `tracker_ips`** — abuse control as configured data, with a blacklist that expires                         | `Modules/Tracker`                   | A public write endpoint needs this, and the precedent made it a general module rather than per-feature. Our `ugc-antiabuse.service.ts` is the local equivalent.                                           |

### Refuse

| Anti-pattern                                                                                                                                             | Evidence                  | Our rule                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴 **The view count is incremented on the read path, by read-then-write.** `"view_count" => $request->model->view_count + 1` inside the posts controller | `PostsController.php:283` | Two defects in one line: a **write on every read**, and a lost-update race under any concurrency — two simultaneous readers both read `n` and both write `n+1`. T44.1's whole design is that the read path never writes synchronously. |
| 🔴 **Raw PII on every reaction.** `rates` stores `ip`, `os`, `browser` and `user_agent` alongside the vote                                               | `rates`                   | The polymorphic shape is right and the payload is not. T44.1a stores a **salted, rotating, non-reversible** visitor hash and no raw identifier, and the raw table is purgeable while the aggregate survives.                           |
| 🔴 **`tracker_logs` and `tracker_ips` store bare IPs indefinitely**                                                                                      | `Modules/Tracker`         | Abuse control needs a key, not an address book. Where an IP is genuinely required, it is hashed and it expires.                                                                                                                        |

## Entry criteria

- [x] **Owner gate T44.0a — ANSWERED 2026-09-01.** D44.1 put all four surfaces in scope; **D44.4**
      settles the two it left: the negative rating value exists, and every engagement action except
      the view count requires a signed-in account.
- [x] M28 multilingual content (done).
- [x] M47 T47.1c on `main` (done 2026-09-01) — D44.3's precondition for composed URLs.
- [ ] Owner approves this breakdown.

## Ground that moved after this document was written

Written 2026-08-30. **M40, M41, M46 and M47 landed on `main` over 2026-08-30/31** — 290 files and
roughly 36 000 lines. Three things below are no longer what this document says they are, and this
section is the difference between the codebase this was planned against and the one it will be
built in.

### 1. Every new model must reach the fail-closed registries

A new Prisma model is no longer just a migration. Five registries refuse a model they have not been
told about, and the refusal is a boot error or a test failure that names the model — not a warning
somebody notices later:

| registry                                       | the question it asks                                                                                      | how it fails                                                                            |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `src/services/authz/scoped-tables.ts`          | which organisation owns a row — **every** model answers, and a global one carries the reason it is global | reads `prisma/schema.prisma`; the test names the undeclared model                       |
| `src/services/privacy/personal-data.ts`        | is this data about a person, and what becomes of it on export and on erasure                              | same shape, same test — "not listed" is never a silent "no"                             |
| `src/services/retention/policy.ts`             | retained or age-purgeable, and the window                                                                 | a purge job naming a retained table throws at module load                               |
| `src/services/content/duplicate/model-copy.ts` | what a duplicate does with a model that hangs off an entry                                                | `test/unit/entry-copy-behaviour.test.ts` reads the schema and names anything undeclared |
| `src/services/history/registry.ts`             | which models carry a change history — **opt-in**, so silence is a valid answer                            | nothing fails; the omission is itself the decision                                      |

**This milestone is the one most exposed to the fourth row.** T44.1a, T44.2a, T44.3a, T44.4a and
T44.5a each add a model that points at `entries`, and `entry-copy-behaviour.test.ts` will name every
one of them until each declares what a duplicated entry does with it. The answers are not obvious
and should be decided with the task, not at the end: a duplicate plainly must not inherit another
entry's view counts or ratings, and just as plainly must inherit its place in the hierarchy.

**And the second row is not a formality here.** T44.1a stores visitor data for the first time in this
codebase. Its classification in `personal-data.ts` is the one that decides whether a deletion request
reaches it, and M40's deferred-erasure machinery (`PendingErasure`, `npm run privacy:discharge-erasures`)
is what will act on that classification.

### 2. T44.5b now carries an entry criterion from M47

D44.3 asked whether composed URLs need M47's redirects first. **They do, M47 T47.1c is on `main`, and
the question is settled.** What M47 could not finish is the other half: its AC3, AC7 and AC8 — a
parent move creating redirects for every affected descendant — depend on the materialised path
T44.5b builds. Per D47.3 the code belongs to `src/services/seo/redirect.service.ts`, not here; only
its trigger arrives here. **#420 carries the entry criterion and T44.5b closes out #485.**

### 3. File names in the "Current state" sections are wrong

The services were renamed before this document was written and it did not catch up. The real names:

| this document says           | the file actually is                                 |
| ---------------------------- | ---------------------------------------------------- |
| `content-admin.service.ts`   | `src/services/content/entry-admin.service.ts`        |
| `content-type.service.ts`    | `src/services/content/content-type-admin.service.ts` |
| `entry-reference.service.ts` | `src/services/content/reference.service.ts`          |
| `user-relation.service.ts`   | does not exist — T44.3a creates it                   |
| `content/visit.service.ts`   | does not exist — T44.1a creates it                   |
| `content/filters/define.ts`  | does not exist — T44.6a creates it                   |

`src/services/content/content-breadcrumb.service.ts` **does** already exist, from M46. T44.5b extends
it rather than writing a second one.

## Exit criteria — the milestone DoD

1. Views are counted without a synchronous write on the read path, deduplicated, aggregated in the
   background, and merged from guest to account on sign-in.
2. No raw IP or user agent is stored by anything in this milestone.
3. Reactions and saves work against **any** entry, through the generalised models — not a parallel
   set.
4. Entries can be pinned with an expiry, ordered in bulk, and arranged in a hierarchy that cannot
   contain a cycle or an orphan.
5. Public list endpoints expose a discoverable registry of composable filters, and a filter that
   claims index support and lacks it fails at boot.
6. Every count is correct both per locale and across the translation group, because they answer
   different questions.
7. Every model this milestone adds has answered `scoped-tables.ts`, `personal-data.ts`,
   `retention/policy.ts` and — for the five that hang off an entry — `model-copy.ts`. None of these
   is optional; each fails closed.
8. T44.5b's materialised path closes out M47 #485 AC3/AC7/AC8, per D47.3 and the entry criterion on
   #420 — the descendant-redirect code lands in `redirect.service.ts`, not here.
9. Green gate on every commit; no AI trace.

## Task dependency order

```
T44.0a (owner gate: which surfaces)
   │
T44.1a  visit record + privacy-safe key
   ├── T44.1b  background aggregation + daily series
   ├── T44.1c  sister-locale aggregation
   └── T44.1d  guest-to-account merge
T44.2a  reactions generalised
   └── T44.2b  per-type configuration + abuse control
T44.3a  the typed relation edge
   └── T44.3b  migrate SavedArticle
T44.4a  pins with actor, order, expiry
   └── T44.4b  pin ordering in lists + bulk reorder
T44.5a  the parent edge, cycle + depth guards
   ├── T44.5b  materialised path, breadcrumbs, URLs
   └── T44.5c  delete/unpublish integrity + sister parents
T44.6a  the filter registry contract
   ├── T44.6c  index-support declaration that cannot lie
   ├── T44.6d  public vs admin separation + discovery
   └── T44.6b  migrate content + catalogue filters
```

## Effort roll-up

| Task   | Effort       | Task   | Effort |
| ------ | ------------ | ------ | ------ |
| T44.0a | S (decision) | T44.4a | M      |
| T44.1a | M            | T44.4b | M      |
| T44.1b | M            | T44.5a | L      |
| T44.1c | S            | T44.5b | M      |
| T44.1d | M            | T44.5c | M      |
| T44.2a | M            | T44.6a | M      |
| T44.2b | M            | T44.6b | L      |
| T44.3a | M            | T44.6c | M      |
| T44.3b | S            | T44.6d | M      |

**2 L + 12 M + 4 S.** The six groups are independent after T44.0a and can ship as separate merge
requests in any order the owner prefers.

---

### T44.0a — Owner gate: which engagement surfaces `effort:S` · deps: none

> **ANSWERED — see D44.1 (all four surfaces in scope) and D44.4 (2026-09-01: the negative rating value
> exists, and every engagement action except the view count requires a signed-in account).**

**Goal / why:** #99's own entry criterion. A discreet storefront selling one-of-one pieces has a
different answer from a journal, and the answer decides whether several tasks below are public,
back-office only, or not built.

**Personas:** 📊 Product · 🔒 Security

**Current state:** UGC reactions exist against `UgcPost` with `value` of +1 or −1, behind
`src/services/ugc/ugc-antiabuse.service.ts`. Nothing exists for entries, so there is no current
behaviour to preserve.

**Target state:** a written decision per surface — view counts public or back-office only; reactions
enabled and whether the negative value is offered; favourites public; pins visible in the storefront —
and per content type rather than globally, since the precedent gates statistics per type.

**Affected files (likely):** `docs/milestones/commerce-decisions.md`, this document.

**Sub-tasks:**

- [ ] Decide per surface: view counts, reactions, favourites, pins.
- [ ] Decide whether the negative reaction value exists at all.
- [ ] Decide which are per content type versus global.
- [ ] Decide whether anonymous engagement is permitted or sign-in is required.

**Acceptance Criteria (AC):**

1. Given the decision, then each of T44.1–T44.4 is marked in scope, back-office only, or deferred.
2. Given a surface decided back-office only, then no public endpoint is built for it.
3. Given the anonymous decision, then T44.2b's abuse controls are written against it rather than
   assumed.
4. Given per-type gating, then it uses the existing feature system rather than a new flag.
5. All four surfaces are in scope (D44.1): view counts, favourites/wishlist, ratings and reviews, and
   sharing.
6. Given a review, then it is a UGC post carrying a score and enters the EXISTING moderation queue —
   never a second queue with its own states.
7. Given a surface an instance does not want, then it is toggled off by configuration and its
   endpoints answer 404, matching how every other optional feature behaves here.

**Definition of Done (DoD):**

- [ ] The owner has decided, in writing
- [ ] T44.1–T44.4 rewritten against it
- [ ] No code written under this task

**Test notes:** none — this task's output is a decision.

**Risks / edge cases:** building a public dislike button and removing it later leaves the data and the
brand impression behind.

---

### T44.1a — The visit record and a privacy-safe deduplication key `effort:M` · deps: T44.0a

**Goal / why:** count reads without writing on the read path and without storing anything that
identifies a person.

**Personas:** 🗄️ Data · 🔒 Security · 📊 Product

**Current state:** nothing. `src/services/content/content-read.service.ts` serves entries and records
nothing. The precedent increments a column inside the read controller with a read-then-write, which is
both a write on every read and a lost-update race.

**Target state:** a visit record carrying entry, timestamp, locale and a **deduplication key** — the
account id where known, otherwise a salted, rotating, non-reversible visitor hash. No raw IP, no user
agent, ever. Deduplication within a configurable window. The write is enqueued, not synchronous.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/content/visit.service.ts`, `src/services/content/content-read.service.ts`,
`src/lib/queue/queues.ts`, `src/services/settings/`.

**Sub-tasks:**

- [ ] Visit model with entry, locale, dedupe key, timestamp.
- [ ] Visitor hash: salted, rotated on a schedule, non-reversible; the salt itself a managed secret.
- [ ] Dedupe window as a setting, applied at record time.
- [ ] Enqueue rather than write inline; the read path's latency is unchanged.
- [ ] Retention: the raw table classified purgeable per M37 T37.5; the aggregate survives.
- [ ] A documented statement of what the count can and cannot know.

**Acceptance Criteria (AC):**

1. Given a read, then the response latency is unchanged within the performance budget — asserted, not
   assumed.
2. Given a visit, then no raw IP and no user agent is stored anywhere — asserted by inspecting the
   stored row against a request carrying both.
3. Given the same visitor reading twice inside the window, then one visit is counted.
4. Given the salt rotated, then previously stored hashes cannot be correlated to new ones.
5. Given a signed-in reader, then the account id is the dedupe key and no visitor hash is stored.
6. Given the purge running, then raw visits older than the classification are removed and the
   aggregate is unaffected.
7. Given concurrent reads of the same entry, then no count is lost — the precedent's race does not
   reappear.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this is visitor tracking
- [ ] Docs updated; no AI trace

**Test notes:** AC2 is the leak test and is cheap. AC7 needs genuinely concurrent reads.

**Risks / edge cases:** a rotating salt makes long-window deduplication impossible across a rotation,
which is a deliberate trade of accuracy for privacy and should be stated in the documentation rather
than discovered by an editor wondering why Monday's number looks odd.

---

### T44.1b — Background aggregation and the daily series `effort:M` · deps: T44.1a

**Goal / why:** the count an editor reads, and the series M43 needs, produced without touching the
read path.

**Personas:** 🗄️ Data · ⚙️ DevOps · 📊 Product

**Current state:** no aggregation. Eight queues and the worker conventions exist; content scheduling
already runs on one of them.

**Target state:** a periodic aggregation folding raw visits into a cached count on the entry and a
**daily series** row per entry per locale per day, which is what T43's content reporting consumes.
Idempotent and resumable.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/content/visit.service.ts`, `src/worker.ts`, `src/lib/queue/queues.ts`.

**Sub-tasks:**

- [ ] Daily aggregate rows per entry, locale and day.
- [ ] Cached total on the entry, derived from the aggregates.
- [ ] Idempotent aggregation — a re-run for a day produces the same numbers.
- [ ] Bounded per run so a backlog cannot storm.
- [ ] Aggregate retained after the raw rows are purged.

**Acceptance Criteria (AC):**

1. Given raw visits for a day, then the aggregate row is correct and re-running the aggregation for
   that day changes nothing.
2. Given the aggregation, then the entry's cached total equals the sum of its aggregate rows.
3. Given a large backlog, then aggregation is bounded per run and completes across runs.
4. Given raw visits purged, then the aggregates remain correct.
5. Given an aggregation interrupted, then it resumes without double-counting.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1's idempotency is what makes a re-run safe after any incident.

**Risks / edge cases:** the day boundary is the same timezone question M43 T43.0a asks. Use the same
answer, not a second one.

---

### T44.1c — Sister-locale aggregation `effort:S` · deps: T44.1b

**Goal / why:** "how many people read this piece" and "how many read the Italian version" are
different questions and both are legitimate.

**Personas:** 🌍 i18n · 📊 Product

**Current state:** M28's multilingual content groups sister entries; the precedent's equivalent is the
indexed `sisterhood` column, which shows the grouping is expected to be queried directly.

**Target state:** counts available both per locale entry and summed across the translation group, with
the API exposing both explicitly rather than picking one silently.

**Affected files (likely):** `src/services/content/visit.service.ts`,
`src/services/content/content-read.service.ts`, `src/services/i18n/`.

**Sub-tasks:**

- [ ] Group-level aggregate alongside the per-locale one.
- [ ] Both exposed in reads, named unambiguously.
- [ ] The same rule applied to reactions (T44.2a) and favourites (T44.3a) — one rule, not three.

**Acceptance Criteria (AC):**

1. Given a piece with three locale entries, then the per-locale counts and the group total are both
   available and the total equals the sum.
2. Given a new translation added, then the group total includes it from then on without a backfill
   error.
3. Given the API, then the two figures are separately named — a caller cannot get one thinking it is
   the other.
4. Given reactions and favourites, then they follow the identical rule.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC3 is a naming assertion and belongs in the contract test.

**Risks / edge cases:** exposing one figure as "views" and leaving the other implicit is how an editor
draws the wrong conclusion.

---

### T44.1d — Guest-to-account merge `effort:M` · deps: T44.1a

**Goal / why:** a visitor who reads five pieces then signs in should not have those reads
disconnected from them.

**Personas:** 🗄️ Data · 🔒 Security

**Current state:** the cart already merges a guest bag into the user's on login — the same idea, with a
working precedent in this codebase.

**Target state:** visits recorded against a visitor hash are attributed to the account on sign-in,
following the cart-merge pattern, bounded by the hash's rotation window and idempotent.

**Affected files (likely):** `src/services/auth/`, `src/services/content/visit.service.ts`,
`src/services/cart/cart-session.ts` (as the pattern).

**Sub-tasks:**

- [ ] Merge on sign-in, for visits within the current salt window.
- [ ] Idempotent — signing in twice merges once.
- [ ] Deduplicate where the account already has a visit for the same entry and window.
- [ ] Document the bound: visits older than the salt rotation cannot be merged.

**Acceptance Criteria (AC):**

1. Given a guest with visits who signs in, then those visits are attributed to the account.
2. Given the merge run twice, then no visit is duplicated.
3. Given the account already had a visit for the same entry in the same window, then the total does
   not double-count.
4. Given visits from before the salt rotated, then they are not merged and the limitation is
   documented.
5. Given a merge, then it does not make a previously anonymous visit re-identifiable beyond the
   account itself.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; docs updated; no AI trace

**Test notes:** the cart merge's existing tests are the shape to follow.

**Risks / edge cases:** merging is a re-identification step by definition. It attributes a visitor's
reads to a named person, which is exactly why the salt rotation bounds it.

---

### T44.2a — Reactions generalised to any entry `effort:M` · deps: T44.0a

**Goal / why:** a visitor can react to a comment about a piece but not to the piece. The model that
already works should reach both.

**Personas:** 📊 Product · 🗄️ Data

**Current state:** `UgcReaction` is `postId` + `userId` + `value` (+1 or −1), unique per post and
user. It works; it is bound to `UgcPost`. The precedent's `rates` table is the same idea made
polymorphic across any model — the right shape, with the wrong payload.

**Target state:** reactions against any entry, reusing the existing model's shape and its per-user
uniqueness rather than adding a parallel one. Aggregate counts cached on the entry and exposed in
public reads; the caller's own reaction exposed when signed in. Counts aggregate across sister
locales per T44.1c's rule.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/ugc/`, `src/services/content/content-read.service.ts`, `src/routes/content/`.

**Sub-tasks:**

- [ ] Generalise the target from `UgcPost` to a polymorphic or entry-inclusive reference.
- [ ] Preserve per-user uniqueness on the new shape.
- [ ] Cached aggregate on the entry, updated on write.
- [ ] Caller's own reaction in reads when signed in.
- [ ] Migrate existing UGC reactions with no behavioural change.

**Acceptance Criteria (AC):**

1. Given existing UGC reactions, then they behave identically after migration and the existing tests
   pass unmodified.
2. Given a user reacting twice to the same entry, then the second replaces the first — uniqueness
   holds on the new shape.
3. Given a public read, then the aggregate counts are present and the caller's own reaction appears
   only when signed in.
4. Given sister locales, then counts aggregate per T44.1c's rule.
5. Given a reaction removed, then the aggregate decreases correctly under concurrency.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is the migration-safety gate; AC5 needs concurrent writes.

**Risks / edge cases:** a cached aggregate updated non-atomically is the precedent's view-count race in
another costume. Increment in the database, not in application code.

---

### T44.2b — Per-type configuration and abuse control `effort:M` · deps: T44.2a

**Goal / why:** a public write endpoint is an abuse surface, and whether a dislike exists at all is a
product decision that belongs in configuration.

**Personas:** 🔒 Security · 📊 Product

**Current state:** `src/services/ugc/ugc-antiabuse.service.ts` guards the UGC surface. The precedent
generalised this into `Modules/Tracker` — `tracker_actions(slug, allowed_count, blacked_time, period)`
with an expiring blacklist — which is the same idea as configured data.

**Target state:** per content type: reactions enabled at all, and whether the negative value is
offered. Sign-in required, or an explicitly configured anonymous path carrying the **same** abuse
controls the UGC surface already uses. Rate limits as configuration rather than constants.

**Affected files (likely):** `src/services/ugc/ugc-antiabuse.service.ts`,
`src/services/content/content-type.service.ts`, `src/services/features/`,
`src/services/settings/`.

**Sub-tasks:**

- [ ] Reaction enablement per content type, through the existing feature system.
- [ ] Negative-value toggle per content type.
- [ ] Anonymous path only where explicitly configured, with the UGC abuse controls applied.
- [ ] Rate limits as configuration with documented defaults.
- [ ] Reuse the existing anti-abuse service — do not write a second one.

**Acceptance Criteria (AC):**

1. Given a content type with reactions disabled, then the endpoint is 404 for its entries.
2. Given the negative value disabled, then a negative reaction is refused with a keyed error.
3. Given anonymous reactions not configured, then an unauthenticated reaction is refused.
4. Given anonymous reactions configured, then the same abuse controls the UGC surface uses apply —
   asserted, not assumed.
5. Given a client exceeding the rate limit, then it is refused and the limit is configurable.
6. Given the abuse service, then it is the existing one — stated in the MR.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — a public write endpoint
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 as a 404 rather than a 403 keeps the configuration private.

**Risks / edge cases:** an anonymous reaction endpoint without the abuse controls is a vote-stuffing
surface, and it is the default outcome of building the happy path first.

---

### T44.3a — The typed relation edge `effort:M` · deps: T44.0a

**Goal / why:** the precedent settled this: one polymorphic typed edge rather than a table per
relationship.

**Personas:** 📊 Product · 🗄️ Data

**Current state:** `SavedArticle` is user + entry, unique per pair, indexed for the user's list. It
works and it is named for articles. There is no way to save a product, and following or watching would
each need a model. `EntryReference` exists but is a different thing — normalised edges **between
entries**, mirrored from reference fields for integrity and reverse lookups.

**Target state:** `UserRelation(userId, targetType, targetId, type, createdAt)` with uniqueness per
`(user, target, type)` — `favourite`, `follow`, `watch` and whatever comes next as a **type value**,
not a table. Indexed for both directions: a user's list, and a target's count.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/user/user-relation.service.ts`, `src/routes/account/`.

**Sub-tasks:**

- [ ] Model and its uniqueness constraint.
- [ ] Indexes for the user's list and for the per-target count.
- [ ] Type vocabulary as a closed, code-owned set — data can select from it, never invent one.
- [ ] Target types declared, so a relation cannot point at an arbitrary table.
- [ ] Counts per target, aggregated across sister locales per T44.1c.

**Acceptance Criteria (AC):**

1. Given a user favouriting a product and an article, then both are stored in the one table with the
   same type.
2. Given the same user favouriting the same target twice, then it is idempotent — one row.
3. Given an unknown relation type or an undeclared target type, then it is refused at write.
4. Given a user's list, then it is served by an index — asserted by the query plan.
5. Given a target's favourite count, then it is served by an index, and aggregates across sister
   locales.
6. Given a target deleted, then its relations are removed rather than dangling.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC4 and AC5 by query plan — a polymorphic table without both indexes is a table scan
waiting for its first popular product.

**Risks / edge cases:** polymorphic references lose the database's own referential integrity. AC6's
cleanup must be a real mechanism, not a hope.

---

### T44.3b — Migrate SavedArticle `effort:S` · deps: T44.3a

**Goal / why:** one mechanism. Two saving tables would diverge in exactly the way this milestone is
trying to prevent.

**Personas:** 🗄️ Data · 🌐 API

**Current state:** `SavedArticle(userId, entryId)` with its unique pair and its index, plus whatever
routes serve it today.

**Target state:** existing rows migrated into `UserRelation` with type `favourite`; the endpoints
preserved in shape; the old model removed.

**Affected files (likely):** `prisma/migrations/`, `src/routes/account/`,
`src/services/user/user-relation.service.ts`.

**Sub-tasks:**

- [ ] Data migration preserving every row and its timestamp.
- [ ] Endpoints repointed with the response shape preserved.
- [ ] The old model and its repository removed.
- [ ] Migration idempotent.

**Acceptance Criteria (AC):**

1. Given existing saved articles, then every one exists as a `favourite` relation after migration,
   with its original timestamp.
2. Given the existing endpoints, then their response shape is unchanged — asserted by contract test.
3. Given the codebase after this task, then no `SavedArticle` model remains.
4. Given the migration run twice, then nothing duplicates.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** capture the contract fixture before the change.

**Risks / edge cases:** none large, provided the old model is actually removed rather than deprecated.

---

### T44.4a — Pins with actor, order and expiry `effort:M` · deps: T44.0a

**Goal / why:** an editor puts something first, and the pin does not outlive its reason.

**Personas:** 📊 Product · 🎨 Admin experience

**Current state:** `Entry.sortOrder` exists and is indexed alongside content type and status, so
manual ordering is partly there. There is no pin, no separate featured ordering and no expiry — an
editor who wants a piece at the top must reorder everything around it.

**Target state:** `pinnedAt`, `pinnedBy` and `pinnedOrder` — the precedent's exact field set — plus
`pinnedUntil`, which is the one thing it lacks. Permission-gated, recorded in change history, and
**per translation group**, so a pinned article is pinned in every locale.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/content/content-admin.service.ts`, `src/services/history/` (M37),
`src/worker.ts` (the lapse job).

**Sub-tasks:**

- [ ] The four fields, with an index supporting the pinned-first ordering.
- [ ] Expiry lapsing automatically through a scheduled job.
- [ ] Permission gate on pinning.
- [ ] Change history on pin, unpin and reorder.
- [ ] Pin state per translation group, not per locale entry.

**Acceptance Criteria (AC):**

1. Given a pin, then it records who pinned it, when, and its own order independent of `sortOrder`.
2. Given a pin with an expiry, then it lapses automatically at that time and the entry returns to
   ordinary ordering.
3. Given a pinned article in three locales, then it is pinned in all three — the state is per group.
4. Given an operator without the capability, then pinning is 403.
5. Given a pin, unpin or reorder, then change history records the actor.
6. Given the lapse job run twice, then nothing further changes.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 needs the job run against a clock past the expiry.

**Risks / edge cases:** the precedent has no expiry, and a pin from 2021 sitting at the top of a
listing is the predictable result.

---

### T44.4b — Pin ordering in lists and bulk reorder `effort:M` · deps: T44.4a

**Goal / why:** the pin has to actually surface, consistently, in both the storefront and the panel —
and reordering a listing should not be one request per entry.

**Personas:** 🎨 Admin experience · 🌐 API

**Current state:** list ordering is by `sortOrder` within content type and status.
`src/services/admin-bulk/entries.bulk.ts` exists and is the right home for a bulk reorder.

**Target state:** pinned entries first where the content type enables it, with the ordering rule
documented so the storefront and the panel agree; and bulk reordering through the existing bulk-action
registry.

**Affected files (likely):** `src/services/content/content-filter.ts`,
`src/services/content/content-read.service.ts`, `src/services/admin-bulk/entries.bulk.ts`,
`src/services/catalog/product-query.service.ts`.

**Sub-tasks:**

- [ ] Pinned-first ordering in every list surface, gated per content type.
- [ ] The rule documented once and applied everywhere — not re-derived per endpoint.
- [ ] Bulk reorder through the existing bulk registry.
- [ ] Pinned ordering interacts predictably with a caller-supplied sort — documented.

**Acceptance Criteria (AC):**

1. Given pinned entries, then they appear first in every list surface where the content type enables
   it — asserted per surface.
2. Given a caller-supplied sort, then the documented interaction applies and is the same in the
   storefront and the panel.
3. Given a bulk reorder of twenty entries, then it is one request and one change-history batch.
4. Given a lapsed pin, then the entry drops out of the pinned block without any further action.
5. Given a content type with pinning disabled, then ordering is unchanged from today.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 per surface, enumerated — this is the kind of rule that gets applied to two of
three list endpoints.

**Risks / edge cases:** pinning plus a caller sort is genuinely ambiguous. Decide it once, document it,
and assert the storefront and panel agree.

---

### T44.5a — The parent edge, with cycle and depth guards `effort:L` · deps: T44.0a

**Goal / why:** content that nests, without the two failure modes that make trees painful — cycles and
orphans.

**Personas:** 🗄️ Data · 📊 Product

**Current state:** entries are flat within a content type; there is no parent relationship.
`EntryReference` provides reference edges **with delete and publish integrity guards**, which is the
precedent for how a parent edge should behave in this codebase. The Quark precedent added `parent_id`
to its posts table two years after creating it.

**Target state:** an optional parent constrained to the **same content type and the same locale**,
with a configurable depth cap and cycle prevention **at write time** — not detected later by a
consistency job.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/content/content-admin.service.ts`, `src/services/content/entry-reference.service.ts`
(as the precedent), `src/services/content/content-type.service.ts`.

**Sub-tasks:**

- [ ] Optional `parentId`, constrained to the same type and locale.
- [ ] Cycle prevention at write time, including the self-parent case.
- [ ] Depth cap per content type, enforced on write.
- [ ] Hierarchy opt-in per content type — a flat type stays flat.
- [ ] Reuse the reference guards' shape rather than a new integrity mechanism.

**Acceptance Criteria (AC):**

1. Given a parent assignment creating a cycle — directly or through any chain length — then it is
   refused at write with a keyed error.
2. Given an entry set as its own parent, then it is refused.
3. Given a parent in a different content type or a different locale, then it is refused.
4. Given a depth beyond the configured cap, then it is refused naming the cap.
5. Given a content type without hierarchy enabled, then a parent cannot be set.
6. Given a deep chain, then the cycle check does not degrade — asserted at the depth cap.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 must test a long chain, not only A→B→A. The two-node case passes naive
implementations.

**Risks / edge cases:** cycle detection at write time costs a walk up the ancestors. The depth cap is
what bounds it, which is why the two belong in the same task.

---

### T44.5b — Materialised path, breadcrumbs and URLs `effort:M` · deps: T44.5a

> 🔴 **Entry criterion (M47 D47.3, 2026-08-29): M47 T47.1c must be on `main` before this task
> starts.** Composed URLs shipping without automatic redirects means every parent move silently
> breaks every descendant's links, which is the exact failure M47 exists to prevent. T47.1c writes
> the descendant-redirect behaviour, so this task consumes it rather than reimplementing it.

**Goal / why:** ancestor and descendant queries that do not recurse per row, and breadcrumbs that come
from the tree rather than from somewhere else.

**Personas:** 🗄️ Data · 📊 Product

**Current state:** `src/services/content/content-breadcrumb.service.ts` builds breadcrumbs today
**without a tree**, which means they are derived some other way — and that derivation becomes the
thing to replace.

**Target state:** a materialised path or equivalent maintained on write, so ancestors and descendants
are single indexed queries; breadcrumbs derived from it; and URL composition from the ancestor chain
where the content type opts in.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/content/content-breadcrumb.service.ts`, `src/services/content/content-read.service.ts`,
`src/services/seo/`.

**Sub-tasks:**

- [ ] Materialised path maintained on insert, move and delete.
- [ ] Ancestor and descendant queries as single indexed reads.
- [ ] Breadcrumbs derived from the path.
- [ ] URL composition from the chain, opt-in per content type.
- [ ] A moved subtree updates every descendant's path in one operation.

**Acceptance Criteria (AC):**

1. Given a nested entry, then its ancestors and its descendants are each retrievable in one indexed
   query — asserted by query count and plan.
2. Given a subtree moved, then every descendant's path is correct afterwards, in one operation.
3. Given breadcrumbs, then they are derived from the tree and match the ancestor chain exactly.
4. Given a content type opting into composed URLs, then the URL reflects the chain and changing a
   parent updates it — with the redirect consequence documented.
5. Given a flat content type, then breadcrumbs behave exactly as they do today.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 with a subtree several levels deep is where a naive per-row update shows itself.

**Risks / edge cases:** AC4's redirect consequence is real — a composed URL that changes when a parent
moves breaks every existing link unless M47's redirect machinery catches it.

---

### T44.5c — Delete and unpublish integrity, and sister parents `effort:M` · deps: T44.5b

**Goal / why:** what happens to the children, and what a parent in one language means in another.

**Personas:** 🗄️ Data · 🌍 i18n

**Current state:** `EntryReference`'s delete and publish integrity guards are the precedent to follow;
nothing exists for a parent edge.

**Target state:** deleting a parent with children is refused or reparents them per a **documented**
rule; unpublishing a parent has a defined effect on its descendants; and a piece's parent in one
locale resolves to that parent's sister in another.

**Affected files (likely):** `src/services/content/content-admin.service.ts`,
`src/services/content/entry-reference.service.ts`, `src/services/i18n/`.

**Sub-tasks:**

- [ ] Delete rule: refuse, or reparent to the grandparent — decided and documented.
- [ ] Unpublish rule: descendants' effect defined and enforced.
- [ ] Sister-locale parent resolution.
- [ ] A missing sister parent handled explicitly rather than producing an orphan.

**Acceptance Criteria (AC):**

1. Given a parent with children deleted, then the documented rule applies and no orphan exists —
   asserted by checking for orphans directly.
2. Given a parent unpublished, then its descendants behave per the documented rule and public reads
   are consistent with it.
3. Given a piece whose parent has a sister in another locale, then browsing that locale resolves to
   the sister.
4. Given a parent with **no** sister in the requested locale, then the documented fallback applies and
   no broken chain is served.
5. Given any of these operations, then change history records it.
6. Deleting a parent REPARENTS its children to the grandparent (D44.2); it neither cascades nor
   refuses.
7. Given a root node with children, then its children become roots.
8. Given the deletion, then the response reports how many nodes moved, and the audit row carries that
   count — an operator who did not expect to restructure the tree learns it from the response rather
   than from the site.
9. Given a tree deep enough to matter, then reparenting is one statement rather than one per node,
   asserted by query count.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1's orphan check should be a direct query, not an inference from the delete
succeeding.

**Risks / edge cases:** AC4 is the case that produces a half-translated tree, which is the normal state
of a multilingual site rather than an edge case.

---

### T44.6a — The filter registry contract `effort:M` · deps: T44.0a

**Goal / why:** filtering is the last closed module in the content path, and the registry pattern is
already used five times in this codebase.

**Personas:** 🌐 API · 👨‍💻 DX · 🗄️ Data

**Current state:** `src/services/content/content-filter.ts` handles content list filtering (with
tests) and `src/services/catalog/product-query.service.ts` does the catalogue including facets. Both
are effective and both are **closed** — a new filter means editing the module, a new content type
cannot contribute filters, and the panel cannot discover what a list supports.

**Target state:** each filter declares a key, the content types or list surfaces it applies to, its
parameter schema, whether it is public, and how it contributes to the query — in the same
`define`/`registry`/`types` shape with boot-time guards that admin-search, bulk actions, widgets,
features and sale rules already use.

**Affected files (likely):** new `src/services/content/filters/{define,registry,types}.ts`,
`src/services/content/content-filter.ts`, `src/services/catalog/product-query.service.ts`.

**Sub-tasks:**

- [ ] Definition contract with boot-time guards.
- [ ] Composition semantics documented — how two filters combine, and how a filter combines with
      itself.
- [ ] Applicability declared per surface and content type.
- [ ] Parameter schema validated per request.

**Acceptance Criteria (AC):**

1. Given a filter declaration with a duplicate key, an unknown surface or no parameter schema, then
   boot fails — asserted per case.
2. Given two filters applied together, then the documented composition semantics hold, asserted for
   the ambiguous combinations rather than only the obvious ones.
3. Given a filter applied twice with different values, then the documented behaviour holds.
4. Given a filter not applicable to a surface, then using it there is refused.
5. Given the registry, then its shape matches the existing five — stated in the MR.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2's ambiguous combinations are the specification. Write them down first.

**Risks / edge cases:** composition semantics left undocumented become whatever the implementation
happens to do, and then a client depends on it.

---

### T44.6b — Migrate the content and catalogue filters `effort:L` · deps: T44.6a

**Goal / why:** the registry is worth nothing until the two real filter modules are on it, and the
catalogue's facets make this the larger half.

**Personas:** 🗄️ Data · 🧪 QA

**Current state:** two effective, closed, tested modules — one with facets, which are an aggregation
concern on top of filtering.

**Target state:** both migrated with identical behaviour, their existing tests passing unmodified,
facets expressed through the registry rather than beside it.

**Affected files (likely):** `src/services/content/content-filter.ts`,
`src/services/catalog/product-query.service.ts`, `src/services/content/filters/`.

**Sub-tasks:**

- [ ] Content filters migrated one by one.
- [ ] Catalogue filters migrated, including facets.
- [ ] Facet computation expressed as part of the filter declaration.
- [ ] Existing tests pass unmodified.

**Acceptance Criteria (AC):**

1. Given the existing content-filter and product-query tests, then they pass **unmodified**.
2. Given every current filter, then it exists in the registry with identical behaviour — enumerated,
   so none is quietly dropped.
3. Given facets, then they are computed through the registry and their values are unchanged.
4. Given a query combining several migrated filters, then the result matches the pre-migration result
   exactly.
5. Given the codebase after this task, then no filter is applied outside the registry — stated in the
   MR.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 with the suite unmodified
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2's enumeration should be a list in the MR description, checked off.

**Risks / edge cases:** facets are the part that will not fit the first version of the contract.
Design the contract with them in mind rather than adding them afterwards.

---

### T44.6c — Index-support declaration that cannot lie `effort:M` · deps: T44.6a

**Goal / why:** #98 asks for a filter to declare its index support and for the flag to be unable to
lie. That is a real engineering problem and deserves its own task.

**Personas:** 🗄️ Data · 🧪 QA · ⚙️ DevOps

**Current state:** neither filter module declares anything about index support, and nothing verifies
it.

**Target state:** each filter declares the index it relies on; a boot-time or test-time check verifies
the index **exists**; and a performance test verifies the filter's query actually uses it. A filter
that claims support and does not get it fails the build, not production.

**Affected files (likely):** `src/services/content/filters/define.ts`, `prisma/schema.prisma`,
`test/performance/`, `docs/performance-budget.md`.

**Sub-tasks:**

- [ ] Index name declared on the filter.
- [ ] Boot-time check that the named index exists in the schema.
- [ ] A test asserting the query plan uses it, against a seeded dataset.
- [ ] A filter without index support explicitly marked and bounded — refused on large surfaces.

**Acceptance Criteria (AC):**

1. Given a filter naming an index that does not exist, then boot fails.
2. Given a filter whose query does not use its declared index, then the performance test fails —
   asserted by the query plan, not by timing.
3. Given a filter explicitly declared unindexed, then it is refused on surfaces above a documented
   size.
4. Given a filter declaring neither, then boot fails — there is no default.
5. Given the seeded dataset, then it is large enough for the plan to be meaningful.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; `docs/performance-budget.md` updated; no AI trace

**Test notes:** AC2 by plan rather than by timing is the whole point — a small dataset is fast even
with a sequential scan.

**Risks / edge cases:** query plans depend on statistics and data distribution, so the assertion needs
a realistically shaped dataset, not merely a large one.

---

### T44.6d — Public and admin filter separation, and discovery `effort:M` · deps: T44.6a

**Goal / why:** an internal field should be filterable in the panel without becoming a public query
surface — and the panel should be able to ask what a list supports.

**Personas:** 🔒 Security · 🌐 API · 🎨 Admin experience

**Current state:** filters are applied by whichever module handles the request; there is no
public/admin distinction and no discovery endpoint.

**Target state:** `public: boolean` on each declaration, enforced at the route layer; and a discovery
response listing the applicable filters and their parameter schemas per surface — feeding M35 T35.3's
field metadata contract so the panel and storefront build filter UIs generically.

**Affected files (likely):** `src/services/content/filters/`, `src/routes/content/`,
`src/routes/admin/`, M35's metadata contract.

**Sub-tasks:**

- [ ] `public` flag enforced at the route layer, not inside the filter.
- [ ] Discovery endpoint per surface, filtered by the caller's audience.
- [ ] Feed the M35 T35.3 metadata contract rather than inventing a second shape.
- [ ] An admin-only filter used publicly is refused, not ignored.

**Acceptance Criteria (AC):**

1. Given an admin-only filter used on a public endpoint, then the request is refused — asserted per
   filter, since this is a data-exposure boundary.
2. Given the public discovery response, then it contains only public filters.
3. Given the admin discovery response, then it contains both, marked.
4. Given the discovery response, then its shape matches M35 T35.3's metadata contract.
5. Given a new filter registered as public, then it appears in discovery with no route change.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — filters are a query surface over private fields
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 enumerated per admin-only filter — a single spot-check is not enough for a
boundary like this.

**Risks / edge cases:** a filter on an internal field is an oracle: even without returning the field,
filtering by it reveals its value one query at a time.

---

## Notifications sweep (🔔)

Most of this milestone is read-side and needs no messaging. The exceptions:

| Trigger                                  | To the user                                                             | To the operator / ops                           | Task      |
| ---------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------- | --------- |
| A pin lapses                             | —                                                                       | Your pin on _X_ has expired                     | T44.4a    |
| A favourited product comes back in stock | Handled by M38 T38.6's waitlist — **not** duplicated here               | —                                               | T44.3a    |
| A favourited product's price drops       | — **explicitly deferred**; it is marketing and needs M41 T41.4b consent | —                                               | IDEA-44.4 |
| Reaction abuse threshold tripped         | —                                                                       | Ops alert, through the existing anti-abuse path | T44.2b    |

**Explicit "no notification" decisions:** a view being recorded; a reaction being added; an entry being
favourited (the author is not told — a deliberate choice on a discreet storefront, and T44.0a may
revisit it).

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-44.1 — Trending content:** views over a rolling window rather than all time, which is what
  makes a "popular now" listing meaningful. T44.1b's daily series is the input · target M44 follow-up ·
  effort S.
- **IDEA-44.2 — Reading time and scroll depth:** a better engagement signal than a view for long-form
  content, and it needs no new privacy surface beyond what T44.1a establishes · target M44 follow-up ·
  effort M.
- **IDEA-44.3 — Drill-through from a count to its records:** folds in **IDEA-43.2** — which accounts
  favourited this piece, subject to the personal-data gate · target M43 · effort M.
- **IDEA-44.4 — Price-drop and back-in-stock alerts from favourites:** the wishlist is the clearest
  demand signal a catalogue produces, and M41 T41.4b's consent classification decides whether it may
  be acted on · target M41 follow-up · effort M.
- **IDEA-44.5 — Related content from the relation graph:** T44.3a's typed edges plus `EntryReference`
  are most of a "people who saved this also saved" query without any recommendation machinery ·
  target M44 follow-up · effort M.
- **IDEA-44.6 — Nested taxonomy terms:** the precedent's `tagging_labels.parent_id` gives categories a
  tree. M13's taxonomy is flat; T44.5's tree machinery would transfer · target M13 follow-up ·
  effort M.
- **IDEA-44.7 — Editorial collections as ordered lists:** a hand-curated sequence of entries that is
  neither a taxonomy nor a hierarchy — the "featured six" an editor arranges by hand · target M46 ·
  effort M.
- **IDEA-44.8 — Saved filter searches for visitors:** the storefront equivalent of saved views, built
  on T44.6's registry and T44.3a's relation table · target M44 follow-up · effort S.
- **IDEA-44.9 — Bot and crawler classification:** view counts are inflated by crawlers, and T44.1a
  deduplicates without classifying. Filtering them is a measurable accuracy improvement · target M44
  follow-up · effort M.
- **IDEA-44.10 — A general abuse-control module:** the precedent generalised `Modules/Tracker` across
  every public write surface; ours is UGC-specific. As public write endpoints multiply, one
  configurable mechanism beats several · target M20 follow-up · effort M.

## Decisions taken

### D44.1 — All four engagement surfaces are in scope: views, favourites, ratings and reviews, sharing.

Owner decision, 2026-08-30 (T44.0a). Ratings and reviews bring moderation with them, and that is not
new work — the UGC moderation engine already exists and a review is a UGC post with a score, never a
second moderation queue.

**Folded into:** T44.0a AC5-AC7.

### D44.2 — Deleting a parent REPARENTS its children to the grandparent; it never cascades and never refuses.

Both are defensible; the third option is the one that survives contact with an operator.

Refusing means an operator with a deep tree cannot delete anything without hand-moving every
descendant first, which is how people start deleting from the bottom and lose track. Cascading is
worse: one confirm click destroys an arbitrary amount of work, and a tree is exactly the shape where
"how much" is invisible at the moment of deciding.

Reparenting to the grandparent loses only the node that was asked for. A root's children become roots.
The operation reports how many nodes moved, and it is audited with the count — an operator who did not
expect to restructure the tree finds out from the response, not from the site.

**Folded into:** T44.5c AC6-AC9.

### D44.3 — Composed URLs require M47 T47.1c on `main` first. This is decided, not discovered.

Answered by M47 D47.3 on 2026-08-29, and the entry criterion is already written into T44.5b. A parent
move that changes a URL breaks every existing link unless redirects exist first, and the redirect
behaviour belongs to the milestone that owns redirects.

**Folded into:** T44.5b — see the entry-criterion note already at the head of that task.

### D44.4 — Ratings carry a negative value; every engagement action requires a signed-in account.

**Decided by the owner 2026-09-01, closing T44.0a.** D44.1 put all four surfaces in scope; these were
the two questions it left, and both are brand decisions rather than technical ones.

**The negative value exists.** A rating that can only be positive is not a measure, it is a
decoration, and an operator reading it cannot tell a well-received piece from an unremarked one. So
the score carries its full range and a low score is visible where the surface is public.

**Engagement requires sign-in.** Reactions, ratings and favourites are actions of an account, not of
a browser. This is the decision that makes T44.2b's abuse control tractable: with an account behind
every action, the controls are per-actor and reuse what already exists, rather than the
address-and-fingerprint guessing an anonymous surface would force.

**View counts are the deliberate exception** and stay anonymous — they are a measurement, not an
action, and requiring sign-in to be counted would make the measurement wrong. That is exactly why
T44.1a's deduplication key is a salted, rotating hash rather than an identity: the one anonymous
surface is also the one that must not become identifying.

**Consequences to write against, not to re-decide:**

- T44.2a's reaction value is signed; nothing clamps it at zero.
- T44.2b's abuse controls are per-account. No anonymous reaction path exists to defend.
- A review is a UGC post carrying a score, entering the EXISTING moderation queue (T44.0a AC6) — a
  low score is moderated for conduct, never for being low.
- T44.1a stays anonymous and per-D44.4 is the only surface that is.

### D44.5 — T44.2b reuses M47's abuse control, NOT `ugc-antiabuse.service.ts`. The AC as written is superseded.

Raised by the M44 lane 2026-09-01 and ratified the same day. T44.2b names
`src/services/ugc/ugc-antiabuse.service.ts` as the service to reuse. **That instruction is stale, and
following it would have been the wrong control.**

`ugc-antiabuse` is a proof-of-work gate. Proof of work exists to bound an **anonymous** surface —
it makes an unidentified caller pay for each attempt because there is no account to rate-limit. D44.4
then removed the anonymous path: every engagement action except the view count requires a signed-in
account. A PoW challenge in front of an authenticated action is friction that buys nothing, because
the account is already the better control.

So the reaction path declares `engagement.reaction` as a **sensitive action** under M47's abuse
control, and its refusals feed the same counter every other public surface feeds. That machinery did
not exist when this breakdown was written — M47 landed 2026-09-01 — which is the whole reason the AC
named the only thing available at the time.

**This is also what IDEA-44.10 asked for**: "a general abuse-control module… the precedent
generalised `Modules/Tracker` across every surface". The idea is satisfied by reuse rather than by a
new module, and can be closed rather than carried.

**Recorded rather than silently substituted** because "reuse the existing service" was an explicit
acceptance criterion, and a reviewer checking T44.2b against the document would otherwise find a
service that is not there. The AC is met in intent — one abuse control, not a second one — and not
met in letter.

## Risks & open questions

**Every question this section once carried has been answered.** They are listed with their answers
rather than deleted, because a reader who finds only the answer cannot tell whether the alternative
was considered or never noticed.

1. **The read path must not write.** The precedent increments a counter inside its read controller
   with a read-then-write, which is both a write on every read and a lost-update race. T44.1a AC1 and
   AC7 are the counter-assertions.
2. **This milestone stores visitor data for the first time.** No raw IP, no user agent, a salted and
   rotating hash, and a purgeable raw table. The precedent's `rates` table stores all four raw fields
   per vote, which is what not to do. Since 2026-08-31 this also means a classification in
   `personal-data.ts` — see the ground-that-moved section; the registry will not let the model exist
   unclassified.
3. **A polymorphic edge loses referential integrity.** T44.3a AC6's cleanup has to be a mechanism,
   not an intention.
4. **T44.6b is the largest single migration here.** Two effective, tested modules move onto a new
   contract, and the evidence it went well is their tests passing unmodified.
5. **The five new entry-hanging models are the trap this document did not originally name.** Each
   must declare a copy behaviour or `entry-copy-behaviour.test.ts` fails naming it. Decide the answer
   with the task; discovering it at the end of the milestone is how a lane loses a day.
6. ~~Which engagement surfaces belong on this storefront at all?~~ **Answered: D44.1** — all four —
   and **D44.4** for the two questions D44.1 left: the negative value exists, and engagement requires
   sign-in.
7. ~~Delete a parent — refuse, or reparent to the grandparent?~~ **Answered: D44.2** — reparent to the
   grandparent; never cascade, never refuse.
8. ~~Do composed URLs require M47's redirects to land first?~~ **Answered: D44.3, and satisfied** —
   M47 T47.1c is on `main` as of 2026-09-01. The live obligation now runs the other way: T44.5b's
   materialised path is what lets M47 finish #485 AC3/AC7/AC8, and #420 carries that entry criterion.
