# Milestone M49 — List Contract Completeness & API Governance (task breakdown)

> Round 5, lane A. Briefs: [`R5-shared-lane-contract.md`](R5-shared-lane-contract.md) ·
> [`R5-A-m49-list-contract.md`](R5-A-m49-list-contract.md).
> **This lane merges LAST of the three.** Two of its tasks add rules that constrain endpoints M50
> and M51 are writing right now, so its final task is to rebase onto whatever landed and bring the
> arrivals into the tier declarations before the merge request opens.

## Recap

**Goal (from → to).** `src/utils/list-query.ts` is already the one place a list declares its sort
and its date ranges, and it already produces a single `where` for both the rows and the count. It
carries neither **which rows** (an id set) nor **whose rows** (creator and owner). Both belong in
the same contract for the same reason sort does: a contract declared once is consumed twice — by the
route's querystring schema and by the resolver — and two sources of truth is how an OpenAPI document
comes to advertise a filter the runtime ignores.

The other half is governance: the gates that stop the contract drifting once it is right.

| issue    | title                                                             | effort |
| -------- | ----------------------------------------------------------------- | ------ |
| **#558** | An id-set filter on every list: `ids` and `notIds`                | S      |
| **#560** | Filter by creator and owner, as a choice rather than only a scope | M      |
| **#561** | Sparse fieldsets — a **spike**, deliverable is a decision         | S      |
| **#21**  | OpenAPI breaking-change gate                                      | S      |
| **#25**  | Generated API collection                                          | S      |
| **#26**  | Rate-limit policy audit                                           | S      |

**Dependencies.** None outside the milestone. #560's stated dependency — **#551, the scope-suffix
bug — is confirmed fixed on `main`**: `permissionGranted` (`src/services/authz/catalog.ts:350`) now
calls `parseGrant(raw)` before `grantCovers`, with the reasoning in the comment above it. T49.4 pins
that with a test rather than trusting the comment.

## Entry criteria

- [x] Six issues read in full, including comments (there are none on any of the six).
- [x] `main` at `48f1fc0a`; branch cut from it.
- [x] #551 confirmed fixed on `main` (above).
- [ ] Worktree provisioned with its own Postgres databases and its own Redis — see
      **Risk R-0** below, which is an operational question for the coordinator.
- [ ] **Bundle block collision resolved** — see **Finding F-1**, which is a question for the
      coordinator and blocks nothing in this lane but does block M50.

## Exit criteria (the milestone DoD, expanded)

1. Every acceptance criterion on the six issues is verified by a test, or reported unmet with the
   reason. An AC that could not be verified is reported unverified, never as met.
2. The green gate passes with its exit code read, unpiped, all seven commands
   (`typecheck`, `lint`, `format:check`, `build`, `gen:inventory:check`, `gen:bundles:check`,
   `TEST_WORKERS=5 npx vitest run`).
3. Every new guard has been verified against the broken code — sabotage, watch it fail with a
   message that names the problem, restore with `git checkout --` from a **committed** tree, verify
   the restore with `sha256sum`.
