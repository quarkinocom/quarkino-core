# Milestone M47 — Links, Redirects & Abuse Control (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 21 of 21 issues closed. The status line below is the one this document carried while the milestone was built.
>
> Status: **APPROVED and briefed, 2026-08-29.** Every open question is answered in
> `## Decisions taken` and folded into the task it affects as a numbered acceptance criterion.
> Ready for a parallel session: `/do-milestone M47`.
>
> Issues #108–#112 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T47.<n><letter>`.

## Recap — goal (from → to)

- **From:** four independent gaps. Nothing collects a not-found, and **there is no redirect table at
  all** — changing an entry's slug breaks every existing link with no mitigation. There are no short
  links. Rate limiting and anti-automation are real and working
  (`src/services/security/anti-automation.service.ts`, `captcha.ts`, `login-attempt.service.ts`,
  per-endpoint limits like `OTP_REQUEST_MAX_PER_WINDOW`) but nothing **persists** across windows, so
  an attacker who waits accumulates no consequence. And `src/services/seo/sitemap.service.ts`
  knows its sources directly, so a new publicly-addressable thing is missing from the sitemap
  silently.
- **To:** failing URLs collected and turnable into redirects, redirects created automatically on slug
  change, short links that measure without tracking, persistent blocks that escalate and can be
  lifted, and a sitemap that assembles itself.

**Effort:** M–L. **Deps:** existing rate limiting and anti-automation, reviewed — T47.3 **extends**
them rather than replacing them. **Related:** M44 T44.5b (composed URLs change when a parent moves,
which is exactly what T47.1c must catch).

Four small capabilities that each pay for themselves quickly, and three of them are security-shaped.

## What the Quark precedent actually shows

Two of the four have a precedent, one has a partial one, and one has none — and the absence is itself
informative.

### Take

| Finding                                                                                                                                                                                                    | Where             | Why it matters                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔑 **A short link targets either a URL or a record** — `forwarder_links(title, slug, link, used_count, is_manual, description)`, later gaining `model_name`, `model_id` and `main_url`                     | `forwarder_links` | T47.2's "target that is either an internal record or an allow-listed URL", in production. The later migration adding the model reference shows a URL-only version was found insufficient.     |
| **`is_manual`** distinguishes an operator-chosen key from a generated one                                                                                                                                  | `forwarder_links` | Confirms T47.2's two creation paths, including minting automatically for content types that opt in.                                                                                           |
| 🔑 **A materialised sitemap table** — `map_links(model_name, class_name, group, batch, url, change_frequency, priority, modified_at, placed_at, by_mapper)`                                                | `map_links`       | `class_name` **is** the contributor, `batch` **is** the sitemap-index split, and `by_mapper` distinguishes auto-collected from manual. Three of T47.4's requirements each have a column here. |
| **Per-URL `change_frequency` and `priority`** rather than per-source defaults                                                                                                                              | `map_links`       | Confirms the contributor should declare them per URL, as #111 proposes.                                                                                                                       |
| **`tracker_actions(slug, allowed_count, blacked_time, period)` + `tracker_ips(ip, user_id, action_id, status, black_expires_at, note)`** — per-action thresholds and an **expiring** blacklist with a note | `Modules/Tracker` | T47.3's policy and block-record shape, confirmed — including that a block carries a note and an expiry rather than being permanent.                                                           |

### Refuse

| Anti-pattern                                                                                                                         | Evidence          | Our rule                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴 **A per-click PII row.** `forwarder_logs(link_id, ip, os, browser, user_agent)` — one row per click, with four identifying fields | `forwarder_logs`  | This is the **second** table in this codebase with exactly that payload (`rates` is the first, see M44). It is a pattern there, not an oversight. #109 says measurement is "aggregate and privacy-respecting: counts and coarse buckets", and T47.2b holds to it. |
| 🔴 **Bare IPs stored indefinitely** in `tracker_logs` and `tracker_ips`                                                              | `Modules/Tracker` | Abuse control needs a key and an expiry, not an address book. Where an IP is genuinely needed it is hashed, and every record expires.                                                                                                                             |
| 🔴 **No redirect table anywhere in 57 modules.** Neither a broken-link collector nor a slug-change redirect exists                   | —                 | The highest-value item in this milestone — an automatic redirect when a slug changes — was never built there either. There is nothing to copy and the traffic loss is silent, which is precisely why #108 calls it out.                                           |
| 🔴 **The sitemap table is materialised, one row per URL**                                                                            | `map_links`       | Worth weighing rather than dismissing — it buys cheap regeneration and a queryable sitemap, at the cost of a table that grows with the site. #111 assumes a **streaming** source. T47.4a decides deliberately and records why.                                    |

## Entry criteria

- [ ] Existing rate limiting and anti-automation reviewed — T47.3 extends
      `src/services/security/` rather than replacing it, and the review is what confirms where the
      seam is.
- [ ] Owner approves this breakdown.

## Exit criteria — the milestone DoD

