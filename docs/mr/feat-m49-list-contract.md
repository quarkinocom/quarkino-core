# M49 — List Contract Completeness & API Governance

Running report. Updated per task, in the same commit as the work.

**Branch** `mhr/r5-shared-lane-contract-b58f76` · **worktree** `qc-r5a` (databases `qc_r5a` /
`qc_r5a_test`, Redis `:6392`, isolation self-test passing) · **breakdown**
[`docs/milestones/M49-list-contract-completeness.md`](../milestones/M49-list-contract-completeness.md)

Closes #558
Closes #560
Closes #561
Closes #21
Closes #25
Closes #26
Closes #683
Closes #679
Closes #675

## In one paragraph

Six issues about the API's contract and its governance, and a security fix found while building them.
The largest piece puts all 640 endpoints into one of five rate-limit tiers — and the finding that
justifies the whole task is this: **for several commits the tiering was completely inert, and nothing
said so.** The hook was registered after `@fastify/rate-limit`, so the library read the route's config
before it was written; there was no error and no failing test, and every endpoint simply kept the
global default with the wrong counting key. A security control that is inert and reports nothing is
exactly what #26 exists to find, and it was found by the tool built to find it — the per-tier
behavioural test, on the metered tier refusing at the ceiling instead of at 30. It was invisible to
the structural gate, which saw a perfect document.

Two more of the same shape are recorded below: a sabotage that passed because the assertion compared a
declaration against itself, and a `git checkout --` restore that destroyed the uncommitted fix it was
verifying. All three were found by something disagreeing with a declaration, not by a test going red.

## Status

| task                           | issue   | state        |
| ------------------------------ | ------- | ------------ |
| T49.1 id-set dimension         | #558    | ✅ committed |
| T49.2 schema-derived meta-test | #558    | ✅ committed |
| T49.3 ownership dimensions     | #560    | ✅ committed |
| T49.4 supervisory capability   | #560    | ✅ committed |
| T49.5 ownership adoption       | #560    | ✅ committed |
| T49.6 OpenAPI artefact         | #21 #25 | ✅ committed |
| T49.7 breaking-change gate     | #21     | ✅ committed |
| #683 indistinguishable 429s    | #683    | ✅ committed |
| T49.8 rate-limit tiers         | #26     | ✅ committed |
| T49.9 dispositions + D49.6     | #26     | ✅ committed |
| T49.10 API collection          | #25     | ✅ committed |
| T49.11 sparse-fieldsets spike  | #561    | ✅ committed |
| T49.12 rebase + re-tier + MR   | —       | ✅ committed |

## Coordinator decisions received

- Bundle blocks: **M49 takes none** (it adds no endpoints); M50 → `T30.130`–`134`, M51 → `135`–`139`.
  Fixed on `main` in `06f03ae3`; the stale `126`–`129` reservation was retired there too, so this
  lane touches neither list.
- Worktree `qc-r5a`, Redis `6392`, provisioned in place; `scripts/worktree/new.sh` deliberately not run.
- **D49.3 approved with a condition**: every breaking-change class in #21 AC2 gets its own test of
  the comparator itself — fixture pair in, verdict out.
- **D49.1 approved**: `ids`/`notIds` on all contracts by default. Land the large spec diff **before**
  T49.7's gate exists, and say here that the gate has never seen it.
- **D49.4 approved** and relayed to M50/M51 as one question per endpoint: _does this endpoint spend
  money or a provider quota?_
- T49.8: if it reddens the suite for unrelated reasons, stop and report rather than chase.

## Commits

### T49.1 — the id-set dimension (#558)

`ids` and `notIds` in `src/utils/list-query.ts`, on for every contract with a declared
`idSet: false` opt-out, keyed on the contract's `tiebreaker` so a natural primary key works.

- **Cap** `ID_SET_MAX = PAGE_SIZE_MAX` (100). A set bigger than one page has to be paged anyway, so
  a second, larger bound would only describe a request whose response cannot exist. Over the cap is
  a 400 naming the limit; an empty set is a 400 too.
- **Duplicates are removed before the cap**, so pasting one list twice is not charged twice. The
  denial-of-service bound is `ID_SET_MAX_CHARS` (`maxLength` on the raw string), which ajv applies
  before any of the parsing runs.
- **Registries touched:** `src/i18n/messages/en/common.ts` and `fa/common.ts` — two keys,
  `list.id_set_empty` and `list.id_set_too_large`. No pinned count changed.
- **Prose fixed (F-2, half):** `list-query.ts` no longer claims "nine models have no `id`" — the
  answer has been twelve for two milestones. It now carries no count at all; T49.2 adds the derived
  assertion.

**A defect found and fixed on the way — `entry.repository.ts`'s FTS branch.**
`searchEntries` translated the contract's `where` with a ternary that assumed every key was a date
range: `column === "publishedAt" ? "published_at" : "created_at"`. Two consequences, one
pre-existing and one that this change would have created:

1. **Pre-existing:** `entryListContract` declares `dateRanges: ["createdAt", "publishedAt",
"updatedAt"]`, so `GET /admin/entries?q=…&updatedFrom=…` bounded **`created_at`** and returned a
   plausible wrong answer. On `main` today.
2. **New:** an id set would have been dropped in silence on the `?q=` branch — the list advertising
   a filter the runtime ignores, which is the failure the contract exists to prevent.

Replaced with a declared `SEARCHABLE_COLUMNS` map and a `contractClauses()` that **throws** on a key
it cannot translate, so the next dimension that reaches this branch is a loud error rather than a
wider result set. Issue **#675** opened for (1), filed `status::done` — a defect that shipped and was fixed inside
another milestone's merge request should still be findable by its symptom.

**Guards verified by breaking them:** see the sabotage log at the end of this file.

### T49.2 — the schema-derived meta-test (#558)

`test/endpoint/_meta/list-contract-columns.test.ts` gains three assertions and loses a claim.

- **Every tiebreaker is unique on its model.** The parser reads `@id`, `@unique` and single-column
  `@@unique`/`@@id`, and deliberately does **not** treat a composite `@@unique([a, b])` as making
  either column unique on its own. The property mattered before #558 — a non-unique tiebreaker makes
  a page boundary nondeterministic — but only showed up on real data; now it would also make `?ids=`
  return rows the caller did not name.
- **Every contract on a model with no `id` names its natural key**, with the set of such models
  **derived from the schema**. That completes F-2: neither `list-query.ts` nor this file carries the
  count any more. The failure message prints the derived list, currently twelve.
- **`IDSET_EXEMPT`** — an `idSet: false` opt-out must carry a written reason, and an entry naming a
  contract that no longer opts out fails rather than lingering. The map is empty today; the
  staleness half is what stops it becoming a list of excuses.
- The contract matcher's floor rises **20 → 45** against a real 53. A floor, not a pinned count:
  contracts are only ever added, so no other lane can collide with it.

### T49.3 — the ownership dimensions (#560, the mechanism)

`ownership: { createdBy?, ownerId? }` on the contract definition; `createdBy` / `ownerId` in
`queryProperties`; one more predicate each in the same `where` — moved under `AND` in T49.5, for the reason recorded there.

- **Two keys, not one.** On `Order` they are two different people — `createdByAdminId` is the
  operator who keyed the order in at the desk, `userId` is the customer it belongs to. Collapsing
  them would answer the supervisory question with the customer's rows and look right doing it.
- **Declared per contract**, so a model with no meaningful creator advertises no `createdBy` and a
  caller sending one meets #530's strict validation rather than a runtime that ignores it.
- 🔒 **The resolver cannot reach a scope.** `resolve` takes one argument — the querystring — so
  there is no actor and no organisation in this file. That is deliberate: an authorisation decision
  taken here would sit somewhere no test of authorisation looks. Who may name somebody other than
  themselves is the route gate's question (T49.4/T49.5).
- Both parameters carry `maxLength: ACTOR_ID_MAX_CHARS` (64; a cuid is 25), so no new unbounded
  input enters the #532 ratchet.
- **Registries touched:** `en`/`fa` common catalogue — one key, `list.invalid_actor_id`. No pinned
  count changed.

### T49.4 — the supervisory capability, registered and unassigned (#560)

`supervision:read` in `CAPABILITIES`, expanding to the permission `supervision.list`.

- **A third axis, `UNASSIGNED_BY_DEFAULT`**, beside `DEVELOPER_CAPABILITIES` and deliberately not
  merged with it. The developer set is a **ceiling** — a super-admin holding one would be an
  escalation. This one is a **default** — any role may be given it, and none is until somebody
  decides to. Merging them would be wrong both ways: a developer-only capability that became
  grantable is a hole, an unassigned one that became ungrantable is a gate nobody can pass.
- Subtracted from **every** derived role including developer. "Held by no role by default" means
  every role, or the power arrives with the install after all.
- **A resource of its own**, `supervision`, with the single action `list`. Not a verb on `users`,
  `orders` or `audit`: the question cuts across resources — one right filters orders, entries, cases
  and submissions by operator — so attaching it to one would scatter four permissions or hand the
  power to whoever administers that surface. One action and not three read verbs, because the routes
  check exactly one and a permission nothing checks is a gate that only looks like a control.
