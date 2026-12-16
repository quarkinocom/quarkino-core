# #544 — List filtering and sorting (task breakdown)

> **Not a milestone.** This sits with #530 (strict request validation), #531 (pagination) and #532
> (the contract audit) as pre-milestone API-contract work: the owner's instruction on 2026-08-25 was
> to take it immediately after M33, _"چون هرچی که پیش بریم بیشتر درگیرمون می‌کنه"_ — every list
> endpoint added before the fix is one more to retrofit, and retrofitting a filter is a breaking
> change once a client depends on the shape.

## Recap

**From:** every list is ordered by whatever its repository hard-codes, and 43 of them accept
pagination and nothing else.
**To:** a shared, declared filter contract — the way `resolvePage`/`pageMeta` is shared — with a
structural test that fails when a new list ships without one.
**Effort:** L · **Deps:** none (#531 landed 2026-08-22).

## Measured, 2026-08-25 (after M33)

| Measure                                                                            | Count                                                |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Response schemas returning a top-level array                                       | **100**                                              |
| …of those, paginated list views (rest are exempt non-lists)                        | **59**                                               |
| List-query schemas that declare their own dimensions                               | **16**                                               |
| Call sites reusing `paginationQuerySchema` wholesale — pagination and nothing else | **43**                                               |
| Paginated list-query schemas accepting `sort`                                      | **1 of 33** (`productQuerySchema`, public catalog)   |
| …accepting a date range                                                            | **2 of 33** (`rateQuerySchema`, `reportQuerySchema`) |
| …accepting free-text `q`                                                           | **5 of 33**                                          |

> The issue's original figures (86 arrays / 8 query schemas) were measured with a narrower regex
> before M33 landed. The table above supersedes them; the conclusion is unchanged and slightly
> sharper — **43 lists take pagination and literally nothing else**, because they reuse the generic
> pagination-only schema rather than declaring anything.

### The one endpoint that already has a date range has two defects

`adminTransactionListQuerySchema` declares `createdFrom`/`createdTo` as `{ type: "string" }` — no
`format`, no validation — and `payment-transaction-admin.service.ts` parses them with `new Date()`.

1. **A whole day disappears.** `createdTo=2026-08-25` parses to `2026-08-25T00:00:00.000Z` and the
   repository compares with `lte`, so a transaction at 14:30 that day is outside the range. Verified.
2. **An unparseable date is silently ignored.** `parseDate` returns `undefined` for `"tuesday"`, the
   filter is dropped, and the caller gets **200 with unfiltered rows**. Verified. This is #531's
   failure mode exactly: it looks like success and the data is wrong.

Both are fixed by the contract below rather than in place, since the contract is where date parsing
stops being per-endpoint.

## Entry criteria

- #531's pagination helper and its structural test exist and are green. ✅
- M33 merged, so `organizationId` narrowing is already in the `where` these filters extend. ✅

## Status: DONE (2026-08-25)

All five tasks shipped. **62 → 0**: every paginated list in the API declares what
it can be sorted and bounded by, or is recorded as not a filterable grid.

**What the rule caught that review would not have.** Three latent 500s, each
advertised by a schema and unreachable by any existing test — a contract may
only name columns its model actually has, and the guard that checks this found
`Coupon.expiresAt` and `ShippingRate.createdAt` within seconds of being written,
both introduced by this task's own earlier batches. `Currency` found the fourth
the hard way: its key is `code`, it has no `id`, and the default tiebreaker
ordered by a column that is not there.

**What the burn-down was actually made of.** Not 62 missing filters: 11 lists
that are not grids (reports, the storefront, the semantic catalogue sort), and
51 that could not be sorted at all. Fourteen of them were still hand-rolling
`Math.min(Math.max(pageSize ?? 20, 1), 100)` — #531 stragglers that never
adopted its helper, removed as a side effect of routing through the contract.

## Exit criteria (the DoD)

- [x] A list's sort, date ranges and dimensions are **declared once** and consumed by BOTH the route
      schema and the query resolver, so the OpenAPI document and the runtime cannot disagree.
- [x] A sort value outside its allow-list is a **400**, never a column name reaching `orderBy`.
- [x] `total` is computed from the **same `where`** as the rows, structurally — not by convention.
- [x] Every paginated list either declares a contract or is exempt **with a written reason**.
- [x] Ordering is stable across page boundaries — proven by fetching page 2 and checking it continues
      page 1, not by inspecting one page.
- [x] Green gate; no AI trace.

## Task order

```
T544.1 (contract + helpers)
   └─→ T544.2 (structural rule, ratcheted)
          └─→ T544.3 (the six lists the panel needs) ─→ T544.4 (burn the ratchet to 0)
   └─→ T544.5 (the transaction date defects — independent, can run in parallel with T544.3)
```

---

### T544.1 — The list-query contract `effort:M` · deps: none

**Goal / why:** One declaration per resource that produces the route's query schema AND the resolver.
Two sources of truth is how the OpenAPI document ends up describing filters the runtime ignores —
which is worse than no filters, because a client builds against it.

**Personas:** 🔒 Security · 📐 API · 📊 Product

**Current state:** `src/utils/pagination.ts` gives `resolvePage`/`pageMeta`; `common.schemas.ts` gives
`paginationQueryProperties`. Filtering has no equivalent — each list hand-rolls its `where`, and
`payment-transaction.repository.ts` is the richest example at ~40 lines of manual `gte`/`lte`
assembly.

**Target state:** `src/utils/list-query.ts` beside `pagination.ts`, plus schema builders in
`common.schemas.ts`. A resource declares:

```ts
export const orderListContract = defineListContract({
  sortable: { createdAt: "createdAt", total: "totalCents", number: "orderNumber" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "paidAt"],
});
```

…and gets `orderListContract.queryProperties` (spread into the route schema) and
`orderListContract.resolve(query)` → `{ where, orderBy, skip, take }`.

**Affected files:** `src/utils/list-query.ts` (new), `src/models/common.schemas.ts`,
`src/utils/pagination.ts` (unchanged; the contract composes it).

**Sub-tasks:**

- [ ] `defineListContract` — the declaration, frozen at module load, throwing on a malformed one so a
      developer mistake surfaces at boot rather than on an admin's grid (the `defineWidget` precedent).
- [ ] Sort parsing: `-field` for descending, allow-list lookup, 400 on a miss.
- [ ] **A unique tiebreaker appended to every sort**, always.
- [ ] Date-range resolution with one documented boundary rule.
- [ ] Schema builders that emit the same allow-list as an `enum`, so the OpenAPI document states it.

**Acceptance Criteria:**

1. Given a contract declaring `sortable: { createdAt, total }`, when a client sends `sort=-total`,
   then `resolve()` returns `orderBy: [{ totalCents: "desc" }, { id: "desc" }]`.
2. Given `sort=totalCents` (the **column** name rather than the declared **alias**), then 400 — the
   client vocabulary and the column vocabulary are deliberately different, so a column name is never
   a valid input even by accident.
3. Given `sort=id; DROP TABLE`, then 400, and no part of the string reaches Prisma.
4. Given no `sort`, then the contract's `defaultSort` applies, and it is still tiebroken.
5. Given a date range, then `from` is **inclusive** and `to` is **exclusive** (`gte`/`lt`), so
   `to=2026-08-25` means "up to the end of 2026-08-24" and a date-only `to` can never silently
   swallow or drop a day. The property description says so.
6. Given an unparseable date, then **400** — never a silently dropped filter.
7. Given a contract, then its `queryProperties` declare `sort` as an `enum` of exactly the declared
   aliases (both directions), so the OpenAPI document is the allow-list.
8. Given `resolve()`, then the returned `where` is a single object the caller passes to both
   `findMany` and `count`; the helper never returns two.

**DoD:** unit tests for every AC including the injection attempt and the boundary; `resolve()` is
pure (no DB, no clock beyond an injected `now`); 🔒 the allow-list is the only path to `orderBy`.

**Test notes:** the tiebreaker is the subtle one — assert it is appended even when the caller sorts by
a unique column, because "this column happens to be unique" is not a property the helper can know.

**Risks:** the allow-list **is** the security boundary. A column name is not a bound parameter, so a
client string reaching `orderBy` is an injection surface even through Prisma.

---

### T544.2 — The structural rule `effort:S` · deps: T544.1

**Goal / why:** A helper only makes the right thing available. #531 stayed done because
`list-pagination-contract.test.ts` fails when a new list forgets — and M33 T33.5c just demonstrated
what a rule with a blind spot is worth: it reported zero for weeks while never looking at six of
fifteen models.

**Target state:** the same file gains a second rule — a paginated list response must have a resource
that declares a list contract, or name itself in an exemption map WITH the reason.

**Acceptance Criteria:**

1. Given a paginated list response whose resource declares no contract, then the test fails naming
   the file and schema.
2. Given a list that is genuinely undimensioned (a two-row registry), then it is exempt with a
   reason, and a stale exemption fails the run.
3. Given the rule, then it is **proved against a fixture that breaks it** — added and asserted, the
   way T33.5c's rule is, so the rule cannot pass vacuously.
4. The rule is ratcheted at the measured starting count and the number may only fall.

**DoD:** the ratchet number is recorded in the test with the burn-down; the non-vacuity assertion
pins the corpus size rather than a weak `> 4`.

**Risks:** the T33.5b lesson — a rule that resolves its corpus by naming convention will silently skip
whatever does not match. This one enumerates schemas, which is the corpus it is about.

---

### T544.3 — The six lists the panel actually needs `effort:M` · deps: T544.2

**Goal / why:** Adopt the contract where it is worth the most first, so the panel can build a real
filter bar before the long tail is done.

**Target:** orders, entries, users, form submissions, media, audit logs.

**Acceptance Criteria:**

1. Given the admin order list, when sorted by total descending and paged, then **page 2 continues
   page 1** — asserted by fetching both and checking the sequence, never by inspecting one page.
2. Given a filtered list, then `total` counts the filtered set, not the table.
3. Given the organisation narrowing from M33, then it composes with the filter rather than being
   overwritten — a filtered list is still one organisation's.
4. Given each adopted list, then its OpenAPI parameters name its sorts and ranges.

**DoD:** each of the six has an integration test crossing a page boundary under a non-default sort.

**Risks:** an `ORDER BY` on an unindexed column at 50 000 rows. Record a query plan per adopted sort,
with the counterfactual, as T33.5b did — a plan showing an index _can_ be used proves nothing alone.

---

### T544.4 — Burn the ratchet to zero `effort:M` · deps: T544.3

Adopt or exempt every remaining paginated list; restore the rule to an equality assertion. Each
exemption states why the list has no dimensions worth declaring.

---

### T544.5 — The transaction date defects `effort:S` · deps: T544.1

**Goal / why:** The two verified defects above are live today and independent of the rollout.

**Acceptance Criteria:**

1. Given `createdTo=2026-08-25`, then a transaction at `2026-08-25T14:30:00Z` **is** included.
2. Given `createdTo=tuesday`, then **400**, not a 200 with unfiltered rows.
3. A regression test pins both, and fails against today's code.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-544.1 — Cursor pagination for deep lists** · `common.schemas.ts` already records the
  offset-vs-cursor decision and why offset won (a grid wants "page 3 of 771"). A sorted, filtered list
  makes cursors cheaper to add later for the few lists that are genuinely deep · target: when a list
  demonstrably hurts · S.
- **IDEA-544.2 — Saved views consume the contract** · `saved-view.service.ts` stores a filter blob
  today with nothing validating it against what the resource accepts. Once a resource declares its
  filters, a saved view can be validated at save time rather than failing at read time · target:
  follow-up · S.
- **IDEA-544.3 — `q` as a declared capability** · five lists have free-text `q` with per-endpoint
  semantics. Declaring which columns `q` searches would make it one behaviour instead of five ·
  target: with T544.4 · M.

## Risks & open questions

1. **Open question — is `sort` one parameter or many?** `sort=-createdAt` (single, with `-` for
   descending) is proposed: it is what the one existing implementation uses, it fits an `enum`
   cleanly, and multi-column sorting has no requested use case. Multi-sort would need
   `sort=-total,name` and a different schema shape. **Recommend single; confirm.**
2. **Open question — does adopting a filter on an existing list break the client repo?** Adding an
   optional parameter is backward compatible, but `additionalProperties: false` means the client
   currently gets a 400 for anything it invents, so no client can already be sending these. Adding is
   safe; the risk is only if a default sort **changes an existing list's order**. Proposal: every
   adopted list keeps its current hard-coded order as its `defaultSort`, so adoption changes nothing
   until a client asks. **Recommend; confirm.**
3. **The tiebreaker changes existing output.** Appending `id` to today's `createdAt desc` reorders
   rows that share a timestamp. That is a fix, not a regression — those rows were previously in
   whatever order the planner chose, differently per page — but it will show up as a diff in any
   snapshot test that recorded the old order.