1. Failing URLs are collected in aggregate, and an operator can turn one into a redirect.
2. **A slug change creates its own redirect**, so accumulated traffic never breaks.
3. Redirects and short links cannot loop, cannot chain unboundedly, and cannot be used as an open
   redirector — same-origin by default, external targets allow-listed.
4. Click measurement stores counts and coarse buckets, never a per-visitor row.
5. A repeat offender against a sensitive action is blocked persistently, with an escalating duration,
   a required expiry, and a documented, fast lift path.
6. The sitemap assembles from contributors, splits across an index, handles locales, and never
   contains excluded content — in either format.
7. Green gate on every commit; no AI trace.

## Task dependency order

```
T47.1a  the not-found collector
T47.1b  the redirect record + constrained targets
   ├── T47.1c  automatic redirects on slug change
   └── T47.1d  resolution, loops, chain depth
          └── T47.2a  short links: model, targets, keys
                 └── T47.2b  resolution + privacy-respecting measurement

T47.3a  per-action policies + the block record
   ├── T47.3b  automatic blocking from repeated failures
   ├── T47.3c  early cheap refusal
   └── T47.3d  operator surface, false positives, appeal

T47.4a  the contributor registry
   ├── T47.4b  index splitting, locales, exclusions
   └── T47.4c  the HTML sitemap + regeneration
```

## Effort roll-up

| Task   | Effort | Task   | Effort |
| ------ | ------ | ------ | ------ |
| T47.1a | M      | T47.3a | M      |
| T47.1b | M      | T47.3b | M      |
| T47.1c | M      | T47.3c | M      |
| T47.1d | M      | T47.3d | M      |
| T47.2a | M      | T47.4a | M      |
| T47.2b | M      | T47.4b | L      |
|        |        | T47.4c | M      |

**1 L + 12 M.** The four groups are independent and can ship separately in any order.

---

### T47.1a — The not-found collector `effort:M` · deps: none

**Goal / why:** you cannot fix what you cannot see. A not-found is currently served and forgotten.

**Personas:** 📊 Product · 🎨 Admin experience · 🗄️ Data

**Current state:** nothing collects failures.

**Target state:** an **aggregated** record per normalised path — count, first and last seen, and
referrer where present — rather than one row per request, so a crawler hammering a dead URL produces
one row rather than fifty thousand.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/seo/not-found.service.ts`, `src/plugins/error-handler.ts`,
`src/routes/admin/`.

**Sub-tasks:**

- [ ] Path normalisation — case, trailing slash, query handling — decided and documented.
- [ ] Aggregated upsert with a count, not an insert per request.
- [ ] Referrer captured where present, bounded in length; no IP, no user agent.
- [ ] Bounded cardinality: a cap on distinct paths, with the eviction rule documented.
- [ ] Operator list sorted by count, filterable, with a dismiss action.
- [ ] Recording is asynchronous and never delays the 404 response.

**Acceptance Criteria (AC):**

1. Given a thousand requests to the same missing path, then one row exists with a count of a thousand.
2. Given paths differing only by the normalisation rules, then they aggregate to one row.
3. Given the collector, then no IP and no user agent is stored — asserted against a request carrying
   both.
4. Given a flood of distinct random paths, then the table's cardinality stays bounded and the
   documented eviction applies.
5. Given the 404 path, then its latency is unchanged within the performance budget.
6. Given a dismissed path, then it stops appearing and does not resurface on the next hit unless
   configured to.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC4 is the one that matters operationally — a scanner generates thousands of unique
paths in minutes.

**Risks / edge cases:** an unbounded collector is a table that a single scanner fills. The cap is not
a refinement.

---

### T47.1b — The redirect record and constrained targets `effort:M` · deps: none

**Goal / why:** the record itself, and the constraint that stops it becoming a phishing tool.

**Personas:** 🔒 Security · 📊 Product

**Current state:** no redirect table exists at all, in this codebase or in the precedent.

**Target state:** source path, target, status code (301 or 302), enabled flag, hit count, and
provenance (manual or automatic). 🔒 **Targets are same-origin by default; an external target requires
an explicit allow-list entry** — an unconstrained redirect manager is an open redirector and it will
be found and used.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/seo/redirect.service.ts`, `src/routes/admin/`,
`src/services/settings/`.

**Sub-tasks:**

- [ ] Redirect model with provenance and hit count.
- [ ] Same-origin enforcement, with an allow-list for external hosts.
- [ ] Status code restricted to 301 and 302, with the difference documented for operators.
- [ ] Source normalised by the same rules as T47.1a.
- [ ] Creating a redirect from a collected not-found, in one action.
- [ ] Every create, edit and delete audited.

**Acceptance Criteria (AC):**

1. Given an external target not on the allow-list, then the redirect is refused at save — asserted
   with several evasion shapes, including protocol-relative and userinfo-bearing URLs.
2. Given a same-origin target, then it is accepted.
3. Given an allow-listed external host, then it is accepted and the allow-listing is audited.
4. Given a status code other than 301 or 302, then it is refused.
5. Given a collected not-found, then an operator can turn it into a redirect in one action and it
   disappears from the queue.
