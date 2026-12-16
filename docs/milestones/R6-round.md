# Round 6 — the round brief

Five lanes: **M53** (test-suite economics), **M55** (pricing history, coupon rulebooks and demand
signals), **M56** (operator safety and data hygiene), **M68** (the round-5 correctness tail) and
**M57** (import/export follow-ups).

| lane    | brief                                 | subsystem                           |
| ------- | ------------------------------------- | ----------------------------------- |
| **M53** | `R6-A-m53-test-suite-economics.md`    | the test harness — **merges first** |
| **M55** | `R6-B-m55-pricing-history.md`         | catalog, pricing, coupons, reports  |
| **M56** | `R6-C-m56-operator-safety.md`         | retention, media, the export gate   |
| **M68** | `R6-D-m68-correctness-tail.md`        | payments, orders, notifications     |
| **M57** | `R6-E-m57-import-export-followups.md` | the transfer engine                 |

Five disjoint subsystems. The collisions worth knowing are at the bottom of this file.

**Read `docs/milestones/lane-contract.md` first.** It carries every standing rule and it is not
short, because none of it is theory. This file carries only what is true of _this_ round.

## 🔴 M53 merges FIRST, and that is the mirror of last round

Round 5 had M49 merge **last**, because it added rules about what other code may look like. **M53
merges first, because it changes the instrument that judges code.** A lane that rebases onto a fixed
harness is fine; a lane whose harness moves under it mid-flight is not.

**A consequence M55 and M56 must expect: M53 landing may turn your tests red.** `resetDatabase()`
gets stricter, so rows that were leaking between tests stop leaking, and an assertion that was
passing because of a neighbour's leftovers will start failing. **That reddening is a finding, not a
regression.** Better during the round than after it. When it happens, read the test rather than the
harness — and tell the coordinator, because it is evidence for #684's acceptance criteria.

## What M53's MR 1 changes under you — read this before you start

M53's harness half lands before you begin. Three of its changes are **rules that constrain code you
have not written yet**, so meet them here rather than at merge:

1. **`resetDatabase()` now truncates every table in the `public` schema bar two**, derived from
   `pg_class` rather than a hand-written list. The emptied set is **unchanged today at 180 tables**,
   so nothing reddens from this alone. What changes: **a table you add with no foreign key is now
   emptied**, where before it would have survived every reset and silently polluted a neighbour.
2. **`clearMocks: true` is on.** A test that reads a neighbouring case's enqueue starts failing. The
   full suite at merge time says none was doing that — **but your branch was not in that
   measurement.** If a queue assertion of yours goes red after you rebase, it was reading somebody
   else's call, and the red is the finding.
3. **The organisation-scope registry is stricter in two ways and its corpus is wider.** Rule A: a
   narrowing may arrive as a parameter. **Rule B: whoever built that parameter must actually have put
   the organisation in it** — seven `scopedQuery` call sites, all seven now pass. And the scan no
   longer skips files that read through a **transaction client**, which is where seven unexamined
   reads were hiding. **If you add a repository read of a scoped model through `context.tx`, you meet
   a rule that did not exist when this brief was written.**

## Block allocations — assigned 2026-09-02 at dispatch, derived from `bundle-map.ts`

**Derived from `scripts/endpoint-inventory/bundle-map.ts`, which is where bundles are actually
declared** — not from a grep over `test/endpoint`, which is how the previous round handed two lanes
blocks that were already spent. Highest declared id is `T30.136`; `137`–`139` are permanently in
`SKIPPED_BY_BLOCK_ALLOCATION`. First free id is **140**.

| lane          | bundle ids               | migrations        | database | Redis |
| ------------- | ------------------------ | ----------------- | -------- | ----- |
| M53 (running) | none — adds no endpoints | `20260903100000`+ | `qc_r6a` | 6394  |
| **M55**       | `T30.140`–`T30.144`      | `20260903200000`+ | `qc_r6b` | 6395  |
| **M56**       | `T30.145`–`T30.149`      | `20260903300000`+ | `qc_r6c` | 6396  |
| **M68**       | `T30.150`–`T30.154`      | `20260903400000`+ | `qc_r6d` | 6397  |
| **M57**       | `T30.155`–`T30.159`      | `20260903500000`+ | `qc_r6e` | 6398  |

