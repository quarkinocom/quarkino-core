# T30.12 — Cart: lines, gifting, reservation & coupon application

Endpoint QA for the eight public cart endpoints. Closes #581 (lane L2 storefront-commerce).

Scenario documents under `docs/endpoints/scenarios/cart/`, tests under `test/endpoint/cart/`.
No file outside lane L2 was touched.

## What is here

| Endpoint                         | Scenario document                | Test              | Scenarios |
| -------------------------------- | -------------------------------- | ----------------- | --------: |
| `GET /cart/`                     | `GET_cart.md`                    | `read.test.ts`    |        14 |
| `POST /cart/lines`               | `POST_cart_lines.md`             | `lines.test.ts`   |         9 |
| `DELETE /cart/lines/{productId}` | `DELETE_cart_lines_productId.md` | `lines.test.ts`   |         7 |
| `POST /cart/gift`                | `POST_cart_gift.md`              | `gift.test.ts`    |        12 |
| `POST /cart/reserve`             | `POST_cart_reserve.md`           | `reserve.test.ts` |        10 |
| `POST /cart/coupon`              | `POST_cart_coupon.md`            | `coupon.test.ts`  |        11 |
| `DELETE /cart/coupon`            | `DELETE_cart_coupon.md`          | `coupon.test.ts`  |         5 |
| `DELETE /cart/coupon/{code}`     | `DELETE_cart_coupon_code.md`     | `coupon.test.ts`  |         8 |

## The fast check

```
npm run typecheck                     four tsconfigs, clean
npx vitest run test/endpoint/cart      5 files, 76 tests passed
npx vitest run test/endpoint/_meta/    21 files, 146 tests passed
```

`npm run gate` and the benchmarks are the coordinator's, per the round's split. Every scenario
document carries `perf: pending`.

## Defects found

### 🔴 #839 — disabling the `coupons` feature leaves every code still discounting

The three public coupon routes are gated on `cart`, not on `coupons`; `resolveCartDiscounts` never
consults the feature either. On an instance whose operator has switched "Coupons & discounts" off, a
customer still applies a code and still gets the money off, with no admin panel left to find it in.

Measured: with `coupons` off, `POST /cart/coupon` → 200, `discountMinor` 25000, next read
`totalMinor` 75000.

**Not fixed here.** `src/routes/index.ts` is shared and the second half touches the discount engine.
`coupon.test.ts` S9 asserts the behaviour **as it is**, so the fix inverts those lines rather than
deleting a green test.

### 🔴 #840 — `requiresShipping` is computed, tested below the HTTP layer, and stripped

`buildCartView` computes it and its comment says it exists so checkout can stop asking for an
address. `cartSchema` does not declare it, so Fastify strips it; no production code reads it; and the
client cannot derive it because `lineSchema` does not expose `kind` either.

`test/integration/digital-sales.test.ts` asserts it by calling `buildCartView` **as a service** —
below the layer that strips it — so it passes and always will. That is the "green for the wrong
reason" shape from the lane contract.

**Not fixed here.** Adding a field to a response schema is a contract change. `read.test.ts` S14
asserts the current absence so the fix inverts the line.

### #820 — `worktree/new.sh` prints `connection_limit: command not found` on every provision

A backtick inside an unquoted heredoc gets command-substituted. Cosmetic — the pool bound from
`6c202b40` lands correctly — but it prints a `command not found` immediately after "writing .env" in
a script whose whole job is isolation, and each of the five lanes pays for the same detour.
`scripts/**` is forbidden to a lane session, so it is filed rather than fixed.

## Nothing was skipped

Every scenario runs. The two defects are asserted as they currently behave, with the issue linked in
the test and in the scenario document, rather than skipped.

## Sabotage — every 🔴 guard was proved able to fail

Each was applied at an anchor asserted unique, run, then restored with
`git checkout -- <explicit path>`.

| Sabotage                                                 | Went red                                      |
| -------------------------------------------------------- | --------------------------------------------- |
| `reserveManyAtomic` stops refusing an unavailable piece  | reserve S3, S4, S7                            |
| `deleteCoupon` passes `undefined` for the path parameter | coupon-by-code S1–S7 (clear-all stayed green) |
| `removeCartLine` drops its `cartId` scope                | lines DELETE S6 only                          |
| `resolveActiveLines` serves the stored snapshot          | read S5                                       |
| `cartSchema` declares `contexts`                         | read S11 **and** S12                          |
| `postGift` treats an omitted note as a clear             | gift S5                                       |

Two results worth keeping:

- **The partial unique index is the real guarantee, not the service check.** Removing the service's
  refusal in `reserveManyAtomic` does not produce a double booking — it produces a **500**, because
  `reservations_one_active_per_unit` refuses the second row. The service check is what turns that
  into a 409. Anyone relaxing it for performance should know which of the two they are removing.
- **The leak assertion is only real because the schema is.** Adding `contexts` to `cartSchema` turns
  the whole-body leak check red. Written without S12 — which asserts the service still produces the
  thing S11 looks for — S11 could quietly become vacuous.

## Three things found while writing the tests, recorded in the documents

- **A per-type reservation rule never reaches the cart.** `reserveCart` calls
  `getReservationConfig()` with no type key, and `resolveSaleRules(undefined)` never reads a content
  type's config. The global `Setting` row is the lever. Written the other way first, and the reserve
  went on succeeding with reservations "off" — which reads exactly like a missing guard. Whether the
  admin panel lets an operator write a per-type toggle that silently does nothing belongs to the
  admin sale-rules bundle; flagged to the coordinator rather than filed, because it needs that
  panel's write path checked before it is a claim.
- **The currency-mismatch guard is unreachable from the cart door.** No cart caller passes a
  requested currency, so `currency === baseCurrency` and both branches of the price resolver return
  the same transaction currency. `lines.test.ts` S8 asserts the invariant the guard defends rather
  than pretending to trip it. The guard is left in place: removing one because today's only call site
  cannot reach it is how the next caller gets hurt.
- **Adding a reserved piece is itself a 409**, so a basket for the all-or-nothing scenario can only
  be assembled before the rival's hold. `reserve.test.ts` S4 was written the other way first, got a
  200, and read exactly like a missing guard.

## On existing coverage

`test/integration/cart-api.test.ts` already exercises this surface at the flow level. The
multi-coupon **arithmetic** in particular (two 50% codes leave a quarter standing) is held there and
is deliberately not restated — two tests of one rule disagree the day the rule changes. These
scenarios own the endpoint contract instead: which codes end up attached, what the refusals are, and
whether the totals follow. `POST_cart_coupon.md` says so where a reader would otherwise see a gap.
