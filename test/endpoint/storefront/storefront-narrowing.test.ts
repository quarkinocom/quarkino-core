import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/**
 * A storefront sees its own shop (#1106 AC6, AC7, AC9).
 *
 * Two organisations, alpha and beta, each publish their own rows beside the
 * root's. Every read below is made three ways — with alpha's key, with beta's,
 * and with none — because each answer only means something next to the other
 * two: a narrowing that returned nothing would pass "beta's row is absent" on
 * its own, and the keyless read is what AC3 promises has not changed.
 *
 * The narrowing is presentation rather than secrecy (published content is
 * public), so another shop's row is the same 404 as a row that does not exist.
 *
 * The Redis double is wired in because the page, taxonomy and key resolutions
 * are cached: a cache keyed without the storefront would pass every test run
 * against a cache that is always empty.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { makeCoupon } = await import("../../helpers/coupons.js");
const { catalogFixture } = await import("../../fixtures/catalog.js");
const { baseCurrency } = await import("../../../src/services/currency/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { catalogIds, publishedProduct } = await import("../public/_catalog-fixtures.js");
const { seedShop, makeProduct } = await import("../cart/_fixtures.js");
const { STOREFRONT_URL_KEY } = await import("../../../src/services/settings/storefront-url.js");
const { generateStorefrontKey } =
  await import("../../../src/services/organization/storefront-key.service.js");
const { SERIAL_VERIFICATION_ENABLED_KEY } =
  await import("../../../src/services/inventory/verification.js");
const { ensureImplicitUnit } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");
const { receiveItem } = await import("../../../src/services/inventory/items.js");
const qr = await import("../../../src/services/seo/short-link-qr.js");

let app: FastifyInstance;
let addresses = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  vi.clearAllMocks();
});

const uid = () => Math.random().toString(36).slice(2, 10);

interface Shop {
  id: string;
  key: string;
  /** The `x-storefront-key` value. */
  storefront: string;
}

async function shop(name: string): Promise<Shop> {
  const organization = await prisma.organization.create({
    data: { key: `${name}-${uid()}`, name },
  });
  const key = await prisma.storefrontKey.create({
    data: { organizationId: organization.id, key: generateStorefrontKey(), label: name },
  });
  return { id: organization.id, key: organization.key, storefront: key.key };
}

/** A public request, as `shop`'s storefront or — with no shop — as today. */
function get(url: string, from?: Shop | null, headers: Record<string, string> = {}) {
  return app.inject({
    method: "GET",
    url,
    // Search and a few other public reads are rate-limited per address.
    remoteAddress: `10.61.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`,
    headers: { ...headers, ...(from ? { "x-storefront-key": from.storefront } : {}) },
  });
}

const json = <T>(res: LightMyRequestResponse) => res.json() as T;

/** Move a row the fixture wrote at root into `organizationId`. */
const into = (entryId: string, organizationId: string) =>
  prisma.entry.update({ where: { id: entryId }, data: { organizationId } });

