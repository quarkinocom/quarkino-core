import { prisma } from "../../database/prisma.js";
import { trackedModels, type TrackedType } from "./registry.js";

/**
 * Which of these target ids may a caller acting in this organisation see?
 *
 * The one answer the forward read (`readChangeHistory`) and the search
 * (`searchChangeHistory`) both ask. It used to be two switches, and the search's
 * had `claim_item` and `subscription` falling through to "all of them" while the
 * read's had no arm for them at all (F-037): an operator in one organisation
 * read another's claims and memberships by id, and the search listed them.
 *
 * The kernel answers for its own models: `User` and `Setting` are
 * instance-owned, so visibility is existence, and a grant row can legitimately
 * be gone (that is what a revocation is), so its ids are answered as they are.
 * A module's model is answered by the module (`visibleAmong`), and one that
 * declares no answer shows nothing.
 */
export async function visibleTargetIds(
  targetType: TrackedType,
  ids: readonly string[],
  organizationId: string,
): Promise<string[]> {
  if (ids.length === 0) return [];
  switch (targetType) {
    case "user": {
      const rows = await prisma.user.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true },
      });
      return rows.map((row) => row.id);
    }
    case "setting": {
      const rows = await prisma.setting.findMany({
        where: { key: { in: [...ids] } },
        select: { key: true },
      });
      return rows.map((row) => row.key);
    }
    case "role_assignment":
    case "role_capability":
      return [...ids];
    // An address is a row of the instance's own accounts, and a deleted one is
    // exactly what its history is asked about: ids are answered as they are.
    case "address":
      return [...ids];
    default: {
      const answer = trackedModels()[targetType].visibleAmong;
      return answer ? answer(ids, organizationId) : [];
    }
  }
}
