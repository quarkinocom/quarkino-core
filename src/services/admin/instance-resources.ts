import type { AdminIdentity } from "../../plugins/auth.plugin.js";
import { adminAccess } from "../authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../authz/org-reach.js";

/** The lists whose rows are the instance's, with the permission each is read with. */
const INSTANCE_LISTS: Readonly<Record<string, string>> = { users: "users.list" };

/**
 * Refuse whoever acts for one organisation what is made over an instance's list
 * (#222): its bulk actions and its saved views, as the list itself does.
 */
export function assertListIsTheirs(admin: AdminIdentity, resource: string): void {
  const permission = Object.hasOwn(INSTANCE_LISTS, resource) ? INSTANCE_LISTS[resource] : undefined;
  if (permission) assertSpeaksForTheInstance(adminAccess(admin, permission), "user.instance_only");
}
