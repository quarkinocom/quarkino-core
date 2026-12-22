import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { logger } from "../../../lib/logger.js";
import {
  ConflictError,
  ForbiddenError,
  MisconfigurationError,
  NotFoundError,
  ValidationError,
} from "../../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import { parseEffectKey } from "../../workflow/effect-registry.js";
import { getClaimEffect } from "./claim-effects.js";
import { loadClaimWorkflow } from "./claim-workflow.service.js";
import { CLAIM_DETAIL_INCLUDE } from "./claim.repository.js";
import { claimOrgWhere } from "./claim.service.js";
import type {
  ClaimActor,
  ClaimEffectContext,
  ClaimTransitionInput,
  ClaimWithDetail,
  ResolvedClaimState,
  ResolvedClaimTransition,
} from "./claim-types.js";

/**
 * The claim transition executor (M40 T40.1a).
 *
 * The same six steps, in the same order, as `order/workflow/transition.service.ts`
 * — and deliberately so. This is not a second engine; it is the same sequence
 * over a different domain, sharing the registry mechanism and differing only in
 * what a context contains:
 *
 *   1. **resolve** — is this move in the graph? A move that is not gets a 409
 *      naming what the claim CAN do instead.
 *   2. **authorize** — may this actor invoke it?
 *   3. **guards** — side-effect-free refusals, 422 with a reason.
 *   4. **pre-effects** — the outside world (a provider refund), before the
 *      transaction, because they cannot be rolled back.
 *   5. **the transaction** — the state change and the effects, atomically.
 *   6. **post-effects** — after the commit; a failure is logged and never
 *      undoes it.
 */

export interface ClaimTransitionResult {
  claim: ClaimWithDetail;
  transition: ResolvedClaimTransition;
  fromState: ResolvedClaimState;
  toState: ResolvedClaimState;
  /** Post-effects that failed. The state change stands regardless. */
  postEffectFailures: string[];
}

/** Null when the actor may invoke it, else the i18n key explaining why not. */
function permitted(transition: ResolvedClaimTransition, actor: ClaimActor): string | null {
  switch (actor.kind) {
    case "system":
      return null;
    case "customer":
      return transition.allowCustomer ? null : "claim.transition_not_yours";
    case "admin":
      if (!transition.allowAdmin) return "claim.transition_not_manual";
      if (transition.requiredCapability && !actor.capabilities.has(transition.requiredCapability)) {
        return "claim.transition_capability_required";
      }
      return null;
  }
}

/** The transitions this actor may invoke from a claim's current state. */
export async function availableClaimTransitions(
  stateKey: string,
  actor: ClaimActor,
): Promise<ResolvedClaimTransition[]> {
  const workflow = await loadClaimWorkflow();
  const all = workflow.transitionsFrom.get(stateKey) ?? [];
  return all.filter((transition) => permitted(transition, actor) === null);
}

/**
 * An effect key STORED on a transition row that no module registers — the
 * `stored` side of `api-contract-standards.md` §1 (#1098). The caller moved an
 * order along a transition; they named no effect and can fix nothing, so this
 * is a 500 that pages someone rather than the 404 it was.
 */
function missingEffect(reference: string, transitionKey: string): Error {
  return new MisconfigurationError({
    messageKey: "claim.effect_not_registered",
    params: { effect: reference, transition: transitionKey },
  });
}

async function resolveTransition(
  claim: ClaimWithDetail,
  toStateKey: string,
): Promise<{
  transition: ResolvedClaimTransition;
  fromState: ResolvedClaimState;
  toState: ResolvedClaimState;
}> {
  const workflow = await loadClaimWorkflow();
  const fromState = workflow.stateByKey.get(claim.stateKey);
  if (!fromState) {
    throw new ConflictError({
      messageKey: "claim.state_retired",
      params: { state: claim.stateKey },
    });
  }

  const options = workflow.transitionsFrom.get(claim.stateKey) ?? [];
  const transition = options.find((candidate) => candidate.toKey === toStateKey);
  if (!transition) {
    throw new ConflictError({
      messageKey: "claim.invalid_transition",
      params: {
        from: claim.stateKey,
        to: toStateKey,
        // What the claim CAN do instead: "invalid transition" without the
        // alternatives is a support ticket.
        allowed: options.map((option) => option.toKey).join(", ") || "—",
      },
    });
  }

  const toState = workflow.stateByKey.get(transition.toKey);
  if (!toState) {
    throw new NotFoundError({
      messageKey: "claim.state_not_found",
      params: { key: transition.toKey },
    });
  }
  return { transition, fromState, toState };
}