6. Given any redirect change, then it is audited with the actor.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 with an evasion corpus
- [ ] Green gate; 🔒 **security cleared** — this is an open-redirect surface
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC1's corpus should include `//evil.example`, `https:/\/\evil.example`,
`https://ourdomain.example@evil.example` and a percent-encoded variant of each. Naive same-origin
checks pass the plain cases and fail these.

**Risks / edge cases:** open-redirect validation is a well-known class of bug with a well-known set of
evasions. Write the corpus first.

---

### T47.1c — Automatic redirects on slug change `effort:M` · deps: T47.1b

**Goal / why:** #108 calls this the single highest-value part of the task, and the precedent never
built it. A slug change silently discards accumulated search traffic.

**Personas:** 📊 Product · 🗄️ Data

**Current state:** `urlKey` and slug history are exactly the data that would prevent this, and nothing
uses them for it. Changing a slug breaks every existing link.

**Target state:** when an entry's slug or URL key changes, a redirect from the old path is created
automatically, marked automatic. This must also fire for **composed URLs** (M44 T44.5b) where moving a
parent changes a descendant's path — which is a bulk case, not a single one.

**Affected files (likely):** `src/services/content/content-admin.service.ts`,
`src/services/seo/redirect.service.ts`, `src/services/content/content-url.service.ts`,
`src/services/catalog/`.

**Sub-tasks:**

- [ ] Hook the slug and URL-key change paths — enumerated, since there is more than one.
- [ ] Composed-URL case: a parent move creates redirects for every affected descendant, in one
      operation.
- [ ] Do not create a redirect where the old path was never public.
- [ ] Collapse a chain: A→B then B→C becomes A→C rather than a two-hop chain.
- [ ] An automatic redirect is editable and deletable by an operator.

**Acceptance Criteria (AC):**

1. Given an entry's slug changed, then a redirect from the old path to the new one exists, marked
   automatic.
2. Given the slug changed twice, then the oldest path still resolves to the newest — the chain is
   collapsed, not walked.
3. Given a parent moved in a hierarchy with composed URLs, then every affected descendant gets its
   redirect, in one operation.
4. Given an entry that was never published, then no redirect is created for its old path.
5. Given a slug changed back to a previous value, then no redirect loop exists — asserted directly.
6. Given every path that can change a slug or URL key, then each creates a redirect — asserted **per
   path**.
7. Given a parent slug change, then redirects are created for every descendant whose composed URL
   changed (D47.3) — written here, by the milestone that owns redirects, rather than later by the one
   that needs them.
8. Given a descendant redirect, then it is subject to the same chain-depth and loop rules as a manual
   one (T47.1d); a generated redirect is not a privileged kind.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC6 enumerated per path
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC5 is the case that produces an infinite loop in production and is trivial to test.

**Risks / edge cases:** AC6 rots. Prefer hooking the single place a URL key is written, and assert
that property, over adding a call at each caller.

---

### T47.1d — Resolution, loops and chain depth `effort:M` · deps: T47.1b

**Goal / why:** serving the redirect fast, safely, and without becoming a per-request cost.

**Personas:** ⚙️ DevOps · 🔒 Security

**Current state:** nothing resolves redirects, because none exist.

**Target state:** resolution happens **before** the not-found response, is cached, is measured, and
enforces a maximum chain depth at resolution as well as loop detection at write time.

**Affected files (likely):** `src/services/seo/redirect.service.ts`, `src/plugins/`,
`src/app.ts`, `docs/performance-budget.md`.

**Sub-tasks:**

- [ ] Resolution ahead of the 404, cached with invalidation on redirect change.
- [ ] Loop detection at write time; maximum chain depth at resolution.
- [ ] Hit count incremented without a synchronous write per request.
- [ ] Cost measured — a lookup on every 404 must not become a lookup on every request.
- [ ] A disabled redirect is skipped and the 404 is served.

**Acceptance Criteria (AC):**

1. Given a redirect that would create a loop, then it is refused at write time.
2. Given a chain longer than the maximum depth, then resolution stops and serves a 404 rather than
   looping.
3. Given a request that is not a redirect, then no measurable cost is added — asserted against the
   performance budget.
4. Given a redirect changed, then the cache reflects it on the next request.
5. Given hit counting, then it does not write synchronously per request — asserted by write count.
6. Given a disabled redirect, then the 404 is served instead.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; `docs/performance-budget.md` updated; no AI trace

**Test notes:** AC3 is what keeps this feature from taxing every successful request in the system.

**Risks / edge cases:** loop detection at write time is defeated by two edits that are individually
fine. The depth cap at resolution is the belt to that braces.

---

### T47.2a — Short links: model, targets and keys `effort:M` · deps: T47.1b

**Goal / why:** a tidy, measurable link — sharing the constraint model T47.1b already established
rather than reimplementing it.

**Personas:** 📊 Product · 🔒 Security

**Current state:** nothing. Sharing means the full URL.

