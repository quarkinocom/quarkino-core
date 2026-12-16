import { defineNavItem } from "../../../../src/services/admin-nav/define.js";
import { defineCapability } from "../../../../src/services/authz/capability-registry.js";

/**
 * How the module's screen reaches the panel: a capability, a guard, and an
 * entry in the sidebar that names the same capability.
 *
 * The capability is the module's own. `grantedTo` says which SYSTEM roles hold
 * it from the first boot; an operator grants it to a custom role in the panel.
 * The admin route checks it (`fastify.requireCapability`, in `routes.ts`), and
 * the navigation answer lists the item only to a role that holds it, so the
 * panel never shows a screen whose list would answer 403.
 */
export const LOOKUPS_CAPABILITY = defineCapability({
  key: "lookups:manage",
  grantedTo: ["developer", "super_admin"],
});

/**
 * Placed in the kernel's "people" section, which every instance has. `path` is
 * the panel's own route for the screen, not an API path: the panel is a
 * separate application and maps it to `GET /admin/lookups`.
 */
export const lookupsNavItem = defineNavItem({
  group: "people",
  item: {
    key: "people.lookups",
    feature: "metered_lookup",
    label: "Lookups",
    icon: "search",
    path: "/people/lookups",
    capability: LOOKUPS_CAPABILITY.key,
    order: 60,
  },
});
