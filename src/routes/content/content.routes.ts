import { rateLimitAddress } from "../../services/security/rate-limit-address.js";
import type { FastifyInstance } from "fastify";
import { assertDeclaredContentRoute } from "./reserved-slugs.js";
import { appendVary } from "../../utils/vary.js";
import {
  getBreadcrumbTrail,
  getEntry,
  getEntryByUrl,
  getPage,
  getReverse,
  getPreview,
  getSingleton,
  getCaseForm,
  getSpecs,
  getSpecsCompare,
  getUgcForm,
  listEntries,
  getRelatedEntries,
  postEntryDepth,
  postEntryReaction,
  getContentFilters,
} from "../../controllers/content/content-public.controller.js";
import {
  breadcrumbQuerySchema,
  breadcrumbSchema,
  publicEntryListSchema,
  publicEntryQuerySchema,
  publicEntrySchema,
  publicListQuerySchema,
  reverseListSchema,
  reverseQuerySchema,
  singletonKeyParamsSchema,
  specComparisonSchema,
  specSheetSchema,
  typeKeyParamsSchema,
  typeSlugParamsSchema,
  typeSlugRelationParamsSchema,
} from "../../models/content/content-public.schemas.js";
import { contentPageResponseSchema } from "../../models/content/layout.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  reactBodySchema,
  reactionResultSchema,
  ugcCollectionPlanSchema,
} from "../../models/ugc/ugc.schemas.js";
import { publicFieldSchema } from "../../models/form/form.schemas.js";
import {
  depthBeaconBodySchema,
  relatedEntriesSchema,
} from "../../models/content/content-public.schemas.js";
import { requireFeature } from "../../plugins/require-feature.js";
import { DEPTH_BEACON_RATE_PER_MINUTE } from "../../services/settings/engagement-settings.js";
import { filterDiscoverySchema } from "../../models/content/content-public.schemas.js";
import { getReactionRatePerMinute } from "../../services/settings/engagement-settings.js";

/**
 * Public, tokenless read API for published content — the shape the storefront
 * consumes. Only PUBLISHED, non-deleted entries are ever returned; references
 * are resolved to summaries and blocks come ordered. Responses are cacheable
 * and never set a cookie.
 */
