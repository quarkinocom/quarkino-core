import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import type { OrgScope } from "../authz/scope.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { isRefundInFlight, REFUND_IN_FLIGHT_MS, releaseRefundClaimLocked } from "./refund-claim.js";

/**
 * Resolving a refund attempt nobody ever heard back about (M68 T68.2, #678).
 *
 * ## The state this exists to end
 *
 * A gateway call that never answers leaves an `OrderRefundAttempt` in `ERROR`,
 * and D50.15 deliberately does NOT release its claim: releasing money that may
 * already be in flight is #573 reached by a different road. That is the right
 * default and it is the safe direction — and it had no way out. The amount sat
 * outside the refundable total permanently, and "permanently" is not a resting
 * state anybody chose. It surfaced months later as "why can I not refund this
 * customer", with no path in the product and nothing written down.
 *
 * ## So this is NOT a release button, and that is the design
 *
 * An operator does not decide to let the money go. They go to the provider's
 * statement, find out what actually happened, and **record what they found**.
 * The two outcomes are the two things the statement can say:
 *
 *   - **SUCCEEDED** — the money left. The claim was right all along, so
 *     `refundedCents` does not move; the row simply stops being an open
 *     question.
 *   - **FAILED** — it did not. The claim is given back, exactly as a refusal
 *     would have given it back, and the amount is refundable again.
 *
 * ## 🔴 A HUMAN DECISION MUST NEVER READ AS THE GATEWAY'S OWN ANSWER
 *
 * `answeredAt` means the gateway told us. `resolvedAt` means a person decided.
 * They are never both set, and nothing here writes `answeredAt` — an operator's
 * reconstruction is a different KIND of fact from a provider's reply, and #678
 * AC3 is that the two must stay distinguishable. Recording it as a fact rather
 * than as a note is what makes it survive: a later aggregate over "attempts the
 * gateway answered" can be written correctly by somebody who never read this
 * comment.
 *
 * The outcome enum is deliberately unchanged. See the schema comment on
 * `resolvedAt` for why `RESOLVED_*` values would have been the expensive shape.
 *
 * ## The lock, and why the release is not a second decrement
 *
 * Everything happens inside the ORDER's `FOR UPDATE`, taken before the attempt
 * is read — the same discipline `claimOrderRefund` follows, and for the same
 * reason: a decision computed from a row read outside the lock is the stale
 * snapshot #573 is. Two operators resolving the same attempt therefore
 * serialise, and the second finds a terminal row and is refused, so the claim
 * is given back once (AC 6).
 *
 * The give-back itself is `releaseRefundClaimLocked`, the same function the
 * gateway-refusal path uses. A second decrement that agreed with it today would
 * be the pair that silently diverges tomorrow.
 */

/** What an operator establishes. Not a free choice — it is what the statement said. */
export type RefundResolutionOutcome = "SUCCEEDED" | "FAILED";

export interface ResolveRefundAttemptInput {
  attemptId: string;
  outcome: RefundResolutionOutcome;
  /** What they found out, and where. Required, trimmed, never blank. */
  note: string;
  /**
   * The gateway's own reference, if the provider gave them one while they were
   * asking (#677 AC 6). Recorded as `OPERATOR`, never as `GATEWAY`: what a
   * person copied off a statement and what the gateway reported on the call are
   * different facts, and only one of them was machine-read.
   */
  refundRef?: string;
  actorId: string;
  /** The acting organisation's narrowing, so a resolution cannot cross one. */
  organizationId: string;
  orgScope: OrgScope;
}

/** The attempt as an operator reads it, with the order it belongs to. */
const ATTEMPT_SELECT = {
  id: true,
  orderId: true,
  outcome: true,
  amountMinor: true,
  currencyCode: true,
  refundedBeforeMinor: true,
  providerKey: true,
  refundRef: true,
  refundRefSource: true,
  failureReason: true,
  claimedAt: true,
  answeredAt: true,
  resolvedAt: true,
  resolvedByActorId: true,
  resolutionNote: true,
  order: { select: { id: true, orderNumber: true, refundedCents: true, currency: true } },
} satisfies Prisma.OrderRefundAttemptSelect;

export type ResolvableAttempt = Prisma.OrderRefundAttemptGetPayload<{
  select: typeof ATTEMPT_SELECT;
}>;

/**
 * The outcomes an operator may resolve FROM.
 *
 * `ERROR` is the case the feature exists for. `PENDING` is included because a
 * process that died between the claim and the gateway call leaves one, and it
 * is the same question — nobody knows what happened — reached by a different
 * accident. `SUCCEEDED` and `FAILED` are excluded: this is an escape hatch for
 * the indeterminate case, not a way to rewrite history (AC 4).
 */
export const RESOLVABLE_OUTCOMES = ["PENDING", "ERROR"] as const;

/**
 * 🔒 The organisation narrowing for a model scoped through its PARENT.
 *
 * `OrderRefundAttempt` is `scoped("Order")`, so it carries no `organizationId`
 * of its own and the narrowing has to reach through the relation. Written once,
 * here, and used by both the queue and the resolution — a list that narrows and
 * a write that does not is the leak with an extra step.
 *
 * ⚠️ **No fail-closed guard covers this.** Both organisation registries derive
 * their model sets from `scopingColumns()`, which yields only models with their
 * own organisation column, so nothing examines a read of this model at all
 * (#688). That is precisely why the narrowing is a named helper with its own
 * two-organisation test rather than an inline spread somebody can forget.
 */
export function attemptOrgWhere(
  orgScope: OrgScope,
  organizationId: string,
): Prisma.OrderRefundAttemptWhereInput {
  return { order: whereForOrg(orgScope, organizationId) };
}

