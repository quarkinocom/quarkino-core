import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { resolved, type Json, type OpenApiFile } from "../../scripts/openapi/lib.js";

/**
 * The slice of an OpenAPI operation this file asserts on.
 *
 * Hand-written rather than imported because the assertions are about what our
 * spec SAYS, and a type from a spec library would describe what an operation
 * may contain. It has to name every field the tests read, though — `tags` and
 * `parameters` were being read off it and were not declared, which type-checked
 * nowhere and passed anyway because nothing compiled this file (#543).
 */
interface OpenApiOperation {
  security?: { cookieAuth?: string[] }[];
  responses?: Record<string, JsonNode | undefined>;
  requestBody?: JsonNode;
  summary?: string;
  tags?: string[];
  parameters?: { name?: string; in?: string; required?: boolean; schema?: JsonNode }[];
}

/**
 * An arbitrarily deep JSON node, for the response-schema walks.
 *
 * `Record<string, unknown>` stopped at the first hop: `responses["200"].content`
 * was `unknown`, so the chain below it could not be written without a cast at
 * every step. Optional-chaining a wrong key still yields `undefined` and the
 * assertion still fails, which is the behaviour these tests want.
 */
interface JsonNode {
  [key: string]: JsonNode | undefined;
}
interface OpenApiDoc {
  info: { title: string; description?: string };
  servers: { url: string }[];
  tags: { name: string }[];
  paths: Record<string, Record<string, OpenApiOperation>>;
  components: {
    securitySchemes: Record<string, { type: string; in?: string; name?: string }>;
    schemas: Record<string, unknown>;
  };
}

let app: FastifyInstance;
let spec: OpenApiDoc;

/** An operation with the shapes it names written out: what a client reads, whatever has a name. */
const resolvedOperation = (path: string, method: string) =>
  resolved(
    (spec.paths[path]?.[method] ?? {}) as unknown as Json,
    (spec as unknown as OpenApiFile).components.schemas,
  );

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  spec = app.swagger() as unknown as OpenApiDoc;
});

afterAll(async () => {
  await app.close();
});

/**
 * What a route that needs a session declares: the cookie a browser holds, or
 * the same access token as a bearer header from a client that keeps its own
 * (M80 T80.11). A route file says `cookieAuth`; the document offers both,
 * because the guards read one token from either place.
 */
const SESSION_SECURED = [{ cookieAuth: [] }, { bearerAuth: [] }];

