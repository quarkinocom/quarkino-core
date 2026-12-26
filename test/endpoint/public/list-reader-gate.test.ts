import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { createPlan, createPlanCategory } =
  await import("../../../src/services/membership/plan.service.js");
const { activate } = await import("../../../src/services/membership/subscription.service.js");
const { bustEntitlements } = await import("../../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { search } = await import("../../../src/services/search/search.service.js");
const shards = await import("../../../src/services/seo/sitemap/shards.js");
const { runDueContentSchedules } =
  await import("../../../src/services/content/content-schedule.service.js");

/**
 * #336 — every public list names, and counts, only what its reader may open.
 *
 * One shelf, one reader at a time, every list. The search, the catalogue and the
 * collections asked for the entitlement and never for the dates, and took a
 * membership of one shop for a membership of all; the public list asked for the
 * dates after the page was cut, so its total counted what it did not show.
 */

const KEY = "content.read";
const DAY = 86_400_000;

let app: FastifyInstance;
let addresses = 0;
let beta: string;
let typeId: string;
let ids: Record<keyof typeof readers, string | null>;
let readers: Record<"guest" | "outsider" | "member" | "grace" | "betaMember", string>;

const get = (url: string, cookie = "") =>
  app.inject({
    method: "GET",
    url,
    remoteAddress: `10.37.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`,
    headers: cookie ? { cookie } : {},
  });
const read = async (url: string, cookie = "") => {
  const res = await get(url, cookie);
  expect(res.statusCode, `${url}: ${res.body.slice(0, 300)}`).toBe(200);
  return res.json();
};

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  shards.resetSitemapRebuildStateForTests();
  await app.close();
});

async function planFor(organizationId: string, key: string) {
  const admin = { id: "admin_1", organizationId, orgScope: "own_org" as const };
  const categoryId = (await createPlanCategory(admin, { key: `${key}-tier`, name: "Tier" }))
    .category.id;
  return (
    await createPlan(admin, {
      key,
      name: key,
      categoryId,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 12,
      entitlements: [KEY],
    })
  ).plan.id;
}

async function makeEntry(
  contentTypeId: string,
  slug: string,
  over: Partial<Prisma.EntryUncheckedCreateInput> = {},
) {
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: slug,
      slug,
      urlEncode: slug,
      locale: "en",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(Date.now() - 30 * DAY),
      ...over,
    },
  });
}

/** One piece per way of being out of somebody's reach, all of them holding one word. */
const SHELF: [string, () => Partial<Prisma.EntryUncheckedCreateInput>][] = [
  ["open", () => ({})],
  ["opened", () => ({ data: { early_access_until: "2020-01-01" } })],
  ["early", () => ({ data: { early_access_until: "2099-01-01" } })],
  ["members", () => ({ data: { requires_entitlement: KEY } })],
  [
    "members-new",
    () => ({ data: { requires_entitlement: KEY }, publishedAt: new Date(Date.now() - DAY) }),
  ],
  ["members-early", () => ({ data: { requires_entitlement: KEY, early_access_until: "2099" } })],
  ["beta-members", () => ({ data: { requires_entitlement: KEY }, organizationId: beta })],
  ["staff-only", () => ({ visibleToRoleIds: ["a-role-nobody-here-holds"] })],
];
/** What each reader's own pages open. */
const OPENS: Record<keyof typeof readers, string[]> = {
  guest: ["open", "opened"],
  outsider: ["open", "opened"],
  member: ["members", "members-new", "open", "opened"],
  grace: ["members", "open", "opened"],
  betaMember: ["beta-members", "open", "opened"],
};
const READERS = Object.keys(OPENS) as (keyof typeof readers)[];

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  shards.resetSitemapRebuildStateForTests();
  await bustEntitlements();

  beta = (await prisma.organization.create({ data: { key: "beta-lists", name: "Beta" } })).id;
  const rootPlan = await planFor(ROOT_ORGANIZATION_ID, "gold");
  const betaPlan = await planFor(beta, "beta-gold");

  const [outsider, member, grace, betaMember] = await Promise.all([
    asUser(app),
    asUser(app),
    asUser(app),
    asUser(app),
  ]);
  await activate({ userId: member.id, planId: rootPlan, source: "PURCHASED" });
  await activate({ userId: grace.id, planId: rootPlan, source: "PURCHASED" });
  await activate({ userId: betaMember.id, planId: betaPlan, source: "PURCHASED" });
  // Lapsed five days ago, and still in grace: they keep what was published before.
  await prisma.subscription.updateMany({
    where: { userId: grace.id },
    data: {
      startsAt: new Date(Date.now() - 60 * DAY),
      endsAt: new Date(Date.now() - 5 * DAY),
      graceEndsAt: new Date(Date.now() + 5 * DAY),
    },
  });
  await bustEntitlements();
  readers = {
    guest: "",
    outsider: outsider.cookie,
    member: member.cookie,
    grace: grace.cookie,
    betaMember: betaMember.cookie,
  };

  ids = {
    guest: null,
    outsider: outsider.id,
    member: member.id,
    grace: grace.id,
    betaMember: betaMember.id,
  };

  typeId = (
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        isRoutable: true,
        searchable: true,
      },
    })
  ).id;
  const rail = await prisma.collection.create({ data: { key: "rail", title: "Rail" } });
  for (const [position, [slug, over]] of SHELF.entries()) {
    const entry = await makeEntry(typeId, slug, { title: `Widget ${slug}`, ...over() });
    await prisma.collectionItem.create({
      data: { collectionId: rail.id, position, entryId: entry.id },
    });
  }
});

