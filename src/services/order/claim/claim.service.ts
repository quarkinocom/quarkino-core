import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { whereForOrg } from "../../authz/scope.js";
import type { OrgScope } from "../../authz/scope.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../../utils/app-error.js";
import { allocateNumber } from "../../numbering/numbering.service.js";
import { notify } from "../../notifications/notify.js";
import { recordRecipients } from "../../notifications/record-contact.js";
import { captureChange } from "../../history/capture.js";
import {
  findAssetsByIds,
  markAssetIntentsUsed,
} from "../../../repositories/media/asset.repository.js";
import { assetReferenceRefusal, claimEvidenceIntent } from "../../media/asset-intent.js";
import { sync as syncAttachments } from "../../media/attachments/attachment.service.js";
import { CLAIM_EVIDENCE_GROUP, CLAIM_OWNER_TYPE } from "../../media/attachments/groups.js";
import {
  findOrderInOrganization,
  type OrderWithDetail,
} from "../../../repositories/order/order.repository.js";
import { resolveOrderState } from "../workflow/workflow.service.js";
import { loadMyOrder } from "../order-read.service.js";
import { isCustomerVisibleOrder } from "../order-visibility.js";
import { CLAIM_DETAIL_INCLUDE } from "./claim.repository.js";
import { initialClaimStateKey, resolveClaimState } from "./claim-workflow.service.js";
import type { ClaimWithDetail } from "./claim-types.js";
import { claimWord } from "./claim-word.js";

/**
 * Raising and reading a return (M40 T40.1b, T40.1c).
 *
 * ## Eligibility is computed from the REASON's rules, not from a constant
 *
 * `WITHDRAWAL_WINDOW_DAYS = 14` lived in `order-cancel.service.ts`, so a shop
 * could not change its own return window without a deploy, and every reason had
 * the same window whether or not that made sense. A withdrawal has a statutory
 * deadline; an authenticity claim does not. Those are rules, and they are rows
 * now.
 *
 * ## The deadline is computed from a DEFINED EVENT
 *
 * From the `delivered` order event, never approximated from the order date. The
 * withdrawal window is a legal figure, and an order that has no delivery event
 * has NO window rather than a window measured from a date nobody recorded — the
 * difference only surfaces in a dispute, which is exactly when it matters.
 */

/** The numbering series a claim's human reference is drawn from. */
export const CLAIM_SERIES_KEY = "claim";

/** The capability an operator needs to work the return queue. */
export const CLAIM_MANAGE_CAPABILITY = "claims.process";

/** The organisation an operator is acting in, and the reach their grants give. */
export interface ClaimScope {
  organizationId: string;
  orgScope: OrgScope;
}

/**
 * 🔒 The organisation narrowing for a model scoped through its PARENT (#692).
 *
 * `Claim` is `scoped("Order")`, so it carries no `organizationId` of its own
 * and the narrowing has to reach through the relation — the same shape M68 gave
 * `attemptOrgWhere`, deliberately, because two spellings of one rule is how the
 * second one gets forgotten.
 *
 * ## What was actually wrong, stated precisely
 *
 * Every admin claim query ran with no organisation clause at all: the queue,
 * its total, the read-one and the transition. What stood in front of them was
 * not a check — it was `claims.list` / `claims.process`, a pair of permissions
 * no capability grants and no role can hold (#691), so the routes answer 403 to
 * everyone including a super-admin. **The data is not leaking today, and it is
 * not the query that stops it.** #691 opens that gate on purpose; this landing
 * first is the whole reason for the order.
 *
 * ⚠️ Until #688's guard landed, no fail-closed registry examined a read of this
 * model — both derived their corpus from `scopingColumns()`, which yields only
 * models carrying their own organisation column. `organization-scope-parent-reads`
 * is what now holds this narrowing in place; it named these four reads on its
 * first run, before a line of this fix existed.
 */
export function claimOrgWhere(orgScope: OrgScope, organizationId: string): Prisma.ClaimWhereInput {
  return { order: whereForOrg(orgScope, organizationId) };
}

