import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import {
  ROOT_ORGANIZATION_ID,
  ROOT_ORGANIZATION_KEY,
} from "../../services/organization/constants.js";

/**
 * The root organisation, `org_root`, and the claim on its key (M71 T71.6).
 *
 * Migrations `20260824150000` and `20260920140000` insert both today. The M73
 * squash drops every INSERT from the baseline, and from then on this is what
 * writes them. It runs first: the `users` trigger enrols every new account in
 * the root organisation, so no account can exist before it, and the
 * per-organisation reference data (a stock location, a costing policy) is
 * written for it.
 *
 * Idempotent, and it never corrects: a root organisation an operator renamed
 * keeps its name. Answers whether it created the organisation.
 */
export async function ensureRootOrganization(
  client: PrismaClient | Prisma.TransactionClient,
): Promise<boolean> {
  const { count } = await client.organization.createMany({
    data: [{ id: ROOT_ORGANIZATION_ID, key: ROOT_ORGANIZATION_KEY, name: "Root", isRoot: true }],
    skipDuplicates: true,
  });
  await client.organizationKeyClaim.createMany({
    data: [{ key: ROOT_ORGANIZATION_KEY, organizationId: ROOT_ORGANIZATION_ID }],
    skipDuplicates: true,
  });
  return count > 0;
}
