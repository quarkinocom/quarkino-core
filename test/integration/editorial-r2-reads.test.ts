import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** Public reads, round 2 of #14: F-389, F-393, F-395, F-397. */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));
const visits = vi.hoisted(() => ({ enqueueVisit: vi.fn() }));
vi.mock("../../src/services/content/visit.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/content/visit.service.js")>()),
  enqueueVisit: visits.enqueueVisit,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { pageType, entryOf } = await import("../helpers/editorial-r2.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate } = await import("../../src/services/membership/subscription.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ENTRY_ENTITLEMENT_FIELD, ENTRY_GATE_MODE_FIELD } =
  await import("../../src/services/membership/content-gate.js");
const { getEntryForPreview } = await import("../../src/services/content/content-read.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await bustEntitlements();
  vi.clearAllMocks();
});

async function member() {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };
  const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
  const planId = (
    await createPlan(actor, {
      key: "gold",
      name: "Gold",
      categoryId,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 12,
      entitlements: ["content.read"],
    })
  ).plan.id;
  const user = await prisma.user.create({ data: { email: "m@example.com" } });
  await activate({ userId: user.id, planId, source: "PURCHASED" });
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

const published = { status: "PUBLISHED" as const, publishedAt: new Date("2026-01-01T00:00:00Z") };

describe("GET /content/{typeKey}/{slug}/page — F-393: the composed page counts the read", () => {
  it("🔴 F-393: a visit is handed to the engagement queue for the page's entry", async () => {
    const type = await pageType();
    const entry = await entryOf(type.id, published);
    const res = await app.inject({ method: "GET", url: `/content/${type.key}/${entry.slug}/page` });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(visits.enqueueVisit).toHaveBeenCalledWith(
      expect.objectContaining({ entryId: entry.id, locale: entry.locale }),
    );
  });
});

describe("GET /content/{typeKey}/by-url/{urlEncode} — F-397: a gated entry read by its address gives the teaser", () => {
  it("🔴 F-397: the same teaser as by slug, not a 404", async () => {
    const type = await pageType();
    const entry = await entryOf(type.id, {
      ...published,
      data: { [ENTRY_ENTITLEMENT_FIELD]: "content.read", [ENTRY_GATE_MODE_FIELD]: "teaser" },
    });
    const bySlug = await app.inject({ method: "GET", url: `/content/${type.key}/${entry.slug}` });
    expect(bySlug.statusCode, bySlug.body.slice(0, 200)).toBe(200);
    const byUrl = await app.inject({
      method: "GET",
      url: `/content/${type.key}/by-url/${entry.urlEncode}`,
    });
    expect(byUrl.statusCode, byUrl.body.slice(0, 200)).toBe(200);
    expect(byUrl.json().id).toBe(bySlug.json().id);
    expect(byUrl.json().gated ?? byUrl.json().teaser ?? true).toBeTruthy();
    expect(byUrl.json()).toEqual(bySlug.json());
  });
});

describe("GET /content/singletons/{key} — F-395: a singleton takes a locale and the reader", () => {
  async function singletonType() {
    return prisma.contentType.create({
      data: { key: "header", name: "Header", kind: "SINGLETON", isRoutable: false },
    });
  }

  it("🔴 F-395: ?locale picks the translation of a singleton", async () => {
    const type = await singletonType();
    const en = await entryOf(type.id, { ...published, title: "Menu", locale: "en" });
    await entryOf(type.id, {
      ...published,
      title: "منو",
      locale: "fa",
      slug: "header-fa",
      translationGroupId: en.translationGroupId,
    });
    const fa = await app.inject({ method: "GET", url: "/content/singletons/header?locale=fa" });
    expect(fa.statusCode, fa.body.slice(0, 300)).toBe(200);
    expect(fa.json().title).toBe("منو");
    const english = await app.inject({
      method: "GET",
      url: "/content/singletons/header?locale=en",
    });
    expect(english.json().title).toBe("Menu");
  });

  it("🔴 F-395: a gated singleton is read by a member and refused to a guest", async () => {
    const type = await singletonType();
    await entryOf(type.id, { ...published, data: { [ENTRY_ENTITLEMENT_FIELD]: "content.read" } });
    const m = await member();
    const guest = await app.inject({ method: "GET", url: "/content/singletons/header" });
    expect(guest.statusCode).toBe(404);
    const asMember = await app.inject({
      method: "GET",
      url: "/content/singletons/header",
      headers: { cookie: m.cookie },
    });
    expect(asMember.statusCode, asMember.body.slice(0, 200)).toBe(200);
  });
});

describe("getEntryForPreview — F-389: a preview shows the page whole, as of a moment", () => {
  it("🔴 F-389: a block behind a membership and one that starts later are in the preview", async () => {
    const type = await pageType();
    const entry = await entryOf(type.id);
    const blockType = await prisma.contentType.create({
      data: { key: "promo", name: "Promo", kind: "BLOCK" },
    });
    const column = await prisma.entryColumn.create({
      data: { width: 12, row: { create: { parentEntryId: entry.id, shape: "12" } } },
    });
    await prisma.entryBlock.create({
      data: {
        parentEntryId: entry.id,
        blockTypeId: blockType.id,
        columnId: column.id,
        data: {},
        requiresEntitlement: "content.read",
      },
    });
    const later = new Date(Date.now() + 10 * 86_400_000);
    await prisma.entryBlock.create({
      data: {
        parentEntryId: entry.id,
        blockTypeId: blockType.id,
        columnId: column.id,
        data: {},
        sortOrder: 1,
        visibleFrom: later,
      },
    });
    const now = await getEntryForPreview(type.key, entry.slug);
    expect(now.blocks, "the gated block is shown, the one starting later is not yet").toHaveLength(
      1,
    );
    const asOf = await getEntryForPreview(
      type.key,
      entry.slug,
      undefined,
      "",
      "",
      null,
      null,
      new Date(later.getTime() + 60_000),
    );
    expect(asOf.blocks).toHaveLength(2);
  });
});

describe("GET /content/{typeKey} — F-394: a locale scopes the whole list", () => {
  it("🔴 F-394: ?locale=fa lists the Persian entries only, with a total that agrees", async () => {
    const type = await pageType();
    const en = await entryOf(type.id, { ...published, title: "English", locale: "en" });
    const fa = await entryOf(type.id, {
      ...published,
      title: "فارسی",
      locale: "fa",
      slug: "fa-copy",
      translationGroupId: en.translationGroupId,
    });
    const list = async (query: string) => {
      const res = await app.inject({ method: "GET", url: `/content/${type.key}${query}` });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      return res.json() as { entries: { id: string }[]; total: number };
    };
    const persian = await list("?locale=fa");
    expect(persian.entries.map((e) => e.id)).toEqual([fa.id]);
    expect(persian.total).toBe(1);
    expect((await list("?locale=en")).entries.map((e) => e.id)).toEqual([en.id]);
    expect((await list("")).total, "no locale asked: every language, as before").toBe(2);
  });
});
