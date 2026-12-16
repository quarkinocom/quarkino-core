# Milestone M56 — Operator Safety & Data Hygiene (task breakdown)

**Round 6, lane C.** Brief: [`R6-C-m56-operator-safety.md`](R6-C-m56-operator-safety.md) ·
Round: [`R6-round.md`](R6-round.md) · Contract: [`lane-contract.md`](lane-contract.md)

## Recap

**From:** a scheduled delete loop runs over production data every night and there is no way to ask
what it will take. An export can read a whole table with nobody counting. An asset nothing points at
is invisible. An operator who is refused an upload is told which rule refused them and cannot ask in
advance. Nobody can ask "who set this field to that value".

**To:** the two irreversible operations — **deleting** and **disclosing** — each acquire a safety
device that answers _before_ the act, plus the reports that make waste and misuse visible.

| issue    | prio   | task          |                                                           |
| -------- | ------ | ------------- | --------------------------------------------------------- |
| **#231** | high   | T56.1 + T56.2 | Retention dry-run — what a purge _would_ delete           |
| **#213** | medium | T56.3         | Upload policy simulation                                  |
| **#212** | medium | T56.4         | Orphan asset report                                       |
| **#379** | medium | T56.5         | Export quota per operator — a **soft** ceiling            |
| **#226** | medium | T56.6         | "Who changed this field" reverse lookup                   |
| **#227** | low    | T56.7         | Label visibility per operator — **droppable**, see §Risks |

**Effort roll-up:** S·1 + M·6 ≈ 5–7 days. T56.7 is the one that comes off if the milestone runs long.

## Entry criteria

- [x] `main` at `1efe2326`; M53's harness MR 1 already merged (`resetDatabase()` derived from
      `pg_class`, `clearMocks: true`, wider organisation-scope corpus).
- [x] Worktree provisioned in place: database `qc_r6c`, Redis `6396`, `test/harness/worker-isolation.test.ts` green.
- [x] Block allocation from the coordinator: bundle ids **`T30.145`–`T30.149`**, migrations **`20260903300000`–`20260903309999`**.
- [x] All six issues moved to `status::in-progress`.

## Exit criteria (milestone DoD)

- [ ] Every AC below verified by a test, or reported unverified by name.
- [ ] The six-command green gate passes unpiped, each exit code read (`typecheck`, `lint`,
      `format:check`, `build`, `gen:inventory:check`, `gen:bundles:check`, `TEST_WORKERS=5 vitest`).
- [ ] `test/endpoint/_meta/` and the ten-file model-gate block run after **every** task that writes a
      tracked model or adds an endpoint — not only at the end.
- [ ] Every new guard verified by breaking the code and watching the test fail **on the right
      assertion**, restored with `git checkout --` from a committed clean tree, recorded in
      `docs/mr/feat-m56-operator-safety.md`.
- [ ] Every registry touched and every pinned count moved reported with old and new values.
- [ ] No AI trace anywhere.

---

## What the wider practice says

Three of these six have a canonical implementation elsewhere, and two of those carry a **warning**
that changes the design here.

### The dry-run (#231) — Kusto's two-step purge, and GitLab's inverted default

