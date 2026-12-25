import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Whose money a payment is (#222).
 *
 * Every payment carries the organisation of the record it pays for, null for the
 * instance's, and an operator of one organisation reads its own. Before, the queue
 * answered every organisation's payments, with the payers' names, to whoever might
 * list the orders of one.
 */
vi.mock("../../src/lib/queue/queues.js", () => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asAdminWithCapability, asOperatorIn } = await import("../helpers/actors.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { startPayment } = await import("../../src/services/payments/payment-start.service.js");
const { refuseUnrecordedConfirmation } =
  await import("../../src/services/payments/unrecorded-confirmation.service.js");
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");
const { createWalletDeposit } =
  await import("../../src/repositories/wallet/wallet-deposit.repository.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(() => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await prisma.paymentMethod.create({
    data: { key: "bank", title: "Bank", providerKey: "offline", isOffline: true },
  });
});

const shopNamed = (key: string) => prisma.organization.create({ data: { key, name: key } });

const orderIn = (organizationId: string, number: string) =>
  createOrder({
    organizationId,
    userId: null,
    email: `${number}@example.test`,
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: number, unitPriceCents: 10000 }],
  });

const pay = (kind: string, id: string, userId: string | null = null) =>
  startPayment({ payable: { kind, id }, actor: { userId }, authorised: true, methodKey: "bank" });

async function topUp() {
  const user = await prisma.user.create({ data: { email: "saver@example.test" } });
  const wallet = await walletRepo.ensureWallet({
    ownerUserId: user.id,
    currencyCode: "EUR",
    code: "main",
    title: "Main",
    isDefault: true,
  });
  const deposit = await createWalletDeposit({
    walletId: wallet.id,
    amountMinor: 4000,
    currencyCode: "EUR",
  });
  await pay("wallet_deposit", deposit.id, user.id);
}

/** Every payment there is, by what it is for. */
const owners = async () =>
  (
    await prisma.paymentTransaction.findMany({
      select: { relatedId: true, organizationId: true, direction: true },
      orderBy: { createdAt: "asc" },
    })
  ).map(({ organizationId }) => organizationId);

const listed = async (headers: Record<string, string>, query = "") => {
  const res = await app.inject({ url: `/admin/payments/transactions${query}`, headers });
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json<{
    total: number;
    counts?: Record<string, number>;
    transactions: { relatedId: string; organizationId: string | null }[];
  }>();
  return { ...body, ids: body.transactions.map((one) => one.relatedId).sort() };
};

describe("a payment says whose money it is", () => {
  it("🔴 wherever it is made: started, recorded by hand, returned by hand, or told by a gateway", async () => {
    const shop = await shopNamed("one");
    const order = await orderIn(shop.id, "A-1");
    await pay("order", order.id);

    const desk = await asOperatorIn(app, shop, ["orders:manage", "order_payments:manage"]);
    for (const [path, amountCents] of [
      ["payments", 3000],
      ["payments/returns", 1000],
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/${path}`,
        headers: { ...desk.headers, "idempotency-key": `key-${path}` },
        payload: {
          amountCents,
          method: "cash",
          ...(path === "payments" ? {} : { reason: "Given back" }),
        },
      });
      expect(res.statusCode, `${path}: ${res.body}`).toBeLessThan(300);
    }

    await refuseUnrecordedConfirmation({
      providerKey: "stripe",
      providerRef: "pi_1",
      payable: { kind: "order", id: order.id },
      owed: { amountMinor: 10000, currencyCode: "EUR", userId: null },
      reported: { amountMinor: 1, currencyCode: "EUR" },
      source: "test",
    });
    expect(await owners()).toEqual([shop.id, shop.id, shop.id, shop.id]);
  });

  it("and a wallet's top-up is the instance's", async () => {
    await topUp();
    expect(await owners()).toEqual([null]);
  });

  it("an order never changes organisation, so the two cannot come to disagree", () => {
    // Nothing keeps the pair in step after the payment is made: what would have
    // to is a write of an order's organisation, and there is none.
    const files = execFileSync("git", ["grep", "-lE", 'order\\.update|UPDATE "?orders', "src"], {
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .filter((file) => !file.includes("generated"));
    expect(files.length).toBeGreaterThan(5);
    const moving = files.filter((file) => {
      const source = readFileSync(file, "utf8");
      const writes = source.match(/order\.update(Many)?\(\{[\s\S]*?\n\s*\}\);/g) ?? [];
      return (
        writes.some((write) => /data:[\s\S]*\borganizationId\b/.test(write)) ||
        /UPDATE "?orders"?[^`]*SET[^`]*organization_id"? =/.test(source)
      );
    });
    expect(moving).toEqual([]);
  });
});

describe("GET /admin/payments/transactions", () => {
  it("🔴 answers an operator of one organisation its own payments, their counts and no top-up", async () => {
    const [one, two] = [await shopNamed("one"), await shopNamed("two")];
    const mine = await orderIn(one.id, "A-1");
    const theirs = await orderIn(two.id, "B-1");
    await pay("order", mine.id);
    await pay("order", theirs.id);
    await topUp();

    const seller = await asOperatorIn(app, one, ["orders:manage", "payments:review"]);
    const own = await listed(seller.headers, "?counts=pending");
    expect(own.ids).toEqual([mine.id]);
    expect([own.total, own.counts]).toEqual([1, { pending: 1 }]);
    expect(own.transactions[0]!.organizationId).toBe(one.id);
    // Named outright, another's payment is as absent as one that never was.
    expect((await listed(seller.headers, `?orderId=${theirs.id}`)).total).toBe(0);

    // The instance reads them all, as before, each saying whose it is.
    const root = await asAdminWithCapability(app, ["orders:manage", "payments:review"]);
    const all = await listed({ cookie: root.cookie });
    expect(all.total).toBe(3);
    expect(new Set(all.transactions.map((row) => row.organizationId))).toEqual(
      new Set([one.id, two.id, null]),
    );
  });

  it("a queue held across organisations is read across them, and only that one", async () => {
    const [one, two] = [await shopNamed("one"), await shopNamed("two")];
    const orders = [await orderIn(one.id, "A-1"), await orderIn(two.id, "B-1")];
    for (const order of orders) await pay("order", order.id);
    await topUp();
    const desk = await asOperatorIn(app, one, [
      "orders:manage@all_orgs" as never,
      "payments:review",
    ]);
    expect((await listed(desk.headers)).ids).toEqual(orders.map((order) => order.id).sort());
  });
});

describe("the payments made before the column", () => {
  const migration = readFileSync(
    join("prisma/migrations/20270128090004_commerce__order_payments_organization/migration.sql"),
    "utf8",
  );
  const [fill, ...rest] = migration.split(/(?=^DO \$\$)/m);
  const check = rest.join("").slice(0, rest.join("").indexOf("END $$;") + "END $$;".length);

  it("take their order's organisation, and the check refuses one left without", async () => {
    const shop = await shopNamed("one");
    const order = await orderIn(shop.id, "A-1");
    await pay("order", order.id);
    await topUp();
    await prisma.paymentTransaction.updateMany({ data: { organizationId: null } });
    await expect(prisma.$executeRawUnsafe(check)).rejects.toThrow(/organisation of their order/);

    await prisma.$executeRawUnsafe(fill!.replace(/^--.*$/gm, ""));
    expect(await owners()).toEqual([shop.id, null]);
    await prisma.$executeRawUnsafe(check);
  });
});
