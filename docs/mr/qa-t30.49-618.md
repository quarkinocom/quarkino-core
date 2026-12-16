# T30.49 — Payment methods & transactions

Closes #618

Nine endpoints: six on the payment methods, three on the offline transaction desk. Scenario
documents under `docs/endpoints/scenarios/admin-payments/`, tests in
`test/endpoint/admin/payments.test.ts`.

## The audit found the gap in one place

`payment-methods.test.ts` covers creation with write-only credentials, the unknown provider, the
duplicate key, listing by online/offline, trash and restore, the 403, and checkout offering only
enabled currency-matching methods. `payments-transactions-admin.test.ts` covers the grid in depth —
filters, the date-only range and its boundary, the declared sorts, the 403.

**Neither touches confirm or reject**, which are the two endpoints that move money and which carry
this bundle's second and third acceptance criteria. That is where the work went.

## 🔴 Defect filed — #987, high

**Confirming an offline payment settles money as the SYSTEM, with no audit naming the operator.**

`postConfirmTransaction` records no audit though `request.user.userId` is in scope, and
`confirmOfflinePayment` reaches `driveOrderToPaid`, which transitions the order with
`{ kind: "system", reason }`. So the order's event says `system` and `AuditLog` has no row.

`{ kind: "system" }` is truthful for the **Stripe webhook**, which shares that function and has no
operator present. It is not truthful for an admin clicking confirm, and it carries **#930**'s
consequence onto a second path: a system actor skips `permitted()`'s `allowAdmin` and
`requiredCapability` checks entirely. Different path from #930 — that one is
`admin-order.controller.ts` → `advanceOrderStatus`; this is `offline-payment.controller.ts` →
`confirmOfflinePayment` → `driveOrderToPaid` — so fixing one does not fix the other.

The correct sibling is one file away: `payment-link.controller.ts`, same directory, audits its
writes.

Not fixed here: it touches a money path and the workflow actor, which rule 4 keeps out of a QA merge
request. The scenarios assert what exists, with messages that flip when it is fixed.

## 🔴 AC1's existing assertion cannot fail, and the guard is not where it looks

The coverage next door asserts the create response with
`expect(JSON.stringify(method)).not.toContain("sk_live_hidden")`. **That cannot fail.** Credentials
are secret-boxed, so no response can contain the submitted value whatever the masking does — it
passes because of the encryption and would keep passing if the masking were deleted. Same shape as
the two inert assertions found on the shipping-carrier surface in T30.42, and the same fix: **match
the shape, not the literal.**

This file walks the body for the stored blob's shape and the `credentials` key by name, pins the
premise the walk rests on (that the stored value really is boxed), and covers the rest of AC1's
sentence — **list, detail and the error path** — which nothing reached. The error path matters most:
a validation failure that echoes the offending body back is a different code path from the success
mapper.

**And the sabotage found the guard in the wrong place.** Making the mapper return `credentials`
changes nothing: the response schema does not declare the property and Fastify strips what it does
not declare. Only breaking **both** — the mapper and `paymentMethodSchema` — reddens the scenarios.

Second surface in this programme where the mapper looked like the guard and the schema was. Worth
stating as a property rather than an incident: **an undeclared property cannot leak, so a masking
bug is only reachable through a schema change, and a sabotage aimed at the mapper alone reports a
guard that is not there as working.**

## 🔴 AC2 — a status assertion cannot see a double settlement

The order is `PAID` after the first confirm and `PAID` after the second whether or not the second one
settled it again. The scenario compares the order's full **event list** before and after the repeated
call, and the notification count with it, because a second settle that wrote no event could still
have re-sent the customer's receipt.

## 🔴 AC3 — and a fixture that made two assertions vacuous at once

`releaseRelatedOrder` clears `paymentIntentId`. The first draft asserted "it became null" on the
release path and "it is still set" on the paid path — against an order that **never had one**,
because `createOrder` does not set it and neither does claiming a receipt. Both assertions were about
a field that was null throughout, and both passed.