/** Move a claim to a state. */
export async function transitionClaim(
  claimId: string,
  toStateKey: string,
  actor: ClaimActor,
  input: ClaimTransitionInput = {},
): Promise<ClaimTransitionResult> {
  const claim = await prisma.claim.findFirst({
    where: {
      id: claimId,
      // Only an ADMIN is reaching in from outside the claim's own chain of
      // custody, so only an admin needs bounding here (#692). A customer
      // arrives with an id `findOwnedClaim` already bound to them; a `system`
      // actor is the SLA sweep and the effect runner, both deliberately
      // organisation-wide and both written down as such in
      // `organization-scope-parent-reads.test.ts`.
      ...(actor.kind === "admin" ? claimOrgWhere(actor.orgScope, actor.organizationId) : {}),
    },
    include: CLAIM_DETAIL_INCLUDE,
  });
  // 404 rather than the 403 a fetch-then-compare would give: an admin in
  // another organisation learns that no such claim is theirs, not that this one
  // exists and belongs to a competitor.
  if (!claim) throw new NotFoundError({ messageKey: "claim.not_found" });

  const { transition, fromState, toState } = await resolveTransition(claim, toStateKey);

  const denial = permitted(transition, actor);
  if (denial) throw new ForbiddenError({ messageKey: denial });

  const patch: Prisma.ClaimUpdateInput = {};
  const context: ClaimEffectContext = {
    claim,
    transition,
    fromState,
    toState,
    input,
    actor,
    patch,
  };
  const skipped = new Set(input.skipEffectKeys ?? []);

  for (const reference of transition.guardKeys) {
    const effect = getClaimEffect(reference);
    if (!effect) throw missingEffect(reference, transition.key);
    const outcome = await effect.run(context, parseEffectKey(reference).arg);
    if (outcome && outcome.ok === false) {
      const messageKey = outcome.reasonKey ?? "claim.transition_refused";
      throw new ValidationError(
        { status: messageKey },
        { messageKey, params: outcome.reasonParams },
      );
    }
  }

  for (const reference of transition.preEffectKeys) {
    if (skipped.has(reference)) continue;
    const effect = getClaimEffect(reference);
    if (!effect) throw missingEffect(reference, transition.key);
    await effect.run(context, parseEffectKey(reference).arg);
  }

  const updated = await prisma.$transaction(async (tx) => {
    // The same claim as `transitionOrder`'s, for the same reason (#1079): the
    // move was resolved against `fromState` from a read taken outside this
    // transaction, and nothing held the claim there. Taken BEFORE the effects,
    // because the effects are what doubling costs.
    const moved = await tx.claim.updateMany({
      where: { id: claim.id, stateKey: fromState.key },
      data: { stateKey: toState.key },
    });
    if (moved.count === 0) throw new ConflictError({ messageKey: "claim.state_moved" });

    const txContext: ClaimEffectContext = { ...context, tx };
    for (const reference of transition.effectKeys) {
      if (skipped.has(reference)) continue;
      const effect = getClaimEffect(reference);
      if (!effect) throw missingEffect(reference, transition.key);
      await effect.run(txContext, parseEffectKey(reference).arg);
    }

    return tx.claim.update({
      where: { id: claim.id },
      // Through the relation rather than the scalar: mixing a scalar foreign
      // key with a relation field in one `data` makes Prisma resolve the update
      // to its "unchecked" variant, which then refuses every relation an effect
      // might have put in the patch.
      // `stateSince` moves with the state and with nothing else (M51 T51.8a):
      // the SLA question is how long this claim has been waiting HERE, and an
      // operator adding a note is not the claim making progress.
      // `state` is NOT connected again here — the claim above already moved it,
      // and re-connecting would make this write the one that decides.
      data: { ...patch, stateSince: new Date() },
      include: CLAIM_DETAIL_INCLUDE,
    });
  });

  // The move is on the record with who made it and what they wrote (F-520). The note used to reach
  // the effects and nowhere else, so a claim's history could not say why it moved.
  await recordAudit({
    actorId:
      actor.kind === "admin"
        ? actor.adminUserId
        : actor.kind === "customer"
          ? (actor.userId ?? null)
          : null,
    action: AuditAction.ClaimMoved,
    targetType: AuditTargetType.Claim,
    targetId: claim.id,
    metadata: {
      transition: transition.key,
      from: fromState.key,
      to: toState.key,
      by: actor.kind === "system" ? `system:${actor.reason}` : actor.kind,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    },
  });

  const postEffectFailures: string[] = [];
  const postContext: ClaimEffectContext = { ...context, claim: updated };
  for (const reference of transition.postEffectKeys) {
    if (skipped.has(reference)) continue;
    const effect = getClaimEffect(reference);
    if (!effect) {
      postEffectFailures.push(reference);
      logger.error(
        { transition: transition.key, effect: reference },
        "claim transition names an unknown post-effect",
      );
      continue;
    }
    try {
      await effect.run(postContext, parseEffectKey(reference).arg);
    } catch (error) {
      postEffectFailures.push(reference);
      logger.error(
        {
          claimId: claim.id,
          transition: transition.key,
          effect: reference,
          error: error instanceof Error ? error.message : String(error),
        },
        "claim post-effect failed; the state change stands",
      );
    }
  }

  return { claim: updated, transition, fromState, toState, postEffectFailures };
}
