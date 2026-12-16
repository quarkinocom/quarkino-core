# T30.21 — Customer orders, invoices, cancellation & lookup

Closes #590.

Six endpoints, six scenario documents, 66 scenarios in five test files. **Two acceptance criteria
are met by the product; two are asserted as they stand against defects this bundle found.**

## The headline

🔴 **Two different orders can be shown the same invoice number** (#872). `GET /me/orders/{id}/invoice`
is the last caller of the pre-M40 allocator, and it mints into the same `INV-<year>-` namespace the
M40 numbering series owns, from a counter that series cannot see. Reproduced as the ordinary case:
one modern order, one legacy order, both answered `INV-2026-000001`.

`numbering.service.ts` says twice that "a duplicate fiscal number is the one failure worse than a
gap", and M40 T40.4a named this hazard in its own "Current state". The series was defended with
`raiseSeriesFloor`. The legacy allocator on the read path was not retired.

## Acceptance criteria

| AC                                                                                                                                       | Verdict                                                                                                                                                    | Where                               |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| 1 — cancellation is workflow-guarded, round-trips an `OrderEvent`, and a dispatched order is refused with no state change                | ✅ met                                                                                                                                                     | `cancel.test.ts` S1–S3, S6–S7       |
| 2 — the withdrawal window is enforced against the order's own timestamps, inside succeeds and outside is refused, without the wall clock | ✅ met                                                                                                                                                     | `withdraw.test.ts` S3–S6            |
| 3 — the lookup requires the pair, is rate-limited, and is not an enumeration oracle                                                      | ⚠️ **partly** — the oracle half is met; the pair carries no entropy (#875)                                                                                 | `lookup.test.ts` S3, S7, S9         |
| 4 — the invoice reproduces the order's snapshot exactly and is owner-scoped                                                              | ⚠️ **partly** — owner-scoping and the tax/currency reproduction are met; the fallback path mints colliding numbers (#872) and reads the seller live (#874) | `invoice.test.ts` S3–S4, S6, S9–S10 |

### A note on the two that are not ticked

Both are asserted **as the product behaves today**, with the issue linked, rather than skipped. A
skipped scenario records that something was not checked; these were checked, and what they found is
the defect. Each carries its invert instruction in the **failure message** rather than only in a
comment, so whoever fixes #872, #874 or #875 reads it in the test output at the moment they need it:

```
issue #872 appears fixed — the two allocators no longer collide; invert this
assertion and require the numbers to differ
```

⚠️ **Merge-order hazard.** If any of #872, #874 or #875 is fixed before this branch merges, those
scenarios go red **by design**. Normally a merge breaks a fix; here a fix breaks a merge, and the
branch is the thing that has to move.

## Issues filed

| Issue    | Priority | What                                                                                                    |
| -------- | -------- | ------------------------------------------------------------------------------------------------------- |
| **#872** | critical | Two orders shown the same invoice number — two allocators over one namespace, invisible to the database |
| **#875** | high     | The guest lookup authenticates on an email plus a **consecutive** order number                          |
| **#873** | medium   | A cancelled order is told it has been dispatched — one message for every refusal reason                 |
| **#874** | medium   | The computed invoice reads the seller live, so renaming the shop renames the issuer                     |
| **#876** | medium   | 425 endpoints can answer 400 and do not document it; the guard layer's 422 is undocumented everywhere   |
| **#878** | low      | The order ownership rule is inlined six times across four services                                      |

None of the fixes ride in this MR. #873 needs `src/i18n/messages/{en,fa}/*`, #876 spans every lane's
route files, and #872/#874/#875 touch fiscal numbering, an invoice contract and a product decision —
all of them § _Parallel execution policy_ rule 3 or rule 4 territory.

## The fast check

```
npm run typecheck              clean — tsc across four tsconfigs
npx vitest run test/endpoint/orders    10 files · 98 tests
npx vitest run test/endpoint/_meta/    21 files · 146 tests
```

The 98 includes the five pre-existing files in this area (tracker, handover, close, permissions,
document PDF); this bundle adds 66.

## Sabotage — every 🔴 scenario was made to fail

| Sabotage                                                    | Went red                                     |
| ----------------------------------------------------------- | -------------------------------------------- |
| `loadMyOrder` stops checking the owner                      | `GET /me/orders/{id}` S2 **only** — see #878 |
| the customer list's `count` stops sharing the rows' `where` | list S4 **and** S5                           |
| `customerVisibleOrderFilter` returns `{}`                   | list S4 only                                 |
| `guard.customer_confirmed` always passes                    | cancel S4                                    |
| the withdrawal window comparison is dropped                 | withdraw S3                                  |
| `loadGuestOrder` stops comparing the email                  | lookup S3                                    |
| the stored invoice reads today's order, not the document    | invoice S4                                   |
| the invoice stops refusing an unpaid order                  | invoice S5                                   |

Two results are worth more than the table row:

**The ownership sabotage turned exactly one scenario red.** Cancel, withdraw and invoice all stayed
green — each defended by its own inline copy of the same condition. Six copies across four services,
in the file whose comment says _"two functions that mean to agree about who may see an order are two
functions that will eventually disagree."_ Not a defect today; filed as #878.

**The uniqueness assert refused a sabotage and was right to.** `prisma.order.count({ where })`
appears twice in `order.repository.ts` — the customer list and the admin list. The patch would have
landed in the admin one and the run would have reported the scenario passing, which reads exactly
like "the test does not catch this". Re-anchored on the surrounding block; it then went red properly.

## Decisions recorded in the documents

- **The list's total is asserted alongside its rows** — the same pair on the wallet history did not
  share a `where` (#855, T30.19), so "the rows are empty" alone would pass against that exact defect.
- **The withdrawal fixture writes a real delivery event**, not just `stateKey: "delivered"`. The
  window is measured from the event and nothing else, so a state-only fixture would never reach the
  check. `withdraw.test.ts` S6 exists to make that failure mode impossible.
- **The boundary is asserted to the minute**, one minute either side of the same edge. "Thirteen days
  works and twenty does not" is true of a window of any length between them.
- **The 14 days are read from the seeded `ClaimReason`**, not hard-coded. M40 T40.1f made the window
  data; a test repeating the number would assert its own opinion after an owner changed it.
- **A dismissed claim, falsified rather than argued.** `readOrderRulesSnapshot` is a cast, not a
  parse, so a v1 snapshot missing `tax.rates` 500s the invoice — and the project extends v1
  additively without bumping the version. Checked: `git log --diff-filter=A` shows `tax.rates` was in
  the file's first commit, so no order can carry a v1 without it. Unreachable. Written down so the
  next reader does not re-derive it.

## Files

```
docs/endpoints/scenarios/orders/GET_me_orders.md              10 scenarios
docs/endpoints/scenarios/orders/GET_me_orders_id.md            8
docs/endpoints/scenarios/orders/POST_me_orders_id_cancel.md   12
docs/endpoints/scenarios/orders/GET_me_orders_id_invoice.md   12
docs/endpoints/scenarios/orders/POST_me_orders_id_withdraw.md 12
docs/endpoints/scenarios/orders/POST_orders_lookup.md         12
test/endpoint/orders/_fixtures.ts
test/endpoint/orders/my-orders.test.ts                        18 tests
test/endpoint/orders/cancel.test.ts                           12
test/endpoint/orders/invoice.test.ts                          12
test/endpoint/orders/withdraw.test.ts                         12
test/endpoint/orders/lookup.test.ts                           12
```

No file outside lane L2 was touched. `perf` is omitted on the five benchable endpoints and declared
`notBenchable` on `POST /orders/lookup`, whose 10-per-10-minutes ceiling means a load test would
measure the limiter.
