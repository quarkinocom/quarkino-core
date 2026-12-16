# T30.89 — Editing an order that already exists

Closes #569.

Four endpoints: the edit policy, the address correction, and adding and removing a line on an order
that has already been placed. **18 scenarios, all passing, no skips.**

## The audit came first, again, and again it decided the bundle

`test/integration/order-edit.test.ts` is the M39 T39.1j pass — 14 scenarios — and it already carries
**all seven** of this bundle's acceptance criteria, through `app.inject` on these very routes:

| AC                                                    | already asserted by                                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — the policy follows the state's FLAGS, not its key | `AC8 — …proved on a state invented here`, which creates an `awaiting_collection` state that did not exist when the policy was written |
| 2 — no edit ever moves money                          | `AC1`, `AC2`, `AC3` — each asserting `paymentTransaction.count() === 0`                                                               |
| 3 — an amount-changing edit is refused once invoiced  | `AC5 — an invoiced order refuses a total-changing edit, explicitly`                                                                   |
| 4 — lines frozen once fulfilled                       | `AC4 — a fulfilled order's lines are frozen, with a keyed reason`                                                                     |
| 5 — stock follows an added or removed line            | `AC7 — a line added to a stock-committed order is taken off the shelf`                                                                |
| 6 — notify unless suppressed; audit carries the diff  | `AC6` ×2                                                                                                                              |
| 7 — a forgotten state is not editable                 | `a terminal state, and a state the workflow forgot, are both uneditable`                                                              |

So none of them is re-asserted. What that file does not have is the HTTP floor — **no 401 and no 403
anywhere in it**, across four endpoints that edit a settled financial record — no cross-order case, no
404s, and no status-class checks.

That is now the second consecutive bundle in this lane with exactly that shape: an M39 pass that is
thorough about the domain rule and silent about the surface. It is worth saying once, plainly, because
it predicts the next one.

## 🔴 #1054 — a read-only capability grant can become a write grant, and nothing notices

Filed. `LEGACY_ALIASES` declares a capability's reach in three lists — `resources` (write),
`readOnlyResources` (read), `configResources`. Move one resource between them:

```diff
   "order_desk:manage": {
-    resources: ["order_desk"],
+    resources: ["order_desk", "orders"],
     actions: MANAGE,
     readOnlyResources: ["orders", "inventory"],
   },
```

| Suite                                               | under the sabotage |
| --------------------------------------------------- | ------------------ |
| `test/integration/order-edit.test.ts`               | **14 passed**      |
| `test/endpoint/_meta/` — the fail-closed registries | **146 passed**     |
| `test/unit`                                         | **1903 passed**    |
| the new `edit-policy` scenario                      | red                |

An order-desk operator could edit, re-price and remove lines from every settled order in the shop.

**The test that looks like it covers this cannot.** `test/unit/authz-vocabulary.test.ts` →
_"never lets one alias reach a resource it does not name"_ unions all three lists into one set and
asserts every reachable grant is in the union — so a resource moved **between** the lists stays in it.
It tests _which resources_ an alias touches; the decision is _with what rights_. The right shape is
already one screen down in the same file, where `configResources` gets exactly that treatment in both
directions. It was applied to `config` and never to `readOnly`.

Five aliases carry a read-only grant and each is a deliberate separation with a written rationale in
the file's comments — which are the only thing recording it. This bundle guards one of the five;
#1054 asks for the registry over all of them.

## 🔴 `PUT /admin/orders/{id}/address` had no endpoint test at all

Its only coverage was a direct `setOrderAddress()` call. That function takes the address as
`Prisma.InputJsonValue`, so nothing validates it — and the existing scenario passes
`{ line1, city, country }`, cast with `as never`. Those are not the snapshot schema's field names
(`address1`, `city`, `zip`, `countryCode`): through the endpoint that body is a **400**.

The privacy property it asserts is real — `shipTo` is tracked as `changed` rather than `values`,
because an `Order` survives an erasure as a fiscal record — but it had only ever been asserted about a
blob no operator can send, on a path no operator uses. Every other `/address` request in the suite is
the **drafts** endpoint, which is a different route with a different policy.

