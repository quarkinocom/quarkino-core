import { emit } from "../../events/emit.js";
import { ORDER_STATE_CHANGED } from "../../../modules/commerce/public/events.js";
import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { logger } from "../../../lib/logger.js";
import { captureChange } from "../../history/capture.js";
import {
  findOrderById,
  type OrderWithDetail,
  ORDER_DETAIL_INCLUDE,
} from "../../../repositories/order/order.repository.js";
import {
  ConflictError,
  ForbiddenError,
  MisconfigurationError,
  NotFoundError,
  ValidationError,
} from "../../../utils/app-error.js";
import { getOrderEffect, parseEffectKey } from "./effect-registry.js";
import { effectFailureDetail, recordEffectRun } from "./effect-ledger.js";
import { postEffectKeysOf } from "./post-effects.js";
import { tellIfNeverInvoiced } from "../order-uninvoiced.js";
import { loadOrderWorkflow } from "./workflow.service.js";
import { actorAdminId } from "./types.js";
import type {
  OrderEffectContext,
  ResolvedOrderState,
  ResolvedOrderTransition,
  TransitionActor,
  TransitionInput,
} from "./types.js";

/**
 * The transition executor (M29 T29.13) — the one place an order changes state.
 *
 * The order of operations is the whole design, and each step exists because the
 * alternative is a real failure mode:
 *
 *   1. **resolve** — is this move in the graph at all? A move that is not gets
 *      a 409 that NAMES the states the order could actually go to, because
 *      "invalid transition" without the alternatives is a support ticket.
 *   2. **authorize** — may this actor invoke it? A customer may only invoke a
 *      transition the workflow marks `allowCustomer`; everything else is 403,
 *      whatever the route allowed.
 *   3. **guards** — side-effect-free refusals, reported as 422 with a reason.
 *      Nothing has been written, so there is nothing to undo.
 *   4. **pre-effects** — the outside world (a Stripe refund). These happen
 *      BEFORE the transaction because they cannot be rolled back; if one throws,
 *      the order has not moved.
 *   5. **the transaction** — the state change, the effects, and the `OrderEvent`
 *      in one atomic write. An effect that throws takes all of it with it.
 *   6. **post-effects** — after the commit. A failure here is logged and never
 *      undoes the state change: an email queue being down must not un-ship an
 *      order.
 *
 * ## The effect ledger hangs off HERE, not off each effect (M50 T50.4, #285)
 *
 * Steps 4, 5 and 6 each write an `OrderEffectRun`. That is deliberate placement:
 * a new effect is recorded with no work at its call site, and no effect can
 * forget. `effect-ledger-structure.test.ts` asserts that no handler writes its
 * own row.
 *
 * Guards (step 3) get no row. A guard is a DECISION taken before anything runs
 * — it has no side effect to record, and its refusal is already a 422 with a
 * reason. Recording them would make "which effects have run against this order"
 * unanswerable without a filter.
 */

export interface TransitionResult {
  order: OrderWithDetail;
  transition: ResolvedOrderTransition;
  fromState: ResolvedOrderState;
  toState: ResolvedOrderState;
  /** Post-effects that failed. The state change stands regardless (AC4). */
  postEffectFailures: string[];
}

/** The transitions this actor may invoke from the order's current state. */
export async function availableTransitions(
  stateKey: string,
  actor: TransitionActor,
): Promise<ResolvedOrderTransition[]> {
  const workflow = await loadOrderWorkflow();
  const all = workflow.transitionsFrom.get(stateKey) ?? [];
  return all.filter((transition) => permitted(transition, actor) === null);
}

/**
 * The `paid`/PROCESSING state a settled payment moves an order to from
 * `stateKey`, or null when the workflow offers none (M29 T29.17c). Asking the
 * graph rather than naming "paid" is what lets a shop insert a state between
 * payment and fulfillment; both the Stripe webhook and a fully-wallet-covered
 * checkout resolve their target through here, so they never disagree.
 */
export async function resolvePaidTargetState(stateKey: string): Promise<string | null> {
  const workflow = await loadOrderWorkflow();
  const options = await availableTransitions(stateKey, {
    kind: "system",
    reason: "settle-payment",
  });
  for (const transition of options) {
    const target = workflow.stateByKey.get(transition.toKey);
    if (target?.paid && target.category === "PROCESSING") return target.key;
  }
  return null;
}

