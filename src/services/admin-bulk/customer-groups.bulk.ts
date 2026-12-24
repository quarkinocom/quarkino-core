import {
  checkUserGroupMembership,
  setUserGroupMembership,
} from "../commerce/customer-group-admin.service.js";
import { ValidationError } from "../../utils/app-error.js";
import { defineBulkAction } from "./define.js";
import type { BulkActionDefinition } from "./types.js";

/**
 * Commerce's action on the users list (M72 T72.2): a customer group is a
 * commercial segment, and commerce owns it. Its own file since M76 T76.2, so
 * the kernel's user actions (`users.bulk.ts`) no longer import commerce.
 */
export const customerGroupBulkActions: readonly BulkActionDefinition[] = [
  /**
   * Move a selection of customers into (or out of) a commercial segment — the
   * realistic way a wholesale list gets populated (M29 T29.10).
   */
  defineBulkAction({
    resource: "users",
    action: "set_customer_group",
    label: "Set customer group",
    capability: "users:manage",
    params: [
      {
        key: "groupKey",
        type: "string",
        required: true,
        description: "The key of the customer group.",
      },
      {
        key: "member",
        type: "boolean",
        required: false,
        description: "`false` takes the selected people out of the group. Omitted: puts them in.",
      },
    ],
    parseParams: (params) => {
      if (typeof params.groupKey !== "string" || params.groupKey.length === 0) {
        throw new ValidationError({ groupKey: "customer_group.not_found" });
      }
    },
    check: async (id, params) => {
      await checkUserGroupMembership(id, params.groupKey as string);
    },
    run: async (id, params) => {
      await setUserGroupMembership(id, params.groupKey as string, params.member !== false);
    },
  }),
];
