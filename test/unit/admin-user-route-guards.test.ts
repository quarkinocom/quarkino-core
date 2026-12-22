import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import adminUserRoutes from "../../src/routes/admin/users.routes.js";
import { userComponentSchema } from "../../src/models/user/admin-user.schemas.js";

/**
 * Which permissions the two status routes ask for (M81 T81.20), read off the
 * declaration.
 *
 * An endpoint test cannot answer this. `users.edit` and `users.block` both
 * expand from `users:manage` and from nothing else, so no role holds one
 * without the other and no actor is refused by one guard and let through by
 * the other: take either guard off the route and every request answers as it
 * did (lane contract, "a permission test can only distinguish permissions that
 * some actor distinguishes"). The published `x-permission` cannot answer it
 * either, because it carries the FIRST guard of a route and nothing of a
 * second.
 *
 * So the routes are registered on an application whose `requirePermission`
 * hands back a guard that only says what it was asked for, and the guards each
 * route was declared with are read back in order.
 */
async function declaredPermissions(): Promise<Map<string, string[]>> {
  const app = Fastify();
  const seen = new Map<string, string[]>();
  app.addSchema({ $id: "ErrorResponse", type: "object", additionalProperties: true });
  // The routes name the user by `$ref`; `buildApp` registers the component, so this app does too.
  app.addSchema(userComponentSchema);
  app.decorate("authenticateAdmin", (async () => {}) as never);
  app.decorate("requirePermission", ((permission: string) =>
    Object.assign(async () => {}, { asked: permission })) as never);
  app.addHook("onRoute", (route) => {
    const asked = [route.onRequest ?? []]
      .flat()
      .map((hook) => (hook as { asked?: string }).asked)
      .filter((permission): permission is string => typeof permission === "string");
    seen.set(`${String(route.method)} ${route.url}`, asked);
  });
  await app.register(adminUserRoutes, { prefix: "/admin/users" });
  await app.ready();
  await app.close();
  return seen;
}

describe("the status routes of an account, by the permissions they declare (M81 T81.20)", () => {
  it("closing an account asks for users.block alone", async () => {
    const seen = await declaredPermissions();
    expect(seen.get("POST /admin/users/:id/deactivate")).toEqual(["users.block"]);
  });

  it("opening one asks for users.block as well as what it asked before, and publishes users.edit", async () => {
    // For one release (docs/upgrade-notes/reactivating-an-account-asks-for-users-block.md).
    // The order is part of the claim: the first guard is the one the operation
    // publishes as `x-permission`.
    const seen = await declaredPermissions();
    expect(seen.get("POST /admin/users/:id/activate")).toEqual(["users.edit", "users.block"]);
  });

  it("reads the declarations of the whole group, not of two routes that happened to match", async () => {
    // The instrument's reach: every route of the group declares a guard, so a
    // walk that saw none (a renamed tag, a hook moved to `preHandler`) is
    // caught here rather than passing the two cases above on `undefined`.
    const seen = await declaredPermissions();
    expect(seen.size).toBeGreaterThan(10);
    expect([...seen].filter(([, asked]) => asked.length === 0).map(([route]) => route)).toEqual([]);
  });
});