const sorted = (rows: { slug: string }[]) => rows.map((row) => row.slug).sort();

describe("GET /content/{typeKey} — #336 the list and its total agree with the pages", () => {
  it.each(READERS)("for %s, plain, sorted and searched", async (who) => {
    for (const query of ["", "&sort=-publishedAt", "&q=widget&locale=en"]) {
      const list = await read(`/content/product?pageSize=50${query}`, readers[who]);
      expect(sorted(list.entries), query).toEqual(OPENS[who]);
      expect(list.total, query).toBe(OPENS[who].length);
    }
    // The claim itself: what is listed opens, and what is not does not.
    for (const [slug] of SHELF) {
      const page = await get(`/content/product/${slug}`, readers[who]);
      expect(page.statusCode, slug).toBe(OPENS[who].includes(slug) ? 200 : 404);
    }
  });

  it("a page is full while there are rows for it", async () => {
    // "early" sorts between the two a guest may read.
    const seen: string[] = [];
    for (const page of [1, 2, 3]) {
      const list = await read(`/content/product?pageSize=1&page=${page}`);
      expect(list.total).toBe(2);
      seen.push(...list.entries.map((entry: { slug: string }) => entry.slug));
    }
    expect(seen.sort()).toEqual(OPENS.guest);
  });
});

describe("GET /search — #336", () => {
  it.each(READERS)("finds and counts for %s what their pages open", async (who) => {
    // The route reads no session, so everybody is a guest there; the search takes a
    // reader all the same, and answers each as their pages do.
    const box = await read("/search?q=widget&pageSize=50", readers[who]);
    expect(sorted(box.results)).toEqual(OPENS.guest);
    expect(box.total).toBe(OPENS.guest.length);
    const found = await search({ q: "widget", pageSize: 50 }, "", ids[who], null);
    expect(sorted(found.results)).toEqual(OPENS[who]);
    expect(found.total).toBe(OPENS[who].length);
  });
});

describe("GET /catalog/products, /catalog/facets and /catalog/suggest — #336", () => {
  it.each(READERS)("list, count and suggest for %s what their pages open", async (who) => {
    for (const sort of ["newest", "price_asc", "featured"]) {
      const list = await read(`/catalog/products?pageSize=50&sort=${sort}`, readers[who]);
      expect(sorted(list.products), sort).toEqual(OPENS[who]);
      expect(list.total, sort).toBe(OPENS[who].length);
    }
    expect((await read("/catalog/facets", readers[who])).total).toBe(OPENS[who].length);
    const box = await read("/catalog/suggest?q=widget&limit=10", readers[who]);
    expect(sorted(box.products)).toEqual(OPENS[who]);
  });

  it("GET /catalog/suggest names no collection that waits for its window", async () => {
    const type = await prisma.contentType.create({
      data: { key: "collection", name: "Collection", kind: "COLLECTION" },
    });
    await makeEntry(type.id, "now", { title: "Widget now" });
    await makeEntry(type.id, "soon", {
      title: "Widget soon",
      data: { early_access_until: "2099-01-01" },
    });
    expect(sorted((await read("/catalog/suggest?q=widget")).collections)).toEqual(["now"]);
  });
});

