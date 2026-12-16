# fix(payments): a card refund is claimed under the order's lock before it is paid out

Closes #573, #665.

Round 4, lane A. Two critical money defects on the card-refund path, both of them the same defect
class — **an unbounded payout** — at two call sites. Each is its own commit, so the second can be
dropped cleanly if the reading behind it is not accepted.

## #573 — two concurrent refunds both call the gateway

`pre.refund_payment` decided the refund amount from the order `transitionOrder` had read **before**
the transaction opened, called the gateway on that stale snapshot, and then wrote

```ts
ctx.patch.refundedCents = ctx.order.refundedCents + allocation.amountMinor; // absolute
```

Three properties combined, and all three were needed:

1. the read that decides sat outside any transaction, so two callers saw the same snapshot;
2. the gateway was called on it, before anything was written and before any row was locked —
   nothing can undo that;
3. `refundedCents` was an absolute assignment computed from the stale value, so the second write
   silently swallowed the first.

An order paid €100, two €60 refunds at the same moment: both read `refundedCents = 0`,
`allocateRefund` allowed €60 to each because neither could see the other, **both called the gateway
— €120 left** — and both wrote 60. The books said €60 and looked entirely reasonable. The
discrepancy existed only on the gateway's statement.

`allocateRefund` was never wrong. It bounds each refund against the balance it is shown, and it was
shown a balance nobody was holding.

### The fix

A new `src/services/order/refund-claim.ts` owns the decision. **Claim first, call second:**

1. open a transaction, `SELECT … FOR UPDATE` the order, and **re-read the money columns under the
   lock** — the read that decides is inside the lock, not just the write;
2. allocate against the locked value and commit the claim as
   `refundedCents: { increment: … }` — never an absolute assignment;
3. call the gateway **after the commit**, outside any transaction, on the claimed amount.

A second caller blocks on the lock, wakes with the first caller's claim already in `refundedCents`,
and allocates against what is genuinely left — nothing, for a second full refund, in which case it
never calls anything.

⚠️ **The gateway is deliberately not called inside the transaction.** That would hold the order's
row lock across a network round-trip, and a provider timeout would become a stuck transaction
pinning the order. That trade is worse than the bug. It is the same call `renewal.service.ts` makes
for the recurring charge run (M48 T48.4b), and this fix borrows that file's vocabulary throughout.

`pre.refund_payment` is now four lines and computes nothing: it cannot decide an amount correctly,
so it does not try. `ctx.patch.refundedCents` is gone — the claim has already committed it, and
setting it again from the stale read would put the lost write straight back.

### The two defences behind it, neither of which is the fix

- **`{ increment }`, never an absolute assignment.** On its own it fixes nothing — both gateway
  calls have already happened by then — but it removes the lost write that made the books disagree
  with the money.
- **An idempotency key derived from the claim**, `refund:order:{orderId}:{refundedBefore}:{amount}`,
  threaded through `PaymentRefundInput` → `refundPaymentIntent` → `stripeRequest` (which already set
  the `Idempotency-Key` header; nothing new at the HTTP layer). It is derived from the claim's
  **content** rather than minted per attempt, which is what makes the release-and-retry path safe: a
  refused call gives the claim back, so the retry re-derives the identical key and a "failure" that
  had in fact reached the gateway is answered from its first response instead of being paid again.

### What actually makes the crash window safe, stated because it is easy to credit the wrong thing

A crash between the commit and the gateway call is safe **by construction**, not by the idempotency
key. After the commit, `refundedCents` already carries the claim, so a retry allocates from what is
left and cannot pay the same money out twice — whether or not the first call ever reached the
gateway. The key covers a different and narrower case (release-and-retry, and a redelivered call).

Both are asserted, and asserted separately, so nobody later removes the load-bearing one because a
test appeared to credit the other.

## #665 — a claim refund pays out and is never recorded against the order

Found while reading the refund path for #573, and it is worse: **no concurrency is required.**

`pre.refund_claim` (`src/services/order/claim/effects.ts`) reads `order.refundedCents` to bound the
card portion, calls the gateway, and then writes `refundedMinor` on the **Claim**. Grepping
`refundedCents` across `src/services/order/claim/` returned exactly one hit — that read. Nothing in
the claim path ever incremented `Order.refundedCents`.