export default function contentRoutes(fastify: FastifyInstance) {
  // Optional, never refusing: a tokenless request is unchanged, and a signed-in
  // one is recognised so its own reaction can be answered (M44 T44.2a AC3).
  fastify.addHook("onRequest", fastify.authenticateOptional);

  // 🔴 Every path below must be declared in `reserved-slugs.ts`, and this is
  // what makes that true rather than hoped for: the process refuses to boot
  // otherwise (#959). A static segment here that never passes through that file
  // is a name an entry can still be slugged, silently.
  fastify.addHook("onRoute", (route) => assertDeclaredContentRoute(route.url, route.prefix ?? ""));

  fastify.addHook("onSend", (request, reply, payload, done) => {
    // Default public caching, but never override a route that opted out (the
    // M16 preview sets `private, no-store` so a draft is never cached).
    const existing = reply.getHeader("Cache-Control");
    if (typeof existing !== "string" || !existing.includes("no-store")) {
      // A recognised caller gets a body that VARIES by who they are —
      // `engagement.reactions.mine` — so it must not land in a shared cache.
      // Serving one visitor's own reaction to the next is the failure this
      // line exists to prevent, and it is a correctness bug rather than a
      // privacy nicety.
      reply.header(
        "Cache-Control",
        request.authUserId ? "private, max-age=0, no-store" : "public, max-age=60",
      );
    }
    // 🔴 And the matching half (#928, §6.8 option B). The directive above closes
    // the STORING half: a personalised body is `no-store`, so it can never be
    // the entry served to somebody else. What was still open is the reverse —
    // a shared cache holding the GUEST copy, keyed on the URL alone, matching a
    // request that carries a session cookie and answering a signed-in reader
    // with a form that has forgotten who they are.
    //
    // On BOTH branches, and that is the load-bearing part: `Vary` governs
    // matching through the STORED response, and the stored one is the guest
    // copy. Putting it only on the personalised branch — the branch that is
    // never stored — would change nothing at all.
    //
    // `Authorization` beside `Cookie` because `@fastify/jwt` is registered with
    // a cookie source AND still reads a bearer header, so either can be the
    // credential that picks the body.
    //
    // §6.8 took option B over A for a reason worth keeping here: `Vary: Cookie`
    // alone is weak in shared caches, because every unrelated cookie varies it
    // and many intermediaries ignore it. The directive is the guarantee; this
    // is the hint.
    appendVary(reply, "Cookie", "Authorization");
    done(null, payload);
  });

  fastify.get<{ Params: { key: string }; Querystring: { locale?: string } }>(
    "/singletons/:key",
    {
      schema: {
        tags: ["content"],
        summary: "Get a singleton's published content (e.g. header, footer)",
        operationId: "getContentSingleton",
        params: singletonKeyParamsSchema,
        querystring: publicEntryQuerySchema,
        response: { 200: publicEntrySchema, 400: errorRef, 404: errorRef },
      },
    },
    getSingleton,
  );

  fastify.get<{
    Params: { typeKey: string };
    Querystring: {
      page?: number;
      pageSize?: number;
      filter?: string;
      terms?: string;
      termMode?: "and" | "or";
      includeSubtree?: boolean;
      sort?: string;
      ids?: string;
      notIds?: string;
    };
  }>(
    "/:typeKey",
    {
      // Optional auth: a member's identity decides which entries they may see
      // (M48 T48.2b). A guest is not an error here — they simply see the
      // ungated ones, which is what this list has always returned.
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["content"],
        summary: "List a content type's published entries (paginated)",
        operationId: "listContentEntries",
        params: typeKeyParamsSchema,
        querystring: publicListQuerySchema,
        response: { 200: publicEntryListSchema, 400: errorRef, 404: errorRef },
      },
    },
    listEntries,
  );

  fastify.get<{ Params: { typeKey: string; slug: string }; Querystring: { locale?: string } }>(
    "/:typeKey/:slug",
    {
      // Optional auth (M48 T48.2b): a restricted entry is a 404 for anybody who
      // may not see it, so the identity has to be resolved before the read.
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["content"],
        summary: "Get a published entry by type and slug (with resolved blocks & references)",
        operationId: "getContentEntry",
        params: typeSlugParamsSchema,
        querystring: publicEntryQuerySchema,
        response: { 200: publicEntrySchema, 400: errorRef, 404: errorRef },
      },
    },
    getEntry,
  );

  // Fetch by the public url-key within the negotiated locale (M28 D5). A missing
  // locale is a 404 carrying `error.details.availableLocales` (D2), never a
  // cross-locale swap.
  fastify.get<{ Params: { typeKey: string; urlEncode: string } }>(
    "/:typeKey/by-url/:urlEncode",
    {
      // The same gate as the slug read — one surface, two addresses.
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["content"],
        summary: "Get a published entry by its public url-key (locale-negotiated)",
        operationId: "getContentEntryByUrl",
        params: {
          type: "object",
          required: ["typeKey", "urlEncode"],
          properties: {
            typeKey: { type: "string", minLength: 1 },
            urlEncode: { type: "string", minLength: 1 },
          },
        },
        response: { 200: publicEntrySchema, 404: errorRef },
      },
    },
    getEntryByUrl,
  );

  fastify.get<{
    Params: { typeKey: string; slug: string; relationKey: string };
    Querystring: { page?: number; pageSize?: number; locale?: string };
  }>(
    "/:typeKey/:slug/reverse/:relationKey",
    {
      schema: {
        tags: ["content"],
        summary:
          "List the published entries that reference this one via a declared reverse relation",
        operationId: "listContentReverseReferences",
        params: typeSlugRelationParamsSchema,
        querystring: reverseQuerySchema,
        response: { 200: reverseListSchema, 400: errorRef, 404: errorRef },
      },
    },
    getReverse,
  );

  fastify.get<{
    Params: { typeKey: string; slug: string };
    Querystring: { via?: string; locale?: string };
  }>(
    "/:typeKey/:slug/breadcrumb",
    {
      schema: {
        tags: ["content"],
        summary: "Resolve an entry's breadcrumb trail (default parent, or a `via` path)",
        operationId: "getContentBreadcrumb",
        params: typeSlugParamsSchema,
        querystring: breadcrumbQuerySchema,
        response: { 200: breadcrumbSchema, 400: errorRef, 404: errorRef },
      },
    },
    getBreadcrumbTrail,
  );

  fastify.get<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>(
    "/:typeKey/:slug/page",
    {
      // Optional auth (M48 T48.2b/T48.2c). The identity decides what the page
      // contains AND which cache entry answers — the two must come from the
      // same place or the cache becomes the disclosure.
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["content"],
        summary:
          "Compose a full page in one request: entry (inherited) + breadcrumbs + reverse relations",
        operationId: "getContentPage",
        params: typeSlugParamsSchema,
        querystring: publicEntryQuerySchema,
        response: {
          200: contentPageResponseSchema,
          304: { type: "null" },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getPage,
  );

  fastify.get<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>(
    "/:typeKey/:slug/specs",
    {
      // The feature's own switch (F-400): off, the sheet answers 404 like a route never installed.
      onRequest: requireFeature("specs"),
      schema: {
        tags: ["content"],
        summary: "Get an entry's technical specification sheet (published, minus disabled)",
        operationId: "getContentSpecs",
        params: typeSlugParamsSchema,
        querystring: publicEntryQuerySchema,
        response: { 200: specSheetSchema, 304: { type: "null" }, 400: errorRef, 404: errorRef },
      },
    },
    getSpecs,
  );

  fastify.get<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>(
    "/:typeKey/:slug/case-form",
    {
      schema: {
        tags: ["content"],
        summary: "Get a case type's dynamic form + statuses + required-doc checklist",
        operationId: "getContentCaseForm",
        params: typeSlugParamsSchema,
        querystring: publicEntryQuerySchema,
        response: {
          200: {
            type: "object",
            required: ["type", "slug", "statuses", "initialStatus", "fields"],
            properties: {
              type: { type: "string" },
              slug: { type: "string" },
              label: { type: ["string", "null"] },
              statuses: { type: "array", items: { type: "string" } },
              initialStatus: { type: "string" },
              guestTracking: { type: "boolean" },
              // `getCaseFormView` — declared, not passed through (#1096). `fields`
              // is the same `PublicFormFieldDTO` list `/forms/{slug}` answers with.
              requiredDocTypes: {
                type: "array",
                items: {
                  type: "object",
                  required: ["key", "label", "required"],
                  additionalProperties: false,
                  properties: {
                    key: { type: "string" },
                    label: { type: "string" },
                    required: { type: "boolean" },
                  },
                },
              },
              fields: { type: "array", items: publicFieldSchema },
            },
          },
          304: { type: "null" },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getCaseForm,
  );

  fastify.get<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>(
    "/:typeKey/:slug/ugc-form",
    {
      // Optional auth: a logged-in viewer's identity pre-fills the form.
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["content"],
        summary:
          "Get an entry's UGC form: resolved field matrix + rating + prefill + posting rights",
        operationId: "getContentUgcForm",
        params: typeSlugParamsSchema,
        querystring: publicEntryQuerySchema,
        response: {
          200: {
            type: "object",
            required: ["type", "slug", "displayActive", "plan"],
            properties: {
              type: { type: "string" },
              slug: { type: "string" },
              displayActive: { type: "boolean" },
              plan: ugcCollectionPlanSchema,
            },
          },
          304: { type: "null" },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getUgcForm,
  );

  fastify.get<{
    Params: { typeKey: string; slug: string };
    Querystring: { token?: string; locale?: string; at?: string };
  }>(
    "/:typeKey/:slug/preview",
    {
      schema: {
        tags: ["content"],
        summary: "Preview a draft entry's composed page (token-gated, uncached)",
        operationId: "previewContentPage",
        params: typeSlugParamsSchema,
        querystring: {
          type: "object",
          // 🔴 An EIGHTH site, past the seven #929 counted. It spelled its own
          // unbounded `locale` exactly as the compare route did, so the census
          // that found the issue undercounted by one — which is why the `_meta`
          // row below is derived from the route file rather than from a list.
          properties: {
            token: { type: "string" },
            // Show the page as of a later moment: its blocks' schedules are judged then (F-389).
            at: { type: "string", format: "date-time" },
            ...publicEntryQuerySchema.properties,
          },
          additionalProperties: false,
        },
        response: {
          200: contentPageResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    getPreview,
  );

  fastify.get<{
    Params: { typeKey: string };
    Querystring: { slugs?: string; diff?: boolean; locale?: string };
  }>(
    "/:typeKey/specs/compare",
    {
      onRequest: requireFeature("specs"),
      schema: {
        tags: ["content"],
        summary: "Compare several entries' spec sheets (matrix, optional diff flags)",
        operationId: "compareContentSpecs",
        params: typeKeyParamsSchema,
        querystring: {
          type: "object",
          required: ["slugs"],
          properties: {
            slugs: { type: "string", description: "Comma-separated entry slugs (max 5)" },
            diff: { type: "boolean", default: false },
            // 🔴 Spread, not re-declared (#929). This route spelled its own
            // `locale: { type: "string" }` with no bounds, so the same
            // parameter answered 400 on six satellites and 404 here — and the
            // next person to change the shared bound would not have known there
            // was a copy that does not get it.
            ...publicEntryQuerySchema.properties,
          },
          additionalProperties: false,
        },
        response: {
          200: specComparisonSchema,
          304: { type: "null" },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getSpecsCompare,
  );

  /**
   * Reacting to an entry (M44 T44.2b).
   *
   * `fastify.authenticate` on top of the router's optional guard: engagement is
   * an action of an account (D44.4), so a guest is 401 rather than counted.
   *
   * The limit is a FUNCTION, not a literal, because AC5 asks for it to be
   * configurable — and it is keyed by the ACCOUNT rather than the address, so
   * an office behind one address does not share one budget. `max` is read per
   * request; the setting layer clamps and caches the underlying row.
   */
  fastify.get<{ Params: { typeKey: string; slug: string }; Querystring: { locale?: string } }>(
    "/:typeKey/:slug/related",
    {
      // Optional auth for the same reason the read itself has it: what a reader
      // may see decides what is in the list.
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["content"],
        summary: "Entries the people who saved this also saved",
        operationId: "listRelatedContent",
        description:
          "Precomputed on a schedule, never joined at read time \u2014 the co-occurrence query is " +
          "quadratic in a popular entry's audience. A pair is shown only once at least " +
          "`supportFloor` DISTINCT people have saved both: below that it is absent rather than " +
          "weaker, because a pair supported by one person is a statement about that person's " +
          "list. Only favourites feed it. An empty list is the honest answer and never a " +
          "silent fallback to popular entries.",
        params: typeSlugParamsSchema,
        querystring: publicEntryQuerySchema,
        response: { 200: relatedEntriesSchema, 400: errorRef, 404: errorRef },
      },
    },
    getRelatedEntries,
  );

  /**
   * The reading-depth beacon (M66 T66.1, #427).
   *
   * 🔒 Unauthenticated by design — most readers are — which is why it is rate
   * limited per visitor key and why every number in the body is treated as a
   * claim rather than a measurement. `authenticateOptional`, so a signed-in
   * reader is keyed by their account and no visitor hash is computed for them.
   *
   * Answers **204 whatever happens** to a well-formed, permitted beacon. There
   * is nothing for the client to do with a result, the transport that sends it
   * cannot read one, and a body would only invite somebody to branch on it.
   */
  fastify.post<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
    Body: { dwellSeconds?: number; scrollDepth?: number };
  }>(
    "/:typeKey/:slug/depth",
    {
      onRequest: fastify.authenticateOptional,
      config: {
        rateLimit: {
          max: DEPTH_BEACON_RATE_PER_MINUTE,
          timeWindow: "1 minute",
          keyGenerator: (request: { authUserId?: string; ip: string }) =>
            request.authUserId ?? rateLimitAddress(request.ip),
        },
      },
      schema: {
        tags: ["content"],
        summary: "Report how far this read got",
        operationId: "reportReadDepth",
        description:
          "Fire-and-forget. Both figures are CLAIMS: they are clamped to declared bounds, the " +
          "stored value is the maximum ever claimed for this visit rather than the latest, and a " +
          "beacon delivered twice leaves the same value as one delivered once \u2014 the unload " +
          "transport makes duplication and reordering routine. A beacon never creates a visit.",
        params: typeSlugParamsSchema,
        querystring: publicEntryQuerySchema,
        body: depthBeaconBodySchema,
        response: { 204: { type: "null" }, 400: errorRef, 404: errorRef, 429: errorRef },
      },
    },
    postEntryDepth,
  );

  fastify.post<{ Params: { typeKey: string; slug: string }; Body: { value: 1 | -1 | 0 } }>(
    "/:typeKey/:slug/react",
    {
      onRequest: fastify.authenticate,
      config: {
        abuseActions: ["engagement.reaction"],
        rateLimit: {
          max: () => getReactionRatePerMinute(),
          timeWindow: "1 minute",
          keyGenerator: (request: { authUserId?: string; ip: string }) =>
            request.authUserId ?? rateLimitAddress(request.ip),
        },
      },
      schema: {
        tags: ["content"],
        summary: "Set or clear my reaction on an entry",
        operationId: "reactToContent",
        security: [{ cookieAuth: [] }],
        params: typeSlugParamsSchema,
        body: reactBodySchema,
        response: {
          200: reactionResultSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          429: errorRef,
        },
      },
    },
    postEntryReaction,
  );

  /**
   * Filter discovery (M44 T44.6d).
   *
   * Declared BEFORE `/:typeKey/:slug` would match it — Fastify prefers a
   * static segment over a parameter, so `/article/filters` reaches this rather
   * than looking for an entry slugged "filters". `filters` is therefore a name
   * an entry may not be slugged, and the `onRoute` hook above is what reserves
   * it at the write (#959).
   *
   * 🔴 No `404`. It declared one and had no code path that could produce it —
   * the handler never resolves the content type — so a client built a branch it
   * could never exercise (#961). Answering for an unresolved key is the
   * DELIBERATE half: this endpoint describes a SURFACE, and staying silent
   * about which content types exist is what keeps it from being an enumeration
   * oracle for the type list. The key is bounded by `typeKeyParamsSchema`
   * instead, so the `resource` it echoes back cannot be arbitrary.
   */
  fastify.get<{ Params: { typeKey: string }; Querystring: { surface?: string } }>(
    "/:typeKey/filters",
    {
      schema: {
        tags: ["content"],
        summary: "The filters this list supports, and their parameter schemas",
        operationId: "listContentFilters",
        description:
          "Describes a SURFACE, not a resource: the content type key bounds and labels the " +
          "answer but is never resolved, so an unknown key is answered rather than refused and " +
          "this endpoint cannot be used to enumerate the types an instance has.",
        params: typeKeyParamsSchema,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { surface: { type: "string" } },
        },
        response: { 200: filterDiscoverySchema, 400: errorRef },
      },
    },
    getContentFilters,
  );
}