describe("OpenAPI spec — foundation", () => {
  it("declares the cookie auth security scheme", () => {
    expect(spec.components.securitySchemes.cookieAuth).toMatchObject({
      type: "apiKey",
      in: "cookie",
      name: "access_token",
    });
  });

  it("registers the shared ErrorResponse component", () => {
    expect(spec.components.schemas.ErrorResponse).toBeDefined();
  });

  it("has rich info, servers, and all tags", () => {
    expect(spec.info.title).toContain("Quarkino Core");
    expect(spec.info.description).toBeTruthy();
    expect(spec.servers.length).toBeGreaterThan(0);
    const tags = spec.tags.map((t) => t.name);
    expect(tags).toEqual(
      expect.arrayContaining([
        "health",
        "auth",
        "profile",
        "newsletter",
        "forms",
        "admin",
        "admin-dashboard",
        "admin-media",
        "media",
        "reference",
        "admin-users",
        "admin-settings",
        "admin-audit",
        "admin-coupons",
        "settings",
        "cart",
        // M6 — checkout, shipping, orders
        "shipping",
        "admin-shipping",
        "checkout",
        "orders",
        "admin-orders",
        "webhooks",
        // M7 — leads & newsletter
        "admin-newsletter",
        // M8 — SEO data layer
        "seo",
        // M11 — notifications admin
        "admin-notifications",
        // M12 — menu management
        "admin-menus",
        "menus",
        // M13 — taxonomy
        "admin-taxonomies",
        "taxonomies",
        // M15 — specs
        "admin-specs",
        "specs",
        // M20 — account security
        "account-security",
        "admin-security",
        // M21 — admin-panel enablement
        "admin-navigation",
        "admin-search",
        "admin-saved-views",
        "admin-bulk",
        // M22 — case engine
        "cases",
        "admin-cases",
        // M23 — white-label feature toggles
        "admin-features",
        "config",
        // M24 — UGC & moderation
        "ugc",
        "admin-ugc",
        "profiles",
      ]),
    );
  });

  it("documents the key route paths", () => {
    const paths = Object.keys(spec.paths);
    expect(paths).toEqual(
      expect.arrayContaining([
        "/health",
        "/auth/otp/request",
        "/auth/otp/verify",
        "/auth/google",
        "/auth/refresh",
        "/auth/logout",
        "/auth/logout-all",
        "/auth/me",
        "/me/profile",
        "/me/addresses/",
        "/newsletter/subscribe",
        "/newsletter/confirm/{token}",
        // M3 — media, editor upload, form file upload, reference data
        "/admin/media/",
        "/admin/media/editor",
        "/media/{assetId}/{variant}",
        "/forms/{slug}/upload/{fieldKey}",
        "/reference/countries",
        "/reference/countries/{code}/provinces",
        // M4 — admin user management + site settings
        "/admin/users/",
        "/admin/users/{id}",
        "/admin/users/{id}/deactivate",
        "/admin/users/{id}/addresses",
        "/admin/settings/",
        "/admin/settings/{key}",
        "/settings/",
        // M43 — the generic report engine. The two bespoke M29 routes it
        // replaced are gone: every report, including tax and sales, is served
        // by this pair.
        "/admin/reports/",
        "/admin/reports/{key}",
        "/admin/reports/runs/{id}",
        // M5 — cart + coupons
        "/cart/",
        "/cart/lines",
        "/cart/lines/{productId}",
        "/cart/reserve",
        "/cart/coupon",
        "/admin/coupons/",
        "/admin/coupons/{id}",
        // M6 — shipping, checkout, orders, admin orders, webhook
        "/shipping/offers",
        "/admin/shipping/zones",
        "/admin/shipping/methods",
        "/admin/shipping/rates",
        "/checkout/",
        "/checkout/{orderId}/pay",
        "/me/orders/",
        "/me/orders/{id}",
        "/me/orders/{id}/cancel",
        "/me/orders/{id}/withdraw",
        "/me/orders/{id}/invoice",
        "/orders/lookup",
        "/admin/orders/",
        "/admin/orders/{id}",
        "/admin/orders/{id}/status",
        "/admin/orders/{id}/refund",
        "/webhooks/stripe",
        // M7 — leads & newsletter
        "/admin/submissions/{id}/status",
        "/newsletter/unsubscribe/{token}",
        "/admin/newsletter/subscribers",
        "/admin/newsletter/subscribers/export",
        // M8 — SEO data layer
        "/seo/site",
        "/seo/sitemap",
        "/seo/robots",
        // M9 — ops & hardening
        "/health/ready",
        "/admin/me",
        "/admin/users/{id}/roles",
        // M11 — notifications admin
        "/admin/notifications/channels/",
        "/admin/notifications/channels/{id}",
        "/admin/notifications/events/",
        "/admin/notifications/events/{key}",
        "/admin/notifications/events/{key}/channels/{channelKind}",
        "/admin/notifications/events/{key}/templates/{channelKind}",
        // M12 — menu management
        "/admin/menus/",
        "/admin/menus/{id}",
        "/admin/menus/{id}/items",
        "/admin/menus/{id}/items/{itemId}",
        "/admin/menus/{id}/items/reorder",
        "/menus/",
        "/menus/{slug}",
        // M13 — taxonomy
        "/admin/taxonomies/",
        "/admin/taxonomies/{id}",
        "/admin/taxonomies/{id}/terms",
        "/admin/taxonomies/{id}/terms/{termId}",
        "/admin/taxonomies/{id}/terms/reorder",
        "/taxonomies/{key}",
        "/taxonomies/{key}/terms/{slug}",
        // M14 — content relations
        "/content/{typeKey}/{slug}/page",
        "/content/{typeKey}/{slug}/reverse/{relationKey}",
        "/content/{typeKey}/{slug}/breadcrumb",
        "/admin/entries/{id}/effective",
        // M15 — specs
        "/admin/spec-forms/",
        "/admin/spec-forms/{id}",
        "/admin/spec-forms/{id}/groups",
        "/admin/spec-forms/{id}/groups/{groupId}/keys",
        "/admin/entries/{id}/specs",
        "/content/{typeKey}/{slug}/specs",
        "/content/{typeKey}/specs/compare",
        // M16 — content workflow
        "/admin/entries/{id}/versions",
        "/admin/entries/{id}/versions/{versionId}",
        "/admin/entries/{id}/versions/{versionId}/rollback",
        "/admin/entries/{id}/schedule",
        "/admin/entries/{id}/preview-token",
        "/content/{typeKey}/{slug}/preview",
        // M17 — unified search
        "/search/",
        // M18 — media albums & gated downloads
        "/content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download",
        "/content/{typeKey}/{slug}/albums/{fieldKey}/lead",
        // M19 — admin dashboard & widgets
        "/admin/dashboard/",
        "/admin/dashboard/widgets",
        "/admin/dashboard/widgets/{key}",
        "/admin/dashboard/layout",
        // M20 — account security
        "/auth/2fa",
        "/auth/2fa/webauthn/options",
        "/me/security/2fa",
        "/me/security/2fa/setup",
        "/me/security/2fa/enable",
        "/me/security/login-history",
        "/me/security/sessions",
        "/me/security/sessions/{id}",
        "/me/security/webauthn",
        "/me/security/trusted-devices",
        "/me/security/step-up",
        "/admin/security/login-attempts",
        // M24 — UGC & moderation
        "/content/{typeKey}/{slug}/ugc-form",
        "/content/{typeKey}/{slug}/comments",
        "/content/{typeKey}/{slug}/reviews",
        "/me/ugc/",
        "/me/ugc/{id}",
        "/ugc/{id}/react",
        "/ugc/{id}/report",
        "/admin/ugc/",
        "/admin/ugc/{id}/moderate",
        "/admin/ugc/{id}/reply",
        "/me/profile/public",
        "/profiles/{handle}",
        // M28 — multilingual content: by-url read (D5) + the unified admin
        // translation surface + coverage (T28.9).
        "/content/{typeKey}/by-url/{urlEncode}",
        "/admin/i18n/translatable/{entityType}/{id}",
        "/admin/i18n/coverage",
        // sale rules: the self-describing commerce form (M29 T29.4).
        "/admin/content-types/{key}/sale-rules",
        "/admin/content-types/{key}/sale-rules/preview",
        // currencies as data (M29 T29.5).
        "/admin/currencies/",
        "/admin/currencies/{code}",
        "/admin/currencies/{code}/rates",
        // tax as data (M29 T29.6).
        "/admin/tax/classes",
        "/admin/tax/zones",
        "/admin/tax/rates",
        "/admin/tax/resolve",
      ]),
    );
  });

  it("documents the M29 sale-rules surface (descriptor, partial write, dry-run preview)", () => {
    const read = spec.paths["/admin/content-types/{key}/sale-rules"]?.get;
    expect(read?.security).toEqual(SESSION_SECURED);
    // The descriptor's panels/fields must be enumerated, or Fastify strips them.
    const panels = read?.responses?.["200"]?.content?.["application/json"]?.schema?.properties
      ?.panels as { items?: { properties?: Record<string, unknown> } } | undefined;
    expect(panels?.items?.properties?.fields).toBeDefined();

    const write = spec.paths["/admin/content-types/{key}/sale-rules"]?.put;
    expect(write?.responses?.["409"]).toBeDefined(); // stale-write guard
    expect(write?.responses?.["422"]).toBeDefined(); // per-field rule validation

    const preview = spec.paths["/admin/content-types/{key}/sale-rules/preview"]?.post;
    expect(preview?.security).toEqual(SESSION_SECURED);
    expect(preview?.responses?.["200"]).toBeDefined();
  });

  it("documents the M28 i18n content contract (by-url read + unified translate surface)", () => {
    const byUrl = spec.paths["/content/{typeKey}/by-url/{urlEncode}"]?.get;
    expect(byUrl).toBeDefined();
    expect(byUrl?.security).toBeUndefined(); // public read
    // Locale-scoped whole-page reads carry the 404 (missing-locale) contract (D2).
    expect(spec.paths["/content/{typeKey}/{slug}"]?.get?.responses?.["404"]).toBeDefined();
    const translate = spec.paths["/admin/i18n/translatable/{entityType}/{id}"]?.put;
    expect(translate?.security).toEqual(SESSION_SECURED);
    expect(translate?.responses?.["422"]).toBeDefined();
  });

  it("documents the UGC surface posture (admin cookie-secured, public reads tokenless)", () => {
    const moderate = spec.paths["/admin/ugc/{id}/moderate"]?.patch;
    expect(moderate?.security).toEqual(SESSION_SECURED);
    expect(moderate?.responses?.["403"]).toBeDefined();
    const reviews = spec.paths["/content/{typeKey}/{slug}/reviews"]?.get;
    expect(reviews?.security).toBeUndefined(); // public read
    const profile = spec.paths["/profiles/{handle}"]?.get;
    expect(profile?.responses?.["404"]).toBeDefined();
  });

  it("documents the M19 dashboard endpoints as admin cookie-secured", () => {
    const board = spec.paths["/admin/dashboard/"]?.get;
    expect(board).toBeDefined();
    expect(board?.security).toEqual(SESSION_SECURED);
    expect(board?.responses?.["401"]).toBeDefined();
    const catalog = spec.paths["/admin/dashboard/widgets"]?.get;
    expect(catalog?.security).toEqual(SESSION_SECURED);
    const save = spec.paths["/admin/dashboard/layout"]?.put;
    expect(save).toBeDefined();
    expect(save?.security).toEqual(SESSION_SECURED);
    expect(save?.responses?.["400"]).toBeDefined();
    const single = spec.paths["/admin/dashboard/widgets/{key}"]?.get;
    expect(single?.responses?.["404"]).toBeDefined();
  });

  it("documents the M18 gated album download + lead paths (tokenless, 410/404)", () => {
    const dl = spec.paths["/content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download"]?.get;
    expect(dl).toBeDefined();
    expect(dl?.security).toBeUndefined(); // tokenless/public (access enforced in-handler)
    expect(dl?.responses?.["404"]).toBeDefined();
    const lead = spec.paths["/content/{typeKey}/{slug}/albums/{fieldKey}/lead"]?.post;
    expect(lead).toBeDefined();
    expect(lead?.security).toBeUndefined();
    expect(lead?.responses?.["400"]).toBeDefined();
  });

  it("documents the media upload's validation (422) and content-list filter", () => {
    expect(spec.paths["/admin/media/"]?.post?.responses?.["422"]).toBeDefined();
    const listOp = spec.paths["/content/{typeKey}"]?.get;
    const params = (listOp?.parameters ?? []) as { name: string }[];
    expect(params.some((p) => p.name === "filter")).toBe(true);
    // M13 — taxonomy classification filter on the public content list
    for (const name of ["terms", "termMode", "includeSubtree"]) {
      expect(
        params.some((p) => p.name === name),
        `list should document ?${name}`,
      ).toBe(true);
    }
    // M17 — the public list gains a full-text ?q parameter
    expect(params.some((p) => p.name === "q")).toBe(true);
  });

  it("documents the M17 search tag + endpoint (tokenless, required q, 400)", () => {
    expect(spec.tags.map((t) => t.name)).toContain("search");
    const op = spec.paths["/search/"]?.get;
    expect(op).toBeDefined();
    expect(op?.security).toBeUndefined(); // tokenless/public
    expect(op?.responses?.["400"]).toBeDefined();
    const params = (op?.parameters ?? []) as { name: string; required?: boolean }[];
    expect(params.find((p) => p.name === "q")?.required).toBe(true);
    expect(params.some((p) => p.name === "types")).toBe(true);
  });

  it("documents the M20 security surface with the right posture", () => {
    // POST /auth/2fa is the tokenless challenge-redemption step (no cookie yet).
    const twofa = spec.paths["/auth/2fa"]?.post;
    expect(twofa).toBeDefined();
    expect(twofa?.security).toBeUndefined();
    expect(twofa?.responses?.["401"]).toBeDefined();

    // Self-service 2FA is cookie-secured (any authenticated user).
    const setup = spec.paths["/me/security/2fa/setup"]?.post;
    expect(setup?.security).toEqual(SESSION_SECURED);
    const sessions = spec.paths["/me/security/sessions"]?.get;
    expect(sessions?.security).toEqual(SESSION_SECURED);

    // The org-wide login-attempt log is admin cookie-secured (audit:read).
    const log = spec.paths["/admin/security/login-attempts"]?.get;
    expect(log).toBeDefined();
    expect(log?.security).toEqual(SESSION_SECURED);
    expect(log?.responses?.["401"]).toBeDefined();
  });

  it("documents the M21 admin-panel surface (all cookie-secured)", () => {
    const nav = spec.paths["/admin/navigation/"]?.get;
    expect(nav?.security).toEqual(SESSION_SECURED);
    const prefs = spec.paths["/admin/navigation/preferences"]?.put;
    expect(prefs?.security).toEqual(SESSION_SECURED);

    // Admin search is a DISTINCT tag from the public `search`.
    const search = spec.paths["/admin/search/"]?.get;
    expect(search?.security).toEqual(SESSION_SECURED);
    expect(search?.tags).toContain("admin-search");
    expect(search?.tags).not.toContain("search");

    const views = spec.paths["/admin/saved-views/"]?.get;
    expect(views?.security).toEqual(SESSION_SECURED);
    const bulk = spec.paths["/admin/bulk/{resource}"]?.post;
    expect(bulk?.security).toEqual(SESSION_SECURED);
    expect(bulk?.responses?.["400"]).toBeDefined();
  });

  it("documents the M22 case engine (own-scoped + capability + signed-download posture)", () => {
    // Customer surface is cookie-secured.
    const create = spec.paths["/me/cases/"]?.post;
    expect(create?.security).toEqual(SESSION_SECURED);
    expect(create?.tags).toContain("cases");
    expect(create?.responses?.["422"]).toBeDefined(); // bad dynamic data → 422

    // Admin CRM is cookie-secured and enforces the config-guarded transition (409).
    const list = spec.paths["/admin/cases/"]?.get;
    expect(list?.security).toEqual(SESSION_SECURED);
    expect(list?.tags).toContain("admin-cases");
    const status = spec.paths["/admin/cases/{id}/status"]?.patch;
    expect(status?.security).toEqual(SESSION_SECURED);
    expect(status?.responses?.["409"]).toBeDefined();

    // The signed single-use download requires a token → 400 without one, 410 on reuse.
    const dl = spec.paths["/admin/cases/{id}/documents/{docId}/download"]?.get;
    expect(dl?.responses?.["400"]).toBeDefined();
    expect(dl?.responses?.["410"]).toBeDefined();

    // Public tracking + case-form are unauthenticated (guest-facing).
    expect(spec.paths["/cases/track"]?.post?.security).toBeUndefined();
    expect(spec.paths["/content/{typeKey}/{slug}/case-form"]?.get?.security).toBeUndefined();
  });

  it("documents the M23 white-label surface (feature toggles cookie-secured, config public)", () => {
    // Feature management is cookie-secured (features:manage) and enforces the 409 integrity guard.
    const list = spec.paths["/admin/features/"]?.get;
    expect(list?.security).toEqual(SESSION_SECURED);
    expect(list?.tags).toContain("admin-features");
    const toggle = spec.paths["/admin/features/{key}"]?.patch;
    expect(toggle?.security).toEqual(SESSION_SECURED);
    expect(toggle?.responses?.["409"]).toBeDefined();

    // The public bootstrap is unauthenticated.
    const config = spec.paths["/config/"]?.get;
    expect(config?.tags).toContain("config");
    expect(config?.security).toBeUndefined();
  });

  it("documents the M26 developer-tier fields on GET /admin/auth/me", () => {
    const me = resolvedOperation("/admin/auth/me", "get") as {
      responses?: Record<string, unknown>;
    };
    const schema = (
      me?.responses?.["200"] as {
        content?: { "application/json"?: { schema?: { properties?: Record<string, unknown> } } };
      }
    )?.content?.["application/json"]?.schema;
    const adminProps = (schema?.properties?.admin as { properties?: Record<string, unknown> })
      ?.properties;
    expect(adminProps).toBeDefined();
    // The capability tier is surfaced so the panel can show/hide developer-only UI.
    expect(adminProps?.roles).toBeDefined();
    expect(adminProps?.capabilities).toBeDefined();
    expect(adminProps?.isDeveloper).toBeDefined();
  });

  it("documents the M27 i18n contract (locale negotiation + /me locale fields)", () => {
    // The negotiation chain + Content-Language posture live in the API description.
    const desc = spec.info.description ?? "";
    expect(desc).toMatch(/\?locale/);
    expect(desc).toMatch(/Content-Language/);
    expect(desc).toMatch(/preferredLocale/);

    // /me exposes the locale contract fields (T27.10).
    const me = spec.paths["/me/profile"]?.get as { responses?: Record<string, unknown> };
    const profileProps = (
      (
        me?.responses?.["200"] as {
          content?: { "application/json"?: { schema?: { properties?: Record<string, unknown> } } };
        }
      )?.content?.["application/json"]?.schema?.properties?.profile as {
        properties?: Record<string, unknown>;
      }
    )?.properties;
    expect(profileProps?.preferredLocale).toBeDefined();
    expect(profileProps?.effectiveLocale).toBeDefined();
    expect(profileProps?.direction).toBeDefined();

    // /admin/auth/me additionally exposes panelLocale.
    const adminMe = resolvedOperation("/admin/auth/me", "get") as {
      responses?: Record<string, unknown>;
    };
    const adminProps = (
      (
        adminMe?.responses?.["200"] as {
          content?: { "application/json"?: { schema?: { properties?: Record<string, unknown> } } };
        }
      )?.content?.["application/json"]?.schema?.properties?.admin as {
        properties?: Record<string, unknown>;
      }
    )?.properties;
    expect(adminProps?.panelLocale).toBeDefined();
    expect(adminProps?.effectiveLocale).toBeDefined();
  });
});

