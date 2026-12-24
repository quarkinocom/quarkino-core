import { prisma } from "../../database/prisma.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import {
  currentActor,
  currentImpersonationVisitId,
  currentImpersonatorId,
  currentOrganizationId,
} from "../../lib/request-context.js";
import type { OrgReach } from "../../services/authz/org-reach.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg, type OrgScope } from "../../services/authz/scope.js";

export interface CreateAuditLogInput {
  actorId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Prisma.InputJsonValue;
  organizationId?: string;
  /**
   * The operator acting AS `actorId` (M34 T34.1d).
   *
   * Almost never passed. It is read from the request context instead, so the
   * seventeen modules that write audit rows keep their signatures and an
   * eighteenth is covered without knowing this exists.
   *
   * The one caller that passes it is the denylist hook, which runs BEFORE the
   * auth guards fill the context and so has nobody to ask.
   */
  impersonatorId?: string | null;
  /**
   * The support VISIT this act belongs to (M64 T64.2).
   *
   * Read from the request context like the impersonator above, and passed
   * explicitly by the two callers that cannot ask it: the denylist hook, which
   * runs before the guards fill the context, and the start of the visit itself,
   * which happens in the OPERATOR's own session — there is no visit around it
   * yet, and the row that opens one has to name it.
   */
  impersonationVisitId?: string | null;
}

/** The client a `service` request is made by, or undefined on every other request. */
function serviceActorId(): string | undefined {
  const actor = currentActor();
  return actor?.kind === "SERVICE" ? actor.id : undefined;
}

export function createAuditLog(input: CreateAuditLogInput) {
  return prisma.auditLog.create({
    data: {
      // Explicit wins; otherwise the organisation the request acts in (#1113);
      // outside an operator's request, the instance.
      organizationId: input.organizationId ?? currentOrganizationId() ?? ROOT_ORGANIZATION_ID,
      // 🔒 A service client's request is the client's (M81 T81.13, D81.11): no
      // person made it, so no caller's `actorId` may say one did. Read from the
      // request and not left to each writer, for the reason the impersonator
      // below is: the writer that forgets would record an outside service's
      // act as nobody's.
      actorId: serviceActorId() ?? input.actorId ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      // An explicit value wins; otherwise the request answers. A write outside
      // a request — a worker, a seed — has no impersonator, which is true.
      impersonatorId: input.impersonatorId ?? currentImpersonatorId() ?? null,
      impersonationVisitId: input.impersonationVisitId ?? currentImpersonationVisitId() ?? null,
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    },
  });
}

export interface ListAuditLogsParams {
  /**
   * How far the reader reaches (#1113), required — applied HERE, on the
   * `findRecentAuditEntry` reasoning below. The caller decides the reach;
   * T33.5a's rule that the INSTANCE sees every row is the caller's to state.
   */
  reach: OrgReach;
  actorId?: string;
  action?: string;
  targetType?: string;
  targetId?: string;
  /** The list contract's date-range predicate (#544 T544.3). */
  filter?: Prisma.AuditLogWhereInput;
  /** The contract's resolved sort. Absent means newest-first. */
  orderBy?: Prisma.AuditLogOrderByWithRelationInput[];
  skip?: number;
  take?: number;
}

/** Newest-first, filterable page of the audit trail + a total for pagination. */
export async function listAuditLogs(
  p: ListAuditLogsParams,
): Promise<{ rows: Awaited<ReturnType<typeof prisma.auditLog.findMany>>; total: number }> {
  const where: Prisma.AuditLogWhereInput = {
    ...(p.filter ?? {}),
    ...whereForOrg(p.reach.orgScope, p.reach.organizationId),
    ...(p.actorId ? { actorId: p.actorId } : {}),
    ...(p.action ? { action: p.action } : {}),
    ...(p.targetType ? { targetType: p.targetType } : {}),
    ...(p.targetId ? { targetId: p.targetId } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.auditLog.findMany({
      where,
      // From the list contract (#544 T544.3); its default is this list's
      // historical `createdAt desc, id desc`.
      orderBy: p.orderBy ?? [{ createdAt: "desc" }, { id: "desc" }],
      skip: p.skip ?? 0,
      take: p.take ?? 20,
    }),
    prisma.auditLog.count({ where }),
  ]);
  return { rows, total };
}

/**
 * The most recent entry of one action by one actor since a moment (M56 T56.5).
 *
 * The export quota uses this to answer "have we already told ops about this
 * operator in this period" — the audit row it would write IS the dedupe
 * record, so asking whether it exists costs one indexed read of something that
 * had to be written anyway, rather than a second table to fall out of step
 * with the thing it deduplicates.
 *
 * The organisation narrowing is applied HERE, not by the caller, on the
 * `listTransferJobs` reasoning: a repository handed a ready-made fragment is
 * trusting its caller to have built it.
 */
export function findRecentAuditEntry(params: {
  orgScope: OrgScope;
  organizationId: string;
  actorId: string;
  action: string;
  since: Date;
}) {
  return prisma.auditLog.findFirst({
    where: {
      ...whereForOrg(params.orgScope, params.organizationId),
      actorId: params.actorId,
      action: params.action,
      createdAt: { gte: params.since },
    },
    select: { metadata: true },
    orderBy: { createdAt: "desc" },
  });
}

/** One entry, if it is inside the reach: another organisation's is absent, as an unknown id is. */
export function findAuditLogInReach(id: string, reach: OrgReach) {
  return prisma.auditLog.findFirst({
    where: { id, ...whereForOrg(reach.orgScope, reach.organizationId) },
  });
}
