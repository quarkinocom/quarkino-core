import type { AdminAccess } from "../authz/admin-access.js";
import { mayViewRecord } from "../authz/visibility.js";
import type { SisterRow } from "../../repositories/content/entry.repository.js";

/**
 * Whether the caller may see a sister of an entry they can open (F-046). A
 * group can span what the caller may read: a sister restricted to other roles,
 * or one in another organisation joined by a link, is left out of what they
 * are shown, as it is out of the entry list.
 */
export function maySeeSister(access: AdminAccess, sister: SisterRow): boolean {
  const inReach = access.orgScope === "all_orgs" || sister.organizationId === access.organizationId;
  return inReach && mayViewRecord(access.viewer, sister.visibleToRoleIds);
}
