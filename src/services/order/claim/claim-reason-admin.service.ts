import { prisma } from "../../../database/prisma.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";
import { ConflictError, NotFoundError, ValidationError } from "../../../utils/app-error.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../../authz/org-reach.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";

/**
 * The reasons a return is raised for, as the owner of the shop keeps them (D6
 * of #1470).
 *
 * A reason is a set of RULES: how long after delivery it may be raised, whether
 * a photograph is asked for and whether the piece goes back on sale. A claim
 * freezes its deadline when it is raised; whether it restocks is read when the
 * claim is worked, so a change reaches the claims that are still open.
 *
 * They are the INSTANCE's: a reason has no organisation and every organisation's
 * customers are offered it, so it is changed by whoever speaks for the instance.
 *
 * A key is for good, because claims are filed under it, and a reason that a
 * claim names is switched off rather than deleted. So is one the core ships:
 * deleted, the next upgrade would put it back.
 */

export interface ClaimReasonBody {
  key: string;
  name: string;
  deadlineDays: number | null;
  requiresEvidence?: boolean;
  restocks?: boolean;
  isActive?: boolean;
  sortOrder?: number;
}

const SELECT = {
  id: true,
  key: true,
  name: true,
  nameKey: true,
  deadlineDays: true,
  requiresEvidence: true,
  restocks: true,
  isActive: true,
  isSystem: true,
  sortOrder: true,
} as const;

const REASONS_ARE_THE_INSTANCES = "claim.reasons_are_the_instances";

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

const notFound = () => new NotFoundError({ messageKey: "claim.reason_not_found" });

export async function listClaimReasonsForAdmin() {
  const reasons = await prisma.claimReason.findMany({
    orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
    select: SELECT,
  });
  return { reasons };
}

export async function createClaimReason(body: ClaimReasonBody, reach: OrgReach, actorId: string) {
  assertSpeaksForTheInstance(reach, REASONS_ARE_THE_INSTANCES);
  if (!KEY_PATTERN.test(body.key)) throw new ValidationError({ key: "claim.reason_key_invalid" });
  const reason = await prisma.claimReason
    .create({ data: { ...body, isSystem: false }, select: SELECT })
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw new ConflictError({ messageKey: "claim.reason_key_taken" });
      }
      throw error;
    });
  await audit(AuditAction.ClaimReasonCreate, reason.key, actorId, { after: rules(reason) });
  return { reason };
}

export async function updateClaimReason(
  key: string,
  body: Partial<Omit<ClaimReasonBody, "key">>,
  reach: OrgReach,
  actorId: string,
) {
  assertSpeaksForTheInstance(reach, REASONS_ARE_THE_INSTANCES);
  const before = await prisma.claimReason.findUnique({ where: { key }, select: SELECT });
  if (!before) throw notFound();
  const reason = await prisma.claimReason.update({
    where: { key },
    data: {
      ...body,
      // A shipped name is translated by its key, so the operator's own words
      // would never be shown beside one.
      ...(body.name !== undefined && body.name !== before.name ? { nameKey: null } : {}),
    },
    select: SELECT,
  });
  await audit(AuditAction.ClaimReasonUpdate, key, actorId, {
    before: rules(before),
    after: rules(reason),
  });
  return { reason };
}

export async function deleteClaimReason(
  key: string,
  reach: OrgReach,
  actorId: string,
): Promise<void> {
  assertSpeaksForTheInstance(reach, REASONS_ARE_THE_INSTANCES);
  const reason = await prisma.claimReason.findUnique({ where: { key }, select: SELECT });
  if (!reason) throw notFound();
  if (reason.isSystem) throw new ConflictError({ messageKey: "claim.reason_system" });
  // The database refuses it as well, for a claim raised between the two.
  const gone = await prisma.claimReason.deleteMany({ where: { key, claims: { none: {} } } });
  if (gone.count === 0) throw new ConflictError({ messageKey: "claim.reason_in_use" });
  await audit(AuditAction.ClaimReasonDelete, key, actorId, { before: rules(reason) });
}

type Reason = Awaited<ReturnType<typeof createClaimReason>>["reason"];

const rules = (reason: Reason) => ({
  name: reason.name,
  deadlineDays: reason.deadlineDays,
  requiresEvidence: reason.requiresEvidence,
  restocks: reason.restocks,
  isActive: reason.isActive,
  sortOrder: reason.sortOrder,
});

const audit = (
  action: (typeof AuditAction)["ClaimReasonCreate" | "ClaimReasonUpdate" | "ClaimReasonDelete"],
  targetId: string,
  actorId: string,
  metadata: object,
) => recordAudit({ actorId, action, targetType: AuditTargetType.ClaimReason, targetId, metadata });
