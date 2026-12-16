import fp from "fastify-plugin";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  CLIENT_ID_HEADER,
  CLIENT_VERSION_HEADER,
  upgradeRequiredFor,
} from "../services/clients/client-versions.js";
import { UpgradeRequiredError } from "../utils/app-error.js";

/**
 * Refuse a client that says it is older than the instance still serves (M80
 * T80.12), with 426 `client.upgrade_required` and where to get the newer one.
 *
 * Three routes answer whatever the version: a client that is told to update
 * must still be able to read the configuration that says so, and a probe has
 * no version to be too old.
 */
export const CLIENT_VERSION_EXEMPT_ROUTES: readonly string[] = [
  "/config/",
  "/health",
  "/health/ready",
];

const EXEMPT = new Set(CLIENT_VERSION_EXEMPT_ROUTES.map((url) => url.replace(/\/$/, "")));

function isExempt(request: FastifyRequest): boolean {
  // The registered pattern, not the URL as typed: `/config` and `/config/` are
  // one route, and a query string is not part of either.
  const url = request.routeOptions.url ?? request.url.split("?")[0] ?? "";
  return EXEMPT.has(url.replace(/\/$/, ""));
}

export default fp(function clientVersionPlugin(fastify: FastifyInstance) {
  fastify.addHook("onRequest", async (request) => {
    const clientId = request.headers[CLIENT_ID_HEADER];
    const clientVersion = request.headers[CLIENT_VERSION_HEADER];
    // The common case, and it reads nothing: a browser sends neither header.
    if (clientId === undefined || clientVersion === undefined) return;
    if (request.method === "OPTIONS" || isExempt(request)) return;

    const required = await upgradeRequiredFor({ clientId, clientVersion });
    if (required) {
      throw new UpgradeRequiredError(required, {
        messageKey: "client.upgrade_required",
        params: { minimumVersion: required.minimumVersion },
      });
    }
  });
});