export interface RaiseClaimItemInput {
  orderLineId: string;
  quantity: number;
  /** What the CUSTOMER says about this item, in their own words. */
  reason?: string | null;
}

export interface RaiseClaimInput {
  orderId: string;
  reasonKey: string;
  items: RaiseClaimItemInput[];
  note?: string | null;
  locale?: string | null;
  /** Asset ids already uploaded through the media pipeline, as evidence. */
  evidenceAssetIds?: string[];
}

/** The moment the order was delivered, from its own event. */
export function deliveredAt(order: OrderWithDetail): Date | null {
  const event = order.events.find((candidate) => candidate.type === "delivered");
  return event ? event.createdAt : null;
}

export interface Eligibility {
  ok: boolean;
  /** The deadline this reason allows, or null when the reason has none. */
  deadlineAt: Date | null;
  /** Keyed refusal, localised by the error layer, with its parameters. */
  reasonKey?: string;
  params?: Record<string, string | number>;
}

/**
 * Whether this order may be claimed under this reason, and until when.
 *
 * Pure over the three inputs it needs, so the customer's pre-flight check and
 * the write path cannot disagree about the answer — which is how a storefront
 * comes to offer a button that always fails.
 */
export function claimEligibility(
  order: OrderWithDetail,
  reason: { key: string; deadlineDays: number | null; name: string },
  orderCategory: string | undefined,
  now: Date = new Date(),
): Eligibility {
  const delivered = deliveredAt(order);

  if (reason.deadlineDays === null) {
    // No deadline at all. An authenticity claim does not expire because a
    // fortnight passed, and it does not require delivery either — a piece can
    // be found to be wrong before it ever arrives.
    //
    // It still needs a SALE (#9: F-127): the state is asked first. An order
    // nobody paid has nothing to give back, and one already cancelled or
    // refunded has given it back.
    if (orderCategory === "PENDING") {
      return { ok: false, deadlineAt: null, reasonKey: "claim.order_not_paid" };
    }
    if (orderCategory !== "PROCESSING" && orderCategory !== "COMPLETED") {
      return { ok: false, deadlineAt: null, reasonKey: "claim.not_eligible" };
    }
    return { ok: true, deadlineAt: null };
  }

  if (orderCategory !== "COMPLETED" || !delivered) {
    return {
      ok: false,
      deadlineAt: null,
      reasonKey: "claim.not_delivered",
      params: { reason: reason.name },
    };
  }

  const deadlineAt = new Date(delivered.getTime() + reason.deadlineDays * 24 * 60 * 60 * 1000);
  if (now.getTime() > deadlineAt.getTime()) {
    return {
      ok: false,
      deadlineAt,
      reasonKey: "claim.window_closed",
      // The storefront depends on `days` being a parameter — the existing
      // withdrawal refusal already carried it, and T40.1f keeps that contract.
      params: { days: reason.deadlineDays, reason: reason.name },
    };
  }
  return { ok: true, deadlineAt };
}

/**
 * Every evidence id names an asset this caller uploaded against this order, and
 * has not cited before (#1022 AC2).
 *
 * One message for every reason, on the rule `asset-intent.ts` states: a
 * customer holding somebody else's asset id must not learn from the refusal
 * whether it exists. The four reasons are separable in the rule itself and
 * asserted there.
 *
 * Duplicates inside one request are refused rather than de-duplicated: citing
 * the same photograph twice is a mistake in the request, and silently collapsing
 * it would mean the answer does not describe what was sent.
 */
async function assertEvidenceIsCitable(
  assetIds: readonly string[],
  orderId: string,
  userId: string | null,
): Promise<void> {
  if (assetIds.length === 0) return;
  if (new Set(assetIds).size !== assetIds.length) {
    throw new ValidationError({ evidence: "claim.evidence_not_usable" });
  }
  const intent = claimEvidenceIntent(orderId);
  const assets = new Map((await findAssetsByIds([...assetIds])).map((asset) => [asset.id, asset]));
  for (const assetId of assetIds) {
    if (assetReferenceRefusal(assets.get(assetId), intent, userId)) {
      throw new ValidationError({ evidence: "claim.evidence_not_usable" });
    }
  }
}

