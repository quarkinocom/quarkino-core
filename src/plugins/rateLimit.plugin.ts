import fastifyRateLimit from "@fastify/rate-limit";
import { isInnerRead } from "../lib/inner-read.js";
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import type { FastifyRequest } from "fastify";
import { createBoundedRedisConnection } from "../lib/queue/connection.js";
import {
  RATE_LIMIT_TIERS,
  authClassOf,
  effectiveLimit,
  tierFor,
  type EffectiveLimit,
  type RateLimitKey,
  type RateLimitTierName,
} from "../config/rate-limit-tiers.js";
import { RateLimitedError, ServiceUnavailableError } from "../utils/app-error.js";
import { rateLimitAddress } from "../services/security/rate-limit-address.js";
import { serviceAwareKey, serviceAwareMax } from "../services/clients/service-reader.js";

/**
 * Which headers a 429 carries (#683 AC1/AC3).
 *
 * `retry-after` stays: it is the actionable half, every HTTP client understands
 * it, and its absence on the abuse gate's refusal would itself be the tell.
 *
 * The `x-ratelimit-*` family is dropped from the 429 specifically.
 * `x-ratelimit-limit` is a per-ROUTE number, and the abuse gate runs before
 * routing — so it could never match on a route with a bespoke limit, and the
 * number would be an oracle one field over from the one being closed. Pacing
 * information is not lost: it stays on the SUCCESSFUL responses
 * (`addHeadersOnExceeding`), where a well-behaved client can actually act on it
 * BEFORE it runs out, which is the only moment the numbers are any use.
 */
const ADD_HEADERS = {
  "x-ratelimit-limit": false,
  "x-ratelimit-remaining": false,
  "x-ratelimit-reset": false,
  "retry-after": true,
} as const;

/** The same family, on the responses that are still under the limit. */
const ADD_HEADERS_ON_EXCEEDING = {
  "x-ratelimit-limit": true,
  "x-ratelimit-remaining": true,
  "x-ratelimit-reset": true,
} as const;

/**
 * The options both registrations share.
 *
 * 🔒 `errorResponseBuilder` returns a `RateLimitedError` rather than a literal
 * body. The plugin THROWS whatever this returns (`@fastify/rate-limit`
 * `index.js`), so returning a plain object would miss the error handler's
 * `AppError` branch entirely — which is precisely the defect #683 fixes. Before
 * it, the plugin's own error carried a `statusCode` and no code of its own, fell
 * through to the handler's `statusCode < 500` catch-all, and came back labelled
 * `BAD_REQUEST` — while the abuse gate answered `RATE_LIMITED`. One field, one
 * request, and a blocked address knew it was blocked rather than merely fast.
 *
 * Both paths now construct the same error, so there is no second shape to drift.
 */
const sharedOptions = {
  timeWindow: "1 minute",
  addHeaders: ADD_HEADERS,
  addHeadersOnExceeding: ADD_HEADERS_ON_EXCEEDING,
  errorResponseBuilder: () => new RateLimitedError(),
  // A count beside a list reads that list again (#222): the operator made one
  // request, and it is counted once.
  allowList: () => isInnerRead(),
} as const;

/**
 * App-wide default limit. Stricter limits (e.g. the OTP endpoints) are set
 * per-route via the `config.rateLimit` option — this is only a general
 * ceiling.
 *
 * In production the API runs as multiple instances behind the reverse proxy,
 * where an in-memory counter would let each instance grant the full limit
 * independently. So when Redis is configured we back the limiter with it,
 * giving one shared limit across every instance. Tests keep the in-memory
 * store to avoid a Redis dependency.
 */