**Target state:** a generated or operator-chosen key, a target that is either an internal record or an
allow-listed URL, an optional expiry, an enabled flag and a click count. **Keys are unguessable where
the target is not public**, so a short link to something private is not enumerable.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/seo/short-link.service.ts`, `src/routes/`, `src/routes/admin/`.

**Sub-tasks:**

- [ ] Model with key, target (record reference or URL), expiry, enabled, count.
- [ ] Reuse T47.1b's target constraint — same allow-list, same evasion corpus.
- [ ] Key generation: short and sequential-looking for public targets, long and unguessable otherwise.
- [ ] Operator-chosen keys validated and reserved words refused.
- [ ] Optional automatic minting for content types that opt in.
- [ ] Expiry and disable both honoured at resolution.

**Acceptance Criteria (AC):**

1. Given a short link to a non-public target, then its key is unguessable and the space is not
   enumerable — asserted on key entropy.
2. Given an external target not on the allow-list, then it is refused — the **same** corpus as T47.1b.
3. Given an operator-chosen key colliding with an existing key or a reserved path, then it is refused.
4. Given an expired or disabled link, then it does not resolve.
5. Given a content type opting into automatic minting, then new entries get a link with no operator
   action.
6. Given the target record deleted, then the link stops resolving rather than 500ing.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — a short link is a redirect with the same abuse profile
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 should literally reuse T47.1b's corpus — if it needs a different one, the
constraint was implemented twice.

**Risks / edge cases:** short, guessable keys pointing at private targets are the classic short-link
leak. The entropy has to follow the target's visibility.

---

### T47.2b — Resolution and privacy-respecting measurement `effort:M` · deps: T47.2a

**Goal / why:** measure the link without building the per-click PII table the precedent built.

**Personas:** 🔒 Security · 📊 Product · ⚙️ DevOps

**Current state:** nothing. The precedent's `forwarder_logs` stores `ip`, `os`, `browser` and
`user_agent` per click — the same payload as its `rates` table, which makes it a pattern rather than
an oversight.

**Target state:** a fast cached redirect on a short path, with **aggregate** measurement — a total
count and coarse time buckets, and nothing per visitor beyond what M44 T44.1's rules already allow.

**Affected files (likely):** `src/services/seo/short-link.service.ts`, `src/routes/`,
`src/worker.ts`, `docs/performance-budget.md`.

**Sub-tasks:**

- [ ] Cached resolution on a short path, measured for cost.
- [ ] Aggregate click counts by day, not per click.
- [ ] Counting asynchronous, never blocking the redirect.
- [ ] Explicitly store no IP, no user agent, no per-visitor identifier.
- [ ] Click series available to M43's reporting.

**Acceptance Criteria (AC):**

1. Given a click, then no IP, user agent, browser or OS is stored — asserted against a request
   carrying all four.
2. Given a thousand clicks, then aggregate counts are correct and a thousand rows are **not** created.
3. Given a click, then the redirect is served without waiting for the count to be written.
4. Given resolution, then it is cached and within the performance budget.
5. Given the click series, then it is available per day for reporting.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; `docs/performance-budget.md` updated; no AI trace

**Test notes:** AC1 is the leak test and takes one fixture.

**Risks / edge cases:** "we might want per-click detail later" is how the PII table gets built. If it
is ever wanted, it is a separate decision with a consent question attached.

---

### T47.3a — Per-action policies and the block record `effort:M` · deps: none

**Goal / why:** rate limiting bounds a burst; a persistent block bounds a campaign. Credential
stuffing, OTP mining and card testing all outlast a rate-limit window.

**Personas:** 🔒 Security · ⚙️ DevOps

**Current state:** the immediate controls work — rate limiting, `anti-automation.service.ts`,
`captcha.ts`, `login-attempt.service.ts` with lockout decisions, and per-endpoint limits such as
`OTP_REQUEST_MAX_PER_WINDOW`. What is missing is **persistence and aggregation across actions**: an
attacker distributing attempts just under each threshold accumulates no consequence. The precedent
has exactly this in `tracker_actions` + `tracker_ips`, with an expiring blacklist and a note.

**Target state:** per-action policies — a threshold, an observation window, and an **escalating** block
duration for repeat offences — and a block record carrying the address or range, the action or all
actions, the reason, who or what created it, an expiry and notes.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/security/ip-block.service.ts`, `src/services/security/anti-automation.service.ts`,
`src/services/settings/`.

**Sub-tasks:**

- [ ] Sensitive actions declared: sign-in, OTP request and verify, password reset, payment attempt,
      public upload, form submission.
- [ ] Policy per action: threshold, window, escalating durations.
- [ ] Block record with a **required** expiry — no permanent-by-default block.
- [ ] Addresses stored hashed where feasible; ranges supported.
- [ ] Extends the existing security services; does not replace them.

**Acceptance Criteria (AC):**

1. Given a declared action, then it has a policy, and an action without one cannot be marked
   sensitive — boot fails.
2. Given a block record, then it has an expiry — a block with none is impossible at the database
   level.
3. Given repeat offences, then the block duration escalates per the documented schedule.
4. Given the existing rate limiters, then their behaviour is unchanged — this is additive.
5. Given a stored address, then the retention and hashing rule is applied and documented.
6. Given a range block, then it matches correctly, including at its boundaries.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; docs updated; no AI trace