/**
 * Raises a claim against specific lines of an order.
 *
 * Everything is checked BEFORE anything is written: ownership, the reason, the
 * window, the quantities, the evidence requirement and the double-claim rule.
 * A claim half-written because the fourth line failed is worse than a refusal.
 */
export async function raiseClaim(userId: string, input: RaiseClaimInput): Promise<ClaimWithDetail> {
  return raiseOnOrder(await loadMyOrder(userId, input.orderId), input, { userId });
}

/**
 * An operator opens the claim for the customer, who called or wrote (D6 of
 * #1470). The rules are the customer's own: the reason's window, the
 * quantities, one claim per piece. One is not asked: the evidence is what a
 * customer shows an operator, and here the operator is the one who opens it.
 */
export async function raiseClaimAtDesk(
  scope: ClaimScope,
  input: Omit<RaiseClaimInput, "evidenceAssetIds">,
): Promise<ClaimWithDetail> {
  const order = await findOrderInOrganization(input.orderId, scope);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  // A draft is nobody's order yet: nothing was placed, so nothing comes back.
  // It is the customer's own rule, who does not see such an order at all.
  if (!(await isCustomerVisibleOrder(order))) {
    throw new ConflictError({ messageKey: "claim.not_eligible" });
  }
  return raiseOnOrder(order, input, "desk");
}

