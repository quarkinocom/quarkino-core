import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { createPlan, createPlanCategory } =
  await import("../../../src/services/membership/plan.service.js");
const { activate } = await import("../../../src/services/membership/subscription.service.js");
const { bustEntitlements } = await import("../../../src/lib/cache/entitlement-cache.js");
const { bustAllAudiences } = await import("../../../src/lib/cache/content-page-cache.js");
const { bustTaxonomy } = await import("../../../src/lib/cache/taxonomy-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * #336 — a list of the entries that point at a page names only what its reader
 * may open.
 *
 * The target passed the reader's gate; the rows did not, so an author's page
 * printed the titles and slugs of members-only and role-restricted articles to
 * anybody, on the reverse read and in the composed page. Each scenario asks both.
 *
 * Redis is real here on purpose: half of the claim is about the page CACHE,
 * where one reader's body must not answer another's request.
 */

const KEY = "content.read";
const DAY = 86_400_000;

let app: FastifyInstance;
let addresses = 0;
let beta: string;

/** Every reader, by what makes them different. */
let readers: Record<"guest" | "outsider" | "member" | "grace" | "betaMember" | "staff", string>;
let staffRoleId: string;

const get = (url: string, cookie = "") =>
  app.inject({
    method: "GET",
    url,
    remoteAddress: `10.36.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`,
    headers: cookie ? { cookie } : {},
  });

interface Listed {
  entries: { slug: string }[];
  total: number;
}
const REVERSE = "/content/author/jane/reverse/articles";

/** The two reads of one list, for one reader. */
const READS = {
  reverse: async (cookie: string): Promise<Listed> => {
    const res = await get(REVERSE, cookie);
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  },
  page: async (cookie: string): Promise<Listed> => {
    const res = await get("/content/author/jane/page?locale=en", cookie);
    expect(res.statusCode, res.body).toBe(200);
    return res.json().reverse.articles;
  },
};
const slugs = (list: Listed) => list.entries.map((e) => e.slug).sort();

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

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

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await bustEntitlements();
  // The page and term caches outlive a reset, and every test here reads the same slugs.
  await bustAllAudiences([
    { typeKey: "author", locale: "en", slug: "jane" },
    { typeKey: "blog-post", locale: "en", slug: "open" },
  ]);
  await bustTaxonomy("topics");

  beta = (await prisma.organization.create({ data: { key: "beta-336", name: "Beta" } })).id;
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
  const staff = await asAdmin(app);
  staffRoleId = (await prisma.roleAssignment.findFirstOrThrow({ where: { userId: staff.id } }))
    .roleId;
  await bustEntitlements();
  readers = {
    guest: "",
    outsider: outsider.cookie,
    member: member.cookie,
    grace: grace.cookie,
    betaMember: betaMember.cookie,
    staff: staff.cookie,
  };
});