Azure Data Explorer's `.purge` is the closest analogue in production anywhere: a **two-step
invocation** where step 1 runs the _same predicate_ and returns `NumRecordsToPurge` plus a
verification token, and step 2 will not execute without that token. The documentation is explicit
that the point is the predicate: _"Before running the purge, verify the predicate by running a query
and checking that the results match the expected outcome. You can also use the two-step process that
returns the expected number of records that will be purged."_
([Microsoft Learn — Data purge](https://learn.microsoft.com/en-us/kusto/concepts/data-purge?view=azure-data-explorer))

Two things transfer and one deliberately does not.

- **Transfers:** the preview returns a **count per predicate**, and the count is produced by the same
  predicate the delete uses. This is the brief's "one predicate, two callers", independently arrived
  at by a system whose purge is irreversible for the same reason ours is.
- **Transfers:** the token binds the preview to the act. We are **not** taking this — our purge is
  scheduled, not operator-invoked, so there is no second step to gate. What we take instead is the
  weaker but honest version: the dry-run states the **cutoff instant** it computed, so an operator
  reading a count knows which clock produced it.
- **Does not transfer:** Kusto's preview _"may time-out or fail on large tables"_, and its answer to
  that is to skip the preview. Ours cannot: a `count` over an indexed timestamp column is cheap where
  a Kusto extent scan is not.

GitLab's cleanup rake tasks give the other half, and it is a posture rather than a mechanism: the
tasks **default to `DRY_RUN=true`** and _"do not delete anything but show how many file references
they can delete"_ — the operator must pass `DRY_RUN=false` to act.
([GitLab — Cleanup raketasks](https://apps.risksciences.ucla.edu/gitlab/help/raketasks/cleanup.md))
We cannot invert our default — the purge is a scheduled job and inverting it would mean nothing is
ever deleted — but it is the argument for **T56.4 shipping a report and no delete button**, which the
brief asks for on separate grounds.

### The simulation (#213) — AWS's IAM Policy Simulator, and its documented divergence

The IAM Policy Simulator is the reference implementation of "would this be allowed, and why not". It
follows the same evaluation order as the real engine — explicit deny, then explicit allow, then
implicit deny — and AWS documents that **it cannot evaluate every policy type or every real-world
request context**: resource-based policies are partially supported, and a simulator in the source
account cannot see the trust policy on a target role.
([AWS — Testing IAM policies with the policy simulator](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_testing-policies.html))

That is the finding, and it is the opposite of reassuring: **the canonical simulator is honest about
what it did not evaluate, and says so in its own documentation rather than in a footnote.** Our
simulation has exactly one such hole and it is unavoidable — a simulation over _metadata_ cannot run
the **byte sniff**, because there are no bytes. So T56.3's response carries an explicit
`checksNotEvaluated` list naming the content check, and the endpoint's description says a `accepted:
true` answer is _"accepted by every rule that can be decided without the file"_. An accepted-but-then-
refused upload is then a documented outcome instead of a broken promise.

### The export quota (#379) — the argument against a per-request size check

Microsoft Purview's Insider Risk Management is where bulk-export thresholds are actually deployed,
and the practice literature is unanimous on one point that changes the shape: **volume thresholds
evaluated per event do not work.** Exfiltration _"happens incrementally, in volumes designed to avoid
threshold-based alerts"_, and detecting it _"requires behavioral baseline modeling that flags
cumulative transfer patterns rather than relying on per-event volume rules alone"_. Purview's own
feature for this is named **cumulative exfiltration detection**.
([Microsoft Learn — Insider risk management policies](https://learn.microsoft.com/en-us/purview/insider-risk-management-policies) ·
[Palo Alto — DLP best practices](https://www.paloaltonetworks.com/cyberpedia/data-loss-prevention-best-practices))

So T56.5 accumulates **rows per operator per rolling period**, and never inspects the size of one
export. A per-export cap would be the version an attacker walks around in ten requests.

### The orphan report (#212) — ActiveStorage's grace period

Rails' Active Storage has had the orphan-blob problem for years (rails/rails#35386, #38021), and the
working fix people converged on is not a better query: it is a **grace period** — a blob with no
attachment is only a candidate _after a day_, because the upload-then-attach flow legitimately leaves
a blob unattached while the form is still open.
([rails/rails#35386](https://github.com/rails/rails/issues/35386))

This is the false-positive the brief warns about, in its concrete form, and it costs one `where`
clause. T56.4 therefore reports "unreferenced **for at least N days**", never "unreferenced".

### The reverse lookup (#226) — a searchable audit log is a recognised leak surface

Waters, Balfanz, Durfee & Smetters, _Building an Encrypted and Searchable Audit Log_ (NDSS 2004),
exists because **the contents of an audit log are themselves sensitive** and making them searchable
is a disclosure surface in its own right.
([Stanford — Building an Encrypted and Searchable Audit Log](https://crypto.stanford.edu/~bwaters/publications/papers/audit_log.pdf))
We are not encrypting anything; what transfers is the framing. The reverse lookup is not a read of
the history, it is a **new capability over the history**, and it is gated as one.

## What the Quark precedent actually shows

Read against `~/Projects/quark-core` this milestone is mostly an **absence**, and one live finding.

- **No dry-run, no retention, no purge, no orphan report anywhere in Quark.** `grep -rl` for
  `dry_run`, `retention`, `purge` and `orphan` across `Modules/` and `app/` returns nothing. Quark
  never deletes on a clock, which is why it never needed the safety device. This system does delete
  on a clock, which is the whole of #231.
- **`uploader_rules` is the named-policy table we mirrored** (M36's finding), but Quark has no
  simulation of it and no allowed-format column at all — the extension list lives in an untyped meta
  bag. There is nothing to borrow for #213.
- **`labels_admins` exists and is not enforced.** This is the finding. The table is created
  (`2019_08_24_121519_create_labels_admins_table.php`: `label_id`, `user_id`) and
  `MainModelAdminsTrait` gives it `admins()`, `attachAdmins()`, `detachAdmins()` and
  `getAdminsResource()` — read, write and render. **Nothing filters a label list or a label
  assignment by it.** There is no `whereHas('admins')` anywhere in the module. It is stored,
  displayed, and load-bearing for nothing: a control that only looks like one, which is precisely the
  grievance this project was started over.

  So the precedent for #227 is not the table. It is **the enforcement Quark omitted**, and T56.7's
  first AC is the negative one: a label an operator may not use is absent from their list _and_
  refused on assignment. Shipping the column without that would reproduce the fault we are copying
  the feature to avoid.

- `attachAdmins` also returns `count($handles)` with the comment `// <~~ blind feedback!` — the
  author's own note that the return value is not the number of rows written. Not a design input, but
  a reminder of the house rule that a count returned to an operator must be the count that happened.

## Task dependency order

```
T56.1  one predicate, two callers            (no deps)
  └── T56.2  the retention dry-run + endpoint (#231)          [deps: T56.1]
T56.3  upload policy simulation (#213)       (no deps)
T56.4  orphan asset report (#212)            (no deps)
T56.5  export quota, soft ceiling (#379)     (no deps)
T56.6  "who changed this field" (#226)       (no deps)
T56.7  label visibility per operator (#227)  (no deps — LAST, droppable)
```

Only one real dependency. The order after T56.2 is by **priority and by risk**: #213 and #212 are the
two that reuse an existing path and would be most damaging done wrong; #379 adds the notification
event and the setting; #226 adds a capability; #227 adds the only new model and the only migration.

---

### T56.1 — One predicate, two callers `effort:S` · deps: none

**Goal / why:** the dry-run must not be able to disagree with the purge. Today `runPurgeJob` builds
`where: { [job.column]: { lt: cutoff } }` inline at
[registry.ts:189](../../src/services/retention/registry.ts), so a dry-run written beside it would be
a second implementation of "what is purgeable" — the failure the brief calls _worse than no dry-run
at all_. This task makes the predicate a function before anything else reads it.

**Personas:** 🔒 Security · 🗄️ Data · 🧪 QA

**Current state:** `runPurgeJob` computes `windowDays`, derives `cutoff` from `Date.now()`, and
inlines the `where` into `deleteMany`. Nothing else can obtain that predicate.

**Target state:** two exported functions in `src/services/retention/registry.ts` —
`purgeCutoff(job, windowDays, now)` and `purgeWhere(job, cutoff)` — and `runPurgeJob` calls both. No
behaviour changes. A structural test asserts `runPurgeJob` contains no `where:` literal of its own.

**Affected files (likely):** `src/services/retention/registry.ts`,
`test/integration/retention-registry.test.ts`.

**Sub-tasks:**

- [ ] Extract `purgeCutoff` and `purgeWhere`; `runPurgeJob` uses them.
- [ ] Accept an injectable `now` on the cutoff helper so a test can pin the clock without faking timers.
- [ ] Structural assertion that the delete path builds its `where` from the helper.

**Acceptance Criteria:**

1. Given the existing four registered jobs, when `runPurgeJob` runs against a seeded table, then the
   rows deleted are exactly those deleted before this task — asserted by the existing
   `retention-registry.test.ts` cases passing unchanged.
2. `purgeWhere(job, cutoff)` returns `{ [job.column]: { lt: cutoff } }` for every registered job, and
   the column it names is the job's declared `column` — asserted per job, by iterating `PURGE_JOBS`
   rather than by naming one.
3. `purgeCutoff(job, windowDays, now)` returns `now − windowDays` days, and is a pure function of its
   three arguments — the same inputs produce the same instant on two calls.
4. 🔒 Given a job whose model has no age window, when `windowDaysFor` is called, then it throws
   naming the job key — unchanged behaviour, re-asserted because the helper now sits between.
5. The source of `runPurgeJob` contains no object literal keyed by `job.column`; the only construction
   of the purge predicate in the file is `purgeWhere`. Asserted by reading the source, so a later
   author who re-inlines it fails here.

**DoD:**

- [ ] All ACs verified by tests; existing retention tests unchanged and green.
- [ ] Sabotage: change `lt` to `lte` inside `purgeWhere` and watch a boundary case fail naming the
      row at exactly the cutoff. Restore with `git checkout --` from a committed clean tree.
- [ ] 🔒 No change to what is deleted — this task is a refactor and its evidence is the unchanged suite.
- [ ] Style matches the file's neighbours; no AI trace.

**Test notes:** integration, against the real database, in the existing
`test/integration/retention-registry.test.ts`. AC5 is a source read, in the same file.

**Risks / edge cases:** the `now` parameter must default to `new Date()` or the worker changes
behaviour. Injecting a clock into a delete path is the kind of seam that later grows a caller passing
a _wrong_ clock — the default is the guard, and AC3's purity test is what pins it.

---

### T56.2 — The retention dry-run: what a purge would take, before it runs (#231) `effort:M` · deps: T56.1

**Goal / why:** **there is a scheduled delete loop over production data with no way to see what it
will take.** This is the milestone's centre and the only item that is a missing safety device rather
than an improvement.

**Personas:** 🔒 Security · 🗄️ Data · 🌐 API · 🧪 QA · 🎨 Admin experience

**Current state:** `GET /admin/retention/` ([retention.routes.ts](../../src/routes/admin/retention.routes.ts))
returns, per age-purgeable model: the model, its window, the job that claims it, and what the last run
deleted. It answers _what happened_. Nothing answers _what would happen_. `src/services/retention/`
contains no `dryRun` of any kind.

**Target state:** `GET /admin/retention/dry-run` — for each registered purge job: the window in days,
the cutoff instant, **the number of rows that predicate currently selects**, and a bounded sample of
**identifiers** of those rows. Plus a total. Plus an explicit statement of what the report does
**not** cover.

**Affected files (likely):** `src/services/retention/registry.ts` (the report function),
`src/routes/admin/retention.routes.ts`, `src/models/…` (response schema), `src/i18n/messages/{en,fa}/`,
`docs/retention.md`, `scripts/endpoint-inventory/bundle-map.ts`, generated inventory + bundle artefacts.

**Sub-tasks:**

- [ ] `retentionDryRun(now)` in `registry.ts`, reading `purgeWhere` from T56.1 for **every** job.
- [ ] Per job: `count` via the delegate's `count({ where })`, and `sample` via `findMany({ where, select: { id: true }, take: N, orderBy })`.
- [ ] The coverage statement: registered jobs vs. purgeable-with-no-job vs. deletion paths this report cannot see.
- [ ] Route, response schema, capability gate, OpenAPI description.
- [ ] Bundle-map entry (block `T30.145`); regenerate inventory and bundles. **Deliberately never
      done — see the correction under §Bundle claims.** The existing `admin-history` bundle claimed
      the endpoint by area rule, so no id was spent. Left unticked rather than ticked, because it
      was not done.

**Acceptance Criteria:**

1. Given `n` `LoginAttempt` rows older than the configured window and `m` newer, when an authorised
   operator calls `GET /admin/retention/dry-run`, then the `login_attempts` row reports
   `count: n` — and calling `runPurgeJob` for that job immediately afterwards deletes exactly `n`.
   **The two numbers are asserted equal in one test, over a seeded fixture set spanning every
   registered job** (the brief's non-negotiable condition).
2. Given a job whose window is tuned by a `Setting`, when that setting is changed, then the dry-run's
   `windowDays` and `cutoff` move with it and the count changes accordingly — the report reads the
   window through `windowDaysFor`, never a literal.
3. Given an operator-configured window **below the policy floor**, when the dry-run runs, then it
   reports the **clamped** window — the same number the purge would use — because it reads through
   the same clamp. A dry-run that reported the unclamped window would over-state the deletion.
4. Each job reports `sample`: at most **20** identifiers of rows the predicate selects, and the
   `count` is the true total regardless of the sample size — a `sampleTruncated: true` flag says so,
   on the `rowErrorsTruncated` precedent, rather than leaving a reader to compare two numbers.
5. 🔒 The sample contains **identifiers only** — the `id` column and nothing else. Asserted by
   serialising the whole response for a `LoginAttempt` fixture whose `ipAddress` and `userAgent` carry
   sentinel values, and asserting those bytes are **absent from the response body**. Asserted on the
   bytes, not on the select clause.
6. 🔒 The endpoint requires `settings:manage`, matching the existing retention report. A guest is 401
   and an authenticated operator without it is 403.
7. The response carries a `notCovered` array naming, with a reason each, every deletion path this
   report does **not** see: (a) the export-file sweep in `services/export/retention.ts`, which deletes
   storage objects rather than rows and is deliberately not a `PURGE_JOBS` entry; (b) models bounded
   `by: "count"` rather than by age, whose cap is applied by the domain at write time; (c) cascade
   deletes, which follow foreign keys from rows this report does count. **A dry-run that silently
   omitted these would read as "this is everything that gets deleted", which is false.**
8. A purgeable-by-age model with **no registered job** appears in the report with `job: null`,
   `count: null` and the reason "no job claims this table", exactly as the existing report's dash
   works — the absence stays a visible state.
9. Given a job whose table is empty, then the row reports `count: 0` with an empty sample — not
   omitted, and not an error. **`count: 0` and "no job" are different rows and are distinguishable.**
10. Nothing is written. Asserted with `test/helpers/db-snapshot.ts` over the four purgeable tables,
    plus a specific assertion that no `AuditLog` row with `action: retention.purge` exists after the
    call — the dry-run is a read, and an audit entry claiming a purge ran would be a lie in the one
    record that must not lie.
11. 🌍 Every operator-facing string is a message-catalog key present in both `en` and `fa`; the
    `notCovered` reasons are keys, not English literals.

**DoD:**

- [ ] All ACs verified; AC1 is the load-bearing one and is asserted as an **equality between the
      dry-run's count and the purge's deleted count**, per job, in one test.
- [ ] Sabotage 1: give `retentionDryRun` its own inline `where` with `lte` instead of calling
      `purgeWhere`. AC1 must fail **naming the job and the two numbers** — not merely "expected
      3 to be 4" with no attribution.
- [ ] Sabotage 2: drop the `notCovered` block. AC7 must fail. This is the §"green that means not
      measured" case: without it a reviewer reads a complete-looking report as complete.
- [ ] Sabotage 3: widen the `select` to the whole row. **AC5 must fail on the sentinel bytes**, not
      on a shape assertion — the point is that the personal data would have reached the wire.
- [ ] `test/endpoint/_meta/` run at the end of the task (new endpoint).
- [ ] `npm run gen:inventory && npm run gen:bundles`, committed with the change.
- [ ] `docs/retention.md` updated: the dry-run is the document a reader arrives at when the purge
      surprises them, and that is where the coverage limits belong — **not** in the MR body.

**Test notes:** integration, real database, one seeded fixture set covering all four jobs plus one
model with no job. The count/delete equality is the test; everything else is contract. AC5 wants a
byte assertion (`JSON.stringify(body)` must not contain the sentinel).

**Risks / edge cases:**

- **The cutoff moves between the dry-run and the purge.** The two run at different instants, so the
  counts differ by whatever crossed the boundary in between. The test pins `now` for both. The
  response states the cutoff instant so an operator reading a stale number can see it is stale.
- **A count over an unindexed timestamp column.** Three of four jobs' columns are indexed;
  `TransferRowError.createdAt` needs checking. If it is not, the report says so rather than being
  quietly slow — or the task adds the index, in its own migration from the M56 block.
- **`db-snapshot.ts` is on `main`** (M42 merged) — confirmed present before relying on it.

---

### T56.3 — Upload policy simulation: "would this be accepted, and why not" (#213) `effort:M` · deps: none

**Goal / why:** an upload failure is currently a 4xx with a message key and no way to ask in advance.
The simulator turns it into a self-serve answer. The condition is the same as #231's: **it must reuse
the acceptance path, not restate it** — a simulator that says yes where the real upload says no has
given the operator a written promise the system breaks.

**Personas:** 🔒 Security · 🌐 API · 🎨 Admin experience · 🧪 QA

**Current state:** `enforcePolicy(policy, file)` in
[policy-enforcement.ts](../../src/services/media/policy-enforcement.ts) is the one place an upload is
accepted or refused, and it is already pure. It runs, in order: `minBytes` → stream ceiling →
**byte-sniff agreement** → **sniff** → MIME allow-list → extension allow-list → kind allow-list →
per-kind ceiling. It throws on the first refusal.

**Target state:** the enforcer splits into the part that needs **bytes** and the part that needs only
a **descriptor**, with `enforcePolicy` composing them exactly as today. The simulator calls the
descriptor half with the declared MIME standing in for the sniffed one, and **names the check it
could not run**.

**Affected files (likely):** `src/services/media/policy-enforcement.ts`,
`src/services/media/policy-resolution.ts`, `src/routes/admin/upload-policies.routes.ts`,
`src/controllers/admin/…`, `src/models/media/upload-policy.schemas.ts`, `src/i18n/messages/{en,fa}/media.ts`,
`test/endpoint/admin/upload-policies.test.ts`, bundle map + generated artefacts.

**Sub-tasks:**

- [ ] Split: `enforceSizeCeiling(policy, sizeBytes)`, `resolveStoredMime(file)` (the byte half),
      `enforceDescriptor(policy, { sizeBytes, storedMime, originalName })`.
- [ ] `enforcePolicy` becomes the composition of the three, in today's order, with today's behaviour.
- [ ] `simulateUpload(policy, descriptor)` → `{ accepted, refusal?, checksNotEvaluated[] }`, catching
      the same thrown errors and reporting their message key and params.
- [ ] `POST /admin/upload-policies/{id}/simulate`.
- [ ] Structural test: every check `enforcePolicy` applies is reachable from `simulateUpload`, or is
      named in `checksNotEvaluated`. No third state.

**Acceptance Criteria:**

1. Given a policy and a file descriptor the real enforcer accepts, when the simulator runs, then
   `accepted: true`. Given one it refuses, `accepted: false` with the **same message key and the same
   params** the real refusal carries — asserted as an equality against the thrown error, per refusal
   shape, not as two hand-written expectations that happen to agree.
2. **The parity test is the specification.** A table of descriptors covering each refusal
   (`upload.too_small`, `upload.too_large`, `upload.type_not_allowed`,
   `upload.extension_not_allowed`, `upload.kind_not_allowed`, and the per-kind ceiling's second
   `upload.too_large`) is run through **both** `enforcePolicy` (with synthesised bytes) and
   `simulateUpload`, and the two verdicts are asserted equal **row by row**.
3. 🔒 The simulator reports `checksNotEvaluated: ["upload.content_mismatch"]` on **every** call,
   because a descriptor carries no bytes and the sniff cannot run. The endpoint's description says
   an accepted answer means "accepted by every rule decidable without the file". Given a descriptor
   declaring `image/png` for a file whose bytes are a PDF, the simulator answers `accepted: true` and
   the real upload refuses — **and that is the documented, tested behaviour**, not a defect.
4. The order of refusal matches the enforcer's: a descriptor violating both the size ceiling and the
   MIME allow-list reports the **size** refusal, because that is what the real upload would say
   first. Asserted with a descriptor that violates three rules at once.
5. `enforcePolicy`'s behaviour is unchanged: every existing case in
   `test/endpoint/admin/upload-policies.test.ts` and the media upload tests pass untouched.
6. 🔒 The endpoint requires `media.view` — reading what a policy would do is reading the policy, and
   it discloses nothing the `GET /admin/upload-policies/{id}` response does not already carry. A
   guest is 401.
7. An unknown policy id is 404 with the same body a `GET` of it produces — the simulator does not
   become a probe for which policy ids exist.
8. A descriptor with a negative or non-integer `sizeBytes`, an empty `fileName`, or a `declaredMime`
   that is not a media type is a 422 naming the offending field — validated, not coerced.
9. 🌍 Refusal keys resolve in the caller's negotiated locale, and the response carries the resolved
   message alongside the key. Asserted with a non-default locale, **on the response bytes**.

**DoD:**

- [ ] All ACs verified.
- [ ] Sabotage: reorder `enforceDescriptor` so the extension check precedes the MIME check. **AC4
      must fail naming which key came back**, not merely that a refusal came back — two rules that
      both refuse are indistinguishable to a boolean assertion.
- [ ] Sabotage: delete one entry from `checksNotEvaluated`. AC3 must fail.
- [ ] `test/endpoint/_meta/` after the task (new endpoint). Inventory + bundles regenerated.
- [ ] 🔒 Confirmed: the simulator reads no bytes, allocates no buffer from a caller-supplied size, and
      cannot be used to make the server allocate memory proportional to a claimed size.

**Test notes:** unit for the parity table (pure functions, no database), endpoint for the route.
The parity table is the whole task — write it first and let the split fall out of it.

**Risks / edge cases:** the zip-family branch (`application/zip` / `application/x-ole-storage` fall
back to the declared MIME) sits in the byte half but reads `file.declaredMime`. When splitting, that
branch must land where the descriptor half can reach the same answer, or a `.docx` simulates
differently from how it uploads. This is the one place the split can silently change behaviour, and
AC2's parity table is what catches it.

---

### T56.4 — Orphan asset report (#212) `effort:M` · deps: none

**Goal / why:** an asset nothing points at is either dead weight or a bug, and today it is invisible.
The report makes the difference visible. **It is a report and not a delete button**, deliberately —
look at the numbers before building something that acts on them.

**Personas:** 🗄️ Data · 🔒 Security · 📊 Product · 🧪 QA

**Current state:** `Asset` is referenced from **six** places, only one of which is the polymorphic
`Attachment` join: `attachments`, `caseDocuments`, `menuItemIcons` (`MenuItem.iconAssetId`),
`termImages` (`Term.imageAssetId`), `ugcAttachments` (`UgcPost`) and `profileAvatars`
(`PublicProfile`). No report exists. **"No attachment" is not "orphan"** — five of the six references
are not attachments at all, and a report built on `attachments` alone would call every menu icon in
the instance dead weight.

**Target state:** `GET /admin/media/orphans` — assets with **no inbound reference of any kind**, older
than a grace period, with counts by kind and by age band, and a paged list of identifiers.

**Affected files (likely):** `src/services/media/orphans.ts` (new),
`src/repositories/media/asset.repository.ts`, `src/routes/admin/media.routes.ts`,
`src/models/media/…`, `test/unit/…` (the schema-derivation guard), bundle map + generated artefacts.

**Sub-tasks:**

- [ ] Derive the set of referencing relations **from the Prisma DMMF**, not by hand — every relation
      field on any model whose type is `Asset`.
- [ ] The guard: a test that fails when the schema grows a seventh reference to `Asset` that the
      report does not consider.
- [ ] The query, the grace period, the age bands, the page.
- [ ] The route and its response schema.

**Acceptance Criteria:**

1. Given an asset referenced **only** by a `MenuItem.iconAssetId` — and by no `Attachment` — when the
   report runs, then it is **absent** from the orphan list. Asserted once per reference kind, all six,
   because this is the false positive the whole task exists to avoid.
2. Given an asset with no inbound reference at all, older than the grace period, then it appears once.
3. 🔒 **The referencing set is derived from the schema, not written down.** A test enumerates every
   relation field of type `Asset` from the generated Prisma metadata and fails naming any the report's
   query does not cover. Given a seventh model gains an `assetId`, the test fails **before** the
   report starts calling those assets orphans. (Lane contract §5: only the schema is entitled to make
   a claim about the schema.)
4. Given an asset created **inside** the grace period with no reference, then it is **absent** — an
   upload whose form is still open is not dead weight. The window is `orphan_asset_grace_days`,
   defaulting to **7**, read through the settings store, floored at 1.
5. **The report says which orphan it means.** The response carries a `definition` block stating: this
   counts `Asset` **rows** with no inbound database reference, and it does **not** count storage
   objects with no `Asset` row — M42's transfer engine writes objects under `exports/` that are
   deliberately not assets (D42.5), and a bucket listing is a different instrument. Named, with the
   reason, because "orphan" has two meanings in this tree.
6. Counts are reported by `kind` (`IMAGE`/`VIDEO`/`SVG`/`RAW`) and by age band, plus total bytes
   reclaimable — the number that makes the report worth reading.
7. 🔒 Organisation-scoped. `Asset` carries `organizationId`; the read narrows through the shared
   helper with the caller's reach, and an operator scoped to one organisation never sees another's
   asset ids. Asserted with two organisations' fixtures.
8. 🔒 The response carries `id`, `kind`, `sizeBytes`, `createdAt` and `originalName` — **never**
   `storageKey`, and never a signed URL. A storage key in a report is a way to fetch a private file
   from a surface that was only supposed to count them. Asserted on the response bytes.
9. **No delete action exists on this surface**, and no queue job acts on its output. Asserted by the
   absence: the route file declares one `GET` and no other method.
10. The list is paged on the standard contract; an empty result is `200` with an empty array and
    correct pagination metadata, never `404`.
11. Requires `media.list`.

**DoD:**

- [ ] All ACs verified, AC1 once per reference kind.
- [ ] Sabotage: remove one reference kind from the query. **AC1's case for that kind must fail**, and
      AC3's schema-derivation guard must fail **as well** — two failures, one naming the behaviour and
      one naming the corpus. If only the behavioural one fails, the guard is not deriving anything.
- [ ] Sabotage: set the grace period to 0. AC4 must fail.
- [ ] 🔒 Confirmed no delete path was added, and #212's follow-up (a delete action) is filed as an
      IDEA rather than built.
- [ ] `test/endpoint/_meta/` and the ten-file model gate after the task.

**Test notes:** integration. Fixtures need one asset per reference kind, which is six small setups —
worth writing as a table, one case per row, so a seventh reference kind is one line.

**Risks / edge cases:**

- **A `LEFT JOIN`-per-relation query over a large asset table.** Six `NOT EXISTS` clauses is the
  honest shape and it is index-supported on each side; if it is not, say so with a number rather than
  guessing.
- **The six references delete three different ways, counted from the schema:** `Attachment` is
  `Cascade`, `CaseDocument.asset` is **`Restrict`**, and the four remaining columns (`UgcPost`,
  `PublicProfile`, `Term`, `MenuItem`) are `SetNull`. So an asset whose `SetNull` referrer was deleted
  becomes a genuine orphan, correctly — and a `CaseDocument` asset can never be deleted at all while
  the document exists, which is a case worth asserting rather than assuming.

---

### T56.5 — Export quota per operator: a soft ceiling that alerts and does not block (#379) `effort:M` · deps: none

**Goal / why:** the export engine is the largest disclosure surface in the system and nobody is
counting. **Owner decision, not to be re-opened: past the threshold it alerts the admin inbox and
records in the audit log. It does not block.** Same posture as the metered-provider policy, which
deliberately has no hard spend ceiling — the control is visibility, not refusal.

**Personas:** 🔒 Security · 📊 Product · 🔔 Notifications · 🗄️ Data · 🧪 QA

**Current state:** `TransferJob` records `requestedById`, `rowCount`, `organizationId`, `createdAt`
and `finishedAt`. `buildAndStoreTransferFile` ([run-file.ts](../../src/services/export/run-file.ts))
writes `AuditAction.TransferCompleted` with the row count — the shared tail both exporters and reports
run through. Nothing accumulates across jobs, and nothing alerts.

**Target state:** on every completed export, the operator's **cumulative rows over a rolling period**
are recomputed; crossing the threshold fires an admin-audience notification and writes an audit entry.
Plus `GET /admin/exports/quota` so the number is readable without waiting for an alert.

**Affected files (likely):** `src/services/export/quota.ts` (new),
`src/services/export/run-file.ts` (one call at the completion point),
`src/services/notifications/events/ops.events.ts`, `src/services/audit/audit.service.ts` (one action),
`src/services/settings/…`, `src/routes/admin/exports.routes.ts`, `src/i18n/messages/{en,fa}/`,
bundle map + generated artefacts.

**Sub-tasks:**

- [ ] `exportRowsInPeriod(operatorId, now)` — `sum(rowCount)` over `TransferJob` where
      `direction: EXPORT`, `status: READY`, `finishedAt >= cutoff`.
- [ ] The threshold and period settings, with defaults.
- [ ] `notify("ops.export_quota.exceeded", …)` with a dedupe key of operator + period stamp.
- [ ] `AuditAction.ExportQuotaExceeded`.
- [ ] The read endpoint.

**Acceptance Criteria:**

1. Given an operator whose completed exports in the period total **below** the threshold, when another
   export completes, then **no** notification is sent and **no** audit entry is written. Asserted over
   the specific rows, not a global count — the audit table is written by many things.
2. Given an operator whose total **crosses** the threshold on this export, then exactly one
   notification is sent and exactly one `export_quota.exceeded` audit entry is written naming that
   operator.
3. 🔒 **The export completes.** Given the threshold is exceeded, the job still reaches `READY`, the
   file is still written, the token is still minted, and the operator still receives their download.
   Asserted by running the export past the threshold and downloading the file. **This is the AC that
   encodes the owner's decision, and it is the one a later "improvement" would break.**
4. Given the notification provider throws, then the export still completes — the alert is
   best-effort, on the ops-alert precedent, and a failed alert never becomes a failed export.
   Asserted by making the notify path throw.
5. **The alert names the operator, the entities, the row count and the period**, and is legible with
   no dashboard. Variables: operator display name, operator id, the **distinct `definitionKey`s** they
   exported in the period, the cumulative row count, the threshold, and the period in days. Asserted
   on the **rendered body bytes** — an alert that says "quota exceeded" and nothing else is muted
   within a week, so the assertion is that the numbers are in the message, not that the event fired.
6. The accumulation is **cumulative across jobs**, never per-export: ten exports of 1,100 rows cross a
   10,000 threshold and one export of 900 does not. Asserted both ways. (The wider practice is
   unanimous that per-event volume rules are the ones exfiltration walks around.)
7. The window is a **rolling period** measured back from `now`, not a calendar month: an export 31
   days ago does not count toward a 30-day period. Asserted at the boundary.
8. Repeated crossings inside one period send **one** alert per operator per period, via a dedupe key
   of `export-quota:<operatorId>:<periodStamp>` — the `commerce.exchange_rate.stale` precedent. A new
   period re-arms it. Asserted by completing three over-threshold exports and counting one send.
9. 🔒 `GET /admin/exports/quota` reports the caller's own period total unconditionally, and **another
   operator's** only for a caller holding `supervision:read` — the capability that already means
   "see what another operator did". Without it, naming another operator's id returns the caller's own
   figure is **wrong**; it returns 403. Asserted.
10. A cancelled or failed export contributes **nothing** — only `READY` jobs disclosed anything.
11. 🌍 The notification has `en` and `fa` defaults and renders in the ops locale.
12. **The symmetry with #349 is stated in the MR:** M51's provider-cost reporting is the same idea one
    subsystem over, and two visibility controls built to different shapes is how one of them stops
    being read.

**DoD:**

- [ ] All ACs verified; AC3 and AC5 are the two that carry the decision.
- [ ] Sabotage: make the quota check throw before the job is marked `READY`. **AC3 must fail** — this
      is the break that turns a soft ceiling into a hard one, and it must not be able to happen quietly.
- [ ] Sabotage: replace the cumulative sum with the current job's `rowCount`. **AC6 must fail on the
      ten-small-exports case** and pass on the single large one — the two designs agree on the second
      case, so only the first distinguishes them.
- [ ] Sabotage: remove the row count from the notification body. **AC5 must fail on the bytes.**
- [ ] `test/endpoint/_meta/` after the task; `METERED_ENDPOINTS` reviewed — see Risks.
- [ ] Pinned counts: `admin-notification-events.test.ts` asserts `>= 101` keys. Adding one keeps that
      true; report the direction anyway.

**Test notes:** integration, with the queue mocked as the helper requires. The three sabotages are the
task — each maps to one design decision the owner took.

**Risks / edge cases:**

- **`METERED_ENDPOINTS` and its pinned count of 19.** `GET /admin/exports/quota` is a cheap indexed
  aggregate over one operator's own jobs — it spends no money and no provider quota, so on the file's
  own stated criterion it does **not** belong there and the count stays **19**. Recorded here so the
  decision is visible rather than an omission.
- **Threshold default.** The repo's ops-alert precedent is opt-in and OFF, so a quiet instance is
  never noisy. I recommend the **opposite** here and want it confirmed — see §Risks & open questions.
- **`sum(rowCount)` over an operator's history** needs `(requested_by_id, finished_at)` to be
  indexable; the existing index is `(organizationId, requestedById, createdAt)`. Measure before
  adding one; if a migration is needed it comes from the M56 block.

---

### T56.6 — "Who changed this field" reverse lookup (#226) `effort:M` · deps: none

**Goal / why:** `ChangeField` already holds the answer and only the reverse read is missing. It is a
support tool and a forensics tool — and _"find every record where this field was set to this value"_
is exactly the query an insider would want, which is why it is gated as a new power rather than as a
new view of an existing one.

**Personas:** 🔒 Security · 🗄️ Data · 🌐 API · 🧪 QA

**Current state:** `readChangeHistory` ([history.service.ts](../../src/services/history/history.service.ts))
reads one record's history, gated on the **target type's own** capability, with the target resolved
through its own organisation-scoped read first so an invisible target answers 404 rather than 403.
There is no query by field or by value.

**Target state:** `POST /admin/history/search` — given a target type, a field and a value, return the
change records that set it, narrowed to targets the caller can already see.

**Affected files (likely):** `src/services/history/history.service.ts` (or a sibling
`history-search.ts`), `src/services/authz/capabilities.ts`, `src/services/authz/legacy-aliases.ts`,
`src/services/authz/catalog.ts`, `src/routes/admin/history.routes.ts`, `src/models/history/…`,
`src/i18n/messages/{en,fa}/history.ts`, bundle map + generated artefacts.

**Acceptance Criteria:**

1. Given a `User.status` changed from `ACTIVE` to `DISABLED`, when an authorised caller searches
   `targetType: user`, `field: status`, `value: DISABLED`, then the change record is returned with
   its actor, its `occurredAt` and its target id.
   **The worked example is `status` and not `email` deliberately, and AC7 is the reason.** `email`'s
   sensitivity in [registry.ts](../../src/services/history/registry.ts) is `changed`, so its values
   were never recorded and it is not searchable by value. That is an omission nobody should fix by
   widening it to `values`: an erasure replaces `email` with a tombstone
   ([personal-data.ts](../../src/services/privacy/personal-data.ts)), so **a `values` sensitivity on
   a scrubbed column is the copy an erasure cannot reach** — and `history-registry.test.ts`
   cross-references the two lists, so the widening fails a test rather than a review. The three
   `User` fields recorded WITH their values — `locale`, `status`, `role` — are exactly the three an
   erasure does not scrub, which is the registry's design showing through rather than a coincidence
   to work around. "Who suspended this account" is answerable precisely because the answer identifies
   nobody. If searching a scrubbed field is ever genuinely wanted, the route is a searchable **hash**
   of the old value that an erasure can clear — a separate task, not a one-line change to the
   registry.
2. 🔒 **Its own capability.** A new `history:search`, registered in `CAPABILITIES` and in
   `UNASSIGNED_BY_DEFAULT` — held by **no** seeded role, on the `supervision:read` precedent (#560).
   Because no role holds it, no migration is needed; `system-roles.test.ts` asserts exactly this.
3. 🔒 **And the target type's own capability, as well.** A caller holding `history:search` but not the
   capability guarding `order` cannot search order history. Both are required. Collapsing to one would
   make this endpoint a way around every gate the history service was built to preserve. Asserted for
   each direction: has-search-only → 403, has-target-only → 403, has-both → 200.
4. 🔒 **An operator can actually hold it.** A test **builds** an operator granted `history:search` plus
   the target capability and passes the gate — never an assertion that the string is in a catalog. A
   permission no capability expands to is a gate nobody can pass.
5. 🔒 **It is not an oracle.** A search whose matches are all outside the caller's organisation returns
   the **same response** — status, body shape and pagination metadata — as a search that matches
   nothing at all. Asserted as a **comparison between two responses**, not as two expectations that
   happen to agree, so a later change adding a reason to one of them fails here.
6. 🔒 Narrowed by the caller's existing scope: matches are filtered to target ids the caller could read
   through the target's own scoped path — `Order` and `Entry` being the two organisation-scoped
   tracked models. Asserted with two organisations' fixtures.
7. 🔒 **A field whose sensitivity is `changed` cannot be searched by value.** Its values were never
   recorded, so the search is refused with `history.field_values_not_recorded` naming the field —
   rather than returning an empty list, which would read as "nobody ever set it to that".
8. 🔒 A field in a tracked model's `excluded` map is refused identically, and a field the registry does
   not list at all is refused with the same key — **the three refusals are indistinguishable from
   outside**, so the endpoint does not report which columns exist.
9. **`POST`, not `GET`, and the reason is on the record:** the search value can be personal data — an
   email, a phone number, an address — and a query string reaches access logs, `Referer` headers,
   browser history and proxy logs. A forensics tool must not deposit the thing it is searching for in
   five places that are not the audit log.
10. Results are paged on the standard contract, ordered `occurredAt` descending, and the total is
    computed from the **same** predicate as the rows.
11. The response carries the same `valuesRecorded` / `truncated` semantics as the forward read — a
    truncated stored value is reported as truncated, never presented as a whole one.
12. Every search is **itself audited**: an `AuditAction.HistorySearched` entry naming the caller, the
    target type and the field — **and never the value searched for**, because an audit log that
    records the search terms of a forensic tool becomes a second copy of the thing being investigated.
13. 🌍 Refusal keys exist in `en` and `fa`.

**DoD:**

- [ ] All ACs verified.
- [ ] Sabotage: drop the target-type capability check and keep `history:search`. **AC3's
      has-search-only case must fail.**
- [ ] Sabotage: return `404` for an out-of-scope match instead of the empty-shaped `200`. **AC5 must
      fail on the response comparison.**
- [ ] Sabotage: record the searched value in the audit metadata. **AC12 must fail on the stored row.**
- [ ] 🔒 Confirmed: the premise is asserted before the behaviour in every scope test — a grant string
      the parser does not understand yields a caller who sees nothing, and "sees nothing" is what a
      passing scope test looks like (lane contract §4b).
- [ ] Registries touched: `capabilities.ts` (+1, unassigned), `legacy-aliases.ts` (+1 entry, required
      by the `Record<Capability, …>` type), `catalog.ts` (a `search` action on an existing resource or
      a new one — decided at implementation, reported either way).

**Test notes:** endpoint tests for the gate matrix and the oracle comparison; integration for the
scope narrowing. AC5's comparison is the specification — write it first.

**Risks / edge cases:** `change_records` has no `organization_id` **by design**, so the narrowing must
happen by resolving candidate target ids through their own scoped reads. Done naively that is an N+1
or an unbounded `IN`. The shape is: match `change_fields`, take the distinct `(targetType, targetId)`
of one page, resolve visibility in one scoped query per target type, then drop the invisible ones —
and the page size is what bounds it.

---

### T56.7 — Label visibility per operator (#227) `effort:M` · deps: none · **droppable**

**Goal / why:** Quark's `labels_admins` restricts which labels an operator may use. It is `low`
because it is only useful once several teams share an instance. **It is last, and it is the task that
comes off if the milestone runs long** — the brief says so explicitly.

**Personas:** 🔒 Security · 🎨 Admin experience · 🗄️ Data

**Current state:** `Label` has `applicableOwnerTypes` (which owner types a label may be stuck on) and
no notion of **who** may use it. Every operator holding the labels gate sees and may assign every
label. **Quark's own implementation stores the list and enforces nothing** — see §Quark precedent.

**Target state:** a `LabelOperator` join (`labelId`, `userId`), an empty list meaning "everyone", and
the list **enforced** on both the read and the write.

**Affected files (likely):** `prisma/schema.prisma` + one migration from `20260903300000`+,
`src/services/privacy/personal-data.ts`, `src/services/authz/scoped-tables.ts`,
`src/services/retention/policy.ts`, `test/integration/organization-leakage-matrix.test.ts`,
`test/integration/export-bundle.test.ts`, `src/routes/admin/labels.routes.ts`, i18n, bundle map.

**Acceptance Criteria:**

1. Given a label with an empty operator list, then every operator holding the labels gate sees it and
   may assign it — the feature is off until somebody uses it, and an instance that never touches it is
   unchanged.
2. 🔒 Given a label restricted to operator A, when operator B lists labels, then it is **absent**.
3. 🔒 **And when operator B assigns it by id anyway, the assignment is refused** — naming the label —
   rather than silently succeeding. **This is the AC Quark does not have**, and without it the feature
   is a filtered dropdown, not a control. Asserted by calling the assignment endpoint directly.
4. 🔒 Removing an operator from a label does **not** remove the marks they already applied — a label
   assignment is a historical claim with an author, and revoking the right to apply one is not
   revoking what was applied.
5. Deleting a user cascades their `LabelOperator` rows; deleting a label cascades its own.
6. The registry checklist, in full, because a new model takes all of it: `personal-data.ts`
   (`holds: "personal"`, `link: { by: "column", via: "userId" }`, mirroring `RoleAssignment`),
   `scoped-tables.ts`, `retention/policy.ts` (`retained`, like `Label` and `RoleAssignment`),
   a **row factory** in `organization-leakage-matrix.test.ts` if `scopingColumns()` yields it, and —
   because it is personal — **`export-bundle.test.ts`**, where the map entry is half the work and the
   rendering plus a rows-actually-appear case is the other half.
7. Managing a label's operator list requires the same gate as editing the label.
8. An `AuditAction.LabelWrite` entry records a change to the operator list — who may use a label is a
   grant, and grants are recorded.

**DoD:**

- [ ] All ACs verified, AC3 first.
- [ ] Sabotage: filter the list endpoint but leave the assignment endpoint open. **AC3 must fail** —
      and if it does not, the feature is Quark's.
- [ ] The migration SQL read before committing.
- [ ] The ten-file model gate run per-model, and `export-bundle.test.ts` run explicitly — it is an
      integration test that neither the model gate nor `test/endpoint/_meta/` reaches.

**Test notes:** integration. The registry work is most of the effort, not the feature.

**Risks / edge cases:** this is the only new model and the only migration in the milestone. If the
milestone is running long, dropping it removes all of that risk at the cost of the lowest-priority
issue — which is the trade the brief already sanctioned.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-56.1: an orphan-asset delete action.** #212 deliberately ships a report and no button. Once
  there are numbers from a real instance, a bounded, audited, grace-period-respecting delete is the
  obvious follow-up. · M57+ · effort S.
- **IDEA-56.2: widen the retention registry to model an artifact purge.** `services/export/retention.ts`
  records that the export-file sweep is invisible to `retentionReport()` and says widening the registry
  is right _"when there are TWO of these"_. T56.2's `notCovered` block makes the gap visible rather
  than closing it. If a second artifact sweep appears, this is the change. · effort M.
- **IDEA-56.3: a `PURGE_JOBS` entry for the two purgeable-by-age models nobody claims.** T56.2 will
  report them by name; whether each wants a job is a decision per table, not a sweep. · effort S.
- **IDEA-56.4: storage-object reconciliation** — objects in the bucket with no `Asset` row and no
  `TransferJob.objectKey`. The _other_ meaning of orphan, named and excluded by T56.4 AC5. It needs a
  bucket listing and a bounded walk, which is a different instrument. · effort M.
- **IDEA-56.5: a behavioural baseline for export volume**, replacing the fixed threshold with "unusual
  for this operator". The practice literature says fixed thresholds are what low-and-slow
  exfiltration is designed around. Real, and far beyond this milestone. · effort L.
- **IDEA-56.7: assert the under-floor justification.** `bundle-map.ts`'s convention is that a bundle
  under the floor of five states why, and every such bundle does — but nothing checks it. A test that
  fails an under-floor bundle whose `focus` does not say so would make the convention a rule. · effort S.
- **IDEA-56.8: the ops-alert settings are not per-organisation overridable, and read as though they
  were.** Every `*_alert` / `*_days` key is read with `findSetting` rather than `resolveSettingValue`,
  so `OrganizationSetting` never applies to any of them. Either they should be (a resolver call each)
  or the overlay's reach should be written down where somebody reasoning about a new setting will meet
  it. Found while checking D56.1's condition. · effort S.
- **IDEA-56.6: index review for the dry-run and the quota aggregate.** Both are new read patterns over
  existing tables. If either needs an index, it is a decision with a number behind it. · effort S.

## Risks & open questions

**1. DECIDED — the export-quota default ships ON (T56.5).** Taken by the coordinator on the owner's
behalf, 2026-09-02, as consistent with the owner's existing #379 ruling: a soft ceiling defaulted off
is not a soft ceiling, it is a comment. Reversible by a setting rather than by a revert. Default
**10,000 rows per rolling 30 days**, deduped to one alert per operator per period. Recorded as
**D56.1**.

The condition attached — "both `Setting` keys, so they are overridable per organisation through
`OrganizationSetting` for free" — is **half true, and the half that is false is load-bearing.**
Checked in the tree rather than taken on the relay, because the lane contract records this exact
claim being made and being wrong once already (#672):

- **The overlay does have a reader.** `resolveSettingValue` / `resolveSettingValues` in
  [setting-resolution.ts](../../src/services/settings/setting-resolution.ts) consult
  `OrganizationSetting`. The lane contract's "no settings reader consults that overlay" is **stale**,
  and the coordinator was right to assume one exists. Reported back so contract §2 can be corrected.
- **But it is not free, in two ways.** First, `resolveSettingValue` returns early when
  `findSetting(key)` misses — **with no instance row there is no overlay lookup at all**, so a
  per-organisation override silently does nothing. Second, every ops-alert setting in this repo is
  read through `findSetting` **directly** rather than the resolver, so none of them is in fact
  per-organisation overridable today.

So D56.1's condition is met by doing two things the relay did not name: **seed the instance rows**
(`upsertSetting` is `update: {}`, so re-seeding an existing instance creates a missing row and
touches nothing else — [setting.repository.ts:145](../../src/repositories/settings/setting.repository.ts)),
and **read them through `resolveSettingValue` with `organizationById(job.organizationId)`**, which
the quota check can do because the transfer job carries its organisation. The group must be one
`setting-overrides.ts` does not hold back — `notifications`, not `commerce` or `media`, which are
both `INSTANCE_ONLY_GROUPS`.

**2. Registry shape — I will not change `retention/policy.ts`'s shape.** M55 is appending to that file
right now. The dry-run reads the registry through the existing `purgeableByAge()` / `RETENTION_POLICY`
surface and needs **no new field on a policy and no signature change**. If that turns out to be wrong
mid-task I stop and tell the coordinator rather than changing it under M55.

**3. A rule I am adding that constrains other lanes (contract §1).** T56.4 AC3 adds a **schema-derived
guard over references to `Asset`**: any model gaining a relation to `Asset` must be reachable by the
orphan query. That constrains any lane adding such a relation. **I will report it to the coordinator
the moment it is committed**, not at merge. I do not expect T56.1's structural assertion or T56.3's
parity table to constrain anybody outside `src/services/{retention,media}/`, but both are reported too.

**4. The operator-resolution pattern, and M68.** M68's #678 gives an operator a way to resolve a stuck
refund. Nothing in M56 invents such a pattern: every surface here **reads or reports**, and the only
writes are T56.5's alert, T56.6's audit entry and T56.7's grant list. If that changes I will say so.

**5. Pinned counts I expect to touch.** `METERED_ENDPOINTS` — expected **unchanged at 19**, with the
reason stated (T56.5 Risks). `admin-notification-events.test.ts`'s `>= 101` — one event added, the
assertion stays true. Any other count I move gets both values in the report.

**6. Bundle allocation — RESOLVED, and neither my proposal nor the coordinator's is what the
generator permits.** My three-bundle cut was wrong for the reason the coordinator gave: under-floor
bundles are ordinary here (single-endpoint ones at `bundle-map.ts:1513` and `:1589`, each stating
why), and merging two unrelated resources to approach a floor is what the file forbids at `:1700`.

But **both answers assume a new bundle can claim a new endpoint, and for five of the six it cannot.**
A bundle claims by **`areas`**, not by the `routes` list: `ruleClaims` at
[bundles.ts:79](../../scripts/endpoint-inventory/bundles.ts) tests `bundle.areas.includes(row.area)`,
and `row.area` is the endpoint's **first OpenAPI tag** (`lib.ts:138`, `op.tags?.[0]`). Existing
bundles already own every area I add to: `admin-retention` (`:1587`), `admin-history` (`:1511`),
`admin-upload-policies` (`:1490`), `admin-media` (`:710`), `admin-labels` (`:1568`) and
`admin-exports` (`:2122`). A new bundle declaring the same area makes the endpoint claimed **twice**,
which `resolveBundles` reports as a duplicate and `gen:bundles:check` fails on.

| endpoint                                    | bundle                                      |
| ------------------------------------------- | ------------------------------------------- |
| `GET /admin/retention/dry-run`              | joins the existing `admin-retention` bundle |
| `POST /admin/upload-policies/{id}/simulate` | joins the existing `admin-upload-policies`  |
| `GET /admin/media/orphans`                  | joins the existing `admin-media` bundle     |
| `GET /admin/exports/quota`                  | joins the existing `admin-exports` bundle   |
| `PUT /admin/labels/{id}/operators`          | joins the existing `admin-labels` bundle    |
| `POST /admin/history/search`                | joins the existing `admin-history` bundle   |

⚠️ **The last row is a correction. This table originally gave `POST /admin/history/search` a new id,
`T30.145`, claimed by `ids`** — on the argument that its scenario class (an oracle that must not
exist, plus a two-capability gate) differs in kind from the forward read, which is what `T30.136`
argues for the tracking endpoints. The argument was reasonable and the prediction was wrong: when
the endpoint was written and `gen:bundles` run, `T30.74` claimed it by area rule like the other
five. Six of six, not five of six.

`ids` remains the sanctioned escape — "an explicit `ids` claim wins over every area rule… two
explicit claims on the same endpoint are still a conflict" (`bundles.ts:88`) — it simply was not
needed. What corrected the table was running the generator, not re-reading the argument.

**The whole block `T30.145`–`T30.149` goes back unspent.** What I owe the six joined bundles is one
appended `extraAcs` line each, plus two prose corrections: the retention bundle's focus says "One
endpoint, under the floor of five" and the history bundle's says "One endpoint", and neither stays
true. Appends only, no reflow — `bundle-map.ts` has three
lanes in it this round.

**One citation that does not hold, applying the same rule to the ruling that I applied to myself:**
`endpoint-bundles.test.ts:179` does **not** assert the "deliberately so" phrase — that string appears
nowhere in the file. Line 179 asserts that `sizeWarnings` returns "under the floor" as a **note**. The
convention is real and honoured throughout `bundle-map.ts`; what does not exist is a test enforcing
it. That is IDEA-56.7, not a correction to the ruling.
**7. What I will report unverified rather than claim.** Any index question I cannot measure on a
realistic row count; and the real-instance behaviour of T56.4's grace period, which is a number chosen
from Rails' precedent rather than from this instance's data.