async function raiseOnOrder(
  order: OrderWithDetail,
  input: RaiseClaimInput,
  by: { userId: string } | "desk",
): Promise<ClaimWithDetail> {
  const reason = await prisma.claimReason.findUnique({ where: { key: input.reasonKey } });
  if (!reason || !reason.isActive) {
    throw new NotFoundError({ messageKey: "claim.reason_not_found" });
  }

  const state = await resolveOrderState(order.stateKey);
  const eligibility = claimEligibility(order, reason, state?.category);
  if (!eligibility.ok) {
    throw new ConflictError({
      messageKey: eligibility.reasonKey ?? "claim.not_eligible",
      ...(eligibility.params ? { params: eligibility.params } : {}),
    });
  }

  if (input.items.length === 0) {
    throw new ValidationError({ items: "claim.no_items" });
  }
  const evidenceAssetIds = input.evidenceAssetIds ?? [];
  if (by !== "desk" && reason.requiresEvidence && evidenceAssetIds.length === 0) {
    throw new ValidationError({ evidence: "claim.evidence_required" });
  }
  // 🔴 Counting them was the whole check (#1022). The ids were never resolved,
  // never checked against the caller and never stored — forty characters of `x`
  // satisfied a requirement three reasons depend on, and the photographs an
  // inspector opens an authenticity claim to look at existed for exactly as
  // long as the request did.
  //
  // Every id must now name an asset uploaded through THIS order's evidence
  // endpoint, by THIS caller, and not already cited. That is the same rule the
  // form and UGC doors use (#910), which is what lets a customer's evidence be
  // refused for the right reason instead of a new one.
  //
  // Sent on a reason that does not require evidence? Stored, not refused
  // (AC4). A customer volunteering a photograph with a withdrawal is being
  // helpful, and it goes through exactly the same checks.
  await assertEvidenceIsCitable(evidenceAssetIds, order.id, by === "desk" ? null : by.userId);

  const linesById = new Map(order.lines.map((line) => [line.id, line]));
  for (const item of input.items) {
    const line = linesById.get(item.orderLineId);
    if (!line) throw new NotFoundError({ messageKey: "claim.line_not_on_order" });
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new ValidationError({ quantity: "claim.quantity_positive" });
    }
    if (item.quantity > line.quantity) {
      throw new ValidationError({ quantity: "claim.quantity_exceeds_ordered" });
    }
  }

  const stateKey = await initialClaimStateKey();

  const claim = await prisma.$transaction(async (tx) => {
    // What each line already has coming back, so a second claim for the same
    // piece is refused rather than silently doubling a refund. Asked under the
    // order's row: two claims raised at once are asked one after the other.
    //
    // Counted by QUANTITY (#9: F-126): an item still undecided counts what was
    // asked, an accepted one what was accepted, and a refused item, a rejected
    // claim or a cancelled one nothing. Counting the line closed it for good:
    // a return of one of three left the other two unreturnable, and a refused
    // return could never be asked again with a better reason.
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${order.id} FOR UPDATE`;
    const earlier = await tx.claimItem.findMany({
      where: {
        orderLineId: { in: input.items.map((item) => item.orderLineId) },
        outcome: { not: "REJECTED" },
        claim: {
          orderId: order.id,
          state: { category: { notIn: ["CANCELLED", "REJECTED"] } },
        },
      },
      select: { orderLineId: true, outcome: true, requestedQty: true, acceptedQty: true },
    });
    const claimed = new Map<string, number>();
    for (const item of earlier) {
      const counts = item.outcome === "ACCEPTED" ? item.acceptedQty : item.requestedQty;
      claimed.set(item.orderLineId, (claimed.get(item.orderLineId) ?? 0) + counts);
    }
    const asked = new Map<string, number>();
    for (const item of input.items) {
      asked.set(item.orderLineId, (asked.get(item.orderLineId) ?? 0) + item.quantity);
    }
    for (const [lineId, quantity] of asked) {
      const line = linesById.get(lineId)!;
      const remaining = line.quantity - (claimed.get(lineId) ?? 0);
      if (remaining <= 0) {
        throw new ConflictError({
          messageKey: "claim.item_already_claimed",
          params: { item: line.title },
        });
      }
      if (quantity > remaining) {
        throw new ConflictError({
          messageKey: "claim.quantity_exceeds_unclaimed",
          params: { item: line.title, remaining },
        });
      }
    }
    const allocated = await allocateNumber(tx, CLAIM_SERIES_KEY);
    return tx.claim.create({
      data: {
        claimNumber: allocated.formatted,
        orderId: order.id,
        userId: order.userId,
        email: order.email,
        phone: order.phone,
        reasonKey: reason.key,
        stateKey,
        note: input.note?.trim() || null,
        // The language the claim was raised in, so a guest claimant is answered
        // in it — there is no account to read a preference from.
        locale: input.locale ?? order.locale,
        deadlineAt: eligibility.deadlineAt,
        items: {
          create: input.items.map((item) => {
            const line = linesById.get(item.orderLineId)!;
            const netCents = line.netCents ?? 0;
            const taxCents = line.taxCents ?? 0;
            return {
              orderLineId: line.id,
              inventoryItemId: line.inventoryItemId,
              requestedQty: item.quantity,
              claimedReason: item.reason?.trim() || null,
              // Frozen from the line NOW, so an edit to the order afterwards
              // cannot move what this claim is worth.
              lineGrossMinor:
                netCents + taxCents > 0 ? netCents + taxCents : line.unitPriceCents * line.quantity,
            };
          }),
        },
      },
      include: CLAIM_DETAIL_INCLUDE,
    });
  });

  // The evidence is filed against the claim, and its ids are spent (#1022).
  //
  // After the commit rather than inside it, because the attachment writer is
  // the shared one that checks the group against the registry — and the claim
  // has no id to own them until it exists. Everything that could REFUSE this
  // ran before the transaction, so what is left is a write that fails only if
  // the database does.
  if (evidenceAssetIds.length > 0) {
    await syncAttachments(
      { ownerType: CLAIM_OWNER_TYPE, ownerId: claim.id },
      CLAIM_EVIDENCE_GROUP,
      evidenceAssetIds.map((assetId) => ({ assetId })),
    );
    await markAssetIntentsUsed(evidenceAssetIds);
  }

  // AFTER the commit, never inside it: an email cannot be rolled back, so the
  // worst case is a notification for a claim that definitely exists rather than
  // the reverse. Deduped per claim, so a retried request cannot send twice.
  if (!order.notificationsSuppressed) {
    await notify(
      "claim.raised",
      {
        claimNumber: claim.claimNumber,
        orderNumber: order.orderNumber,
        reasonName: await claimWord(reason, claim.locale),
      },
      {
        ...recordRecipients(claim),
        ...(claim.locale ? { locale: claim.locale } : {}),
        dedupeKey: `claim.raised-${claim.id}`,
      },
    );
  }
  // The ops copy fires even for a suppressed order: suppressing what the
  // CUSTOMER hears is a different decision from suppressing what the business
  // is told, and a return nobody is told about sits in the queue.
  await notify(
    "claim.raised.ops",
    {
      claimNumber: claim.claimNumber,
      orderNumber: order.orderNumber,
      reasonName: await claimWord(reason),
    },
    { dedupeKey: `claim.raised.ops-${claim.id}` },
  );

  return claim;
}

/** A claim the caller owns, or 404 — never a 403 that confirms it exists. */
export async function findOwnedClaim(userId: string, claimId: string): Promise<ClaimWithDetail> {
  const claim = await prisma.claim.findUnique({
    where: { id: claimId },
    include: CLAIM_DETAIL_INCLUDE,
  });
  if (!claim || claim.userId !== userId) {
    throw new NotFoundError({ messageKey: "claim.not_found" });
  }
  return claim;
}

/** Every claim the customer raised against one of their orders. */
export async function listClaimsForOrder(
  userId: string,
  orderId: string,
): Promise<ClaimWithDetail[]> {
  await loadMyOrder(userId, orderId);
  return prisma.claim.findMany({
    where: { orderId, userId },
    include: CLAIM_DETAIL_INCLUDE,
    orderBy: { raisedAt: "desc" },
  });
}

export interface InspectItemInput extends ClaimScope {
  claimItemId: string;
  /** What the INSPECTOR found — stored separately from the customer's claim. */
  inspectedReason?: string | null;
  damaged?: boolean;
  condition?: string | null;
}

/**
 * Records what an inspector found on one item.
 *
 * The finding is stored in its own columns and never overwrites what the
 * customer said. Both are readable after finalisation, which is the whole point
 * of the precedent's three-reason split: the only thing that can settle a
 * dispute later is having both statements.
 */
export async function inspectClaimItem(
  claimId: string,
  input: InspectItemInput,
): Promise<ClaimWithDetail> {
  const claim = await requireClaim(claimId, input);
  const state = await resolveClaimState(claim.stateKey);
  if (!state?.decisionsOpen) {
    throw new ConflictError({
      messageKey: "claim.decisions_closed",
      params: { state: claim.stateKey },
    });
  }

  const item = claim.items.find((candidate) => candidate.id === input.claimItemId);
  if (!item) throw new NotFoundError({ messageKey: "claim.item_not_found" });

  await prisma.$transaction(async (tx) => {
    const updated = await tx.claimItem.update({
      where: { id: item.id },
      data: {
        inspectedReason: input.inspectedReason?.trim() ?? item.inspectedReason,
        damaged: input.damaged ?? item.damaged,
        condition: input.condition?.trim() ?? item.condition,
      },
    });
    // In the SAME transaction as the write it describes (M37 T37.1b): a history
    // row that outlived a rolled-back change would describe something that
    // never happened, which is worse than a missing entry because nothing in
    // the data can falsify it.
    await captureChange(tx, "claim_item", { before: item, after: updated });
  });
  return requireClaim(claimId, input);
}

export interface DecideItemInput extends ClaimScope {
  claimItemId: string;
  outcome: "ACCEPTED" | "REJECTED";
  /** How much of the requested quantity is accepted. Defaults to all of it. */
  acceptedQty?: number;
  /** Required on a rejection: a refusal without a reason explains nothing. */
  rejectedReason?: string | null;
  actorId: string;
}

/**
 * Records an outcome for one item — accept with a quantity, or reject with a
 * reason.
 *
 * A decision on an already-decided item is REFUSED rather than silently
 * overwritten, and that matters more than it looks: re-deciding after the
 * effects have run would restock or refund twice.
 */
export async function decideClaimItem(
  claimId: string,
  input: DecideItemInput,
): Promise<ClaimWithDetail> {
  const claim = await requireClaim(claimId, input);
  const state = await resolveClaimState(claim.stateKey);
  if (!state?.decisionsOpen) {
    throw new ConflictError({
      messageKey: "claim.decisions_closed",
      params: { state: claim.stateKey },
    });
  }

  const item = claim.items.find((candidate) => candidate.id === input.claimItemId);
  if (!item) throw new NotFoundError({ messageKey: "claim.item_not_found" });
  // An early refusal, so a decided item is answered without opening a
  // transaction. It is NOT the guard — see the claim inside it below.
  if (item.outcome !== "PENDING") throw alreadyDecided(item.orderLine.title, item.outcome);

  if (input.outcome === "REJECTED" && !input.rejectedReason?.trim()) {
    throw new ValidationError({ rejectedReason: "claim.rejection_reason_required" });
  }

  const acceptedQty =
    input.outcome === "ACCEPTED"
      ? Math.min(Math.max(1, Math.trunc(input.acceptedQty ?? item.requestedQty)), item.requestedQty)
      : 0;

  await prisma.$transaction(async (tx) => {
    // 🔴 The `before` is read HERE, inside the transaction that writes, and not
    // taken from the `claim` loaded at the top of this function (#1029).
    //
    // That read is the second half of the defect and the worse half. Two
    // simultaneous decisions both passed the check above, both wrote, and both
    // captured a `before` saying the item was PENDING — so the change history
    // recorded two exclusive transitions out of one state, in incompatible
    // directions, on an item that was PENDING once. Nothing in the data can
    // falsify either row, and that surface is where a dispute is settled.
    //
    // ⚠️ With the claim below in place this re-read cannot be caught failing.
    // Only the winner reaches `captureChange`, and the winner's stale `before`
    // and its fresh one are the same value — so sabotaging this line back to
    // the outer `item` leaves every test green. It is kept because it is
    // correct and costs one indexed read, and it is written down as defence in
    // depth rather than as something a test is watching: the property it
    // guards is only observable when the claim is already broken.
    //
    // Addressed through the parent's foreign key as well as its own id. The id
    // came from a claim that `requireClaim` already narrowed to the caller's
    // organisation, so this is safe either way — and `claimId` is what makes it
    // safe VISIBLY, to the reader and to `organization-scope-parent-reads`,
    // instead of safe by an argument three functions long.
    const before = await tx.claimItem.findFirst({
      where: { id: item.id, claimId: claim.id },
    });
    if (!before) throw new NotFoundError({ messageKey: "claim.item_not_found" });

    // The claim: the precondition travels with the write, so exactly one
    // decision can move this item out of PENDING.
    const decided = await tx.claimItem.updateMany({
      where: { id: item.id, claimId: claim.id, outcome: "PENDING" },
      data: {
        outcome: input.outcome,
        acceptedQty,
        rejectedReason: input.rejectedReason?.trim() ?? null,
        decidedAt: new Date(),
        decidedBy: input.actorId,
      },
    });
    if (decided.count === 0) {
      // Idiom D's recovery read: `count === 0` means somebody else decided it
      // between the check above and this write, and the loser gets exactly the
      // answer a caller who was simply second gets.
      throw alreadyDecided(item.orderLine.title, before.outcome);
    }

    const updated = await tx.claimItem.findFirstOrThrow({
      where: { id: item.id, claimId: claim.id },
    });
    await captureChange(tx, "claim_item", { before, after: updated });
  });
  return requireClaim(claimId, input);
}

/** The one refusal, so the early check and the lost claim cannot drift apart. */
function alreadyDecided(title: string, outcome: string): ConflictError {
  return new ConflictError({
    messageKey: "claim.item_already_decided",
    params: { item: title, outcome },
  });
}

/**
 * One claim, inside the caller's organisation — or 404.
 *
 * `findFirst` and not `findUnique`, because a unique lookup by id cannot carry
 * a second predicate and "fetch it, then compare" is the shape that answers
 * **403** to a claim in another organisation. A 403 is an existence oracle: it
 * confirms the claim, its id and the fact that somebody else has it. The
 * customer side already knew this — `findOwnedClaim` says so in one line — and
 * the admin side was the half that did not (#692).
 */
export async function requireClaim(claimId: string, scope: ClaimScope): Promise<ClaimWithDetail> {
  const claim = await prisma.claim.findFirst({
    where: { id: claimId, ...claimOrgWhere(scope.orgScope, scope.organizationId) },
    include: CLAIM_DETAIL_INCLUDE,
  });
  if (!claim) throw new NotFoundError({ messageKey: "claim.not_found" });
  return claim;
}

export interface ClaimQueueFilter extends ClaimScope {
  stateKey?: string;
  reasonKey?: string;
  /** Only claims raised at least this many days ago — the ageing filter. */
  minAgeDays?: number;
  skip: number;
  take: number;
  /** The contract's resolved sort — `raisedAt` ascending by default. */
  orderBy?: Prisma.ClaimOrderByWithRelationInput[];
  /** The contract's resolved date range, already parsed and half-open. */
  where?: Prisma.ClaimWhereInput;
}

/**
 * The operator queue (M40 T40.1d).
 *
 * Oldest first by default, because a return queue is worked from the top and
 * the thing at risk is the claim that has been sitting longest. The age filter
 * is what an SLA alarm would be built on (IDEA-40.8).
 */
export async function listClaimQueue(
  filter: ClaimQueueFilter,
): Promise<{ rows: ClaimWithDetail[]; total: number }> {
  // Every fragment is a conjunct, and none of them is spread over another
  // (#694). This started as a spread with an `AND:` written on top of it, which
  // dropped the contract's own `AND` — silently, and only for the caller who
  // asked for both a window and an age. The first fix carried that `AND` into
  // the array by hand and was correct; it was correct because somebody
  // remembered, which is the property `AND` gives you for free.
  //
  // The organisation is in the same list rather than last (#692). Under a
  // spread its position was load-bearing — nothing a caller passed could land
  // on top of it — and under `AND` there is no on top of.
  const where: Prisma.ClaimWhereInput = {
    AND: [
      filter.where ?? {},
      ...(filter.stateKey ? [{ stateKey: filter.stateKey }] : []),
      ...(filter.reasonKey ? [{ reasonKey: filter.reasonKey }] : []),
      ...(filter.minAgeDays !== undefined
        ? [{ raisedAt: { lte: new Date(Date.now() - filter.minAgeDays * 24 * 60 * 60 * 1000) } }]
        : []),
      claimOrgWhere(filter.orgScope, filter.organizationId),
    ],
  };

  const [rows, total] = await prisma.$transaction([
    prisma.claim.findMany({
      where,
      include: CLAIM_DETAIL_INCLUDE,
      orderBy: filter.orderBy ?? [{ raisedAt: "asc" }],
      skip: filter.skip,
      take: filter.take,
    }),
    // The same `where`, so a total can never describe a different set than the
    // page it accompanies.
    prisma.claim.count({ where }),
  ]);
  return { rows, total };
}

/** Refuses unless this actor holds the capability the queue is behind. */
export function assertClaimCapability(capabilities: ReadonlySet<string>): void {
  if (!capabilities.has(CLAIM_MANAGE_CAPABILITY)) {
    throw new ForbiddenError({ messageKey: "claim.capability_required" });
  }
}
