import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";
import { makeCoupon } from "../helpers/coupons.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { recomposeOrderMoney } = await import("../../src/services/order/order-recompose.js");

/**
 * What an edit leaves on a placed order that has VAT, an agreed price and codes
 * (#10: F-113, F-114, F-115, F-123, F-200, F-637).
 *
 * The orders are finalised at the desk, so they carry the rules they were
 * priced under. `order-edit.test.ts` edits orders with no VAT and no frozen
 * rules, which is why it was green while every figure here was wrong.
 */
describe("the money of an edited order (#10)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let customerId: string;
  let slugs = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  async function shop(behavior: "INCLUSIVE" | "EXCLUSIVE", values: Record<string, unknown> = {}) {
    await prisma.contentType.update({
      where: { key: "product" },
      data: { config: { sale: { enabled: true, values: { tax_behavior: behavior, ...values } } } },
    });
    await bustSaleRules();
  }

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: standard.id,
        taxZoneId: zone.id,
        name: "VAT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await bustCurrencyCache();
    await shop("INCLUSIVE");
    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    customerId = (await prisma.user.create({ data: { email: "buyer@x.com" } })).id;
  });

  async function call(method: "POST" | "PUT" | "DELETE" | "GET", url: string, payload?: object) {
    const draftId = /drafts\/([^/]+)/.exec(url)?.[1];
    const version = draftId
      ? (await prisma.order.findUniqueOrThrow({ where: { id: draftId } })).version
      : null;
    return app.inject({
      method,
      url: `/admin/orders${url}`,
      headers: { cookie, ...(version === null ? {} : { "if-match": String(version) }) },
      ...(payload ? { payload } : {}),
    });
  }
  const ok = (res: { statusCode: number; body: string }, status = 200) =>
    expect([res.statusCode, res.body]).toEqual([status, res.body]);

  async function piece(priceCents: number): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(slugs += 1)}`;
    return (
      await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: slug,
          slug,
          status: "PUBLISHED",
          data: { price_cents: priceCents, availability: "in_stock", product_kind: "SERVICE" },
        },
      })
    ).id;
  }

  async function draft(prices: number[]) {
    const ids = await Promise.all(prices.map(piece));
    const res = await call("POST", "/drafts", {
      userId: customerId,
      lines: ids.map((productEntryId) => ({ productEntryId })),
    });
    ok(res, 201);
    return res.json().order as { id: string };
  }

  async function finalise(id: string) {
    ok(
      await call("POST", `/drafts/${id}/finalise`, {
        consent: { channel: "phone", docVersion: "1.0" },
      }),
    );
    return read(id);
  }

  const read = (id: string) =>
    prisma.order.findUniqueOrThrow({
      where: { id },
      include: { lines: { orderBy: { unitPriceCents: "asc" } } },
    });

  /** The lines sum to the order, and net and VAT make the total. */
  function reconciles(order: Awaited<ReturnType<typeof read>>) {
    const sum = (pick: (line: (typeof order.lines)[number]) => number) =>
      order.lines.reduce((total, line) => total + pick(line), 0);
    expect(order.netCents + order.vatCents, "net + VAT is not the total").toBe(order.totalCents);
    expect(
      sum((l) => l.netCents ?? 0),
      "the lines' net is not the order's",
    ).toBe(order.netCents);
    expect(
      sum((l) => l.taxCents ?? 0),
      "the lines' VAT is not the order's",
    ).toBe(order.vatCents);
    expect(
      (order.taxBreakdown as { amountMinor: number }[]).reduce((t, c) => t + c.amountMinor, 0),
    ).toBe(order.vatCents);
  }

  it("an order nobody edited is computed again to the figures it was placed with", async () => {
    for (const behavior of ["INCLUSIVE", "EXCLUSIVE"] as const) {
      await shop(behavior);
      const { id } = await draft([10007, 20011, 333]);
      ok(await call("PUT", `/drafts/${id}/adjustment`, { amountCents: 3331, reason: "Goodwill." }));
      const order = await finalise(id);
      const again = recomposeOrderMoney(order, order.lines, order.discountCents);
      expect(again).toMatchObject({
        subtotalCents: order.subtotalCents,
        discountCents: order.discountCents,
        totalCents: order.totalCents,
        netCents: order.netCents,
        vatCents: order.vatCents,
        breakdown: order.taxBreakdown,
      });
    }
  });

  it("🔴 F-114: removing a line with an agreed price takes off what was agreed, and its VAT", async () => {
    const { id } = await draft([12200, 24400]);
    const dear = (await read(id)).lines[1]!;
    ok(
      await call("PUT", `/drafts/${id}/lines/${dear.id}/price`, {
        unitPriceCents: 18300,
        reason: "Agreed on the phone.",
      }),
    );
    const placed = await finalise(id);
    expect(placed.totalCents).toBe(30500);

    ok(await call("DELETE", `/${id}/lines/${dear.id}`));
    const after = await read(id);
    expect(after.totalCents).toBe(12200);
    expect([after.netCents, after.vatCents]).toEqual([10000, 2200]);
    reconciles(after);
  });

  it("🔴 F-114: an added line carries its VAT, on prices with it and on prices without it", async () => {
    for (const [behavior, total, net, vat] of [
      ["INCLUSIVE", 24400, 20000, 4400],
      ["EXCLUSIVE", 29768, 24400, 5368],
    ] as const) {
      await shop(behavior);
      const { id } = await draft([12200]);
      await finalise(id);
      ok(
        await call("POST", `/${id}/lines`, {
          productEntryId: await piece(12200),
          title: "Extra",
          unitPriceCents: 12200,
          kind: "SERVICE",
        }),
        201,
      );
      const after = await read(id);
      expect([after.totalCents, after.netCents, after.vatCents], behavior).toEqual([
        total,
        net,
        vat,
      ]);
      reconciles(after);
    }
  });

  it("🔴 F-114: the rate is the one the order was placed at, not today's", async () => {
    const { id } = await draft([12200, 12200]);
    const placed = await finalise(id);
    await prisma.taxRate.updateMany({
      data: { components: [{ key: "vat", label: "VAT", percent: 10 }] },
    });
    await bustSaleRules();
    ok(await call("DELETE", `/${id}/lines/${placed.lines[0]!.id}`));
    const after = await read(id);
    expect([after.netCents, after.vatCents]).toEqual([10000, 2200]);
  });

  it("two operators taking one of two lines each leave the order one line", async () => {
    const { id } = await draft([12200, 24400]);
    const { lines } = await finalise(id);
    const results = await Promise.all(
      lines.map((line) => call("DELETE", `/${id}/lines/${line.id}`)),
    );
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    const after = await read(id);
    expect(after.lines).toHaveLength(1);
    reconciles(after);
  });

  async function withCodes(codes: [string, number][]) {
    await shop("INCLUSIVE", { coupons_max_per_cart: codes.length });
    const { id } = await draft([12200]);
    for (const [code, percent] of codes) {
      await makeCoupon({
        data: { code, isActive: true, rules: [{ type: "PERCENTAGE", config: { percent } }] },
      });
      ok(await call("POST", `/drafts/${id}/coupons`, { code }));
    }
    return finalise(id);
  }
  const release = (id: string, code: string) =>
    call("POST", `/${id}/coupons/${code}/release`, { reason: "Issued by mistake." });

  it("🔴 F-113: releasing a code gives the VAT inside its discount back too", async () => {
    const order = await withCodes([["TEN", 10]]);
    expect(order.totalCents).toBe(10980);
    ok(await release(order.id, "TEN"));
    const after = await read(order.id);
    expect([after.totalCents, after.netCents, after.vatCents]).toEqual([12200, 10000, 2200]);
    reconciles(after);
  });

  it("🔴 F-113: each of two codes is released by itself, the second one first", async () => {
    // 12200, less 10%, less half of what is left: 1220 and 5490.
    const order = await withCodes([
      ["TEN", 10],
      ["HALF", 50],
    ]);
    expect(order.totalCents).toBe(5490);

    const half = await release(order.id, "HALF");
    ok(half);
    expect(half.json().restoredCents).toBe(5490);
    let after = await read(order.id);
    expect([after.totalCents, after.couponCode]).toEqual([10980, "TEN"]);
    expect((after.rulesSnapshot as { couponCodes: string[] }).couponCodes).toEqual(["TEN"]);
    // A second click changes nothing.
    expect((await release(order.id, "HALF")).json().restoredCents).toBe(0);

    ok(await release(order.id, "TEN"));
    after = await read(order.id);
    expect([after.totalCents, after.discountCents, after.couponCode]).toEqual([12200, 0, null]);
    reconciles(after);
    expect(await prisma.couponRedemption.count({ where: { status: "RELEASED" } })).toBe(2);
  });

  it("🔴 F-113: a code whose own amount was never recorded is not guessed at", async () => {
    const order = await withCodes([
      ["TEN", 10],
      ["HALF", 50],
    ]);
    await prisma.couponRedemption.updateMany({ data: { discountMinor: null } });
    const res = await release(order.id, "TEN");
    expect([res.statusCode, res.json().error.key]).toEqual([409, "coupon.release_share_unknown"]);
    expect((await read(order.id)).totalCents).toBe(5490);
  });

  it("🔴 F-113: an invoiced order refuses the release, as it refuses every change of its amount", async () => {
    const order = await withCodes([["TEN", 10]]);
    await prisma.order.update({ where: { id: order.id }, data: { invoiceNumber: "INV-1" } });
    const res = await release(order.id, "TEN");
    expect([res.statusCode, res.json().error.key]).toEqual([409, "order_desk.edit_invoiced"]);
    expect((await read(order.id)).totalCents).toBe(10980);
  });

  const ADDRESS = { address1: "Via Nuova 9", city: "Rome", zip: "00100", countryCode: "IT" };

  it("🔴 F-115: a draft is not edited by the placed order's routes", async () => {
    const { id } = await draft([12200, 12200]);
    const line = (await read(id)).lines[0]!.id;
    const answers = [
      await call("POST", `/${id}/lines`, {
        productEntryId: await piece(100),
        title: "Side door",
        unitPriceCents: 1,
        kind: "SERVICE",
      }),
      await call("DELETE", `/${id}/lines/${line}`),
      await call("PUT", `/${id}/address`, { address: ADDRESS }),
    ];
    expect(answers.map((res) => [res.statusCode, res.json().error?.key])).toEqual(
      answers.map(() => [409, "order_desk.edit_draft"]),
    );
    expect((await call("GET", `/${id}/edit-policy`)).json().policy.refusedBecause).toBe(
      "order_desk.edit_draft",
    );
    expect((await read(id)).lines).toHaveLength(2);
  });

  it("🔴 F-123: an address is corrected, never cleared, and a refusal mails nobody", async () => {
    const { id } = await draft([12200]);
    await finalise(id);
    ok(await call("PUT", `/${id}/address`, { address: ADDRESS }));
    mockNotify.notify.mockClear();

    const res = await call("PUT", `/${id}/address`, { address: null });
    expect(res.statusCode).toBe(400);
    expect((await read(id)).shipTo).toEqual(ADDRESS);
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("🔴 F-637: every correction is mailed, in the customer's language; a repeat is not", async () => {
    const { id } = await draft([12200]);
    await finalise(id);
    await prisma.order.update({ where: { id }, data: { locale: "fa" } });
    mockNotify.notify.mockClear();

    ok(await call("PUT", `/${id}/address`, { address: ADDRESS }));
    ok(await call("PUT", `/${id}/address`, { address: ADDRESS }));
    ok(await call("PUT", `/${id}/address`, { address: { ...ADDRESS, address1: "Via Nuova 90" } }));

    const calls = mockNotify.notify.mock.calls.filter(([key]) => key === "order.edited");
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map(([, , options]) => options.dedupeKey)).size).toBe(2);
    for (const [, variables, options] of calls) {
      expect(options.locale).toBe("fa");
      expect(variables.summary).toBe("نشانی تحویل اصلاح شد");
    }
  });

  it("🔴 F-200: a reopened order's address can be corrected, and its lines cannot", async () => {
    const { id } = await draft([12200, 12200]);
    const { lines } = await finalise(id);
    await prisma.order.update({ where: { id }, data: { stateKey: "delivered" } });
    const correct = () => call("PUT", `/${id}/address`, { address: ADDRESS });
    expect((await correct()).json().error.key).toBe("order_desk.edit_terminal");

    ok(await call("POST", `/${id}/close`));
    expect((await correct()).json().error.key).toBe("order_close.edit_closed");
    ok(await call("POST", `/${id}/reopen`, { reason: "The address on file is wrong." }));

    ok(await correct());
    expect((await read(id)).shipTo).toEqual(ADDRESS);
    const line = await call("DELETE", `/${id}/lines/${lines[0]!.id}`);
    expect([line.statusCode, line.json().error.key]).toEqual([409, "order_desk.edit_terminal"]);
  });
});