export default fp(async function rateLimitPlugin(fastify: FastifyInstance) {
  // A service key that was sent and refused is answered here, after the route's
  // limiter has counted the request by address (#286): a caller sending junk
  // keys is limited as any anonymous caller is, and never reaches the handler.
  fastify.addHook("preValidation", function (request): Promise<void> {
    return request.serviceKeyRefusal
      ? Promise.reject(request.serviceKeyRefusal)
      : Promise.resolve();
  });

  // The ceiling is deployment config, not a hardcoded constant (M30 T30.5): a
  // benchmark raises it explicitly, and whatever a deployment runs with is
  // visible in its config rather than hidden behind a mode flag.
  const max = fastify.config.RATE_LIMIT_MAX;
  const useRedis = fastify.config.NODE_ENV !== "test" && Boolean(process.env.REDIS_URL);

  /**
   * Put every route in a tier (#26, M49 T49.8).
   *
   * ⚠️ Registered BEFORE `@fastify/rate-limit` itself, and that ordering is
   * load-bearing. `onRoute` hooks fire in registration order, and the library
   * adds its own to read `config.rateLimit` — so a hook added after it writes
   * the tier too late to be seen, and every route silently keeps the global
   * default. The symptom is not an error: the limiter works, at the wrong
   * number, keyed the wrong way. `test/integration/rate-limit-tiers.test.ts`
   * caught it, on the metered tier refusing at the ceiling instead of at 30.
   *
   * It is also before the routes themselves — `app.ts` registers this plugin at
   * boot and `registerRoutes` last — so the hook sees all of them.
   * Derived rather than declared: 623 endpoints each needing a decision would
   * have been 623 chances to be wrong, and the one thing a route's shape cannot
   * tell you — that it spends money — is the one thing `METERED_ENDPOINTS`
   * declares by hand.
   *
   * What this changes for most routes is the **key**, not the number. Before
   * this, every endpoint in the system counted against the caller's address
   * alone, so an office behind one NAT shared a bucket and one account could
   * hide inside a busy address.
   */
  fastify.addHook("onRoute", function (routeOptions) {
    // The library adds its limiter to the array a route names. Routes that share
    // one (a guard of two steps, kept in a const) would each run the limiters of
    // all the others, so every route gets a list of its own.
    if (Array.isArray(routeOptions.onRequest)) routeOptions.onRequest = [...routeOptions.onRequest];

    const schema = routeOptions.schema as Record<string, unknown> | undefined;
    // A route may register several methods at once; each is its own endpoint in
    // the spec, and they can land in different tiers — GET and POST on one url
    // are a read and a write.
    const methods = [routeOptions.method].flat();
    const path = specPath(routeOptions.url);
    // Whether this route may write the operation extensions below.
    //
    // ⚠️ Never from a HEAD-only route. `exposeHeadRoutes` adds a HEAD sibling
    // for every GET and hands it the SAME schema object, so writing from it
    // overwrites the GET operation's value — which is how five metered
    // endpoints came back from the generator wearing `authenticated-read`. HEAD
    // is not an operation in the document; it has nothing to say about it.
    //
    // And only when the route already HAS a schema: creating one here would put
    // routes into the OpenAPI document that are deliberately not in it, and
    // silently grow the generated inventory.
    const describesAnOperation =
      schema !== undefined && !(methods.length === 1 && methods[0]?.toUpperCase() === "HEAD");
    const secured = Array.isArray(schema?.security) && schema.security.length > 0;
    const auth = authClassOf(secured, path);

    // One tier for the route, so the limit written back is unambiguous. Where a
    // multi-method route straddles two, take the stricter — a route that both
    // reads and writes is a route that writes.
    let chosen: RateLimitTierName | undefined;
    for (const method of methods) {
      const { tier } = tierFor(`${method.toUpperCase()} ${path}`, auth, method);
      if (!chosen || isStricterTier(tier, chosen)) chosen = tier;
    }
    if (!chosen) return;

    const tier = RATE_LIMIT_TIERS[chosen];

    // A service client's route (M81 T81.13) is counted against the client, at
    // the client's own number where an operator set one. Both are read off
    // `request.client`, which the `/service` context's hook has filled in by
    // the time this route-level hook runs, and so both are functions: this is
    // the one tier whose limit is a property of the caller.
    if (tier.keyBy === "client") {
      routeOptions.config = {
        ...(routeOptions.config as Record<string, unknown> | undefined),
        rateLimit: {
          max: (request: FastifyRequest) => request.client?.ratePerMinute ?? tier.max,
          timeWindow: tier.timeWindow,
          keyGenerator: keyGeneratorFor(tier.keyBy),
        },
      };
      if (describesAnOperation) schema["x-rate-limit-tier"] = chosen;
      return;
    }

    // A route running its own limiter keeps it, untouched. It is still stamped
    // with the tier it would otherwise be in, so it appears in the report as
    // itself rather than disappearing from a report whose whole claim is that
    // it lists every endpoint.
    // The probes are exempt (F-326): a limiter whose store is down fails closed,
    // and the readiness probe is what has to be able to say so. Stamped as
    // exempt, and not as route-managed: that list is a pinned set of routes
    // that run a limiter of their own.
    if ((routeOptions.config as { rateLimit?: unknown } | undefined)?.rateLimit === false) {
      if (describesAnOperation) {
        schema["x-rate-limit-tier"] = chosen;
        schema["x-rate-limit-exempt"] = true;
      }
      return;
    }

    if (routeManagesOwnLimit(routeOptions.config)) {
      if (describesAnOperation) {
        schema["x-rate-limit-tier"] = chosen;
        schema["x-rate-limit-route-managed"] = true;
      }
      return;
    }

    // Read BEFORE the write below, which replaces `config.rateLimit` with the
    // effective limit. Reading it afterwards reports every one of the 623
    // routes as carrying a bespoke number — its own, just written — which is
    // what the first version of this did and what the generated report showed.
    const bespoke = bespokeOf(routeOptions.config);
    const limit = effectiveLimit(tier, bespoke, max);

    // A storefront's server reading for its visitors (#286): an anonymous read
    // with no limit of its own is counted against a service client that proves
    // itself in `X-Service-Key`, at its higher number, and against the address
    // otherwise, a refused key included (it is answered after it was counted).
    // Nothing else: not a write, not a route with a number of its own (a code
    // sent by SMS, a sign-in), not a signed-in route, and not a link a browser
    // follows (`NOT_SERVICE_READ`): a shop's server never reads those for its
    // visitors, so a client's larger number has no business on them.
    const serviceReadable =
      chosen === "public-unauthenticated" &&
      !bespoke &&
      methods.every((method) => ["GET", "HEAD"].includes(method.toUpperCase())) &&
      !NOT_SERVICE_READ.some((pattern) => pattern.test(path));
    if (serviceReadable) {
      routeOptions.config = {
        ...(routeOptions.config as Record<string, unknown> | undefined),
        rateLimit: {
          ...limit,
          max: serviceAwareMax(limit.max),
          keyGenerator: serviceAwareKey,
        },
      };
      if (describesAnOperation) {
        schema["x-rate-limit-tier"] = chosen;
        schema["x-rate-limit-service-read"] = true;
      }
      return;
    }

    routeOptions.config = {
      ...(routeOptions.config as Record<string, unknown> | undefined),
      rateLimit: {
        ...limit,
        keyGenerator: keyGeneratorFor(tier.keyBy),
        // Liveness is not a door: it must not turn "Redis is away" into a restart
        // loop. Every other limited route fails closed (F-326).
        ...(routeOptions.url === "/health" ? { skipOnError: true } : {}),
      },
    };

    // Copied onto the operation exactly as `x-permission` is (#538), so the
    // report and the structural gate are pure derivations of the spec rather
    // than a second source that can disagree with the limiter.
    if (describesAnOperation) {
      schema["x-rate-limit-tier"] = chosen;
      // The route's OWN number, where it sets one, and not the effective limit.
      // The effective limit depends on `RATE_LIMIT_MAX`, which is a different
      // value on a developer's machine, in CI and in production — putting it in
      // the document would make the committed spec depend on whose `.env` ran
      // the generator, which is the same trap the placeholder `servers` block
      // exists to avoid. What is committed is environment-independent; the
      // report renders the ceiling as a name rather than a number.
      if (bespoke) schema["x-rate-limit-bespoke"] = { ...bespoke };
    }
  });

  if (useRedis) {
    // Bounded, and failing CLOSED (F-326): a Redis that is away would otherwise
    // hold every request at the limiter. A store that does not answer in the bound
    // is a 503, never "no limit": sign-in and the codes sent by SMS stay limited.
    // The probes are exempt, so the outage can still be reported.
    const redis = createBoundedRedisConnection();
    redis.on("error", () => {});
    // The store calls its scripts with a callback: a failure of any of them (a
    // timeout included) is handed on as the 503 the envelope knows.
    const define = redis.defineCommand.bind(redis);
    redis.defineCommand = (name, definition) => {
      define(name, definition);
      const command = (
        redis as unknown as Record<string, (this: unknown, ...args: unknown[]) => unknown>
      )[name]!;
      (redis as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
        const last = args.length - 1;
        const done = args[last];
        if (typeof done === "function") {
          args[last] = (error: Error | null, result: unknown) =>
            (done as (e: Error | null, r: unknown) => void)(
              error
                ? new ServiceUnavailableError({ messageKey: "common.temporarily_unavailable" })
                : null,
              result,
            );
        }
        return command.apply(redis, args);
      };
    };
    fastify.addHook("onClose", async () => {
      await redis.quit().catch(() => undefined);
    });
    await fastify.register(fastifyRateLimit, { ...sharedOptions, max, redis });
  } else {
    await fastify.register(fastifyRateLimit, { ...sharedOptions, max });
  }
});

