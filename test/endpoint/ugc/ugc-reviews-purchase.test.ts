import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { expectError, expectFieldValidationError, expectNoPii } =
  await import("../../helpers/contract.js");

/**
 * The reviews' two switches, both off by default: the "bought this item" badge
 * (`reviews_verified_purchase`) and a review that is only a rating
 * (`reviews_rating_only`). A review with text is moderated as the type says,
 * whichever is on.
 */

let app: FastifyInstance;
const unique = () => Math.random().toString(36).slice(2, 10);

/** Held for a moderator: a review that waits shows it, and so would one that skipped it. */
const MANUAL = {
  enabled: true,
  moderation: "manual",
  allowGuests: true,
  requireLogin: false,
  rating: { enabled: true, scale: 5, required: false },
  fields: { name: "optional", email: "optional", text: "required" },
};

async function ugcEntry(config: Prisma.InputJsonObject = MANUAL) {
  const type = await prisma.contentType.create({
    data: {
      key: `product-${unique()}`,
      name: "Product",
      kind: "COLLECTION",
      config: { ugc: config },
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A bag",
      slug: `bag-${unique()}`,
      status: "PUBLISHED",
      locale: "en",
      data: {},
    },
  });
  return { typeKey: type.key, entry, slug: entry.slug };
}

function setSwitch(key: "reviews_verified_purchase" | "reviews_rating_only", value: boolean) {
  return prisma.setting.upsert({
    where: { key },
    create: { key, group: "ugc", label: key, type: "BOOLEAN", value },
    update: { value },
  });
}

async function order(
  userId: string,
  productEntryId: string,
  paymentStatus: "PAID" | "PENDING" | "REFUNDED" | "PARTIALLY_PAID",
  organizationId?: string,
  over: { paidAt?: Date; cancelledAt?: Date } = {},
) {
  return prisma.order.create({
    data: {
      ...(organizationId ? { organizationId } : {}),
      ...over,
      orderNumber: `RV-${unique()}`,
      userId,
      email: "buyer@example.test",
      stateKey: "processing",
      currency: "EUR",
      subtotalCents: 0,
      totalCents: 0,
      netCents: 0,
      vatCents: 0,
      paymentStatus,
      lines: { create: { productEntryId, title: "A bag", unitPriceCents: 1000 } },
    },
  });
}

function review(entryId: string, userId: string | null, bodySource = "a review") {
  return prisma.ugcPost.create({
    data: {
      kind: "REVIEW",
      entryId,
      userId,
      status: "APPROVED",
      bodySource,
      bodyHtml: `<p>${bodySource}</p>`,
      bodyFormat: "plain",
      authorName: "Someone",
      rating: 4,
    },
  });
}

const read = (typeKey: string, slug: string) =>
  app.inject({ method: "GET", url: `/content/${typeKey}/${slug}/reviews` });
