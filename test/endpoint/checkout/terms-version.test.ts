import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asUser, asAdmin } = await import("../../helpers/actors.js");
const { seedShop, setSetting, makeProduct, cartCookie, ADDRESS } = await import("./_fixtures.js");

/**
 * POST /checkout/ — an order records the version of the terms it was placed
 * under (F-522).
 *
 * The agreement used to be a setting typed by hand and frozen as a string, so a
 * new version of the "terms" document changed nothing on the order and an order
 * could not be shown beside the text that was agreed to. The checkout now names
 * a document (`checkout_terms_document`, `terms` by default), records the
 * current published version on the order, and writes the buyer's acceptance of
 * it in the same transaction.
 */
describe("POST /checkout/ — F-522: the order records the terms version it was placed under", () => {
  let app: FastifyInstance;
  let shop: Awaited<ReturnType<typeof seedShop>>;
  let ip = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
  });

  async function publish(key: string, version: number, effectiveAt = new Date(Date.now() - 1000)) {
    const document =
      (await prisma.termsDocument.findUnique({ where: { key } })) ??
      (await prisma.termsDocument.create({ data: { key, title: `The ${key}` } }));
    return prisma.termsDocumentVersion.create({
      data: {
        documentId: document.id,
        version,
        bodies: { en: `${key} v${version}` },
        effectiveAt,
        publishedAt: new Date(Date.now() - 2000),
      },
    });
  }

  async function place(slug: string, auth?: { cookie: string }) {
    const product = await makeProduct(slug, 120_000);
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cart = cartCookie(start);
    const cookie = auth ? `${auth.cookie}; ${cart}` : cart;
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: product.id },
    });
    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: `198.51.100.${++ip}`,
      payload: {
        shippingMethodId: shop.homeMethodId,
        address: ADDRESS,
        email: "buyer@example.com",
        consentAccepted: true,
      },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    return (res.json() as { order: { id: string; agreedTerms?: unknown } }).order;
  }

  it("🔴 F-522 S1 — a signed-in buyer's order records the version and writes the acceptance", async () => {
    const v1 = await publish("terms", 1);
    const buyer = await asUser(app);
    const order = await place("s1", buyer);

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.termsVersionId, "the order names no version").toBe(v1.id);
    const acceptance = await prisma.termsAcceptance.findMany({ where: { userId: buyer.id } });
    expect(acceptance, "no acceptance was written").toHaveLength(1);
    expect(acceptance[0]).toMatchObject({ versionId: v1.id, documentId: v1.documentId });
    expect(order.agreedTerms).toMatchObject({ key: "terms", version: 1, versionId: v1.id });
  });

  it("🔴 F-522 S2 — a guest's order records the version only", async () => {
    const v1 = await publish("terms", 1);
    const order = await place("s2");

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.termsVersionId).toBe(v1.id);
    expect(await prisma.termsAcceptance.count()).toBe(0);
  });

  it("🔴 F-522 S3 — a later order records a newer version; the earlier order keeps the old one", async () => {
    const v1 = await publish("terms", 1, new Date(Date.now() - 5000));
    const first = await place("s3a");
    const v2 = await publish("terms", 2);
    const second = await place("s3b");

    const rows = await prisma.order.findMany({ where: { id: { in: [first.id, second.id] } } });
    const byId = new Map(rows.map((r) => [r.id, r.termsVersionId]));
    expect(byId.get(first.id)).toBe(v1.id);
    expect(byId.get(second.id)).toBe(v2.id);
  });

  it("🔴 F-522 S4 — no document with a current version keeps the old behaviour", async () => {
    // Nothing published, and a draft is not current.
    const document = await prisma.termsDocument.create({ data: { key: "terms", title: "Terms" } });
    await prisma.termsDocumentVersion.create({
      data: { documentId: document.id, version: 1, bodies: { en: "draft" } },
    });
    const order = await place("s4");
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.termsVersionId).toBeNull();
    expect(row.consentDocVersion, "the typed setting is still frozen").not.toBeNull();
    expect(order.agreedTerms ?? null).toBeNull();

    // And a setting that names no document turns it off even with one published.
    await publish("terms", 2);
    await setSetting("checkout_terms_document", "");
    const second = await place("s4b");
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: second.id } })).termsVersionId,
    ).toBeNull();
  });

  it("🔴 F-522 S5 — the setting names which document the checkout agrees to", async () => {
    await publish("terms", 1);
    const other = await publish("shop-rules", 1);
    await setSetting("checkout_terms_document", "shop-rules");
    const order = await place("s5");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).termsVersionId).toBe(
      other.id,
    );
  });

  it("🔴 F-522 S6 — the buyer's and the admin's order reads answer agreedTerms", async () => {
    const v1 = await publish("terms", 1);
    const buyer = await asUser(app);
    const order = await place("s6", buyer);
    const expected = {
      key: "terms",
      version: 1,
      versionId: v1.id,
      effectiveAt: v1.effectiveAt!.toISOString(),
    };

    const mine = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}`,
      headers: { cookie: buyer.cookie },
    });
    expect(mine.statusCode, mine.body.slice(0, 200)).toBe(200);
    expect((mine.json() as { order: { agreedTerms: unknown } }).order.agreedTerms).toEqual(
      expected,
    );

    const admin = await asAdmin(app);
    const desk = await app.inject({
      method: "GET",
      url: `/admin/orders/${order.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(desk.statusCode, desk.body.slice(0, 200)).toBe(200);
    expect((desk.json() as { order: { agreedTerms: unknown } }).order.agreedTerms).toEqual(
      expected,
    );

    // The text of that version is readable through the documents endpoints.
    const doc = await app.inject({
      method: "GET",
      url: "/admin/documents/terms",
      headers: { cookie: admin.cookie },
    });
    const versions = (doc.json() as { versions: { id: string; bodies: Record<string, string> }[] })
      .versions;
    expect(versions.find((v) => v.id === v1.id)?.bodies).toEqual({ en: "terms v1" });
  });
});
