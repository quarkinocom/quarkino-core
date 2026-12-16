import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { registerGroup, type OwnedGroup } from "../../modules/compose.js";
import { scopeRequiredBy } from "../../plugins/client-auth.plugin.js";

/** The security requirement every `service` operation declares. */
export const SERVICE_SECURITY = [{ serviceKey: [] }] as const;

/** The tag every `service` operation carries, so a partner's client is generated from them alone. */
export const SERVICE_TAG = "service";

/**
 * The `/service` context: the kernel's fourth SCOPE (M81 T81.13, D81.11),
 * where an outside service calls as itself. Every `service` route group of
 * every enabled module registers inside it.
 *
 * A context and not a prefix, for the reason `/admin` is one (D-002 decision
 * 6): what makes a route a service route is the hook this context carries.
 * Every route beneath it is behind `authenticateClient` whether or not its
 * author remembered, and none of them can be reached with a person's session.
 *
 * What the author must remember is refused where it is forgotten: a route
 * here with no `fastify.requireScope(...)` in its own `onRequest` throws while
 * it is being registered, and the app does not start. An authenticated client
 * with no scope check would be every client's route.
 */
export function serviceScope(groups: readonly OwnedGroup[]): FastifyPluginAsync {
  return async function serviceRoutes(fastify: FastifyInstance) {
    // `onRequest`, ahead of validation: a caller without a good key is refused
    // before a body is parsed and before a 400 could describe a route it
    // cannot reach. It also runs before the limiter's own hook, which is a
    // route's and so comes after a context's: the tier counts a client the
    // key has already proved (`src/plugins/rateLimit.plugin.ts`).
    fastify.addHook("onRequest", fastify.authenticateClient);

    fastify.addHook("onRoute", (route) => {
      const scope = scopeRequiredBy(route);
      if (scope === undefined) {
        throw new Error(
          `${String(route.method)} ${route.url} is a service route with no ` +
            "`fastify.requireScope(...)` in its onRequest. A key says who is calling; " +
            "the scope is what says it may call this.",
        );
      }
      if (route.schema === undefined) return;
      const schema = route.schema as Record<string, unknown>;
      // Said by the context, so no route can say otherwise: the key is the
      // only credential here, and the tag is what a partner's client is cut by.
      schema.security = SERVICE_SECURITY;
      const tags = Array.isArray(schema.tags) ? (schema.tags as string[]) : [];
      schema.tags = tags.includes(SERVICE_TAG) ? tags : [SERVICE_TAG, ...tags];
    });

    for (const owned of groups) {
      if (owned.group.scope !== "service") {
        throw new Error(
          `${owned.group.plugin.name} of "${owned.unit.id}" is a ${owned.group.scope} group, ` +
            "and only service groups register inside /service.",
        );
      }
      await registerGroup(fastify, owned);
    }
  };
}
