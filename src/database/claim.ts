/**
 * @file src/database/claim.ts
 * @description Idiom **A** of `docs/concurrency-contract.md`, with a name.
 *
 * ## What it is for
 *
 * A write whose correctness depends on something that was true when you read it
 * has to carry that precondition into the write itself. `claim` is the shape of
 * that, so the call site reads as what it is — an attempt that can fail — rather
 * than as an update that happens to have an extra `where` key:
 *
 * ```ts
 * const won = await claim(prisma.otpToken, { id, consumedAt: null }, { consumedAt: new Date() });
 * if (!won) throw new InvalidOtpError();
 * ```
 *
 * ## Why it is this thin
 *
 * Because the interesting decision is **which precondition**, and no helper can
 * make that for you. Wrapping `updateMany` buys one thing: `count === 0` stops
 * being a number the caller might forget to look at and becomes a boolean the
 * type system makes them handle. Everything beyond that — the raw-SQL escape
 * hatch for column-to-column comparisons (`moveUnitAvailability`), the row lock
 * for multi-row decisions (`claimOrderRefund`) — stays visible at the call site,
 * because a helper that hid the difference would be a helper that let somebody
 * pick the wrong one without noticing.
 *
 * 🔴 **`count` is only a claim while the database says so.** See the warning
 * under idiom A in the contract, and `test/integration/conditional-update.test.ts`,
 * which asserts the emitted statement carries the precondition.
 */

import type { Prisma } from "../generated/prisma/client.js";

/** The shape every Prisma model delegate shares, narrowed to what `claim` uses. */
interface ConditionalWritable<W, D> {
  updateMany(args: { where: W; data: D }): Prisma.PrismaPromise<{ count: number }>;
}

/** The same, for the delete half. */
interface ConditionalDeletable<W> {
  deleteMany(args: { where: W }): Prisma.PrismaPromise<{ count: number }>;
}

/**
 * Attempt a write that is allowed to lose.
 *
 * Returns `true` when this caller's write is the one that happened, and `false`
 * when the precondition in `where` no longer held — because somebody else got
 * there first, or because it never held at all. **The two are indistinguishable
 * by design**: a caller that needs to tell them apart is idiom **D** and owes a
 * recovery read.
 */
export async function claim<W, D>(
  model: ConditionalWritable<W, D>,
  where: W,
  data: D,
): Promise<boolean> {
  const { count } = await model.updateMany({ where, data });
  return count > 0;
}

/**
 * The same attempt, when the caller needs to know **how many** rows it claimed.
 *
 * For a claim over a set — "expire every hold older than this" — where zero is
 * routine and the number is the useful part.
 */
export async function claimMany<W, D>(
  model: ConditionalWritable<W, D>,
  where: W,
  data: D,
): Promise<number> {
  const { count } = await model.updateMany({ where, data });
  return count;
}

/**
 * Delete at most one row, and say whether it was there (#842).
 *
 * Idiom **A** applied to a delete. The shape it replaces is a service that
 * reads the row, throws `NotFoundError` if it is gone, and then calls
 * `prisma.X.delete({ where: { id } })` — which throws `P2025` if the row went
 * in between, and that error escapes the handler as a **500** where the
 * contract documents 404.
 *
 * ```ts
 * if (!(await deleteIfPresent(prisma.coupon, { id, organizationId }))) {
 *   throw new NotFoundError({ messageKey: "coupon.not_found" });
 * }
 * ```
 *
 * 🔴 The pre-check does not move into a `catch`; it **disappears**. One
 * statement asks and answers, so there is no window between them for anything
 * to change, and the loser of a race gets the same 404 as a caller who was
 * simply second. It costs one round trip instead of two — and where the
 * pre-check was doing the organisation narrowing, folding it into the `where`
 * makes that narrowing structural rather than sequential.
 *
 * Reach for `delete` directly only where the row's absence is a genuine
 * invariant violation that should crash rather than answer, and for a write
 * that must return the ROW it removed.
 */
export async function deleteIfPresent<W>(
  model: ConditionalDeletable<W>,
  where: W,
): Promise<boolean> {
  const { count } = await model.deleteMany({ where });
  return count > 0;
}
