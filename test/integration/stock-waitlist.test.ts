import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const notifyMock = vi.hoisted(() => ({
  notify: vi.fn<
    (
      event: string,
      payload: Record<string, string>,
      options?: { dedupeKey?: string; user?: string; locale?: string },
    ) => Promise<void>
  >(async () => undefined),
}));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const {
  CLAIM_WINDOW_HOURS_DEFAULT,
  joinWaitlist,
  markWaitlistPurchased,
  notifyWaitlistForUnit,
  unsubscribeFromWaitlist,
} = await import("../../src/services/inventory/waitlist.js");

/**
 * The back-in-stock waitlist (M38 T38.6a, D38.2).
 *
 * The policy under test is one sentence — as many people as there is stock,
 * oldest first — and every AC is a consequence of it. AC5 is the one with a
 * customer-experience cost either way, and the answer chosen was the fair one:
 * 500 notifications for 20 units produces 480 disappointed people.
 */
describe("back-in-stock waitlist (M38 T38.6a)", () => {
  let app: FastifyInstance;
  let productTypeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  async function unitWith(slug: string, quantity: number) {
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: `The ${slug}`,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000, reference: slug.toUpperCase() },
      },
    });
    const unit = await ensureImplicitUnit(entry.id);
    await prisma.productUnit.update({
      where: { id: unit.id },
      data: { tracksQuantity: true, quantity },
    });
    return unit.id;
  }

  /**
   * Waiters queued in a KNOWN order, with `createdAt` set explicitly.
   *
   * Forced ordering, not a timing race (AC6): rows created in a loop can share
   * a millisecond, and a test that then asserted "the oldest was notified"
   * would pass or fail on how fast the machine is.
   */
  async function queue(unitId: string, emails: readonly string[], locale = "en") {
    const ids: string[] = [];
    for (const [index, email] of emails.entries()) {
      await joinWaitlist({ productUnitId: unitId, email, locale });
      const row = await prisma.stockWaitlistEntry.update({
        where: { productUnitId_email: { productUnitId: unitId, email } },
        data: { createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)) },
      });
      ids.push(row.id);
    }
    return ids;
  }

  const notified = () =>
    notifyMock.notify.mock.calls
      .filter((call) => call[0] === "inventory.back_in_stock")
      .map((call) => ({ to: call[2]?.user, locale: call[2]?.locale, payload: call[1] }));

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    productTypeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      })
    ).id;
  });

  it("notifies exactly as many waiters as there are units, oldest first (AC6, AC5)", async () => {
    const unitId = await unitWith("bag", 2);
    await queue(unitId, ["first@x.test", "second@x.test", "third@x.test", "fourth@x.test"]);

    expect(await notifyWaitlistForUnit(unitId)).toBe(2);
    // Two units, four waiting: the two who asked first, and nobody else.
    expect(notified().map((n) => n.to)).toEqual(["first@x.test", "second@x.test"]);
  });

  it("notifies every waiter when there are more units than waiters (AC9)", async () => {
    const unitId = await unitWith("plenty", 10);
    await queue(unitId, ["a@x.test", "b@x.test"]);

    expect(await notifyWaitlistForUnit(unitId)).toBe(2);
    expect(notified()).toHaveLength(2);

    // And a second run for the same restock tells nobody again.
    expect(await notifyWaitlistForUnit(unitId)).toBe(0);
    expect(notified()).toHaveLength(2);
  });

  it("does not re-notify somebody already told (AC1, AC2)", async () => {
    const unitId = await unitWith("bag", 5);
    await queue(unitId, ["once@x.test"]);

    await notifyWaitlistForUnit(unitId);
    await notifyWaitlistForUnit(unitId);
    await notifyWaitlistForUnit(unitId);
    expect(notified().filter((n) => n.to === "once@x.test")).toHaveLength(1);
  });

  it("writes in the language the promise was made in (AC1)", async () => {
    const unitId = await unitWith("bag", 2);
    await queue(unitId, ["fa@x.test"], "fa");
    await queue(unitId, ["en@x.test"], "en");

    await notifyWaitlistForUnit(unitId);
    const byAddress = new Map(notified().map((n) => [n.to, n.locale]));
    expect(byAddress.get("fa@x.test")).toBe("fa");
    expect(byAddress.get("en@x.test")).toBe("en");
  });

  describe("the claim window (AC7, AC8)", () => {
    it("holds the slot while the claim is live, then passes it to the NEXT waiter", async () => {
      const unitId = await unitWith("contested", 1);
      await queue(unitId, ["first@x.test", "second@x.test"]);

      const start = new Date("2026-03-01T09:00:00.000Z");
      expect(await notifyWaitlistForUnit(unitId, start)).toBe(1);
      expect(notified().map((n) => n.to)).toEqual(["first@x.test"]);

      // Still inside the window: the one piece is spoken for.
      const midWindow = new Date(start.getTime() + (CLAIM_WINDOW_HOURS_DEFAULT - 1) * 3_600_000);
      expect(await notifyWaitlistForUnit(unitId, midWindow)).toBe(0);

      // The window passes without a purchase, and the slot goes to the next
      // UNNOTIFIED waiter — not back to the one whose claim lapsed, so nobody
      // is told twice about one restock.
      const afterWindow = new Date(start.getTime() + (CLAIM_WINDOW_HOURS_DEFAULT + 1) * 3_600_000);
      expect(await notifyWaitlistForUnit(unitId, afterWindow)).toBe(1);
      expect(notified().map((n) => n.to)).toEqual(["first@x.test", "second@x.test"]);
    });

    it("defaults the window to 24 hours", () => {
      expect(CLAIM_WINDOW_HOURS_DEFAULT).toBe(24);
    });

    it("keeps a notified waiter ON the list (AC8)", async () => {
      const unitId = await unitWith("kept", 1);
      await queue(unitId, ["waiter@x.test"]);
      await notifyWaitlistForUnit(unitId);

      const row = await prisma.stockWaitlistEntry.findFirstOrThrow({
        where: { productUnitId: unitId },
      });
      // Told, and still there — only a purchase or an unsubscribe removes them.
      expect(row.notifiedAt).not.toBeNull();
      expect(row.purchasedAt).toBeNull();
      expect(row.unsubscribedAt).toBeNull();
    });

    it("frees the slot as soon as the claimant buys", async () => {
      const unitId = await unitWith("bought", 1);
      await queue(unitId, ["buyer@x.test", "next@x.test"]);

      const start = new Date("2026-03-01T09:00:00.000Z");
      await notifyWaitlistForUnit(unitId, start);
      await markWaitlistPurchased(unitId, { email: "buyer@x.test" });
      // Restocked again, and the queue moves on without waiting out the window.
      await prisma.productUnit.update({ where: { id: unitId }, data: { quantity: 1 } });

      const soon = new Date(start.getTime() + 3_600_000);
      expect(await notifyWaitlistForUnit(unitId, soon)).toBe(1);
      expect(notified().map((n) => n.to)).toEqual(["buyer@x.test", "next@x.test"]);
    });
  });

  it("offers nothing a customer cannot buy: a held piece, or stock at the stop-sell line (#1278)", async () => {
    const held = await unitWith("held", 3);
    await prisma.productUnit.update({ where: { id: held }, data: { availability: "reserved" } });
    await queue(held, ["held@x.test"]);
    expect(await notifyWaitlistForUnit(held)).toBe(0);

    const stopped = await unitWith("stopped", 3);
    await prisma.productUnit.update({ where: { id: stopped }, data: { stopSellThreshold: 2 } });
    await queue(stopped, ["one@x.test", "two@x.test"]);
    // Three in the stockroom, and selling stops at two: one for sale.
    expect(await notifyWaitlistForUnit(stopped)).toBe(1);
    expect(notified().map((n) => n.to)).toEqual(["one@x.test"]);
  });

  it("says nothing at all when there is no stock", async () => {
    const unitId = await unitWith("empty", 0);
    await queue(unitId, ["hopeful@x.test"]);
    expect(await notifyWaitlistForUnit(unitId)).toBe(0);
    expect(notified()).toHaveLength(0);
  });

  describe("the public join endpoint (AC3)", () => {
    const join = (body: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/inventory/waitlist", payload: body });

    it("does not disclose whether the address is already registered", async () => {
      const unitId = await unitWith("bag", 0);
      const first = await join({ productUnitId: unitId, email: "a@x.test", consent: true });
      const second = await join({ productUnitId: unitId, email: "a@x.test", consent: true });

      expect(first.statusCode).toBe(202);
      // Byte-identical, not merely both-successful: the second join must be
      // indistinguishable from the first, or the endpoint tells whoever asked
      // that this address is on the list.
      expect(second.statusCode).toBe(first.statusCode);
      expect(second.body).toBe(first.body);
      // And it stayed one row.
      expect(await prisma.stockWaitlistEntry.count({ where: { productUnitId: unitId } })).toBe(1);
    });

    it("🔒 keeps the language it was asked in (#685)", async () => {
      const unitId = await unitWith("bag", 0);
      await app.inject({
        method: "POST",
        url: "/inventory/waitlist",
        headers: { "accept-language": "fa-IR,fa;q=0.9,en;q=0.5" },
        payload: { productUnitId: unitId, email: "fa@x.test", consent: true },
      });
      await app.inject({
        method: "POST",
        url: "/inventory/waitlist",
        payload: { productUnitId: unitId, email: "plain@x.test", consent: true },
      });

      // The route stored `request.localeCode`, which the locale plugin does not
      // fill until `onSend` — so every waiting visitor was told in the instance
      // default, with an undefined in the column and nothing to point at. The
      // pair pins it: a resolver stuck on either language fails one of these.
      const rows = await prisma.stockWaitlistEntry.findMany({ orderBy: { email: "asc" } });
      expect(rows.map((row) => `${row.email}:${row.locale}`)).toEqual([
        "fa@x.test:fa",
        "plain@x.test:en",
      ]);
    });

    it("requires explicit consent", async () => {
      const unitId = await unitWith("bag", 0);
      expect((await join({ productUnitId: unitId, email: "a@x.test" })).statusCode).toBe(400);
      expect(
        (await join({ productUnitId: unitId, email: "a@x.test", consent: false })).statusCode,
      ).toBe(400);
      expect(await prisma.stockWaitlistEntry.count()).toBe(0);
    });

    it("records the consent as a timestamp, because the row IS the record", async () => {
      const unitId = await unitWith("bag", 0);
      await join({ productUnitId: unitId, email: "a@x.test", consent: true });
      const row = await prisma.stockWaitlistEntry.findFirstOrThrow();
      expect(row.consentAt).toBeInstanceOf(Date);
    });

    it("is rate-limited", async () => {
      const unitId = await unitWith("bag", 0);
      const codes: number[] = [];
      for (let i = 0; i < 14; i += 1) {
        codes.push(
          (await join({ productUnitId: unitId, email: `x${i}@x.test`, consent: true })).statusCode,
        );
      }
      // The limit is 10/minute on this route; the tail must be refused.
      expect(codes).toContain(429);
    });
  });

  describe("unsubscribing", () => {
    it("takes them off, and stops them being notified", async () => {
      const unitId = await unitWith("bag", 5);
      await queue(unitId, ["gone@x.test", "staying@x.test"]);
      const row = await prisma.stockWaitlistEntry.findFirstOrThrow({
        where: { email: "gone@x.test" },
      });

      await unsubscribeFromWaitlist(row.unsubscribeToken);
      await notifyWaitlistForUnit(unitId);
      expect(notified().map((n) => n.to)).toEqual(["staying@x.test"]);
    });

    it("is silent about whether the token was real", async () => {
      const real = await app.inject({
        method: "POST",
        url: "/inventory/waitlist/unsubscribe/definitely-not-a-token",
      });
      // A 404 here would be a way to test tokens.
      expect(real.statusCode).toBe(200);
    });

    it("lets somebody rejoin, which revives their place at the back", async () => {
      const unitId = await unitWith("bag", 1);
      await queue(unitId, ["back@x.test"]);
      const row = await prisma.stockWaitlistEntry.findFirstOrThrow();
      await unsubscribeFromWaitlist(row.unsubscribeToken);

      await joinWaitlist({ productUnitId: unitId, email: "back@x.test" });
      const revived = await prisma.stockWaitlistEntry.findFirstOrThrow();
      expect(revived.unsubscribedAt).toBeNull();
      expect(revived.notifiedAt).toBeNull(); // asking again means telling again
      expect(await notifyWaitlistForUnit(unitId)).toBe(1);
    });
  });

  it("is included in a person's data export and erasure (AC4)", async () => {
    const { personalData } = await import("../../src/services/privacy/personal-data.js");
    const entry = personalData().StockWaitlistEntry!;
    expect(entry.holds).toBe("personal");
    // Reached by ADDRESS as well as by account: somebody may ask to be told
    // about a handbag without ever registering.
    expect(entry).toMatchObject({
      export: "full",
      erase: "delete",
      link: { by: "email", via: "email", and: "userId" },
    });
  });
});