The new scenario asserts the same property through the endpoint, with a body the schema accepts, and
adds the round-trip. The two halves are independent, and sabotage separates them:

| Sabotage                              | which assertion fires |
| ------------------------------------- | --------------------- |
| `shipTo: "changed"` → `"values"`      | the privacy half      |
| the `updateOrder` call drops `shipTo` | the round-trip half   |

Without the round-trip, an implementation that stored nothing at all would pass the privacy check
perfectly.

## 🔴 #1052 — the by-id surface is not narrowed, and this half of it WRITES

Added after the coordinator flagged lane 5's **#1052** (`priority::high`, confirmed at runtime): the
admin order list is narrowed by `request.adminUser.organization.id`, and every by-id handler resolves
through `findOrderById(request.params.id)` with no organisation clause. They measured
`GET /admin/orders/{id}`, `/close` and `/reopen` and called their four endpoints a floor.

All four of this bundle's endpoints resolve through `loadEditableOrder`, which that issue names. Same
actor shape, an order belonging to a second organisation:

| request                                        | answer  | and what it did to their data                 |
| ---------------------------------------------- | ------- | --------------------------------------------- |
| `GET /admin/orders/{theirs}/edit-policy`       | **200** | —                                             |
| `PUT /admin/orders/{theirs}/address`           | **200** | their `shipTo` is **replaced**                |
| `POST /admin/orders/{theirs}/lines`            | **201** | 2 lines → 3, `totalCents` **100000 → 125000** |
| `DELETE /admin/orders/{theirs}/lines/{lineId}` | **200** | their line is **gone**                        |

**The status is the smaller half of each row.** Every write scenario reads the foreign order back and
asserts the change landed — a 200 that had written nothing would be a different and much smaller
problem. These wrote.

Close and reopen move an accounting period and the history row names the actor: wrong, recoverable,
_visible_. These change **what another organisation's customer is recorded as having bought**, and the
settlement figures are derived from the lines, so removing one moves what that shop owes their buyer.
No row says a stranger did it — the audit attributes the edit to the operator, correctly, with no
notion that the operator was not this order's organisation. The address is the sharpest in practice:
it changes no money, so it passes no money gate, and a parcel goes somewhere else.

**Not fixed.** `findOrderById` is a shared authorisation boundary with five lanes live. Each assertion
carries the value to expect once #1052 lands:
`"if this is 404, #1052 is fixed and this scenario should assert the refusal instead"`. Posted on
#1052 as well as here.

### The contrast, which is why this is a missing boundary and not an absent one

The fifth scenario in that block asserts the **order-to-order** refusal with the same foreign order:
the line removal answers 404 and leaves the line in place, and sabotage reddens it. One handler, one
lookup, two boundaries — and only the narrower of the two was ever written down.

## 🔴 A line can be removed from another order

`DELETE /admin/orders/{id}/lines/{lineId}` with a line belonging to a different order. Replace the
in-order lookup with a bare `findUnique` on the line id and the whole M39 pass stays green — **14
passed** — while the new scenario goes red.

The implementation is correct: it finds the line among the loaded order's own lines, which is what
makes the refusal and the non-effect one operation. Nothing was asserting it stayed that way. On this
surface it is not a tidiness problem — the settlement figures are derived from the lines, so removing
one from a settled order moves what that customer is owed.

## Sabotage — every 🔴 scenario, broken and watched to fail

| Sabotage                                               | Reddened                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| `order_desk:manage` gains `orders` as a write resource | the desk read/write asymmetry — and nothing else in three suites   |
| `shipTo` tracked as `values`                           | the address privacy half                                           |
| the address write drops `shipTo`                       | the address round-trip half, and the 409's untouched-address check |
| `draftOrderAddressBodySchema` opened                   | the address route's two undeclared 400s                            |
| `orderEditLineBodySchema` loses `required`             | the add-line route's two undeclared 400s                           |
| the line lookup ignores the order                      | the cross-order removal — and nothing in the M39 pass              |