/**
 * The account a request is made by, from a VERIFIED token, or `undefined`.
 *
 * 🔒 #26 AC10 is the whole reason this verifies rather than decodes. The key is
 * what a caller's quota is counted against, so a key taken from an unverified
 * claim would let anyone spend anyone else's bucket by naming them — a denial
 * of service against a chosen account, costing one forged header. Nothing here
 * reads a user id from a header, a query parameter or an unsigned cookie.
 *
 * This runs at `onRequest`, before `authPlugin`'s hooks, so `request.user` is
 * not populated yet and the token has to be read directly. The token is not
 * re-checked against the database — that is `authenticate`'s job a moment
 * later, and a deactivated account being counted under its own key for one
 * refused request is not a problem worth a query on every request in the system.
 *
 * A 2FA challenge token (`purpose`) is not a session and never becomes a key:
 * the challenge endpoints are reached by someone who has not finished signing
 * in, and they belong in the public bucket with everyone else.
 */
function verifiedActorId(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  const bearer = header?.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : undefined;
  const cookie = /(?:^|;\s*)access_token=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];
  const token = bearer ?? cookie;
  if (!token) return undefined;
  try {
    const payload = request.server.jwt.verify<{ userId?: string; purpose?: string }>(token);
    return payload.purpose ? undefined : payload.userId;
  } catch {
    // Not a valid token, so not an identity. An invalid token is not an error
    // here — it is simply an unidentified caller, and the address is the key.
    return undefined;
  }
}

