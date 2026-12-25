import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The anonymous reads a service client's `X-Service-Key` counts against the
 * client (#286), pinned by name.
 *
 * The rule is derived (an anonymous GET at the default tier, not a browser's
 * link), so a new public read joins the list by itself. That is the point of a
 * pin: the day a route joins, somebody looks at it and says it is a page a
 * shop's server renders for its visitors, not a link a browser follows (a
 * gateway's return, an emailed token, a preview), which must stay keyed by the
 * address at the anonymous number.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");

const SERVICE_READ_ROUTES = [
  "/",
  "/cart/",
  "/cart/shipping-quote",
  "/catalog/brands",
  "/catalog/brands/{slug}",
  "/catalog/collections",
  "/catalog/collections/{slug}",
  "/catalog/facets",
  "/catalog/products",
  "/catalog/products/{slug}",
  "/catalog/products/{slug}/variant",
  // The shop's search box, rendered by its server as the grid is.
  "/catalog/suggest",
  "/checkout/payment-methods",
  "/collections/{key}",
  "/config/",
  "/content/singletons/{key}",
  "/content/{typeKey}",
  "/content/{typeKey}/by-url/{urlEncode}",
  "/content/{typeKey}/filters",
  "/content/{typeKey}/specs/compare",
  "/content/{typeKey}/{slug}",
  "/content/{typeKey}/{slug}/breadcrumb",
  "/content/{typeKey}/{slug}/case-form",
  "/content/{typeKey}/{slug}/comments",
  "/content/{typeKey}/{slug}/page",
  "/content/{typeKey}/{slug}/related",
  "/content/{typeKey}/{slug}/reverse/{relationKey}",
  "/content/{typeKey}/{slug}/reviews",
  "/content/{typeKey}/{slug}/specs",
  "/content/{typeKey}/{slug}/ugc-form",
  "/documents/{key}",
  "/forms/{slug}",
  "/media/{assetId}",
  "/media/{assetId}/{variant}",
  "/membership/plans",
  "/menus/",
  "/menus/{slug}",
  "/payments/methods",
  "/profiles/{handle}",
  "/reference/countries",
  "/reference/countries/{code}/provinces",
  "/reference/divisions",
  "/reference/divisions/search",
  "/reference/divisions/{id}",
  "/s/{key}",
  "/search/",
  "/seo/canonical",
  "/seo/robots",
  "/seo/site",
  "/seo/sitemap",
  "/seo/sitemap-{locale}-{index}.xml",
  "/seo/sitemap.html",
  "/seo/sitemap.xml",
  "/settings/",
  "/shipping/offers",
  "/taxonomies/{key}",
  "/taxonomies/{key}/terms/{slug}",
  "/wallet/top-up-products",
];

describe("the reads a service client's key counts against it (#286)", () => {
  let app: FastifyInstance;
  let marked: string[];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    const spec = app.swagger() as unknown as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    marked = Object.entries(spec.paths)
      .filter(([, operations]) => operations.get?.["x-rate-limit-service-read"] === true)
      .map(([path]) => path)
      .sort();
  });
  afterAll(async () => app?.close());

  it("🔒 are these, and a new one is a decision", () => {
    expect(
      marked,
      "the anonymous reads a service key counts against its client changed. A page a shop's " +
        "server renders goes in SERVICE_READ_ROUTES; a link a browser follows goes in " +
        "NOT_SERVICE_READ in src/plugins/rateLimit.plugin.ts.",
    ).toEqual([...SERVICE_READ_ROUTES].sort());
  });

  it("🔒 hold no browser's link: a gateway's return, a token, a preview, a sign-in, a guest's ticket, a probe", () => {
    const links = marked.filter((path) =>
      /^\/auth\/|^\/payments\/(return|redirect)\/|^\/checkout\/return\/|^\/newsletter\/|^\/helpdesk\/guest\/|^\/media\/private\/|\{token\}|\/preview$|^\/(health|metrics)$/.test(
        path,
      ),
    );
    expect(links).toEqual([]);
  });
});