/** Null when the actor may invoke it, else the i18n key explaining why not. */
function permitted(transition: ResolvedOrderTransition, actor: TransitionActor): string | null {
  switch (actor.kind) {
    case "system":
      return null; // the worker acts as the workflow itself
    case "customer":
      return transition.allowCustomer ? null : "order.transition_not_yours";
    case "operator":
      // An automatic move a named person caused (#987). `allowAdmin` is skipped
      // deliberately and not by omission: it answers "may an operator hand-pick
      // this?", and nobody picked it — `settle_payment` is `allowAdmin: false`
      // precisely so no admin route may declare an order paid off a list, and
      // an offline receipt confirmed at the desk is not that. What DOES bind is
      // the capability: there is a person here, so the workflow's own gate can
      // be put to them, and until this kind existed it never was.
      if (transition.requiredCapability && !actor.capabilities.has(transition.requiredCapability)) {
        return "order.transition_capability_required";
      }
      return null;
    case "admin":
      if (!transition.allowAdmin) return "order.transition_not_manual";
      if (transition.requiredCapability && !actor.capabilities.has(transition.requiredCapability)) {
        return "order.transition_capability_required";
      }
      return null;
  }
}

/**
 * The 403 `transitionOrder` would throw for this move, thrown with nothing yet
 * written (#987).
 *
 * Threading a real actor into a settlement path created an ordering problem the
 * system actor could not have: `confirmOfflinePayment` settles the LEDGER and
 * then drives the order, so a refusal raised inside `transitionOrder` would
 * leave the attempt `CONFIRMED` against an unpaid order — and the idempotent
 * `if (current.status === "CONFIRMED") return current` branch means the retry
 * never reaches the drive either. The order would be stranded by the repair.
 *
 * Step 2 of the executor's own order of operations exists for exactly this
 * reason, and the answer is to ask it earlier rather than to ask it twice
 * differently: this shares `permitted()`, so the pre-flight and the real check
 * cannot drift apart.
 *
 * A move that is not in the graph at all is NOT refused here — `transitionOrder`
 * answers that with a 409 naming the states the order can actually reach, and
 * pre-empting it with a bare 403 would lose the alternatives.
 */
export async function assertTransitionPermitted(
  fromStateKey: string,
  toStateKey: string,
  actor: TransitionActor,
): Promise<void> {
  const workflow = await loadOrderWorkflow();
  const transition = (workflow.transitionsFrom.get(fromStateKey) ?? []).find(
    (candidate) => candidate.toKey === toStateKey,
  );
  if (!transition) return;
  const denial = permitted(transition, actor);
  if (denial) throw new ForbiddenError({ messageKey: denial });
}

/**
 * Whether this move would be refused BEFORE anything is written: the move
 * exists, the actor may make it, and every guard passes (F-511).
 *
 * The desk numbers a draft, books its slot and claims its codes before the move
 * to finalised, and those writes are committed; a guard that refused the move
 * afterwards left a number, a slot and a code on a draft. Asked first, with the
 * executor's own resolver, permission check and guards (read-only by contract),
 * the refusal is the one `transitionOrder` would give and nothing has been
 * written. A guard that changes its mind between this read and the move is the
 * residue, and no pre-flight can close it.
 */
export async function assertTransitionAllowed(
  orderId: string,
  toStateKey: string,
  actor: TransitionActor,
  input: TransitionInput = {},
): Promise<void> {
  const order = await findOrderById(orderId);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  const { transition, fromState, toState } = await resolveTransition(order, toStateKey);
  const denial = permitted(transition, actor);
  if (denial) throw new ForbiddenError({ messageKey: denial });
  await assertGuardsPass({
    afterCommit: [],
    order,
    transition,
    fromState,
    toState,
    input,
    actor,
    patch: {},
  });
}

/** Every guard of the move says yes, or the first to refuse is a 422. Reads only. */
async function assertGuardsPass(context: OrderEffectContext): Promise<void> {
  const { transition } = context;
  for (const reference of transition.guardKeys) {
    const effect = getOrderEffect(reference);
    if (!effect) throw missingEffect(reference, transition.key);
    const outcome = await effect.run(context, parseEffectKey(reference).arg);
    if (outcome && outcome.ok === false) {
      const messageKey = outcome.reasonKey ?? "order.transition_refused";
      throw new ValidationError(
        { status: messageKey },
        { messageKey, params: outcome.reasonParams },
      );
    }
  }
}

