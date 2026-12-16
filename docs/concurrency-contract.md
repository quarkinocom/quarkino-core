# The concurrency contract

> How this codebase claims a thing. Four idioms, the criteria for choosing between them, and the
> reference implementation of each. Written in wave 3 (`docs/milestones/wave3-races.md`), because
> all four already existed — each correct, each documented, each local to the file that needed it,
> and none of them reachable as a shared word. Twelve reported defects are the sites that had to
> decide without one.

## The one sentence

> **A value is read, a decision is made from what was read, and the write that acts on the decision
> cannot refuse.**

That is every defect in family R. The repair is always the same shape — _make the write able to
refuse_ — and the four idioms below are the four ways to do it.

## How to tell whether you need one

Ask of a write: **does its correctness depend on something that was true when you read it?**

- "Set this label's colour to red" — no. Last write wins, and that is correct.
- "Mark this OTP consumed **because it was unconsumed**" — yes.
- "Settle this payment **because it was pending**" — yes.
- "Create this order **because this cart was not already checked out**" — yes.

If the answer is yes, the precondition has to travel **with** the write, in the same statement or
under the same lock. A precondition checked in a previous statement is a precondition that was true
once.

---

## A — the conditional write

**Put the precondition in the `WHERE`, and treat "no rows matched" as the refusal.**

```ts
const { count } = await prisma.otpToken.updateMany({
  where: { id, consumedAt: null }, // ← the precondition, in the write
  data: { consumedAt: new Date(), userId },
});
if (count === 0) throw new InvalidOtpError(); // somebody else spent it
```

The default answer. One statement, no lock held across a round trip, and it composes with anything.

**Reference:** `moveUnitAvailability`, `src/repositories/cart/reservation.repository.ts` — which
uses `$executeRaw` because its rule compares two _columns_ (`quantity > stop_sell_threshold`), which
a Prisma `where` cannot express. Its comment already named the family before this document existed:

> A read-then-decide would let two concurrent customers both pass it and both take the last piece.

**When it is wrong:** when the decision needs more than one row, or when the effect is not a
database write at all (calling a payment gateway) — use **C** for the first and **C** or **B** for
the second.

