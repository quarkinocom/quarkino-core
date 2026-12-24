import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from "fastify";
import { currentOrganizationId } from "../lib/request-context.js";
import { scopeRequiredBy } from "./client-auth.plugin.js";
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  IDEMPOTENT_REPLAYED_HEADER,
  answerFor,
  claimKey,
  completeKey,
  fingerprintOf,
  guestOwnerOf,
  releaseKey,
  type IdempotencyOwner,
  type StoredAnswer,
} from "../services/idempotency/idempotency-store.js";
import { BadRequestError, ConflictError, ValidationError } from "../utils/app-error.js";

/**
 * `Idempotency-Key` on a write that must not happen twice (M80 T80.8).
 *
 * A route opts in with `config: { idempotency: { required } }`. A request
 * carrying the header is then answered once: its repeat gets the status and
 * body of the first attempt, with `Idempotent-Replayed: true`, and the handler
 * does not run again. The same key on a different request is 422
 * `idempotency.key_reused`; a repeat that arrives while the first attempt runs
 * waits a moment for it and is otherwise 409 `idempotency.in_progress`.
 *
 * A 5xx is not kept: the key is given back and the client may retry. Every
 * other answer is, a refusal included. A 409 for insufficient funds is the
 * answer to that attempt, and trying again after a top-up is a new attempt
 * with a new key.
 *
 * The store is keyed by the person, or by the service client on a `service`
 * route (M81 T81.13), so only an authenticated route can opt in. One that does not is refused when it is registered, not when it is
 * first called.
 */

/** What a route says about itself to opt in. */
export interface IdempotencyRouteConfig {
  /** The header must be sent: a request without it is 400 `idempotency.key_required`. */
  readonly required: boolean;
  /** The answer is stored secret-boxed, for a body that must not be readable at rest. */
  readonly sensitive?: boolean;
  /**
   * What names a guest on a route that serves one (`authenticateOptional`):
   * an opaque credential the request carries, such as the guest cart's token.
   * Only its hash is kept. A guest who carries none is served unclaimed: there
   * is nobody to answer a repeat to, and nothing they could repeat was theirs.
   * Without it, a route that is not authenticated cannot opt in.
   */
  readonly guestOwner?: (request: FastifyRequest) => string | null;
}

declare module "fastify" {
  interface FastifyContextConfig {
    idempotency?: IdempotencyRouteConfig;
  }
  interface FastifyRequest {
    /** The key this request claimed and must finish. Unset on every request that claimed none. */
    idempotencyClaim?: { readonly recordId: string; readonly sensitive: boolean };
  }
}

/** How long a repeat waits for a first attempt that is still running. */
export const IDEMPOTENCY_WAIT_MS = 2_000;
const POLL_EVERY_MS = 50;

const HEADER_DESCRIPTION =
  "A key the client chooses for this attempt, 16 to 128 characters (a UUID is the documented " +
  "choice). A repeat with the same key is answered with the first attempt's status and body " +
  "and `Idempotent-Replayed: true`, and the write happens once.";

