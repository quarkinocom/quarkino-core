import fastifyCors from "@fastify/cors";
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { ForbiddenError } from "../utils/app-error.js";

/**
 * CORS locked to an explicit allowlist (CORS_ORIGIN, comma-separated) — in
 * production this holds the storefront and panel origins, and nothing else is
 * accepted there.
 * Credentials are allowed because auth rides in an HttpOnly cookie; the
 * frontend and this API are subdomains of the same registrable domain
 * (same-site), so the browser sends the SameSite=Lax cookie on these
 * cross-origin-but-same-site requests without needing SameSite=None.
 */
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

declare module "fastify" {
  interface FastifyContextConfig {
    /**
     * This write is a form another site's page posts by design, and it reads
     * no cookie (#157): a bank gateway posting the payer back to
     * `POST /payments/return/{providerKey}`. The guard below stops a borrowed
     * cookie; a route that never reads one has none to lend, and refusing it
     * would refuse the return of a payment the payer has already made.
     */
    crossSiteForm?: boolean;
  }
}

/**
 * Every method a route here answers. `@fastify/cors` sends this list to a
 * preflight, and a method missing from it is one a browser on another origin
 * never sends (#1473). `cors-methods.test.ts` holds it to the registered routes.
 */
const CORS_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

/**
 * What a script on an allowed origin may read beside the response's own safe
 * list: a download's file name, the validator of a conditional read, when to
 * come back, and whether a write was replayed.
 */
const CORS_EXPOSED_HEADERS = ["Content-Disposition", "ETag", "Retry-After", "Idempotent-Replayed"];

declare module "fastify" {
  interface FastifyInstance {
    /**
     * Whether a browser's page at `origin` is one of ours: the allow-list, or
     * the API's own address (M81 T81.5). What a WebSocket handshake is held
     * to, since no preflight ever asks about one.
     */
    browserOriginAllowed(origin: string): boolean;
    /**
     * Let a public route answer CORS for pages that are not the instance's own
     * (#183 D3): a seller's shop embedding the helpdesk's chat widget. See
     * {@link PageCorsPolicy}.
     */
    allowPageOrigins(policy: PageCorsPolicy): void;
  }
}

/**
 * The pages a public route answers CORS for beyond the instance's own (#183
 * D3): the sites a seller named for its chat widget. A module registers one
 * with `fastify.allowPageOrigins` when its routes are mounted.
 *
 * 🔒 What such a page is answered, and what it never is:
 *
 * - **Exactly its origin, never `*`**, and only when `originsFor` names it.
 *   Any other foreign origin gets no CORS header at all, and its preflight is
 *   refused (the catch-all answers 404).
 * - **Never credentials.** No `Access-Control-Allow-Credentials`: a browser
 *   then neither sends the instance's cookie with the request nor lets the page
 *   read an answer that was sent with one. A session is the instance's own
 *   pages' business (`browserOriginAllowed`), never a page's because it is on a
 *   widget's list.
 * - **The instance's own origins keep their answer.** A request from one of
 *   them is answered as every other route answers it, credentials included.
 *
 * `originsFor` never throws for a refusal: an unknown key is an empty list.
 */
export interface PageCorsPolicy {
  /** Whether this policy decides the request to `path` (the URL without its query). */
  matches(path: string): boolean;
  /** The origins that may read the answer to `path`. */
  originsFor(path: string): Promise<readonly string[]>;
}

export default fp(async function corsPlugin(fastify: FastifyInstance) {
  const raw = fastify.config.CORS_ORIGIN.trim();

  // `CORS_ORIGIN=*` means "allow any origin". Because auth rides in a cookie
  // (credentialed requests), a literal `Access-Control-Allow-Origin: *` is
  // rejected by browsers — so we reflect the caller's Origin instead, which is
  // functionally "any domain" done the way credentials require. A development
  // convenience only: a production instance refuses to boot with it
  // (`assertBrowserOriginsNamed`, in the env plugin).
  const reflectAnyOrigin = raw === "*";

  if (reflectAnyOrigin) {
    fastify.log.warn("CORS_ORIGIN=* — reflecting ANY origin. Refused in production.");
  }

  const allowedOrigins = raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  // CORS decides who may READ an answer. It does not stop a write: a form on
  // another site posts `multipart/form-data` without a preflight, and with
  // `COOKIE_SAMESITE=none` the browser sends the cookie with it. Several
  // routes accept multipart bodies (media, imports, claim documents). So a
  // write that arrives with a cookie and names an origin must name one of
  // ours: the allowlist, or the API's own address. A request without an
  // `Origin` is not a browser's cross-site write (a webhook, a server, curl)
  // and one without a cookie has no credential to borrow.
  const ownOrigins = new Set(allowedOrigins);
  try {
    ownOrigins.add(new URL(fastify.config.PUBLIC_APP_URL).origin);
  } catch {
    // An unparsable address is the env schema's to refuse, not this hook's.
  }
  fastify.decorate(
    "browserOriginAllowed",
    (origin: string) => reflectAnyOrigin || ownOrigins.has(origin),
  );
  const pagePolicies: PageCorsPolicy[] = [];
  fastify.decorate("allowPageOrigins", (policy: PageCorsPolicy) => {
    pagePolicies.push(policy);
  });
  fastify.addHook("onRequest", (request, _reply, done) => {
    const origin = request.headers.origin;
    const crossSiteWrite =
      !reflectAnyOrigin &&
      request.routeOptions.config.crossSiteForm !== true &&
      WRITES.has(request.method) &&
      origin !== undefined &&
      request.headers.cookie !== undefined &&
      !ownOrigins.has(origin);
    done(
      crossSiteWrite ? new ForbiddenError({ messageKey: "auth.origin_not_allowed" }) : undefined,
    );
  });

  const instanceAnswer = {
    origin: reflectAnyOrigin ? true : allowedOrigins,
    credentials: true,
    methods: CORS_METHODS,
    exposedHeaders: CORS_EXPOSED_HEADERS,
    // Cache the preflight result for a day to cut down on OPTIONS chatter.
    maxAge: 86400,
  };
  // A page a policy names: that origin, no credentials. One it does not: no CORS.
  const pageAnswer = (origin: string) => ({ ...instanceAnswer, origin, credentials: false });
  const refused = { ...instanceAnswer, origin: false as const, credentials: false };

  await fastify.register(fastifyCors, {
    delegator: (request, callback) => {
      const origin = request.headers.origin;
      // The instance's own pages (named, not reflected) are answered as on every route.
      const policy =
        origin !== undefined && pagePolicies.length > 0 && !ownOrigins.has(origin)
          ? pagePolicies.find((p) => p.matches(request.url.split("?")[0]!))
          : undefined;
      if (!policy || origin === undefined) {
        callback(null, instanceAnswer);
        return;
      }
      policy.originsFor(request.url.split("?")[0]!).then(
        (origins) => callback(null, origins.includes(origin) ? pageAnswer(origin) : refused),
        () => callback(null, refused),
      );
    },
  });
});
