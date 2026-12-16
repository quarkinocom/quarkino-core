import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from "fastify";
import { setRequestActor } from "../lib/request-context.js";
import type { Composition } from "../modules/composed.js";
import {
  bearerOf,
  judgeClientKey,
  refusalError,
  type AuthenticatedClient,
} from "../services/clients/authenticate.js";
import type { ClientScope } from "../services/clients/define.js";
import { declaredClientScopes } from "../services/clients/registry.js";
import { ForbiddenError, UnauthorizedError } from "../utils/app-error.js";

/**
 * A service client's door (M81 T81.13, D81.11).
 *
 * `fastify.authenticateClient` resolves `Authorization: Bearer qsk_…` to a
 * client and `fastify.requireScope("<unit>:<verb>")` holds a route to one of
 * the scopes that client was given. The request then carries `request.client`
 * and NO `request.user`: a client is a principal of its own kind, and nothing
 * a person's guard reads is filled in for it. That is what keeps the two
 * apart in both directions. A service key on a `/me` or `/admin` route is not
 * a token `authenticate` can verify, and a person's token on a `/service`
 * route is not shaped as a key.
 *
 * The key is never logged. The log line of a request that was let in names the
 * client's slug and the key's prefix; the line of one that was refused names
 * the prefix it presented, where what it presented was shaped as a key, and
 * why. The `Authorization` header itself is redacted from every line
 * (`src/config/log-redact.ts`).
 */

declare module "fastify" {
  interface FastifyInstance {
    authenticateClient: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireScope: (
      scope: string,
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    /** The service client this request is made by. Unset on every request a person makes. */
    client?: AuthenticatedClient;
  }
}

/** Where a guard records the scope it requires, for an `onRoute` hook to read. */
const SCOPE_TAG = "quarkinoClientScope";

/** The scope a route's own guards require, or undefined when none of them is a `requireScope`. */
export function scopeRequiredBy(routeOptions: Pick<RouteOptions, "onRequest">): string | undefined {
  for (const hook of [routeOptions.onRequest ?? []].flat()) {
    const scope = (hook as unknown as Record<string, unknown>)[SCOPE_TAG];
    if (typeof scope === "string") return scope;
  }
  return undefined;
}

export interface ClientAuthPluginOptions {
  /** The app's composition: what the boot holds every required scope to. */
  composition?: Composition;
}

export default fp(function clientAuthPlugin(
  fastify: FastifyInstance,
  options: ClientAuthPluginOptions,
) {
  fastify.decorate(
    "authenticateClient",
    async function (request: FastifyRequest, _reply: FastifyReply) {
      const verdict = await judgeClientKey(bearerOf(request.headers.authorization), request.ip);
      if (!verdict.ok) {
        // The prefix is public and the reason is the operator's, not the
        // caller's: the answer below is the same for four of them.
        request.log.warn(
          { keyPrefix: verdict.keyPrefix, refusal: verdict.refusal },
          "service key refused",
        );
        throw refusalError(verdict.refusal);
      }
      request.client = verdict.client;
      // Who a write made in this request is attributed to, in an audit entry
      // and a change record alike: the client, and no person.
      setRequestActor({ id: verdict.client.id, kind: "SERVICE" });
      request.log.info(
        { serviceClient: verdict.client.key, keyPrefix: verdict.client.keyPrefix },
        "service client authenticated",
      );
    },
  );

  /** Every scope a route was registered behind, for the boot check below. */
  const required: { scope: string }[] = [];

  fastify.decorate("requireScope", function (scope: string) {
    required.push({ scope });
    // Async so Fastify awaits it as a hook; the answer is already in hand.
    // eslint-disable-next-line @typescript-eslint/require-await
    const guard = async function (request: FastifyRequest, _reply: FastifyReply): Promise<void> {
      // A route outside the `service` scope that used this guard has no
      // client to ask about, and is refused as a request without a key is.
      if (!request.client) throw new UnauthorizedError({ messageKey: "client.key_invalid" });
      if (!request.client.scopes.includes(scope)) {
        throw new ForbiddenError({ messageKey: "client.scope_required", params: { scope } });
      }
    };
    // Tagged so the route can be ASKED what it requires, as a permission is.
    return Object.assign(guard, { [SCOPE_TAG]: scope });
  });

  /**
   * Copy each route's required scope onto its OpenAPI operation, so a
   * partner's generated client and the endpoint inventory both name it.
   */
  fastify.addHook("onRoute", function (routeOptions) {
    const scope = scopeRequiredBy(routeOptions);
    if (scope === undefined || routeOptions.schema === undefined) return;
    (routeOptions.schema as Record<string, unknown>)["x-client-scope"] = scope;
  });

  /**
   * Boot guard: a route behind a scope no composed unit declares is a route no
   * client can ever be given leave to call. Refused here, by name.
   */
  fastify.addHook("onReady", function () {
    const declared = new Set(
      (options.composition
        ? options.composition.slot<ClientScope>("clientScopes").entries
        : declaredClientScopes()
      ).map((scope) => scope.key),
    );
    const unknown = [...new Set(required.map((entry) => entry.scope))].filter(
      (scope) => !declared.has(scope),
    );
    if (unknown.length > 0) {
      throw new Error(
        `A service route requires ${unknown.map((scope) => `"${scope}"`).join(", ")}, which no ` +
          "composed unit declares (`clientScopes`). No client could be given it.",
      );
    }
  });
});