The fixture now sets a payment intent when it creates the claim, and says why, in the fixture rather
than in the scenarios — that is where the next author will change it.

The `PARTIALLY_PAID` scenario is the one that separates two plausible guards. A guard written
`paymentStatus === "PAID"` satisfies the criterion's own wording and fails the code comment's: it
would release an order with a deposit against it. The shared sabotage reddens both.

## 🔴 A delete that answers 200, beside one that answers 204

`DELETE /admin/payments/methods/{id}` is a **soft** delete answering **200** with the updated record.
The scenario was written expecting 204. The neighbouring `DELETE /admin/commerce/price-lists/{id}`
(T30.47, MR !215) is a **hard** delete answering **204**.

Two deletes in one admin, one reversible and one not, and the status code is the only place a client
can tell them apart without reading the documentation. Both are defensible; the pair is not obvious.
Pinned from both sides rather than filed.

## 🔴 The strict typecheck caught a fixture that built an impossible row

The claim fixture reached `CLAIMED` through `settlePaymentTransaction`, whose three settle statuses
are `CONFIRMED`, `FAILED` and `CANCELLED`. At runtime that fell through to the `cancelledAt` branch:
the row got `status: "CLAIMED"` with a **cancellation stamp** and **no `claimedAt`** — a row no
production path can produce. All thirty-five scenarios were green against it, because vitest
transpiles without typechecking. `tsconfig.test.json` is what said so, which is the second time in
this programme that the strict test project has caught something the area run could not.

The fixture now calls `claimPaymentTransaction`, which is what `submitOrderPaymentReceipt` calls.

And the fix exposed a second thing worth stating: `CLAIMED` is **not load-bearing** for confirm or
reject, because both accept `PENDING` as well. A claim that silently stopped working would change
nothing in this file. So the fixture asserts its own premise rather than assuming it — the cheapest
possible guard against exactly the class of quiet fixture drift that produced the bad row.

## Sabotage log

| Sabotage                                                          | Reddened                                  |
| ----------------------------------------------------------------- | ----------------------------------------- |
| the `CONFIRMED` early return in `confirmOfflinePayment`           | AC2                                       |
| `paymentStatus !== "PENDING"` → `!order` in `releaseRelatedOrder` | AC3 **and** the `PARTIALLY_PAID` scenario |
| the mapper returning `credentials`                                | **nothing** — the schema strips it        |
| the mapper **and** `paymentMethodSchema` together                 | both credential scenarios                 |

The third and fourth rows are one experiment. A sabotage that fails to redden is not always a
statement about the code — on the previous bundle it meant "your scenario never reached the guard",
and here it means "the guard is one layer up". Telling those apart takes a second sabotage aimed at
the layer the first one implicated.

## Checks

Three parts, run one at a time. Two runs in one worktree share `<db>_w1..wN`, and those names are
per **worker**, not per run — a second run started to check one file truncates the first run's
tables underneath it.

| Command                               | Result                                                     |
| ------------------------------------- | ---------------------------------------------------------- |
| `npm run typecheck`                   | clean, after the fixture fix above                         |
| `npx vitest run test/endpoint/admin`  | 91 files · 2084 passed · 82 skipped · 2166 total · 215.67s |
| `npx vitest run test/endpoint/_meta/` | 21 files · 146 passed · 15.21s                             |

**2166 is six FEWER than the 2172 I reported on T30.48, and the difference reconciles rather than
worries.** This branch is cut from `90449f37`, which predates !218's merge, so T30.48's own 41
scenarios are not on it: 2172 − 41 + 35 = **2166**. A total that falls after adding tests is exactly
the shape that should stop you — and the only way to tell "my base is older" from "something got
dropped" is to say where the difference went. Lane 5 lost 15 tests to a silently-partial file list
the same afternoon; the arithmetic is the check that separates the two.

`perf: pending` in every front-matter. No benchmarks — concurrent `autocannon` runs measure each
other, and the coordinator benches per area after merge.