> ⚠️ **`count` is the claim, so the count has to be real.** Prisma has open reports of `updateMany`
> dropping non-primary-key predicates on MySQL ([#28840], [#10207]) and of a `SELECT`-then-`UPDATE`
> shape ([#8612]). This project is PostgreSQL and `test/integration/conditional-update.test.ts`
> proves the emitted statement carries both predicates. **If that test ever moves to another
> engine, it is the test that tells you, not the nine handlers that depend on it.**

[#28840]: https://github.com/prisma/prisma/issues/28840
[#10207]: https://github.com/prisma/prisma/issues/10207
[#8612]: https://github.com/prisma/prisma/issues/8612

---

## B — insert first, catch the violation

**Let a unique constraint be the claim. Write the row before doing the work, not after.**

```ts
try {
  await prisma.webhookEvent.create({ data: { id: event.id, type: event.type } });
} catch (error) {
  if (isUniqueViolation(error)) return reply.code(200).send({ received: true }); // already claimed
  throw error;
}
await handleStripeEvent(event); // only the winner gets here
```

The answer whenever the thing being claimed **has a natural identity** — a provider's event id, an
idempotency key, "one open window per user". The index is the only participant that sees both
callers, so it is the only one that can decide.

**Reference:** `recordReceipt`, `src/services/notifications/receipts.service.ts`, whose docblock
states the rule and the reason:

> Deduplicate on the PROVIDER's event id, in the database, by unique constraint and caught
> violation. Check-then-insert is the canonical webhook race and it loses under exactly the
> concurrency a retrying provider produces.

**The ordering matters twice.** Claim _before_ the effect, or the window is the whole handler. And
if the effect fails, the claim must not survive it — a claim that outlives a failed handler is a
payment nobody will ever process, because the provider's retry will be answered "already done".

**Use `isUniqueViolation` from `src/database/unique-violation.ts`.** It used to be written
fifty-seven times; see that module's docblock for what that cost.

---

## C — `SELECT … FOR UPDATE`

**Serialise a whole region against one row.**

```ts
await prisma.$transaction(async (tx) => {
  await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
  // everything from here to COMMIT sees a consistent order, and nobody else is in here
});
```

For a decision that spans **several rows or several reads** — an allocation computed from a
balance, a refund checked against what has already been refunded. **A** cannot express "these four
things together"; a lock can.

**Reference:** `claimOrderRefund`, `src/services/order/refund-claim.ts`, which also documents the
half people get wrong: **the gateway is called outside the transaction.** Holding a database lock
across a network call to a payment provider is how a slow provider becomes a database outage.

**Costs:** the lock is held for the region, so keep the region short and take locks in a consistent
order (this codebase sorts ids before locking — see `holdCartForCheckout`).

### C′ — when there is no row to lock: an advisory lock on the NAME

`FOR UPDATE` locks rows that exist. Two cases defeat it, and both have been paid for here:

| the decision is about         | why a row lock misses it                                                                                                                                                             | what was done                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| rows that are not there yet   | an admin saving a dashboard layout for the first time has none, so `FOR UPDATE` over their widgets locks nothing and two first saves collide exactly as before                       | `pg_advisory_xact_lock(hashtext('dashboard:<adminId>'))` (#808)      |
| a set spanning **two tables** | an administrator stops being one when their `users` row changes _or_ when a `role_assignments` row does; locking the admin rows serialises one mechanism and leaves the other racing | `pg_advisory_xact_lock(hashtext('instance:administrators'))` (#1078) |

**What has to be serialised is the question, and a question is a name rather than a row.** The lock
is transaction-scoped, so the commit or the rollback releases it and there is nothing to unlock by
hand.

🔴 **Choosing the key is the whole decision, and correctness cannot check it for you.** #808's
invariant is per-admin, so a global key there is an over-fix that produces _identical correct
answers_, only slower — it passed every correctness assertion and had to be caught by asserting
_waiting_. #1078's invariant is the size of one instance-wide set, so a per-admin or per-door key is
a lock that does not hold — and three per-door keys passed three of that file's four scenarios.
Ask what the invariant is ABOUT, then key the lock on exactly that.

**Reference:** `lockAdministratorFloor`, `src/services/authz/guards.ts`; `replaceLayoutForAdmin`,
`src/repositories/dashboard/dashboard-widget.repository.ts`.

---

## D — the conditional write, with a recovery branch

**A, plus a read that explains a zero.**

```ts
const updated = await tx.$executeRaw`
  UPDATE numbering_series SET current_value = ${atLeast}
   WHERE key = ${seriesKey} AND period_key = ${periodKey} AND current_value < ${atLeast}`;
if (updated === 0) {
  // Either the counter is already past it (fine) or the series is counting a
  // different period, which the caller has to resolve.
  const series = await tx.numberingSeries.findUnique({ where: { key: seriesKey } });
  …
}
```

When **zero rows matched** has more than one cause and the caller must tell them apart. The recovery
read is allowed to be non-atomic precisely because it is not the decision — the write already
happened, or already did not.

**Reference:** `raiseSeriesFloor`, `src/services/numbering/numbering.service.ts`.

> 🔴 This is also the shape that fools a census. `raiseSeriesFloor`'s recovery branch contains an
> `update({ where: { key } })` with no precondition, so a scan for identity-only writes flags it —
> correctly by its own predicate, and wrongly about the code. `test/endpoint/_meta/claim-sites.test.ts`
> exists so that each such site declares which of A–D it is, instead of being re-triaged.

---

## Testing a claim

**🔴 Two concurrent requests are not a reproduction.** Measured against a returning account in
`test/endpoint/auth/otp-verify-concurrency.test.ts`:

| concurrent requests | sessions issued |
| ------------------- | --------------- |
| 2                   | 1               |
| 3                   | 2               |
| 4                   | 3               |
| 6                   | 5               |
| 8                   | 8               |

At n = 2 the second request's read lands after the first request's write often enough that the test
is flaky in-process — and the issues ask for two. **Use eight**, and assert a **property** —
"exactly one", "more than one" — never a number. The number is a property of the machine; the claim
is not.

**And a sequential test proves nothing here.** Every one of these defects passes its sequential
scenario; that is why they shipped. A scenario that does not run its requests concurrently is a test
of the happy path wearing the name of a race.

## Where the rules live

|                                       |                                               |
| ------------------------------------- | --------------------------------------------- |
| the predicate                         | `src/database/unique-violation.ts`            |
| the `_meta` rule that keeps it single | `test/endpoint/_meta/db-helpers.test.ts`      |
| the registry of identity-only writes  | `test/endpoint/_meta/claim-sites.test.ts`     |
| the proof that `count` is a claim     | `test/integration/conditional-update.test.ts` |
| the wave that wrote all of this       | `docs/milestones/wave3-races.md`              |
| the failure shapes behind the rules   | `docs/milestones/lane-contract.md`            |
