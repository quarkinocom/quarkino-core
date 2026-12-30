import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import type { SharedSchema } from "../models/shared.schemas.js";
import { MONEY_AMOUNT_MAX } from "../lib/money/amount-ceiling.js";
import { ERROR_CODES } from "../i18n/error-codes.js";
import { CLIENT_VERSION_EXEMPT_ROUTES } from "./client-version.plugin.js";
import type { DomainEvent } from "../services/events/define.js";
import { openApiWebhooksOf } from "../services/webhooks/catalogue.js";
import { withNamedComponents, withNameMarks } from "./openapi-named.js";
import {
  withMoneyCeiling,
  withMultipartBodies,
  withSharedRateLimitResponse,
  withSharedRequestHeaders,
} from "./openapi-shared.js";

/**
 * The mark of an operation whose contract is not promised yet (M75 T75.1,
 * `docs/api-versioning.md`). A route says it in its schema, the OpenAPI
 * document carries it on the operation, and `spec:diff` lets such an operation
 * change in a minor release. No mark means stable. The marked operations, each
 * with its reason, are in `docs/releases/1.0-surface-review.md`, and
 * `test/unit/release/surface-review.test.ts` holds the two to each other.
 */
declare module "fastify" {
  interface FastifySchema {
    "x-stability"?: "experimental";
  }
}

/** The API contract's version: `<major>.0.0`, changed only by a breaking release. */
export const API_CONTRACT_VERSION = "1.0.0";

export interface SwaggerPluginOptions {
  /** The composed shared schemas (`sharedSchemasOf`), which the validator is handed too. */
  readonly schemas: readonly SharedSchema[];
  /** Every key this instance can answer with (`errorKeysOf` its enabled units). */
  readonly errorKeys: readonly string[];
  /** The domain events composed here: what a webhook receiver can be sent (#1246 T7). */
  readonly webhookEvents: readonly DomainEvent[];
}

