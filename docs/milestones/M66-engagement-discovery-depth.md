# Milestone M66 — Engagement & Discovery Depth (task breakdown)

**Status:** ✅ **MERGED 2026-09-08** — !142, merge commit `25887f2a`. Four tasks, three issues,
`closes-audit verify 142` reports 3 declared · 3 executed · 0 by hand — **all three by the
DESCRIPTION**, which reaches three and would have dropped a fourth (#699). Gate 10 of 10: 861 test
files, 8,884 tests.
Approved by the owner 2026-09-05, with the other seven of its round.

**Deviations from this document, each with its reason:**

- **The completion rate is a rate, never an average depth.** A mean of scroll positions is dominated
  by the people who bounced at 2%, so it reports "shallow" for an article most finishers finished.
  `COMPLETION_DEPTH = 90` with `MIN_DEPTH_SAMPLES = 20` answers the question the report is asked —
  _do they get to the end_ — and a sample below the floor reports **nothing** rather than a
  percentage built on four readers.
- **Depth is a claim, not a measurement.** `recordVisitDepth` is UPDATE-only and takes `GREATEST` of
  what it holds, with `depth_clamped` OR-ed on: a client can only ever raise its own visit's depth,
  cannot create a visit that was never recorded, and a value outside 0–100 is clamped and flagged
  rather than rejected — the flag is what makes a lying client visible instead of invisible.
- **Related entries are recomputed and replaced whole, not maintained incrementally.** One
  transaction, `ROW_NUMBER()` capped at `MAX_RELATED_PER_ENTRY`, `HAVING COUNT(DISTINCT a.user_id) >=
RELATED_SUPPORT_FLOOR`. The floor of five is a privacy bound as much as a quality one: below it,
  "people who saved this also saved" is a sentence about one identifiable person.
- **A saved search re-authorises at execution.** `resolveSavedSearch` re-runs `compileFilters` every
  run rather than storing a compiled query, so a filter the visitor could reach when they saved it
  and cannot reach today is refused today. A structural guard fails if any registry filter is ever
  marked `admin`, because the surface is `content_list` and every filter on it is public **today** —
  the guard is there for the day one is not.
  **Milestone:** `M66 — Engagement & Discovery Depth` (GitLab milestone id 467)
  **Issues:** #427 (reading time and scroll depth), #430 (related content from the relation graph),
  #433 (saved filter searches for visitors)

---

## Recap — the goal, from → to

**The thesis.** M44 measured **that** something happened — a page was read, a thing was favourited.
**M66 asks how much, and what it implies about something else.** Both moves make the same trade in the
same direction: a finer measurement of an individual, and an inference drawn across individuals.

So this is a small milestone — three issues — whose entire difficulty is privacy, and whose data model
already contains the discipline to get it right. `EntryVisit` and `EntryVisitDaily` were built with the
trade written into their doc comments: **the evidence is short-lived and the measurement is
permanent.** M66 either inherits that shape or quietly abandons it.

**From.** A read is one deduplicated row and a daily count. A favourite is a row with a reverse index
nobody has queried yet. A visitor cannot keep a search.

**To.** How far a reader got, folded into the same purge-the-evidence-keep-the-measurement shape;
"people who saved this also saved" that cannot identify a person; and a saved search that means the
same thing next month as it did when it was saved.

**Effort:** M. **Dependencies:** none blocking.

---

## What the code says — read before planning

### F1 — 🟢 `EntryVisit` already states the trade M66 must inherit

```
EntryVisit       — one row per (entryId, dedupeKey, windowStart). PURGEABLE.
EntryVisitDaily  — "This is what survives the raw rows. EntryVisit is purgeable and this is
                    retained, which is the whole shape of the trade: the evidence is short-lived
                    and the measurement is permanent."
```

And two more rules that M66 must not undo:

- `dedupeKey` is `u:<accountId>` or `v:<hash>` — _"prefixed so the two can never collide, and so a
  reader of the table can tell which kind a row is without consulting `user_id`."_
- `userId` is `SetNull`, not `Cascade` — _"the visit is a measurement and survives the account, but it
  stops naming a person the moment that person is gone."_
- `EntryVisitDaily.count` is _"WRITTEN ABSOLUTELY, never incremented — a re-run of the aggregation for
  a day must produce the same number rather than twice it."_

### F2 — 🔴 #427's "no new privacy surface" is the claim to test, not to accept

#427 says reading depth _"needs no new privacy surface beyond what T44.1a establishes."_ Three things
in the model say otherwise, and none of them makes the feature impossible — they make it a different
size than the sentence suggests.

1. **A visit is written once; depth arrives over time.** `EntryVisit` is one deduplicated row per
   window. Reading time and scroll depth are reported by the client _during_ and _after_ the read, so
   this is a **new inbound write surface** that did not exist — and one an anonymous caller posts to.
2. **The measurement is finer than the fact.** The table already knows _this person read this page_.
   Adding _for four minutes, to 80%_ is more about that person, not the same amount. It is defensible;
   it is not free, and `personal-data.ts` must say so.
3. **`isBot` exists for a reason and depth makes it matter more.** The column is nullable with no
   default because _"a default of `false` would quietly assert that every historical read was human."_
   A crawler's scroll depth is meaningless, and a depth series that silently includes them is worse
   than a count that does, because a count is honest about its basis (`EntryVisitDaily`'s comment says
   exactly that).

### F3 — 🟢 #430's premise is right, and both indexes it needs already exist

`UserRelation` carries `type` from a closed set (`favourite | follow | watch`), and both directions
are indexed:

```prisma
@@unique([userId, targetType, targetId, type])   // idempotence
@@index([userId, type, createdAt])               // "my list"
@@index([targetType, targetId, type])            // "how many people favourited this" — and its
                                                 //  comment: "a polymorphic table missing it is a
                                                 //  sequential scan waiting for its first popular
                                                 //  product"
```

"People who saved this also saved" is a two-hop query over exactly those two indexes. **The query is
not the hard part.**

### F4 — 🔴 #430's hard part is that co-occurrence over a small user base **identifies people**

`RELATION_TARGETS = ["entry"]` today, so the inference is about content and not about who follows
whom. That narrows it and does not close it.

**A white-label instance may have very few members.** With three, _"people who favourited A also
favourited B"_ is not an aggregate — it is a statement that a particular person favourited both, and
anybody who knows one fact learns the other. A favourites list is private; a recommendation derived
from it must not become a read of it.

This is the standard minimum-support problem and it has a standard answer, and the reason it matters
here specifically is that **this product ships to instances that start empty.** D66.2.

### F5 — 🔴 #433's stated foundation cannot hold it

#433 says it is _"built on T44.6's registry and T44.3a's relation table."_ `UserRelation` points at a
**target** — `RELATION_TARGETS = ["entry"]`, one id, from a closed set. **A saved search has no
target.** It is a query, and there is no entry it relates to.

`SavedView` is the right _shape_ and the wrong _table_: `resource` is documented as "an admin resource
key (see `services/admin/admin-resources.ts`)", `scope` carries admin semantics, and it is owned by an
operator. A visitor's saved search is the storefront's own thing. D66.3.

### F6 — 🔴 A saved search is a stored query, and stored queries go stale in the dangerous direction

Whatever holds it, the question this milestone must answer is what it means when it is **re-run**. A
search saved in March and opened in September must return what the viewer may see **in September** —
not what was visible in March, and not more than they may see now.

That is the same class of defect as a collection returning members a reader may not see, and it is
sharper here because a saved search is likely to be re-run _for_ the user (a "new matches" notice)
rather than _by_ them.

---

## Technical research

| Finding                                                                                                                                                                                                                                                      | What it decides                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Engagement beacons are conventionally sent with the page-unload transport (`sendBeacon`) and are therefore **fire-and-forget, unordered, retryable and forgeable**. The server treats them as untrusted claims, not measurements.                            | T66.1 AC 4–6: bounded, idempotent, and clamped — a client can always claim it read for a week. |
| Co-occurrence recommendations conventionally apply a **minimum support threshold** — a pair must appear together at least _k_ times before it is shown — both to avoid noise and because a pair with support 1 is a statement about one identifiable person. | D66.2, and the threshold is a declared number rather than a tuned one.                         |
| Item-to-item co-occurrence is conventionally **precomputed on a schedule**, not per request, because the query is quadratic in a popular item's audience.                                                                                                    | D66.2's second half: this is a job and a table, not a join at read time.                       |
| Stored-query features conventionally re-authorise at **execution** time rather than storing a permission snapshot, because a saved query outlives the state it was saved in.                                                                                 | D66.4.                                                                                         |

---

## Decisions

### D66.1 — Depth follows the visit's own shape: raw is purgeable, the fold is permanent

F1. Per-visit depth is written beside the visit and purges with it; what survives is a daily
aggregate, **written absolutely** like `EntryVisitDaily.count` so a re-run of any day reproduces the
same number rather than twice it.

Anything that stores per-reader dwell permanently has abandoned the trade the two existing tables were
designed around, and it will not be visible in a diff.

### D66.2 — ✅ 🔒 Related content is **precomputed**, and the support floor is **5 distinct users, fixed**

**Answered by the owner, 2026-09-05: k = 5, and not a setting.**

Two rules, and the first is a privacy control rather than a quality one:

- **A pair is not related until at least 5 distinct users have saved both.** Below that it does not
  exist as far as any reader is concerned — **not shown weaker, not shown with a caveat, absent.**
- **Computed on a schedule into its own table**, not joined at read time. The query is quadratic in a
  popular entry's audience, and a read path that degrades with popularity fails exactly when it
  matters.

#### 🔴 Why the floor is a constant and not a setting

This is the one place in this planning round where **configurability was argued against**, and the
distinction is worth keeping.

The costing method (D67.1) became a setting because **two real businesses genuinely have two correct
answers** — a serial-tracked phone shop and a fungible-goods shop want different figures, and both are
right.

Nothing equivalent is true here. **No business wants less privacy as a genuine requirement.** What
somebody will want is for recommendations to appear on a demo instance that has four users — and the
floor is exactly what stands in the way. Made settable, it gets lowered for that reason, by somebody
who did not know what the number was for.

**And that real problem has its own right answer**, which is not lowering the floor:
**IDEA-66.4 — content-based related items**, by shared terms and specs. It works on an empty instance
_by construction_, because it looks at no behaviour at all. The two compose: behaviour where there is
enough of it, content where there is not.

So the floor stays fixed, and the young-instance problem is solved with the tool built for it.

### D66.2a — ✅ Only `favourite` feeds related content

**Owner's decision, 2026-09-05.** `RELATION_TYPES` holds three verbs and they mean three different
things. `watch` is the one that would poison the signal: two people both waiting for a price drop on
two expensive items **share no taste — they are both merely waiting.** Merging the three by default
would be a choice nobody made.

Adding `follow` or `watch` later is one line. Start at the narrowest meaning and widen when the data
earns it.

### D66.2b — ✅ The depth aggregate is a **completion rate**, not a mean

**Owner's decision, 2026-09-05.** Reading depth is **bimodal**: people leave in ten seconds or read to
the end, and few stop in the middle.

**A mean over a bimodal population describes nobody.** Half at 5% and half at 95% averages to 50% — a
figure no reader experienced, reported to an editor as "average" when the truth is "polarised".

So the aggregate is _what share of readers reached X%_. It answers what an editor actually asks —
**"do they finish this?"** — it shows both peaks instead of hiding them between, and it is an honest
number rather than a misleading summary. Where a single figure is unavoidable, the **median** beats
the mean and the doc comment says why.

### D66.3 — A visitor's saved search is its own model, not `SavedView`

F5. `SavedView` is an operator's, keyed by admin resource, with operator scope semantics. Reusing it
would mean one table where `resource` sometimes means an admin key and sometimes a storefront one, and
`scope` means two different things — which is the shape that produces a leak between the two audiences
the day somebody writes a query that forgets to distinguish them.

### D66.3a — ✅ Saving a search requires an **account**

**Owner's decision, 2026-09-05.** Saving for somebody not signed in needs a durable identifier for
them — a tracking surface this product does not otherwise have.

And privacy is not the only argument: **a guest's saved search is worthless anyway.** They clear their
cookies, everything vanishes, and they conclude the feature is broken. A half-kept promise is worse
than none.

### D66.4 — A saved search re-authorises **at execution**, always

F6. No permission snapshot, no cached result set. The query is stored; what it may return is decided
when it runs, by the reader running it, then.

### D66.5 — Bot-classified reads are excluded from depth, and the exclusion is stated

F2. `isBot` is nullable-with-no-default precisely so that "not measured" is distinguishable from
"human". Depth inherits that: a `null` row is **not counted as human**, and the depth series states its
basis the way `EntryVisitDaily`'s comment states the count's.

---

## Entry criteria

- [ ] Worktree provisioned; databases and Redis allocated; harness green and naming this lane's database.
- [ ] Rebased onto `origin/main`; **`npm ci`, `prisma generate` and `node scripts/vendor/renderer.mjs`
      all re-run.**
- [x] **D66.2 answered, 2026-09-05** — the floor is **5 distinct users, fixed**, and is a privacy
      control rather than a tuning knob.
- [ ] Owner approval of the rest of this breakdown.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against deliberately broken code, the
   break recorded in `docs/mr/<branch>.md`.
2. The ten-command gate green locally — each command unpiped, its own exit code read, nothing else
   running on the box.
3. 🔴 **The evidence stays short-lived and the measurement permanent.** Nothing added here stores a
   per-reader behavioural record beyond the raw visit's own retention.
4. 🔒 **No recommendation can be traced to an individual's list.** The support floor is enforced in the
   computation, not in the presentation.
5. 🔴 **No stored query returns anything its viewer may not see at the moment they view it.**
6. 🔒 Everything added is declared in `personal-data.ts` and `retention/policy.ts` with its reason —
   a behavioural measurement about a signed-in reader is personal data.
7. **A client cannot inflate a number by claiming it.** Every value a browser reports is clamped to a
   declared bound and is idempotent per visit.
8. No AI trace.

---

## Task dependency order

```
T66.1  The depth beacon and what it may record (#427a)  ── independent
   └── T66.2  Folding depth into the series (#427b)     ── deps T66.1
T66.3  Related content, precomputed and floored (#430)  ── independent
T66.4  Saved searches for visitors (#433)               ── independent
```

**Effort roll-up:** S×0 · M×3 · L×1 → **M**.

---

### T66.1 — The depth beacon: an untrusted claim, bounded `effort:L` · deps: none

**Goal / why:** F2 — this is a new inbound write surface that anonymous callers post to, reporting
numbers about themselves. Everything hard about it follows from that sentence.

**Personas:** 🔒 security · ⚡ performance · 🗄️ data

**Current state:** `EntryVisit` is written once per `(entryId, dedupeKey, windowStart)` and never
updated. There is no endpoint a reader's browser posts progress to.

**Acceptance Criteria:**

1. **Given** a read, **then** depth is recorded against the **existing** visit row's identity —
   `(entryId, dedupeKey, windowStart)` — and does not create a second dedupe surface with its own
   rules.
2. 🔴 **Given** a client reporting a dwell of a week, or a scroll depth of 900%, **then** both are
   **clamped to declared bounds** and the clamping is recorded as such. A browser can claim anything;
   a number the server repeats without bounding is a number an attacker chooses.
3. 🔴 **Given** the same beacon delivered twice — which the unload transport makes routine, not
   exceptional — **then** the stored value is the same as after one. Idempotent, not additive.
4. **Given** several beacons for one visit with increasing depth, **then** the stored value is the
   **maximum reached**, and that choice is stated: a reader who scrolls back up has still read that
   far.
5. **Given** beacons arriving out of order, **then** the result is the same. The unload transport does
   not guarantee ordering.
6. 🔒 **Given** an anonymous reader, **then** the beacon carries **no new identifier** — it reuses the
   `v:<hash>` dedupe key's derivation and does not introduce a second way to recognise a visitor.
7. 🔒 **Given** the endpoint, **then** it is rate-limited per visitor key, because it is unauthenticated
   and writes.
8. **Given** a beacon for an entry the reader may not see, **then** it is refused — the read gate
   applies to the measurement as it does to the content.
9. 🔒 **Given** `personal-data.ts`, **then** the depth measurement is classified with its reason
   (F2.2): the table already knew _this person read this_; it now knows _how far_, and that is more.
10. **Given** `retention/policy.ts`, **then** raw depth purges **with** the visit (D66.1), never later.
11. **Given** a beacon that fails to record, **then** the reader's request is unaffected — and the
    corollary is stated: a measurement that can silently fail is one a report must not treat as
    complete.

**Definition of Done:**

- [ ] All ACs verified; ACs 2 and 3 by direct tests with hostile and duplicated payloads.
- [ ] Sabotage: make the write additive and watch AC 3 fail; remove the clamp and watch AC 2 fail.
- [ ] No AI trace.

**Risks:** AC 3. The natural implementation of "record how long they stayed" is `+=`, which the unload
transport turns into a number that grows with the reader's network conditions.

---

### T66.2 — Folding depth into the series `effort:M` · deps: T66.1

**Acceptance Criteria:**

1. **Given** a day's raw depth rows, **then** the fold produces a daily aggregate per entry per locale,
   beside `EntryVisitDaily` and on its terms.
2. 🔴 **Given** the fold re-run for a day already folded, **then** it produces the **same** numbers —
   written absolutely, never incremented, exactly as `EntryVisitDaily.count` requires and for the same
   reason.
3. 🔴 **Given** rows with `isBot = true`, **then** they are excluded; **given** `isBot = null`, **then**
   they are **not counted as human** (D66.5, F2.3), and the series states its basis.
4. 🔴 **Given** the aggregate, **then** it is a **completion rate** — the share of readers who reached
   a declared depth (D66.2b) — and **not a mean**. A mean over a bimodal population describes nobody:
   half at 5% and half at 95% reports 50%, which no reader experienced. Asserted with a deliberately
   bimodal fixture, because a uniform one makes every aggregate look reasonable.
5. **Given** an entry with very few reads that day, **then** the aggregate's meaning at low N is
   declared — reported with the N, suppressed below a floor, or shown as-is with its caveat.
6. **Given** the raw rows purging, **then** the fold survives (D66.1), asserted by purging and reading.
7. **Given** the report, **then** it is an M43 registry definition, not a bespoke endpoint — and it
   states its basis in `meta`, as the existing reports do.

---

### T66.3 — Related content: precomputed, floored, and unable to name anybody `effort:M` · deps: none

**Goal / why:** F3 says the query is easy. F4 says the reason to be careful is that this product ships
to instances that start with three users.

**Personas:** 🔒 security · ⚡ performance

**Acceptance Criteria:**

1. **Given** two entries favourited together by at least **5 distinct users**, **then** they are
   related; **given** four or fewer, **then** they are **not related at all** — absent, not weaker
   (D66.2).
2. 🔴 **Given** an instance with three users, **then** no pair is exposed at all. Tested with a
   fixture of exactly the small numbers a new instance has — **every instance passes through that
   state and no realistic fixture reproduces it**, so the test must be written on purpose.
3. 🔴 **Given** the support floor, **then** it is a **constant — not a setting** — with its reasoning
   in the doc comment, stated as a **privacy control**. The comment must say why it is not
   configurable: no business needs less privacy as a genuine requirement, so the only reason it would
   ever be lowered is to fill a demo instance, and IDEA-66.4 is the right answer to that.
4. **Given** the computation, **then** it runs on a schedule into its own table and **not** at read
   time (D66.2). Asserted by query count on the read path.
5. **Given** a popular entry, **then** the precomputation is bounded — the top N related, not every
   co-occurring pair.
6. 🔒 **Given** the related list, **then** it is filtered by the **reader's** visibility at read time:
   an unpublished or gated entry never appears because somebody favourited it.
7. **Given** an entry with no qualifying pairs, **then** the response is an empty list, not a 404 and
   not a fallback to "popular" — a silent substitution makes the feature's coverage unmeasurable.
8. **Given** `favourite`, `follow` and `watch`, **then** **only `favourite`** feeds the computation
   (D66.2a), and the doc comment says why `watch` is excluded: two people waiting for a price drop
   share no taste, they are both merely waiting.
9. **Given** the schedule, **then** a failed run leaves the previous results in place rather than
   emptying the table.

**Definition of Done:**

- [ ] All ACs verified; AC 2 with a deliberately tiny fixture.
- [ ] Sabotage: lower the floor to 1 and watch AC 2 fail. Then to 4, and watch it fail again —
      because the interesting boundary is one below the floor, not zero.
- [ ] No AI trace.

**Risks:** AC 3. A support floor reads like a quality knob, and the first person asked to "make
recommendations show up on the demo instance" will lower it. The doc comment is what stops that.

---

### T66.4 — Saved searches for visitors `effort:M` · deps: none

**Acceptance Criteria:**

1. **Given** a visitor with an account, **then** they can save a storefront filter query and re-open it.
2. **Given** the stored query, **then** it lives in **its own model** and not in `SavedView` (D66.3,
   F5), and the doc comment says why — `SavedView.resource` means an admin resource key, and one table
   with two meanings for that column is a leak waiting for a query that forgets to distinguish them.
3. 🔴 **Given** a query saved in March and re-run in September, **then** it returns what the viewer may
   see **in September** — re-authorised at execution, with no permission snapshot and no cached result
   set (D66.4).
4. 🔴 **Given** a saved query whose filters reference something since deleted or made private, **then**
   it degrades to a valid narrower search or refuses with a specific message. It never widens, and it
   never errors opaquely.
5. **Given** the saved query, **then** it is validated against the **current** filter vocabulary when
   run, not only when saved — a filter that was legal in March may not be a filter today.
6. 🔒 **Given** another visitor, **then** they cannot read, run or enumerate somebody else's saved
   search.
7. **Given** an anonymous visitor, **then** saving is **refused — an account is required** (D66.3a).
   The doc comment carries both reasons: a durable identifier for somebody not signed in is a tracking
   surface, and a guest's saved list vanishes with their cookies, which reads as a broken feature.
8. **Given** a per-user limit, **then** it exists and is declared. An unbounded list of stored queries
   per user is a stored-query table that grows without bound.
9. **Given** the query's shape, **then** it is stored as structured data validated against the
   registry, never as a raw query string — the same discipline the report filter schemas use.

**Risks:** AC 3 is invisible in testing, because a test saves and runs a query within the same second
and the world has not moved. It is the only AC here that can leak.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-66.1: Notify on new matches for a saved search.** The obvious next step from T66.4 and
  deliberately separate: it turns a stored query into something the **server** runs on somebody's
  behalf, which is a different authorisation question and a notification-volume question at once. · effort:M
- **IDEA-66.2: Reading depth as an input to trending.** `Entry.trendingScore` exists and is fed by
  counts; depth is a better signal. Not folded in, because changing what trending means mid-series is
  exactly what `EntryVisitDaily`'s comment warns against. · effort:M
- **IDEA-66.3: `RELATION_TARGETS` beyond `entry`.** The set is a list rather than a constant precisely
  because the second one costs nothing — but each addition widens what co-occurrence can infer, so it
  is a decision and not an extension. · effort:S
- **IDEA-66.4: Content-based related items** — by shared terms and specs rather than by behaviour.
  Works on an empty instance, where T66.3 by construction cannot, and the two compose well. · effort:M

---

## Risks & open questions

**Q66.1 — ✅ ANSWERED by the owner, 2026-09-05: k = 5, fixed, not a setting.** See D66.2 — including
why this is the one place in the round where configurability was argued _against_: no business wants
less privacy as a genuine requirement, so a settable floor only ever gets lowered to fill a demo
instance, and IDEA-66.4 is the right answer to that.

**Q66.2 — ✅ ANSWERED by the owner, 2026-09-05: `favourite` only.**
The three types mean three different things, and `watch` especially adds noise: two people both
waiting for a price drop on two expensive items **share no taste — they are both merely waiting.**
Merging them by default would be a choice nobody made. Adding the others later is one line, so start
at the narrowest meaning and widen when the data earns it.

**Q66.3 — ✅ ANSWERED by the owner, 2026-09-05: an account is required.**
Saving for somebody not signed in needs a durable identifier for them, which is a tracking surface
this product does not otherwise have. And the privacy argument is not the only one: **a guest's saved
search is worthless anyway** — they clear their cookies, everything vanishes, and they conclude the
feature is broken. A half-kept promise is worse than none.

**Q66.4 — ✅ ANSWERED by the owner, 2026-09-05: completion rate.**
Reading depth is **bimodal** — people leave in ten seconds or read to the end, and few stop in the
middle. **A mean over a bimodal population describes nobody**: half at 5% and half at 95% averages to
50%, a figure no reader experienced, telling an editor "average" when the truth is "polarised".

Completion rate — _what share of readers reached X%_ — answers the question an editor actually asks
(_"do they finish this?"_), works correctly on a bimodal distribution because it shows both peaks, and
is an honest number rather than a misleading summary. Where a single figure is unavoidable, the
**median** beats the mean.

**R66.1 — T66.3 AC 2 needs a fixture nobody would otherwise write.** Every realistic test fixture has
enough users to hide an individual. The state where this feature leaks is the state every instance
passes through in its first month, and it is reproducible only on purpose.

**R66.2 — #427's "no new privacy surface" will be quoted as a decision.** It is a sentence in an idea,
written before the model was consulted. F2 is the answer, and it should be read before anybody
estimates this milestone.
