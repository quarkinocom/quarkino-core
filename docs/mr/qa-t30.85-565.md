# T30.85 — The order desk

Closes #565

Nine endpoints: opening a draft, reading it, adding and removing lines, its address, its courier,
finalising it, abandoning it, and creating the customer it is for. Scenario documents under
`docs/endpoints/scenarios/admin-orders/`, tests in `test/endpoint/admin/order-desk.test.ts`.

## The audit changed what this bundle is

M39 left **sixteen** integration files on this surface, and between them they assert every one of
this bundle's six acceptance criteria **by name**:

| AC                                      | already asserted in                              |
| --------------------------------------- | ------------------------------------------------ |
| 1 — invisible on every customer surface | `order-desk-drafts.test.ts`, sweeping six routes |
| 2 — all-or-nothing open                 | same file, AC6 there                             |
| 3 — a `DRAFT-` number                   | same file, AC7 there                             |
| 4 — abandon releases every hold         | same file, AC3 there                             |
| 5 — the sweep is idempotent             | same file, AC4 there                             |
| 6 — the desk is its own resource        | same file, last test                             |

So the useful work was not coverage. It was the M30 pass those files do not make — enumeration by
status class, the conformance floor, and auth asserted **per endpoint** rather than inherited from a
neighbour — plus the two places where an existing assertion proves less than it appears to. Writing
the six again would have produced two tests of one rule, which disagree the day the rule changes.

## 🔴 Defect filed — #994, low

**Ten of the desk's twenty-one routes can refuse with 400 and none of them says so.**

Same shape as #973 on the customer-tax surface, but this is not one omission — it is the majority of
one surface, and it was **derived rather than spotted**. Read from `app.swagger()`: whether an
operation declares a required header (`If-Match`, via the shared `draftMutationHeadersSchema`) or a
required body field, against whether `400` appears in its declared responses. Either makes a 400
reachable, because Fastify's schema compiler refuses before the handler runs.

**21 routes · 17 can return 400 · 7 declare it · 10 do not.**

Two of the ten are this bundle's, and both are proved from the repository: `DELETE
…/lines/{lineId}` and `POST …/abandon` really do answer 400 `REQUEST_VALIDATION`, on a missing
header and — on abandon — on an undeclared body property as well. The behaviour is right; the
declaration is short. The other eight belong to T30.86 and T30.87, later in this lane, so it is filed
once for the surface rather than three times.

The derivation lives in the test file rather than in the issue, as three assertions: one pinning that
it reaches all 21 routes, one asserting the **other** direction (a route that cannot 400 does not
claim it can — which `GET /drafts/{id}` satisfies), and one skipped, linking #994, that turns green
when the ten response maps gain their `400: errorRef`.

Filing a derivation rather than a list is the difference that matters here. A list of ten routes goes
stale on the next route added; a check that reads the document finds the eleventh.

## 🔴 AC3 was proved by its mechanism, and not by its consequence

The criterion says a draft carries a `DRAFT-` number "**never one from the shop's own sequence — an
abandoned draft must not leave a permanent gap an accountant reads as a deleted order**". The
existing coverage asserts the prefix. Nothing asserted the gap.

Those are different claims: one is how it is done, the other is what goes wrong when it is not. And
the gap is reachable by a change that leaves the prefix looking fine, because `nextOrderNumber`
numbers by **counting** rows already carrying the shop's prefix.

The new scenario opens three drafts, abandons two, finalises one, and asserts the survivor is
`…000001`. Removing the draft's provisional number numbers it **`ORD-2026-000003`** — two numbers
belonging to orders nobody placed. One line, and it is the assertion an accountant would make.

## AC4 is about the route the release takes, not the fact of it

"Through the workflow's own edge, **so the release is the same effect a cancelled checkout runs
rather than a second implementation of it**." A test asserting only "the holds are gone" passes
against the second implementation, which is the thing forbidden.

So the sabotage is the specification: replacing `transitionOrder(orderId, edge.toKey, …)` with a
direct `prisma.order.update({ stateKey })` produces an order that **is** cancelled and **still
holds** both its pieces, and the scenario goes red. The state write and the release are one act.

## Noted while reading, not filed and not rewritten

Two weaknesses in the existing sweep coverage, recorded in the abandon document because they belong
to the sweep rather than to any endpoint here:

- Its idempotence assertion is `expect(events).toBeLessThanOrEqual(1)`, which **also passes at
  zero**. It would stay green if the cancellation stopped emitting its event entirely.
- AC5's ordering claim — the sweep takes drafts **before** raw holds — is not visible to a test that
  sets both past and asserts the end state, because sweeping holds first reaches the same end state.

Neither is a product defect and neither is mine to rewrite from another bundle's file. They are
written down where the next person reading this surface will meet them.

## 🔴 The strict typecheck caught a header helper vitest ran happily

Second bundle running. `tsconfig.test.json` refused a `Record<string, string>` built by a ternary
that could yield `cookie: undefined`. Not a behaviour defect this time — the runtime shape was
harmless — but the same lesson as T30.49's impossible row: `npx vitest run` says nothing about the
strict test project, and the area run cannot say it either.

## Sabotage log

Six, every one reddening exactly what it was aimed at.

| Sabotage                                                       | Reddened                                                               |
| -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `draftMutationHeadersSchema` stops requiring `if-match`        | **7** — every If-Match scenario, and the derivation's own premise pin  |
| `deskCreate` points at `orders.create`                         | the create 403 **and** the customers 403, showing one gate serves both |
| abandon writes `stateKey` directly instead of through the edge | AC4 — cancelled, and still holding                                     |
| the draft's provisional number is removed                      | 4, including the new sequence-gap scenario at `…000003`                |
| the last-line guard is removed                                 | the 409                                                                |
| the line lookup stops being scoped to the draft                | the cross-draft 404                                                    |

The first row is the one worth reading twice. It reddened the premise pin — the assertion that the
derivation still reaches seventeen 400-capable routes — which is the guard that stops the other two
derivation scenarios passing vacuously if the shared schema or the path prefix ever moves. A
derivation needs its own premise asserted for exactly the reason a fixture does.

## Checks

Three parts, run one at a time — two runs in one worktree share `<db>_w1..wN`, and those names are
per **worker**, not per run.

| Command                               | Result                                                       |
| ------------------------------------- | ------------------------------------------------------------ |
| `npm run typecheck`                   | clean, after the header-helper fix above                     |
| `npx vitest run test/endpoint/admin`  | 102 files · 2601 passed · 104 skipped · 2705 total · 424.47s |
| `npx vitest run test/endpoint/_meta/` | 21 files · 146 passed · 15.21s                               |

**Reconciled against T30.49's post-rebase run on the same base**, which was 102 files and 2687 tests.
That branch carries `payments.test.ts` (35) and not this file; this one carries `order-desk.test.ts`
(53) and not that. So the shared base is 101 files and 2652 tests, and both totals fall out of it:
2652 + 35 = 2687, and 2652 + 53 = **2705**. The skip count moves 103 → 104, which is this file's one
skipped scenario for #994.

`perf: pending` in every front-matter. No benchmarks — concurrent `autocannon` runs measure each
other, and the coordinator benches per area after merge.