Each applied at an anchor asserted unique, each restored with `git checkout -- <path>`, the tree
verified clean between runs.

## 🔴 Four more undeclared 400s — #994

`PUT /address` answers 400 to a missing address and to an unknown address field; `POST /lines` answers
400 to a missing title and to an undeclared property. Neither declares it.

`POST /lines` is the sharper of the two because it **does** declare 422. A client generated from the
document has a branch for _the line was rejected_ and gets a 400 instead, for a different kind of
mistake with a different body. A missing status is easier to notice when there is none.

Both routes were already named in the widened derivation posted on #994 during T30.88; this bundle is
the reproduction for them.

## Checks

| Command                                         | Result                                                     |
| ----------------------------------------------- | ---------------------------------------------------------- |
| `npm run typecheck`                             | clean — four tsconfigs, `tsconfig.test.json` included      |
| `npx vitest run test/endpoint/admin`            | 122 files · 3535 passed · 124 skipped · **3659** · 296.24s |
| `npx vitest run test/endpoint/_meta/`           | 21 files · 146 passed                                      |
| `npx prettier --check` over this branch's files | clean                                                      |
| `npm run gen:inventory -- --check`              | red — for `main`'s backlog, not this bundle's rows         |

### The inventory row, and why the regeneration is not committed

The generator writes this bundle's four rows correctly: right area, right capability, `☑ scen ·
☑ tests`, scenario counts and `dependsOn` all resolved. But the regeneration's full diff is **36 rows
and only 4 are this bundle's** — the rest are collections, membership plans, history, retention and
the drafts surface, from five bundles that merged today without a regeneration following them.

So the same call as T30.87: the parse is fine, the artifact is stale, and a lane cannot fix a
staleness that is not its own without carrying thirty-two foreign rows into its MR. Hand-trimming a
generated file is worse than either — the next regeneration diverges and nobody can tell an edit from
output. **Run `npm run gen:inventory` on `main` after the batch** and this bundle's DoD row is
satisfied along with everyone else's.

### The cheap discriminator, and the one that is cheaper

The coordinator's rule from another lane's day — **a failure count that changes between runs is not a
failure, it is a measurement artefact; a real regression is deterministic** — would have settled the
49 in one re-run instead of an investigation. It is the right first move and it is now the first thing
I reach for.

One instrument to add to it, because the mechanism is checkable directly and does not need two runs:
`pgrep -f vitest` matches its own shell and over-reports, which is how the check _looks_ done and is
not. What is reliable is asking the kernel where a process actually is:

```bash
for p in $(pgrep -x node); do case "$(readlink /proc/$p/cwd)" in "$PWD"*) echo "busy: $p";; esac; done
```

Run before a suite, that answers "is my worktree idle" rather than "does anything anywhere look like
vitest". It caught its own false positive on the way in: three matches by name, zero by cwd.

### On the numbers, and one that was wrong

The base cross-checks: 3659 − 18 = **3641** — the same base the 13-scenario run gave as 3654 − 13.
A base that survives a change to my own file is a base measured rather than restated.

The first run of these checks reported **49 failures** in `crud-kit.test.ts` and four in the registry
set — `PrismaClientKnownRequestError` on the menus CRUD contract, an area this bundle does not touch.
None of it was real. I had backgrounded the area suite and then run `_meta/` beside it **in the same
worktree**, and the database shards are per **worker**, not per run: the two suites truncated each
other's tables. Re-run serially, both are green.

Worth stating because the shape recurs: a per-worktree resource is not a per-run resource, and the
failure it produces is a coherent, plausible, entirely fictional test result in somebody else's area.
The same reasoning as the `/tmp` log collision already in the lane contract.

The background task also reported **"exited with code 0"** for that failing run. The command was
`vitest … > log; echo $?; grep …`, so the status belonged to the `grep`. `pipefail` is off in this
repo and the last stage wins — the third time this exact hazard has cost something in this lane.

`perf: pending` in every front-matter. No benchmarks.
