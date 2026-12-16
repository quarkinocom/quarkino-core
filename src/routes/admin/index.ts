import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { buildStepUpGuard } from "../../plugins/step-up-guard.js";
import { registerGroup, type OwnedGroup } from "../../modules/compose.js";

/**
 * The back-office `/admin` context: the kernel's admin SCOPE (M70 T70.4, D-002
 * decision 6). Every admin route group of every enabled module registers
 * inside it, from its manifest; which groups those are is no longer written
 * here.
 *
 * The auth routes register their own `authenticateAdmin` guard per route
 * (login and logout stay public so an admin can sign in); every other group is
 * fully guarded by `onRequest` hooks that run `authenticateAdmin` +
 * `requireCapability(...)`. They sit in `onRequest`, ahead of schema
 * validation, so an anonymous or unauthorised caller is refused before a body
 * is parsed and before `details.fields` could describe a route they cannot
 * reach (BUG-AUTH-01, #78).
 */
export function adminScope(groups: readonly OwnedGroup[]): FastifyPluginAsync {
  return async function adminRoutes(fastify: FastifyInstance) {
    // Policy-driven step-up wall (T20.11): when the acting admin's 2FA policy is
    // `required`, every admin mutation needs a recent re-auth.
    //
    // Deliberately still a `preHandler`, while the guards it used to precede are
    // now `onRequest` (#78). Promoting it too would put it ahead of `featureGated`
    // — also an `onRequest`, but registered in an outer scope — and a disabled
    // feature would answer 428 instead of 404, revealing that the route exists.
    // Its position relative to validation is unchanged, which is what its own
    // behaviour depends on.
    //
    // This context is why a scope is not a prefix: spike S3 registered an admin
    // group beside it at `/admin/…`, and every comparison passed while its
    // routes lost this wall. `test/contract/admin-scope.test.ts` asserts it for
    // every `/admin` route, from the context each was declared in.
    fastify.addHook("preHandler", buildStepUpGuard(fastify));

    for (const owned of groups) {
      if (owned.group.scope !== "admin") {
        throw new Error(
          `${owned.group.plugin.name} of "${owned.unit.id}" is a ${owned.group.scope} group, ` +
            "and only admin groups register inside /admin.",
        );
      }
      await registerGroup(fastify, owned);
    }
  };
}
