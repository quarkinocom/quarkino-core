import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * An organisation's visitor bans (#183 D9): the operator's reads and writes,
 * each in the acting organisation only (`whereForOrg("own_org")`), and the
 * two reads a widget call is held to.
 *
 * 🔒 No select here answers a digest to anybody but the service that matches
 * a request against it: the operator's view names the visitor and what the
 * ban covers, never `addressHash` or `bucketHash`.
 */

/** A ban stands while it has no expiry or its expiry is still ahead. */
const standing = (now: Date): Prisma.HelpdeskBanWhereInput => ({
  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
});

export interface BanProbe {
  organizationId: string;
  /** The visitor a token or a signed token opened; null for a visitor not started yet. */
  visitorId: string | null;
  /** The keyed digest of the request's full address. */
  addressHash: string;
  /** The keyed digest of the request's address bucket. */
  bucketHash: string;
}

/**
 * Whether a standing ban of the organisation covers this visitor, this
 * address, or this address's bucket. One indexed read per call, never cached:
 * a lifted ban lets the visitor back on the next request.
 */
export async function standingBanCovers(probe: BanProbe, now: Date): Promise<boolean> {
  const covers: Prisma.HelpdeskBanWhereInput[] = [
    { covers: "address", addressHash: probe.addressHash },
    { covers: "bucket", bucketHash: probe.bucketHash },
  ];
  if (probe.visitorId !== null) covers.push({ visitorId: probe.visitorId });
  const row = await prisma.helpdeskBan.findFirst({
    where: {
      ...whereForOrg("own_org", probe.organizationId),
      AND: [standing(now), { OR: covers }],
    },
    select: { id: true },
  });
  return row !== null;
}

/** Whether a standing ban names the visitor: what an open connection is held to. */
export async function visitorHasStandingBan(visitorId: string, now: Date): Promise<boolean> {
  const row = await prisma.helpdeskBan.findFirst({
    where: { visitorId, ...standing(now) },
    select: { id: true },
  });
  return row !== null;
}

export const BAN_SELECT = {
  id: true,
  organizationId: true,
  visitorId: true,
  covers: true,
  reason: true,
  expiresAt: true,
  createdAt: true,
  visitor: { select: { id: true, widgetId: true, name: true, externalId: true, userId: true } },
} as const satisfies Prisma.HelpdeskBanSelect;

export type BanRow = Prisma.HelpdeskBanGetPayload<{ select: typeof BAN_SELECT }>;

/** One page of the organisation's bans, and how many the same `where` holds. */
export async function listOrganizationBans(
  organizationId: string,
  bounds: Prisma.HelpdeskBanWhereInput,
  orderBy: Prisma.HelpdeskBanOrderByWithRelationInput[],
  page: { skip: number; take: number },
): Promise<{ rows: BanRow[]; total: number }> {
  const where = { AND: [bounds, whereForOrg("own_org", organizationId)] };
  const [rows, total] = await Promise.all([
    prisma.helpdeskBan.findMany({
      where,
      select: BAN_SELECT,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.helpdeskBan.count({ where }),
  ]);
  return { rows, total };
}

/** The predicate of a ban that still stands, or one that has expired, for the list's `state`. */
export function banStateWhere(
  state: "active" | "expired",
  now: Date,
): Prisma.HelpdeskBanWhereInput {
  return state === "active" ? standing(now) : { expiresAt: { lte: now } };
}

/** The organisation's visitor, with the digests a ban copies; another organisation's is null. */
export function findOrganizationVisitorDigests(organizationId: string, visitorId: string) {
  return prisma.helpdeskVisitor.findFirst({
    where: { id: visitorId, ...whereForOrg("own_org", organizationId) },
    select: { id: true, ipHash: true, bucketHash: true },
  });
}

export interface BanInsert {
  organizationId: string;
  visitorId: string;
  covers: "visitor" | "address" | "bucket";
  addressHash: string | null;
  bucketHash: string | null;
  reason: string | null;
  expiresAt: Date | null;
}

export function insertBan(data: BanInsert): Promise<BanRow> {
  return prisma.helpdeskBan.create({ data, select: BAN_SELECT });
}

/** Delete the organisation's ban; the row it was, or null (another organisation's included). */
export async function deleteOrganizationBan(
  organizationId: string,
  id: string,
): Promise<BanRow | null> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.helpdeskBan.findFirst({
      where: { id, ...whereForOrg("own_org", organizationId) },
      select: BAN_SELECT,
    });
    if (!row) return null;
    const { count } = await tx.helpdeskBan.deleteMany({
      where: { id, organizationId: row.organizationId },
    });
    return count === 1 ? row : null;
  });
}