**Test notes:** AC4 protects the working controls — the existing security suite should pass
unmodified.

**Risks / edge cases:** a permanent block is a support ticket that arrives months later with no
context. The required expiry is why the precedent's `black_expires_at` is worth copying.

---

### T47.3b — Automatic blocking from repeated failures `effort:M` · deps: T47.3a

**Goal / why:** the mechanism that actually stops the campaign.

**Personas:** 🔒 Security · ⚙️ DevOps

**Current state:** failures are counted per limiter and forgotten when the window resets.

**Target state:** failures against declared sensitive actions accumulate across windows and **across
actions**, and cross a threshold into a block with an escalating duration.

**Affected files (likely):** `src/services/security/ip-block.service.ts`,
`src/services/auth/login-attempt.service.ts`, `src/services/security/anti-automation.service.ts`,
`src/services/notifications/events/ops.events.ts`.

**Sub-tasks:**

- [ ] Failure accumulation per address per action, and an aggregate across actions.
- [ ] Threshold crossing creates a block at the escalated duration.
- [ ] Counting decays, so an old failure does not contribute forever.
- [ ] 🔔 ops notification when an automatic block is created, rate-limited so a campaign is one alert.
- [ ] Never block an **authenticated session that has already proved itself**.

**Acceptance Criteria (AC):**

1. Given repeated failures crossing the threshold, then a block is created with the correct duration.
2. Given failures distributed just under each individual action's threshold, then the cross-action
   aggregate still triggers — this is the gap the task exists to close.
3. Given a previously blocked address offending again, then the duration escalates.
4. Given old failures beyond the decay window, then they do not contribute.
5. Given an authenticated session that has already proved itself, then it is not blocked by an address
   rule.
6. Given a campaign producing many blocks, then ops receives a bounded number of notifications, not
   one per block.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; docs updated; no AI trace

**Test notes:** AC2 is the whole point and needs a scenario that stays under every single-action
threshold.

**Risks / edge cases:** AC5 is the one that prevents a self-inflicted outage — an office behind one
address where one person mistypes a password repeatedly.

---

### T47.3c — Early, cheap refusal `effort:M` · deps: T47.3a

**Goal / why:** a blocked request must cost almost nothing, or the block becomes the attack's
amplifier.

**Personas:** ⚙️ DevOps · 🔒 Security

**Current state:** every request goes through the ordinary pipeline.

**Target state:** blocked requests refused **before authentication and before any database work**,
from a fast in-memory or Redis-backed check, with the response giving nothing away.

**Affected files (likely):** `src/plugins/`, `src/app.ts`,
`src/services/security/ip-block.service.ts`, `docs/performance-budget.md`.

**Sub-tasks:**

- [ ] Check in the earliest hook, ahead of authentication — consistent with the `onRequest` ordering
      already established here.
- [ ] Cached block set with a bounded refresh, not a query per request.
- [ ] Response reveals nothing about why or for how long.
- [ ] Cost measured for both the blocked and unblocked paths.

**Acceptance Criteria (AC):**

1. Given a blocked address, then the request is refused before authentication and before any database
   query — asserted by query count.
2. Given an unblocked request, then the added cost is within the performance budget — asserted.
3. Given the block set changed, then it takes effect within the documented refresh window.
4. Given a blocked response, then it discloses neither the reason nor the expiry.
5. Given the cache unavailable, then the documented fallback applies — fail open or closed, decided
   deliberately.
6. Given the shared store is unreachable, then each instance limits from its own in-memory counter at
   `limit / expectedInstances` (D47.2) — the limiter neither fails open nor fails closed.
7. Given the degraded mode is entered or left, then it is logged ONCE per transition, never per
   request, so an outage produces a signal rather than a flood.
8. Given the degraded path, then it is tested with the store actually unreachable rather than with a
   mocked error — a fallback only ever exercised through a mock is a fallback nobody has run.
9. Given an authentication-adjacent action, then it stays fail-CLOSED under store failure: a bounded
   local counter on a credential endpoint is a limit an attacker multiplies by the instance count.
10. Given recovery, then counters resume from the shared store without a burst — leaving the degraded
    mode must not hand every instance a fresh full allowance at once.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; `docs/performance-budget.md` updated; no AI trace

**Test notes:** AC1 by query count is the assertion that makes "cheap" real.

**Risks / edge cases:** AC5's fail-open-or-closed decision matters. Failing closed during a Redis
outage takes the site down; failing open removes the control exactly when it may be needed.

---

### T47.3d — Operator surface, false positives and appeal `effort:M` · deps: T47.3b

**Goal / why:** #110 states it plainly — false positives are **expected and planned for**. Shared
addresses behind corporate NAT and mobile carriers mean a block can affect innocent users.

**Personas:** 🎨 Admin experience · 🔒 Security · 📊 Product

**Current state:** no block list exists, so there is nothing to see or lift.

**Target state:** an operator list of active and expired blocks, with the reason, the action, the
creator and the expiry; manual block and lift, both audited, with an expiry **required** on a manual
block; and a documented appeal path a blocked user can actually follow.

