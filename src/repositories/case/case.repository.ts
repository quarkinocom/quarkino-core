import { randomInt } from "node:crypto";
import type { OrgReach } from "../../services/authz/org-reach.js";
import { whereForOrg } from "../../services/authz/scope.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * Persistence for the generic case engine (M22). A `Case` is a per-user record
 * against a case-enabled content type; `status`/`data` are validated at the
 * service layer (config-driven), so this layer stays schema-agnostic.
 */

/** Unambiguous alphabet for tracking codes (no 0/O/1/I). */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** A random tracking code `<PREFIX>-XXXXXXXX` (unguessable — it's a guest-lookup key). */
export function generateTrackingCode(prefix: string): string {
  let body = "";
  for (let i = 0; i < 8; i += 1) body += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${prefix}-${body}`;
}

export interface CreateCaseInput {
  /** The organisation of the entry the case is about (F-253). */
  organizationId: string;
  userId: string;
  contentTypeId: string;
  entryId?: string | null;
  status: string;
  data: Prisma.InputJsonValue;
  trackingPrefix: string;
}

/** Create a case, retrying on the (rare) tracking-code collision. */
export async function createCase(input: CreateCaseInput) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await prisma.case.create({
        data: {
          organizationId: input.organizationId,
          userId: input.userId,
          contentTypeId: input.contentTypeId,
          entryId: input.entryId ?? null,
          status: input.status,
          data: input.data,
          trackingCode: generateTrackingCode(input.trackingPrefix),
        },
      });
    } catch (err) {
      if (isUniqueViolation(err)) continue;
      throw err;
    }
  }
  throw new Error("Could not allocate a unique tracking code.");
}

export function findCaseById(id: string) {
  return prisma.case.findUnique({ where: { id } });
}

/** One case, narrowed by the acting organisation (#1062). */
export function findCaseInOrganization(id: string, access: OrgReach) {
  return prisma.case.findFirst({
    where: { id, ...whereForOrg(access.orgScope, access.organizationId) },
  });
}

/** A case scoped to its owner — the customer read path (foreign id → null). */
export function findCaseForUser(id: string, userId: string) {
  return prisma.case.findFirst({ where: { id, userId } });
}

export function findCaseByTrackingCode(trackingCode: string) {
  return prisma.case.findUnique({ where: { trackingCode } });
}

export function listCasesForUser(userId: string) {
  return prisma.case.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
}

/**
 * The paginated read behind `GET /me/cases` (#531). The unpaginated sibling
 * stays for the customer dashboard, which aggregates over every case to build
 * its counters rather than showing a list.
 */
export async function listCasesForUserPage(
  userId: string,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.CaseWhereInput;
    orderBy?: Prisma.CaseOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), userId };
  const [rows, total] = await prisma.$transaction([
    prisma.case.findMany({ where, orderBy: orderBy ?? { createdAt: "desc" }, skip, take }),
    prisma.case.count({ where }),
  ]);
  return { rows, total };
}

export function updateCaseData(id: string, data: Prisma.InputJsonValue) {
  return prisma.case.update({ where: { id }, data: { data } });
}

export function setCaseStatus(id: string, status: string, submittedAt?: Date) {
  return prisma.case.update({
    where: { id },
    data: { status, ...(submittedAt ? { submittedAt } : {}) },
  });
}

export function assignCase(id: string, assignedToId: string | null) {
  return prisma.case.update({ where: { id }, data: { assignedToId } });
}

export function appendCaseEvent(event: {
  caseId: string;
  type: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  note?: string | null;
  actorId?: string | null;
  metadata?: Prisma.InputJsonValue;
}) {
  return prisma.caseEvent.create({
    data: {
      caseId: event.caseId,
      type: event.type,
      fromStatus: event.fromStatus ?? null,
      toStatus: event.toStatus ?? null,
      note: event.note ?? null,
      actorId: event.actorId ?? null,
      ...(event.metadata !== undefined ? { metadata: event.metadata } : {}),
    },
  });
}

export function listCaseEvents(caseId: string) {
  return prisma.caseEvent.findMany({ where: { caseId }, orderBy: { createdAt: "desc" } });
}

/** Admin list with optional filters (M22 T22.6). */
export interface AdminCaseFilter {
  /** Only cases sent in, and in none of these (the finishing) states. */
  waitingUnless?: string[];
  status?: string;
  contentTypeId?: string;
  assignedToId?: string;
  skip?: number;
  take?: number;
  /** The acting organisation (M33 T33.5b). */
  organizationId: string;
  /** The list contract's predicate and sort — date ranges, id set, owner (#560). */
  list?: {
    where?: Prisma.CaseWhereInput;
    orderBy?: Prisma.CaseOrderByWithRelationInput[];
  };
}

export async function listCasesForAdmin(filter: AdminCaseFilter) {
  const where: Prisma.CaseWhereInput = {
    ...(filter.list?.where ?? {}),
    ...(filter.waitingUnless
      ? { NOT: { OR: [{ submittedAt: null }, { status: { in: filter.waitingUnless } }] } }
      : {}),
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.contentTypeId ? { contentTypeId: filter.contentTypeId } : {}),
    ...(filter.assignedToId ? { assignedToId: filter.assignedToId } : {}),
    ...whereForOrg("own_org", filter.organizationId),
  };
  const [items, total] = await prisma.$transaction([
    prisma.case.findMany({
      where,
      // From the list contract; its default reproduces the order this queue
      // has always had, so adoption changes nothing until a client asks.
      orderBy: filter.list?.orderBy ?? { createdAt: "desc" },
      skip: filter.skip ?? 0,
      take: filter.take ?? 20,
    }),
    prisma.case.count({ where }),
  ]);
  return { items, total };
}

/** Count cases in any of the given statuses — a status-scoped aggregate. */
export function countCasesByStatus(statuses: string[], organizationId: string): Promise<number> {
  return prisma.case.count({
    where: { status: { in: statuses }, ...whereForOrg("own_org", organizationId) },
  });
}

/**
 * Count "open" cases: submitted (in the officer's queue) but not yet in one of
 * the given terminal statuses. The terminal set is gathered from config, so no
 * status is hard-coded here — the nav/dashboard "open cases" badge.
 */
export function countOpenCases(
  terminalStatuses: string[],
  organizationId: string,
): Promise<number> {
  return prisma.case.count({
    where: {
      submittedAt: { not: null },
      ...(terminalStatuses.length ? { status: { notIn: terminalStatuses } } : {}),
      ...whereForOrg("own_org", organizationId),
    },
  });
}

/** The most recently created cases (CRM "recent" widget). */
export function listRecentCases(limit: number, organizationId: string) {
  return prisma.case.findMany({
    where: whereForOrg("own_org", organizationId),
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      trackingCode: true,
      status: true,
      createdAt: true,
      user: { select: { id: true, email: true } },
    },
  });
}
