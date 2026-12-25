import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { raiseClaim, decideClaimItem } =
  await import("../../src/services/order/claim/claim.service.js");
const { transitionClaim } =
  await import("../../src/services/order/claim/claim-transition.service.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { refundOrderPayment } = await import("../../src/services/order/refund-claim.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
import { composeFirstParty } from "../helpers/composition.js";
import type {
  PaymentProvider,
  PaymentRefundInput,
} from "../../src/services/payments/providers/types.js";

await composeFirstParty();

const inRootOrg = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

/**
 * A free gift wrapping is a line at 0 on the order, so the shop knows which
 * one was chosen. Here the money goes back through the paths a shop uses:
 * `refundOrderPayment` straight, and a return claim, which refunds through it
 * and issues the credit note. The wrapping must take nothing from either: the
 * gateway is asked for what the priced lines cost, and the credit note names
 * the priced lines alone.
 */
describe("a refund of an order with a free gift wrapping", () => {
  let refunds: PaymentRefundInput[] = [];

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
    refund: (input) => {
      refunds.push(input);
      return Promise.resolve({ kind: "gateway" as const, ref: `re_${refunds.length}` });
    },
  };

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    refunds = [];
    addTestPaymentProvider(fake);
    vi.clearAllMocks();
  });

  afterEach(() => {
    removeTestPaymentProvider("fake");
  });

  /** A €60 tote and a free ribbon, paid by card, delivered and invoiced. */
  async function wrappedOrder(number: string) {
    const user = await prisma.user.create({ data: { email: `${number}@example.test` } });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: [
        { title: "Tote", unitPriceMinor: 60_00, netMinor: 49_18, taxMinor: 10_82 },
        {
          title: "Ribbon",
          reference: "ribbon",
          unitPriceMinor: 0,
          netMinor: 0,
          taxMinor: 0,
          kind: "GIFT_PACKAGING",
        },
      ],
    });
    await prisma.orderLine.updateMany({
      where: { orderId: order.id, reference: "ribbon" },
      data: { origin: "gift_packaging" },
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "delivered", paymentProviderKey: "fake" },
    });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });
    const reloaded = (await findOrderById(order.id))!;
    const invoice = (await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded)))!;
    const tote = reloaded.lines.find((line) => line.title === "Tote")!;
    const ribbon = reloaded.lines.find((line) => line.title === "Ribbon")!;
    return { user, order: reloaded, invoice, tote, ribbon };
  }

  async function finalise(claimId: string, userId: string) {
    await transitionClaim(claimId, "received", { kind: "system", reason: "t" }, {});
    const stored = await prisma.claim.findUniqueOrThrow({
      where: { id: claimId },
      include: { items: true },
    });
    for (const item of stored.items) {
      await decideClaimItem(claimId, {
        ...inRootOrg,
        claimItemId: item.id,
        outcome: "ACCEPTED",
        actorId: userId,
      });
    }
    await transitionClaim(claimId, "inspected", { kind: "system", reason: "t" }, {});
    return transitionClaim(claimId, "finalised", { kind: "system", reason: "t" }, {});
  }

  const creditLines = (invoiceId: string) =>
    prisma.legalDocumentLine.findMany({
      where: { document: { kind: "CREDIT_NOTE", reversesDocumentId: invoiceId } },
    });

  it("🔴 refundOrderPayment asks the gateway for the order's total, which the ribbon adds nothing to", async () => {
    const { order } = await wrappedOrder("ORD-RIB-1");
    const claim = await refundOrderPayment(order.id);
    expect(claim?.allocation.amountMinor).toBe(60_00);
    expect(refunds.map((refund) => refund.amountMinor)).toEqual([60_00]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents).toBe(
      60_00,
    );
  });

  it("🔴 a return of the tote and the ribbon refunds the tote's price, and its credit note leaves the ribbon out", async () => {
    const { user, order, invoice, tote, ribbon } = await wrappedOrder("ORD-RIB-2");
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [
        { orderLineId: tote.id, quantity: 1 },
        { orderLineId: ribbon.id, quantity: 1 },
      ],
    });
    await finalise(claim.id, user.id);

    expect(refunds.map((refund) => refund.amountMinor)).toEqual([60_00]);
    const credited = await creditLines(invoice.id);
    expect(credited.map((line) => line.title)).toEqual(["Tote"]);
    expect(credited.reduce((sum, line) => sum + line.grossMinor, 0)).toBe(60_00);
  });

  it("a return of the ribbon alone pays nothing out and issues no credit note", async () => {
    const { user, order, invoice, ribbon } = await wrappedOrder("ORD-RIB-3");
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: ribbon.id, quantity: 1 }],
    });
    await finalise(claim.id, user.id);

    expect(refunds).toHaveLength(0);
    expect(await creditLines(invoice.id)).toHaveLength(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents).toBe(
      0,
    );
  });
});