describe("OpenAPI spec — security & errors", () => {
  const protectedOps: [string, string][] = [
    ["/auth/me", "get"],
    ["/auth/logout-all", "post"],
    ["/me/profile", "get"],
    ["/me/profile", "patch"],
    ["/me/addresses/", "get"],
    // M9 — the RBAC surface
    ["/admin/me", "get"],
    ["/admin/users/{id}/roles", "put"],
    // M11 — notifications admin
    ["/admin/notifications/channels/", "get"],
    ["/admin/notifications/events/", "get"],
    // M12 — menu management
    ["/admin/menus/", "get"],
    ["/admin/menus/{id}/items", "post"],
    ["/admin/menus/{id}/items/reorder", "patch"],
    // M13 — taxonomy
    ["/admin/taxonomies/", "get"],
    ["/admin/taxonomies/{id}/terms", "post"],
    ["/admin/taxonomies/{id}/terms/reorder", "patch"],
    // M14 — content relations (admin inheritance view)
    ["/admin/entries/{id}/effective", "get"],
    // M15 — specs (admin templates + entry fill)
    ["/admin/spec-forms/", "get"],
    ["/admin/spec-forms/{id}/groups", "post"],
    ["/admin/entries/{id}/specs", "put"],
    // M16 — content workflow
    ["/admin/entries/{id}/versions", "get"],
    ["/admin/entries/{id}/schedule", "patch"],
    ["/admin/entries/{id}/preview-token", "post"],
    // M19 — admin dashboard
    ["/admin/dashboard/", "get"],
    ["/admin/dashboard/widgets", "get"],
    ["/admin/dashboard/layout", "put"],
  ];

  it("marks every protected route as secured by the session, cookie or bearer", () => {
    for (const [path, method] of protectedOps) {
      const op = spec.paths[path]?.[method];
      expect(op?.security, `${method.toUpperCase()} ${path} should be secured`).toEqual(
        SESSION_SECURED,
      );
    }
  });

  it("does NOT secure public routes", () => {
    expect(spec.paths["/health"]?.get?.security).toBeUndefined();
    expect(spec.paths["/health/ready"]?.get?.security).toBeUndefined();
    expect(spec.paths["/auth/otp/request"]?.post?.security).toBeUndefined();
    expect(spec.paths["/newsletter/subscribe"]?.post?.security).toBeUndefined();
    // M12 — public menu reads are tokenless
    expect(spec.paths["/menus/{slug}"]?.get?.security).toBeUndefined();
    expect(spec.paths["/menus/"]?.get?.security).toBeUndefined();
    // M13 — public taxonomy reads are tokenless
    expect(spec.paths["/taxonomies/{key}"]?.get?.security).toBeUndefined();
    expect(spec.paths["/taxonomies/{key}/terms/{slug}"]?.get?.security).toBeUndefined();
    // M14 — public composed reads are tokenless
    expect(spec.paths["/content/{typeKey}/{slug}/page"]?.get?.security).toBeUndefined();
    expect(spec.paths["/content/{typeKey}/{slug}/breadcrumb"]?.get?.security).toBeUndefined();
    // M15 — public spec sheet + compare are tokenless
    expect(spec.paths["/content/{typeKey}/{slug}/specs"]?.get?.security).toBeUndefined();
    expect(spec.paths["/content/{typeKey}/specs/compare"]?.get?.security).toBeUndefined();
    // M16 — preview is token-gated, not cookie-secured
    expect(spec.paths["/content/{typeKey}/{slug}/preview"]?.get?.security).toBeUndefined();
    // M17 — unified search is public
    expect(spec.paths["/search/"]?.get?.security).toBeUndefined();
  });

  it("documents the readiness probe's 503 dependency-down response", () => {
    expect(spec.paths["/health/ready"]?.get?.responses?.["200"]).toBeDefined();
    expect(spec.paths["/health/ready"]?.get?.responses?.["503"]).toBeDefined();
  });

  it("documents error responses via the shared component", () => {
    expect(spec.paths["/auth/me"]?.get?.responses?.["401"]).toBeDefined();
    expect(spec.paths["/me/addresses/{id}"]?.patch?.responses?.["404"]).toBeDefined();
    expect(spec.paths["/newsletter/subscribe"]?.post?.responses?.["429"]).toBeDefined();
  });

  it("declares 403 on every secured admin operation, which its guard answers", () => {
    // `authenticateAdmin` answers 403 to a signed-in account that is not an
    // administrator, and to a session signed in with a password somebody else
    // set (IDEA-71.1). Ten export routes declared 401 and not 403 until M71,
    // and no rule said they had to.
    const undeclared: string[] = [];
    for (const [path, methods] of Object.entries(spec.paths)) {
      if (!path.startsWith("/admin/")) continue;
      for (const [method, op] of Object.entries(methods)) {
        if (op.security?.some((scheme) => scheme.cookieAuth) && !op.responses?.["403"]) {
          undeclared.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
    expect(undeclared).toEqual([]);
  });

  it("gives every operation a summary", () => {
    for (const [path, methods] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        expect(op.summary, `${method.toUpperCase()} ${path} should have a summary`).toBeTruthy();
      }
    }
  });

  it("provides request-body examples for try-it-out", () => {
    const reqBody = spec.paths["/auth/otp/request"]?.post?.requestBody as
      { content?: { "application/json"?: { example?: { email?: string } } } } | undefined;
    expect(reqBody?.content?.["application/json"]?.example?.email).toBe("vip@example.com");
  });
});
