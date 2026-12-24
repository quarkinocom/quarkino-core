import listCountsPlugin from "./plugins/list-counts.plugin.js";
import { collectViewListSchemas } from "./services/admin/saved-view-lists.js";
import {
  beginRequestContext,
  currentVisitReads,
  endRequestContext,
  setRequestComposition,
} from "./lib/request-context.js";
import { prisma } from "./database/prisma.js";
import { checkSchemaAtBoot } from "./data/schema-state.js";
import { installProcessComposition } from "./modules/composed.js";
import { composeSelection } from "./modules/locales-unit.js";
import { warnDeprecatedUses } from "./modules/extension-points.js";
import { sharedSchemasOf } from "./models/shared.schemas.js";
import { LOCALES_DIR_VARIABLE } from "./i18n/locales-directory.js";
import { catalogueParity, describeParityGaps } from "./i18n/catalogue.js";
import type { MessageCatalogue } from "./i18n/catalogue.js";
import type { LocaleMeta } from "./i18n/locales.js";
import type { DomainEvent } from "./services/events/define.js";
import { flushVisitReads } from "./services/security/support-visit-recording.js";
import { buildImpersonationDenylist } from "./plugins/impersonation-denylist.js";
import { parseTrustProxy } from "./config/trust-proxy.js";
import {
  assertAbuseActionsDeclared,
  buildAbuseFailureCounter,
  buildAbuseGate,
} from "./plugins/abuse-gate.js";
import Fastify from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import envPlugin from "./plugins/env.plugin.js";
import corsPlugin from "./plugins/cors.plugin.js";
import authPlugin from "./plugins/auth.plugin.js";
import clientAuthPlugin from "./plugins/client-auth.plugin.js";
import realtimePlugin from "./plugins/realtime.plugin.js";
import { HEADERS_TIMEOUT_MS, KEEP_ALIVE_TIMEOUT_MS } from "./lib/server-timeouts.js";
import { sweepIdleConnectionsWhileClosing } from "./lib/shutdown.js";
import localePlugin from "./plugins/locale.plugin.js";
import clientVersionPlugin from "./plugins/client-version.plugin.js";
import idempotencyPlugin from "./plugins/idempotency.plugin.js";
import rateLimitPlugin from "./plugins/rateLimit.plugin.js";
import multipartPlugin from "./plugins/multipart.plugin.js";
import securityPlugin from "./plugins/security.plugin.js";
import validationPlugin from "./plugins/validation.plugin.js";
import swaggerPlugin from "./plugins/swagger.plugin.js";
import metricsPlugin from "./plugins/metrics.plugin.js";
import responseShapeProbePlugin from "./plugins/responseShapeProbe.plugin.js";
import storefrontPlugin from "./plugins/storefront.plugin.js";
import errorHandlerPlugin, { frameworkErrorResponse } from "./plugins/errorHandler.plugin.js";
import { errorKeysOf, installPublishedErrorKeys } from "./i18n/error-keys.js";
import { MAX_PATH_PARAM_LENGTH } from "./models/common.schemas.js";
import { buildNarrowedSerializer } from "./lib/schema/serializer-externals.js";
import registerRoutes from "./routes/index.js";
import { LOG_REDACT_CENSOR, LOG_REDACT_PATHS, requestLogSerializer } from "./config/log-redact.js";
import { WS_MAX_FRAME_BYTES } from "./services/realtime/ws.js";
import { startStorageRuntime } from "./services/storage/storage-runtime.service.js";
import { startMessageOverrides } from "./services/i18n/message-override-runtime.js";
import { composeLifecycles, rootSegment, rootSegmentsOf } from "./modules/compose.js";
import {
  logModuleSelection,
  resolveModuleSelection,
  selectModules,
  type ModuleChoice,
  type ModuleSelection,
} from "./modules/selection.js";

