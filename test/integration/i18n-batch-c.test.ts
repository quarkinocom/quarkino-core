import { readdirSync, readFileSync, statSync } from "node:fs";
import { giveSystemRole } from "../helpers/actors.js";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/cache/locale-cache.js", () => ({
  getCachedLocaleConfig: vi.fn(async () => null),
  setCachedLocaleConfig: vi.fn(async () => {}),
  bustLocaleConfigCache: vi.fn(async () => {}),
  LOCALE_CONFIG_TTL_SECONDS: 60,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { evaluateCoupon } = await import("../../src/services/coupon/engine.js");
const { resolveMessage } = await import("../../src/i18n/message-catalog.js");

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/** Batch C dirs migrated to message keys (M27 T27.8): commerce. */
const BATCH_C_DIRS = [
  "src/services/cart",
  "src/services/coupon",
  "src/services/checkout",
  "src/services/order",
  "src/services/shipping",
];

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsFiles(full));
    else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

describe("M27 T27.8 — batch C (commerce) is fully message-keyed", () => {
  it("has no literal-string throws left in cart/coupon/checkout/order/shipping", () => {
    const literalThrow = /throw new [A-Za-z]+Error\("/;
    const offenders: string[] = [];
    for (const dir of BATCH_C_DIRS) {
      for (const file of tsFiles(dir)) {
        if (literalThrow.test(readFileSync(file, "utf8"))) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("has no ValidationError thrown with a literal string message", () => {
    const stringMessage = /ValidationError\([^,)]+,\s*"/;
    const offenders: string[] = [];
    for (const dir of BATCH_C_DIRS) {
      for (const file of tsFiles(dir)) {
        if (stringMessage.test(readFileSync(file, "utf8"))) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("M27 T27.8 — the coupon engine surfaces a localizable reason key + params", () => {
  const line = () => ({
    productId: "p1",
    unitPriceCents: 5000,
    quantity: 1,
    brandId: null,
    collectionIds: [],
  });
  const ctx = () => ({
    now: new Date(),
    currency: "EUR",
    destinationCountry: null,
    destinationDivisionPath: null,
    lines: [line()],
    subtotalCents: 5000,
    customer: null,
    hasPriorOrders: false,
    couponGlobalRedemptions: 0,
    couponCustomerRedemptions: 0,
    rulebookRedemptions: null,
    rulebookCustomerRedemptions: null,
    inAudience: null,
  });

  it("a MIN_TOTAL rejection carries coupon.min_subtotal + the amount, localized to fa", async () => {
    const result = evaluateCoupon(
      { isActive: true, rules: [{ type: "MIN_TOTAL", config: { cents: 100000 } }] },
      ctx(),
    );
    expect(result.eligible).toBe(false);
    expect(result.reasonKey).toBe("coupon.min_subtotal");
    // The rule reports the figure; the code that reports the refusal writes it in the cart's
    // currency (F-635).
    expect(result.reasonParams).toEqual({ amountMinor: 100000 });
    const { writeReasonParams } = await import("../../src/services/coupon/reason-params.js");
    const params = await writeReasonParams(result.reasonParams, "EUR");
    expect(params?.amount).toContain("1,000.00");

    expect(resolveMessage(result.reasonKey!, "fa", { params })).toBe(
      `برای استفاده از این کد حداقل ${params?.amount} خرید کنید.`,
    );
    expect(resolveMessage(result.reasonKey!, "en", { params })).toBe(
      `Spend at least ${params?.amount} to use this code.`,
    );
  });
});

describe("M27 T27.8 — batch C errors localize on the wire", () => {
  let app: FastifyInstance;
  const adminCookie = async () => {
    const a = await prisma.user.create({
      data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(a.id, "super_admin");
    return `access_token=${app.jwt.sign({ userId: a.id })}`;
  };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("a missing order is localized fa/en (order.not_found)", async () => {
    const cookie = await adminCookie();
    const fa = await app.inject({
      method: "GET",
      url: "/admin/orders/does-not-exist?locale=fa",
      headers: { cookie },
    });
    expect(fa.statusCode).toBe(404);
    expect(fa.json().error).toMatchObject({ code: "NOT_FOUND", message: "سفارش یافت نشد." });
    expect(fa.headers["content-language"]).toBe("fa");

    const en = await app.inject({
      method: "GET",
      url: "/admin/orders/does-not-exist?locale=en",
      headers: { cookie },
    });
    expect(en.statusCode).toBe(404);
    expect(en.json().error.message).toBe("Order not found.");
  });
});