async function makeType(key: string, config: Prisma.InputJsonObject = {}, fieldIds: string[] = []) {
  return prisma.contentType.create({
    data: {
      key,
      name: key,
      kind: "COLLECTION",
      isRoutable: true,
      config,
      fields: { create: fieldIds.map((fieldId, sortOrder) => ({ fieldId, sortOrder })) },
    },
  });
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

/** An author, and one article per way of being out of somebody's reach. */
async function seed() {
  const author = await prisma.contentFieldDefinition.create({
    data: { key: "author", label: "Author", type: "REFERENCE", config: {} },
  });
  const authorType = await makeType("author", {
    reverseRelations: [{ key: "articles", fromTypeKey: "blog-post", fromFieldKey: "author" }],
  });
  const postType = await makeType("blog-post", {}, [author.id]);
  const jane = await makeEntry(authorType.id, "jane");
  const gated = { author: jane.id, requires_entitlement: KEY };
  const articles: [string, Partial<Prisma.EntryUncheckedCreateInput>][] = [
    ["open", {}],
    ["members", { data: gated }],
    ["teaser", { data: { ...gated, gate_mode: "teaser" } }],
    ["members-new", { data: gated, publishedAt: new Date(Date.now() - DAY) }],
    ["beta-members", { data: gated, organizationId: beta }],
    ["early", { data: { author: jane.id, early_access_until: "2099-01-01" } }],
    ["opened", { data: { author: jane.id, early_access_until: "2020-01-01" } }],
    ["staff-only", { visibleToRoleIds: [staffRoleId] }],
  ];
  for (const [slug, over] of articles) {
    const post = await makeEntry(postType.id, slug, { data: { author: jane.id }, ...over });
    await prisma.entryReference.create({
      data: { fromEntryId: post.id, toEntryId: jane.id, fieldKey: "author", sortOrder: 0 },
    });
  }
  return { jane, postType };
}

const OPEN = ["open", "opened"];

describe.each(["reverse", "page"] as const)("#336 the referrers in the %s read", (read) => {
  const EXPECTED = {
    guest: OPEN,
    outsider: OPEN,
    // A role opens an entry in the panel; the public site shows it to nobody.
    staff: OPEN,
    member: [...OPEN, "members", "members-new", "teaser"],
    grace: [...OPEN, "members", "teaser"],
    betaMember: [...OPEN, "beta-members"],
  };

  it.each(Object.keys(EXPECTED) as (keyof typeof EXPECTED)[])(
    "🔒 names to a %s only what they may open, and counts the same",
    async (who) => {
      await seed();
      const list = await READS[read](readers[who]);
      expect(slugs(list)).toEqual([...EXPECTED[who]].sort());
      expect(list.total).toBe(EXPECTED[who].length);
    },
  );

  it("🔒 names nothing the entry's own page refuses, and nothing the type's list leaves out", async () => {
    await seed();
    for (const cookie of [readers.guest, readers.member, readers.grace, readers.betaMember]) {
      const list = await READS[read](cookie);
      for (const { slug } of list.entries) {
        const own = await get(`/content/blog-post/${slug}?locale=en`, cookie);
        expect(own.statusCode, slug).toBe(200);
        expect(own.json().gated, slug).toBeUndefined();
      }
    }
    // The teaser's own page answers, and the public list does not name it.
    expect((await get("/content/blog-post/teaser?locale=en")).json().gated).toEqual({
      requires: KEY,
    });
    const publicList = (await get("/content/blog-post?locale=en")).json();
    expect(publicList.entries.map((e: { slug: string }) => e.slug)).not.toContain("teaser");
  });
});

describe("GET /content/{typeKey}/{slug}/reverse/{relationKey} — #336 paging", () => {
  it("a page is full when enough readable rows exist, and the pages partition them", async () => {
    await seed();
    // The newest referrer is members-only: cut before the gate, page 1 was short.
    const first: Listed = (await get(`${REVERSE}?pageSize=1`)).json();
    const second: Listed = (await get(`${REVERSE}?pageSize=1&page=2`)).json();
    const third: Listed = (await get(`${REVERSE}?pageSize=1&page=3`)).json();
    expect([first.total, second.total, third.total]).toEqual([2, 2, 2]);
    expect([...slugs(first), ...slugs(second)].sort()).toEqual(OPEN);
    expect(third.entries).toEqual([]);
  });
});

describe("GET /content/{typeKey}/{slug}/page — #336 the page cache keeps one body per reader's reach", () => {
  // Whoever fills the cache first, the next reader gets their own list.
  it.each([
    ["member", "guest"],
    ["member", "grace"],
    ["member", "betaMember"],
    ["betaMember", "member"],
    ["grace", "member"],
  ] as const)("🔒 after a %s's read, a %s is answered as if first", async (first, second) => {
    await seed();
    const alone = slugs(await READS.reverse(readers[second]));
    await READS.page(readers[first]);
    expect(slugs(await READS.page(readers[second]))).toEqual(alone);
  });

  it("🔒 one reader's own reaction and favourite are not told to the next", async () => {
    const { jane } = await seed();
    const outsiderId = (
      await prisma.user.findFirstOrThrow({
        where: { subscriptions: { none: {} }, roleAssignments: { none: {} } },
      })
    ).id;
    await prisma.ugcReaction.create({ data: { entryId: jane.id, userId: outsiderId, value: 1 } });
    await prisma.userRelation.create({
      data: { userId: outsiderId, targetType: "entry", targetId: jane.id, type: "favourite" },
    });
    const mineIn = async (cookie: string) => {
      const { engagement } = (await get("/content/author/jane/page?locale=en", cookie)).json()
        .entry;
      return [engagement.reactions.mine, engagement.favourites.mine];
    };
    // Twice each: once as the reader who fills the cache, once from it.
    expect(await mineIn(readers.outsider)).toEqual([1, true]);
    expect(await mineIn(readers.guest)).toEqual([null, null]);
    expect(await mineIn(readers.staff)).toEqual([0, false]);
    expect(await mineIn(readers.outsider)).toEqual([1, true]);
  });

  it("🔒 one customer group's price is not shown to another", async () => {
    const { jane } = await seed();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.entry.update({ where: { id: jane.id }, data: { data: { price_cents: 10_000 } } });
    const group = await prisma.customerGroup.create({ data: { key: "trade", name: "Trade" } });
    const buyer = await asUser(app);
    await prisma.userCustomerGroup.create({ data: { userId: buyer.id, groupId: group.id } });
    const list = await prisma.priceList.create({
      data: { key: "trade-eur", name: "Trade", currencyCode: "EUR", groupId: group.id },
    });
    await prisma.entryPrice.create({
      data: { entryId: jane.id, currencyCode: "EUR", priceListId: list.id, amountMinor: 7_000 },
    });
    const priceIn = async (cookie: string) =>
      (await get("/content/author/jane/page?locale=en", cookie)).json().entry.price?.amountMinor;
    expect(await priceIn(buyer.cookie)).toBe(7_000);
    expect(await priceIn("")).toBe(10_000);
    expect(await priceIn(buyer.cookie)).toBe(7_000);
  });

  it("two members of one plan still share a body", async () => {
    const { jane } = await seed();
    await READS.page(readers.member);
    // Behind the cache's back, so only a rebuild could show it.
    await prisma.entry.update({ where: { id: jane.id }, data: { title: "Renamed" } });
    const second = await asUser(app);
    const plan = await prisma.membershipPlan.findFirstOrThrow({ where: { key: "gold" } });
    await activate({ userId: second.id, planId: plan.id, source: "PURCHASED" });
    const res = await get("/content/author/jane/page?locale=en", second.cookie);
    expect(res.json().entry.title).toBe("jane");
  });

  it("an article made members-only leaves the author's cached page at once", async () => {
    await seed();
    const admin = await asAdmin(app, ["content:manage"]);
    expect(slugs(await READS.page(""))).toContain("open");
    const open = await prisma.entry.findFirstOrThrow({ where: { slug: "open" } });
    await prisma.contentFieldDefinition.create({
      data: { key: "requires_entitlement", label: "Requires", type: "TEXT", config: {} },
    });
    const field = await prisma.contentFieldDefinition.findFirstOrThrow({
      where: { key: "requires_entitlement" },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: open.contentTypeId, fieldId: field.id, sortOrder: 1 },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${open.id}`,
      headers: { cookie: admin.cookie },
      payload: { data: { ...(open.data as object), requires_entitlement: KEY } },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(slugs(await READS.page(""))).toEqual(["opened"]);
  });
});

describe("#336 the other lists that name an entry through a relation", () => {
  it("🔒 a reference field does not name a target its reader may not open", async () => {
    const { jane, postType } = await seed();
    await prisma.entry.update({
      where: { id: jane.id },
      data: { data: { requires_entitlement: KEY } },
    });
    const authorIn = async (cookie: string, url: string) => {
      const body = (await get(url, cookie)).json();
      const entry = body.entry ?? body.entries?.find((e: { slug: string }) => e.slug === "open");
      return (entry ?? body).fields.author;
    };
    for (const url of [
      "/content/blog-post/open?locale=en",
      "/content/blog-post/by-url/open?locale=en",
      "/content/blog-post/open/page?locale=en",
      "/content/blog-post?locale=en",
    ]) {
      expect(await authorIn(readers.member, url), url).toMatchObject({ slug: "jane" });
      expect(await authorIn(readers.guest, url), url).toBeNull();
      expect(await authorIn(readers.betaMember, url), url).toBeNull();
    }
    expect(postType.key).toBe("blog-post");
  });

  it("🔒 a term's page and its count leave out what a guest may not open", async () => {
    await seed();
    const taxonomy = await prisma.taxonomy.create({
      data: { key: "topics", name: "Topics", contentTypeKeys: ["blog-post"] },
    });
    const term = await prisma.term.create({
      data: { taxonomyId: taxonomy.id, name: "News", slug: "news", path: "/", depth: 0 },
    });
    const posts = await prisma.entry.findMany({ where: { contentType: { key: "blog-post" } } });
    await prisma.entryTerm.createMany({
      data: posts.map((post) => ({ entryId: post.id, termId: term.id })),
    });
    // Signed in or not: one cached answer serves everybody.
    for (const cookie of [readers.member, readers.guest]) {
      const res = await get("/taxonomies/topics/terms/news", cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(slugs(res.json())).toEqual(OPEN);
      expect(res.json().total).toBe(2);
      expect(res.json().term.count ?? res.json().term.entryCount).toBe(2);
    }
  });

  it("🔒 a related entry restricted to a role is not named", async () => {
    await seed();
    const by = async (slug: string) => prisma.entry.findFirstOrThrow({ where: { slug } });
    const [open, opened, staffOnly] = [
      await by("open"),
      await by("opened"),
      await by("staff-only"),
    ];
    await prisma.entryRelatedEntry.createMany({
      data: [opened, staffOnly].map((e) => ({ entryId: open.id, relatedId: e.id, support: 5 })),
    });
    const body = (await get("/content/blog-post/open/related?locale=en")).json();
    const list = (body.related ?? body.entries) as { slug: string }[];
    expect(list.map((e) => e.slug)).toEqual(["opened"]);
  });
});
