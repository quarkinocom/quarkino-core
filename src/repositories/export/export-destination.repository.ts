import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { OrgScope } from "../../services/authz/scope.js";
import type { ExportDestination, Prisma } from "../../generated/prisma/client.js";

/**
 * Persistence for export destinations (M57 T57.10, #370).
 *
 * ## The sealed credential never leaves this file except to the driver
 *
 * `selectSafe` is what every read used by an API path returns, and it does not
 * contain `credentialsSealed`. That is a smaller guarantee than "the controller
 * remembers not to serialise it", and it is the one that survives somebody
 * adding a field to a DTO six months from now: the ciphertext is not in the
 * object, so it cannot be spread into a response by accident.
 *
 * {@link findDestinationSecret} is the single read that does return it, named
 * so that a grep for the credential finds one call site.
 */

/** Every column except the sealed credential. */
const selectSafe = {
  id: true,
  organizationId: true,
  kind: true,
  label: true,
  endpoint: true,
  region: true,
  bucket: true,
  pathPrefix: true,
  credentialsFingerprint: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ExportDestinationSelect;

export type SafeDestination = Prisma.ExportDestinationGetPayload<{ select: typeof selectSafe }>;

export function listDestinations(
  orgScope: OrgScope,
  organizationId: string,
): Promise<SafeDestination[]> {
  return prisma.exportDestination.findMany({
    where: { ...whereForOrg(orgScope, organizationId) },
    orderBy: { label: "asc" },
    select: selectSafe,
  });
}

export function findDestination(
  id: string,
  orgScope: OrgScope,
  organizationId: string,
): Promise<SafeDestination | null> {
  return prisma.exportDestination.findFirst({
    where: { id, ...whereForOrg(orgScope, organizationId) },
    select: selectSafe,
  });
}

/**
 * The one read that returns the ciphertext, for the delivery path only.
 *
 * Narrowed by the destination's OWN organisation rather than by an acting one:
 * a firing runs in a worker with no request and no actor, and the schedule that
 * reached this destination was already narrowed when it was written.
 */
export function findDestinationSecret(id: string): Promise<ExportDestination | null> {
  return prisma.exportDestination.findUnique({ where: { id } });
}

export function createDestination(
  data: Prisma.ExportDestinationUncheckedCreateInput,
): Promise<SafeDestination> {
  return prisma.exportDestination.create({ data, select: selectSafe });
}

/**
 * Update, narrowed by organisation in the WHERE rather than after a read.
 *
 * `updateMany` because a unique `where` cannot carry the organisation, and
 * reading first would put a gap between the check and the write. The count is
 * what tells the caller whether anything matched.
 */
export async function updateDestination(
  id: string,
  orgScope: OrgScope,
  organizationId: string,
  data: Prisma.ExportDestinationUncheckedUpdateInput,
): Promise<number> {
  const result = await prisma.exportDestination.updateMany({
    where: { id, ...whereForOrg(orgScope, organizationId) },
    data,
  });
  return result.count;
}

export async function deleteDestination(
  id: string,
  orgScope: OrgScope,
  organizationId: string,
): Promise<number> {
  const result = await prisma.exportDestination.deleteMany({
    where: { id, ...whereForOrg(orgScope, organizationId) },
  });
  return result.count;
}

/** How many schedules would be orphaned by deleting this destination. */
export function countSchedulesForDestination(destinationId: string): Promise<number> {
  return prisma.exportSchedule.count({ where: { destinationId } });
}
