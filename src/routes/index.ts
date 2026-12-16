import type { FastifyInstance } from "fastify";
import { adminScope } from "./admin/index.js";
import { serviceScope } from "./service/index.js";
import { composeRootGroups, groupsOf } from "../modules/compose.js";
import type { ModuleSelection } from "../modules/selection.js";

export interface RegisterRoutesOptions {
  /** The modules this app runs (`buildApp`, M70 T70.3). */
  selection: ModuleSelection;
}

/**
 * The API surface (M70 T70.4). It used to be two lists, here and in
 * `admin/index.ts`, of 144 route groups in registration order; each group
 * is now declared by the manifest of the unit that owns it
 * (`src/modules/<id>/module.ts`) and registered from there, kernel first, then
 * each enabled module in dependency order. Order never reached the published
 * surface: `openapi.json` is written key-sorted.
 *
 * Two places, because there are two kinds of context. The `public` and `me`
 * groups register at the root, each in a context of its own. The `admin`
 * groups register INSIDE the one `/admin` context, which is what puts them
 * behind its step-up wall (D-002 decision 6: a scope is a context, not a
 * prefix). The `service` groups register inside the one `/service` context
 * likewise, which is what puts them behind a client's key (M81 T81.13).
 */
export default async function registerRoutes(
  fastify: FastifyInstance,
  { selection }: RegisterRoutesOptions,
) {
  await composeRootGroups(fastify, selection);

  // --- Back-office ---------------------------------------------------------
  const admin = groupsOf(selection).filter((owned) => owned.group.scope === "admin");
  await fastify.register(adminScope(admin), { prefix: "/admin" });

  // --- Outside services (M81 T81.13) ---------------------------------------
  // Registered only where a composed unit has a `service` group: an instance
  // no module gave a service route to has no `/service` at all.
  const service = groupsOf(selection).filter((owned) => owned.group.scope === "service");
  if (service.length > 0) await fastify.register(serviceScope(service), { prefix: "/service" });
}