So: a claim accepted for €60 pays €60 and leaves `Order.refundedCents` at 0. An ordinary refund on
the same order then computes `remaining = 100 − 0 = 100` and pays €100. **€160 leaves a €100
order, sequentially, one operator, no race.** Both records are internally consistent and neither is
wrong on its own.

It is an omission rather than a design: the path already reads `order.refundedCents` as its bound.
If a separate Claim ledger were intended, that read would have to consult both — it does not. The
read and the missing write are two halves of one intention and only one was written.

The fix routes the claim path through the same `refundOrderPayment`, so the money leaving counts
against the order it left. `Claim.refundedMinor` keeps recording the claim's own amount; it simply
stops being the only record.

## How this is verified, and how it is not

**Every assertion counts what reached the GATEWAY, not what is in the database.** In the failure
case the database is consistent — it says €60 — so reading the order proves nothing. The tests count
calls to a fake provider.

**The smallest unit that carries the property is raced.** Two concurrent `transitionOrder` calls
serialise on the connection pool long before they reach the decision and pass against _any_
implementation including the broken one — the trap M48 hit on T48.3b and M42 on #662. So
`refundOrderPayment` is raced directly, both callers handed the same order id, and only the lock
decides.

`test/integration/order-refund-concurrency.test.ts` (11 tests):

| AC  | Test                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------- |
| 1   | two full refunds race → exactly one gateway call; two overlapping €60s → €100 total paid, clamped not refused |
| 2   | two concurrent partials that fit → both paid, `refundedCents` is their **sum**                                |
| 4   | the claim's key is sent, and the **same** key on a retry after a refused call                                 |
| 4   | a crash between claim and call → the retry takes only what is left (safe by construction)                     |
| 5   | two sequential partials both count — the lost-write assertion                                                 |
| 6   | the order's row is lockable `NOWAIT` **at the instant of the gateway call**, read inside the fake             |
| 6   | …and the claim itself does block on a held row, so the above is not satisfied by never locking                |

