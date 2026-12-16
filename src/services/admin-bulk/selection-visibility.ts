import { prisma } from "../../database/prisma.js";
import { ForbiddenError } from "../../utils/app-error.js";
import { whereFor, type Viewer } from "../authz/visibility.js";
import { whereForOrg } from "../authz/scope.js";

/**
 * The pre-flight visibility check for a bulk selection (M33 T33.3b, AC3).
 *
 * `runBulkAction` isolates per-record failures on purpose — one bad id must not
 * abort a batch of two hundred. This is not that. It is a guard, and it belongs
 * with the guards that already run *before* any mutation: an actor who cannot
 * see a row cannot act on it, and finding that out halfway through would leave
 * the batch half-applied.
 *
 * It also has to be atomic for a second reason. A per-record refusal would tell
 * the caller exactly which ids they may not see, one row at a time — the bulk
 * endpoint would become an oracle for enumerating restricted content. A single
 * count discloses only how many, which the caller already knows they selected.
 */

/**
 * Resources whose rows carry per-record visibility. One entry today; the
 * organisation narrowing now runs alongside it (M33 T33.5c), declared here
 * rather than remembered.
 */
const VISIBILITY_CHECKED = new Set(["entries"]);

export async function assertSelectionVisible(
  resource: string,
  ids: readonly string[],
  viewer: Viewer,
  organizationId: string,
): Promise<void> {
  if (!VISIBILITY_CHECKED.has(resource) || ids.length === 0) return;

  const selected = { id: { in: [...ids] }, ...whereForOrg("own_org", organizationId) };
  const visible = await prisma.entry.count({ where: { ...selected, ...whereFor(viewer) } });
  // Ids that do not exist at all are left to the per-record loop, which reports
  // them individually — this guard is only about rows the actor may not see.
  //
  // BOTH counts are organisation-narrowed. Narrowing only the first would make
  // another organisation's row look like a row this actor may not see — a 403
  // that confirms the id is real, where the honest answer is that it does not
  // exist here at all. The difference between the two counts has to be about
  // one axis, or it reports the wrong one.
  const existing = await prisma.entry.count({ where: selected });
  const forbidden = existing - visible;
  if (forbidden === 0) return;

  throw new ForbiddenError({
    messageKey: "admin.selection_not_visible",
    params: { count: String(forbidden) },
  });
}