/**
 * The counter a tier's requests are counted against.
 *
 * Exported so the fallback can be asserted rather than reasoned about: an
 * `actor` tier falls back to the address whenever nobody has identified
 * themselves, which is what keeps #26 AC4 true for the four PUBLIC endpoints
 * that are also metered (`POST /checkout/`, `POST /auth/otp/request` and their
 * neighbours). A tier's declared `keyBy` alone does not tell you that.
 *
 * The address is the one a limit counts by (`rateLimitAddress`, #310): an IPv6
 * client's /64, not one of the billions of addresses it may pick in it.
 */
export function keyGeneratorFor(keyBy: RateLimitKey): (request: FastifyRequest) => string {
  if (keyBy === "ip") return (request) => `ip:${rateLimitAddress(request.ip)}`;
  // The client the key proved. The address is the fallback for a request the
  // context's hook did not fill in, which on a `/service` route is none: it is
  // refused before the limiter runs.
  if (keyBy === "client") {
    return (request) =>
      request.client ? `client:${request.client.id}` : `ip:${rateLimitAddress(request.ip)}`;
  }
  // Prefixed, so an actor id can never collide with an address — and so a key
  // in a Redis dump says which kind it is without being decoded.
  return (request) => {
    const actor = verifiedActorId(request);
    return actor ? `actor:${actor}` : `ip:${rateLimitAddress(request.ip)}`;
  };
}