`test/integration/claim-refund-accounting.test.ts` (#665) adds the sequential case named explicitly:
€60 by claim, then €100 by order, counting what reached the gateway.

### Verified by breaking it

Each guard was broken with the fix committed first, the suite re-run, and the file restored with
`git checkout --`. What each is worth is recorded because two of these are not what a reader would
guess:

| Sabotage                                                                                          | Result                                                                                              |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| remove `FOR UPDATE` from `claimOrderRefund`                                                       | **2 fail** — `€120 must never leave a €100 order: expected 12000 to be 10000`                       |
| restore the pre-fix shape (deciding read outside the transaction **and** the absolute assignment) | **3 fail** — including `expected 2500 to be 5500`, the lost write                                   |
| restore the absolute assignment **alone**, keeping the locked re-read                             | ⚠️ **nothing fails**                                                                                |
| remove the order increment from `pre.refund_claim` (#665)                                         | **5 fail** — including `expected [ 6000, 10000 ] to deeply equal [ 6000, 4000 ]`, which is the €160 |

⚠️ **The third row is information, not a pass, and it is not a gap in the tests.** Under the lock,
`order.refundedCents + amount` _is_ the increment — arithmetically the same write. The absolute
assignment was only ever a lost write in combination with the stale read, which the second row
covers. `{ increment }` stays as defence in depth: it states the intent at the point of the
read-modify-write and does not depend on the re-read staying where it is. But it is **not** what
makes exactly-once true, the file header says so, and a comment that had named the sequential test
as its sabotage target was wrong and was corrected in `bf0d2daf`.

The order path has no FK insert (the claim is an `UPDATE` on the order row itself), so removing
`FOR UPDATE` genuinely leaves the read-modify-write unserialised — unlike M48 T48.4b, where an FK
key-share lock hid the same removal. The first row is a real result, not a coincidence.

One test also passed under the `FOR UPDATE` removal that a reader might expect to fail — "blocks a
second claim while the first is still deciding". That is correct: `tx.order.update` still blocks on
a held row lock even without the explicit `SELECT`. It asserts that the claim does not reach the
gateway while the row is held, which remains true; it is not an exactly-once assertion.

## Three existing tests were changed, and why that is not what it looks like

"I changed another milestone's test" is a sentence that should make a reviewer stop, so here is
exactly what changed and what did not.

`refundPaymentIntent(paymentIntentId, amountMinor)` gained a third parameter — the idempotency key.
Three existing tests pinned the call's **exact arguments** with `toHaveBeenCalledWith`, so all three
failed on the new argument alone:

| Test                                                | Before                 | After                             |
| --------------------------------------------------- | ---------------------- | --------------------------------- |
| `admin-orders` — refunds a paid order via Stripe    | `("pi_…", totalCents)` | `+ "refund:order:{id}:0:{total}"` |
| `order-rules-snapshot` — 22% survives a rate change | `("pi_1", 122000)`     | `+ "refund:order:{id}:0:122000"`  |
| `order-rules-snapshot` — AC5, a partial refund      | `("pi_2", 61000)`      | `+ "refund:order:{id}:0:61000"`   |
| `wallet-checkout` — AC6, the store-credit portion   | `("pi_refund", 7000)`  | `+ "refund:order:{id}:0:7000"`    |

**No expectation about behaviour changed in any of them.** The intent id and the amount each test
asserted are byte-for-byte what they were; each gained one argument and nothing else. Every other
assertion in those tests — the payment status, the wallet credit, the audit row, the tax figures —
is untouched.

The `wallet-checkout` one is worth calling out rather than burying: its key is
`refund:order:{id}:0:7000`, derived from the **card** amount on an order that also spent €30 of store
credit. That test now says out loud that the key is scoped to what the gateway actually captured,
which is a genuinely useful thing for the wallet-split test to assert.

## Two fail-closed registries

The new file trips two of the meta gates, and both entries are decisions rather than silencing:

- **`history-writes.test.ts` → EXEMPT.** `refund-claim.ts` writes `refundedCents` and nothing else,
  in both directions. It is not a tracked `Order` field, deliberately: it is a running total that
  moves because money moved, not because somebody edited it. That a refund happened, when, and on
  whose instruction is already recorded by the `OrderEvent` and `OrderTransition` the workflow
  writes — the same reason `transition.service.ts` is exempt, and D37.4's rule against recording one
  fact in two shapes.
- **`organization-scope-reads.test.ts` → DELIBERATELY_UNSCOPED.** `claimOrderRefund` reads the order
  under its own row lock, and the read must BE the locked one. Narrowing it would mean an authorised
  refund silently claiming nothing when the acting context did not match — money moving without a
  record, which is the failure that gate exists to prevent. The order id reaches it from a caller
  that already resolved and authorised the order through its own organisation-narrowed read.

## Files

| File                                                                             | Why                                                                |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `src/services/order/refund-claim.ts`                                             | new — the claim, the release, and the claim-then-call unit         |
| `src/services/order/workflow/effects.ts`                                         | `pre.refund_payment` delegates; `allocateRefundForOrder` moved out |
| `src/services/order/claim/effects.ts`                                            | `pre.refund_claim` delegates (#665)                                |
| `src/services/payments/providers/types.ts`                                       | `idempotencyKey?` on `PaymentRefundInput`                          |
| `src/services/payments/providers/stripe.provider.ts`, `src/lib/stripe/stripe.ts` | thread it to the header                                            |
| `test/integration/order-refund-concurrency.test.ts`                              | new — #573                                                         |
| `test/integration/claim-refund-accounting.test.ts`                               | new — #665                                                         |
| `test/integration/admin-orders.test.ts`                                          | the endpoint-level refund assertion now pins the key               |

No schema change, no migration, no new endpoint, no registry touched.

### Considered and declined: an `OrderRefundAttempt` table

T48.4b's claim is a row (`SubscriptionChargeAttempt`), and mirroring it was the obvious move. It was
declined deliberately: **the locked increment already is the claim** — it is what bounds the next
allocation, which is exactly what makes the crash window safe. A table would buy an audit trail of
failed and indeterminate attempts, which is a reporting want and a different issue, at the cost of a
migration and two fail-closed registries on a defect lane. Filed as an idea rather than built.

## Gate

Run unpiped, one command per line, each exit code read.

```
TYPECHECK=0    BUILD=0        INVENTORY=0   (615 endpoints)
LINT=0         FORMAT=0       BUNDLES=0     (95 bundles)
```

```
TEST_WORKERS=5 npx vitest run
Test Files  588 passed (588)
     Tests  5629 passed (5629)
SUITE_EXIT=0                      # believed, not inferred — and no `Unhandled` in the log
```

Rebased onto `origin/main` at `7ad0a809` (main had not moved) and re-gated after the rebase.

No pinned count changed. No schema, no migration, no new endpoint, no new bundle.
