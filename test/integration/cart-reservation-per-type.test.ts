import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A per-type reservation rule reaches the cart (#854).
 *
 * 🔴 THE DEFECT. `reserveCart` called `getReservationConfig()` with no type key,
 * **three lines above** a `buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, … })`
 * that already had one. With no type key `resolveSaleRules` never looks at a
 * content type's rule at all, so the whole `type rule` step of the chain was
 * skipped: an operator switching "Reserve the piece" off on the shop type saw
 * the toggle store, saw it read back exactly as written, and it did nothing.
 * `placeReservation` carried the identical omission.
 *
 * That is worse than a setting that does not exist. A control that stores, reads
 * back and has no effect is one an operator has every reason to trust.
 *
 * ## Which type key a cart resolves, and why
 *
 * `PRODUCT_TYPE_KEY`, the same one the price context beside it is given.
 * `placeReservation` could have resolved the entry's OWN content type — it has a
 * `productEntryId` — and that would be more precise for one piece. It is still
 * the wrong answer, for two reasons and the second decides it:
 *
 *   - every other commerce reader on this path resolves against
 *     `PRODUCT_TYPE_KEY` — the price context, shipping, the wallet, coupons — so
 *     a different choice here makes the reservation rule the one answer that
 *     disagrees about which shop it is in;
 *   - `reserveCart` holds a whole basket **all-or-nothing**, so it must pick ONE
 *     rule however many types its lines span. Two doors answering differently
 *     for the same piece is precisely what this issue is about, and per-entry
 *     resolution would have built that in.
 *
 * ## The premise is asserted before the behaviour
 *
 * Every case that writes a rule asserts the write LANDED first. Without that, a
 * red "the cart ignored the rule" is indistinguishable from "the panel refused
 * to store it", and those need different repairs.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { seedShop, setCommerceSetting, setFeature, makeProduct, openGuestCart, addLine } =
  await import("../endpoint/cart/_fixtures.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { placeReservation } = await import("../../src/services/cart/reservation.service.js");
const { getReservationConfig } = await import("../../src/services/commerce/commerce-settings.js");
const { PRODUCT_TYPE_KEY } = await import("../../src/services/catalog/catalog-read.service.js");

describe("a per-type reservation rule reaches the cart (#854)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await seedShop();
    await bustSaleRules();
  });

  const reserve = (cookie: string) =>
    app.inject({ method: "POST", url: "/cart/reserve", headers: { cookie } });

  /**
   * Write a sale rule on the shop type, the way the admin door does, and assert
   * it LANDED — AC5. A failing behaviour assertion below is then the cart
   * ignoring the rule, and never the rule failing to store.
   */
  async function ruleOnTheShopType(values: Record<string, boolean | number | string>) {
    // Upsert: the shop type is created lazily by `makeProduct`, so a case that
    // writes the rule before it builds a basket would otherwise fail on a
    // missing row rather than on anything it is testing.
    await prisma.contentType.upsert({
      where: { key: PRODUCT_TYPE_KEY },
      update: { config: { sale: { enabled: true, values } } },
      create: {
        key: PRODUCT_TYPE_KEY,
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values } },
      },
    });
    await bustSaleRules();
    const resolved = await getReservationConfig(PRODUCT_TYPE_KEY);
    return resolved;
  }

  async function basket(prefix: string) {
    const cookie = await openGuestCart(app);
    const product = await makeProduct(`${prefix}-0`, 100_000);
    await addLine(app, cookie, product.id);
    return { cookie, productId: product.id };
  }

  it("🔴 AC5+AC1 — `reserve_enabled: false` on the shop type refuses the reserve", async () => {
    const { cookie } = await basket("off");

    // The premise. If this is wrong the case below proves nothing.
    const resolved = await ruleOnTheShopType({ reserve_enabled: false });
    expect(
      resolved.enabled,
      "the rule did not store — this is a panel defect, not a cart one",
    ).toBe(false);

    const res = await reserve(cookie);
    expect(res.statusCode, res.body).toBe(403);
    expect(await prisma.reservation.count()).toBe(0);
  });

  it("AC1 control — with the same rule ON, the same basket reserves", async () => {
    // Without this, an endpoint that refused every reserve would satisfy the
    // case above. Same fixture, one field different.
    const { cookie } = await basket("on");
    expect((await ruleOnTheShopType({ reserve_enabled: true })).enabled).toBe(true);

    const res = await reserve(cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.reservation.count()).toBe(1);
  });

  it("🔴 AC2 — `reserve_ttl_hours` on the shop type decides the stored expiry", async () => {
    const resolved = await ruleOnTheShopType({ reserve_enabled: true, reserve_ttl_hours: 3 });
    expect(resolved.ttlHours, "the rule did not store").toBe(3);

    const before = Date.now();
    const { cookie, productId } = await basket("ttl");
    expect((await reserve(cookie)).statusCode).toBe(200);

    // The stored row, not the response: the hold snapshots its own expiry and
    // that snapshot is what releases the piece.
    const hold = await prisma.reservation.findFirstOrThrow({
      where: { productEntryId: productId },
    });
    const hours = (hold.expiresAt.getTime() - before) / 3_600_000;
    expect(hours).toBeGreaterThan(2.9);
    expect(hours).toBeLessThan(3.6);
  });

  it("🔴 AC3 — the legacy global row still governs a shop that never opened the panel", async () => {
    // The chain is type rule → legacy setting → panel default, and this is the
    // middle step. An instance that has never written a sale rule must behave
    // exactly as it did before the panel existed.
    await setCommerceSetting("reserve_ttl_hours", "NUMBER", 2);
    await bustSaleRules();
    expect((await getReservationConfig(PRODUCT_TYPE_KEY)).ttlHours).toBe(2);

    const before = Date.now();
    const { cookie, productId } = await basket("legacy");
    expect((await reserve(cookie)).statusCode).toBe(200);
    const hold = await prisma.reservation.findFirstOrThrow({
      where: { productEntryId: productId },
    });
    const hours = (hold.expiresAt.getTime() - before) / 3_600_000;
    expect(hours).toBeGreaterThan(1.9);
    expect(hours).toBeLessThan(2.6);
  });

  it("🔴 AC3 — and a type rule BEATS the legacy row, which is the ordering", async () => {
    // Both levers set to different figures, so the answer names which one won.
    // With only one set, "the rule works" and "the legacy row works" produce the
    // same observation.
    await setCommerceSetting("reserve_ttl_hours", "NUMBER", 2);
    const resolved = await ruleOnTheShopType({ reserve_enabled: true, reserve_ttl_hours: 5 });
    expect(resolved.ttlHours).toBe(5);

    const before = Date.now();
    const { cookie, productId } = await basket("both");
    expect((await reserve(cookie)).statusCode).toBe(200);
    const hold = await prisma.reservation.findFirstOrThrow({
      where: { productEntryId: productId },
    });
    const hours = (hold.expiresAt.getTime() - before) / 3_600_000;
    expect(hours, "the legacy row won, so the type rule is not consulted first").toBeGreaterThan(
      4.9,
    );
    expect(hours).toBeLessThan(5.6);
  });

  it("🔴 AC4 — the other door answers the same way for the same piece", async () => {
    // `placeReservation` is the single-piece door and it carried the identical
    // omission. Asserted separately rather than inferred from the cart's answer:
    // the two doors sharing a rule is the CLAIM, and they had been disagreeing
    // with the same shop for as long as the rule existed.
    expect((await ruleOnTheShopType({ reserve_enabled: false })).enabled).toBe(false);
    const product = await makeProduct("single-off", 100_000);
    await expect(placeReservation(product.id, null)).rejects.toMatchObject({ statusCode: 403 });
    expect(await prisma.reservation.count()).toBe(0);
  });

  it("🔴 AC4 — and the same TTL, to the same figure", async () => {
    // A door that merely REFUSES in step with the other could still be reading a
    // different number when it accepts.
    expect(
      (await ruleOnTheShopType({ reserve_enabled: true, reserve_ttl_hours: 7 })).ttlHours,
    ).toBe(7);
    const before = Date.now();
    const product = await makeProduct("single-ttl", 100_000);
    const placed = await placeReservation(product.id, null);
    const hours = (placed.expiresAt.getTime() - before) / 3_600_000;
    expect(hours).toBeGreaterThan(6.9);
    expect(hours).toBeLessThan(7.6);
  });
});