const post = (typeKey: string, slug: string, payload: Record<string, unknown>, cookie?: string) =>
  app.inject({
    method: "POST",
    url: `/content/${typeKey}/${slug}/reviews`,
    remoteAddress: `10.9.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`,
    ...(cookie ? { headers: { cookie } } : {}),
    payload,
  });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("GET /content/{typeKey}/{slug}/reviews — verifiedPurchase", () => {
  it("V1 200 — off by default: every review false, whatever its author bought", async () => {
    const { typeKey, slug, entry } = await ugcEntry();
    const buyer = await asUser(app);
    await order(buyer.id, entry.id, "PAID");
    await review(entry.id, buyer.id);

    const items = (await read(typeKey, slug)).json().items as { verifiedPurchase: boolean }[];
    expect(items.map((i) => i.verifiedPurchase)).toEqual([false]);
  });

  it("V2 🔒 200 — on: true for a paid order holding the item, in another language too; false otherwise, and nothing more said", async () => {
    const { typeKey, slug, entry } = await ugcEntry();
    await setSwitch("reviews_verified_purchase", true);
    // The same product in another language: the order line names that one.
    const translated = await prisma.entry.create({
      data: {
        contentTypeId: entry.contentTypeId,
        title: "Ein Beutel",
        slug: `beutel-${unique()}`,
        status: "PUBLISHED",
        locale: "de",
        data: {},
        translationGroupId: entry.translationGroupId,
      },
    });
    const other = await prisma.entry.create({
      data: {
        contentTypeId: entry.contentTypeId,
        title: "A lamp",
        slug: `lamp-${unique()}`,
        status: "PUBLISHED",
        locale: "en",
        data: {},
      },
    });
    const [paid, viaTranslation, pending, refunded, otherItem, none] = await Promise.all(
      Array.from({ length: 6 }, () => asUser(app)),
    );
    await order(paid!.id, entry.id, "PAID");
    await order(viaTranslation!.id, translated.id, "PAID");
    await order(pending!.id, entry.id, "PENDING");
    await order(refunded!.id, entry.id, "REFUNDED");
    await order(otherItem!.id, other.id, "PAID");
    const expected = new Map<string, boolean>();
    for (const [actor, bought] of [
      [paid!, true],
      [viaTranslation!, true],
      [pending!, false],
      [refunded!, false],
      [otherItem!, false],
      [none!, false],
    ] as const) {
      // The text names no id, so the answer's silence about the author is the server's.
      const row = await review(entry.id, actor.id, `review ${expected.size}`);
      expected.set(row.id, bought);
    }
    const guest = await review(entry.id, null, "a guest");
    expected.set(guest.id, false);

    const res = await read(typeKey, slug);
    expect(res.statusCode).toBe(200);
    const items = res.json().items as Record<string, unknown>[];
    expect(items).toHaveLength(7);
    for (const item of items) {
      expect(item.verifiedPurchase, String(item.id)).toBe(expected.get(item.id as string));
      // A yes or no, and no more: no order, no author id.
      for (const key of ["userId", "orderId", "order", "orderNumber", "purchasedAt"]) {
        expect(item, key).not.toHaveProperty(key);
      }
    }
    expect(res.body).not.toContain(paid!.id);
    expectNoPii(res.json());
  });

  it("V2b 🔴 200 — an order paid and then edited until it owes still counts; a deposit and a cancelled one do not (#356)", async () => {
    const { typeKey, slug, entry } = await ugcEntry();
    await setSwitch("reviews_verified_purchase", true);
    const [owing, deposit, cancelled] = [await asUser(app), await asUser(app), await asUser(app)];
    await order(owing.id, entry.id, "PARTIALLY_PAID", undefined, { paidAt: new Date() });
    await order(deposit.id, entry.id, "PARTIALLY_PAID");
    await order(cancelled.id, entry.id, "PAID", undefined, {
      paidAt: new Date(),
      cancelledAt: new Date(),
    });
    const expected = new Map<string, boolean>();
    expected.set((await review(entry.id, owing.id, "owing")).id, true);
    expected.set((await review(entry.id, deposit.id, "deposit")).id, false);
    expected.set((await review(entry.id, cancelled.id, "cancelled")).id, false);
    const items = (await read(typeKey, slug)).json().items as {
      id: string;
      verifiedPurchase: boolean;
    }[];
    expect(new Map(items.map((item) => [item.id, item.verifiedPurchase]))).toEqual(expected);
  });

  it("V3 🔒 200 — an order placed with another organisation earns no badge on this one's product", async () => {
    // In a marketplace, whether someone bought from one seller is that seller's
    // to know: another seller's review page must not reveal it.
    const { typeKey, slug, entry } = await ugcEntry();
    await setSwitch("reviews_verified_purchase", true);
    const elsewhere = await prisma.organization.create({
      data: { key: `rv-other-${unique()}`, name: "Another seller" },
    });
    const [here, there] = await Promise.all([asUser(app), asUser(app)]);
    await order(here.id, entry.id, "PAID");
    await order(there.id, entry.id, "PAID", elsewhere.id);
    const hereReview = await review(entry.id, here.id, "review here");
    const thereReview = await review(entry.id, there.id, "review there");

    const items = (await read(typeKey, slug)).json().items as {
      id: string;
      verifiedPurchase: boolean;
    }[];
    const badge = new Map(items.map((item) => [item.id, item.verifiedPurchase]));
    expect(badge.get(hereReview.id)).toBe(true);
    expect(badge.get(thereReview.id)).toBe(false);
  });
});