describe("GET /collections/{key} — #336", () => {
  it.each(READERS)("shows and counts for %s what their pages open", async (who) => {
    const rail = await read("/collections/rail?pageSize=50", readers[who]);
    // A rail holds its own organisation's entries, whoever reads it.
    const own = OPENS[who].filter((slug) => slug !== "beta-members");
    expect(sorted(rail.items.map((item: { entry: { slug: string } }) => item.entry))).toEqual(own);
    expect(rail.total).toBe(own.length);
  });
});

describe("GET /content/{typeKey}/{slug} — #336 the other languages it names", () => {
  it("offers only the sisters the reader may open, on the page and on its 404", async () => {
    const group = { translationGroupId: "group-of-sisters" };
    await makeEntry(typeId, "sister", group);
    await makeEntry(typeId, "sister-fa", { ...group, locale: "fa" });
    await makeEntry(typeId, "sister-de", {
      ...group,
      locale: "de",
      data: { early_access_until: "2099-01-01" },
    });
    await makeEntry(typeId, "sister-tr", {
      ...group,
      locale: "tr",
      data: { requires_entitlement: KEY },
    });
    const offered = (refs: { slug: string }[]) => sorted(refs);
    const page = (who: keyof typeof readers) =>
      read("/content/product/sister?locale=en", readers[who]);
    expect(offered((await page("guest")).availableLocales)).toEqual(["sister", "sister-fa"]);
    expect(offered((await page("betaMember")).availableLocales)).toEqual(["sister", "sister-fa"]);
    expect(offered((await page("member")).availableLocales)).toEqual([
      "sister",
      "sister-fa",
      "sister-tr",
    ]);
    const missing = await get("/content/product/sister?locale=fa");
    expect(missing.statusCode).toBe(404);
    expect(offered(missing.json().error.details.availableLocales)).toEqual(["sister", "sister-fa"]);
  });
});

describe("GET /seo/sitemap-{locale}-{index}.xml — #336", () => {
  const xml = async (locale = "en") => (await get(`/seo/sitemap-${locale}-0.xml`)).body;

  it("lists nothing that waits for its window, and names no gated sister as an alternate", async () => {
    const group = { translationGroupId: "group-of-sisters" };
    await makeEntry(typeId, "sister", group);
    await makeEntry(typeId, "sister-fa", { ...group, locale: "fa" });
    await makeEntry(typeId, "sister-de", {
      ...group,
      locale: "de",
      data: { early_access_until: "2099-01-01" },
    });
    await makeEntry(typeId, "sister-tr", { ...group, locale: "tr", visibleToRoleIds: ["a-role"] });
    await shards.regenerateSitemap("https://shop.example");
    const body = await xml();
    for (const slug of ["open", "opened", "sister"]) expect(body).toContain(`/${slug}</loc>`);
    for (const slug of ["early", "members", "staff-only"]) expect(body).not.toContain(`/${slug}<`);
    expect(body).toContain('hreflang="fa" href="https://shop.example/sister-fa"');
    expect(body).not.toContain("sister-de");
    expect(body).not.toContain("sister-tr");
  });

  it("is asked for again by the content sweep when a window opens, and not before", async () => {
    await shards.regenerateSitemap("https://shop.example");
    const opens = new Date(Date.now() + 60 * 60_000);
    await makeEntry(typeId, "soon", { data: { early_access_until: opens.toISOString() } });

    await runDueContentSchedules(new Date(opens.getTime() - 60_000));
    expect(shards.sitemapRegenerationPending()).toBe(false);
    await runDueContentSchedules(new Date(opens.getTime() + 60_000));
    expect(shards.sitemapRegenerationPending()).toBe(true);

    // Once rebuilt it is not asked for again, or every sweep would build it.
    await prisma.sitemapShard.updateMany({ data: { builtAt: new Date(opens.getTime() + 90_000) } });
    shards.resetSitemapRebuildStateForTests();
    await runDueContentSchedules(new Date(opens.getTime() + 120_000));
    expect(shards.sitemapRegenerationPending()).toBe(false);
  });

  it("stamps every stored document when it is built again", async () => {
    await shards.regenerateSitemap("https://shop.example");
    await prisma.sitemapShard.updateMany({ data: { builtAt: new Date("2020-01-01") } });
    await shards.regenerateSitemap("https://shop.example");
    expect((await shards.sitemapBuiltAt())!.getTime()).toBeGreaterThan(Date.now() - DAY);
  });
});
