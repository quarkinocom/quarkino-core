import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M28 T28.9 — the unified admin translation surface. ONE registry-driven
 * read/write for any translatable model + a coverage report, with per-entityType
 * capability enforcement (default-deny) and atomic multi-field writes.
 */

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("unified admin i18n UX (M28 T28.9)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    fakeRedis.store.clear();
  });

  /** A signed admin cookie for a given adminRole. */
  async function adminCookie(adminRole: "SUPER_ADMIN" | "FULFILLMENT"): Promise<string> {
    const admin = await prisma.user.create({
      data: { email: `${adminRole}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(admin.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return `access_token=${app.jwt.sign({ userId: admin.id })}`;
  }

  async function makeTerm(name: string, slug: string) {
    const taxonomy = await prisma.taxonomy.create({
      data: { key: `k-${slug}`, name: "Cat", hierarchical: true, contentTypeKeys: [] },
    });
    return prisma.term.create({
      data: { taxonomyId: taxonomy.id, name, slug, path: "/", depth: 0 },
    });
  }

  const get = (url: string, cookie: string) =>
    app.inject({ method: "GET", url, headers: { cookie } });
  const put = (url: string, cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PUT", url, headers: { cookie }, payload });

  it("returns each translatable field with source + per-locale values + locales (AC1)", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const term = await makeTerm("Shoes", "shoes");

    const res = await get(`/admin/i18n/translatable/term/${term.id}`, cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ entityType: "term", id: term.id, defaultLocale: "en" });
    expect(body.enabledLocales).toContain("fa");
    const nameField = body.fields.find((f: { field: string }) => f.field === "name");
    expect(nameField).toMatchObject({ field: "name", kind: "text", source: "Shoes", values: {} });
  });

  it("upserts multiple fields atomically for a locale; a re-read reflects them (AC2)", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const term = await makeTerm("Shoes", "shoes");

    const write = await put(`/admin/i18n/translatable/term/${term.id}`, cookie, {
      locale: "fa",
      values: { name: "کفش", description: "پاپوش" },
    });
    expect(write.statusCode).toBe(200);

    const res = await get(`/admin/i18n/translatable/term/${term.id}`, cookie);
    const body = res.json();
    const name = body.fields.find((f: { field: string }) => f.field === "name");
    const desc = body.fields.find((f: { field: string }) => f.field === "description");
    expect(name.values.fa).toBe("کفش");
    expect(desc.values.fa).toBe("پاپوش");
  });

  it("rejects an unregistered entityType (404) and an unregistered field (422) (AC3)", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const term = await makeTerm("Shoes", "shoes");

    expect((await get(`/admin/i18n/translatable/widget/x`, cookie)).statusCode).toBe(404);

    const badField = await put(`/admin/i18n/translatable/term/${term.id}`, cookie, {
      locale: "fa",
      values: { slug: "no" }, // slug is canonical, not translatable
    });
    expect(badField.statusCode).toBe(422);
  });

  it("computes coverage identifying entities missing a field (AC4)", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const shoes = await makeTerm("Shoes", "shoes");
    const bags = await makeTerm("Bags", "bags");
    // Translate only "shoes" name → "bags" is missing a fa name.
    await put(`/admin/i18n/translatable/term/${shoes.id}`, cookie, {
      locale: "fa",
      values: { name: "کفش" },
    });

    const res = await get(`/admin/i18n/coverage?entityType=term&locale=fa`, cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ entityType: "term", locale: "fa", total: 2, translated: 1 });
    expect(body.missing).toHaveLength(1);
    expect(body.missing[0]).toMatchObject({ id: bags.id });
    expect(body.missing[0].missingFields).toContain("name");
  });

  it("enforces the entityType's capability — a wrong-capability admin gets 403 (AC5)", async () => {
    const term = await makeTerm("Shoes", "shoes");
    // FULFILLMENT holds shipping/orders/coupons, NOT taxonomy:manage.
    const fulfillment = await adminCookie("FULFILLMENT");

    const read = await get(`/admin/i18n/translatable/term/${term.id}`, fulfillment);
    expect(read.statusCode).toBe(403);
    const write = await put(`/admin/i18n/translatable/term/${term.id}`, fulfillment, {
      locale: "fa",
      values: { name: "کفش" },
    });
    expect(write.statusCode).toBe(403);
  });

  it("works for ANY registered model with no new endpoint — shippingMethod (registry-only)", async () => {
    // FULFILLMENT holds shipping:manage → allowed for shippingMethod.
    const cookie = await adminCookie("FULFILLMENT");
    const method = await prisma.shippingMethod.create({
      data: { title: "Express", deliveryType: "HOME_DELIVERY", enabled: true },
    });

    const write = await put(`/admin/i18n/translatable/shippingMethod/${method.id}`, cookie, {
      locale: "fa",
      values: { title: "سریع" },
    });
    expect(write.statusCode).toBe(200);
    const body = await get(`/admin/i18n/translatable/shippingMethod/${method.id}`, cookie);
    expect(body.json().fields.find((f: { field: string }) => f.field === "title").values.fa).toBe(
      "سریع",
    );
  });

  it("enforces option-value parity for a json-labels field (422)", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const form = await prisma.specForm.create({ data: { key: "phone", name: "Phone" } });
    const group = await prisma.specGroup.create({ data: { formId: form.id, name: "Main" } });
    const key = await prisma.specKey.create({
      data: {
        groupId: group.id,
        formId: form.id,
        key: "condition",
        label: "Condition",
        type: "SELECT",
        options: ["new", "used"],
      },
    });

    const ok = await put(`/admin/i18n/translatable/specKey/${key.id}`, cookie, {
      locale: "fa",
      values: { options: { new: "نو", used: "کارکرده" } },
    });
    expect(ok.statusCode).toBe(200);

    const bad = await put(`/admin/i18n/translatable/specKey/${key.id}`, cookie, {
      locale: "fa",
      values: { options: { refurb: "بازسازی" } }, // "refurb" isn't a source option
    });
    expect(bad.statusCode).toBe(422);
  });

  it("rejects a write to a disabled locale (422)", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const term = await makeTerm("Shoes", "shoes");
    const res = await put(`/admin/i18n/translatable/term/${term.id}`, cookie, {
      locale: "de",
      values: { name: "Schuhe" },
    });
    expect(res.statusCode).toBe(422);
  });

  it("self-registers the i18n.coverage dashboard widget, capability-gated (M28 T28.10 AC3)", async () => {
    // Moved here from the bilingual seed's test in M71 T71.11: the widget is
    // the admin surface's, and the seed that happened to assert it is gone.
    const { getWidget } = await import("../../src/services/dashboard/widgets/registry.js");
    const widget = getWidget("i18n.coverage");
    expect(widget).toBeDefined();
    expect(widget?.capability).toBe("content:manage");
    expect(widget?.category).toBe("content");
  });
});
