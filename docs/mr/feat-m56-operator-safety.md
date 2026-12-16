# M56 — Operator Safety & Data Hygiene

Round 6, lane C. Brief: `docs/milestones/R6-C-m56-operator-safety.md` · Breakdown:
`docs/milestones/M56-operator-safety.md` · Branch: `feat/m56-operator-safety` off `1efe2326`.

Closes #231, #213, #212, #379, #226, #227 (see per-task status below).

## Why

The safety devices around the two operations that cannot be undone — **deleting** data and
**disclosing** it — plus the reports that make waste and misuse visible. The centre is **#231**: a
scheduled delete loop runs over production data every night and there was no way to ask what it would
take. Everything else here is an improvement; that one was a missing safety device.

## Status

| task  | issue | state    |
| ----- | ----- | -------- |
| T56.1 | —     | **done** |
| T56.2 | #231  | **done** |
| T56.3 | #213  | **done** |
| T56.4 | #212  | **done** |
| T56.5 | #379  | **done** |
| T56.6 | #226  | **done** |
| T56.7 | #227  | **done** |

## Commits

- `52ac8c75` — the breakdown and this report.
- `e0740b90` — T56.1: one predicate, two callers. `purgeCutoff` / `purgeWhere` extracted from `runPurgeJob`.
- `d47fe8d4` — T56.1: the boundary assertion names the row it lost, not the count.
- `3bf02046` — T56.2: the retention dry-run, its endpoint, and the two derived guards.
- `<AC1-boundary>` — T56.2: a row on the cutoff, so the count/delete equality proves something.
- `d430f5ba` — T56.2: assert the delegate call, not only the response bytes.
- `3da40ed7` — T56.2: the five breaks recorded (`18400fd7` is the on-the-cutoff fixture).
- `493f9b0d` — T56.2: the trigger guard corrected — "does it raise" was the wrong predicate.
- `0c307ca4` — T56.3: the upload policy simulation (#213).
- `7dfa62e5` — T56.3: a parity row that can tell the MIME rule from the extension rule.
- `afef1055` — T56.3: the four breaks recorded.
- `66847fad` — T56.4: the orphan asset report (#212).
- `0939e42d` — docs: the three T56.4 breaks.
- `48cfb8d1` — T56.5: the export quota (#379).
- `a6b1b07a` — docs: the four T56.5 breaks.
- `18eb8f25` — test: five typecheck errors in the quota suite a green run could not see.
- `01f5f4b8` — T56.6: the change-history reverse lookup (#226).
- `11ac5cb8` — docs: the four T56.6 breaks.
- `94bea2e0` — T56.7: label visibility per operator (#227), and the milestone's only migration.

## Decisions

- **D56.1 — the export quota ships ON.** 10,000 rows per rolling 30 days, deduped to one alert per
  operator per period. Taken by the coordinator on the owner's behalf on 2026-09-02, as consistent
  with the owner's existing #379 ruling ("soft ceiling: alert, do not block"): a soft ceiling
  defaulted off is not a soft ceiling. Reversible by a setting, not by a revert. **Behaviour change on
  upgrade:** every existing instance becomes able to send this alert.
- **D56.2 — the settings are seeded and read through `resolveSettingValue`.** The relay's claim that
  a `Setting` is per-organisation overridable "for free" is only half true. The overlay does have a
  reader (`setting-resolution.ts` — contract §2's "no reader" is stale), but it is consulted only
  when the **instance row exists**, and every ops-alert setting in this repo is read with
  `findSetting` directly and is therefore not overridable at all today. So D56.1's condition is met by
  seeding the rows (`upsertSetting` is `update: {}` — safe on an existing instance) in the
  `notifications` group, and reading them through the resolver with the transfer job's organisation.
- **D56.3 — the dry-run does not change `retention/policy.ts`'s shape.** It reads the registry through
  the existing `purgeableByAge()` / `RETENTION_POLICY` surface. M55 is appending to that file in
  parallel; no new field, no signature change.
- **D56.4 — ALL SIX new endpoints join existing bundles, and the whole block `T30.145`–`T30.149` is
  handed back unspent.** A bundle claims by `areas` (the endpoint's first OpenAPI tag), not by its
  `routes` list, and existing bundles already own every area M56 adds to — so a new bundle per
  endpoint would be a duplicate claim and `gen:bundles:check` would fail. The bundle count is
  therefore **102 on `main` and 102 here**, unchanged; what this branch adds to `bundle-map.ts` is
  `extraAcs` lines and two focus corrections, 36 insertions and 3 deletions.

  ⚠️ **This paragraph said the opposite until the coordinator measured it**, and the way it survived
  is the interesting part. D56.4 originally reserved `T30.145` for `POST /admin/history/search`,
  claimed by `ids`, on the argument that its scenario class differs in kind from the forward read.
  The endpoint was then written, `gen:bundles` was run, and the existing `admin-history` bundle
  (`T30.74`) claimed it by area — which is why that bundle's focus needed correcting from "one
  endpoint" to "three". The id was never spent, `T30.145` appears nowhere in `scripts/`, **and the
  gate was green throughout, correctly**: `gen:bundles:check` verifies that the map and the inventory
  agree about which bundle claims each endpoint. It has no opinion about whether a reserved id was
  used. So a document asserted a fact the tree did not contain, with a passing check — the same
  family as a guard that passes while checking a different property than the sentence beside it
  claims.

## Registries and shared files touched

- **`scripts/endpoint-inventory/bundle-map.ts`** — T30.78 only. Title and `focus` corrected (it said
  "One endpoint, under the floor of five", which the dry-run makes untrue) and five `extraAcs`
  appended. Append-only elsewhere; no reflow.
- **`src/i18n/messages/{en,fa}/`** — a new `retention.ts` catalogue in each, and one import + one
  entry in each `index.ts`. Own file rather than lines in `admin.ts`, since three lanes are
  appending to the catalogues this round.
- **Generated artefacts** — `docs/endpoints/{INVENTORY,RATE-LIMITS,openapi.json,endpoints.graph.*}`
  and `docs/milestones/M30-endpoint-qa-performance.md`, all from `gen:inventory` + `gen:bundles`.
- **`docs/retention.md`** — the durable record of the dry-run's coverage limits and the trigger
  guard. In the document a reader arrives at when the purge surprises them, not in this MR body.
- **`prisma/schema.prisma` + `prisma/migrations/20260903300000_m56_label_operators`** — the
  milestone's ONLY new model and ONLY migration. Purely additive: one table, a composite key, one
  index and two cascading foreign keys. **SQL read before committing** — and the diff was taken
  against a database `prisma migrate status` had just confirmed equal to the migrations directory,
  because `--from-config-datasource` diffs the LIVE database and would hide anything already applied
  there.
- **`src/services/privacy/personal-data.ts`** — `LabelOperator`, classified exactly as
  `RoleAssignment`: `holds: "personal"`, `link: { by: "column", via: "userId" }`, `export: "full"`,
  `erase: "delete"`.
- **`src/services/authz/scoped-tables.ts`** — `LabelOperator` as `global_`, with the reason. Not
  organisation-scoped, so `scopingColumns()` does not yield it and the leakage matrix needs **no row
  factory** — which is exactly why the matrix passing is not coverage of it; `organization-scope-reads`
  is.
- **`src/services/retention/policy.ts`** — `retained`, like `Label` and `RoleAssignment`.
- **`src/services/privacy/export-sections.ts` + `export-bundle.ts`** — the map entry **and** the
  rendering, plus a test that rows actually appear. The map entry alone fails nothing at runtime: the
  section exists and is simply empty.
- **`src/repositories/transfer/transfer-job.repository.ts`** — one read
  (`findCompletedExportsSince`), narrowed there rather than in the caller. See "Two failures the
  full suite caught" below: this is where it had to go, not where it was convenient.
- **`src/repositories/audit/audit-log.repository.ts`** — one read (`findRecentAuditEntry`), same
  reason. It now imports `whereForOrg`, which it did not before.
- **`src/services/authz/capabilities.ts`** — `history:search` added to `CAPABILITIES` **and** to
  `UNASSIGNED_BY_DEFAULT` (now two entries). No migration: no role holds it, so there is no
  `role_capabilities` row to insert.
- **`src/services/authz/legacy-aliases.ts`** — one entry, read-shaped, required by the
  `Record<Capability, …>` type.
- **`src/services/authz/catalog.ts`** — a NEW resource, `{ key: "history", group: "system",
actions: ["search"] }`. Reported as the breakdown asked: a new resource rather than a verb on
  `audit`, because the audit log records that an act happened and this searches the VALUES a record
  has held. The forward read is not on it at all — that stays gated by the target's own resource.
- **`src/services/audit/audit.service.ts`** — a second new action (`HistorySearched`) and a new
  `AuditTargetType.History`.
- **`src/services/notifications/events/ops.events.ts`** — one new event,
  `ops.export_quota.exceeded`, appended before `admin.bulk_action`.
- **`src/services/audit/audit.service.ts`** — one new action, `ExportQuotaExceeded`.
- **`src/config/constants.ts`**, **`src/services/settings/notification-settings.ts`**,
  **`prisma/seed/notifications.ts`** + **`prisma/seed.ts`** — the two quota settings, seeded (D56.2)
  and read through `resolveSettingValue`, plus the event's `fa` template row.
- **`test/endpoint/_meta/list-pagination-contract.test.ts`** — one `EXEMPT` entry with its reason
  (`exportQuotaResponseSchema`; the array is the exporter keys, bounded by the registry).
- **`test/endpoint/_meta/list-filter-contract.test.ts`** — one `NO_FILTERS` entry with its reason
  (`admin/media.routes.ts → /orphans`). An exemption, appended in its own block.
- **`src/services/retention/policy.ts` — NOT touched.** D56.3 holds: no shape change under M55.
- **Rate-limit tier**: `GET /admin/retention/dry-run` derived automatically to `authenticated-read`,
  keyed by actor. **`METERED_ENDPOINTS` unchanged at 19** — it spends nothing.

## Pinned counts moved

- **`src/services/notifications/events/registry.test.ts`: 103 → 104.** T56.5 adds
  `ops.export_quota.exceeded`. ⚠️ Counted by EXECUTING the registry on THIS branch. Four lanes are in
  flight; if any other adds an event the merged total is neither 103 nor 104, and the reconciliation
  is to run that file on the merged tree rather than to add the deltas.
- **`METERED_ENDPOINTS` stays at 19**, as the breakdown predicted. `GET /admin/exports/quota` is a
  cheap indexed aggregate over one operator's own jobs; it spends no money and no provider quota, so
  on the file's own stated criterion it does not belong there. Verified, not assumed —
  `rate-limit-policy.test.ts` passes with the literal 19 unchanged.

## Guards verified by breaking the code

**T56.1 — three breaks, each read before the restore, each restored with `git checkout --` from a
committed clean tree and verified with `sha256sum -c`.**

1. **`lt` → `lte` in `purgeWhere`.** Two failures. The boundary case failed on the row sitting
   exactly ON the cutoff, and AC2's per-job predicate check failed naming `login_attempts`. Not one
   of the eleven pre-existing cases could see it — a fixture at the boundary is the only thing that
   distinguishes the two comparisons.
2. **The predicate re-inlined beside the `deleteMany`.** Exactly one failure — the AC5 source read,
   with the message naming the task. **Every behavioural test still passed**, which is the finding
   rather than an aside: a second predicate that happens to agree today is invisible to behaviour,
   and that is precisely the state this task exists to make impossible.
3. **`lt` → `lte` again, after improving the assertion.** The first run of break 1 reported
   `expected 2 to be 1` — true, and it does not say which row moved. The assertion is now over the
   surviving emails, and the same break reports
   `expected [] to deeply equal [ 'at-the-boundary@example.com' ]`. Re-broken and re-read to confirm
   the improvement, not assumed.

**T56.2 — six breaks. Two of them were findings rather than confirmations.**

4. **A second predicate for the dry-run (`lte` instead of calling `purgeWhere`).** Only the
   structural assertion failed. **AC1 — the count-equals-deleted equality this milestone calls
   load-bearing — passed.** No fixture sat on the boundary, so the two predicates selected the same
   rows and the equality was asserting that two implementations agree on an input which cannot tell
   them apart. Fixed by seeding a row on **each job's own cutoff**; re-broken, and AC1 now fails with
   `the dry-run and the purge disagree about "login_attempts": expected [ 'login_attempts', 3 ] to
deeply equal [ 'login_attempts', 4 ]`.
5. **`notCovered` emptied.** Three failures across the integration and endpoint suites, each naming
   the missing gap list.
6. **`select: { id: true }` widened to the whole row.** **All 35 cases stayed green**, including the
   sentinel-bytes assertion — because the mapping takes the id and drops the rest, so the _response_
   is defended twice and no assertion about the response can separate the two defences. The `select`
   defends something narrower and invisible in every response: that the address and user agent are
   never **read** out of a table about to be deleted from, so they cannot reach process memory, a
   query log or an error string. Now asserted on the delegate's call arguments; re-broken, and it
   fails with `expected undefined to deeply equal { id: true }`.
7. **The trigger guard's SQL made to match nothing.** Fails as "it is measuring nothing" rather than
   passing with an empty verdict — the corpus assertion doing the job it exists for.
8. **`refusalKind` collapsed back to a boolean** (after the guard was corrected — see below). Fails
   the classification pin naming three rows.
9. **The trigger bitmask changed from 8 (DELETE) to 4 (INSERT).** Fails as a corpus change, not as a
   verdict change.

**T56.3 — four breaks. One was a finding.**

10. **The extension check moved ahead of the MIME check.** **All 36 cases passed.** The parity table
    cannot catch an ordering change _by construction_: it compares the simulation against the real
    path and both read the same `enforceDescriptor`, so a reorder moves the two together and parity
    holds. What catches it is a row whose own expected key discriminates — and no row violated both
    lists at once. Added one; re-broken, and it now fails with
    `expected 'upload.extension_not_allowed' to be 'upload.type_not_allowed'`.
11. **`CHECKS_NEEDING_BYTES` emptied.** Two failures, including the documented-gap case.
12. **A fourth rule added inline to `enforcePolicy`**, beside the composition. **No parity row
    failed** — which is the divergence the composition guard exists for, and it fails with
    `enforcePolicy refuses a file directly. Move the rule into enforceOuterSize or
enforceDescriptor, or the simulation will not run it.`
13. **A wrong expectation in the parity table itself**, caught not by sabotage but by the row's own
    premise assertion: I wrote that an unsniffable CSV declared `text/csv` would be refused by a
    policy allowing `text/csv`. Both paths accept it. Asserting each row's own expected verdict
    before comparing the two paths is what found it — two implementations that agree can both be
    wrong.

> ⚠️ **§4, and I walked into it.** Breaks 8 and 9 were first attempted against an **uncommitted**
> rewrite: `git checkout --` on a tracked, dirty file destroyed the three-valued guard I had just
> written. Rewritten, **committed**, then re-broken and re-read from a clean tree with `sha256sum -c`
> after each. The sharpening worth keeping: the rule is not "commit before sabotage" so much as
> **the moment you most want to test a fix is the moment you have least committed** — the urge to
> verify arrives immediately after a correction, which is exactly when the correction is uncommitted.

**T56.4 — three breaks, from a clean tree, each restored with `git checkout --` and verified with
`sha256sum -c`.**

14. **`"menuItemIcons"` removed from `ASSET_REFERENCE_RELATIONS`.** Three failures, which is the
    number the DoD asked for: the behavioural case for menu icons, the schema-derivation guard
    naming `['menuItemIcons']` and the file to fix, and an independent reverse count over the other
    side of the relation (6 vs 5). Had only the behavioural one failed, the guard would be deriving
    nothing.
15. **The grace period set to 0 at the cutoff ONLY**, leaving the reported `graceDays` untouched, so
    the break could not be caught by the label. Both grace cases failed **on the asset lists** —
    the guard watches what the report contains, not what it claims about itself. This is the one I
    expected to survive: `MIN_ORPHAN_GRACE_DAYS` clamps the _setting_, so sabotaging the constant
    would have tested the clamp instead of the grace period.
16. **The `entries` half of the content scan dropped.** The content-JSON case failed alone. That
    seventh reference is not a foreign key, so the schema-derived guard is blind to it by
    construction — it is covered behaviourally, and by reading the same rule `countAssetReferences`
    uses as the delete guard.

**T56.5 — four breaks, from a clean tree, each restored with `git checkout --` and verified with
`sha256sum -c`.**

17. **The quota check moved ahead of the `READY` write and made to throw** — the break that turns
    the owner's soft ceiling into a hard one. Nine failures, and the one that names it says
    `expected 'FAILED' to be 'READY'`. Worth stating plainly: the ceiling can go hard by accident
    rather than by decision, because the check runs inside `buildAndStoreTransferFile`'s try/catch,
    where any throw becomes a failed job with the file already written. That is why the call site is
    the LAST statement and why it goes through a wrapper that cannot throw.
18. **The cumulative sum replaced by the largest single export.** Three failures, and exactly the
    asymmetry the DoD predicted: the ten-exports-of-1,100 case failed, and
    "does NOT cross on a single export below the threshold" still **passed**. The two designs agree
    on every case except that one, so a suite without it would have called this green.
19. **The row count removed from the notification TEMPLATE**, with the payload left carrying it.
    **One** failure — the rendered-body assertion, and nothing else. Every assertion made on
    `notify`'s variables still passed, which is the entire argument for rendering: the alert that
    reaches an operator would have said "passed the threshold" and no number, and been muted inside
    a week.
20. **`ownerId` ignored in the controller, so the caller's own figure is returned under the id they
    asked about.** One failure, on `operatorId` — not on the row count. The quiet substitution is
    the failure that matters on this route, because it answers 200 and reads as a working answer;
    an assertion of "a number came back" would have passed it.

**T56.6 — four breaks, from a clean tree, each restored with `git checkout --` and verified with
`sha256sum -c`.** Each of the first three is one of the two capabilities, the oracle, or the audit —
the three things this endpoint is for.

21. **The target-type capability check removed, `history:search` kept.** One failure, and it is the
    has-search-only case answering **200 instead of 403**. Every other case passed, including
    has-both — which is why the matrix has to be run in each direction: a gate requiring EITHER is
    indistinguishable from one requiring BOTH until somebody holds only one.
22. **A 404 for a search whose matches are all invisible.** One failure, on the response
    comparison. The comparison is what caught it: both responses were still "correct" in isolation,
    and only holding them against each other says that a caller can now tell a hidden record from
    no record.
23. **The searched value added to the audit metadata.** One failure, on the stored row rather than
    on the call — `toEqual`, not `toMatchObject`, which is the difference between "these fields are
    there" and "and nothing else is". A `toMatchObject` here would have passed the sabotage.
24. **The unknown-field refusal made distinguishable** (404 instead of the shared 400). One failure,
    on the comparison between the three refusals. Not asked for by the DoD; run because AC8's rule
    is a property of three answers agreeing, and a rule about agreement is only tested by breaking
    the agreement.

**T56.7 — three breaks, from a clean tree, each restored with `git checkout --` and verified with
`sha256sum -c`.**

25. **The assignment check removed, the list filter kept** — which is precisely the precedent's
    implementation. **One** failure, and it is AC3. The other sixteen cases passed, list filtering
    included. That is the whole argument for writing AC3 first: a suite built around "the label is
    hidden" would have called the reverted feature green.
26. **The label count taken from the UNNARROWED predicate**, rows still filtered. One failure,
    naming 2 against 1. A total that does not narrow with its rows tells the excluded operator that
    a label they cannot see exists — the same leak as #531, one axis over.
27. **The export RENDERING dropped, the `SECTION_OF` map entry kept.** One failure, and it is the
    new case. **All 15 of `export-bundle.test.ts` passed** — so the fail-closed registry that made
    me add the map entry does **not** catch a model that is classified, mapped and never rendered:
    the section exists and is simply empty. Worth knowing beyond this milestone.

    (That number said 31 until a pre-push sweep over every count stated in prose. 31 was the
    combined pass count of the two files I had run together — 16 from `label-operators` plus 15 from
    `export-bundle` — attributed to one of them. The finding is unchanged and slightly stronger
    stated correctly: a smaller suite that still catches nothing removes the reading that the guard
    was merely diluted by unrelated cases. But the number was not a number I had measured.)

    **The sweep, so nobody repeats it.** Every `T56.x — N breaks` header was parsed and counted
    against its own numbered items; two disagreed and are corrected above. A third apparent
    mismatch — T56.7 claiming three against eight items — is a **false positive, checked**: items
    25–27 are T56.7's three, 28–30 belong to the does-nothing block and 31–32 to the
    degenerate-directions block, and each of those headers agrees with its own contents. Recorded
    as checked rather than dropped, so the next person running the same check does not
    re-investigate it. The other fourteen figures in this document were re-derived from the run
    logs rather than from memory and hold.

**Three more, answering one question: what would these assertions do against a component that does
NOTHING AT ALL?** M55's finding, relayed by the coordinator — a suite made only of refusals cannot
tell a working check from a missing one, because the safe answer and the broken answer are the same
answer. Most of M56's guards are refusals, so the question is a fair one and it is answered here by
running it rather than by reading the tests.

28. **The export quota made to count nothing** — `exportRowsInPeriod` returning
    `{ rows: 0, definitionKeys: [], jobs: 0 }`. **14 of 29 failed.** The ones that caught it are the
    positive figures: `rows` of exactly `1234` on the endpoint, `"11001"` in the alert payload,
    `5040` in the rendered body and in the audit metadata. A suite that had only asserted "no alert
    fired when below the threshold" would have passed every one of those.
29. **The dry-run made to examine nothing** — `count` forced to 0 and the sample to `[]`. **6 of 37
    failed**, and the discriminating ones are AC1's count-equals-deleted equality (0 against a real
    delete), the sentinel-bytes case (which asserts identifiers are PRESENT), and the `vi.spyOn`
    assertion that the delegate was called at all. **A purge query that finds nothing looks exactly
    like a sweep with nothing to take** — that is this component's whole exposure to M55's finding,
    and the sentinel-bytes case is what separates them by accident: it was written to prove personal
    data stays out of the report, and it happens to assert that identifiers are there.
30. **The trigger classifier made to refuse everything** — `refusalKind` returning
    `"unconditional"` unconditionally. **One failure**, on the corpus pin: `entries` is expected to
    be `none`, so a classifier that sees a refusal everywhere cannot satisfy it. This is why the
    guard pins `[table, kind]` pairs rather than a verdict — a check that examines nothing prints
    the same green as one that examined and found nothing wrong, unless the assertion names what it
    examined.

**And the two remaining ones, run rather than reasoned about — in BOTH degenerate directions.**
Refusing-everything and accepting-everything are different broken implementations, and a suite can
be blind to one while catching the other, so each was run twice.

31. **The upload enforcement accepting everything: 18 of 51 failed. Refusing everything: 20 of 51.**
    The accept direction is the one worth reading. It was caught by the ACCEPT rows — "stores the
    sniffed type, not the declared one", "accepts a PDF-with-payload as a PDF", "still accepts an
    unrecognisable type carrying unrecognisable bytes" — because each asserts what the acceptance
    PRODUCED rather than the bare fact that it accepted. An accept row that only checked
    `accepted === true` would have passed all eighteen.
32. **The capability gates, in four runs, because there are two mechanisms and each has two
    directions.** `hasCapability` granting everything: 2 of 46, and both are the service-level
    assertions (the label gate, and the history search's target-type half). The route hook
    (`requireCapability`, plus the supervision check) granting everything: 2 of 57 — the
    `settings:manage` gate on the dry-run, and the supervision refusal on the quota read. Those are
    disjoint sets, which is the point: the two halves are checked by different tests and neither
    sabotage moved the other's. `hasCapability` refusing everything: **28 of 37**, which is the
    uninteresting direction and is why it is not the one to rely on.

    The reviewable point is not the numbers. "2 of 46" reads as a thin suite, and the instinct is
    to go and strengthen it; the actual answer is that the break never reached the route hook.
    **A measurement you cannot interpret is not yet evidence** — and this instrument was working
    perfectly, which makes it a different failure from a stale database or a truncated search. Those
    give a wrong number. This gave a right number that meant something other than it appeared to.

## Rules added that constrain other lanes

- **T56.2 — no age-purgeable model may sit behind a DELETE-refusing trigger.** In
  `test/integration/retention-registry.test.ts`, derived from `pg_trigger` **joined to `pg_proc`**.
  Adding a `RAISE EXCEPTION` delete trigger to a table, or moving a model to `purgeable` in
  `retention/policy.ts`, must now be consistent with the other. Coordinator told at the time of
  writing; relayed to all four lanes.
  **The `pg_proc` join is the load-bearing part**: `(tgtype & 8) > 0` alone yields five tables, and
  one of them — `entries_drop_user_relations` — fires on delete and _writes_ rather than refusing.
  A bitmask-only guard classifies `entries` as a refuser, and it is the obvious version to write.
- **T56.7 — a label restricted to an operator must be refused at the WRITE, not only hidden from
  the list.** `test/endpoint/admin/label-operators.test.ts`. The precedent this comes from stores the
  same list and enforces nothing; a lane that "simplifies" the assignment path by dropping the check
  reverts the feature to a filtered dropdown, and the list test would still pass.
- **T56.6 — `history:search` is registered and assigned to nobody.** Second entry in
  `UNASSIGNED_BY_DEFAULT`. A lane that "tidies" that list by granting it to `super_admin` would hand
  every seeded administrator a reverse lookup over recorded values, and every test here would still
  pass except the one asserting a super-admin is refused.
- **T56.5 — an export that crosses the quota must still COMPLETE.** Not a registry, but the
  same kind of constraint and the more fragile one, because the failing direction looks like an
  improvement: `test/integration/export-quota.test.ts` asserts the job reaches `READY`, the file is
  written, the token is minted and the operator downloads it, with the threshold already crossed.
  The owner ruled a SOFT ceiling (#379). A lane that "hardens" it fails one test and no other.
- **T56.4 — every relation the schema declares on `Asset` must be considered by the orphan
  report.** In `test/unit/asset-references.test.ts`, derived from `schema.prisma`, with a second
  assertion that every declared relation actually reaches the query — the list being complete and
  the query reading it are two different things. **Constrains any lane adding a relation to
  `Asset`.** Coordinator told.
- **T56.3 — every upload rule must live in a function the simulation also calls.** In
  `test/unit/policy-enforcement.test.ts`: `enforcePolicy` may measure the size and compose the three
  steps, and may not `throw` of its own. A rule added beside the composition would be run by the
  upload and not by the simulation, and no parity row would notice — the two would diverge with every
  case green. Constrains anyone editing `src/services/media/policy-enforcement.ts`.
- **T56.2 — every registered purge job's model must have a single-field `id`.** In
  `test/unit/retention-policy.test.ts`, parsed from `schema.prisma`. The dry-run's sample selects
  `{ id: true }` through a structurally-typed delegate, so nothing else would notice; twelve models
  in this schema have no `id`.
- _(T56.4's schema-derived `Asset`-reference guard still to come.)_

## Two failures the full suite caught, and neither was visible before it

Both were found only by `TEST_WORKERS=5 npx vitest run` on the whole tree: every targeted run green,
all six static gates green, the suite's own summary line saying `6481 passed` — **and the exit code
the only thing that said otherwise.**

Worth stating plainly, because it sharpens the rule it comes from. §6 of the lane contract forbids
piping a gate command, on the grounds that a pipe replaces the command's status with `tail`'s.
**Nothing was piped here.** The misleading part was the summary line itself, printed by vitest, in a
run whose exit code was 1. Anyone who reads a vitest summary instead of `echo "EXIT=$?"` would have
shipped both of the defects below with a clean conscience — so the rule is not really "do not pipe",
it is **read the process's own exit code and believe it over anything the process printed.**

**1. `src/services/export/gate.test.ts` — `quota.ts` reached for `whereForOrg`.** The rule: no file
under `services/export/` may build a narrowing of its own, because an export that narrows a read
itself has stopped honouring whatever the list path does. My read is of the JOB LEDGER rather than of
any exported row, so it is not the defect the rule is aimed at — and the argument for an exemption
was available and wrong. The rule is worth having **because it needs no judgement**, and the file's
own comment records that an earlier false positive nearly taught somebody to work around it.

So the read moved rather than the rule bending, and it moved somewhere it belonged anyway:
`transfer-job.repository.ts`, whose prose already says _"the narrowing is applied HERE, through the
shared `whereForOrg`, so it cannot be forgotten at one of the call sites"_ — beside `listTransferJobs`,
which is the list path this quota measures. The audit dedupe read moved to
`audit-log.repository.ts` for the same reason. `quota.ts` now names no narrowing helper at all.

**2. The conformance ratchet — two new unbounded request inputs.** `POST /admin/history/search`'s
`page` (`minimum: 1`, no maximum) and `POST /admin/upload-policies/{id}/simulate`'s `sizeBytes`.
Both bounded rather than baselined. The second is worth a line, because I had written a comment
arguing it should be unbounded and the comment was half wrong: the simulation must be able to answer
"too large" for any file that could exist, and `Number.MAX_SAFE_INTEGER` is orders of magnitude above
that while still being a bound — a value beyond it is not a size, it is a number that loses precision
on the way in.

## ⚠️ This MR is `breaking-change`, and the reason is not an endpoint

Measured with `npm run spec:diff -- --base <merge-base>`, not assumed. **Three breaking changes**,
and all three are the same one fact:

```
POST  /admin/auth/login  — 200 response `admin.capabilities[]` may now be `history:search`
GET   /admin/auth/me     — 200 response `admin.capabilities[]` may now be `history:search`
PATCH /admin/auth/me     — 200 response `admin.capabilities[]` may now be `history:search`
```

Adding `history:search` to `CAPABILITIES` widens a **response** enum, and `oasdiff` classifies that
as breaking for the right reason: a client with an exhaustive `switch` over the capability list can
now be handed a value it has no branch for. The two `request`-side appearances
(`POST /admin/roles`, `PUT /admin/roles/{id}/capabilities`) are additive and are not the problem —
a request enum gaining a value only widens what a caller may send.

Worth stating because it is counter-intuitive: **none of M56's six new endpoints is breaking.** All
six are `api-path-added`, which is purely additive. The breakage comes from a one-line addition to a
registry, reaching three authentication endpoints this milestone never touched. That is the shape
worth remembering — a capability is a value in a published enum, so registering one is an API change
whether or not any route is added.

The change is intended and the label is on the MR. `history:search` is `UNASSIGNED_BY_DEFAULT`, so
no existing account's capability list changes on upgrade; the enum's DOMAIN widens, not any
response's current contents.

## `main` merged in — M68 (!120) landed first

Merged, not rebased: the merge order downstream is planned against this head, and a rebase rewrites
the SHAs it is planned against. **Four conflicts, all four in generated or generator-owned files, and
none in a source file** — nothing M56 wrote collides with anything M68 wrote.

- `docs/endpoints/INVENTORY.md`, `docs/endpoints/RATE-LIMITS.md`, `docs/endpoints/endpoints.graph.mmd`
  — took one side, then re-ran the generators. Taking a side and stopping is the failure `0f668e7e`
  already records: the inventory becomes one lane's copy, and `conventions.test.ts` then names the
  OTHER lane's endpoints as orphaned, under a message that reads as an accusation against that branch.
- `docs/milestones/M30-endpoint-qa-performance.md` — **also generated**, and this is worth stating
  because the resolution I was handed was "take both sides". Both conflict hunks are inside
  `<!-- BEGIN GENERATED BUNDLES -->`, and neither is an appended row: they are the two COUNT lines,
  `102 bundles · 647 endpoints` against `103 bundles · 642 endpoints`. **Taking both sides of a count
  yields two contradicting counts**, which is not a resolution — it is the same shape as the rule this
  branch already added, that "take both" fails when the two sides share a token. `gen:bundles`
  resolved it outright.

**The numbers were derived twice, independently, and agreed.** By arithmetic from the merge base:
640 + 7 (M56) + 2 (M68) = 649 endpoints, 102 + 1 = 103 bundles. By execution: `gen:inventory` wrote
`649 endpoints` and `gen:bundles` wrote `103 bundles covering 649 endpoints`. The phase and lane
tables cross-foot to the same totals. Both lanes' hand-authored content survived — M68's `T30.150`
and all six of M56's `extraAcs` blocks are present, checked by grep rather than assumed.

**The pinned notification count reconciled the way this report said it must.** `registry.test.ts`
holds 104; M68 did not add an event, so `main` still reads 103 and only one side moved the literal.
Confirmed by EXECUTING the registry on the merged tree — `notificationEvents.length === 104` — not by
trusting a clean auto-merge.

**Migration order is safe.** M56's `20260903300000_m56_label_operators` sorts BEFORE M68's three
`20260903400000+` migrations, so a fresh deploy replays them in the same order this tree did.

## `main` merged a second time — M53 (suite economics) landed too

No conflicts. M53 touches `test/helpers/db.ts`, `db-reset-plan.ts`, `.gitlab-ci.yml`, `package.json`,
`build-index.mjs` and the issue index — none of which M56 writes.

**The suite was re-run rather than carried forward, and the reason is the distinction this round keeps
turning on.** M53 changed `test/helpers/db.ts`, the per-test reset every integration test passes
through. That is a change to the INSTRUMENT, not to the code under test — so the green from the first
merge was measured on a tree this one is not, and reusing it would have been a result claimed for a
tree it was never taken on.

**It also brings a tenth gate command,** `gen:index:check` (`package.json:39,43`,
`.gitlab-ci.yml:221`). It does not exist on `634fd35b`, which is what the FIRST merge brought in — so
this branch went from a nine-command gate to a ten-command gate between two merges an hour apart,
without either merge conflicting. A gate list is a moving target while lanes are in flight, and the
only reliable way to read it is `.gitlab-ci.yml` on current `main` rather than any written-down copy.

## The gate, on the final tree (`7b539b51`)

`typecheck 0` · `lint 0` · `format:check 0` · `build 0` · `gen:inventory:check 0` ·
`gen:bundles:check 0` · `gen:collection:check 0` · `gen:index:check 0` · suite `EXIT=0`,
660 files, 6553 passed, 1 skipped, **zero `Unhandled`** in the log.

`spec:diff` against `41c5005d`: **1** without the flag, **0** with `--allow-breaking`. Run both ways
deliberately — "it would have passed anyway" is not a measurement, and running it only with the flag
cannot tell a label doing work from a label decorating a merge request. The three breaks and six
additive paths are **identical across both merges**, so neither M68 nor M53 widened this surface.

⚠️ **One number this branch cannot supply.** The suite ran 2289s on the first merge and 779s on the
second. Both the machine load and the reset implementation changed between them, so this is NOT
evidence for M53's `204 ms → 7 ms` — two variables moved and the run was never the instrument for
that number.

## A seventh gate the documented list was missing — `gen:collection:check`

**`.gitlab-ci.yml:220` runs `npm run gen:collection:check`, and the documented green gate does not.**
I was stale on it: 8 route files changed, 0 `.bru` files, and the check named 77+ stale entries.
Regenerated with `npm run gen:collection` — 733 files, 649 requests — **after** `gen:inventory`,
because the collection is derived from the `openapi.json` that `gen:inventory` writes, so the order
is `gen:inventory && gen:bundles && gen:collection`. The six deletions under `collection/` are
RENUMBERINGS, not losses: entries are numbered by position within their folder, so inserting one
shifts every entry after it.

This is the round's shape one layer out. `0f668e7e` records a generator that was not run; this is a
generator whose CHECK was never in the gate, so the gate returned green without examining the thing —
**passing for the wrong reason**, and discoverable only by failing in CI. M57 found it that way.
Verified by re-running all three `:check` variants after regenerating rather than assuming the
generators worked: `INVENTORY=0 BUNDLES=0 COLLECTION=0`.

Reading `.gitlab-ci.yml` directly rather than taking the list secondhand also settles a second claim:
there is **no `gen:index:check`** script in `package.json` and no such command in CI on this tree.
The four `:check` scripts that exist are `format`, `gen:inventory`, `gen:bundles`, `gen:collection`.

## Merge-time notes

M56 merges cleanly against `main` on its own; everything below is lane-versus-lane and appears only
if another lane lands first. Established by `git merge-tree` over every pair of the five branches
(non-destructive, no refs), not by prediction.

- **`src/services/notifications/events/registry.test.ts` — with M55.** Both lanes add an event and
  both raise the literal. **Do not take either number and do not add the deltas.** Re-derive it by
  EXECUTING the registry on the merged tree. If both lanes land, the answer is 106 and neither
  branch's literal is right — which is the mistake that comment block already records three lanes
  making.
- **`src/models/export/export.schemas.ts` — with M57. ⚠️ "Take both" is the right intent and a
  literal marker-strip produces a BROKEN FILE.** Established by rehearsing the merge, not by
  reading the diff. The two sides share the opening `/**` that git absorbed into the conflict, so
  keeping both halves leaves M57's comment body outside any comment. Re-insert `/**` at the divider;
  `tsc` catches it if you do not. The same shape bites `bundle-map.ts`, where both sides share the
  trailing `],` `},` `];` and a strip nests one bundle object inside the other's `extraAcs` array.
  The general form: **"take both" is not a resolution when the two sides share a token.**

  The thing to protect here is M57's widened `formats` response enum — four values where `main` has
  two. Losing it in a merge would silently un-break a change whose MR is labelled `breaking-change`.

- **`test/endpoint/_meta/list-pagination-contract.test.ts` — with M55.** An appended `EXEMPT` entry
  each. Take both; they are unrelated exemptions with their own reasons.
- **The generated artefacts conflict in every pair and are not worth reading.**
  `docs/endpoints/INVENTORY.md`, `RATE-LIMITS.md` and `endpoints.graph.mmd` say "do not hand-edit"
  in their own headers: take either side and run `npm run gen:inventory && npm run gen:bundles`.
  `docs/milestones/M30-endpoint-qa-performance.md` is hand-written but the conflict is lanes
  appending different bundle rows — take both sides.

  ⚠️ **The regenerate is part of the resolution, not tidying afterwards, and skipping it accuses
  this branch by name.** Taking one side leaves the inventory as some other lane's copy, which does
  not contain M56's endpoints — and `conventions.test.ts` then fails with all five of them listed
  under _"a renamed or removed endpoint must not leave a stale test behind"_. That reads as **M56
  shipped five stale tests** and sends the reader into this branch to find something that is not
  here. Observed on a rehearsed four-lane merge; the regenerate took it to 7 of 7 green with no
  source change. The guard's message is accurate about what it saw and describes the failure its
  author imagined — a lane deleting an endpoint and forgetting its test — so when it fires during a
  merge, ask whether the MERGE could have produced that state before believing a branch did.

- **`prisma/migrations/20260903300000_m56_label_operators` is the only migration in this branch**,
  and it creates a table no other lane touches. It has no ordering relationship with anything.
- **Not mine to fix, and deliberately left alone:** `test/unit/endpoint-bundles.test.ts` still lists
  `T30.145`–`T30.149` as "M56's block, in flight". It is not in flight — it landed having spent none
  of the five, so the tail wants retiring to the permanently-skipped list. A lane cannot retire its
  own reservation without three lanes editing the same region and colliding there instead, so this
  is one sweep at merge time rather than five branch edits. The coordinator has written and verified
  it (19 of 19) against the merged tree.
- **The merged bundle arithmetic, counted on a rehearsed merge rather than predicted:** `102 → 107`,
  the five new ids being `140` (M55), `150` (M68) and `155`–`157` (M57). **None of them is M56's** —
  which is what this branch's own measurement said, now confirmed against a merged tree rather than
  a branch.

## Acceptance criteria not met

- **T56.6 AC1 contradicted T56.6 AC7 — resolved by the owner in favour of AC7; the DOCUMENT was
  corrected, not the code.** AC1's worked example searched `User.email` by value, but `email`'s
  sensitivity in `history/registry.ts` is `changed` — its values were never recorded — and AC7 says
  in as many words that such a field cannot be searched by value. Both could not hold.

  The reason AC7 wins is stronger than "AC7 is the security rule", and the registry states it
  itself: an erasure replaces `email` with a tombstone, so **a `values` sensitivity on a scrubbed
  column is the copy an erasure cannot reach.** `personal-data.ts` names the scrubbed columns and
  `history-registry.test.ts` cross-references them, so widening `email` fails a test rather than a
  review. And `User`'s three `values` fields — `locale`, `status`, `role` — are exactly the three an
  erasure does **not** scrub: "who suspended this account" is answerable precisely because the
  answer identifies nobody.

  So AC1's worked example now reads `User.status` **with that reasoning attached**, which is the
  part that matters: left alone, a specification contradicting its own security criterion is a
  patient instruction to break it — the next reader concludes the implementation was incomplete and
  sets `email: "values"` to satisfy it, breaking erasure without ever learning that was the trade.
  If email must one day be searchable, the route is a searchable **hash** of the old value that an
  erasure can clear — a new task, recorded as one, not a one-line registry change.

- **T56.2 AC11 (i18n) is met but narrower than written.** The `notCovered` prose and the no-job reason
  resolve in the negotiated locale, asserted on the response bytes against a Persian request. Model
  names (`LoginAttempt`) and job keys (`login_attempts`) are **not** localised and are not intended
  to be — they are identifiers an operator matches against `policy.ts`, not sentences.