`RESERVED_BY_ANOTHER_LANE` is **empty** at dispatch — the resting state. Refill it only if you need to
explain a gap below your own block, and put your unused tail in `SKIPPED_BY_BLOCK_ALLOCATION`
together and last, once the count is real.

**Provision in place** — do not run `scripts/worktree/new.sh`, which creates `../qc-wt<n>` from the
main checkout:

```
node scripts/worktree/db.mjs create <db> <db>_test
docker run -d --name <db>-redis -p <port>:6379 redis:7-alpine
```

Then **run `test/harness/worker-isolation.test.ts` and require it to pass before the suite ever
runs.** A worktree that silently truncates another checkout's tables is the failure that costs a day.

## Owner decisions already taken — do not re-open these

| issue    | decision                                                                                                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **#429** | Price-drop and back-in-stock alerts are **transactional**, not marketing. The person put the item in their own list and asked for exactly this news. No marketing consent; turning it off is done from the list itself.                                                  |
| **#556** | Price history is a **periodic aggregate** — min, max, open, close per entry per currency per period — not a change log. `ChangeRecord` already answers _who changed it and when_; a second audit log would restate it.                                                   |
| **#379** | The export quota is a **soft ceiling**: past the threshold it alerts the admin inbox and records in the audit log, and **does not block**. Consistent with the metered-provider policy, which deliberately has no hard ceiling — the control is visibility, not refusal. |

## What is on `main` that was not there last round

M42's import engine merged, and round 5 will have merged M49, M50 and M51 before you start:

- **Rate-limit tiers on all 623 endpoints** (M49). A new endpoint is tiered automatically from its
  auth class and method. The one question it asks: **does this endpoint spend money or a provider
  quota?** If so, add it to `METERED_ENDPOINTS` with a one-line reason. That file carries a
  **pinned count** — report it with both values.
- **An OpenAPI breaking-change gate** on merge-request pipelines. It fails an MR that removes a path,
  operation, response status or response field; adds a required request property; makes a property
  required; **adds** a value to a response enum; or **removes** one from a request enum. The escape
  hatch is the `breaking-change` label, which still prints the list.
- **`test/helpers/db-snapshot.ts`** — a `sum(xmin)` + `count(*)` snapshot for "this wrote nothing".
  Prefer asserting over the **specific rows** the thing under test would touch; the snapshot is the
  fallback when you cannot name them.
- **An order effect ledger, refund attempts, and a close/reopen boundary** (M50). **Notification
  groups, per-user preferences and delivery receipts** (M51).

## The round's own hazards

**M53 and M55 both touch reporting.** M53's #10 is a commerce capstone that exercises the report
path; M55 adds a price-history report. Different files, but if either changes a shared report helper,
announce it.

**M55 and M56 both touch `retention/policy.ts`.** M55's aggregate needs a retention class; M56's
dry-run reads the whole registry. Append inside your own block, reorder nothing, and **M56 must not
change the registry's shape while M55 is adding to it** — if the dry-run needs a shape change, say so
and I will sequence it.

**M68 and M56 both reach for operator paths.** M68's #678 gives an operator a way to resolve a stuck
refund; M56 is operator safety throughout. Different files, same reader — if either invents an
operator-resolution pattern, say so, because two shapes for "an operator decided something the system
could not" is one too many.

**M57 and M55 meet at prices.** #673 is the import preview's resolved-price question and M55 owns
price history. If #673's answer is that the preview must resolve, it wants the same resolver M55 is
building against — talk to me before either of you writes a second one.

**All lanes will meet the pinned `METERED_ENDPOINTS` count** if any of them adds a metered endpoint.
M55's alerts send messages; M56's exports read whole tables. Assume you will move it and report both
values.