- **Proved by BUILDING an operator who holds it**, not by asserting a string is in a catalog:
  `test/integration/supervision-capability.test.ts` mints a role, assigns it, resolves permissions
  against the real database and checks the gate's own predicate. `asAdminWithCapability` in
  `test/helpers/actors.ts` exists for this — `asAdmin` resolves to the lowest **system** role
  granting a capability, and no system role grants this one.
- **#551 pinned** rather than trusted from its own comment: `permissionGranted` and `scopeFor` agree
  about `:own`, `:all` and `:all_orgs` on this permission.
- **Boundary found and documented:** `parseGrant` takes exactly one suffix, so `…:own:all_orgs`
  grants **nothing** — deny-by-default, correct and silent. Asserted and written into
  `docs/authorization.md` so the next person meets it as a documented boundary rather than as a role
  that mysteriously does nothing. A supervisory grant scoped to one organisation does not need a
  second suffix: `whereForOrg` already narrows every read.

**⚠️ NO MIGRATION, and that is the point rather than a shortcut.** No role holds the capability, so
there is no `role_capabilities` row for a migration to write. `system-roles.test.ts` asserts that no
migration grants it — "we did not need a migration" is exactly the claim that quietly stops being
true. This also means M50's #552 guard (a grant migration must JOIN against `roles`, never
`INSERT … VALUES` a literal `role_id`) has nothing of mine to catch.

**Pinned counts: NONE changed.** `developer` stays 28 and `super_admin` stays 26 in
`system-roles.test.ts`, because `CAPABILITIES` grew to 29 and the new one is subtracted from both.
The migration snapshot's `developer.size === superAdmin.size + 2` still holds.

**One existing test updated, and why it is not "changing another milestone's behaviour":**
`test/unit/developer-capabilities.test.ts` asserted _developer holds every capability_ and
_super-admin holds every capability except the developer-only ones_. Both were universal quantifiers
over `CAPABILITIES` that were true until a third axis existed. The behaviour under test — M26's tier
ceiling — is unchanged and still asserted; the quantifier now ranges over the capabilities that are
granted by default, and the file gained an assertion that the two exclusion sets are **disjoint**,
which is what makes subtracting them separately meaningful.

### T49.5 — ownership adoption on the four surfaces (#560)