4. Both new rules (#21's gate, #26's tier requirement) are announced to the coordinator **the moment
   they are committed**, per §2 of the shared contract.
5. `docs/mr/feat-m49-list-contract.md` written in the same commits as the work.
6. No new endpoint is expected. If that holds, the bundle block is disposed of per **F-1** and said
   so in the merge request.
7. No AI trace anywhere.

## Task dependency order

```
T49.1  id-set dimension in the contract            (#558)
  └─ T49.2  schema-derived meta-test for the new dimensions   (#558 AC9/AC11)
       └─ T49.3  ownership dimensions in the contract         (#560 mechanism)
            └─ T49.4  the supervisory capability              (#560 AC6/AC7)
                 └─ T49.5  adoption on the four surfaces      (#560 AC1/2/3/9)

T49.6  the OpenAPI document as a committed artefact  (prereq for #21 and #25)
  ├─ T49.7  the breaking-change gate                (#21)
  └─ T49.10 the generated API collection            (#25)

T49.8  rate-limit tiers, the report and the gate    (#26)
  └─ T49.9  dispositions for what the pass finds unprotected (#26 DoD)

T49.11 the sparse-fieldsets spike                   (#561)   — independent, time-boxed

T49.12 rebase onto the settled main, re-tier the arrivals, open the MR   — LAST
```

## Effort roll-up

| task   | effort | issue     |
| ------ | ------ | --------- |
| T49.1  | M      | #558      |
| T49.2  | S      | #558      |
| T49.3  | M      | #560      |
| T49.4  | M      | #560      |
| T49.5  | M      | #560      |
| T49.6  | S      | #21 · #25 |
| T49.7  | M      | #21       |
| T49.8  | L      | #26       |
| T49.9  | S      | #26       |
| T49.10 | M      | #25       |
| T49.11 | S      | #561      |
| T49.12 | M      | —         |

Roughly **3–4 working sessions**, of which T49.8 is the largest single piece and T49.12 is real work
rather than a formality.

---

## What the Quark precedent actually shows

From `tools/project-mcp/knowledge/19-quark-gap-analysis.md`, Axis 3, measured rather than
remembered:

- `id`, `ids` and `not_ids` are three of the **ten electors present on all 97 legacy models** — part
  of the baseline every model inherits, not something each endpoint opted into. We have them only
  inside bulk **actions** (`src/models/admin/admin-bulk.schemas.ts`), never as a read filter.
- `creators` is likewise universal, and the ownership family (`user_id`, `owners`, `search_owner`,
  `organization_id`, `search_organization`, `organization_name`) recurs across most models. We
  enforce ownership as a **scope** and never expose it as a **choice**.
- The same document is explicit about what **not** to copy: Quark's `load_with` hands query shape to
  the caller outright, and `ContentPost` carries 166 resource slots with gaps in the numbering and
  five overlapping search filters. The gap-analysis conclusion is worth quoting in intent: none of
  it argues for copying their mechanism, only for closing the product gap with ours.

So the precedent supplies the **product requirement** for #558 and #560, and supplies #561 with its
strongest argument **against** the general answer.

## What the wider practice says

**Id-set filters and their cap.** OData standardises `$filter=id in (…)` and JSON:API deliberately
leaves `filter` unspecified, so there is no interoperable spelling to inherit — `?ids=a,b,c` is the
common industry shape and is what the issue asks for. The cap is not a nicety: an unbounded
collection parameter is OWASP API Security Top 10 **API4:2023 — Unrestricted Resource Consumption**,
and the guidance is to bound the input rather than to trim it silently. That matches #558 AC4's
"silent truncation is a failing test", and it is why the cap is `PAGE_SIZE_MAX` rather than a new
number (below).

**"Empty, never 403."** #558 AC6/AC7 and #560 AC4/AC5 are one property in two costumes, and it has a
name: **CWE-204, Observable Response Discrepancy** — a system that answers differently for "exists
but forbidden" and "does not exist" is an existence oracle regardless of what it returns. The
existing code already takes this position for single-record reads (`mayActOnRecord`'s doc comment in
`src/services/authz/scope.ts`: a failed read is a 404, not a 403). The filters must not reintroduce
it one axis over.

**Sparse fieldsets (#561).** Three independent sources point the same way, and none of them at
"arbitrary field selection by default":

- **JSON:API** specifies `fields[type]=` as an optional feature. Its own issue tracker carries the
  counter-argument in the clearest form — [json-api/json-api#207](https://github.com/json-api/json-api/issues/207)
  argues that sparse fieldsets are _more granular than required_: what consumers actually want is a
  couple of predefined sets presented as **views**, and requiring a client to enumerate every field
  of a view does not survive an extensible schema.
- **Google AIP-157 (Partial Responses)** supports fine-grained field masks — and cautions that
  making partial response the default of a standard method **degrades declarative clients**, and
  that changing the default field mask is itself a breaking change. It names **view enumerations**
  as the alternative for APIs that prefer a limited, predefined set.
- **GraphQL** is the honest end state of "let the client decide", and it pays for it with a whole
  second execution and cost model. Adopting the query flexibility without the cost model is the
  worst of the two.

This is the third input the owner's research rule asks for, and it agrees with the Quark evidence
rather than contradicting it. It is why T49.11 goes in recommending **option 2, named views**, and
why the recommendation is bounded to a closed vocabulary rather than to `fields=`.

**OpenAPI breaking-change detection (#21).** [oasdiff](https://github.com/oasdiff/oasdiff) is the
current reference implementation and is widely described as the gold standard for spec-to-spec
diffing; its `docs/BREAKING-CHANGES.md` is the best-maintained public taxonomy of what counts as
breaking. It is a **Go** binary, distributed as a GitHub release or a Docker image — not npm. The
npm alternative, Atlassian's `openapi-diff@0.24.1`, is maintained but pulls `axios`, `lodash` and
`swagger-parser`, and its classification is coarser than AC2 enumerates. See **Decision D49.3**.

**Rate limits (#26).** The IETF `httpapi` working group's
[RateLimit header fields draft](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-ratelimit-headers)
(at `-11`, still an Internet-Draft, not an RFC) defines `RateLimit` and `RateLimit-Policy` for
advertising quota — worth knowing about and **not** worth adopting mid-draft. `Retry-After` on a 429
is settled and is RFC 9110 §10.2.3, which is what AC7 asks for. The tiering pattern — a small set of
named policies applied to endpoints, rather than a number per endpoint — is what ASP.NET Core's rate
limiting middleware, Tyk and Azure API Management all model, and is the shape the issue's own AC6
demands.

**Collection format (#25).** Bruno stores one file per request in a directory tree; Postman stores
one JSON blob. AC6 requires a CI staleness check, which is a diff — so the file-based format is the
one that makes the check readable. See **Decision D49.5**.

---

## Decisions taken

These are the design choices this breakdown makes. They are stated here so the owner can reject one
before it is load-bearing rather than after.

**D49.1 — `ids`/`notIds` are ON for every contract, with a declared opt-out.**
`defineListContract` gains `idSet?: false` rather than `idSet?: true`. Reason: the filter is keyed
on the contract's `tiebreaker`, which is already required to be a unique column on the model, so
there is no contract for which the filter is _ill-defined_ — only ones for which it is _useless_.
Making it opt-out means the property arrives on all 53 contracts at once, which is what "adoption is
one contract change and never a per-route property" means in #558's DoD. The cost is a large,
one-time OpenAPI diff — which lands **before** T49.7's gate exists, deliberately.

**D49.2 — the cap is `PAGE_SIZE_MAX` (100), not a new number.**
An id set larger than one page has to be paged regardless, so a second, larger bound would only
describe a request whose response cannot exist. Reusing the page maximum means one number to reason
about and one to change. The constant is re-exported as `ID_SET_MAX` with the reasoning in its doc
comment so the boundary test has something to name.

**D49.3 — #21's comparator is written here, not vendored.**
`oasdiff` is the better tool and is not reachable as an npm dependency; adding a GitHub-release
download to every pipeline is a supply-chain and flakiness cost paid on every merge request, and
Atlassian's npm package classifies more coarsely than AC2 enumerates while adding three transitive
dependency trees. The spec being compared is **ours and generated**, so it has no `$ref` soup and no
vendor extensions we did not write — which is precisely the condition under which a purpose-built
comparator is small and total. What is borrowed is the **taxonomy**: the rule set is taken from
oasdiff's `BREAKING-CHANGES.md` and cited in the source, which is what "borrow the algorithm, don't
rebuild a solved problem" asks for. ⚠️ **This deviates from #21's DoD line "the tool used is pinned
by version"** — flagged for the owner rather than quietly reinterpreted.

**D49.4 — #26's tiers are DERIVED by default and DECLARED only to override.**
There are 623 endpoints. Requiring each to hand-declare a tier would be a 623-line change in this
milestone and a per-endpoint tax on every future lane — the friction that makes a rule get worked
around. So `public-unauthenticated` / `authenticated-read` / `authenticated-write` / `webhook` are
derived from the operation's existing `auth` and method, exactly as `tierOf` already derives the
inventory's tier band; and the declaration exists for the one tier that **cannot** be derived,
`metered`, plus any endpoint whose derived tier is wrong. This keeps the constraint on M50/M51 to a
single question — _does this endpoint spend money or a provider quota?_ — instead of a chore on
every route.

**D49.5 — Bruno, not Postman.** File-based and diffable, so AC6's staleness check is a readable diff
rather than a one-line blob change.

**D49.6 — #560's supervisory power is a capability that no role holds by default.**
The owner's decision is "registered and unassigned". The mechanism: a new entry in `CAPABILITIES`
plus a third exclusion set beside `DEVELOPER_CAPABILITIES`, so it does **not** flow into
`SUPER_ADMIN_CAPABILITIES` (which is derived as "everything except the developer tier" in
`src/services/authz/system-roles.ts`). It is grantable — an instance adds it to a role deliberately
— and T49.4 proves that by **building** an operator who holds it and passing the gate, never by
asserting a string is in a catalog.

---

## 🔴 Findings — for the coordinator, before anything is built

### F-1 — the round's bundle block allocation for M49 and M50 is already spent

`docs/milestones/R5-shared-lane-contract.md` allocates **M49 `T30.120`–`T30.124`** and
**M50 `T30.125`–`T30.129`**. Both blocks were consumed by the previous round and the evidence is on
`main`:

- `scripts/endpoint-inventory/bundle-map.ts:2182` declares `T30.120` and `:2203` declares `T30.121`
  — M48's memberships bundles.
- `test/unit/endpoint-bundles.test.ts:306-308` records `122`, `123`, `124` in
  **`SKIPPED_BY_BLOCK_ALLOCATION`** — "M48's block, unused" — which the test asserts may **never**
  exist.
- `bundle-map.ts:2240` declares `T30.125` (M43's tail), and `126`–`129` sit in
  `RESERVED_BY_ANOTHER_LANE` for the same lane, which has since landed.

So M49's block cannot be used **or** recorded: writing `120: "M49's block, unused"` into
`SKIPPED_BY_BLOCK_ALLOCATION` would be false, and the test would fail on it immediately because
`T30.120` exists. This is exactly the failure §1 of the shared contract warns about, arrived at from
the other direction — the round counted forward from a stale baseline rather than from the highest
id in the tree.

**Impact on this lane: none.** M49 is expected to add no endpoints at all (T49.12 confirms it), so
it needs no ids. **Impact on M50: real** — it is allocated a block whose first id is taken.

**Proposed resolution, for the coordinator to confirm:** the next free block is **`T30.130`**.
Reassign M50 to `130`–`134` and M51 to `135`–`139`; M49 takes no block and records nothing. The
stale `126`–`129` reservations should move from `RESERVED_BY_ANOTHER_LANE` to
`SKIPPED_BY_BLOCK_ALLOCATION` by whoever merges — the lane that held them has landed, so the
reservation is now the "stale excuse" the self-cleaning assertion exists to prevent. **This lane
will not touch those entries**: they belong to M50's block and editing them from here would be the
collision the protocol forbids.

### F-2 — "nine models have no `id`" is a hand-written claim, and it is now wrong

`src/utils/list-query.ts:78` and `test/endpoint/_meta/list-contract-columns.test.ts` both state that
**nine** models have a natural primary key. Derived from `prisma/schema.prisma` today the answer is
**twelve**: `EntryFieldClaim`, `Country`, `Setting`, `OrganizationSetting`, `FeatureFlag`,
`RoleCapability`, `RoleAssignment`, `NotificationEvent`, `Currency`, `UserCustomerGroup`,
`NotificationChannelHealth`, `NotificationReminder`. Three arrived with later milestones and nobody
updated the sentence.

This is §6 of the shared contract in miniature — _only the schema is entitled to make a claim about
the schema_ — and it is the same shape of mistake M42 made with its three id-less tracked models.
**T49.2 fixes it by deriving the set rather than by correcting the number**, and the prose stops
carrying a count at all.

### F-3 — `Retry-After` appears nowhere in `src/`

`command grep -rn "Retry-After" src/` returns nothing, and no test asserts the body shape of a 429.
The app-wide limiter is registered with `@fastify/rate-limit`'s defaults
(`src/plugins/rateLimit.plugin.ts`), so whether a 429 carries `retry-after` and whether its body
matches this project's error envelope are both **currently unasserted**. #26 AC7 requires both.
T49.8 establishes the ground truth first and states it; it is recorded here as a suspected gap
rather than a confirmed one, because "the library probably does it" is not a finding.

### F-4 — every limit in the system today is keyed by IP, including the authenticated ones

`RATE_LIMIT_MAX` defaults to 100/minute and the plugin passes no `keyGenerator`, so
`@fastify/rate-limit`'s default — the client address — applies to all 623 endpoints. The 31 routes
carrying a bespoke `config.rateLimit` (`src/routes/**`) override the number and not the key. There is
therefore **no per-actor limiting anywhere**, which means a shared NAT is one bucket and an
authenticated abuser is indistinguishable from the office they sit in. This is the substantive
finding #26 exists to surface, and T49.8's `keyBy` per tier is the fix.

---

## T49.1 — The id-set dimension in the list contract `effort:M` · deps: none

**Goal / why:** give every adopted list `?ids=` and `?notIds=` from the one contract, so forty routes
do not each grow a property and the OpenAPI document cannot advertise a filter the runtime ignores.

**Personas:** 🌐 API · 🔒 Security · 🗄️ Data · 📊 Product

**Current state:** `src/utils/list-query.ts` declares `sortable`, `defaultSort`, `dateRanges`,
`tiebreaker` and `model`. `resolve()` returns one `where` built only from the date ranges, plus
`orderBy` and `page`. Id sets exist only in `bulkRunBodySchema`
(`src/models/admin/admin-bulk.schemas.ts`), as a request **body** for an action, with `minItems: 1`
and no maximum.

**Target state:** `ListContractDefinition` carries an optional `idSet: false` opt-out; every contract
without it advertises `ids` and `notIds` in `queryProperties` and resolves them into the same single
`where`, keyed on the contract's `tiebreaker` so a model with a natural primary key works.

**Affected files (likely):** `src/utils/list-query.ts`, `src/models/list.schemas.ts`,
`src/models/common.schemas.ts` (re-export the cap), `src/i18n/messages/{en,fa}/common.ts`,
`test/unit/list-query.test.ts`.

**Sub-tasks:**

- [ ] Add `idSet?: false` to `ListContractDefinition`, with the doc comment carrying D49.1's reason.
- [ ] Emit `ids`/`notIds` into `queryProperties` — `type: "string"`, comma-separated, with a
      description that states the cap and the exclusive-wins rule.
- [ ] Parse in `resolve()`: split on `,`, trim, reject empty, reject over the cap, build
      `{ [tiebreaker]: { in: […] } }` and `{ [tiebreaker]: { notIn: […] } }`, merged into one key.
- [ ] Export `ID_SET_MAX` (= `PAGE_SIZE_MAX`) with the reasoning in its doc comment.
- [ ] Two new message keys in `en` **and** `fa`: `list.id_set_empty`, `list.id_set_too_large`.
- [ ] Spread the new properties through `listQueryProperties` / `ascendingListQueryProperties`.

**Acceptance Criteria (AC):**

1. **Given** a contract with no `idSet: false`, **when** `queryProperties` is read, **then** it
   contains `ids` and `notIds`, and their descriptions state the cap as a number. _(#558 AC11)_
2. **Given** `?ids=a,b,c`, **when** `resolve()` runs, **then** `where` contains exactly
   `{ <tiebreaker>: { in: ["a","b","c"] } }` and nothing else changes. _(#558 AC1)_
3. **Given** `?notIds=a,b`, **then** `where` contains `{ <tiebreaker>: { notIn: ["a","b"] } }`.
   _(#558 AC2)_
4. **Given** both, **then** they compose under ONE key — `{ <tiebreaker>: { in: […], notIn: […] } }`
   — and an id present in both yields no row. The composition is asserted directly, not inferred
   from Prisma's behaviour. _(#558 AC3)_
5. **Given** an id list of exactly `ID_SET_MAX` entries, **then** it resolves; **given**
   `ID_SET_MAX + 1`, **then** `resolve()` throws `BadRequestError` with `messageKey`
   `list.id_set_too_large` whose params carry the limit, and **no** `where` is returned. Truncation
   is a failing test. _(#558 AC4)_
6. **Given** `?ids=` (empty) or `?ids=,,`, **then** `BadRequestError` with `list.id_set_empty`.
   _(#558 AC5)_
7. **Given** a contract declaring `tiebreaker: "code"`, **then** the filter is built over `code` and
   never over `id`. _(#558 AC9)_
8. **Given** `idSet: false`, **then** neither property appears in `queryProperties` and a caller
   sending `ids` is refused by `additionalProperties: false` — a 400 from #530's strict validation,
   not a silent ignore. _(#558 AC10)_
9. **Given** `?ids=` combined with a sort and a date range, **then** all three compose into the one
   `where`/`orderBy` pair and the tiebreaker is still appended. _(#558 AC8)_
10. Duplicate ids in the list are de-duplicated before the query, and a test says so — a caller
    pasting a list twice must not turn one row into two or the cap into half of itself.
11. 🔒 Every id reaches Prisma as a **bound value** inside `in`/`notIn`, never as an identifier. No
    client string reaches `orderBy` or a column name — #544's property, restated for this dimension.

**Definition of Done (DoD):**

- [ ] All ACs verified by unit tests in `test/unit/list-query.test.ts`.
- [ ] `ID_SET_MAX` is a named constant whose doc comment states D49.2's reasoning, and AC5 asserts
      the boundary from both sides.
- [ ] `en` and `fa` both carry the two new keys; the parity test is green.
- [ ] Sabotage: remove the cap check, watch AC5 fail naming the limit; restore with
      `git checkout --` from a committed tree, verified by `sha256sum`.
- [ ] Style matches the neighbouring contract code; no AI trace.

**Test notes:** unit-only at this task — the integration and scope properties are T49.2 and T49.5.
Cover the boundary from both sides, both parameters together, and each of the three declared
`tiebreaker` contracts (`Currency.code`, `Setting.key`, `NotificationEvent.key`).

**Risks / edge cases:** turning the properties on for all 53 contracts is a large one-time OpenAPI
diff — deliberately landed _before_ T49.7's gate exists. Whitespace inside a comma list; a single id
with no comma; an id containing a comma is not representable and is out of scope (cuids and ISO
codes do not contain one) — stated in the description rather than silently true.

---

## T49.2 — A schema-derived meta-test for the new dimensions `effort:S` · deps: T49.1

**Goal / why:** #558 AC9 and its DoD both ask that the meta-test beside the contract cover the new
dimensions. F-2 shows why it must be **derived**: the existing prose already carries a hand-written
count that has been wrong for two milestones.

**Personas:** 🧪 QA · 🗄️ Data

**Current state:** `test/endpoint/_meta/list-contract-columns.test.ts` reads every
`defineListContract({…})` textually and checks its `sortable` columns, `dateRanges` and `tiebreaker`
against `prisma/schema.prisma`. It does not know about id sets or ownership, and the file's own
prose says "nine models".

**Target state:** the same test also asserts (a) that every contract's `tiebreaker` is a **unique**
column on its model — which is the precondition the id-set filter and the paging tiebreaker both
rely on — and (b) that the set of id-less models is **derived** from the schema wherever it is
mentioned, so F-2 cannot recur.

**Affected files (likely):** `test/endpoint/_meta/list-contract-columns.test.ts`,
`src/utils/list-query.ts` (the prose), `test/endpoint/_meta/list-filter-contract.test.ts`.

**Sub-tasks:**

- [ ] Parse `@id`, `@unique` and `@@id`/`@@unique` from the schema so uniqueness is answerable.
- [ ] Assert every contract's effective tiebreaker is unique on its model.
- [ ] Extend `list-filter-contract.test.ts` so a contract that opts out of the id set must name
      itself in an `IDSET_EXEMPT` map **with a written reason**, plus a staleness assertion that
      every exemption still matches a real contract.
- [ ] Replace the "nine models" prose in `list-query.ts` and in the meta-test with a statement that
      does not carry a count.

**Acceptance Criteria (AC):**

1. **Given** a contract whose `tiebreaker` is not unique on its model, **then** the test fails and
   names the file, the contract and the column.
2. **Given** a contract with `idSet: false` and no entry in `IDSET_EXEMPT`, **then** the test fails.
3. **Given** an `IDSET_EXEMPT` entry naming a contract that no longer exists, **then** the test
   fails — the exemption list cannot rot into a hole. _(The staleness assertion the API-contract
   standards call for.)_
4. **Given** a new id-less model added by any future milestone, **then** nothing in `src/` or
   `test/` states a number that becomes wrong. _(F-2)_
5. The existing assertion "finds the contracts at all — the matcher must not rot" still holds and
   its floor is raised to the real count.

**Definition of Done (DoD):**

- [ ] All ACs verified; AC1 and AC2 verified by sabotage (point a tiebreaker at a non-unique column;
      opt one contract out without an exemption) and restored from a committed tree.
- [ ] No hand-written list of models, columns or tables is introduced anywhere in this milestone.
- [ ] No AI trace.

**Test notes:** the file is textual by design, like its siblings — keep it so; a build step here
would make it a different kind of test.

**Risks / edge cases:** Prisma's `@@unique([a, b])` is a composite and does **not** make `a` alone
unique — the parser must not treat it as one.

---

## T49.3 — Ownership dimensions in the list contract `effort:M` · deps: T49.2

**Goal / why:** the mechanism half of #560. Ownership is enforced today as a scope and is never
offered as a choice; the two are different things and only one of them exists.

**Personas:** 🔒 Security · 🌐 API · 🎨 Admin experience · 📊 Product

**Current state:** `scopedQuery`/`whereForScope` (`src/services/authz/scope.ts`) narrow a read to the
caller's own rows and to their acting organisation. Nothing lets an authorised caller ask _for_
somebody's rows. `OWNABLE_MODELS` (`src/services/authz/ownable.ts`) declares exactly one model,
`Entry`, with `ownerField: "authorId"`.

**Target state:** `ListContractDefinition` gains an `ownership` block naming the model's creator
column and, separately, its owner column. `resolve()` turns `?createdBy=` / `?ownerId=` into
predicates in the same single `where`. **It never touches the scope**: the scope's `where` is
composed by the caller as it is today, and the filter is ANDed on top of it.

**Affected files (likely):** `src/utils/list-query.ts`, `src/models/list.schemas.ts`,
`src/i18n/messages/{en,fa}/common.ts`, `test/unit/list-query.test.ts`.

**Sub-tasks:**

- [ ] `ownership?: { createdBy?: string; ownerId?: string }` on the definition — two independent
      columns, because on `Order` they are genuinely different people.
- [ ] Emit `createdBy` / `ownerId` into `queryProperties` only for the keys the contract declares.
- [ ] Resolve them into `where`, validating the value as a non-empty bounded string.
- [ ] Doc comment stating in one paragraph that the filter **narrows and never widens**, and that
      the route gate — not this helper — is what decides who may name somebody else.

**Acceptance Criteria (AC):**

1. **Given** a contract declaring `ownership.createdBy: "createdByAdminId"`, **then**
   `queryProperties` carries `createdBy` and **not** `ownerId`, and vice-versa. A model with no
   meaningful creator declares neither and a caller sending one is refused by strict validation.
   _(#560 AC3)_
2. **Given** `?createdBy=u1`, **then** `where` contains `{ createdByAdminId: "u1" }`. _(#560 AC1)_
3. **Given** `?ownerId=u1` on a contract declaring both, **then** `where` filters the **owner**
   column, and the two parameters are separately testable. _(#560 AC2)_
4. **Given** both parameters and a date range and a sort, **then** all compose into the one `where`,
   and the tiebreaker is still appended. _(#560 AC8)_
5. 🔒 **Given** `resolve()` is called, **then** its returned `where` contains **only** what the
   caller asked for — it neither reads nor writes any scope state. Proven by a unit test that
   asserts the resolver has no access to an actor. _(The "narrows, never widens" property is
   structural here and behavioural in T49.5.)_
6. **Given** an empty or over-long `createdBy`, **then** `BadRequestError`, not a query.
7. 🔒 The value reaches Prisma as a bound value, never as an identifier.

**Definition of Done (DoD):**

- [ ] All ACs verified by unit tests.
- [ ] The doc comment states the narrowing rule where the next reader will meet it.
- [ ] `en`/`fa` parity green for any new message key.
- [ ] No AI trace.

**Test notes:** unit-only. Every 🔒 AC of #560 that involves a real actor is T49.5, by integration
test, because a unit test cannot prove a route gate.

**Risks / edge cases:** the temptation to have the contract apply the scope itself. It must not — the
scope needs an actor and an organisation, the contract is a pure function of the querystring, and
merging the two would put an authorisation decision somewhere no test of authorisation looks.

---

## T49.4 — The supervisory capability, registered and unassigned `effort:M` · deps: T49.3

**Goal / why:** "see what another operator did" is a supervisory power. #560 AC6 requires it to be
its own gate, and the owner's decision is that no role holds it by default.

**Personas:** 🔒 Security · 🎨 Admin experience

**Current state:** roles hold coarse **capabilities** as `RoleCapability` rows, resolved by
`resolveGrants` (`src/services/authz/capability-resolver.ts`) with exact matching against
`CAPABILITIES`, then expanded to fine-grained permissions through `legacy-aliases.ts`.
`SUPER_ADMIN_CAPABILITIES` is derived as `CAPABILITIES` minus `DEVELOPER_CAPABILITIES`, so **any new
capability reaches super-admin automatically**. #551 is fixed (`catalog.ts:350`).

**Target state:** a new capability that is registered, grantable, and in **no** system role —
including super-admin.

**Affected files (likely):** `src/services/authz/capabilities.ts`,
`src/services/authz/system-roles.ts`, `src/services/authz/catalog.ts`,
`src/services/authz/legacy-aliases.ts`, `test/helpers/actors.ts`, `docs/authorization.md`,
`prisma/seed/*`.

**Sub-tasks:**

- [ ] Add the capability with a doc comment saying what it grants and why it is separate.
- [ ] Add `UNASSIGNED_BY_DEFAULT` beside `DEVELOPER_CAPABILITIES` and subtract it from
      `SUPER_ADMIN_CAPABILITIES`, with the reason in a comment.
- [ ] Register the matching permission in `catalog.ts` and its alias expansion.
- [ ] `asAdminWithCapability(app, capability)` in `test/helpers/actors.ts` — builds an ad-hoc role
      carrying it, because `asAdmin` resolves to the lowest **system** role granting a capability and
      no system role grants this one.
- [ ] Confirm the seed writes it registered and assigned to nothing; no blind insert (#552).
- [ ] Document it in `docs/authorization.md`.

**Acceptance Criteria (AC):**

1. **Given** the seeded role set, **then** no role — super-admin and developer included — holds the
   capability. Asserted over the seeded rows, not over the code constant. _(#560 AC6, owner)_
2. **Given** an operator granted it through a role, **then** they hold it, and a route declaring its
   permission admits them. Proven by **building** such an operator and passing the gate.
3. **Given** an operator without it, **then** a request naming any id but their own is refused at
   the route gate with `403`. _(#560 AC6)_
4. **Given** the same operator filtering by **their own** id, **then** the request succeeds — the
   gate is on naming _somebody else_, not on the parameter existing.
5. 🔒 **Given** a role holding the grant with a `:own_org` / `:all_orgs` suffix, **then**
   `permissionGranted` and `scopeFor` agree about it — #551's regression, pinned here rather than
   trusted from a comment. _(#560 DoD)_
6. **Given** the boot guard, **then** a route declaring the permission boots; a typo does not.
   _(Existing `assertDeclaredPermissions` behaviour, asserted for the new string.)_
7. The pinned super-admin capability-set test is updated, and its **old and new values are recorded
   in the merge request** per the registry protocol.

**Definition of Done (DoD):**

- [ ] ACs 1–5 verified by integration tests with real grants.
- [ ] AC2 verified by a test that BUILDS an operator holding it — never by asserting a string is in
      a catalog.
- [ ] Any pinned count changed is reported with old and new value.
- [ ] `docs/authorization.md` updated; no AI trace.

**Test notes:** integration, against a real actor and a real role row. AC5 is a two-line unit test
over `permissionGranted` plus `scopeFor` on the same suffixed input.

**Risks / edge cases:** ⚠️ **This changes a pinned count** — `SUPER_ADMIN_CAPABILITIES` shrinks by
one and there is a test that pins the sets. Escalation, not a judgement call: recorded in the report
with both values so the coordinator reconciles it at merge. Second risk: `roleGranting` in the test
helpers may throw for a capability no system role grants — hence the new helper rather than a change
to `asAdmin`.

---

## T49.5 — Ownership adoption on the four surfaces `effort:M` · deps: T49.4

**Goal / why:** the product half of #560 — the question "everything this operator did last week"
becomes answerable, on the M39 order desk specifically.

**Personas:** 🔒 Security · 📊 Product · 🎨 Admin experience · 🧪 QA

**Current state:** the four target models carry, from `prisma/schema.prisma`:
`Order.createdByAdminId` (the operator) **and** `Order.userId` (the customer) — the one model where
creator and owner are genuinely different; `Entry.authorId`; `Case.userId` (`CaseOwner`) plus
`Case.assignedToId`; `FormSubmission.userId`. All four also carry `organizationId`.

**Target state:** each of the four contracts declares its ownership columns; each route gates the
"name somebody else" case on the new capability; each list's scope still applies underneath.

**Affected files (likely):** `src/models/order/order.schemas.ts`,
`src/models/content/content-entry.schemas.ts`, `src/models/case/case.schemas.ts`,
`src/models/form/form-submission.schemas.ts`, the four services, the four route files,
`test/integration/ownership-filter.test.ts` (new),
`test/integration/organization-leakage-matrix.test.ts`.

**Sub-tasks:**

- [ ] Declare ownership on the four contracts — `Order` gets both keys, the other three get one each.
- [ ] Add the route gate: naming an id other than the caller's own requires the capability.
- [ ] A row factory in the organisation-leakage matrix for every model that gains an ownership
      filter, per the shared contract's standing checklist.
- [ ] The M39 order-desk audit test: one request answers "everything this operator did last week".
- [ ] Document the two parameters in the API contract standards as part of the baseline vocabulary.

**Acceptance Criteria (AC):**

1. **Given** an authorised operator, **when** they call the admin order list with
   `?createdBy=<operatorId>&createdFrom=…&createdTo=…`, **then** they get exactly that operator's
   orders in that window, `total` counts the same set, and it is **one** request. _(#560 AC1, AC9)_
2. **Given** the admin order list with `?ownerId=<customerId>`, **then** membership is decided by the
   customer, not by whoever keyed the order in — and a fixture where the two differ proves the
   parameters are not aliases. _(#560 AC2)_
3. **Given** a model with no meaningful creator, **when** `?createdBy=` is sent, **then** `400` from
   strict validation. _(#560 AC3)_
4. 🔒 **Given** a caller holding only an `:own` grant, **when** they filter by another user's id,
   **then** the response is `200` with an **empty** list — never the row, and never a `403`.
   Constructed as a caller who would otherwise see nothing, so the test proves the filter cannot
   widen a scope. _(#560 AC4, DoD)_
5. 🔒 **Given** a caller who cannot read organisation B, **when** they filter by an id that exists
   only in B, **then** the response is byte-indistinguishable from filtering by an id that exists
   nowhere. _(#560 AC5)_ — asserted by comparing the two responses, not by asserting each is empty.
6. 🔒 **Given** an operator without the supervisory capability, **when** they filter by any id but
   their own, **then** `403` at the route gate, before any query. _(#560 AC6)_
7. 🔒 **Given** the capability held while acting in organisation A, **then** the filter reaches only
   organisation A's rows — the existing `whereForOrg` narrowing still applies underneath.
   _(#560 AC7)_
8. **Given** the same filters applied to the id-set filter from T49.1, **then** they intersect, and a
   caller passing an id they may not see still gets nothing.
9. The organisation-leakage matrix has a row factory for each of the four models, and it **fails**
   rather than skipping for those that carry their own organisation column.

**Definition of Done (DoD):**

- [ ] ACs 4–7 verified by integration tests with real grants — a unit test cannot prove a route gate.
- [ ] AC4's fixture is a caller who would otherwise see **nothing**, per #560's DoD wording.
- [ ] Row factories added; the matrix is green and is not passing by skipping.
- [ ] Documented in the API contract standards.
- [ ] Sabotage: make the route gate permissive, watch AC6 fail; make the filter replace the scope
      instead of ANDing with it, watch AC4 fail. Restore from a committed tree both times.
- [ ] No AI trace.

**Test notes:** integration, in a new `test/integration/ownership-filter.test.ts`. AC5's assertion is
a **comparison of two responses**, which is the only form that actually tests an oracle; asserting
"both are empty" passes even when the two differ in a header or a `total`.

**Risks / edge cases:** ⚠️ the "assert over specific rows, never a global count" rule applies —
`Order` and `Entry` are written by other paths and `users_enrol_in_root_organization` writes
membership rows on every user insert, so a fixture that counts globally will lie. Second: `Case` has
both `userId` (owner) and `assignedToId` (officer); the assignee is **not** in scope for this
milestone and must not be quietly conflated with `ownerId` — recorded as a candidate idea below.

---

## T49.6 — The generated OpenAPI document as a committed artefact `effort:S` · deps: none

**Goal / why:** #21 and #25 both need a spec **file**, and there is none. `app.swagger()` is
generated at boot and nothing writes it to disk, so nothing can diff it against `main` or generate a
collection from it.

**Personas:** 🌐 API · 🧪 QA

**Current state:** `scripts/gen-endpoint-inventory.ts` boots the app, calls `app.swagger()`, and
renders three artefacts (`INVENTORY.md`, `endpoints.graph.yaml`, `.mmd`). `--check` fails when any is
stale, and CI runs it in shard 1. The spec itself is discarded.

**Target state:** `docs/endpoints/openapi.json` is a fourth rendered artefact of the same generator,
covered by the same `--check`, deterministically serialised.

**Affected files (likely):** `scripts/gen-endpoint-inventory.ts`,
`scripts/endpoint-inventory/lib.ts`, `docs/endpoints/openapi.json` (new),
`test/unit/endpoint-inventory.test.ts`.

**Sub-tasks:**

- [ ] Render the spec with sorted keys and a trailing newline, so two runs on one tree are identical.
- [ ] Add it to the `--check` set.
- [ ] Confirm nothing environment-dependent leaks in — `servers[0].url` is
      `fastify.config.PUBLIC_APP_URL`, which differs between a developer's `.env` and CI.

**Acceptance Criteria (AC):**

1. **Given** `npm run gen:inventory`, **then** `docs/endpoints/openapi.json` is written and is
   byte-identical across two consecutive runs on the same tree.
2. **Given** a hand-edited spec file, **then** `gen:inventory:check` fails naming it.
3. 🔒 **Given** the committed spec, **then** it contains no secret, no real host beyond the declared
   servers, and no environment-specific value — the `servers` block is normalised to a placeholder so
   the artefact does not change when a developer's `.env` does.
4. **Given** a new endpoint, **then** the regenerated spec contains it, and the check fails until it
   is committed.

**Definition of Done (DoD):**

- [ ] ACs verified; AC1 by a test that renders twice and compares.
- [ ] The generator follows the conventions of its three existing outputs.
- [ ] No AI trace.

**Test notes:** the determinism assertion matters more than it looks — an unstable key order would
make T49.7's gate report a breaking change on every merge request.

**Risks / edge cases:** the file will be large. That is acceptable for a generated artefact nobody
hand-edits, and it is the price of #21 and #25 both being possible at all.

---

## T49.7 — The OpenAPI breaking-change gate (#21) `effort:M` · deps: T49.6

> 🔴 **This is a rule that constrains every branch in flight.** Announce it to the coordinator the
> moment it is committed, per §2 of the shared contract.

**Goal / why:** a field rename, a narrowed enum or a removed response code merges silently today and
is discovered by whichever consumer breaks first.

**Personas:** 🌐 API · 🧪 QA · 🔒 Security

**Current state:** nothing compares the generated spec to `main`. CI shard 1 runs `lint`,
`typecheck`, `build` and the two `gen:*:check`s (`.gitlab-ci.yml`, `test_job`, `parallel: 2`).

**Target state:** a `scripts/spec-diff/` comparator plus a shard-1 CI step that compares
`docs/endpoints/openapi.json` at the **merge base** against the branch, fails on a breaking change,
and passes with the change list still printed when the merge request carries `breaking-change`.

**Affected files (likely):** `scripts/spec-diff/*` (new), `package.json`, `.gitlab-ci.yml`,
`test/unit/spec-diff.test.ts` (new), `.gitlab/merge_request_templates/*` or `CONTRIBUTING.md`.

**Sub-tasks:**

- [ ] The comparator: taxonomy borrowed from oasdiff's `BREAKING-CHANGES.md` and cited in the source.
- [ ] `npm run spec:diff -- --base <ref>` reading the base copy via `git show <ref>:<path>`.
- [ ] CI step in shard 1, gated on `$CI_MERGE_REQUEST_DIFF_BASE_SHA` so it compares the merge base
      and not a stale artefact.
- [ ] The `breaking-change` label, created in the project with a description.
- [ ] Document the escape hatch where a contributor will see it.

**Acceptance Criteria (AC):**

1. **Given** an added optional response field or an added optional request property, **then** the
   gate passes — additive is not breaking. _(#21 AC1)_
2. **Given** any of: a removed response field, a renamed response field, a narrowed response enum, a
   **new required** request property, a widened request requirement, a removed response status, a
   removed operation, or a removed path — **then** the gate fails and the output names the **path**,
   the **operation** and the **change**, one line each. _(#21 AC2)_
3. **Given** the same branch with the `breaking-change` label, **then** the gate exits 0 **and still
   prints the change list**, so it is in the review record. _(#21 AC3)_
4. **Given** a branch that changes no route, **then** the step reads two files and exits; it does not
   boot the app and does not run the suite. _(#21 AC4)_
5. **Given** `main` has moved, **then** the comparison base is the merge base, not a cached artefact
   and not `origin/main`'s tip. _(#21 AC5)_
6. The job runs in **shard 1**, beside the checks that already run once. _(#21 AC6)_
7. **Given** a deliberate sabotage — rename one response field — **then** the gate fails and the
   message is legible without opening the diff. _(#21 AC7)_
8. **Given** a spec with an added enum **value** (a widening), **then** the gate passes for a
   response and **fails** for a request enum — the two directions are opposite and the comparator
   must not treat "enum changed" as one rule.
9. The comparator is unit-tested against hand-built spec pairs, one per rule, so the taxonomy is
   covered without needing a real branch.

**Definition of Done (DoD):**

- [ ] All ACs verified; AC7 by the sabotage routine — break, watch it fail, restore with
      `git checkout --` from a committed tree, `sha256sum` before and after.
- [ ] `.gitlab-ci.yml` carries the step in shard 1; **D49.3's justification is one line in the
      source**, and the deviation from "pinned by version" is stated in the merge request.
- [ ] The `breaking-change` label exists with a description.
- [ ] The escape hatch is documented where a contributor meets it.
- [ ] Coordinator told, the moment this commits.
- [ ] No AI trace.

**Test notes:** the unit tests are the real coverage — a table of `(before, after, expected verdict)`
triples, one row per rule in the taxonomy. The CI wiring is verified by AC7 on a real branch.

**Risks / edge cases:** false positives are the failure mode that gets a gate disabled. Every rule
must be conservative: when the comparator cannot classify a change it reports it as
**unclassified and non-blocking**, printed but not failing. A gate that cries wolf is worse than no
gate, and this is the deviation from oasdiff worth making deliberately.

---

## T49.8 — Rate-limit tiers, the report, and the structural gate (#26) `effort:L` · deps: none

> 🔴 **The second rule that constrains every branch in flight.** Announce on commit.

**Goal / why:** limits have been added where somebody thought of them. Nobody has seen the whole
picture. F-4 is what the whole picture turns out to be: **623 endpoints, all keyed by IP, 31 with a
bespoke number and no per-actor limiting anywhere.**

**Personas:** 🔒 Security · 🌐 API · 📊 Product · 🧪 QA

**Current state:** `src/plugins/rateLimit.plugin.ts` registers `@fastify/rate-limit` with
`max: RATE_LIMIT_MAX` (default 100) and `timeWindow: "1 minute"`, no `keyGenerator`, Redis-backed
outside tests. 31 routes override `config.rateLimit` with a bespoke `{max, timeWindow}`. `Retry-After`
appears nowhere in `src/` (F-3).

**Target state:** five named tiers with a `keyBy`; a tier derived for every endpoint and declared
only where the derivation is wrong (D49.4); the tier on the operation as `x-rate-limit-tier`; a
generated report; and a structural test that a new endpoint cannot slip past.

**Affected files (likely):** `src/config/rate-limit-tiers.ts` (new),
`src/plugins/rateLimit.plugin.ts`, `scripts/endpoint-inventory/lib.ts`,
`scripts/gen-endpoint-inventory.ts`, `docs/endpoints/RATE-LIMITS.md` (new),
`test/endpoint/_meta/rate-limit-policy.test.ts` (new), `test/integration/rate-limit-tiers.test.ts`
(new).

**Sub-tasks:**

- [ ] Declare the five tiers with `max`, `timeWindow`, `keyBy`, and a doc comment per tier carrying
      the reasoning — `public-unauthenticated` (IP), `authenticated-read` (actor),
      `authenticated-write` (actor), `metered` (actor), `webhook` (source/signature).
- [ ] `METERED_ENDPOINTS` — the declared list, one line and one reason each: payments, refunds, SMS,
      push, translation, assist actions, export.
- [ ] Derive the other four from the operation's `auth` and method; apply the tier's limit in an
      `onRoute` hook unless the route declares a stricter bespoke one.
- [ ] Copy the effective tier onto the operation as `x-rate-limit-tier`, exactly as `x-permission` is
      copied in `src/plugins/auth.plugin.ts`.
- [ ] Render `docs/endpoints/RATE-LIMITS.md` from the spec, in the same generator, under the same
      `--check`.
- [ ] The structural test walking the spec, with an allow-list carrying reasons **and** a staleness
      assertion.
- [ ] One 429 test **per tier**, not per endpoint.

**Acceptance Criteria (AC):**

1. A generated report lists **every** endpoint in the inventory with its effective limit, its actor
   kinds, and whether the key is per-IP, per-actor or absent. _(#26 AC1)_
2. 🔒 Every endpoint that **enumerates** — any list, any search, any lookup by identifier — carries a
   limit, or appears in the report's explicit allow-list **with a reason**. _(#26 AC2)_
3. 🔒 Every endpoint that **spends money or a provider quota** carries a limit, and the report shows
   it. An unlimited metered call fails the test. _(#26 AC3)_
4. 🔒 Every **unauthenticated** endpoint carries a per-IP limit. _(#26 AC4)_
5. **Given** an endpoint added with no tier, **then** a check fails unless it is in the allow-list
   with a reason — by construction, not by review. _(#26 AC5)_
6. Every endpoint maps to **exactly one** of the five tiers; the report makes any surviving bespoke
   number visible as its own column. _(#26 AC6)_
7. **Given** a limit is hit, **then** the response is `429` carrying the project's standard error
   envelope **and** a `Retry-After` header, asserted **once per tier**. _(#26 AC7)_ — F-3 says this
   is currently unasserted and possibly absent; establish the ground truth first, then make it true.
8. The report is committed and regenerable, so the next review is a diff. _(#26 AC8)_
9. **Given** an allow-list entry naming an endpoint that no longer exists, **then** the test fails —
   the allow-list cannot rot into a list of excuses.
10. 🔒 **Given** the new per-actor keying, **then** an unauthenticated caller still keys by IP and
    cannot consume an actor's bucket by guessing an id.
11. **No endpoint's effective limit becomes looser** than it is today, except where loosening is the
    stated fix (per-actor keying on authenticated reads). Every tightening is listed in the merge
    request.

**Definition of Done (DoD):**

- [ ] The three 🔒 ACs verified by the structural test that walks the inventory.
- [ ] The tier vocabulary and the allow-list live in **one** declared place with doc comments
      carrying the reasoning.
- [ ] The report is checked in shard 1 alongside `gen:inventory:check`.
- [ ] Sabotage: add an endpoint with no tier and no allow-list entry, watch the test fail naming it;
      remove a metered declaration, watch AC3 fail. Restore from a committed tree.
- [ ] Coordinator told, the moment this commits, **with the tier vocabulary**, so M50 and M51 can
      answer the one question it asks of them.
- [ ] No AI trace.

**Test notes:** AC7's per-tier test must burst against a **real** limiter — the in-memory store is
what tests use, which is fine, but the assertion is on the response, not on a counter. Beware the
existing suites that already work around the global 100/minute (`test/endpoint/admin/redirects.test.ts`
raises it deliberately); a tightening that breaks them is a real finding about the tier, not a test
to patch.

**Risks / edge cases:** ⚠️ **the highest-risk task in the milestone.** Changing limits on 623
endpoints can turn a green suite red for reasons unrelated to the change under test, and can turn a
working deployment into a throttled one. Mitigations: AC11 (nothing loosens unintentionally, nothing
tightens unlisted); tier numbers set at or above today's effective limits except where the point is
to be stricter; the 31 bespoke numbers **kept** where they are deliberately stricter than their tier
(the OTP endpoints) and folded in where they are not, each with its disposition in the report.

---

## T49.9 — Dispositions for what the pass finds unprotected `effort:S` · deps: T49.8

**Goal / why:** #26's DoD is explicit — _a finding without a disposition is not done_.

**Personas:** 🔒 Security · 📊 Product

**Sub-tasks:**

- [ ] Walk the report's gap list.
- [ ] Fix in this milestone anything that is a tier assignment.
- [ ] Open a `type::bug` or `type::idea` issue, with a **stated risk**, for anything that needs work
      beyond a tier — and link it from the report.

**Acceptance Criteria (AC):**

1. Every endpoint the pass finds unprotected is either fixed here or carries an issue number in the
   report with the risk written out.
2. **Given** the report, **then** it contains no row whose disposition column is empty.
3. The metered surface specifically has **no** unlimited member — per the owner's metered-provider
   policy, which deliberately has no hard spend ceiling and therefore depends entirely on the metered
   surface being limited and visible. An unlimited metered call is a bug, not a finding.

**Definition of Done (DoD):**

- [ ] AC2 verified by the report generator itself — an empty disposition fails the check.
- [ ] Issues opened are linked in the merge request.
- [ ] No AI trace.

---

## T49.10 — The generated API collection (#25) `effort:M` · deps: T49.6

**Goal / why:** several hundred endpoints and six actor kinds. Every manual check today means writing
the request, minting a token and remembering which header carries it — which is why manual checks get
skipped.

**Personas:** 🎨 Admin experience · 🧪 QA · 🔒 Security

**Current state:** nothing. No collection, no generator.

**Target state:** `npm run gen:collection` emits a Bruno collection under `docs/endpoints/collection/`
from `openapi.json` plus the endpoint manifest, grouped by the manifest's own areas, with a staleness
check in shard 1.

**Affected files (likely):** `scripts/gen-collection.ts` (new), `docs/endpoints/collection/**` (new),
`package.json`, `.gitlab-ci.yml`, `test/unit/gen-collection.test.ts` (new).

**Sub-tasks:**

- [ ] The generator, beside the existing `gen:*` scripts and following their conventions.
- [ ] An environment file with the base URL and one variable per actor kind — **placeholders only**.
- [ ] Path parameters as named variables with example values drawn from the spec.
- [ ] The auth header per request taken from the manifest's actor kind, not guessed.
- [ ] The secret-scanning test.
- [ ] `gen:collection:check` in shard 1.

**Acceptance Criteria (AC):**

1. **Given** `npm run gen:collection`, **then** a collection covering **every** endpoint the
   inventory knows about is written; a missing endpoint fails the check. _(#25 AC1)_
2. **Given** the collection, **then** it carries an environment with the base URL and one variable
   per actor token, and **no token value is committed** — placeholders only. _(#25 AC2)_
3. 🔒 **Given** the committed collection, **then** a test asserts it contains no secret, no real
   email and no production host. The generator's output is a disclosure surface. _(#25 AC3)_
4. **Given** an endpoint with path parameters, **then** they are named variables with example values
   from the spec, never hard-coded ids. _(#25 AC4)_
5. **Given** an endpoint requiring authentication, **then** the request carries the correct auth
   header for that endpoint's actor kind, taken from the manifest. _(#25 AC5)_
6. **Given** a new endpoint merges, **then** regenerating produces a collection containing it, and
   CI fails on a stale committed copy. _(#25 AC6)_
7. Requests are grouped by the manifest's areas, so the collection is navigable. _(#25 AC7)_
8. Two consecutive generations on one tree are byte-identical.

**Definition of Done (DoD):**

- [ ] All ACs verified; AC3 by a scanning test that runs in the normal suite.
- [ ] **D49.5 recorded in one line** with its reason.
- [ ] `package.json` carries the script; the staleness check runs in shard 1.
- [ ] Sabotage: plant a fake token in the environment file, watch AC3 fail. Restore from a committed
      tree.
- [ ] No AI trace.

**Test notes:** AC3's scanner must look for the shapes, not for a list of known strings — an
`@`-bearing address, a `Bearer` followed by anything long, a non-placeholder host.

**Risks / edge cases:** 623 request files is a large tree. It is generated and checked, so it is a
diff nobody reads by hand — which is the argument for Bruno's format rather than against it.

---

## T49.11 — Sparse fieldsets: the spike (#561) `effort:S` · deps: none · **time-boxed to one session**

**Goal / why:** the answer today is neither yes nor no, and an un-made decision reads identically to
an oversight. The deliverable is a **decision**, not an endpoint.

**Personas:** 🌐 API · 📊 Product · 🔒 Security

**Sub-tasks:**

- [ ] Measure one real over-fetch: bytes and query cost for the admin entry list at a hypothetical
      `view=card` versus today's mapper output. A number, not an adjective.
- [ ] Re-read the six executable API rules and state which the decision bends.
- [ ] Write `docs/decisions/D-001-sparse-fieldsets.md`, linked from the API contract standards, with
      an author and a date.

**Acceptance Criteria (AC):**

1. The decision names exactly one of the three options and gives the reasoning and the rejected
   alternatives. _(#561 AC1)_
2. It states what happens to `include`-style relation loading — the same question one level down, and
   where Quark's `load_with` did the most damage. _(#561 AC2)_
3. If the answer is **named views**, it fixes the closed vocabulary, says how a view is declared
   beside the list contract, and says how OpenAPI advertises it. _(#561 AC3)_
4. If the answer is **no**, it names the alternative a future consumer uses instead. _(#561 AC4)_
5. At least one real over-fetch is **quantified** — bytes and query cost — so "a list pays for detail
   nobody renders" is a number. _(#561 AC5)_
6. 🔒 It states how the chosen shape keeps #544's property that no client string reaches `orderBy` or
   a column name, and how a per-request response shape stays covered by tests. _(#561 AC6)_
7. Time-boxed to one working session; on overrun it lands the decision it has **with the open
   questions named**. _(#561 AC7, owner)_

**Definition of Done (DoD):**

- [ ] The document exists, is linked, and names its author and date.
- [ ] The six executable rules are re-read and the decision says which it bends and why.
- [ ] If yes-bounded, a follow-up issue with a full breakdown is opened in the same pass; if no, #561
      closes and the reasoning stands.
- [ ] **No implementation lands under this issue.** A spike that quietly ships code is not a spike.
- [ ] No AI trace.

**Expected direction (not a pre-judgement — stated so the owner can redirect early):** option **2,
named views**, on the strength of three independent sources agreeing — JSON:API's own tracker
([#207](https://github.com/json-api/json-api/issues/207)) arguing sparse fieldsets are more granular
than the need; Google AIP-157 naming view enumerations as the alternative and warning that partial
response as a default degrades declarative clients; and the Quark precedent showing where the general
answer ends up (654 resources, 166 slots on one model, `load_with`). If the measurement in AC5 comes
back small, **option 1 — no, deliberately — becomes the honest answer** and the spike says so.

---

## T49.12 — Rebase onto the settled `main`, re-tier the arrivals, open the MR `effort:M` · deps: all

> 🔴 Runs **after the coordinator says M50 and M51 have landed.** Budget for it: it is real work.

**Goal / why:** #21 and #26 both constrain endpoints the other two lanes wrote during this round. If
this branch merged first they would go red for something they could not have known about — the exact
failure that cost a cycle on 2026-09-02.

**Sub-tasks:**

- [ ] `git fetch origin && git rebase origin/main`.
- [ ] Regenerate every generated artefact rather than hand-merging any of them —
      `gen:inventory`, `gen:bundles`, `gen:collection`.
- [ ] Bring **every endpoint that arrived during the round** into the tier declarations: derive what
      derives, and ask the one question of each new endpoint — _does it spend money or a provider
      quota?_ M50's refund and payment surfaces and M51's SMS/push sends are the expected `metered`
      arrivals.
- [ ] Re-run the breaking-change gate against the **settled** spec, and classify anything it reports.
- [ ] Reconcile any pinned count another lane also changed — **do not add my `+1` to theirs**.
- [ ] Full gate, unpiped, exit codes read.
- [ ] Push (asking first), open the merge request, `Closes #558 #560 #561 #21 #25 #26`.

**Acceptance Criteria (AC):**

1. **Given** the rebase, **then** the full gate is green with its exit code read — a conflict-free
   rebase is not proof of correctness.
2. **Given** every endpoint added by M50 and M51, **then** each maps to exactly one tier, and every
   metered one is declared metered.
3. **Given** the breaking-change gate against the settled spec, **then** either it passes, or every
   change it reports is classified and stated in the merge request.
4. **Given** any pinned count that both this lane and another changed, **then** the reconciliation is
   stated with all three values — mine, theirs, and the merged one.
5. The merge request links the epic and all six sub-task issues with `Closes` lines, and its
   description is proportional to the change.

**Definition of Done (DoD):**

- [ ] Gate green, numbers in the report, test-count delta stated.
- [ ] Every registry touched is listed.
- [ ] `node scripts/gitlab/issue-status.mjs review …` run for all six issues.
- [ ] **Do not merge.** Push, open, report, stop.

---

## 🔔 Notifications sweep

Run per the breakdown skill's notifications lens, task by task. **Explicit decision: M49 sends no
notification, to anyone, anywhere.** Reasons, so the decision is a decision rather than an omission:

- #558, #560, #561 add **read** dimensions and a document. Nothing changes state, so there is no
  state change to announce.
- #21, #25, #26 are **build-time and CI** governance. Their audience is a merge request pipeline,
  which already reports; a notification would be a second channel for the same fact.
- The one arguable case is #26 — "a tier's limit is being hit repeatedly" is an ops signal. It is
  **deliberately out of scope**: the metered-provider policy already owns the two alerts for
  provider spend, and adding a third alert path here would put an ops signal in the lane that is
  least able to test it. Recorded as **IDEA-49.4** below.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-49.1: Filter cases by their assigned officer.** `Case.assignedToId` is the officer, distinct
  from `Case.userId` (the customer who owns the case). "What is on my desk" and "what is on hers" are
  the natural supervisory questions for a case queue, and T49.5 deliberately does not answer them —
  conflating assignee with owner would be exactly the kind of quiet second meaning #560 is trying to
  remove. · suggested: a follow-up to M49 or the next case milestone · effort S
- **IDEA-49.2: `RateLimit` / `RateLimit-Policy` response headers.** The IETF draft
  (`draft-ietf-httpapi-ratelimit-headers-11`) defines them, and once T49.8's tiers exist the values
  are known and free to emit. Deliberately not now: the draft is not an RFC, and shipping a field
  whose spelling may change is a contract we would have to break. · suggested: whenever the draft
  reaches RFC · effort S
- **IDEA-49.3: A `?view=` vocabulary, if T49.11 lands on option 2.** Opened by the spike itself per
  #561's DoD, not by this list. · effort M
- **IDEA-49.4: Alert on sustained 429s per tier.** Once every endpoint has a tier, "this tier is
  being refused a lot" is a cheap and meaningful ops signal — a tier hitting its ceiling constantly
  means either the ceiling is wrong or something is abusing it, and today nobody would know either
  way. · suggested: an ops milestone · effort S
- **IDEA-49.5: Retire the bespoke per-route numbers that survive T49.8.** The 31 hand-set
  `config.rateLimit` blocks are the smell #26 exists to make visible. T49.8 folds in the ones that
  are not deliberately stricter; the survivors should each get a tier of their own or lose their
  number. · suggested: after the report has been read once in anger · effort S

---

## Risks & open questions

**R-0 — this worktree is not provisioned, and the provisioning script cannot run from inside it.**
`<worktree>` has no `.env`
and no `node_modules`. `scripts/worktree/new.sh` creates `../qc-wt<n>` and must run from the main
checkout, which this session is instructed not to enter. **Proposed resolution:** provision _this_
worktree in place — `npm ci`, then its own `qc_wt1` / `qc_wt1_test` databases via
`scripts/worktree/db.mjs`, its own Redis container on `:6386`, an `.env` written here, and then the
isolation self-test (`test/harness/worker-isolation.test.ts`) run and **required to pass** before the
suite is ever run. The self-test is the part that matters; without it a worktree can silently
truncate another checkout's tables. Confirm the worktree number so the three R5 lanes do not collide
on databases or Redis ports.

**R-1 — F-1, the bundle block collision.** Blocks nothing here; blocks M50. Coordinator's call.

**R-2 — T49.8 is the risky one.** Changing limits across 623 endpoints can redden the suite for
reasons unrelated to the change and can throttle a working deployment. Mitigated by AC11 and by
keeping the 31 deliberately-stricter bespoke numbers, but it is the task most likely to overrun.

**R-3 — D49.1 produces a very large one-time spec diff.** 53 contracts each gaining two properties.
It lands before T49.7's gate exists, which is deliberate; if the order slips, the gate will report
its own milestone's change and someone will be tempted to label it away.

**R-4 — pinned counts.** T49.4 shrinks `SUPER_ADMIN_CAPABILITIES` by one; T49.2 raises the contract
matcher's floor. Both are escalations under the registry protocol, reported with old and new values,
never silently reconciled after a rebase.

**R-5 — the spike may overrun.** #561 is time-boxed by owner decision to one session. If AC5's
measurement turns out to need a benchmark harness rather than a byte count, the decision lands with
that named as an open question rather than the session being extended.

### Open questions for the owner / coordinator

1. **F-1** — confirm the bundle block reassignment (M49: none; M50 → `130`–`134`; M51 → `135`–`139`).
2. **R-0** — confirm the worktree number and the provision-in-place approach.
3. **D49.3** — confirm the in-house comparator for #21, which deviates from that issue's DoD line
   "the tool used is pinned by version".
4. **D49.1** — confirm that `ids`/`notIds` arrive on **all** contracts by default rather than
   opt-in.