// ─────────────────────────────────────────────────────────────────────────────
describe("the catalogue (AC7)", () => {
  beforeEach(async () => {
    await catalogFixture();
    await syncReference(baseCurrency);
    await bustCurrencyCache();
  });

  async function world() {
    const ids = await catalogIds();
    const [alpha, beta] = [await shop("alpha"), await shop("beta")];
    const rootBag = await publishedProduct(ids, { slug: `root-bag-${uid()}` });
    const alphaBag = await into(
      (await publishedProduct(ids, { slug: `alpha-bag-${uid()}` })).id,
      alpha.id,
    );
    const betaBag = await into(
      (await publishedProduct(ids, { slug: `beta-bag-${uid()}` })).id,
      beta.id,
    );
    return { alpha, beta, rootBag, alphaBag, betaBag };
  }

  const slugs = (res: LightMyRequestResponse) =>
    json<{ products: { slug: string }[] }>(res)
      .products.map((card) => card.slug)
      .sort();

  it("a product listing is the shop's own; with no key, the whole instance's as before", async () => {
    const w = await world();

    expect(slugs(await get("/catalog/products", w.alpha))).toEqual([w.alphaBag.slug]);
    expect(slugs(await get("/catalog/products", w.beta))).toEqual([w.betaBag.slug]);
    expect(slugs(await get("/catalog/products"))).toEqual(
      [w.rootBag.slug, w.alphaBag.slug, w.betaBag.slug].sort(),
    );
  });

  it("another shop's product is the same 404 as one that does not exist", async () => {
    const w = await world();

    const foreign = await get(`/catalog/products/${w.betaBag.slug}`, w.alpha);
    const missing = await get(`/catalog/products/no-such-${uid()}`, w.alpha);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toEqual(missing.json());

    expect((await get(`/catalog/products/${w.betaBag.slug}`, w.beta)).statusCode).toBe(200);
    expect((await get(`/catalog/products/${w.betaBag.slug}`)).statusCode).toBe(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("content, its page and search (AC7)", () => {
  async function world() {
    const bodyKey = `body_${uid()}`;
    const body = await prisma.contentFieldDefinition.create({
      data: { key: bodyKey, label: "Body", type: "TEXTAREA" },
    });
    const typeKey = `article-${uid()}`;
    const type = await prisma.contentType.create({
      data: {
        key: typeKey,
        name: "Article",
        kind: "COLLECTION",
        isRoutable: true,
        searchable: true,
        fields: { create: [{ fieldId: body.id, sortOrder: 0 }] },
      },
    });
    const entry = (title: string, organizationId?: string) =>
      prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title,
          slug: `${title.toLowerCase().replace(/\W+/g, "-")}-${uid()}`,
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: { [bodyKey]: `a sapphire set in ${title}` } as Prisma.InputJsonObject,
          ...(organizationId ? { organizationId } : {}),
        },
      });
    const [alpha, beta] = [await shop("alpha"), await shop("beta")];
    return {
      typeKey,
      alpha,
      beta,
      root: await entry("Root gold"),
      mine: await entry("Alpha platinum", alpha.id),
      theirs: await entry("Beta silver", beta.id),
    };
  }

  it("a content listing is the shop's own; with no key, the whole instance's", async () => {
    const w = await world();
    const listed = async (from?: Shop) =>
      json<{ entries: { slug: string }[] }>(await get(`/content/${w.typeKey}`, from))
        .entries.map((item) => item.slug)
        .sort();

    expect(await listed(w.alpha)).toEqual([w.mine.slug]);
    expect(await listed(w.beta)).toEqual([w.theirs.slug]);
    expect(await listed()).toEqual([w.root.slug, w.mine.slug, w.theirs.slug].sort());
  });

  it("another shop's entry is a 404, and its own is a 200", async () => {
    const w = await world();

    const foreign = await get(`/content/${w.typeKey}/${w.theirs.slug}`, w.alpha);
    const missing = await get(`/content/${w.typeKey}/no-such-${uid()}`, w.alpha);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toEqual(missing.json());
    expect((await get(`/content/${w.typeKey}/${w.theirs.slug}`, w.beta)).statusCode).toBe(200);
    expect((await get(`/content/${w.typeKey}/${w.theirs.slug}`)).statusCode).toBe(200);
  });

  it("🔴 the composed page is cached per storefront — beta's read does not answer alpha", async () => {
    const w = await world();
    const page = `/content/${w.typeKey}/${w.theirs.slug}/page`;

    // Beta reads first, so the cache HOLDS the page when alpha asks. A key
    // that left the storefront out would hand alpha beta's cached rendering.
    expect((await get(page, w.beta)).statusCode).toBe(200);
    expect((await get(page, w.alpha)).statusCode).toBe(404);
    expect((await get(page)).statusCode).toBe(200);
  });

  it("search finds the shop's own entries only", async () => {
    const w = await world();
    const found = async (from?: Shop) =>
      json<{ results: { slug: string }[]; total: number }>(await get("/search?q=sapphire", from));

    const alpha = await found(w.alpha);
    expect(alpha.results.map((r) => r.slug)).toEqual([w.mine.slug]);
    // `total` and the page describe the same set.
    expect(alpha.total).toBe(1);
    expect((await found()).total).toBe(3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("the shared vocabulary counts and lists the shop's entries", () => {
  it("a term's page lists the shop's entries, and the tree counts agree with it", async () => {
    const [alpha, beta] = [await shop("alpha"), await shop("beta")];
    const type = await prisma.contentType.create({
      data: { key: `stone-${uid()}`, name: "Stone", kind: "COLLECTION", isRoutable: true },
    });
    const taxonomy = await prisma.taxonomy.create({ data: { key: `cut-${uid()}`, name: "Cut" } });
    const term = await prisma.term.create({
      data: { taxonomyId: taxonomy.id, name: "Brilliant", slug: `brilliant-${uid()}` },
    });
    const tagged = async (organizationId: string) => {
      const row = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "Stone",
          slug: `stone-${uid()}`,
          status: "PUBLISHED",
          publishedAt: new Date(),
          organizationId,
          data: {},
        },
      });
      await prisma.entryTerm.create({ data: { entryId: row.id, termId: term.id } });
      return row;
    };
    const mine = await tagged(alpha.id);
    await tagged(beta.id);
    await tagged(beta.id);

    const pageOf = async (from?: Shop) =>
      json<{ entries: { id: string }[]; total: number; term: { count: number } }>(
        await get(`/taxonomies/${taxonomy.key}/terms/${term.slug}`, from),
      );
    const alphaPage = await pageOf(alpha);
    expect(alphaPage.entries.map((e) => e.id)).toEqual([mine.id]);
    expect(alphaPage).toMatchObject({ total: 1, term: { count: 1 } });
    // Read after alpha, so a cache keyed without the storefront would answer 1.
    expect(await pageOf(beta)).toMatchObject({ total: 2, term: { count: 2 } });
    expect(await pageOf()).toMatchObject({ total: 3, term: { count: 3 } });

    const countIn = async (from?: Shop) =>
      json<{ terms: { slug: string; count: number }[] }>(
        await get(`/taxonomies/${taxonomy.key}`, from),
      ).terms.find((node) => node.slug === term.slug)?.count;
    expect(await countIn(alpha)).toBe(1);
    expect(await countIn(beta)).toBe(2);
    expect(await countIn()).toBe(3);
  });

  it("a rail key names the shop's own rail; with no key, the root's", async () => {
    const alpha = await shop("alpha");
    const key = `rail-${uid()}`;
    await prisma.collection.create({ data: { key, title: "Root rail", purpose: "root" } });
    await prisma.collection.create({
      data: { key, title: "Alpha rail", purpose: "alpha", organizationId: alpha.id },
    });

    const titleOf = async (from?: Shop) =>
      json<{ collection: { title: string } }>(await get(`/collections/${key}`, from)).collection
        .title;
    expect(await titleOf(alpha)).toBe("Alpha rail");
    expect(await titleOf()).toBe("Root rail");
  });

  it("a shop recommends its own entries, though readers read across shops", async () => {
    const [alpha, beta] = [await shop("alpha"), await shop("beta")];
    const type = await prisma.contentType.create({
      data: { key: `note-${uid()}`, name: "Note", kind: "COLLECTION", isRoutable: true },
    });
    const note = (organizationId: string) =>
      prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "Note",
          slug: `note-${uid()}`,
          status: "PUBLISHED",
          publishedAt: new Date(),
          organizationId,
          data: {},
        },
      });
    const [subject, sibling, stranger] = [
      await note(alpha.id),
      await note(alpha.id),
      await note(beta.id),
    ];
    await prisma.entryRelatedEntry.createMany({
      data: [
        { entryId: subject.id, relatedId: sibling.id, support: 9 },
        { entryId: subject.id, relatedId: stranger.id, support: 12 },
      ],
    });

    const related = async (from?: Shop) =>
      json<{ related: { id: string }[] }>(
        await get(`/content/${type.key}/${subject.slug}/related`, from),
      ).related.map((row) => row.id);
    expect(await related(alpha)).toEqual([sibling.id]);
    expect(await related()).toEqual([stranger.id, sibling.id]);
    // The subject itself is alpha's, so beta's storefront does not have it.
    expect((await get(`/content/${type.key}/${subject.slug}/related`, beta)).statusCode).toBe(404);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("a key unique inside one organisation is looked up in the storefront's", () => {
  it("a plan shelf is the shop's own; with no key, root's as before", async () => {
    const alpha = await shop("alpha");
    const plan = async (organizationId: string, key: string) => {
      const category = await prisma.membershipPlanCategory.create({
        data: { key: `tier-${uid()}`, name: "Tier", organizationId },
      });
      return prisma.membershipPlan.create({
        data: {
          key,
          name: key,
          categoryId: category.id,
          organizationId,
          volumeType: "TIME",
          termUnit: "MONTH",
          termCount: 1,
        },
      });
    };
    await plan("org_root", "root-gold");
    await plan(alpha.id, "alpha-gold");

    const shelf = async (from?: Shop) =>
      json<{ plans: { key: string }[] }>(await get("/membership/plans", from)).plans.map(
        (p) => p.key,
      );
    expect(await shelf(alpha)).toEqual(["alpha-gold"]);
    expect(await shelf()).toEqual(["root-gold"]);
  });

  it("a serial is verified in the storefront's shop, where it is unique", async () => {
    const [alpha, beta] = [await shop("alpha"), await shop("beta")];
    await prisma.setting.create({
      data: {
        key: SERIAL_VERIFICATION_ENABLED_KEY,
        group: "commerce",
        label: "Serial verification",
        type: "BOOLEAN",
        value: true,
      },
    });
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await bustCurrencyCache();
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const piece = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "The piece",
        slug: `piece-${uid()}`,
        status: "PUBLISHED",
        organizationId: alpha.id,
        data: { availability: "in_stock", price_cents: 1000 },
      },
    });
    await prisma.stockLocation.create({
      data: { organizationId: alpha.id, key: "default", name: "Main", isDefault: true },
    });
    const unit = await ensureImplicitUnit(piece.id);
    await receiveItem({ productUnitId: unit.id, serial: "SN-ALPHA" });

    const verify = (from?: Shop) => get("/inventory/verify/SN-ALPHA", from);
    expect((await verify(alpha)).json()).toMatchObject({ serial: "SN-ALPHA" });
    // Another shop, and the instance with no key, do not hold that serial: the
    // same refusal as a serial nobody holds.
    const missing = await get("/inventory/verify/SN-NOBODY", alpha);
    expect((await verify(beta)).json()).toEqual(missing.json());
    expect((await verify()).statusCode).toBe(missing.statusCode);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("a storefront's basket is its shop's (AC6, #1076)", () => {
  beforeEach(async () => {
    await seedShop();
  });

  const cookieOf = (res: LightMyRequestResponse, from: Shop) => {
    const cookie = res.cookies.find((c) => c.name === `cart_token-${from.key}`);
    if (!cookie) throw new Error(`no cart_token-${from.key} cookie`);
    return `cart_token-${from.key}=${cookie.value}`;
  };
  const send = (
    method: "POST" | "GET",
    url: string,
    from: Shop,
    cookie: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie, "x-storefront-key": from.storefront },
      ...(payload ? { payload } : {}),
    });

  async function basket() {
    const [alpha, beta] = [await shop("alpha"), await shop("beta")];
    // A shop sells a unique piece out of its own stock location.
    for (const organizationId of [alpha.id, beta.id]) {
      await prisma.stockLocation.create({
        data: { organizationId, key: "default", name: "Main", isDefault: true },
      });
    }
    const mine = await into((await makeProduct(`alpha-${uid()}`, 100_000)).id, alpha.id);
    const theirs = await into((await makeProduct(`beta-${uid()}`, 100_000)).id, beta.id);
    const cookie = cookieOf(await get("/cart", alpha), alpha);
    return { alpha, beta, mine, theirs, cookie };
  }

  it("the cart is written in the storefront's organisation, not root's", async () => {
    const b = await basket();
    const cart = await prisma.cart.findFirstOrThrow({ where: { organizationId: b.alpha.id } });
    expect(cart.organizationId).toBe(b.alpha.id);
    expect(await prisma.cart.count()).toBe(1);
  });

  it("another shop's product cannot go in it, and its own can", async () => {
    const b = await basket();

    const foreign = await send("POST", "/cart/lines", b.alpha, b.cookie, {
      productId: b.theirs.id,
    });
    const unknown = await send("POST", "/cart/lines", b.alpha, b.cookie, {
      productId: `no-${uid()}`,
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toEqual(unknown.json());

    const own = await send("POST", "/cart/lines", b.alpha, b.cookie, { productId: b.mine.id });
    expect(own.statusCode).toBe(201);
  });

  it("🔒 the shop's own code applies on its storefront, and another shop's is an unknown code", async () => {
    const b = await basket();
    await send("POST", "/cart/lines", b.alpha, b.cookie, { productId: b.mine.id });
    const percent = (code: string, organizationId: string) =>
      makeCoupon({
        data: { code, organizationId, rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
      });
    await percent("ALPHAOWN", b.alpha.id);
    await percent("BETAOWN", b.beta.id);
    const apply = (code: string) => send("POST", "/cart/coupon", b.alpha, b.cookie, { code });

    // The positive control #1076 could not have before: a non-root shop's code
    // on that shop's basket.
    expect((await apply("ALPHAOWN")).statusCode).toBe(200);

    const foreign = await apply("BETAOWN");
    const unknown = await apply(`NOSUCH${uid().toUpperCase()}`);
    expect(foreign.statusCode).toBe(422);
    expect(foreign.body).toBe(unknown.body);
    expect(await prisma.cartCoupon.count()).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("a shop's links carry its own address (AC9)", () => {
  beforeEach(async () => {
    await prisma.setting.create({
      data: {
        key: STOREFRONT_URL_KEY,
        group: "seo",
        label: "Storefront URL",
        type: "URL",
        value: "https://instance.example",
      },
    });
  });

  const addressFor = (organizationId: string, value: string) =>
    prisma.organizationSetting.create({ data: { organizationId, key: STOREFRONT_URL_KEY, value } });

  it("a search result's link is on the storefront's own address, and the instance's without one", async () => {
    const [alpha, beta] = [await shop("alpha"), await shop("beta")];
    await addressFor(alpha.id, "https://alpha.example");
    const body = await prisma.contentFieldDefinition.create({
      data: { key: `body_${uid()}`, label: "Body", type: "TEXTAREA" },
    });
    const type = await prisma.contentType.create({
      data: {
        key: `article-${uid()}`,
        name: "Article",
        kind: "COLLECTION",
        isRoutable: true,
        searchable: true,
        fields: { create: [{ fieldId: body.id, sortOrder: 0 }] },
      },
    });
    for (const organizationId of [alpha.id, beta.id]) {
      await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "Emerald",
          slug: `emerald-${uid()}`,
          status: "PUBLISHED",
          publishedAt: new Date(),
          organizationId,
          data: { [body.key]: "an emerald" } as Prisma.InputJsonObject,
        },
      });
    }

    const origin = async (from?: Shop) => {
      const res = await get("/search?q=emerald", from);
      expect(res.statusCode, res.body).toBe(200);
      return new URL(json<{ results: { url: string }[] }>(res).results[0]!.url).origin;
    };
    expect(await origin(alpha)).toBe("https://alpha.example");
    // Beta set nothing, so it inherits the instance's — as every caller did before.
    expect(await origin(beta)).toBe("https://instance.example");
  });

  it("a short link's QR code carries the LINK's shop address, not the operator's", async () => {
    const alpha = await shop("alpha");
    await addressFor(alpha.id, "https://alpha.example");
    // Acting at ROOT with reach over every organisation: the operator's own
    // address is the instance's, so only the link's shop can produce alpha's.
    const admin = await asAdmin(app, ["content:manage@all_orgs"]);
    const link = await prisma.shortLink.create({
      data: {
        key: `k${uid()}`,
        targetType: "URL",
        targetUrl: "https://alpha.example/spring",
        organizationId: alpha.id,
      },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/links/short-links/${link.id}/qr`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    // Built by hand, not by the function under test (see short-links.test.ts).
    expect(res.body).toBe(qr.qrSvgFor(`https://alpha.example/s/${link.key}`).svg);
    expect(res.body).not.toBe(qr.qrSvgFor(`https://instance.example/s/${link.key}`).svg);
  });
});