export interface AttemptQueueFilter {
  /** The list contract's predicate: the date range, the id set and the search. */
  filter?: Prisma.OrderRefundAttemptWhereInput;
  organizationId: string;
  orgScope: OrgScope;
  /** PENDING attempts claimed before this instant; the in-flight window's end where left out. */
  staleBefore?: Date;
  skip: number;
  take: number;
  orderBy?: Prisma.OrderRefundAttemptOrderByWithRelationInput[];
}

/**
 * The attempts that need a decision (#678 AC 8).
 *
 * A resolution surface nobody can find is one nobody uses, so the queue is the
 * feature rather than a convenience on top of it: `ERROR` always, and `PENDING`
 * only once it is older than the threshold (by default the time a call can
 * still be answered, #254: from then on it holds its order's refunds back),
 * because a `PENDING` row seconds old
 * is a refund in flight and putting it in front of an operator would invite
 * them to resolve a call that is still running.
 *
 * Oldest first, like the claim queue: what has been sitting longest is what is
 * at risk.
 */
export async function listAttemptsNeedingDecision(
  filter: AttemptQueueFilter,
): Promise<{ rows: ResolvableAttempt[]; total: number }> {
  const where: Prisma.OrderRefundAttemptWhereInput = {
    ...attemptOrgWhere(filter.orgScope, filter.organizationId),
    // What the caller asked of the list, as a clause of its own: spread, it
    // would share keys with the two beside it.
    AND: filter.filter ?? {},
    OR: [
      { outcome: "ERROR" },
      // A PENDING row is only interesting once it has stopped being plausible:
      // never wholesale, or every refund in flight would be in the queue.
      {
        outcome: "PENDING",
        claimedAt: { lt: filter.staleBefore ?? new Date(Date.now() - REFUND_IN_FLIGHT_MS) },
      },
    ],
  };

  const [rows, total] = await prisma.$transaction([
    prisma.orderRefundAttempt.findMany({
      where,
      select: ATTEMPT_SELECT,
      orderBy: filter.orderBy ?? [{ claimedAt: "asc" }],
      skip: filter.skip,
      take: filter.take,
    }),
    // The same `where`, so the total can never describe a different set than
    // the page it accompanies.
    prisma.orderRefundAttempt.count({ where }),
  ]);
  return { rows, total };
}

/**
 * Record what an operator established about a stuck attempt.
 *
 * Returns the resolved row. Throws `NotFoundError` when there is no such
 * attempt in the acting organisation, `ValidationError` for a blank note, and
 * `ConflictError` — naming WHICH rule refused — when the attempt is already
 * terminal.
 */
export async function resolveRefundAttempt(
  input: ResolveRefundAttemptInput,
): Promise<ResolvableAttempt> {
  const note = input.note.trim();
  if (!note) {
    throw new ValidationError(
      { note: "refund_resolution.note_required" },
      { messageKey: "refund_resolution.note_required" },
    );
  }
  const reference = input.refundRef?.trim();

  return prisma.$transaction(async (tx) => {
    // The attempt is located BEFORE the lock only to learn which order to lock;
    // every decision below is taken from the read that follows it. Narrowed by
    // organisation here as well as there, so a caller outside the organisation
    // never even learns which order the id belongs to.
    const located = await tx.orderRefundAttempt.findFirst({
      where: { id: input.attemptId, ...attemptOrgWhere(input.orgScope, input.organizationId) },
      select: { orderId: true },
    });
    if (!located) throw new NotFoundError({ messageKey: "refund_resolution.not_found" });

    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${located.orderId} FOR UPDATE`;

    // 🔒 RE-READ INSIDE THE LOCK. The row above was read before it and a
    // concurrent operator may have resolved it since; deciding from that read
    // is the stale snapshot the lock exists to rule out.
    const attempt = await tx.orderRefundAttempt.findUniqueOrThrow({
      where: { id: input.attemptId },
      select: { id: true, outcome: true, amountMinor: true, claimedAt: true },
    });

    if (attempt.outcome === "SUCCEEDED" || attempt.outcome === "FAILED") {
      throw new ConflictError({
        // Named separately from every other refusal on this route. Two rules
        // that reject the same input for different reasons are
        // indistinguishable to a status code, and "already terminal" is the one
        // a concurrent second operator sees.
        messageKey: "refund_resolution.already_terminal",
        params: { outcome: attempt.outcome },
      });
    }

    // 🔒 Not while its call may still be answered (#254). Decided as not sent,
    // the claim is given back and the amount can be refunded again, and the
    // call that is still running then pays it out as well.
    if (attempt.outcome === "PENDING" && isRefundInFlight(attempt.claimedAt)) {
      throw new ConflictError({ messageKey: "refund_resolution.attempt_in_flight" });
    }

    // 🔒 FAILED gives the claim back; SUCCEEDED does not. The money either left
    // or it did not, and `refundedCents` already carries the claim — so a
    // SUCCEEDED resolution is correct by doing nothing to it, which is worth
    // saying because "the operator confirmed it" reads like something that
    // ought to move a number.
    if (input.outcome === "FAILED") {
      await releaseRefundClaimLocked(tx, located.orderId, attempt.amountMinor);
    }

    return tx.orderRefundAttempt.update({
      where: { id: attempt.id },
      data: {
        outcome: input.outcome,
        resolvedAt: new Date(),
        resolvedByActorId: input.actorId,
        resolutionNote: note,
        // `answeredAt` is deliberately NOT written. The gateway never answered;
        // that is the whole reason this row is here.
        ...(reference ? { refundRef: reference, refundRefSource: "OPERATOR" as const } : {}),
      },
      select: ATTEMPT_SELECT,
    });
  });
}