export default fp(async function swaggerPlugin(
  fastify: FastifyInstance,
  options: SwaggerPluginOptions,
) {
  // Register shared components (referenced via $ref in route schemas) before
  // the routes are registered, so both validation and the generated spec can
  // resolve them.
  // The list is shared with the validator compiler — see `sharedSchemasOf`.
  for (const schema of options.schemas) fastify.addSchema(schema);

  await fastify.register(fastifySwagger, {
    openapi: {
      // The version the schemas are written in (#1131). They use 3.1's JSON
      // Schema idioms throughout — `type: ["string", "null"]`, `examples`,
      // `propertyNames`, a numeric `exclusiveMinimum` — which a 3.0 reader
      // refuses. The plugin's own default is 3.0.3.
      openapi: "3.1.0",
      // Every key an error can carry in `error.key` (M80 T80.6). In the document
      // rather than beside it, so a release publishes the list with its contract
      // and `spec:diff` compares the two as one. The core's, and those of the
      // modules outside it that this instance runs (#1381).
      // Spread, because the plugin passes an `x-` member through and its types
      // cannot name one.
      ...({ "x-error-keys": options.errorKeys } as object),
      // What a webhook receiver is sent (#1246 T7, W3): OpenAPI 3.1's own
      // `webhooks`, one entry per event, its payload the event's schema. In the
      // document so `spec:diff` holds a payload as it holds a response.
      // Spread, as above: the plugin's types want 3.1's own object types for
      // it, which the catalogue, built from JSON Schema, does not name.
      ...({ webhooks: openApiWebhooksOf(options.webhookEvents) } as object),
      // What an installed client is refused for being too old, and where it is
      // not (M80 T80.12). It applies to every route but the exempt ones, so it
      // is said once here and not as a 426 on each of several hundred operations.
      ...({
        "x-client-version-gate": {
          headers: ["X-Client-Id", "X-Client-Version"],
          status: 426,
          code: ERROR_CODES.CLIENT_UPGRADE_REQUIRED,
          key: "client.upgrade_required",
          details: ["minimumVersion", "storeUrl"],
          exempt: CLIENT_VERSION_EXEMPT_ROUTES,
        },
      } as object),
      info: {
        title: "Quarkino Core — Backend API",
        description:
          "Backend API of a Quarkino Core instance: a kernel and the modules the instance " +
          "switches on, white-label and feature-toggled, with an admin panel over the same API.\n\n" +
          "The **kernel** owns identity (a one-time code by email or SMS, Google sign-in, optional " +
          "two-factor and passkeys), the authenticated account (`/me`), roles and capabilities, " +
          "settings, notifications, media and the back-office (`/admin/*`). The modules add " +
          "**content** (content types, taxonomy, media albums, search, SEO), **commerce** " +
          "(catalog, cart, checkout, orders, shipping, coupons), **payments**, the **wallet**, " +
          "**engagement** (forms, newsletter, cases) and **chat bots**. A project built on the core " +
          "adds modules of its own, and its document carries their routes beside these.\n\n" +
          "Endpoints are grouped by audience: **public** (tokenless), the **authenticated " +
          "account** (`/me`, `/auth`), **machine** webhooks, and the **back-office**. A module " +
          "the instance does not run has no routes here; a feature switched off answers 404.\n\n" +
          "**Auth:** a browser keeps the access and refresh tokens in HttpOnly cookies. A client " +
          "that is not a browser sends `X-Session-Transport: token` when it signs in and receives " +
          "the tokens in the body instead. Protected endpoints are marked with a lock in this " +
          "document.\n\n" +
          "**Organizations:** an account can belong to several organizations and hold a different " +
          "role in each. A back-office request names the one it acts as with the `X-Organization` " +
          "header, carrying the organization's **key**. Omit it and the request acts as the root " +
          "organization — what every request meant before organizations existed — so an existing " +
          "client needs no change. The capability set is REPLACED by what the role held in that " +
          "organization grants, never added to, and `GET /admin/me` echoes the context it " +
          "answered in. An organization you are not an active member of is `403`, with the same " +
          "answer whether it exists or not.\n\n" +
          "**Installed clients:** a client that is not redeployed with the server names itself " +
          "with `X-Client-Id` and its version with `X-Client-Version` (SemVer; build metadata is " +
          "ignored). When the instance has set a minimum for that id and the version is below it, " +
          "every route but `GET /config/`, `GET /health` and `GET /health/ready` answers `426` " +
          "`client.upgrade_required`, with `details.minimumVersion` and `details.storeUrl`. A " +
          "request without the headers, with an id the instance does not name, or with a version " +
          "that is not one, is served. `GET /config/` reports the versions for the caller's id " +
          "under `client`.\n\n" +
          "**Internationalization (i18n):** every response is localized. The response language is " +
          "negotiated per request, most-specific first: a `?locale=` query parameter → the " +
          "`Accept-Language` header (RFC 7231 q-values) → the authenticated user's stored " +
          "`preferredLocale` (admins: `panelLocale`) → the instance default. Unknown/disabled locales " +
          "fall back to the default (never a 500). Every response carries a `Content-Language` header " +
          "and `Vary: Accept-Language`. Error `message` and validation `details.fields` are localized " +
          "while the machine-readable `error.code` and field keys stay stable. `/me` and " +
          "`/admin/auth/me` expose `preferredLocale`/`effectiveLocale`/`direction` (admins also " +
          "`panelLocale`). Available/active/default locales are managed under the developer-gated " +
          "`locales` settings group. Initial locales: **en** (default) + **fa** (RTL).",
        // The CONTRACT's version, not the build's (#1353): it names the major
        // line this document promises and moves only with a breaking release.
        // The running build is `GET /admin/system/info`'s to report, and a
        // release's own number is the tag its `openapi.json` asset hangs from.
        version: API_CONTRACT_VERSION,
        contact: {
          name: "Quarkino Core",
          url: "https://github.com/quarkinocom/quarkino-core",
        },
      },
      servers: [
        { url: fastify.config.PUBLIC_APP_URL, description: "This environment" },
        { url: "http://localhost:4000", description: "Local development" },
      ],
      // Tags are grouped by audience so /docs reads top-to-bottom coherently:
      // infra → public storefront → authenticated account → machine → back-office.
      tags: [
        // --- Infra ---
        { name: "health", description: "Service health and readiness." },
        {
          name: "config",
          description:
            "Public white-label bootstrap: the enabled feature list + branding theme + curated " +
            "settings the storefront reads on boot.",
        },

        // --- Public storefront (tokenless) ---
        { name: "content", description: "Public, tokenless read API for published CMS content." },
        {
          name: "search",
          description: "Public full-text search across content entries and taxonomy terms.",
        },
        {
          name: "taxonomies",
          description:
            "Public taxonomies: a vocabulary's active term tree and per-term pages (breadcrumb, facets, entries).",
        },
        {
          name: "collections",
          description:
            "Public curated collections: an editorial rail's visible members, in the order an operator arranged them.",
        },
        {
          name: "specs",
          description:
            "Public technical specification sheets and the multi-entry comparison matrix (per-entry disable applied).",
        },
        {
          name: "media",
          description: "Public media proxy: streams assets/variants from our own domain.",
        },
        {
          name: "menus",
          description: "Public storefront navigation: assembled menus by slug (header, footer, …).",
        },
        {
          name: "seo",
          description: "Public SEO data: site-wide + per-entry JSON-LD, sitemap, robots.",
        },
        {
          name: "short-links",
          description:
            "Following a short link (M47). Public and tokenless; measured in aggregate only — " +
            "no address, user agent, browser or operating system is ever recorded.",
        },
        {
          name: "sitemap",
          description:
            "The sitemap documents (M47): the index, its shards and the human-readable page. " +
            "Served from materialised shards; every format is built from one contributor " +
            "registry and one exclusion predicate, so they cannot list different things.",
        },
        { name: "catalog", description: "Public catalog: product listing, facets, and detail." },
        {
          name: "cart",
          description: "The server-side cart: lines, VAT-inclusive money, gift, reserve, coupons.",
        },
        {
          name: "shipping",
          description: "Public shipping offers for a destination (free EU, charged RoW, pickup).",
        },
        {
          name: "checkout",
          description: "Turn a cart into an order (shipping, consent, Stripe payment).",
        },
        { name: "orders", description: "Customer order history and status." },
        {
          name: "cases",
          description:
            "User cases: a per-user record on a case-enabled content type — " +
            "open, fill the dynamic form, submit, and track (own + optional guest tracking).",
        },
        {
          name: "ugc",
          description:
            "User-generated content: post reviews & comments on entries (matrix-configured " +
            "form, moderated), and manage your own via /me/ugc.",
        },
        {
          name: "forms",
          description: "Public, tokenless form definitions (contact, concierge requests).",
        },
        { name: "newsletter", description: "Newsletter subscription with double opt-in." },
        {
          name: "reference",
          description: "Public ISO 3166 reference data: countries (with EU flag) and subdivisions.",
        },
        {
          name: "settings",
          description: "Public site settings for the storefront (name, logos, contact, social).",
        },

        // --- Authenticated account ---
        {
          name: "auth",
          description: "Passwordless registration and login (email OTP and Google).",
        },
        { name: "profile", description: "Authenticated user profile and address book." },
        {
          name: "profiles",
          description:
            "Public opt-in user profiles: an approved handle page + the user's approved UGC.",
        },
        {
          name: "account-security",
          description:
            "Self-service account security: 2FA (TOTP + passkeys), sessions, trusted devices, step-up.",
        },

        // --- Machine-facing ---
        {
          name: "webhooks",
          description: "Machine-facing webhooks (Stripe), verified by signature.",
        },

        // --- Back-office (admin) ---
        {
          name: "admin",
          description: "Back-office: password auth, form/field management, and submissions.",
        },
        {
          name: "admin-content",
          description: "Back-office CMS: content types, fields, and entries.",
        },
        {
          name: "admin-assist",
          description:
            "Back-office assist actions (M45): a CLOSED set of declared actions that suggest and " +
            "never write. There is no free-form prompt endpoint.",
        },
        {
          name: "admin-automation",
          description:
            "Back-office configuration of the model vendors translation, assist and vision " +
            "call, and what assist answers cost (F-226, F-261).",
        },
        {
          name: "admin-collections",
          description:
            "Back-office curated collections (M52): named, ordered sets holding entries, terms " +
            "and users at once, assembled and reordered by an editor.",
        },
        {
          name: "admin-divisions",
          description:
            "The place tree (M54): continents down to neighbourhoods, with move, reorder, " +
            "per-locale names and an ancestor-qualified search. `path` and `depth` are derived " +
            "and appear in no request body.",
        },
        {
          name: "admin-division-packs",
          description:
            "Division packs: the places below the provinces of one country, shipped in the image " +
            "with their source and licence, installed, updated and uninstalled by a job.",
        },
        {
          name: "admin-taxonomies",
          description:
            "Back-office taxonomies: vocabularies and their nested terms (tree, reorder, reparent, icons).",
        },
        {
          name: "admin-specs",
          description:
            "Back-office spec templates: SpecForm → group → typed key CRUD, reorder, and content-type/term attach.",
        },
        {
          name: "admin-media",
          description: "Back-office media library: upload, list, and delete image/video assets.",
        },
        {
          name: "admin-upload-policies",
          description:
            "Named upload policies (M36): the counts, byte bounds, allowed types and renditions " +
            "a field selects by name and the server enforces at the storage boundary.",
        },
        {
          name: "admin-menus",
          description:
            "Back-office navigation: menus and their nested items (links, icons, order).",
        },
        {
          name: "admin-orders",
          description: "Back-office order management: tracking stages and refunds.",
        },
        {
          name: "admin-reservations",
          description:
            "Back-office view of the pieces currently being held — who is holding what, and " +
            "for how much longer (M39).",
        },
        {
          name: "admin-shipping",
          description: "Back-office shipping: zones, methods, and per-destination rates.",
        },
        {
          name: "admin-gift-packaging",
          description:
            "The gift wrapping a basket may choose: a few options per shop, each priced per currency.",
        },
        {
          name: "admin-coupons",
          description: "Back-office coupon management: rule-based discount codes.",
        },
        {
          name: "admin-membership-plans",
          description:
            "Back-office membership plans (M48): what is sold, for how long or how much, and which " +
            "entitlements it confers. A plan has no price of its own — it points at a service " +
            "product, and the ordinary price machinery answers for it.",
        },
        {
          name: "admin-newsletter",
          description: "Back-office newsletter: subscriber list, segmentation, and CSV export.",
        },
        {
          name: "admin-cases",
          description:
            "Back-office case management: review documents, change status, assign — " +
            "under the `cases:manage` capability.",
        },
        {
          name: "admin-ugc",
          description:
            "Back-office UGC moderation: approve/reject/spam, official replies, and " +
            "visibility toggles under the `ugc:manage` capability.",
        },
        {
          name: "admin-people",
          description: "The people of the organisation an operator is acting in",
        },
        {
          name: "admin-users",
          description:
            "Back-office user management: list, view, edit, activate/deactivate, delete.",
        },
        {
          name: "admin-field-metadata",
          description:
            "What a resource's fields ARE, in one shape across content types, forms, spec forms, " +
            "settings groups and profile fields (M35). A panel generates its editors from this " +
            "instead of hardcoding a screen per resource.",
        },
        {
          name: "admin-profile-fields",
          description:
            "What an instance asks its people: profile field definitions, drawn from the shared " +
            "field registry (M35). The SHAPE of a person's record, not any one record.",
        },
        {
          name: "admin-settings",
          description: "Back-office site settings: typed, admin-definable global fields.",
        },
        {
          name: "admin-features",
          description:
            "White-label feature toggles: enable/disable optional modules (dependency-guarded) " +
            "under the `features:manage` capability (SUPER_ADMIN).",
        },
        {
          name: "admin-notifications",
          description:
            "Back-office notifications: provider channels, event routing, and templates.",
        },
        {
          name: "admin-security",
          description: "Back-office security: the org-wide login-attempt log (audit:read).",
        },
        {
          name: "admin-service-clients",
          description:
            "Back-office service clients: the outside services that call with a key of their " +
            "own, their scopes, and their keys (service_clients:manage).",
        },
        {
          name: "admin-webhooks",
          description:
            "Back-office outbound webhooks: the URLs subscribed to domain events, signed by the " +
            "Standard Webhooks rules and retried for about three days (webhooks:manage).",
        },
        {
          name: "webhooks-sent",
          description:
            "What a webhook receiver is posted, one entry per event under the document's " +
            "`webhooks`: the Standard Webhooks headers and the envelope around the event's payload.",
        },
        {
          name: "admin-realtime",
          description:
            "Back-office real-time: what the live connections are doing, per process " +
            "(realtime:view).",
        },
        {
          name: "service",
          description:
            "What an outside service calls as itself, with its own key (`serviceKey`). Each " +
            "operation names the scope it requires as `x-client-scope`. Which operations " +
            "exist depends on the modules an instance composes.",
        },
        {
          name: "admin-audit",
          description: "Back-office audit trail: read-only log of privileged admin actions.",
        },
        {
          name: "admin-dashboard",
          description:
            "Back-office dashboard: the per-admin, capability-filtered widget catalog, " +
            "the composed dashboard (resolved data + per-widget cache), and layout save.",
        },
        {
          name: "admin-navigation",
          description:
            "Back-office sidebar: the acting admin's capability-filtered navigation tree " +
            "with live badges (unread leads, pending orders, failed notifications).",
        },
        {
          name: "admin-search",
          description:
            "Global back-office search across resources (content incl. drafts, users, " +
            "orders, coupons, terms, submissions, media, spec forms), capability-scoped, " +
            "returning panel deep-links. Distinct from the public `search`.",
        },
        {
          name: "admin-saved-views",
          description:
            "Per-admin saved filter/sort presets for list screens, with private / role / " +
            "all sharing and a per-resource team default. Gated by the resource's capability.",
        },
        {
          name: "admin-bulk",
          description:
            "Batch a capability-gated action across many records with per-record partial " +
            "success. Suppresses per-record user notifications; emits one ops summary.",
        },
      ],
      components: {
        securitySchemes: {
          // A browser's session: an HttpOnly cookie it never reads.
          cookieAuth: {
            type: "apiKey",
            in: "cookie",
            name: "access_token",
            description: "HttpOnly session cookie issued on login (JWT access token).",
          },
          // The same access token, sent by a client that keeps its own (M80
          // T80.11): it signs in with `X-Session-Transport: token` and is
          // answered the token in the body.
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "JWT",
            description:
              "The access token of a session opened with `X-Session-Transport: token`, for a " +
              "client that is not a browser. A request sends this or the cookie, never both " +
              "(400 `auth.two_transports`).",
          },
          // An outside service's own key (M81 T81.13, D81.11). The only
          // credential a `service` operation takes, and one no other operation
          // does: a key on a `/me` or `/admin` route is 401.
          serviceKey: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "qsk",
            description:
              "A service client's key, `qsk_<prefix>_<secret>`, issued once by an operator " +
              "(`POST /admin/service-clients/{id}/keys`). It reaches the operations tagged " +
              "`service` whose scope (`x-client-scope`) the client was given, and nothing else.",
          },
        },
      },
    },
    // Every operation a cookie authenticates, a bearer token authenticates too:
    // the guards read one access token from either place. Said here, once, and
    // not as a second entry in several hundred route files that the next route
    // would forget.
    transform({ schema: declared, url }) {
      // Which shapes have a name, while they are still the objects that got it.
      const schema = withNameMarks(declared);
      // A route that reads a file part must describe it (#87): the JSON-body
      // validator cannot, and a document without the body leaves the client's
      // generator nothing to type the upload with. Fails at boot, at the route.
      const consumes = (schema as { consumes?: string[]; "x-multipart"?: unknown } | undefined)
        ?.consumes;
      if (
        consumes?.includes("multipart/form-data") &&
        (schema as { "x-multipart"?: unknown })["x-multipart"] === undefined
      ) {
        throw new Error(
          `${url} consumes multipart/form-data and declares no "x-multipart" (multipartBody in ` +
            "src/models/openapi-extensions.ts): the document would have no body for its upload.",
        );
      }
      const security = (schema as { security?: Record<string, string[]>[] } | undefined)?.security;
      if (!security?.some((entry) => "cookieAuth" in entry)) return { schema, url };
      if (security.some((entry) => "bearerAuth" in entry)) return { schema, url };
      return { schema: { ...schema, security: [...security, { bearerAuth: [] }] }, url };
    },
    // The 429 every operation can answer, said once (#91). Every route gets a
    // rate-limit tier from `rateLimit.plugin.ts`, which stamps it as
    // `x-rate-limit-tier`, so the tier is the condition. Done on the finished
    // document, not on the routes, so no route schema (and so no validator or
    // serializer) changes: the real body is what the error handler writes.
    transformObject(documentObject) {
      if ("openapiObject" in documentObject) {
        withSharedRateLimitResponse(documentObject.openapiObject);
        withSharedRequestHeaders(documentObject.openapiObject);
        withMultipartBodies(documentObject.openapiObject);
        // Last, and a COPY: it adds `maximum` to money properties, which must
        // never reach the schemas the routes validate with (#86).
        const document = withMoneyCeiling(documentObject.openapiObject, MONEY_AMOUNT_MAX);
        // On that copy, and after it: the ceiling reads an operation's own path.
        return withNamedComponents(document) as typeof documentObject.openapiObject;
      }
      return documentObject.swaggerObject;
    },
    // Name shared components by their $id (e.g. "ErrorResponse") instead of the
    // default "def-0", so the generated docs read cleanly.
    refResolver: {
      buildLocalReference(json, _baseUri, _fragment, i) {
        return typeof json.$id === "string" ? json.$id : `def-${i}`;
      },
    },
  });

  // The interactive UI is optional (DOCS_ENABLED) so production can hide it,
  // while the spec generator above stays available (e.g. for tooling/tests).
  if (fastify.config.DOCS_ENABLED) {
    await fastify.register(fastifySwaggerUi, {
      routePrefix: "/docs",
      uiConfig: { docExpansion: "list", deepLinking: true },
      // Emit a CSP tailored to Swagger UI's own assets so /docs works under
      // the strict global Helmet CSP (see security.plugin.ts).
      staticCSP: true,
    });
  }
});