/** Find the transition that moves this order to `toStateKey`, or explain. */
async function resolveTransition(
  order: OrderWithDetail,
  toStateKey: string,
): Promise<{
  transition: ResolvedOrderTransition;
  fromState: ResolvedOrderState;
  toState: ResolvedOrderState;
}> {
  const workflow = await loadOrderWorkflow();
  const fromState = workflow.stateByKey.get(order.stateKey);
  if (!fromState) {
    // The order's state was retired out from under it (AC7). It is readable,
    // but it cannot move until an owner restores the state.
    throw new ConflictError({
      messageKey: "order.state_retired",
      params: { state: order.stateKey },
    });
  }

  const options = workflow.transitionsFrom.get(order.stateKey) ?? [];
  const transition = options.find((candidate) => candidate.toKey === toStateKey);
  if (!transition) {
    throw new ConflictError({
      messageKey: "order.invalid_status_transition",
      params: {
        from: order.stateKey,
        to: toStateKey,
        // The point of the message: what the order CAN do instead.
        allowed: options.map((option) => option.toKey).join(", ") || "—",
      },
    });
  }

  const toState = workflow.stateByKey.get(transition.toKey);
  if (!toState) {
    throw new NotFoundError({
      messageKey: "order_workflow.state_not_found",
      params: { key: transition.toKey },
    });
  }
  return { transition, fromState, toState };
}

/**
 * Move an order to a state. Everything about WHICH moves exist, who may make
 * them and what they do comes from the workflow; this function only sequences
 * it correctly.
 */