**Affected files (likely):** `src/routes/admin/security.routes.ts`,
`src/services/security/ip-block.service.ts`, `src/services/audit/audit.service.ts`,
`docs/production-checklist.md`.

**Sub-tasks:**

- [ ] List with filters and the block's full context.
- [ ] Manual block with a required expiry and a note.
- [ ] Lift, taking effect within the T47.3c refresh window.
- [ ] Both audited with the actor.
- [ ] Appeal path documented, and reachable from the blocked response without disclosing the block.
- [ ] Ops visibility: how many blocks are active, and the trend.

**Acceptance Criteria (AC):**

1. Given an active block, then an operator sees the address, action, reason, creator and expiry.
2. Given a lift, then the address is unblocked within the documented refresh window — asserted.
3. Given a manual block with no expiry, then it is refused.
4. Given any block or lift, then it is audited with the actor.
5. Given a blocked user following the documented appeal path, then it works without the response
   having disclosed the block.
6. Given the ops view, then active block count and trend are visible.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; documented in the production checklist; no AI trace
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated

**Test notes:** AC2's timing is what makes a false positive survivable — measure it rather than
assuming the cache is fast.

**Risks / edge cases:** a block that takes an hour to lift because of a cache TTL is, to the person
affected, a block that was not lifted.

---

### T47.4a — The sitemap contributor registry `effort:M` · deps: none

**Goal / why:** the generator currently knows its sources directly, so adding a publicly-addressable
thing means editing it — and forgetting is silent, since nothing fails.

**Personas:** 📊 Product · 🌐 API

**Current state:** `src/services/seo/sitemap.service.ts` generates the XML and `GET /seo/sitemap` and
`/seo/robots` serve it. Per-entry SEO and JSON-LD exist. The precedent's `map_links` carries a
`class_name` — the contributor — alongside `group`, `batch`, `change_frequency` and `priority`.

**Target state:** a contributor registry in the house pattern: each declares its key, whether it is
enabled, and a source of URLs with last-modified, change frequency and priority. Content types,
taxonomy terms, product listings, short-linked pages and static routes all become contributors.

> **Design decision to record:** the precedent **materialises** one row per URL, which buys cheap
> regeneration and a queryable sitemap at the cost of a table that grows with the site. #111 assumes a
> **streaming** source. Decide here and record why.

**Affected files (likely):** new `src/services/seo/sitemap/{define,registry,types}.ts`,
`src/services/seo/sitemap.service.ts`, contributor modules per area.

**Sub-tasks:**

- [ ] Decide and record: materialise or stream.
- [ ] Definition contract with boot-time guards, mirroring the existing registries.
- [ ] Contributors for content types, taxonomy terms, products, short links and static routes.
- [ ] Per-URL last-modified, change frequency and priority, as the precedent has.
- [ ] A guard that a publicly-addressable content type without a contributor is **detectable**.

**Acceptance Criteria (AC):**

1. Given a registered contributor, then its URLs appear with no change to the generator.
2. Given a duplicate contributor key or one with no source, then boot fails.
3. Given a new publicly-addressable content type with no contributor, then the guard detects it —
   asserted, since silence is the current failure.
4. Given each URL, then its last-modified, change frequency and priority come from the contributor.
5. Given the materialise-or-stream decision, then it is recorded with its reasoning.
6. Given a sitemap request, then the response comes from the materialised shard (D47.1); no request
   ever walks the whole content tree.
7. Given a shard that is missing, then exactly that one shard is built synchronously and stored — a
   cold instance answers correctly rather than 404 until a job has run.
8. Given a hundred content changes inside the debounce window, then one regeneration runs, not a
   hundred — asserted by counting jobs, not by timing.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC3 is the anti-silence assertion and is the reason this is a registry rather than a
refactor.

**Risks / edge cases:** a registry that still requires someone to remember to register solves half the
problem. AC3's guard is the other half.

---

### T47.4b — Index splitting, locales and exclusions `effort:L` · deps: T47.4a

**Goal / why:** correctness at size, across languages, and — most importantly — never publishing
something that should not be public.

**Personas:** 📊 Product · 🌍 i18n · 🔒 Security

**Current state:** a single sitemap file, no index, no alternate-language links, and exclusion handled
however the current generator handles it.