describe("POST /content/{typeKey}/{slug}/reviews — a rating with no text", () => {
  it("R1 off by default: a rating alone is refused, naming the text; nothing at all is the schema's 400 as before", async () => {
    const { typeKey, slug } = await ugcEntry();
    const member = await asUser(app);
    expectFieldValidationError(
      await post(typeKey, slug, { rating: 4 }, member.cookie),
      "bodySource",
    );
    expectError(await post(typeKey, slug, {}, member.cookie), 400, "REQUEST_VALIDATION");
  });

  it("R2 201 — on, reviews held for approval: a rating alone waits like a review with text, and moves the average only once approved", async () => {
    const { typeKey, slug, entry } = await ugcEntry();
    await setSwitch("reviews_rating_only", true);
    const [rater, writer] = await Promise.all([asUser(app), asUser(app)]);

    const rated = await post(typeKey, slug, { rating: 4 }, rater.cookie);
    expect(rated.statusCode, rated.body).toBe(201);
    const written = await post(
      typeKey,
      slug,
      { rating: 2, bodySource: "too small" },
      writer.cookie,
    );
    expect(written.statusCode, written.body).toBe(201);

    const rows = await prisma.ugcPost.findMany({
      where: { entryId: entry.id },
      orderBy: { rating: "desc" },
    });
    expect(rows.map((r) => [r.rating, r.status, r.bodySource, r.bodyHtml])).toEqual([
      [4, "PENDING", "", ""],
      [2, "PENDING", "too small", expect.any(String)],
    ]);
    // Waiting, it is nowhere on the product: not listed, not in the average.
    const waiting = (await read(typeKey, slug)).json();
    expect(waiting.summary).toMatchObject({ count: 0 });
    expect(waiting.items).toHaveLength(0);

    const mod = await asAdmin(app, ["ugc:manage"]);
    const approved = await app.inject({
      method: "PATCH",
      url: `/admin/ugc/${rows[0]!.id}/moderate`,
      headers: { cookie: mod.cookie },
      payload: { status: "APPROVED" },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    const listed = (await read(typeKey, slug)).json();
    expect(listed.summary).toMatchObject({ average: 4, count: 1 });
    expect(listed.items).toHaveLength(1);

    // Once per account, as any review.
    expectError(await post(typeKey, slug, { rating: 5 }, rater.cookie), 409);
  });

  it("R4 201 — on, reviews published as they come: a rating alone is live and counted at once", async () => {
    const { typeKey, slug, entry } = await ugcEntry({ ...MANUAL, moderation: "auto" });
    await setSwitch("reviews_rating_only", true);
    const rater = await asUser(app);

    const rated = await post(typeKey, slug, { rating: 3 }, rater.cookie);
    expect(rated.statusCode, rated.body).toBe(201);
    await expectPersisted("ugcPost", { entryId: entry.id }, { status: "APPROVED", bodySource: "" });
    const listed = (await read(typeKey, slug)).json();
    expect(listed.summary).toMatchObject({ average: 3, count: 1 });
    expect(listed.items).toHaveLength(1);
  });

  it("R3 on: a guest's rating, a rating with only a title, and a comment-free nothing are still refused", async () => {
    const { typeKey, slug } = await ugcEntry();
    await setSwitch("reviews_rating_only", true);
    const member = await asUser(app);
    expectFieldValidationError(await post(typeKey, slug, { rating: 4 }), "bodySource");
    expectFieldValidationError(
      await post(typeKey, slug, { rating: 4, title: "Great" }, member.cookie),
      "bodySource",
    );
    expectError(await post(typeKey, slug, {}, member.cookie), 400, "REQUEST_VALIDATION");
  });
});
