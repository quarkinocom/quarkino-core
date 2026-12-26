import { resolveClaimState } from "./claim-workflow.service.js";
import {
  listAttachments,
  listAttachmentsForOwners,
} from "../../../repositories/media/attachment.repository.js";
import { CLAIM_EVIDENCE_GROUP, CLAIM_OWNER_TYPE } from "../../media/attachments/groups.js";
import { findAccountContactsByIds } from "../../../repositories/user/user.repository.js";
import type { OrgReach } from "../../authz/org-reach.js";
import { contactsShownTo, wholeName } from "../../user/person-reach.js";
import type { ClaimWithDetail } from "./claim-types.js";
import { claimRefundIfAccepted, type ClaimRefundIfAccepted } from "./effects.js";

/**
 * The claim as an API caller sees it (M40 T40.1c).
 *
 * A hand-written projection rather than a spread, on the same rule the rest of
 * this codebase follows: a spread of a Prisma row is how an internal column
 * reaches a customer. What a customer may see and what an operator may see are
 * the SAME shape here — a claim has no operator-only field worth hiding, since
 * the inspector's finding and the rejection reason are both things the customer
 * is told anyway.
 */
export interface ClaimDTO {
  id: string;
  claimNumber: string;
  orderId: string;
  orderNumber: string;
  reasonKey: string;
  reasonName: string;
  stateKey: string;
  stateNameKey: string | null;
  stateName: string;
  note: string | null;
  deadlineAt: string | null;
  raisedAt: string;
  receivedAt: string | null;
  resolvedAt: string | null;
  refundedMinor: number;
  /** The order's currency, which every amount of the claim is in (#130). */
  currency: string;
  /** The customer's account; null for a guest's claim (#130). */
  customerUserId: string | null;
  /**
   * The evidence cited when this claim was raised (#1022).
   *
   * Ids only, in the order they were sent. The assets are private, so there is
   * no URL to put here and the inspector's screen fetches each through the
   * access-checked endpoint. Empty for every claim raised before the evidence
   * was stored — which is the truth about them, not a gap.
   */
  evidenceAssetIds: string[];
  items: {
    id: string;
    orderLineId: string;
    title: string;
    reference: string | null;
    requestedQty: number;
    acceptedQty: number;
    outcome: string;
    claimedReason: string | null;
    inspectedReason: string | null;
    rejectedReason: string | null;
    damaged: boolean;
    condition: string | null;
    lineGrossMinor: number;
    decidedAt: string | null;
  }[];
}

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

export async function toClaimDTO(
  claim: ClaimWithDetail,
  /**
   * This claim's evidence ids, when a caller has already read them in bulk.
   * Omitted for a single claim, which reads its own.
   */
  evidenceAssetIds?: string[],
): Promise<ClaimDTO> {
  const state = await resolveClaimState(claim.stateKey);
  const evidence =
    evidenceAssetIds ??
    (
      await listAttachments(
        { ownerType: CLAIM_OWNER_TYPE, ownerId: claim.id },
        CLAIM_EVIDENCE_GROUP,
      )
    ).map((row) => row.assetId);
  return {
    id: claim.id,
    claimNumber: claim.claimNumber,
    orderId: claim.orderId,
    orderNumber: claim.order.orderNumber,
    reasonKey: claim.reasonKey,
    reasonName: claim.reason.name,
    stateKey: claim.stateKey,
    // The KEY as well as the name, so a storefront localises the state itself
    // rather than printing whatever the back office typed.
    stateNameKey: state?.nameKey ?? null,
    stateName: state?.name ?? claim.stateKey,
    note: claim.note,
    deadlineAt: iso(claim.deadlineAt),
    raisedAt: claim.raisedAt.toISOString(),
    receivedAt: iso(claim.receivedAt),
    resolvedAt: iso(claim.resolvedAt),
    refundedMinor: claim.refundedMinor,
    currency: claim.order.currency,
    customerUserId: claim.userId,
    evidenceAssetIds: evidence,
    items: claim.items.map((item) => ({
      id: item.id,
      orderLineId: item.orderLineId,
      // From the order line's frozen snapshot, so a catalogue rename does not
      // rewrite what a customer sees they returned.
      title: item.orderLine.title,
      reference: item.orderLine.reference,
      requestedQty: item.requestedQty,
      acceptedQty: item.acceptedQty,
      outcome: item.outcome,
      claimedReason: item.claimedReason,
      inspectedReason: item.inspectedReason,
      rejectedReason: item.rejectedReason,
      damaged: item.damaged,
      condition: item.condition,
      lineGrossMinor: item.lineGrossMinor,
      decidedAt: iso(item.decidedAt),
    })),
  };
}

