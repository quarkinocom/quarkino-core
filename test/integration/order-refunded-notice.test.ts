import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => queues);
const mocked = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mocked);
const stripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  cancelPaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_x"),
  refundPaymentIntent: vi.fn(),
}));
vi.mock("../../src/lib/stripe/stripe.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/stripe/stripe.js")>()),
  ...stripe,
}));

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { composeFirstParty } = await import("../helpers/composition.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { takeForAnOrder } = await import("../../src/services/checkout/stripe-webhook.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { refundOrderPayment } = await import("../../src/services/order/refund-claim.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");

await composeFirstParty();

/**
 * The refund move tells the buyer from the code, and its stored row names no
 * event: the release before refused to start on a row that did (#69).
 */
const announced = () =>
  mocked.notify.mock.calls.map(([event]) => event as string).filter((e) => e.startsWith("order."));
const refundMove = () => prisma.orderTransition.findUniqueOrThrow({ where: { key: "refund" } });

let n = 0;
async function paidByCard() {
  const number = `ORD-RN-${++n}`;
  const order = await makeFiscalOrder({
    number,
    email: `${number.toLowerCase()}@example.test`,
    lines: [{ title: "Tote", unitPriceMinor: 100_00, netMinor: 81_97, taxMinor: 18_03 }],
  });
  await prisma.order.update({
    where: { id: order.id },
    data: { stateKey: "paid", paymentProviderKey: "stripe" },
  });
  return order;
}
const gatewayNotice = (order: { paymentIntentId: string | null }) =>
  takeForAnOrder({
    providerKey: "stripe",
    kind: "refunded",
    providerRef: order.paymentIntentId,
    metadata: {},
    amountMinor: 100_00,
    currencyCode: "EUR",
  } as unknown as Parameters<typeof takeForAnOrder>[0]);

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  bustWorkflowCache();
  await seedSellerIdentity();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  vi.clearAllMocks();
  stripe.refundPaymentIntent.mockResolvedValue("re_ours");
});

describe("an order refunded tells its buyer once, with nothing stored on the move", () => {
  it("🔴 the shipped move names no event", async () => {
    expect((await refundMove()).postEffectKeys).toEqual([]);
  });

  it("🔴 refunded by us at the gateway, and announced by it afterwards: once", async () => {
    const order = await paidByCard();
    await transitionOrder(order.id, "refunded", { kind: "system", reason: "test" });
    expect(announced()).toEqual(["order.refunded"]);
    await gatewayNotice(order);
    expect(announced()).toEqual(["order.refunded"]);
    expect(
      await prisma.orderEffectRun.findMany({
        where: { orderId: order.id, kind: "POST" },
        select: { effectKey: true, outcome: true },
      }),
    ).toEqual([{ effectKey: "post.notify:order.refunded", outcome: "SUCCEEDED" }]);
  });

  it("🔴 refunded at the gateway's own site, told twice by it: once", async () => {
    const order = await paidByCard();
    await gatewayNotice(order);
    await gatewayNotice(order);
    expect(announced()).toEqual(["order.refunded"]);
  });

  it("🔴 the whole of it paid back by a claim, which the gateway then announces: once", async () => {
    const order = await paidByCard();
    await refundOrderPayment(order.id, 100_00, { key: "refund:claim:c1" });
    expect(announced()).toEqual([]);
    await gatewayNotice(order);
    expect(announced()).toEqual(["order.refunded"]);
  });

  it("🔴 an operator's own notice on the move replaces it; another post-effect does not", async () => {
    const give = async (postEffectKeys: string[]) => {
      await prisma.orderTransition.update({ where: { key: "refund" }, data: { postEffectKeys } });
      bustWorkflowCache();
      mocked.notify.mockClear();
      await gatewayNotice(await paidByCard());
      return announced();
    };
    expect(await give(["post.notify:order.state_changed"])).toEqual(["order.state_changed"]);
    expect(await give(["post.notify_ops:order.paid.ops"])).toEqual([
      "order.paid.ops",
      "order.refunded",
    ]);
  });
});

describe("the migration that takes the stored notice back", () => {
  it("🔴 empties exactly what the one before wrote, and leaves an operator's own", async () => {
    const run = (name: string) => {
      const sql = readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8");
      return Promise.all(
        sql
          .split(";")
          .filter((part) => /^UPDATE/m.test(part))
          .map((statement) => prisma.$executeRawUnsafe(statement)),
      );
    };
    const after = async (postEffectKeys: string[]) => {
      await prisma.orderTransition.update({ where: { key: "refund" }, data: { postEffectKeys } });
      await run("20270213090100_commerce__order_refunded_notice");
      await run("20270213090500_commerce__refund_notice_from_code");
      return (await refundMove()).postEffectKeys;
    };
    expect(await after([])).toEqual([]);
    expect(await after(["post.notify:order.state_changed"])).toEqual([
      "post.notify:order.state_changed",
    ]);
  });
});
