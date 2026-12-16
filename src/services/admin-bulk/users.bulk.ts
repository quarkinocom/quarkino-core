import {
  activateUserForAdmin,
  deactivateUserForAdmin,
  deleteUserForAdmin,
} from "../user/admin-user.service.js";
import { defineBulkAction } from "./define.js";
import type { BulkActionDefinition } from "./types.js";

/**
 * User bulk actions: the kernel's (M72 T72.2), what an account itself may be
 * put through. The delegate services already refuse to touch the acting admin
 * or the last active admin (a 409 that surfaces as a per-record failure), and
 * an operator the actor does not outrank (a 403: M81 T81.20 for the two status
 * actions, #1418 for the erasure), so those guards apply automatically here. Putting a user in a customer group is
 * commerce's action on the same list (`customer-groups.bulk.ts`).
 */
export const accountBulkActions: readonly BulkActionDefinition[] = [
  defineBulkAction({
    resource: "users",
    action: "deactivate",
    label: "Deactivate",
    capability: "users:manage",
    run: async (id, _params, ctx) => {
      await deactivateUserForAdmin(id, ctx.actorId);
    },
  }),
  defineBulkAction({
    resource: "users",
    action: "reactivate",
    label: "Reactivate",
    capability: "users:manage",
    run: async (id, _params, ctx) => {
      await activateUserForAdmin(id, ctx.actorId);
    },
  }),
  defineBulkAction({
    resource: "users",
    action: "delete",
    label: "Delete (GDPR erasure)",
    capability: "users:manage",
    run: async (id, _params, ctx) => {
      await deleteUserForAdmin(id, ctx.actorId);
    },
  }),
];