/**
 * Is `a` stricter than `b`, as tiers rather than as numbers?
 *
 * Used only where one route registers several methods. Compared by rate, with
 * `metered` winning outright — it is the tier that exists to be strictest, and
 * it stays so even if the ceiling is turned down far enough to make the
 * arithmetic say otherwise.
 */
function isStricterTier(a: RateLimitTierName, b: RateLimitTierName): boolean {
  if (a === b) return false;
  if (a === "metered") return true;
  if (b === "metered") return false;
  // A path is a service client's or it is not: the tier never straddles.
  if (a === "service" || b === "service") return false;
  // Among the rest only the write/read split carries meaning today; they are
  // deliberately equal in number, so this cannot be decided arithmetically.
  return a === "authenticated-write" && b === "authenticated-read";
}

/** Fastify's `/admin/users/:id` → the spec's `/admin/users/{id}`. */
/**
 * The anonymous reads a service client's `X-Service-Key` never counts (#286),
 * by spec path: the links a browser follows, not a page a shop's server
 * renders. A gateway's return and redirect, an emailed or signed token, a
 * draft's preview, a sign-in's link, a guest's own helpdesk ticket (read with
 * the guest's credential, from the guest's browser), and the probes. These stay keyed by the
 * address at the anonymous number whatever the header says.
 */
const NOT_SERVICE_READ: readonly RegExp[] = [
  /^\/auth\//,
  /^\/payments\/(return|redirect)\//,
  /^\/checkout\/return\//,
  /^\/newsletter\//,
  /^\/helpdesk\/guest\//,
  // One visitor's basket, read with that visitor's token or session.
  /^\/cart\/suggestions$/,
  /^\/media\/private\//,
  /\{token\}/,
  /\/preview$/,
  /^\/(health|metrics)$/,
];

function specPath(url: string): string {
  return url.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

/** The bespoke `{max, timeWindow}` a route sets on itself, if any. */
function bespokeOf(config: unknown): EffectiveLimit | undefined {
  const declared = (config as { rateLimit?: unknown } | undefined)?.rateLimit;
  if (typeof declared !== "object" || declared === null) return undefined;
  const { max, timeWindow } = declared as { max?: unknown; timeWindow?: unknown };
  if (typeof max !== "number" || typeof timeWindow !== "string") return undefined;
  return { max, timeWindow };
}

/**
 * Does the route run its own limiter rather than merely name a number?
 *
 * A route that computes `max` from a setting, or supplies its own
 * `keyGenerator`, has thought about this harder than a tier can. Replacing its
 * config with the tier's would take away both — and take them away silently,
 * because there is nothing to compare and no test that would notice.
 *
 * `POST /content/{typeKey}/{slug}/react` is the one that exists: its `max` is a
 * function reading a settings row (M44 T44.2b AC5, configurable by an operator)
 * and it keys by account. Tiering wrote over both, and it was found by the
 * report counting 30 bespoke routes where the codebase has 31 — not by a test,
 * which is why the count is now asserted.
 */
function routeManagesOwnLimit(config: unknown): boolean {
  const declared = (config as { rateLimit?: unknown } | undefined)?.rateLimit;
  if (typeof declared !== "object" || declared === null) return false;
  const { max, keyGenerator } = declared as { max?: unknown; keyGenerator?: unknown };
  return typeof max === "function" || typeof keyGenerator === "function";
}
