import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/**
 * An instance whose only language is Persian (F-257).
 *
 * Every read below was looked up in a fixed `en` when the caller named no
 * language, so an instance without English answered 404, or found nothing, on
 * all of them. Each scenario sets the instance to `fa` only, publishes an entry
 * in `fa` only, and asks with no `?locale`: the answer must be the entry.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { catalogFixture } = await import("../../fixtures/catalog.js");
const { baseCurrency } = await import("../../../src/services/currency/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");

let app: FastifyInstance;
const unique = () => Math.random().toString(36).slice(2, 10);
const randomIp = () =>
  `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  for (const [key, value] of [
    ["i18n_active_locales", JSON.stringify(["fa"])],
    ["i18n_default_locale", "fa"],
  ] as const) {
    await prisma.setting.upsert({
      where: { key },
      update: { value },
      create: { key, group: "locales", label: key, type: "TEXT", value },
    });
  }
  await bustLocaleConfig();
});

const UGC: Prisma.InputJsonObject = {
  enabled: true,
  moderation: "auto",
  allowGuests: true,
  requireLogin: false,
  rating: { enabled: true, scale: 5, required: false },
  fields: { name: "required", email: "required", text: "required" },
};

async function faEntry(over: { typeConfig?: Prisma.InputJsonObject; slug?: string } = {}) {
  const body = await prisma.contentFieldDefinition.create({
    data: { key: `body_${unique()}`, label: "Body", type: "TEXTAREA" },
  });
  const type = await prisma.contentType.create({
    data: {
      key: `article-${unique()}`,
      name: "Article",
      kind: "COLLECTION",
      isRoutable: true,
      searchable: true,
      config: { ugc: UGC, ...over.typeConfig },
      fields: { create: [{ fieldId: body.id, sortOrder: 0 }] },
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "مقاله‌ی آزمایشی",
      slug: over.slug ?? `maghale-${unique()}`,
      status: "PUBLISHED",
      publishedAt: new Date(),
      locale: "fa",
      data: { [body.key]: "سیب زمینی" } as Prisma.InputJsonObject,
    },
  });
  return { type, entry };
}

const get = (url: string) => app.inject({ method: "GET", url });

describe("GET /content/{typeKey}/{slug}/page — F-257: an instance in Persian only answers with no locale named", () => {
  it("🔴 F-257: the page, specs, breadcrumb and forms of a fa-only entry are found", async () => {
    const { type, entry } = await faEntry();
    for (const path of ["page", "specs", "breadcrumb", "ugc-form", "comments", "reviews"]) {
      const res = await get(`/content/${type.key}/${entry.slug}/${path}`);
      expect(res.statusCode, `${path}: ${res.body.slice(0, 160)}`).toBe(200);
    }
    expect((await get(`/content/${type.key}/${entry.slug}`)).statusCode).toBe(200);
  });
});

describe("POST /content/{typeKey}/{slug}/comments — F-257: a comment on a fa-only entry is accepted", () => {
  it("🔴 F-257: 201, stored on the entry", async () => {
    const { type, entry } = await faEntry();
    const res = await app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/comments`,
      remoteAddress: randomIp(),
      payload: { bodySource: "عالی", authorName: "Ali", authorEmail: "ali@example.com" },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(await prisma.ugcPost.count({ where: { entryId: entry.id } })).toBe(1);
  });
});

describe("GET /search/ — F-257: the search finds a fa-only entry with no locale", () => {
  it("🔴 F-257: one hit", async () => {
    const { entry } = await faEntry();
    const res = await get("/search/?q=" + encodeURIComponent("زمینی"));
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const slugs = (res.json().results as { slug: string }[]).map((r) => r.slug);
    expect(slugs).toContain(entry.slug);
  });
});

describe("GET /admin/search — F-257: the panel's search finds a fa-only entry", () => {
  it("🔴 F-257: one hit", async () => {
    const { entry } = await faEntry();
    const admin = await asAdmin(app, ["content:manage"]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/search?q=" + encodeURIComponent("زمینی"),
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.body).toContain(entry.id);
  });
});

describe("GET /catalog/products/{slug} — F-257: a shop with no English has product pages", () => {
  it("🔴 F-257: a fa product answers 200", async () => {
    await catalogFixture();
    await syncReference(baseCurrency);
    await bustCurrencyCache();
    const product = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `kif-${unique()}`;
    await prisma.entry.create({
      data: {
        contentTypeId: product.id,
        title: "کیف",
        slug,
        locale: "fa",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: { price_cents: 100000, availability: "in_stock" },
      },
    });
    const res = await get(`/catalog/products/${slug}`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  });
});