export interface BuildAppOptions {
  /**
   * Which modules this app runs (M70 T70.3). Absent: whatever
   * `QUARKINO_MODULES` says, which is every module when it is unset — and it is
   * always unset inside the test suite. The generators pass `"all"` (T70.4).
   */
  modules?: ModuleChoice;
  /**
   * Run each enabled module's `verify` at `onReady` (M72 T72.3): the stored
   * data names only what this composition holds, or `ready()` fails and the
   * app never serves. The server's entry asks for it. A test app does not,
   * since one file's leftover rows are not the next file's boot.
   */
  verifyStoredData?: boolean;
  /**
   * The operator's locales directory (M72 T72.6). Absent: whatever
   * `QUARKINO_LOCALES_DIR` says, which is none when it is unset. An entry the
   * directory cannot load refuses the boot, naming it.
   */
  localesDir?: string;
  /**
   * Refuse a database behind this build before anything reads it (M74 T74.8),
   * and run on one ahead of it in rollback mode. The server's entry asks for
   * it; a test app does not, unless it is the check under test.
   */
  checkSchema?: boolean;
  /**
   * Load where new objects go from the database at `onReady`, and keep it
   * current (#158). Default true. The generators that build an app only to
   * read its routes pass false: they run where no database exists yet.
   */
  storageRuntime?: boolean;
  /**
   * Load the instance's message overrides at `onReady`, and keep them current
   * (#20 D14, ADR D-012 E). Default: what `storageRuntime` is, since the same
   * generators build an app where no database exists yet.
   */
  messageOverrides?: boolean;
  /** Where this build's migrations are, for `checkSchema`. Default: `prisma/migrations`. */
  migrations?: string;
}