function hooksOf(value: RouteOptions["onRequest"]): readonly unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function replay(reply: FastifyReply, answer: StoredAnswer) {
  void reply
    .header(IDEMPOTENT_REPLAYED_HEADER, "true")
    // A stored answer is one person's, whatever the route's own caching says
    // of a first answer: the handler that would have said so does not run.
    .header("cache-control", "private, no-store")
    .code(answer.statusCode);
  if (answer.body === null) return reply.send();
  // The body is the first answer's own bytes: sent as they are, not serialised again.
  return reply.type("application/json; charset=utf-8").send(answer.body);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Whose record a request's key is. A service client's request has no
 * `request.user` (M81 T81.13): the record is the client's, and its key never
 * meets a person's. A guest is the route's to name, and a guest it cannot name
 * has no record: `null`, and the request runs as one without a key.
 */
function ownerOf(request: FastifyRequest, config: IdempotencyRouteConfig): IdempotencyOwner | null {
  if (request.client) return { clientId: request.client.id };
  if (!config.guestOwner) return { userId: request.user.userId };
  // 🔴 On a route that serves guests, `request.user` may hold a token that is
  // no session (a two-factor challenge, an ended session) while the guard has
  // cleared `authUserId`: that request is a guest, and its record is a guest's.
  if (request.authUserId) return { userId: request.authUserId };
  const guest = config.guestOwner(request);
  return guest ? guestOwnerOf(guest) : null;
}

export default fp(function idempotencyPlugin(fastify: FastifyInstance) {
  async function preHandler(request: FastifyRequest, reply: FastifyReply) {
    const config = request.routeOptions.config.idempotency;
    if (!config) return;

    const key = request.headers[IDEMPOTENCY_KEY_HEADER];
    if (key === undefined) {
      if (config.required) throw new BadRequestError({ messageKey: "idempotency.key_required" });
      return;
    }
    if (
      typeof key !== "string" ||
      key.length < IDEMPOTENCY_KEY_MIN_LENGTH ||
      key.length > IDEMPOTENCY_KEY_MAX_LENGTH
    ) {
      throw new BadRequestError({ messageKey: "idempotency.key_invalid" });
    }

    const owner = ownerOf(request, config);
    if (!owner) return;
    const requestHash = fingerprintOf({
      method: request.method,
      route: request.routeOptions.url ?? request.url,
      params: request.params,
      body: request.body,
      // An operator's organisation, else the storefront a customer's request
      // named: one person's key on two storefronts is two attempts.
      organizationId: currentOrganizationId() ?? request.storefront?.organizationId ?? null,
    });
    const sensitive = config.sensitive === true;

    const deadline = Date.now() + IDEMPOTENCY_WAIT_MS;
    for (;;) {
      const claim = await claimKey({ owner, key, requestHash, sensitive });
      if (claim.outcome === "claimed") {
        request.idempotencyClaim = { recordId: claim.recordId, sensitive };
        return;
      }
      if (claim.outcome === "reused") {
        throw new ValidationError(
          { [IDEMPOTENCY_KEY_HEADER]: "idempotency.key_reused" },
          { messageKey: "idempotency.key_reused" },
        );
      }
      if (claim.outcome === "answered") return replay(reply, claim.answer);

      // Running. The first attempt is usually milliseconds from its answer, and
      // a client that repeated because it timed out is better served that answer
      // than a 409 it must repeat again.
      for (;;) {
        if (Date.now() >= deadline) {
          throw new ConflictError({ messageKey: "idempotency.in_progress" });
        }
        await sleep(POLL_EVERY_MS);
        const answer = await answerFor(owner, key);
        if (answer === "gone") break; // it ended in a 5xx: claim the key ourselves
        if (answer) return replay(reply, answer);
      }
    }
  }

  async function onSend(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
    const claim = request.idempotencyClaim;
    if (!claim) return payload;
    request.idempotencyClaim = undefined;

    try {
      const replayable = payload === null || payload === undefined || typeof payload === "string";
      if (reply.statusCode >= 500 || !replayable) {
        // Not an answer to keep: a failure the client may retry, or a body
        // (a stream) that cannot be sent a second time.
        await releaseKey(claim.recordId);
      } else {
        await completeKey({
          recordId: claim.recordId,
          statusCode: reply.statusCode,
          body: typeof payload === "string" ? payload : null,
          sensitive: claim.sensitive,
        });
      }
    } catch (error) {
      // The write happened and its answer is on its way. Failing the response
      // here would tell the client the opposite; the row is left to go stale.
      request.log.error({ err: error }, "idempotency: could not store the answer");
    }
    return payload;
  }

  fastify.addHook("onRoute", (routeOptions) => {
    const config = routeOptions.config?.idempotency;
    if (!config) return;

    const guards = hooksOf(routeOptions.onRequest);
    // A `service` route is authenticated by its context and names its scope
    // itself (M81 T81.13): `requireScope` refuses a request with no client, so
    // a route behind one always has an owner to key the record by.
    const authenticated =
      guards.includes(fastify.authenticate) ||
      guards.includes(fastify.authenticateAdmin) ||
      scopeRequiredBy(routeOptions) !== undefined;
    // A route that serves guests too opts in only by naming the guest.
    const namesItsGuest =
      guards.includes(fastify.authenticateOptional) && typeof config.guestOwner === "function";
    if (!authenticated && !namesItsGuest) {
      throw new Error(
        `idempotency: ${String(routeOptions.method)} ${routeOptions.url} opts in to ` +
          "Idempotency-Key and is not authenticated. The store is keyed by the person, the " +
          "service client or a guest the route names, so a route needs `fastify.authenticate` " +
          "or `fastify.requireScope` in its onRequest, or `fastify.authenticateOptional` with " +
          "`idempotency.guestOwner`.",
      );
    }

    routeOptions.preHandler = [...hooksOf(routeOptions.preHandler), preHandler] as never;
    routeOptions.onSend = [...hooksOf(routeOptions.onSend as never), onSend] as never;

    // Said in the route's own schema, so the OpenAPI document carries the
    // header on exactly the operations that honour it. Described and not
    // constrained: the plugin refuses a bad key with its own error key.
    const schema = routeOptions.schema ?? {};
    const headers = (schema.headers ?? { type: "object", properties: {} }) as {
      properties?: Record<string, unknown>;
    };
    routeOptions.schema = {
      ...schema,
      headers: {
        ...headers,
        properties: {
          ...headers.properties,
          "Idempotency-Key": {
            type: "string",
            description: config.required
              ? `${HEADER_DESCRIPTION} Required on this operation.`
              : HEADER_DESCRIPTION,
          },
        },
      },
    };
  });
});
