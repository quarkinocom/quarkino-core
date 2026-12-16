# Round 4, lane A — #573: two concurrent refunds both pay out

> **One issue, and it is the only open defect in this repository that loses real money.**
> Open since the round-2 merge, `priority::critical`, and three milestone rounds have gone past it.
> It is small, isolated, and it is why this lane exists on its own rather than inside a tech-debt
> sweep.

## The defect, read rather than inferred

`src/services/order/workflow/effects.ts`, `pre.refund_payment`. Three properties combine:

1. **The order is read outside any transaction.** `transitionOrder` calls `findOrderById` before the
   transaction opens, so two callers get the same snapshot.
2. **The provider is called on that stale read** — before anything is written and before any row is
   locked. Nothing can undo it afterwards: the money is gone.
3. **`refundedCents` is an absolute assignment**, computed as `ctx.order.refundedCents + amount`
   from the stale value. Last write wins.

An order paid €100; two €60 refunds are issued at the same moment. Both read `refundedCents = 0`,
`allocateRefundForOrder` allows €60 to each because neither can see the other, **both call Stripe —
€120 leaves** — and both write `refundedCents = 60`. The shop is €60 down with nothing recording it,
and the discrepancy appears only in the provider's own statement.

`allocateRefundForOrder` is correct and insufficient: it bounds each refund individually.

## The shape of the fix

**Claim the refund atomically BEFORE calling out, and call out OUTSIDE the transaction.**

1. Open a transaction, `SELECT … FOR UPDATE` the order, re-read `refundedCents` under the lock,
   compute the allocation against the locked value, write the claim, commit.
2. Call the provider **after** the commit, on the claimed amount.
3. Record the outcome against the claim.

⚠️ **Do NOT call the provider inside the transaction.** It holds a row lock across a network
round-trip, and a provider timeout becomes a stuck transaction holding the order. That trade is
worse than the bug.

**Two defences behind it, neither of which is the fix:**

- **`refundedCents: { increment: … }`**, never an absolute assignment. On its own this fixes nothing
  — both provider calls have already happened — but it removes the lost write that makes the books
  disagree with reality.
- **An idempotency key on the provider call**, derived from the claim rather than generated per
  attempt, so a retry after a crash between commit and call cannot pay twice. This is the only thing
  that covers the window the two-phase shape leaves open, and Stripe supports it directly.

**T48.4b solved the same problem an hour away from here** — "the recurring charge run, with the
decision inside the lock" — and its MR records both money bugs it found. Read it before designing
this one; the shapes are the same and the vocabulary is already in the codebase.

## How this is verified, and how it is NOT

**Assert what reached the GATEWAY, not what is in the database.** The database is consistent in the
failure case: it says €60. The provider is where the truth is, so the test counts provider calls with
a fake provider. This is M48's technique from T48.4b and it is the only assertion that can see this
defect.

**Race the smallest unit that carries the property.** Two concurrent `transitionOrder` calls will
serialise on the connection pool and pass against ANY implementation, including the broken one —
that is the trap M48 hit on T48.3b and M42 on #662. Race the claim function directly, with both
callers handed the same order id, so both reach the conditional write by construction and only the
lock decides.

**Verify by breaking it.** Remove the `FOR UPDATE`, or restore the absolute assignment, and watch the
test fail naming the problem. ⚠️ **If the break does NOT fail the test, that is information, not a
pass** — an FK insert or an unrelated row lock may be serialising the path, which is exactly how M40
and M48 both got a false green. Find the cause before recording it verified.

## Acceptance criteria

1. Given two concurrent refunds that together exceed the refundable amount, then **exactly one
   provider call is made** — asserted by counting calls to a fake gateway, not by reading the order.
2. Given two concurrent refunds that together fit, then both are made and `refundedCents` equals
   their sum — the fix must not refuse legitimate concurrent refunds.
3. Given the `FOR UPDATE` removed, then AC1 FAILS — verified by doing it.
4. Given a crash between the commit and the provider call, then a retry does not pay twice — the
   idempotency key is asserted, not assumed.
5. Given the absolute assignment restored, then a test fails on the lost write.
6. Given a provider timeout, then the transaction is not held open across it — asserted structurally.

## Scope

`#573` only. Do not widen this into a refund refactor; the money path is delicate and a small,
verified change is worth more than a better-shaped one. Anything else found goes to an issue.