export async function transitionOrder(
  orderId: string,
  toStateKey: string,
  actor: TransitionActor,
  input: TransitionInput = {},
): Promise<TransitionResult> {
  const order = await findOrderById(orderId);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  // The caller's own picture of the order is stale: it is told so before the
  // move is judged, so a person who read `paid` and finds `shipped` is not told
  // that the move from `shipped` is illegal.
  if (input.expectedState !== undefined && order.stateKey !== input.expectedState) {
    throw new ConflictError({ messageKey: "common.changed_since_read" });
  }

  const { transition, fromState, toState } = await resolveTransition(order, toStateKey);

  const denial = permitted(transition, actor);
  if (denial) throw new ForbiddenError({ messageKey: denial });

  const workflow = await loadOrderWorkflow();
  const patch: Prisma.OrderUpdateInput = {};
  const context: OrderEffectContext = {
    afterCommit: [],
    order,
    transition,
    fromState,
    toState,
    input,
    actor,
    patch,
  };
  const skipped = new Set(input.skipEffectKeys ?? []);

  // 3. Guards — read-only; the first refusal ends it with nothing written.
  for (const reference of transition.guardKeys) {
    const effect = getOrderEffect(reference);
    if (!effect) throw missingEffect(reference, transition.key);
    const outcome = await effect.run(context, parseEffectKey(reference).arg);
    if (outcome && outcome.ok === false) {
      const messageKey = outcome.reasonKey ?? "order.transition_refused";
      throw new ValidationError(
        { status: messageKey },
        { messageKey, params: outcome.reasonParams },
      );
    }
  }

  // 4. Pre-effects — the outside world, before anything is written.
  //
  // Their ledger rows are written on the request client: these run before any
  // transaction exists, so there is nothing to be atomic with. A `pre` row
  // therefore carries no same-transaction guarantee, and the model's doc
  // comment says so rather than leaving a reader to assume one.
  for (const reference of transition.preEffectKeys) {
    if (skipped.has(reference)) {
      await recordEffectRun(prisma, {
        ...ledgerFor(order.id, transition.key, reference),
        kind: "PRE",
        outcome: "SKIPPED",
        detail: SKIPPED_BY_CALLER,
      });
      continue;
    }
    const effect = getOrderEffect(reference);
    if (!effect) throw missingEffect(reference, transition.key);
    const startedAt = new Date();
    try {
      await effect.run(context, parseEffectKey(reference).arg);
    } catch (error) {
      await recordEffectRun(prisma, {
        ...ledgerFor(order.id, transition.key, reference),
        kind: "PRE",
        outcome: "FAILED",
        detail: effectFailureDetail(error),
        startedAt,
      });
      throw error;
    }
    await recordEffectRun(prisma, {
      ...ledgerFor(order.id, transition.key, reference),
      kind: "PRE",
      outcome: "SUCCEEDED",
      startedAt,
    });
  }

  // 5. The atomic part: state + effects + the event, or none of it.
  //
  // A SUCCEEDED effect's row is written on `tx`, so it commits with the
  // effect's own write — AC 7, and the only rows in this table that carry that
  // guarantee. A FAILED one cannot be: the throw rolls the transaction back and
  // would take the row with it, so it is recorded after the unwind, below.
  let failedInTransaction: { reference: string; error: unknown; startedAt: Date } | null = null;
  const runTransition = prisma.$transaction(async (tx) => {
    // 🔴 The move is CLAIMED before anything runs (#1079). The transition was
    // resolved against `fromState`, from a read taken outside this transaction,
    // and nothing held the order there: two callers moving one order out of one
    // state both found their move legal, both ran the effects, and both wrote.
    // Measured before the repair — eight concurrent cancels produced four.
    //
    // Before the effects, not after, and that is the whole point. A claim taken
    // at the end refuses the second WRITE while its effects have already run,
    // and the effects are what doubling costs: a settle confirms its coupon
    // redemption, pays its cashback and sends its notification a second time.
    //
    // `stateKey` is set here and deliberately not again below — the final write
    // applies the effects' `patch` to a row this transaction already owns.
    const moved = await tx.order.updateMany({
      where: { id: order.id, stateKey: fromState.key },
      data: { stateKey: toState.key, workflowVersion: workflow.version },
    });
    if (moved.count === 0) {
      // A caller that said which state it read is told the order changed under
      // it, as every other stale write is (#132); one that did not, as before.
      throw new ConflictError({
        messageKey:
          input.expectedState !== undefined ? "common.changed_since_read" : "order.state_moved",
      });
    }

    const txContext: OrderEffectContext = { ...context, tx };
    for (const reference of transition.effectKeys) {
      if (skipped.has(reference)) {
        await recordEffectRun(tx, {
          ...ledgerFor(order.id, transition.key, reference),
          kind: "EFFECT",
          outcome: "SKIPPED",
          detail: SKIPPED_BY_CALLER,
        });
        continue;
      }
      const effect = getOrderEffect(reference);
      if (!effect) throw missingEffect(reference, transition.key);
      const startedAt = new Date();
      try {
        await effect.run(txContext, parseEffectKey(reference).arg);
      } catch (error) {
        failedInTransaction = { reference, error, startedAt };
        throw error;
      }
      await recordEffectRun(tx, {
        ...ledgerFor(order.id, transition.key, reference),
        kind: "EFFECT",
        outcome: "SUCCEEDED",
        startedAt,
      });
    }

    // The before-state, inside the transaction (#756). Read even though `order`
    // is in scope: that was loaded before the guards ran, and an effect above
    // may have written to this row since.
    const before = await tx.order.findUnique({ where: { id: order.id } });
    const result = await tx.order.update({
      where: { id: order.id },
      data: patch,
      include: ORDER_DETAIL_INCLUDE,
    });
    // `stateKey` is deliberately NOT tracked — the `OrderEvent` written below
    // records the transition, its endpoints and its actor, which is strictly
    // more. What IS tracked and moves here is `paymentStatus`: the `settle` and
    // `refund` effects set it through `patch`, so this is a money change a
    // dispute turns on, arriving through a spread the capture guard's scanner
    // cannot see. Captured here for that reason rather than left to the guard.
    await captureChange(tx, "order", { before, after: result });

    const adminId = actorAdminId(actor);
    await tx.orderEvent.create({
      data: {
        orderId: order.id,
        type: toState.key,
        // The text is made when it is read (#312). Without a key of the
        // caller's, it names the move by the workflow's label as it stood, a
        // snapshot, since an owner may rename the transition later. The
        // operator's words are the note, and only operators read it (F-065).
        ...(input.messageKey
          ? {
              messageKey: input.messageKey,
              ...(input.params ? { params: input.params } : {}),
            }
          : {
              messageKey: "order.event.transition",
              params: { transition: transition.key, label: transition.label },
            }),
        note: input.note?.trim() || null,
        metadata: {
          transition: transition.key,
          from: fromState.key,
          to: toState.key,
          actor: actor.kind,
          // WHO, not only what kind (#930). "An admin moved it" is not an
          // answer to "who moved it", and this event is the record a dispute
          // is settled from months later. The id is added only where there is
          // one: a system move has no individual behind it, and inventing a
          // field that is sometimes null is clearer than one that is sometimes
          // a lie.
          //
          // An `operator` move carries BOTH (#987): the person who caused it
          // and the reason the workflow moved. Recording only the reason is
          // what the offline-payment desk did for a year, and it read back as
          // a settlement nobody made.
          ...(adminId ? { adminUserId: adminId } : {}),
          ...(actor.kind === "customer" && actor.userId ? { userId: actor.userId } : {}),
          ...(actor.kind === "system" || actor.kind === "operator" ? { reason: actor.reason } : {}),
          // The ready reason its customer is told, where the caller named one.
          ...(input.cancellationReasonKey && toState.category === "CANCELLED"
            ? { cancellationReasonKey: input.cancellationReasonKey }
            : {}),
        },
      },
    });
    // The fact, with the move and its effects (M76 T76.3): a transition whose
    // effect threw states nothing.
    await emit(tx, ORDER_STATE_CHANGED, {
      orderId: order.id,
      organizationId: result.organizationId,
      transition: transition.key,
      from: fromState.key,
      to: toState.key,
    });
    return result;
  });

  const updated = await runTransition.catch(async (error: unknown) => {
    // The transaction is gone and so is anything written on `tx`. Record the
    // leg that failed on the request client, then let the original error
    // through untouched — this issue observes; it does not change what a failed
    // effect does (AC 2).
    const failed = failedInTransaction as { reference: string; startedAt: Date } | null;
    if (failed) {
      await recordEffectRun(prisma, {
        ...ledgerFor(order.id, transition.key, failed.reference),
        kind: "EFFECT",
        outcome: "FAILED",
        detail: effectFailureDetail(error),
        startedAt: failed.startedAt,
      });
    }
    throw error;
  });

  // 6. Post-effects — after the commit, and never able to undo it.
  for (const task of context.afterCommit) {
    try {
      await task();
    } catch (error) {
      logger.error({ err: error, orderId: order.id }, "work left for after the commit failed");
    }
  }
  const postEffectFailures: string[] = [];
  const postContext: OrderEffectContext = { ...context, order: updated };
  for (const reference of postEffectKeysOf(transition)) {
    if (skipped.has(reference)) {
      await recordEffectRun(prisma, {
        ...ledgerFor(order.id, transition.key, reference),
        kind: "POST",
        outcome: "SKIPPED",
        detail: SKIPPED_BY_CALLER,
      });
      continue;
    }
    const effect = getOrderEffect(reference);
    if (!effect) {
      postEffectFailures.push(reference);
      logger.error(
        { transition: transition.key, effect: reference },
        "order transition names an unknown post-effect",
      );
      // No row: there was no effect to run. An unknown key is a configuration
      // error, and recording it as a FAILED RUN would claim something ran.
      continue;
    }
    const startedAt = new Date();
    try {
      await effect.run(postContext, parseEffectKey(reference).arg);
      await recordEffectRun(prisma, {
        ...ledgerFor(order.id, transition.key, reference),
        kind: "POST",
        outcome: "SUCCEEDED",
        startedAt,
      });
    } catch (error) {
      await recordEffectRun(prisma, {
        ...ledgerFor(order.id, transition.key, reference),
        kind: "POST",
        outcome: "FAILED",
        detail: effectFailureDetail(error),
        startedAt,
      });
      postEffectFailures.push(reference);
      logger.error(
        {
          orderId: order.id,
          transition: transition.key,
          effect: reference,
          error: error instanceof Error ? error.message : String(error),
        },
        "order post-effect failed; the state change stands",
      );
    }
  }

  try {
    await tellIfNeverInvoiced(updated, toState);
  } catch (error) {
    logger.error({ err: error, orderId: order.id }, "could not say an order has no invoice");
  }

  return { order: updated, transition, fromState, toState, postEffectFailures };
}

/**
 * The one real skip the executor has: `input.skipEffectKeys`, the trusted path
 * a `charge.refunded` webhook uses so `pre.refund_payment` does not refund
 * money the gateway has already returned.
 */
const SKIPPED_BY_CALLER =
  "the caller supplied skipEffectKeys — the work was already done elsewhere";

/** The three fields every ledger row shares, so no loop repeats them. */
function ledgerFor(orderId: string, transitionKey: string, effectKey: string) {
  return { orderId, transitionKey, effectKey };
}

/**
 * An effect key STORED on a transition row that no module registers — the
 * `stored` side of `api-contract-standards.md` §1 (#1098). The caller moved an
 * order along a transition; they named no effect and can fix nothing, so this
 * is a 500 that pages someone rather than the 404 it was.
 */
function missingEffect(reference: string, transitionKey: string): Error {
  return new MisconfigurationError({
    messageKey: "order_workflow.unknown_effect",
    params: { key: reference, transition: transitionKey },
  });
}
