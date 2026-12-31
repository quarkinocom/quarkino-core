import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * "Notify me" for a signed-in account, and the account's own list
 * (`GET /me/waitlist`, `DELETE /me/waitlist/{productUnitId}`).
 *
 * A signed-in caller need not type an address: the account's is taken, and an
 * account made by a phone number, which has none, waits as the account and is
 * told by text and inbox. `notify` is a double here: what is asserted is who
 * the restock names, by address and by account.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { countQueries } = await import("../../helpers/count-queries.js");
const { aPictureIn, pictureAnswer } = await import("../../helpers/assets.js");
const { expectError } = await import("../../helpers/contract.js");
const { getEventDefinition } =
  await import("../../../src/services/notifications/events/registry.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { notifyWaitlistForUnit } = await import("../../../src/services/inventory/waitlist.js");

const uid = () => Math.random().toString(36).slice(2, 10);
let app: FastifyInstance;
let addressCounter = 0;
const from = () => `198.51.101.${++addressCounter % 250}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

async function unit(title = "Scarf", quantity = 0) {
  const translationGroupId = `grp-${uid()}`;
  const type =
    (await prisma.contentType.findUnique({ where: { key: "product" } })) ??
    (await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    }));
  await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title,
      slug: `p-${uid()}`,
      locale: "en",
      status: "PUBLISHED",
      translationGroupId,
      data: {},
    },
  });
  return prisma.productUnit.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId,
      quantity,
      unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
        .id,
    },
  });
}

const join = (payload: Record<string, unknown>, cookie?: string) =>
  app.inject({
    method: "POST",
    url: "/inventory/waitlist",
    payload,
    remoteAddress: from(),
    headers: cookie ? { cookie } : {},
  });
const mine = (cookie: string) =>
  app.inject({ method: "GET", url: "/me/waitlist", headers: { cookie } });
const leave = (cookie: string, productUnitId: string) =>
  app.inject({ method: "DELETE", url: `/me/waitlist/${productUnitId}`, headers: { cookie } });

/** An account made by a phone number: no email address. */
const phoneOnly = () =>
  asUser(app, { email: null, phone: `+4915113${String(100_000 + ++addressCounter)}` });

describe("POST /inventory/waitlist — signed in", () => {
  it("takes the account's own address when none is typed", async () => {
    const me = await asUser(app);
    const u = await unit();
    expect((await join({ productUnitId: u.id, consent: true }, me.cookie)).statusCode).toBe(202);
    const row = await prisma.stockWaitlistEntry.findFirstOrThrow({
      where: { productUnitId: u.id },
    });
    expect(row).toMatchObject({ email: me.email, userId: me.id });
  });

  it("🔴 an account with no address waits as the account, once however often it joins", async () => {
    const me = await phoneOnly();
    const u = await unit();
    for (let i = 0; i < 2; i += 1) {
      expect((await join({ productUnitId: u.id, consent: true }, me.cookie)).statusCode).toBe(202);
    }
    const rows = await prisma.stockWaitlistEntry.findMany({ where: { productUnitId: u.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email: null, userId: me.id });
  });

  it("🔴 the database holds one address-less row per account and unit", async () => {
    const me = await phoneOnly();
    const u = await unit();
    const row = { productUnitId: u.id, email: null, userId: me.id };
    await prisma.stockWaitlistEntry.create({ data: { ...row, unsubscribeToken: `t-${uid()}` } });
    await expect(
      prisma.stockWaitlistEntry.create({ data: { ...row, unsubscribeToken: `t-${uid()}` } }),
    ).rejects.toThrow();
  });

  it("refuses a guest with no address: 422", async () => {
    const u = await unit();
    const res = await join({ productUnitId: u.id, consent: true });
    expect(expectError(res, 422).key).toBe("inventory.waitlist_email_required");
    expect(await prisma.stockWaitlistEntry.count()).toBe(0);
  });

  it("🔴 the restock names an address-less waiter by account, on the account's kinds", async () => {
    const me = await phoneOnly();
    const u = await unit();
    await join({ productUnitId: u.id, consent: true }, me.cookie);
    await prisma.productUnit.update({
      where: { id: u.id },
      data: { quantity: 2, availability: "in_stock" },
    });
    expect(await notifyWaitlistForUnit(u.id)).toBe(1);
    const [event, , options] = notifyMock.notify.mock.calls[0]!;
    expect(event).toBe("inventory.back_in_stock");
    expect(options).toMatchObject({ accounts: me.id, accountKinds: ["sms", "inbox", "push"] });
    expect(options).not.toHaveProperty("user");
  });
});

describe("the restock names the product (#364)", () => {
  async function restocked(entryData: Record<string, unknown> = {}) {
    const me = await asUser(app);
    const u = await unit();
    await join({ productUnitId: u.id, consent: true }, me.cookie);
    await prisma.contentType.updateMany({
      where: { key: "product" },
      data: { config: { pathPattern: "/product/{slug}" } },
    });
    await prisma.entry.updateMany({
      where: { translationGroupId: u.translationGroupId },
      data: entryData,
    });
    await prisma.productUnit.update({
      where: { id: u.id },
      data: { quantity: 3, availability: "in_stock" },
    });
    return { me, u };
  }

  it("🔴 by the id and the address the account's own list gives", async () => {
    const { me, u } = await restocked();
    // The same product in another language: one of the two is picked, the same in both places.
    const { contentTypeId } = await prisma.entry.findFirstOrThrow({
      where: { translationGroupId: u.translationGroupId },
    });
    await prisma.entry.create({
      data: {
        ...{ contentTypeId, title: "Schal", slug: `s-${uid()}`, locale: "de" },
        ...{ status: "PUBLISHED", translationGroupId: u.translationGroupId, data: {} },
      },
    });
    const [listed] = (await mine(me.cookie)).json().items;
    expect(listed.path).toMatch(/^\/product\/p-/);

    expect(await notifyWaitlistForUnit(u.id)).toBe(1);
    const [, context] = notifyMock.notify.mock.calls[0]!;
    expect(context).toMatchObject({ productId: listed.productId, path: listed.path });
    expect(context.shopUrl).toEqual(expect.any(String));
  });

  it("🔒 in words alone where a visitor may not open it", async () => {
    const { u } = await restocked({ data: { requires_entitlement: "content.read" } });
    expect(await notifyWaitlistForUnit(u.id)).toBe(1);
    const [, context] = notifyMock.notify.mock.calls[0]!;
    expect(context.product).toBe("Scarf");
    expect(context).not.toHaveProperty("productId");
    expect(context).not.toHaveProperty("path");
  });

  it("reads the product once, however many wait", async () => {
    const one = await restocked();
    await notifyWaitlistForUnit(one.u.id); // the caches
    const alone = await restocked();
    const forOne = await countQueries(() => notifyWaitlistForUnit(alone.u.id));
    const several = await restocked();
    for (let i = 0; i < 2; i += 1) {
      await join({ productUnitId: several.u.id, consent: true }, (await asUser(app)).cookie);
    }
    const forThree = await countQueries(() => notifyWaitlistForUnit(several.u.id));
    // Each further waiter costs the one write that stamps them told.
    expect(forThree - forOne).toBe(2);
    expect(notifyMock.notify).toHaveBeenCalledTimes(5);
  });

  it("its inbox row carries them, and none of the notice's links to leave", () => {
    expect(getEventDefinition("inventory.back_in_stock")?.inboxData).toEqual([
      "shopUrl",
      "productId",
      "path",
    ]);
  });
});

describe("GET /me/waitlist and DELETE /me/waitlist/{productUnitId}", () => {
  it("lists the account's own open requests, and nobody else's", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const scarf = await unit("Scarf");
    const hat = await unit("Hat");
    await join({ productUnitId: scarf.id, consent: true }, me.cookie);
    await join({ productUnitId: hat.id, consent: true }, other.cookie);

    const res = await mine(me.cookie);
    expect(res.statusCode).toBe(200);
    const product = await prisma.entry.findFirstOrThrow({
      where: { translationGroupId: scarf.translationGroupId },
    });
    expect(res.json().items).toEqual([
      {
        productUnitId: scarf.id,
        title: "Scarf",
        productId: product.id,
        slug: product.slug,
        path: `/${product.slug}`,
        image: null,
        email: me.email,
        joinedAt: expect.any(String),
        notifiedAt: null,
      },
    ]);
  });

  it("draws the product: its card's picture and the address the sitemap states", async () => {
    const me = await asUser(app);
    const u = await unit();
    await join({ productUnitId: u.id, consent: true }, me.cookie);
    await prisma.contentType.updateMany({
      where: { key: "product" },
      data: { config: { pathPattern: "/product/{slug}" } },
    });
    const asset = await aPictureIn(ROOT_ORGANIZATION_ID);
    const { slug } = await prisma.entry
      .updateManyAndReturn({
        where: { translationGroupId: u.translationGroupId },
        data: { data: { featured_image: { assetId: asset } } },
      })
      .then(([row]) => row!);
    const [row] = (await mine(me.cookie)).json().items;
    expect(row.path).toBe(`/product/${slug}`);
    expect(row.image).toEqual(pictureAnswer(asset));
    const cards = await app.inject({
      method: "GET",
      url: `/catalog/products?ids=${row.productId}`,
    });
    expect(cards.json().products[0]).toMatchObject({ slug, image: row.image });
  });

  it("🔴 names no product that is a draft, gone, or not this account's to read", async () => {
    const me = await asUser(app);
    const states = [
      { status: "DRAFT" as const },
      { deletedAt: new Date() },
      { data: { requires_entitlement: "content.read" } },
    ];
    for (const data of states) {
      const u = await unit();
      await join({ productUnitId: u.id, consent: true }, me.cookie);
      await prisma.entry.updateMany({
        where: { translationGroupId: u.translationGroupId },
        data,
      });
    }
    const items = (await mine(me.cookie)).json().items;
    expect(items).toHaveLength(states.length);
    for (const item of items) {
      expect(item).toMatchObject({ productId: null, slug: null, path: null, image: null });
    }
  });

  it("🔴 leaving takes the account off that unit's list, and is the same 204 again", async () => {
    const me = await phoneOnly();
    const u = await unit();
    await join({ productUnitId: u.id, consent: true }, me.cookie);

    expect((await leave(me.cookie, u.id)).statusCode).toBe(204);
    const row = await prisma.stockWaitlistEntry.findFirstOrThrow({
      where: { productUnitId: u.id },
    });
    expect(row.unsubscribedAt).not.toBeNull();
    expect((await mine(me.cookie)).json().items).toEqual([]);
    expect((await leave(me.cookie, u.id)).statusCode).toBe(204);
  });

  it("🔴 cannot take another account off its list: the same 204, and their row stays", async () => {
    const me = await asUser(app);
    const other = await asUser(app);
    const u = await unit();
    await join({ productUnitId: u.id, consent: true }, other.cookie);
    expect((await leave(me.cookie, u.id)).statusCode).toBe(204);
    const row = await prisma.stockWaitlistEntry.findFirstOrThrow({ where: { userId: other.id } });
    expect(row.unsubscribedAt).toBeNull();
  });

  it("asks for a session: 401", async () => {
    expectError(await app.inject({ method: "GET", url: "/me/waitlist" }), 401);
    expectError(await app.inject({ method: "DELETE", url: "/me/waitlist/x" }), 401);
  });
});