export async function buildApp(options: BuildAppOptions = {}) {
  // Resolved first, so a selection that cannot boot refuses before anything
  // is built, with the fix in the message.
  const selection =
    options.modules === undefined
      ? resolveModuleSelection(process.env.QUARKINO_MODULES)
      : selectModules(options.modules);

  const app = Fastify({
    // The router refuses a longer path segment before validation runs, so this
    // is the ceiling over every `maxLength` a path parameter declares (#876).
    // Its default of 100 was silently one, and twenty-six declared bounds sat
    // above it — a documented limit the caller could never reach.
    routerOptions: { maxParamLength: MAX_PATH_PARAM_LENGTH },
    // Each route's serializer is given only the shared schemas it can reach,
    // instead of the whole bucket (#1133 follow-up). The reason, and what it
    // cost before, is in `serializer-externals.ts`.
    schemaController: { compilersFactory: { buildSerializer: buildNarrowedSerializer } },
    // Errors raised BEFORE routing never reach `setErrorHandler`; without this
    // they answer with Fastify's own body instead of the contract envelope.
    frameworkErrors: frameworkErrorResponse,
    // Longer than a proxy keeps an idle connection to us; Fastify's own is 72
    // seconds, and Traefik's is 90 (`server-timeouts.ts`, #192).
    keepAliveTimeout: KEEP_ALIVE_TIMEOUT_MS,
    // Behind the staging/prod reverse proxy, trust X-Forwarded-* so
    // `request.ip` is the real client. Read from process.env (not app.config)
    // because it must be set at construction, before the env plugin registers;
    // the entrypoints (server.ts / worker.ts) load .env first.
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    logger: {
      level: process.env.LOG_LEVEL ?? "info",
      // Never leak session cookies or auth tokens if a request/response is
      // ever logged.
      redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACT_CENSOR },
      // A path cannot reach inside a URL, and a ticket travels in one (T81.5).
      serializers: { req: requestLogSerializer },
      transport:
        process.env.NODE_ENV !== "production"
          ? {
              target: "pino-pretty",
              options: { translateTime: "HH:MM:ss", ignore: "pid,hostname" },
            }
          : undefined,
    },
  });
  // Node's, with no option of Fastify's.
  app.server.headersTimeout = HEADERS_TIMEOUT_MS;
  // M81 T81.4: before every plugin, so that its `onClose` runs after theirs.
  sweepIdleConnectionsWhileClosing(app);
  logModuleSelection(app.log, selection);
  if (options.checkSchema) await checkSchemaAtBoot(prisma, app.log, options.migrations);
  // What this app runs, for the routes that report it (`/admin/system/*`,
  // M74 T74.5): the selection is the app's, not the process's.
  app.decorate("moduleSelection", selection);
  // The words this app's routes take at the root, which a short link may not
  // (#1380): what every known unit declares, a module that is off included, and
  // every route registered from here on, a group that declares its own paths
  // included. Added before anything registers, so no route is missed.
  const routeSegments = rootSegmentsOf(selection.known);
  app.addHook("onRoute", (route) => {
    const segment = rootSegment(route.url);
    if (segment !== undefined) routeSegments.add(segment);
  });
  app.decorate("routeSegments", routeSegments as ReadonlySet<string>);
  // Every open registry, composed from the kernel and the enabled modules once,
  // here, so a refused contribution stops the boot (M72 T72.1). This app's
  // requests carry it; code outside a request reads the process's. Which
  // features exist is the composition's too (T70.6, M76 D76.4).
  const composition = composeSelection(
    selection,
    options.localesDir ?? process.env[LOCALES_DIR_VARIABLE],
  );
  installProcessComposition(composition);
  // A deprecated extension point still works, and what was contributed to it
  // is handed to its replacement; said once per boot, by point (M76 T76.7).
  warnDeprecatedUses(composition, selection.units, (message) => app.log.warn(message));
  // A language the directory translates partly still answers, in English where
  // it is silent (T72.6 AC3). Said once here, so it is not first met by a reader.
  const gaps = catalogueParity(
    composition.slot<MessageCatalogue>("messages").entries,
    composition.slot<LocaleMeta>("locales").entries.map((locale) => locale.code),
  );
  if (gaps.length > 0) {
    app.log.warn(
      { gaps: describeParityGaps(gaps) },
      "some messages are not translated, and answer in English (npm run locales:check)",
    );
  }

  // Open the per-request context FIRST, before anything can want to write to
  // it. It holds who is answerable for this request, which the auth guards
  // fill once they know (M34 T34.1d), and which features exist for it: this
  // app's, whatever other app the process holds (M70 T70.6).
  app.addHook("onRequest", (_request, _reply, done) => {
    beginRequestContext();
    setRequestComposition(composition);
    done();
  });

  // ...and close it when the response has gone out. `enterWith` has no
  // un-enter, so a context ends by an empty one being entered over it (#669).
  //
  // Under a real server this is housekeeping. Under `app.inject` it is the
  // whole point: the injected request shares the async scope of the caller that
  // awaited it, so without this the actor outlives the request and the NEXT
  // thing that reads it — a test body, a second injection — is answered with
  // whoever was acting last.
  app.addHook("onResponse", (request, _reply, done) => {
    // Read before the close, which enters an empty store over this one.
    const buffer = currentVisitReads();
    endRequestContext();
    // M64 T64.3 AC 8 — what a support visit READ is written HERE, after the
    // response has gone out, never on the way to it: the read has already
    // succeeded and been answered, and a slow recording table must not break a
    // support session. Not awaited, and the failure is logged rather than
    // surfaced — see `support-visit-recording.ts` for the corollary that costs.
    if (buffer) {
      void flushVisitReads(buffer).catch((error: unknown) => {
        request.log.warn({ err: error }, "support visit reads were not recorded");
      });
    }
    done();
  });

  // Tolerate an empty body on requests that carry `Content-Type:
  // application/json` but send no payload — common for DELETE/logout/refresh
  // when a frontend's fetch wrapper sets the header unconditionally. Fastify's
  // JSON parser otherwise rejects those with "Body cannot be empty". We drop the
  // header only when the body is genuinely empty (Content-Length 0/absent and
  // not chunked), so Fastify skips body parsing; requests that actually carry a
  // JSON body are untouched.
  app.addHook("onRequest", (request, _reply, done) => {
    const contentType = request.headers["content-type"];
    if (contentType && contentType.includes("application/json")) {
      const length = request.headers["content-length"];
      const chunked = request.headers["transfer-encoding"]?.includes("chunked");
      if (!chunked && (length === undefined || length === "0")) {
        delete request.headers["content-type"];
      }
    }
    done();
  });

  // What routes name by `$ref`, every known unit's (M76 T76.2): one list for
  // the validator and the spec, as `sharedSchemasOf` says.
  const sharedSchemas = sharedSchemasOf(composition);

  // The validator compiler must be installed BEFORE any route is registered —
  // Fastify compiles a route's schemas at registration time, so a compiler set
  // afterwards would never see them. It reads no config, so it goes first.
  await app.register(validationPlugin, { schemas: sharedSchemas });

  // Order matters: env must load first, every other plugin reads app.config.
  await app.register(envPlugin);
  await app.register(metricsPlugin); // B7 — times requests, only when METRICS_TOKEN is set
  await app.register(securityPlugin);
  await app.register(corsPlugin);
  await app.register(rateLimitPlugin);

  // M47 T47.3c — refuse a blocked address before authentication and before any
  // database query. Registered here rather than at the top because it needs
  // `app.config` for the hashing secret, and as an instance-level onRequest so
  // it runs ahead of every route's own guards. The block set is a cached
  // snapshot: a query per request would make a blocked flood a database flood,
  // which is the failure this exists to prevent.
  app.addHook("onRequest", buildAbuseGate());
  app.addHook("onResponse", buildAbuseFailureCounter());
  // A route that names a sensitive action nobody declared fails the boot, not
  // a request: a block on a misspelt action would refuse nothing (F-001).
  app.addHook("onRoute", (route) => assertAbuseActionsDeclared(route.url, route.config));
  // The lists a saved view filters (#147), read as their routes register.
  collectViewListSchemas(app);
  await app.register(listCountsPlugin); // #222 — `?counts=` on a list that names some
  await app.register(multipartPlugin);
  await app.register(authPlugin, { composition });
  await app.register(clientAuthPlugin, { composition }); // M81 T81.13: a service client's key
  await app.register(localePlugin); // M27 — resolve request locale + Content-Language/Vary
  await app.register(clientVersionPlugin); // M80 T80.12 — 426 for a client too old to serve
  await app.register(idempotencyPlugin); // M80 T80.8 — Idempotency-Key on a route that opts in
  // M81 T81.3: the hub of live connections. Ahead of the socket plugin on
  // purpose (T81.4): each adds a `preClose` hook, they run in this order, and
  // the hub's tells a socket `rt.shutdown` before the plugin's closes it.
  await app.register(realtimePlugin, { composition });
  // M22 T22.5, M81 T81.5: a client speaks on a socket only about what it
  // subscribes to, so a frame is small and a larger one closes the connection
  // before it is held in memory.
  await app.register(fastifyWebsocket, { options: { maxPayload: WS_MAX_FRAME_BYTES } });
  // The core's error keys and those of each enabled module outside it (#1381).
  const errorKeys = errorKeysOf(selection.units);
  installPublishedErrorKeys(errorKeys);
  await app.register(swaggerPlugin, {
    schemas: sharedSchemas,
    errorKeys,
    // #1246 T7: what a webhook receiver can be sent, published in the document.
    webhookEvents: composition.slot<DomainEvent>("domainEvents").entries,
  });
  await app.register(errorHandlerPlugin);

  // What a support session may never do (M34 T34.1c). Instance-level
  // `onRequest`, so it runs before every route's own guards and before any body
  // is parsed — the same reasoning BUG-AUTH-01 settled for the capability gate.
  // It must come after `authPlugin`, which is what gives it `fastify.jwt`.
  app.addHook("onRequest", buildImpersonationDenylist(app));

  // Which shop a public request is for (#1106): `x-storefront-key`, resolved
  // once into `request.storefront`. After the denylist and the abuse gate, so a
  // blocked or refused request costs no lookup; before the routes, so an
  // unknown key is refused before any handler runs.
  await app.register(storefrontPlugin);

  // The 2xx-shape probe (#1042). A no-op unless `RESPONSE_SHAPE_PROBE=1`, which
  // only the test env sets — and registered BEFORE the routes so its
  // `preSerialization` hook is in place when they answer.
  await app.register(responseShapeProbePlugin);

  // The routes of the kernel and of every enabled module, from their manifests
  // (M70 T70.4), strictly after every plugin above.
  await app.register(registerRoutes, { selection });

  // Where new objects go, as stored (#158): loaded before the first request
  // and kept current, since the accessors that answer it cannot read the
  // database themselves.
  let stopStorageRuntime: (() => void) | undefined;
  if (options.storageRuntime !== false) {
    app.addHook("onReady", async () => {
      stopStorageRuntime = await startStorageRuntime(app.log);
    });
  }
  // The operator's message overrides (D-012 E): before the first request, so
  // no answer is resolved by a process that has never seen them.
  let stopMessageOverrides: (() => void) | undefined;
  if ((options.messageOverrides ?? options.storageRuntime) !== false) {
    app.addHook("onReady", async () => {
      stopMessageOverrides = await startMessageOverrides(app.log);
    });
  }
  app.addHook("onClose", (_instance, done) => {
    stopStorageRuntime?.();
    stopMessageOverrides?.();
    done();
  });

  // Each enabled module's own start and stop: the SEO flushers are content's.
  composeLifecycles(app, selection, options.verifyStoredData ? composition : undefined);

  return app;
}

declare module "fastify" {
  interface FastifyInstance {
    /** The modules this app runs (`buildApp`, M70 T70.3), reported by `/admin/system/*`. */
    readonly moduleSelection: ModuleSelection;
    /** The words this app's routes take at the root, a disabled module's included (#1380). */
    readonly routeSegments: ReadonlySet<string>;
  }
}