The product half of #560. The four contracts declare their ownership columns, the four
routes gate the "name somebody else" case, and `Case` adopts the list contract on the way past
(its admin list had a hand-rolled page clamp, one of the #531 stragglers).

**`Order` is the fixture that justifies two parameters rather than one.** `createdByAdminId` is the
operator who keyed the order in at the desk; `userId` is the customer it belongs to. "Everything
this operator did last week" and "everything this customer bought" are different questions asked by
different people, and a single `ownerId` would have answered neither honestly. The other three
models declare one each.

**The gate is a `preHandler`, not an `onRequest` hook.** At `onRequest` the querystring has not been
validated yet, so `?createdBy[]=x` arrives as an array, slips past a check looking for a string, and
is coerced by ajv afterwards — the gate would have been bypassable by a bracket. Filtering by your
own id passes without the capability, because the power being granted is naming _another_ person,
not using the parameter.

**The ownership predicate is emitted under `AND`, and that is AC4's correctness rather than a
style.** The first version wrote a top-level key, which read as right and was not. Every consumer
spreads the contract's `where` into a bigger object beside its own access rule, and `whereForScope`
narrows an `:own` grant by writing **exactly these columns** — `{ authorId: actorId }` on entries,
the same key the entry contract's `createdBy` resolves to. Two spreads writing one key is not a
conjunction: the later one wins, silently, and which one that is depended on the order of two lines
in `entry.repository.ts` — a file that knows nothing about #560. AC4 was passing on that ordering.
Under `AND` the two cannot collide, so the filter narrows a scope by construction. The raw-SQL
branch flattens the clause; the unit guard asserts the ownership column is **absent** from the top
level, because asserting the `AND` shape only says what it is today.

**AC4 is proved at the service, and that limitation is stated rather than hidden.** `expandAlias`
never emits a `:own` suffix, so no `role_capabilities` row can express an `:own` grant until T33.2c
lands — the scope-limited caller #560's DoD asks for cannot be built through the live route today.
The test constructs one by passing an explicit `content.*.list:own` grant to `scopedQuery` and
driving the real service, repository and database beneath it; only the route hook is bypassed. The
premise is asserted first (`unfiltered.total === 0`), so the test cannot pass by the caller having
been able to see the rows all along.

**AC5 and AC7 run against `/admin/orders`, not `/admin/entries`** — because that is where the
property exists. See F-5.

Ten integration tests in `test/integration/ownership-filter.test.ts`. AC5 asserts the oracle by
**comparing two whole responses**, which is the only form that tests one: asserting each is empty
passes even when the two differ in a `total` or a header, and a difference is all an attacker needs.

**Registries touched:** none new. All four models — `Entry`, `Order`, `FormSubmission`, `Case` —
already carry a factory in `test/integration/organization-leakage-matrix.test.ts` (verified, 35
tests green), so the shared contract's standing checklist is satisfied with no addition. No pinned
count changed.

**Docs:** `docs/list-contract.md` is new — the reference for the whole list vocabulary, since #558
and #560 both added to it and there was nowhere that described it. `docs/authorization.md` links to
it from the supervision section, with the sentence that is easy to get backwards: the capability
decides who may _name_ another person and never widens whose rows they see.

### T49.6 — the OpenAPI document as a committed artefact (#21, #25)

`docs/endpoints/openapi.json` is now a **fourth** rendered artefact of `gen:inventory`, covered by
the same `--check`. Both #21 and #25 need a spec _file_ and there was none: `app.swagger()` is built
at boot and discarded, so nothing could diff this branch's contract against `main`'s or generate a
collection from it.

**Keys are sorted recursively; arrays are not.** `JSON.stringify` preserves insertion order, and
insertion order here is whatever order Fastify happened to register routes and resolve `$ref`s — so
an unsorted document would differ between two boots of the same tree, and T49.7's gate would report
a breaking change on every merge request until somebody stopped believing it. Arrays keep their
order because a sorted `required` list or a reordered `enum` is a _different_ document, and for
`parameters` a different one to a reader too. Sorting keys is tidying; sorting arrays would be
lying.

**🔒 The `servers` block is replaced, not patched.** `swagger.plugin.ts` puts
`fastify.config.PUBLIC_APP_URL` in the first entry — a developer's `.env` on one machine, a CI
placeholder on another — so committing it verbatim would produce a diff that depends on whose
machine ran the generator. The whole array is replaced with one templated entry
(`{baseUrl}` + a `variables` default), so a server added later cannot reintroduce an
environment-specific value unnoticed. Audited the rendered file: the only absolute URLs in 3.7 MB
are the template's own default and `info.contact.url`.

**`.prettierignore` gained the file, and that is load-bearing rather than cosmetic.** Prettier
claims `.json` and disagrees with the generator's serialisation, so without the entry
`format:check` fails on a file nobody may hand-edit — and worse, anyone running `npm run format`
rewrites it and then `gen:inventory:check` fails. Two gates each demanding the other's output be
wrong. The three existing generated artefacts are ignored for exactly this reason and the block
already carried the comment explaining it.

**Size:** 3.7 MB, as the breakdown predicted and accepted. It is the price of #21 and #25 being
possible at all.

**⚠️ On rebase this file conflicts and must be REGENERATED, never hand-merged** — the same rule the
inventory and the bundle map already carry. M42's routes landed on `main` after this was generated,
so a regeneration is due at T49.12 regardless of whether git reports a conflict.

### T49.7 — the OpenAPI breaking-change gate (#21)

> 🔴 **A rule that constrains every branch in flight.** Announced to the coordinator on commit.

`scripts/spec-diff/` plus a shard-1 CI step comparing `docs/endpoints/openapi.json` at the **merge
base** against the branch. 29 unit tests, one per taxonomy rule.

**Written here, not vendored (D49.3), and the condition that makes that cheap is measurable:** the
document has exactly **one** `$ref` in 3.7 MB. No `$ref` soup, no vendor extensions we did not
write. So the taxonomy is borrowed — oasdiff's rule identifiers verbatim, cited, so a verdict can be
looked up and so replacing the engine later is not a change of vocabulary.

**⚠️ Two of this milestone's own acceptance criteria were inverted, and the code follows the correct
taxonomy.** AC2 listed "a narrowed response enum" as breaking and AC8 had the added-value directions
the wrong way round. The four cases:

| transition                  | actually |
| --------------------------- | -------- |
| response enum gains a value | breaking |
| response enum loses a value | fine     |
| request enum loses a value  | breaking |
| request enum gains a value  | fine     |

A response enum says what you may **receive** — adding a value breaks a client switching
exhaustively over it. A request enum says what you may **send** — removing one breaks a client that
sends it. oasdiff classifies exactly this way. Implementing the ACs literally would have produced a
gate that fails on safe changes and passes on breaking ones, which is the "cries wolf" failure the
task's own risk note says gets a gate switched off. **All four transitions are reported either way**
— two fail, two print as informational — so nothing is invisible in whichever direction it is ruled.
The coordinator has since amended #21 to match, and recorded that the criteria were theirs.

**Legibility turned out to be a real requirement, not a nicety.** The AC7 sabotage — renaming
`entries` to `items` on the real entry list, through the real generator — first reported **45
breaking lines**: one change and forty-four of its own descendants. AC7 asks for a message legible
without opening the diff, and forty-five lines _is_ a diff. Only the outermost removed field is now
reported, which took it to one line. Collapsing is by **ancestry**, not by count — two sibling
removals are still two findings, and `entryCount` is not beneath `entry`; both are tested, because
the obvious failure mode of that fix is swallowing unrelated changes that happen to arrive together.

**🔒 The green that means "not measured" says so, and that is a design decision, not a stray
`console.error`.** When the merge base carries no spec — the first merge request after T49.6 landed,
or a shallow clone that does not contain the base — there is nothing to compare, and the gate **exits
0 while printing `Nothing to compare against — passing. This is not a contract check result.`**

Both halves were chosen. **Passing** is right because failing would punish a CI configuration problem
as though it were an API change nobody made, and a gate that fails for reasons unrelated to its
subject is a gate somebody switches off — after which it protects nothing. **The message** is right
because a bare exit 0 is indistinguishable from _measured, and fine_: this milestone's recurring
defect, a green that means "not measured", arriving inside the tool built to detect it.

The message is the half most likely to be deleted by somebody tidying a no-op path, so it is no longer
prose. `test/unit/spec-diff.test.ts` runs the runner against a base with no spec and asserts the exit
code **and** the message together, because either one alone is the bug. Sabotage S17a deletes the
message while keeping the exit 0, and the test fails.

**This matters for this very merge request.** `docs/endpoints/openapi.json` does not exist on `main` —
this branch introduces it — so on this MR the gate has no base and reports exactly that. It is not
evidence that this branch breaks nothing; the first merge request with a real base is the one after
this one merges. Two consequences worth recording rather than discovering later:

- The CI job itself is also introduced here, so it has never run on `main`.
- **M50's removal of `events` from four customer-facing responses was never seen by this gate and
  never will be** — it merged before the gate shipped, so it is already in the base every future
  comparison starts from. Not a defect; a gate cannot catch what preceded it. Noted on !115 for the
  release notes rather than left to be assumed covered.

**Conservative by construction.** A difference no rule classifies is printed as `unclassified` and
does **not** fail. `request-property-removed` is likewise informational — arguable, since these
schemas set `additionalProperties: false` so a client still sending a withdrawn property gets a 400,
and the reasoning is written at the call site so promoting it later is a one-word change.

**AC4 has a structural guard, not a promise.** A test asserts `run.ts` imports nothing from `src/` —
"it is fast" decays the first time somebody needs one helper from the application, and the moment it
does, the step boots the app and needs a database.

**CI:** shard 1, gated on `$CI_MERGE_REQUEST_DIFF_BASE_SHA` so it only runs where the question means
anything, with a `--depth=1` fetch because merge-request pipelines clone shallow and the merge base
may not be present. A base with no spec, or an unfetchable one, **passes and says it is not a result**
— that is a CI configuration problem, not somebody's API change.

**The `breaking-change` label already existed** ("Changes a public contract or behaviour"); its
description now also names the escape hatch and points at `docs/api-versioning.md`, which is new and
written for the contributor who just had a pipeline go red.

### F-5 — `GET /admin/entries` serves and counts other organisations' entries (#679)

Found while writing AC5, and it is not caused by this milestone. An admin whose only membership is
in organisation _alpha_, acting as _alpha_, is served an entry belonging to _beta_ — and `total`
counts it. The same actor against `/admin/orders` correctly gets `total: 0`, so this is the entry
list specifically, not a gap in the organisation machinery.

`getEntries` calls `scopedQuery` with **five** arguments. The omitted sixth is not a default: in
`scope.ts` an absent `organizationId` declares that the caller reads _every_ organisation, so
`scope.where` carries the record-level narrowing and no organisation narrowing at all.
`postEntryDuplicate`, twenty lines down the same file, passes `admin.organization.id`.

The expensive half is that `organization-scope-reads.test.ts` **exempts** `listEntries` with the
reason "the admin route narrows through those" — which is false, and reads as a considered decision,
so the next person takes the narrowing as done and does not check.

Filed as #679 with the reproduction, and **not fixed here**: `listEntries` serves the public
storefront read as well as the admin list, so narrowing it changes a shared read contract rather
than one route — the wrong change to land unreviewed inside a milestone about list parameters. A
`describe.skip` in `ownership-filter.test.ts` asserts the correct behaviour and links the issue, so
the fix is one word away from being verified. **The coordinator should see this one.**

### Review feedback from the coordinator, applied

- **The narrowed quantifiers in `developer-capabilities.test.ts` now carry their reasoning in the
  file**, not only here. A future reader meeting a narrowed universal quantifier will assume it was
  weakened to accommodate a change; the answer — that "developer holds every capability" was true
  only because every capability was held by somebody, which was a coincidence of there being one
  exclusion axis rather than a property of the design — sits next to the code. The **disjointness
  check is named as the load-bearing part**: subtracting two sets separately means nothing unless
  they cannot overlap.
- **`capabilities.ts` warns against the merge** the two look-alike sets invite, and points at the
  disjointness assertion.
- **#675 gained the general test**, not only the fix. `test/integration/list-id-set.test.ts` now
  asserts the FTS branch and the plain branch return the same rows **and the same total** for
  **every dimension the contract declares** — with the dimension list read from
  `entryListContract.queryProperties` rather than written out, because a hand-written list needs
  somebody to remember to extend it, which is the habit that produced the defect. A declared
  dimension with no test value **fails** rather than being skipped.
- **The fix throws rather than falling back, deliberately**, and there is now a test saying so, so
  nobody softens it into a warning later. A predicate the raw branch cannot translate is an error:
  an operator who sees a failure investigates, and an operator who receives extra rows does not.

**Pinned counts — a change I made and then WITHDREW.**
`test/unit/system-roles.test.ts` pins `developer` at 28 and `super_admin` at 26. Both roles are built
by subtraction from `CAPABILITIES`, so any milestone adding a non-developer capability moves both,
and the coordinator asked every lane to derive rather than repin (§3b). I did, sabotaged it both
ways, and then reverted it: M50 had already rewritten the same block in `4665392b`, and a second
rewrite is a textual conflict for no gain. **M49 contributes nothing to either number** — the new
capability is in `UNASSIGNED_BY_DEFAULT`, so it is subtracted from both derived roles and neither
literal moves.

One correction worth keeping, because the coordinator asked to be held to the general rule. Their
reason for withdrawing was that a derivation "restates the definition and can never fail". That is
true of a derivation that reuses the same expression, and **not** of what I had written: the
expectation was recomputed independently from `CAPABILITIES`, `UNASSIGNED_BY_DEFAULT` and
`DEVELOPER_CAPABILITIES`, so breaking the implementation made it fail — S12a below is the evidence.
It is still right to revert, for a different reason: the **migration-snapshot guard fired on that
same sabotage**, so the derived assertion was redundant rather than wrong. The general lesson stands
and is sharper for it — before replacing a literal, ask what the literal was detecting, and check
whether something else already detects it.

**⚠️ Expected at rebase:** M50's replacement asserts `developer === CAPABILITIES`. That is a
tautology today and stops being one the moment `UNASSIGNED_BY_DEFAULT` is non-empty — which this
milestone makes it. **That test will go red on rebase, by design**, and is resolved by naming the
exclusion rather than by widening the assertion.

**R-4, reported because it was predicted:** the breakdown flagged that `SUPER_ADMIN_CAPABILITIES`
would shrink by one and need reconciling at merge. **It did not move.** `CAPABILITIES` grew 28 → 29
and the new capability is subtracted from both derived roles, so `developer` stays 28, `super_admin`
stays 26, and the migration snapshot's `developer.size === superAdmin.size + 2` still holds. **No
pinned count in this milestone has changed.**

### #683 — a blocked address and a fast one are told apart by nothing

Filed against M49 by the coordinator and fixed here.

**The defect.** `abuse-gate.ts` carried a comment saying its 429 was "the SAME code an ordinary rate
limit returns, so a blocked address cannot even tell that it is blocked". That was false from the day
the gate shipped. `@fastify/rate-limit` **throws** its 429, the thrown error carries a `statusCode`
and no code of its own, and the error handler's `statusCode < 500` catch-all relabelled it
`BAD_REQUEST` — while the abuse gate replied `RATE_LIMITED`. One field of one response, and an
attacker knows whether to wait or to change address. CWE-204.

The test that lived alongside it asserted only that the abuse gate returns `RATE_LIMITED` — true, and
no evidence about the property at all, because it never looked at the other response. **The
comparison is the control.**

**The fix.** Both paths now construct the same `RateLimitedError`:

- `rateLimit.plugin.ts` gains `errorResponseBuilder: () => new RateLimitedError()`. It must return
  an `AppError` and not a literal, because the plugin throws what this returns — a plain object
  misses the handler's `AppError` branch and comes back a 500. That cost a debugging cycle.
- `abuse-gate.ts` throws the same error instead of replying with a hand-written body, and sets
  `retry-after` because the limiter sets it and its absence would be the tell.

**AC3 — the `x-ratelimit-*` family is dropped from the 429 only**, per the coordinator's ruling.
`x-ratelimit-limit` is a per-ROUTE number and the abuse gate runs before routing, so it could never
match on a route with a bespoke limit — it would be the oracle one field over. The headers stay on
**successful** responses via `addHeadersOnExceeding`, where a client can act on them before running
out, which is the only moment they are any use. `retry-after` stays on both.

**Scope stated honestly.** The claim is _a blocked address cannot tell from a **single** response_,
and no more. A blocked address is refused on every request regardless of rate, so waiting out the
window and retrying does reveal the difference. That timing oracle is inherent to blocking; what is
closed here is the class that is instant and free.

`test/integration/rate-limit-indistinguishability.test.ts` — 5 tests, one `toEqual` over the whole
response (status, body, every non-volatile header), so any single-field drift fails **naming the
field**.

**Two things I got wrong and had to fix, both worth recording:**

- The fixture created the IP block with `prisma.ipBlock.create({ data: { address } })`. There is no
  `address` column — the address is stored as an **HMAC** (`addressHash`) keyed with the instance
  secret. A hand-written row can never match an incoming request, so the helper would have returned a
  200 and the test would have compared two things that were not what it named. Blocks are now created
  through `POST /admin/security/ip-blocks`, as `abuse-control.test.ts` does, and the helper
  **asserts** it got a 429 before returning.
- AC4 (the change must not relabel every 4xx) first used a 404 — which never reaches the catch-all,
  because the app raises those as a `NotFoundError` with its own code. It passed for the wrong reason.
  Then `text/plain`, which is parsed and fails **schema** validation, the branch above. The cases now
  asserted were found by probing: `application/xml` (415) and a malformed JSON body (400), both raised
  by Fastify itself. Each uses its own address, because the limiter runs at `onRequest` before any
  body parsing and a shared address would eventually answer 429 — the very thing the test excludes.

### T49.8 — rate-limit tiers (#26)

> 🔴 **The second rule that constrains every branch in flight.** The vocabulary is five tier names;
> see "For the other lanes" at the end of this section.

**The ground truth, measured.** 623 endpoints when the audit ran — 640 after two rebases, and the
figures below are the current ones — every one keyed by IP, 31 with a bespoke number, and no
per-actor limiting anywhere. Per-IP-only is simultaneously too strict and too loose: an office
behind one NAT shares one bucket, so a colleague's bulk edit throttles everybody, and one
authenticated account can spend the whole instance's quota from a handful of addresses. **What this
milestone changes for most endpoints is the key, not the number.**

**Five tiers**, in `src/config/rate-limit-tiers.ts`, derived from what an endpoint already declares —
its auth class and its method — and declared by hand only for the endpoints that spend something
(D49.4). A scheme needing a decision per endpoint would have been 640 chances to be wrong, and 17
more of them on every rebase.

| Tier                     | Limit                     | Keyed by | Endpoints |
| ------------------------ | ------------------------- | -------- | --------- |
| `public-unauthenticated` | `RATE_LIMIT_MAX` / minute | ip       | 88        |
| `authenticated-read`     | `RATE_LIMIT_MAX` / minute | actor    | 203       |
| `authenticated-write`    | `RATE_LIMIT_MAX` / minute | actor    | 326       |
| `metered`                | **30 / hour**             | actor    | 19        |
| `webhook`                | `RATE_LIMIT_MAX` / minute | ip       | 4         |

Counted from the generated spec after the second rebase, and they sum to 640. `metered` reads 19 both
before D49.6 and after the M51 rebase for unrelated reasons — see the pinned-count section, which is
the only place the three-step history is worth carrying.

`authenticated-read` and `authenticated-write` are deliberately equal. This milestone changes keys on
640 endpoints, which is already the largest blast radius in the round; changing the numbers at the
same time would make any resulting incident impossible to attribute. The split exists so the two
_can_ diverge later by editing one line.

**The deployment ceiling is not overwritten.** Applying a tier writes an explicit `max` onto every
route, and a per-route number silently overrides the global one — so tiering 640 endpoints would have
turned `RATE_LIMIT_MAX` into dead configuration, with the benchmark and several suites still setting
a value nothing read. Four tiers carry `followsDeploymentCeiling: true` and take the configured
number; `metered` does not, because 30/hour is a statement about money and a throughput knob must not
raise how many refunds an hour an account may issue.

**AC11 — measured, not asserted: 17 endpoints tighten, 0 loosen**, computed from the generated spec
rather than compiled by reading. Fifteen are metered endpoints moving from the 100/minute ceiling to
30/hour, and **every one of them is an admin or operator endpoint** — after D49.6 below, no
customer-facing path drops to 30/hour. The other two are the guest checkout endpoints moving from the
ceiling to a chosen 20/minute. The metered endpoints with a stricter bespoke number keep it
(`POST /auth/otp/request` at 3/10-minutes, `POST /me/data-export` and `POST /me/profile/email` at
5/hour), as does the one that runs its own limiter
(`…/templates/{channelKind}/test-send`, 5/minute per operator).

Thirteen of the fifteen were here before the M51 rebase. The last two arrived with it and are the
reason the number moved — see **M51's three sends** below.

**D49.6 — the three public checkout endpoints are deliberately not metered.** `POST /checkout/`,
`POST /checkout/{orderId}/pay` and `POST /checkout/pay-link` all spend, and #26 AC3 asks for every
money-spending endpoint to be limited. Metering them would key a **guest** — who has no account — by
address at 30/hour. Behind carrier-grade NAT that is thousands of people in one bucket, and the
failure is refusing a paying customer at the checkout: silently to the browser, invisibly to the
operator.

_What is accepted:_ card testing on a public checkout is handled by the payment provider's fraud
controls and by the abuse gate, not by a rate tier. A tier stops volume; it cannot tell a fraudulent
authorisation from a real one. Choosing it over the controls that can, and paying in lost orders, is
the wrong trade.

They are not left on the ceiling either — 100/minute is 6,000 payment attempts an hour from one
address. The two guest flows carry a chosen **20/minute per address**: two orders of magnitude above
the metered tier, so a shared address is not a problem, and two below the ceiling, so the door is not
open. `pay-link` keeps the **30/10-minutes its author already chose**, and that is the substance of
why it moved: its existing comment says the number was picked _against shared addresses_ because a
tighter bound "would lock out a second customer of the same shop rather than an attacker". Metering it
would have overridden a reasoned decision already written in the code. It was not in the coordinator's
ruling, which named two; the third is the same shape and is flagged back to them.

Raised as an escalation and ruled on rather than decided in the worktree. **Pinned count:
`METERED_ENDPOINTS` 19 → 16**, and then 16 → 19 again after the M51 rebase, for unrelated reasons —
see below.

### M51's three sends, and why the answer was not the one expected

The coordinator's brief said M51 added one metered endpoint, that M51 had declared it, and asked that
the rest be verified rather than assumed. Read from the route definitions, M51 added **three**
endpoints that send a real message through a real gateway:

| Endpoint                                                                   | Its own limiter before this change | After     |
| -------------------------------------------------------------------------- | ---------------------------------- | --------- |
| `POST /admin/notifications/events/{key}/templates/{channelKind}/test-send` | 5/minute per operator (declared)   | unchanged |
| `POST /admin/notifications/channels/{id}/test`                             | **none — the 100/minute ceiling**  | 30/hour   |
| `POST /admin/notifications/events/{key}/test`                              | **none — the 100/minute ceiling**  | 30/hour   |

The declared one was the one whose author had already thought about cost — its comment says so, and
its 5/minute stands untouched, because a route that runs its own limiter is never overwritten. The
two that were **not** declared are the two that had no limit at all, which is the failure #26 AC3
exists to name: 100 real messages a minute, per operator, through a paying gateway.

A fourth arrival, `POST /admin/notifications/channels/{id}/verify`, is deliberately **not** metered:
its summary and its implementation both say it tests the connection without sending anything.

That is the whole value of a declared list over a derived one, and also its whole cost. Nothing in a
route's shape says it reaches a gateway, so the list can only be right if somebody reads the routes —
and a list that is merely _plausible_ reads exactly like a list that is right.

**AC10 — per-actor keying is from a VERIFIED token.** The key is what a caller's quota counts against,
so a key taken from an unverified claim would let anyone spend anyone's bucket by naming them: a
denial of service against a chosen account, costing one forged header. `verifiedActorId` verifies the
signature and reads nothing from a plain header, a query parameter or an unsigned cookie; a 2FA
challenge token (`purpose`) is not a session and never becomes a key. Five forged shapes are asserted
in `test/unit/rate-limit-tiers.test.ts`.

**What is generated and gated:** `docs/endpoints/RATE-LIMITS.md`, from the same generator and under
the same `--check`, so the next review of the policy is a diff. It renders the ceiling as the _name_
`RATE_LIMIT_MAX` rather than a number, because the number differs between a developer's `.env`, CI
and production — the same trap the placeholder `servers` block exists to avoid.
`test/endpoint/_meta/rate-limit-policy.test.ts` is the gate: 10 tests walking the live surface.

**Four defects of my own, each found by something other than a test passing:**

1. **The `onRoute` hook was registered AFTER `@fastify/rate-limit`.** Hooks fire in registration
   order and the library adds its own to read `config.rateLimit`, so every tier was written too late
   to be seen and every route silently kept the global default. **No error, no failure — the limiter
   worked, at the wrong number, keyed the wrong way**, and my earlier smoke runs passed because the
   tiers were not actually in force. `rate-limit-tiers.test.ts` caught it on the metered tier
   refusing at the ceiling instead of at 30.
2. **Five of the nineteen metered endpoints were not metered.** Fastify spells a prefix-root route
   `/checkout`; the document spells it `/checkout/`, and the declared list is keyed by the document's
   spelling. Separately, `exposeHeadRoutes` gives every GET a HEAD sibling **sharing the same schema
   object**, so the HEAD route was overwriting its GET's `x-rate-limit-tier`. Found by counting tiers
   in the generated spec — 14 where 19 were declared — not by reading the list, which looked right.
3. **A route that runs its own limiter was being overwritten.**
   `POST /content/{typeKey}/{slug}/react` computes `max` from a settings row (M44 T44.2b AC5, an
   operator-configurable number) and supplies its own per-account key. The hook replaced both without
   a word. Found by the report counting 30 bespoke routes where the codebase has 31. Such routes are
   now left alone and listed in the report; the count is pinned in the gate, because the failure is
   invisible.
4. **The bespoke number was read back after being overwritten**, so the first report claimed all 623
   endpoints carried a bespoke limit — their own, just written.

Each of the four was found by a **count that disagreed with a declaration**. None would have been
found by adding another assertion to a passing test.

**For the other lanes (M50, M51):** the vocabulary is `public-unauthenticated`, `authenticated-read`,
`authenticated-write`, `metered`, `webhook`. **You do not need to do anything** — every new endpoint
is tiered by derivation. The one question it asks: _does your endpoint spend money or a provider
quota?_ If so, add it to `METERED_ENDPOINTS` in `src/config/rate-limit-tiers.ts` with a one-line
reason, keyed by the endpoint id as the OpenAPI document spells it. Adding a route without one is not
an error — it lands in an authenticated tier — so this is the one thing derivation cannot do for you.

### T49.9 — dispositions (#26 DoD)

#26's definition of done is that _a finding without a disposition is not done_. So the mechanism
exists and the list is empty, which is the honest result rather than a gap:

- **`RATE_LIMIT_DISPOSITIONS`** in `src/config/rate-limit-tiers.ts` — endpoint id → `{issue, risk}`.
  The risk is what is chanced by leaving it, not "to be done later".
- **`npm run gen:inventory` refuses to write the report** if an endpoint carries no limit and no
  disposition, or if a disposition names an endpoint that no longer exists, or if one has no issue
  number and no stated risk. Enforced by the thing that writes the report, per the task's DoD, rather
  than by a reviewer.
- **The list is empty because the pass found nothing unprotected.** The tier is derived, so an
  endpoint cannot arrive without one; the only untiered route is the one running a stricter limiter of
  its own. There was nothing to defer, and that is stated in the report rather than left as an absent
  section.

AC3 — no unlimited member of the metered surface — is covered by the structural gate: every declared
metered endpoint is in the metered tier, the count is pinned as a literal, and the six money-movers
are named separately so a list that loses one and gains another still fails.

### T49.10 — the generated API collection (#25)

640 endpoints and six actor kinds. Every manual check today means writing the request by hand, minting
a token and remembering which header carries it — which is why manual checks get skipped, and skipped
checks are how a surface this size acquires endpoints nobody has ever called.

`npm run gen:collection` writes **723 files / 640 requests** to `docs/endpoints/collection/`, grouped
by the manifest's own areas. `npm run gen:collection:check` runs in CI shard 1 beside its neighbours.

**D49.5 — Bruno, not Postman or Insomnia.** Bruno stores each request as a plain text file in the
repository. Postman exports a single JSON document holding everything, so two people editing different
endpoints conflict on one file, the diff is unreadable, and the format has historically carried
environment values — including secrets — through export. A per-request file is reviewable, mergeable
and greppable, and it is the only shape in which a 640-request tree can be _generated and checked_
rather than maintained. The cost is that Bruno is less widely installed; that is worth paying, because
nothing reads the collection back, so a client that cannot open it loses a convenience while an
unreviewable diff loses the guarantee.

**It reads `openapi.json`, not the app.** The spec is a committed artefact since T49.6 and
`gen:inventory:check` proves it current on the line above in CI, so this generator needs no database
and a 640-request tree regenerates in a second. A derivation of a derivation.

**The check runs in both directions.** A one-way check passes on a tree that still holds requests for
endpoints that have been _deleted_ — the stale state most likely to mislead somebody, because those
requests still open and still look like part of the API.

**Nothing in it is real, and the test looks for shapes rather than for strings.** The collection is a
disclosure surface: it is committed, it names every endpoint the system has, and it is the most
inviting place in the repository to paste a working token, because a request that works is more useful
than one that does not and the person pasting it is trying to help.
`test/unit/collection-secrets.test.ts` fails on a JWT (`eyJ…`, the one credential shape that cannot
hide), a long bearer value, an email address, a secret with a literal value, a Stripe key, and any host
outside a three-entry allow-list. A list of known strings would only ever contain the secrets somebody
already thought of.

**Two choices worth stating:**

- **Bodies are `{}`, not generated from the schema.** A body invented from a schema looks
  authoritative and is usually wrong — required fields carrying plausible values that fail a
  cross-field rule read as a _broken endpoint_ rather than as a placeholder, and that costs more time
  than writing the body would have.
- **A path parameter with no example in the spec becomes `replace-me-<name>`**, never a plausible id.
  An id typed here is an id that existed on somebody's machine; it rots at the next reseed while still
  looking correct.

### T49.11 — the sparse-fieldsets spike (#561)

A decision, not an endpoint. `docs/decisions/D-001-sparse-fieldsets.md`, linked from
`docs/list-contract.md` and `docs/endpoints/CONTRACT-AUDIT.md`. **No implementation lands under #561** —
a spike that quietly ships code is not a spike.

**Answer: option 2, named views**, a closed `?view=` vocabulary of server-declared projections
(`full` · `card` · `ref`), with the implementation in a follow-up.

**AC5 wanted a number rather than an adjective, and the number decided the answer.** Measured against
the real `GET /admin/entries`, 25 entries with a realistic body:

|                            | Bytes    |
| -------------------------- | -------- |
| Today, 25 rows × 24 fields | 33,532   |
| A `card` projection        | 3,402    |
| **Over-fetch**             | **9.9×** |

Half the payload — 16,816 bytes — is `data` alone. And 9.9× is a **floor**: `blocks`, `references` and
`machineFields` were empty in the fixture and are the largest fields on a composed page. Had the number
come back small, "no, deliberately" was the honest answer and the spike would have said so.

**Query cost, counted from the code path:** `listEntriesForAdmin` is 4–5 round trips, and a `card` view
removes exactly two of them — `resolveAdminActors` and `machineFieldsWithStalenessForEntries`, which
exist only to fill `author` and `machineFields`. No more than two, because the list is already batched:
there is no N+1 here to win. **So the over-fetch is overwhelmingly bytes, not queries** — and that is
the argument for one named view over arbitrary field selection.

**AC6 — #544's property survives, and is the reason for the shape.** `view` is a closed enum validated
by the route's schema before the handler runs, exactly as `sort` is: the client sends a _name_ and the
server maps it. `fields[]` was rejected partly because it **is** a client string naming columns, which
is the precise failure #544 exists to prevent. A view also narrows and cannot widen, and because the
vocabulary is closed, "test every response shape" is finite — one conformance case per view.

**AC2 — `include` is not introduced and the door is not opened.** That is where Quark's `load_with` did
the damage: a client naming relations makes every relation on every model part of the public contract.
Whether a view needs a relation is the server's business.

**The rule it bends:** `spec-response-schema` — one operation gains more than one success shape. A
discriminated `oneOf` still declares its content, but the rule was written when "the response" was one
thing, and it should be **re-read when the follow-up lands** rather than assumed to still say what is
wanted. Recorded in `CONTRACT-AUDIT.md` under "Decisions that bend a rule".

Three open questions are named in the document rather than silently resolved, including whether `ref`
earns its place — it is in the vocabulary on the strength of reference fields existing, not on a
measurement, and should be dropped rather than shipped for symmetry if the follow-up finds no caller.

The measurement was taken with a throwaway integration test, which is **deleted** — it existed to
produce six numbers, not to be maintained.

### T49.12 — rebase onto the settled `main`

Rebased onto `2137e946`. **No conflicts, and that proved nothing** — which is the point of running the
whole gate again rather than trusting a clean rebase.

`main` brought **M42's importer**: five new endpoints, two new Prisma models, and a migration. Three
things followed that a conflict-free rebase does not do for you:

1. **The Prisma client was stale**, so `typecheck` produced 11 errors and `lint` 28, all of them
   `transferRowError`/`transferTouchedRecord` "does not exist on type PrismaClient". `prisma generate`
   plus `migrate deploy` in this worktree, not a code change.
2. **628 endpoints, not 623.** `RATE-LIMITS.md` and the collection regenerated; `INVENTORY.md` did not
   move, because `main` had already regenerated it. The five arrivals were tiered **by derivation with
   no edit** — which is the property T49.8 exists to give, tested at the first merge boundary that
   could have disproved it.
3. 📌 **A pinned list moved: route-managed limiters 1 → 3.** `POST /admin/imports/{key}` (6/minute per
   operator, the one endpoint that takes a file from a human and writes production data) and
   `POST /admin/imports/jobs/{id}/apply` (12/minute per operator) both supply their own
   `keyGenerator`, so the tier correctly leaves them alone — and the pin **made me read two limiters
   another lane had already reasoned about** instead of assuming my hook could own them. Reported to
   the coordinator.

`POST /admin/imports/jobs/{id}/preview` sits on the ceiling and is left there deliberately: it parses
a file, but the file is already bounded at upload by 6/minute, and preview needs a `previewToken`, so
it cannot be looped without one. Noted rather than silently changed — it is M42's endpoint.

### The second rebase — M51's notification programme

`main` then brought **M51**: the preference surface, delivery tracking, a receipt webhook, and the
notification test sends. Four things followed, and only the first was mechanical.

1. **The Prisma client was stale again**, the same way and with the same fix. Worth recording twice
   because it is the failure mode of a _conflict-free_ rebase: nothing conflicted, nothing warned, and
   `typecheck` failed on models that exist in the schema and not in the generated client.
2. **640 endpoints, not 628**, and **`METERED_ENDPOINTS` 16 → 19** — the three sends above.
3. 📌 **A pinned list moved again: route-managed limiters 3 → 4**, gaining the test send.
4. **A genuine semantic conflict in `abuse-gate.ts`**, described below. It is the only conflict in
   this milestone where taking either side would have silently destroyed the other lane's fix.

#### The conflict that a diff cannot show you

M51 shipped **#685**, which fixed the _language_ of the abuse gate's refusal. It replaced
`resolveRequestLocale(request)` with a pure `languageOfHeader(...)`, deliberately, and its comment
says why: `resolveRequestLocale` costs a Redis read and a settings query, and a 429 is issued exactly
when the system is least able to afford one.

I shipped **#683**, which fixed the _shape_ of the same refusal. The abuse gate answered
`RATE_LIMITED` while every ordinary limit answered `BAD_REQUEST`, so one field of one response told a
blocked address it was blocked. The fix throws a `RateLimitedError` so the two are byte-identical.

Both edits land on the same handful of lines. Taking mine loses the language fix; taking theirs loses
the indistinguishability fix — and in both directions the loss is **invisible in the merged diff**,
because the surviving side looks complete and reads as though it were the whole intent.

The resolution keeps both and is better than either: `languageOfHeader` moved out to
`src/i18n/request-locale.ts`, and `errorHandler.plugin.ts` uses it for `RATE_LIMITED` **and only for
`RATE_LIMITED`**, falling back to the full `resolveRequestLocale` everywhere else.

```ts
const rateLimited = error instanceof AppError && error.code === ERROR_CODES.RATE_LIMITED;
const locale = rateLimited
  ? languageOfHeader(request.headers["accept-language"])
  : await resolveRequestLocale(request);
```

That satisfies #683 — the two refusals are now identical because they are now the _same_ refusal —
and it satisfies #685 more broadly than #685 did, since the no-I/O path now covers every 429 rather
than the abuse gate's. `test/integration/abuse-control.test.ts:312` is what pins it: with `fa`
**disabled** in settings, the refusal is still Farsi. `resolveRequestLocale` cannot produce that, so
that one assertion fails the moment somebody "simplifies" this back to one branch.

One duplicate had to be dropped: #685 added a `RATE_LIMITED` i18n key on `main` and #683 added one
here. Theirs survives; my reasoning for the message was folded into its comment.

#### The prediction that came true, and the three tests that could not catch it

`test/unit/system-roles.test.ts` went red on the rebase: `developer` held 28 capabilities where 29
were expected. Nothing was broken. M50 had replaced two pinned counts with a derived assertion, and
wrote in the comment why it was not weaker:

> `developer` holds everything (it stops being a tautology the moment an unassigned capability exists,
> and then it FAILS until somebody states the exclusion)

M49 writes the first unassigned capability — `supervision:read`, registered in the vocabulary and
granted to no role, so that giving somebody the power to watch their colleagues is an act rather than
an inheritance (#560, D-560). So the prediction came true at the first merge boundary that could test
it, and the fix is the one it asked for: state the exclusion, in both derived roles.

The half worth keeping is what this says about the branch's own tests. **This branch already asserted
that fact three times** — no seeded role holds an unassigned capability, the vocabulary still carries
it, and the migration snapshot matches the spec — and **none of them could catch this**. They ask _does
any role hold it_. M50's asks _is `developer` still everything_. Those are different claims, and the
second is the one that goes quietly wrong: every test a lane writes about its own new thing is written
from inside that lane's mental model, and the assertion that catches the lane is the one somebody else
wrote about the invariant the lane is about to break.

Which is the same finding as the metered sends, one layer up. A list of things somebody remembered to
declare is shorter than reality, and the gap is never random — it is exactly the entries whose author
had not already thought about the thing being declared.

## Sabotage log

Every entry was broken on a **committed, clean** tree, watched to fail, then restored with
`git checkout -- <file>`, with the restore verified by `sha256sum -c`. A break that does **not** fail
a test is recorded as a finding, not as a pass.

**S1 · T49.1 · `contractClauses()` reverted to the original loop** in `entry.repository.ts` — the one
that maps every column but `publishedAt` to `created_at` and silently drops any predicate that is not
a `{gte, lt}` range.
→ 2 failures in `list-id-set.test.ts`, both naming a **wider** result set: the FTS id-set case
returned 3 rows where 2 were asked for, and the `updatedFrom` case 2 where 1 was. ✅ restored,
`sha256sum -c` OK.

**S1a · T49.1 · first attempt — only the column-NAME line reverted.**
→ failed with a **500**, not a wider set: the id set still reached SQL and hit a type mismatch.
Recorded because it proves the wrong thing — that the column name matters, not that a dropped
predicate is caught. S1 is the faithful sabotage and is the one that counts. ✅ restored.

**S2 · T49.1 · the cap check in `parseIdSet` replaced with `values.slice(0, ID_SET_MAX)`** — silent
truncation, the exact defect #558 AC4 names.
→ 2 failures: the unit boundary test (`expected null to be 400`) and the integration test asking for
`ID_SET_MAX + 1`. ✅ restored, `sha256sum -c` OK.

**S3 · T49.2 · `orderListContract` pointed at `tiebreaker: "userId"`** — indexed, but not unique.
→ the uniqueness test failed naming `Order.userId carries no single-column @id/@unique`. ✅ restored.

**S4 · T49.2 · `tiebreaker: "code"` deleted from `currencyListContract`**, whose model has no `id`.
→ two failures — the pre-existing column check, and the new derived one, which printed all twelve
id-less models by name. ✅ restored, `sha256sum -c` OK.

**S5 · T49.2 · `idSet: false` added to `orderListContract` with no `IDSET_EXEMPT` entry.**
→ the opt-out test failed naming the contract. ✅ restored.

**S6 · T49.2 · a stale `IDSET_EXEMPT` entry added** for a contract that does not opt out.
→ the staleness half failed, telling the reader to delete it. ✅ restored, `sha256sum -c` OK.

**S7 · T49.5 · the supervision gate made permissive** — an unconditional `return` after the
"naming only yourself" check in `requireSupervisionToNameAnother`, so the capability is never
consulted.
→ AC6 failed, `expected 200 to be 403`: an operator with no supervisory capability was served
another person's rows. ✅ restored, `sha256sum -c` OK.

**S8 · T49.5 · the filter made to REPLACE the scope instead of ANDing with it** — the ownership
predicate reverted to a top-level key AND the two spreads in `entry.repository.ts` swapped so
`filter` lands after `scope.where`.
→ AC4 failed, `expected [ {…}, {…} ] to deeply equal []`: the caller who should see nothing was
served the other person's two entries. The failure is the widening itself, not a proxy for it.
✅ restored, `sha256sum -c` OK.

**S8a · T49.5 · the same top-level key, spread order LEFT ALONE.**
→ AC4 **passed**. Recorded because it is the finding that motivated the `AND` change: the pre-`AND`
code was correct only because `scope.where` happened to be spread after `filter`, in a repository
that knows nothing about #560. A guard that holds on the order of two unrelated lines is one line
away from not holding.

**S8b · T49.5 · the `AND` version kept, spread order swapped** — the exact break that produced S8's
two leaked rows, applied to the fixed code.
→ AC4 **passed**. Not a guard verification and not counted as one: it is the demonstration that the
change did something, since the same break now cannot express itself. ✅ restored,
`sha256sum -c` OK.

**S9 · T49.6 · the committed spec hand-edited** — `"openapi": "3.0.3"` changed to `"3.0.9"`.
→ `gen:inventory:check` exited 1 and named `docs/endpoints/openapi.json`. ✅ restored by
regenerating.

**S9a · T49.6 · first attempt — the edit string did not match.** The document declares `3.0.3` and
the sabotage looked for `3.1.0`, so the file was never modified and the check passed on an unchanged
tree. Recorded because a passing check on an unedited file is not evidence of anything, and reading
it as a pass is exactly the mistake this log exists to catch. The assertion that the edit applied is
now part of the sabotage.

**S11 · T49.7 · a real response field renamed on a real route** — `entries` → `items` on
`entryListResponseSchema`, then `gen:inventory`, then the gate against `8eeb2c6a`.
→ exit 1, `GET /admin/entries/ — 200 response no longer returns \`entries\``. ✅ restored with
`git checkout --`and regenerated;`sha256sum -c` OK on both the source and the spec.

**S11a · T49.7 · the same sabotage, before the descendant collapse.** → exit 1, but **45 breaking
lines**. A correct verdict that fails AC7's "legible without opening the diff". Recorded as a finding
rather than a pass, and it is what produced `outermost()`.

**S12a · the withdrawn derivation · a capability dropped from `SUPER_ADMIN_CAPABILITIES`**
(`audit:read` filtered out).
→ 2 failures naming `audit:read` — the derived assertion **and** the migration-snapshot guard. Both
halves matter: it shows the derivation was not vacuous, and it shows the migration guard already
covered the case, which is why reverting the derivation costs nothing. ✅ restored, `sha256sum -c`
OK.

**S12b · the same two, with a granted-by-default capability ADDED** — `order_reopen:manage`, which is
what M50 is doing right now.
→ the derived assertion stays **silent**, which is the point; what fires is the migration-snapshot
guard, telling the lane to add a migration. Each lane adds its **own** migration file, so the
collision moves off a shared literal and onto a per-lane artefact. ✅ restored, `sha256sum -c` OK.

**S12c · first attempt at S12a — the anchor did not match** and the sabotage was never applied, so
"14 passed" meant nothing. The second time today (see S9a). The `assert` on the replacement is what
caught both; a sabotage script without one reports the absence of a change as a pass.

**S13a · #683 · `errorResponseBuilder` removed** from `rateLimit.plugin.ts`, restoring the exact
pre-fix behaviour — the plugin's own 429 falls through the error handler's `statusCode < 500`
catch-all.
→ AC2 fails with a diff naming **`error.code`** (`BAD_REQUEST` vs `RATE_LIMITED`) and
**`error.message`**, and AC5 fails on the code. Exactly the two fields that separated the two
refusals before the fix. ✅ restored, `sha256sum -c` OK.

**S13b · #683 · the `x-ratelimit-*` family put back on the 429** (`addHeaders` all `true`).
→ AC2 fails with a diff naming **`x-ratelimit-limit`, `x-ratelimit-remaining` and
`x-ratelimit-reset`** — present on the limiter's refusal, absent on the gate's — and AC1/AC3 fails
on `x-ratelimit-limit` directly. ✅ restored, `sha256sum -c` OK.

**S13c · #683 · `reply.header("retry-after", …)` removed from the abuse gate.**
→ AC2 fails naming **`retry-after`**, and AC1/AC3 fails `expected undefined to be defined`. The
header's _absence_ is as much a tell as a wrong value, which is why it is set on the block path at
all. ✅ restored, `sha256sum -c` OK.

**S14a · T49.8 · `POST /admin/orders/{id}/refund` removed from `METERED_ENDPOINTS`.**
→ **First attempt: 10 passed. A break that did not fail.** The count it was checked against was
`Object.keys(METERED_ENDPOINTS).length`, so the assertion moved with the list and eighteen equalled
eighteen — a test comparing a declaration against itself cannot notice the declaration shrinking. Now
the count is a literal and the six money-moving endpoints are named in a second place; re-run, it
fails twice, naming `expected 18 to be 19` and `POST /admin/orders/{id}/refund`. ✅ restored,
`sha256sum -c` OK.

**S14b · T49.8 · every route stamped `public-unauthenticated`** — the laziest possible tiering hook,
and the one an existence check would have accepted.
→ 3 failures: AC6 naming the mismatches, AC3 naming the metered endpoints that lost their tier, and
the per-actor assertion naming the authenticated endpoints now keyed by address. This is why the test
compares the stamped tier against the derived one rather than merely asserting one is present.
✅ restored, `sha256sum -c` OK.

**S14c · T49.8 · `keyGeneratorFor` forced back to the address for every tier** — the exact defect #26
exists to fix.
→ `one account's spending does not refuse another's` fails: the second account, sharing an address
with the first, is refused. ✅ restored, `sha256sum -c` OK.

**S14d · T49.8 · `metered.followsDeploymentCeiling` flipped to `true`.**
→ 3 failures across the unit and integration files, including the metered burst refusing at request 4
instead of surviving thirty. A benchmark raising a throughput knob must not raise how many refunds an
hour an account may issue, and this is what says so. ✅ restored, `sha256sum -c` OK.

**S14e · T49.8 · the `onRoute` hook moved back AFTER `@fastify/rate-limit`** — the real ordering bug,
reproduced.
→ 2 failures in `rate-limit-tiers.test.ts`, and **`rate-limit-policy.test.ts` passes all 11**. Worth
recording precisely: the structural gate is blind to this. Registration order does not affect the
schema stamping, only whether the library ever reads the config — so the document looks perfect while
every route runs on the global default. The behavioural test is the only thing that sees it, which is
the argument for having both. ✅ restored, `sha256sum -c` OK.

**S15a · T49.9 · the tier stamp suppressed for `/admin/exports`** — six endpoints left with no limit
declared and no disposition.
→ `npm run gen:inventory` **exits 1 and refuses to write the report**, naming all six:
`GET /admin/exports/ carries no rate limit and no disposition — see RATE_LIMIT_DISPOSITIONS`. The gate
is the thing that writes the report, which is where it has to be — a reviewer is exactly what #26's
DoD says is not enough. ✅ restored, `sha256sum -c` OK.

**S16a · T49.10 · a JWT pasted into `environments/local.bru`** in place of the admin placeholder — the
single most likely real-world mistake in this tree, and the most useful one to make.
→ 2 failures naming the file and the shape: `a JWT — eyJhbGciOiJIUzI1NiIs…` from the shape scanner,
and `adminToken carries something that is not a placeholder` from the environment check. Two
independent assertions catch it, which is deliberate: the second still fires on a credential the first
has no pattern for. ✅ restored, `sha256sum -c` OK.

**S16b · T49.10 · a production host and an email address** in the same file
(`https://stage-api.…` and `ops@example.org`).
→ fails naming **both**, separately: `an email address — ops@example.org` and
`the host stage-api.…`. The host check is an allow-list of three, not a denylist, so a host nobody
anticipated is caught by default rather than by having been listed. ✅ restored, `sha256sum -c` OK.

**S17a · T49.7 · the `Nothing to compare against — … not a contract check result` message deleted**
from the no-base path, with the `process.exit(0)` left in place — the precise change somebody tidying
a no-op path would make.
→ `passes on a base with no spec, and says it is not a result` fails:
`expected 'fatal: path …' to contain 'Nothing to compare against'`. The exit code alone still looks
correct, which is the whole point of asserting both. ✅ restored, `sha256sum -c` OK.

**S18 · post-rebase · `UNASSIGNED.has(c)` dropped from `GRANTED_BY_DEFAULT`** in `system-roles.ts`, so
a capability registered as held-by-nobody is granted to everybody — the change somebody removing an
"unnecessary" filter would make.
→ **4 failures, from three different guards**: the derived-relationship assertion (29 where 28 was
expected), the #560 guard naming `developer holds "supervision:read", which is registered as
unassigned`, and M50's migration guard twice — `No migration under prisma/migrations grants role
"developer" what its spec declares`. That last one is the one worth noting: it catches a capability
that exists in code and in no migration, which is the failure a deployed instance would actually
suffer. ✅ restored, `sha256sum -c` OK.

**S19 · post-rebase · `users:manage` dropped from the derived set alongside the unassigned filter** —
the question S18 cannot answer: having weakened the assertion from "developer holds everything" to
"everything except what is registered unassigned", does it still catch a capability that goes missing
for no declared reason?
→ 3 failures, the relationship assertion naming 27 where 28 was expected. The exclusion is narrow: it
forgives exactly what is registered and nothing else. ✅ restored, `sha256sum -c` OK.

### F-7 — I sabotaged an UNCOMMITTED file and `git checkout --` deleted the fix

The rule is break a **committed, clean** tree. I ran S13a while the #683 fix was still uncommitted,
and the restore step — `git checkout -- src/plugins/rateLimit.plugin.ts` — reverted the file to
`HEAD`, which is to say it discarded the entire fix. The next sabotage's `assert` then failed to find
its anchor, which is the only reason I noticed within a minute rather than at the next gate.

This is the same shape as the `/tmp`-restore failure already recorded in the project rules: the
restore command is correct, and it is correct _to the last commit_, so it silently destroys anything
newer. `git checkout --` is only a restore if the thing you want back is committed.

The fix cost nothing to rewrite and the sabotage was re-run against the committed tree (S13a above),
so nothing here rests on the lost copy. **The rule earns one more clause: commit, verify the tree is
clean with `git status --short`, and only then break something.**

### F-6 — two vitest runs in ONE worktree destroy each other's databases

Not a code defect, and worth writing down because it produces failures that look exactly like a
regression and are not.

The worker databases are named from the worktree's database (`qc_r5a_test_w1…w5`), so **two runs in
the same worktree share those names**. I killed a run with `pkill` and started another; the first
one's teardown then dropped the second one's databases mid-flight. The result was 30 failures across
4 files — `claims`, `entry-prices`, `role-guards`, `form-admin` — none of which had anything to do
with the change under test:

```
Database error. Code: `57P01`. Message: `terminating connection due to administrator command`
Raw query failed. Code: `3D000`. Message: `database "qc_r5a_test_w2" does not exist`
```

`57P01` is the signature: somebody else dropped the database this run was using. Diagnosed from the
error codes rather than by re-running and hoping.

**The rule:** never start a second `vitest` in a worktree while one is running, and if you kill a
run, let its teardown finish before starting another. Cross-LANE runs are safe — each worktree has
its own database names — so this is a self-collision, not a shared-resource problem.

## Gate

| run                             | result                                                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **final, after the M51 rebase** | typecheck 0 · lint 0 · format 0 · build 0 · inventory 0 · bundles 0 · collection 0 · spec:diff 0 · **suite EXIT=0, 642 files / 6311 passed + 1 skipped**, no unhandled errors, no FAIL lines |
| the run that caught it          | **suite EXIT=1**, 641 files passed / 1 failed — `system-roles.test.ts`. Recorded because the summary line read `641 passed` and the exit code was the only thing that said otherwise         |
| after the M42 rebase            | typecheck 0 · lint 0 · format 0 · build 0 · inventory 0 · bundles 0 · collection 0 · **suite EXIT=0, 615 files / 6009 passed + 1 skipped**, no unhandled errors                              |
| after T49.8                     | typecheck 0 · lint 0 · format 0 · build 0 · inventory 0 · bundles 0 · **suite EXIT=0, 601 files / 5847 tests** — the first run with the tiers actually in force                              |
| after D49.6                     | **suite EXIT=0, 601 files / 5849 tests** — the guest-checkout tightening broke nothing                                                                                                       |
| after T49.5                     | typecheck 0 · lint 0 · format 0 · build 0 · inventory 0 · bundles 0 · **suite EXIT=0, 596 files / 5767 tests + 1 skipped**                                                                   |
| after T49.1                     | typecheck 0 · lint 0 · format 0 · build 0 · inventory 0 · bundles 0 · **suite EXIT=0, 594 files / 5732 tests**                                                                               |
| after T49.4                     | typecheck 0 · lint 0 · format 0 · build 0 · `test/unit` + authz integration 94 files / 1059 tests, EXIT=0                                                                                    |
| after T49.3                     | typecheck 0 · lint 0 · format 0 · `_meta` + message-catalog 19 files / 121 tests, EXIT=0                                                                                                     |
| after T49.2                     | typecheck 0 · lint 0 · format 0 · `_meta` 18 files / 108 tests, EXIT=0 (full suite deferred to the next full-gate run)                                                                       |

**615 → 642 files and 6009 → 6311 passed, and the +302 is M50's and M51's own tests arriving.** Stated
because of what it implies rather than because it is a big number: this branch rebased onto both other
lanes and merges last, so it is the only tree in the round that has run all three lanes' suites
together. Every other green in this round is a green against one lane. This one is the round's.

`spec:diff` is in the list at 0 and that 0 means nothing about this branch — `docs/endpoints/openapi.json`
does not exist on `main` until this merge, so the step printed
`Nothing to compare against — passing. This is not a contract check result.` and exited 0 by design.
It is listed rather than omitted because a gate quietly missing from a list reads exactly like a gate
that passed.

## Not done / deliberately out of scope

- **Sparse fieldsets are not implemented.** T49.11 is a spike and #561 asked for a decision. The
  decision is `docs/decisions/D-001-sparse-fieldsets.md`; a follow-up issue carries the work. A spike
  that quietly ships code is not a spike.
- **The tier numbers are not tuned.** `authenticated-read` and `authenticated-write` are deliberately
  equal, and four of the five tiers carry today's ceiling unchanged. This milestone changes the KEY on
  640 endpoints; changing the numbers at the same time would make any resulting incident impossible to
  attribute. The split exists so they can diverge later by editing one line.
- **`POST /admin/imports/jobs/{id}/preview` is left on the ceiling.** It parses a file, but the file is
  bounded at upload by 6/minute and a preview needs a `previewToken`, so it cannot be looped without
  one. It is M42's endpoint; flagged rather than changed. Recorded here because to a reviewer counting
  metered endpoints it looks like an oversight.
- **The 31st bespoke limit is not folded in.** `POST /content/{typeKey}/{slug}/react` and M42's two
  import limiters run their own limiters, and IDEA-49.5's question — whether the surviving bespoke
  numbers should be retired into tiers — is left open on purpose: each of them is a number somebody
  chose, and retiring one is a decision about that endpoint rather than about the scheme.
- **No `x-ratelimit-*` on 429s, by ruling.** The pacing headers stay on successful responses only. The
  IETF draft (`draft-ietf-httpapi-ratelimit-headers`) is a candidate for later and is not adopted here.
- **`gen:collection` emits no request bodies.** Deliberate — see T49.10.

## 📌 Pinned counts, and the merge conflict that was never there

Two pinned values move in this branch. Both are in `test/endpoint/_meta/rate-limit-policy.test.ts`.

**`METERED_ENDPOINTS.length`: 19 → 16 → 19.** Not a round trip, and each step has a different cause:

|                                                                    |        |
| ------------------------------------------------------------------ | ------ |
| As first written here                                              | **19** |
| D49.6 moves three guest-facing checkout endpoints out              | **16** |
| The M51 rebase brings three admin sends in (§ _M51's three sends_) | **19** |
| **What merges**                                                    | **19** |

### A correction to the merge plan this section used to carry

An earlier version of this description described a three-way conflict to be reconciled at merge —
a baseline of 19, M51 writing 20 from that baseline, this branch writing 16, resolving to 17 —
and instructed the coordinator to take neither side's literal.

**That plan was wrong, and none of it applies.** `src/config/rate-limit-tiers.ts` does not exist on
`origin/main`; the file is new in this branch. There is no baseline, M51 never wrote a number into it,
and there was never a conflict for the coordinator to resolve. `git cat-file -e origin/main:…` is one
command and settles it.

What the number actually needed was the thing the conflict story would have replaced: reading M51's
new routes. Doing that found **three** metered arrivals rather than the one that was expected, two of
them with no rate limit at all — which is the finding, and it would not have surfaced from arithmetic
on three literals.

The general shape is worth keeping, since it is this round's recurring one: **a merge plan built on an
unverified premise reads exactly like a merge plan built on a verified one**, and produces a specific,
confident, wrong number.

### At the rebase — what was actually needed

1. `prisma generate` and `migrate deploy` **before** concluding anything about this branch's code. A
   conflict-free rebase says nothing about whether the tree builds; this bit on both rebases, and both
   times git reported nothing.
2. Read the arriving routes for what they _do_, not the count for what it _was_.
3. **Re-read this description against the file after pushing.** It was updated out of band once — the
   summary section was served to the reviewer from a commit that had not yet been pushed — so the two
   could drift if that commit were ever rewritten. A description claiming something the branch does not
   contain is this round's recurring shape in miniature: a claim nobody checks.

**Route-managed limiters: 1 → 3 → 4.** `POST /content/{typeKey}/{slug}/react` was the only one when the
pin was written; M42's importer arrived with two more on the first rebase, and M51's template test send
with a fourth on the second. See T49.12.

## What a reviewer should look at first

Three things carry the risk, and none of them is the line count:

1. **`src/plugins/rateLimit.plugin.ts`, the `onRoute` hook** — it changes the effective limit and the
   counting key on 640 endpoints. The ordering above `fastify.register` is load-bearing and the comment
   says why.
2. **`src/config/rate-limit-tiers.ts`, `METERED_ENDPOINTS` and D49.6** — 17 tighten, 0 loosen, and the
   argument for which endpoints are _not_ in the list is the part worth disagreeing with.
3. **`test/endpoint/_meta/rate-limit-policy.test.ts`** — the gate. It compares the stamped tier against
   the derived one rather than asserting one is present, because an existence check passes against a
   hook that stamps everything `public-unauthenticated`.