/** Who a return is for, as its order has them (#349). */
export interface ClaimCustomer {
  name: string | null;
  email: string | null;
  phone: string | null;
}

export type AdminClaimDTO = ClaimDTO & { customer: ClaimCustomer };

/**
 * The claims as an operator reads them: with the customer. The name is on the
 * order's address and the contact is the claim's, both the shop's own records,
 * which whoever reads the order reads. A collected order has no address: the
 * account's name then, where this reader may see it (`contactsShownTo`). Kept
 * off the shared shape, which the customer reads.
 */
async function withCustomers(
  dtos: ClaimDTO[],
  claims: readonly ClaimWithDetail[],
  reach: OrgReach,
): Promise<AdminClaimDTO[]> {
  const onTheOrder = claims.map(({ order }) =>
    wholeName(order.shipTo as { firstName?: string; lastName?: string } | null),
  );
  const nameless = claims.flatMap(({ userId }, i) => (userId && !onTheOrder[i] ? [userId] : []));
  const people =
    nameless.length > 0
      ? await contactsShownTo(reach, await findAccountContactsByIds(nameless))
      : null;
  return dtos.map((dto, i) => {
    const { userId, email, phone } = claims[i]!;
    return {
      ...dto,
      customer: {
        name: onTheOrder[i] ?? (userId ? (people?.get(userId)?.name ?? null) : null),
        email,
        phone,
      },
    };
  });
}

export async function toAdminClaimDTO(
  claim: ClaimWithDetail,
  reach: OrgReach,
): Promise<AdminClaimDTO> {
  return (await withCustomers([await toClaimDTO(claim)], [claim], reach))[0]!;
}

export async function toAdminClaimDTOs(
  claims: ClaimWithDetail[],
  reach: OrgReach,
): Promise<AdminClaimDTO[]> {
  return withCustomers(await toClaimDTOs(claims), claims, reach);
}

/**
 * The claim on the operator's own page: with what it would give back if it were
 * accepted (#172), null once the claim is over and `refundedMinor` says what
 * moved. Kept off the shared shape, which the customer reads: a figure nobody
 * has decided is not a promise to make them.
 */
export async function toAdminClaimDetailDTO(
  claim: ClaimWithDetail,
  reach: OrgReach,
): Promise<AdminClaimDTO & { refundIfAccepted: ClaimRefundIfAccepted | null }> {
  const state = await resolveClaimState(claim.stateKey);
  return {
    ...(await toAdminClaimDTO(claim, reach)),
    refundIfAccepted: state?.isTerminal ? null : await claimRefundIfAccepted(claim),
  };
}

export async function toClaimDTOs(claims: ClaimWithDetail[]): Promise<ClaimDTO[]> {
  // One read for the whole page rather than one per claim: a list of returns is
  // exactly where an N+1 hides, because every row looks cheap on its own.
  const rows = await listAttachmentsForOwners(
    CLAIM_OWNER_TYPE,
    claims.map((claim) => claim.id),
    CLAIM_EVIDENCE_GROUP,
  );
  const byClaim = new Map<string, string[]>();
  for (const row of rows) {
    byClaim.set(row.ownerId, [...(byClaim.get(row.ownerId) ?? []), row.assetId]);
  }
  return Promise.all(claims.map((claim) => toClaimDTO(claim, byClaim.get(claim.id) ?? [])));
}