**Target state:** sitemap-index support so a large site splits within the size and count limits (the
precedent's `batch` column is exactly this); alternate-language links for sister entries; and
**excluded content stays excluded** — unpublished, access-restricted (M48) and no-index entries never
appear, in either format.

**Affected files (likely):** `src/services/seo/sitemap.service.ts`, `src/services/i18n/`,
`src/services/content/seo/`, M48's entitlement service.

**Sub-tasks:**

- [ ] Index splitting at the documented size and count limits.
- [ ] Alternate-language links for sister entries, both directions.
- [ ] Exclusion: unpublished, no-index, and entitlement-restricted (M48 T48.2).
- [ ] Exclusion enforced in **one** place, shared by both formats.
- [ ] Generation cost measured.

**Acceptance Criteria (AC):**

1. Given more URLs than the per-file limit, then the sitemap splits and the index references every
   file correctly.
2. Given an entry with sisters, then each locale's URL carries alternate links to the others.
3. Given an unpublished, no-index or entitlement-restricted entry, then it appears in **neither**
   format — asserted per exclusion reason and per format.
4. Given exclusion, then it is one implementation shared by both formats — stated in the MR, since
   two would eventually disagree.
5. Given a large site, then generation cost is measured and within a documented budget.
6. Given a locale with no sister for an entry, then no broken alternate link is emitted.
7. Given a shard boundary at 50,000 URLs, then the index lists every shard and each shard is
   independently servable and independently regenerable.
8. Given a restricted URL, then it is absent from the XML sitemap AND the HTML sitemap, proven by
   driving one corpus through both formats against ONE shared exclusion predicate (D47.4) — two
   filters that agree today are two filters that drift.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC3 enumerated per reason and format
- [ ] Green gate; 🔒 **security cleared** — a sitemap that lists restricted URLs discloses them
- [ ] `docs/performance-budget.md` updated; no AI trace

**Test notes:** AC3 is the security assertion. A sitemap naming a members-only URL tells everyone it
exists.

**Risks / edge cases:** M48's entitlement gating and this exclusion must be the same check. If M48 has
not landed, the hook exists and returns nothing rather than being absent.

---

### T47.4c — The HTML sitemap and regeneration `effort:M` · deps: T47.4b

**Goal / why:** a human-readable index assembled from the same contributors, so the two can never
disagree — and a regeneration story that is not "on every request".

**Personas:** 📊 Product · ⚙️ DevOps

**Current state:** there is no HTML sitemap, and regeneration behaviour is whatever the current
generator does per request.

**Target state:** an HTML sitemap from the same contributors and the same exclusion, grouped
sensibly; and regeneration on a schedule and on demand, cached, with the cost measured.

**Affected files (likely):** `src/services/seo/sitemap.service.ts`, `src/routes/`,
`src/worker.ts`, `src/lib/queue/queues.ts`.

**Sub-tasks:**

- [ ] HTML sitemap from the same contributors and grouping.
- [ ] Same exclusion implementation as the XML.
- [ ] Scheduled regeneration plus an on-demand trigger.
- [ ] Cached, with invalidation on content change bounded so it is not per edit.
- [ ] Generation cost measured and budgeted.

**Acceptance Criteria (AC):**

1. Given both formats, then they contain the same URL set — asserted by comparing the sets, which is
   what makes "can never disagree" true.
2. Given an excluded entry, then it is in neither.
3. Given regeneration, then it runs on schedule and on demand, and is cached in between.
4. Given a content change, then regeneration is bounded rather than triggered per edit.
5. Given generation, then its cost is within the documented budget.
6. Given the HTML sitemap, then it calls the same exclusion predicate as the XML one (D47.4); a
   second implementation fails the shared-predicate test by existing.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 as a set comparison
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1's set comparison is a single cheap test that guarantees the milestone's own claim.

**Risks / edge cases:** regenerating on every content edit turns a busy editing session into a
generation storm.

---

## Notifications sweep (🔔)

| Trigger                                          | To the user                              | To ops                                                             | Task   |
| ------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------ | ------ |
| Automatic block created                          | Nothing — the response discloses nothing | Bounded alert; a campaign is one alert, not one per block          | T47.3b |
| Manual block or lift                             | —                                        | Audit record                                                       | T47.3d |
| Not-found count crosses a threshold for one path | —                                        | A popular broken URL is worth knowing about                        | T47.1a |
| Sitemap generation fails                         | —                                        | Ops alert — an unindexed site earns nothing                        | T47.4c |
| Redirect chain depth exceeded at resolution      | —                                        | Ops alert; it means a chain was built that resolution cannot serve | T47.1d |

**Explicit "no notification" decisions:** a redirect being hit; a short link being clicked; a
not-found being recorded; a block expiring naturally.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-47.1 — Redirect import and export:** a site migration arrives as a spreadsheet of thousands
  of redirects, and M42's engine already handles exactly that shape · target M42 follow-up · effort S.
- **IDEA-47.2 — Regex or pattern redirects:** one rule covering a whole moved section, rather than a
  row per URL. Powerful and a new way to build a loop, so it needs its own guards · target M47
  follow-up · effort M.
- **IDEA-47.3 — QR codes for short links:** for print and packaging, which for a physical-goods
  business is a real channel · target M47 follow-up · effort S.
- **IDEA-47.4 — UTM and campaign attribution on short links:** measurable outreach beyond a raw count,
  and it stays aggregate · target M43 · effort M.
- **IDEA-47.5 — Geographic or ASN blocking:** explicitly deferred by #112 · target — · effort M.
- **IDEA-47.6 — Reputation feed integration:** known-bad address lists from an external feed, which is
  a dependency and a false-positive source as much as a control · target M47 follow-up · effort M.
- **IDEA-47.7 — Blocking by account and by device, not only by address:** NAT makes address blocking
  blunt; a device or account signal is more precise and more invasive · target M20 follow-up ·
  effort L.
- **IDEA-47.8 — Broken outbound links:** T47.1a collects inbound failures; links **from** our content
  to dead external pages are the other half and need a crawler · target M47 follow-up · effort M.
- **IDEA-47.9 — Sitemap ping on regeneration:** notify search engines when the sitemap changes ·
  target M47 follow-up · effort S.
- **IDEA-47.10 — Canonical URL management:** duplicate content across composed URLs and short links
  needs canonicals, which the SEO service half-handles already · target M47 follow-up · effort M.

## Decisions taken, 2026-08-29

Every open question this document ended with is answered here, and each answer is folded into the
task it affects as a numbered acceptance criterion.

### D47.1 — The sitemap is MATERIALISED per shard, and a miss builds one shard, never the site.

The precedent materialises and it is right to. A sitemap is read by crawlers on their schedule, not
by users on theirs, so building it per request spends the site's capacity on somebody else's
timetable — and once T47.4b splits the index at 50,000 URLs, an unmaterialised build is also a
request that walks the whole content tree.

So: a queued job writes each shard, keyed by format, locale and shard index. The route serves what is
stored. **A miss builds exactly the one missing shard synchronously and stores it** — which bounds the
worst request to one shard rather than to the whole site, and means a cold instance still answers
correctly instead of answering 404 until a job runs.

Regeneration is triggered by content change and debounced; a hundred edits in a minute produce one
rebuild, not a hundred.

**Folded into:** T47.4a AC6-AC8, T47.4b AC7.

### D47.2 — The limiter degrades to a bounded local counter. It neither fails open nor fails closed.

T47.3c's trade is real and the binary framing is what makes it look unanswerable. Both answers are
bad in the same specific way: fail-closed turns a Redis outage into a total outage and makes the
gate a single point of failure for the building; fail-open sends the whole flood downstream at
exactly the moment Redis fell over _because_ of that flood.

The production answer, and the one this milestone takes: **when the shared store is unreachable, each
instance falls back to its own in-memory counter at `limit / expectedInstances`.** Inaccurate,
because instances cannot see each other — and bounded, which is the property that matters. A Redis
failure then costs precision, not availability and not protection.

Two obligations come with it, and both are acceptance criteria rather than intentions: the fallback
is **observable** (it logs entering and leaving the degraded mode, once per transition, not per
request), and the degraded path is **tested with the store actually unreachable**, not with a mocked
error.

Authentication-adjacent actions are the one exception: they stay fail-CLOSED, because a bounded local
counter on a credential-stuffing endpoint is a rate limit an attacker can multiply by the number of
instances.

**Folded into:** T47.3c AC6-AC10.

### D47.3 — T47.1c lands BEFORE M44 T44.5b, and M44 carries the entry criterion.

The question answers itself once stated plainly: composed URLs shipping first, without automatic
redirects, means every parent move silently breaks every descendant's links — the exact failure this
milestone exists to prevent. There is no version of that ordering worth taking.

M47 is dispatched now and M44 is not, so the order happens naturally. To stop it depending on that:
**M44 T44.5b gains an entry criterion that T47.1c is on `main`**, and M47 T47.1c gains a test that a
parent slug change produces redirects for descendants — which is what M44 will rely on, written by
the milestone that owns it rather than by the one that needs it.

**Folded into:** T47.1c AC7-AC8, and an entry-criterion note in M44 T44.5b.

### D47.4 — One exclusion implementation, shared by both sitemap formats.

Risk 5 is a security assertion, and the way it fails is duplication: two exclusion filters drift, and
the one that drifts is the one nobody reads. There is a single predicate, both the XML and the HTML
sitemap call it, and the test asserts a restricted URL is absent from BOTH by driving the same corpus
through each format.

**Folded into:** T47.4b AC8, T47.4c AC5.

## Risks & open questions

1. **An unconstrained redirect manager is an open redirector**, and it will be found. T47.1b's
   evasion corpus is written before the validation, not after.
2. **The precedent stores per-click PII in two separate tables** — `forwarder_logs` and `rates` — so
   it is a habit rather than a slip. T47.2b keeps measurement aggregate, and the temptation to add
   per-click detail "for later" is where it would be lost.
3. **False positives in T47.3 are certain, not possible.** Corporate NAT and mobile carriers share
   addresses. Blocks are visible, quickly liftable, never permanent by default, and never applied to
   a session that has already authenticated.
4. **T47.3c's fail-open-or-closed decision is a real availability trade** and belongs in the task, not
   in an incident.
5. **A sitemap that lists a restricted URL discloses it.** T47.4b AC3 is a security assertion, and the
   exclusion must be one implementation shared by both formats.
6. **Open question:** materialise the sitemap or stream it? The precedent materialises. Decide in
   T47.4a and record why.
7. **Open question:** does M44 T44.5b's composed-URL work land before or after T47.1c? If composed
   URLs ship first without automatic redirects, every parent move breaks links silently — which is
   the exact problem this milestone exists to prevent.
