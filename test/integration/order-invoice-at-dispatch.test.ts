import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * When the invoice is issued decides whether a paid order can be edited: an
 * invoiced one refuses a change of its amount. As shipped the settling move
 * issues it. A shop that edits paid orders issues it at dispatch, by moving
 * `effect.issue_invoice` to `hand_to_courier` (#79).
 */
vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notifications/notify.js")>()),
  notify: vi.fn(() =>
    Promise.resolve({ accepted: 0, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 }),
  ),
}));
interface Intent {
  id: string;
  amountCents: number;
  status: string;
}
const stripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  cancelPaymentIntent: vi.fn(),
  refundPaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test"),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => stripe);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { asAdmin } = await import("../helpers/actors.js");
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");
const { handleStripeEvent } = await import("../../src/services/payments/stripe-webhook.service.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");

let app: FastifyInstance;
let H: { cookie: string };
const intents = new Map<string, Intent>();
const byKey = new Map<string, Intent>();
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedSellerIdentity();
  bustWorkflowCache();
  H = { cookie: (await asAdmin(app)).cookie! };
  intents.clear();
  byKey.clear();
  vi.clearAllMocks();
  stripe.createPaymentIntent.mockImplementation(
    (input: { amountCents: number; idempotencyKey?: string }) => {
      const key = input.idempotencyKey ?? randomUUID();
      const intent = byKey.get(key) ?? {
        id: `pi_${randomUUID()}`,
        amountCents: input.amountCents,
        status: "requires_payment_method",
      };
      byKey.set(key, intent);
      intents.set(intent.id, intent);
      return Promise.resolve({ ...intent, clientSecret: `cs_${intent.id}` });
    },
  );
  stripe.retrievePaymentIntent.mockImplementation((id: string) =>
    Promise.resolve({ ...intents.get(id)!, clientSecret: `cs_${id}` }),
  );
  stripe.cancelPaymentIntent.mockImplementation((id: string) => {
    intents.get(id)!.status = "canceled";
    return Promise.resolve();
  });
  stripe.refundPaymentIntent.mockImplementation(() => Promise.resolve(`re_${randomUUID()}`));
});

const GUEST = "a-fixture-cart-token-for-the-guest";
const row = (id: string) =>
  prisma.order.findUniqueOrThrow({ where: { id }, include: { events: true } });
const figures = async (id: string) => {
  const { stateKey, paymentStatus, paidCents, totalCents } = await row(id);
  return { stateKey, paymentStatus, paidCents, totalCents };
};
const intentOf = (secret: string) => secret.replace(/^cs_/, "");
/** What Stripe tells us once the card was charged. */
const charged = async (intentId: string) =>
  handleStripeEvent({
    id: `evt_${randomUUID()}`,
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: intentId,
        amount_received: intents.get(intentId)!.amountCents,
        currency: "eur",
        metadata: {},
      },
    },
  } as Parameters<typeof handleStripeEvent>[0]);
// An address of its own for each call: the payer's routes are limited by it.
let calls = 0;
const elsewhere = () => ({ remoteAddress: `10.7.${Math.floor(++calls / 250)}.${calls % 250}` });
const startAsCustomer = (id: string) =>
  app.inject({
    ...elsewhere(),
    method: "POST",
    url: `/checkout/${id}/pay`,
    headers: { cookie: `cart_token=${GUEST}` },
  });
const pay = async (id: string) => {
  const res = await startAsCustomer(id);
  expect(res.statusCode, res.body).toBe(200);
  return intentOf((res.json() as { clientSecret: string }).clientSecret);
};
const add = async (id: string, unitPriceCents: number) => {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const slug = `s-${randomUUID()}`;
  const entry = await prisma.entry.create({
    data: { contentTypeId: type.id, title: slug, slug, status: "PUBLISHED", data: {} },
  });
  const res = await app.inject({
    method: "POST",
    url: `/admin/orders/${id}/lines`,
    headers: H,
    payload: { productEntryId: entry.id, title: "Extra", unitPriceCents, kind: "SERVICE" },
  });
  return res;
};
const mint = (id: string) =>
  app.inject({
    method: "POST",
    url: `/admin/orders/${id}/payment-links`,
    headers: H,
    payload: {},
  });
const tokenOf = (res: Awaited<ReturnType<typeof mint>>) =>
  (res.json() as { link: { token: string } }).link.token;
const land = (token: string) =>
  app.inject({ method: "POST", url: "/checkout/pay-link", payload: { token }, ...elsewhere() });
const move = (id: string, status: string) =>
  app.inject({
    method: "PATCH",
    url: `/admin/orders/${id}/status`,
    headers: H,
    payload: { status, reason: "Asked by phone" },
  });

const workflow = async (path: string, payload: object) => {
  const res = await app.inject({
    method: "PUT",
    url: `/admin/order-workflow/${path}`,
    headers: H,
    payload,
  });
  expect(res.statusCode, res.body).toBe(200);
};
/** A move as the workflow screen would send it back. */
const moveOf = async (key: string) => {
  const {
    id: _id,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...rest
  } = await prisma.orderTransition.findFirstOrThrow({ where: { key } });
  return rest;
};
const INVOICE = "effect.issue_invoice";
/** As an owner does it on the workflow screen. */
async function invoiceAtDispatch() {
  const settle = await moveOf("settle_payment");
  await workflow("transitions", {
    ...settle,
    effectKeys: settle.effectKeys.filter((key) => key !== INVOICE),
  });
  const hand = await moveOf("hand_to_courier");
  await workflow("transitions", { ...hand, effectKeys: [...hand.effectKeys, INVOICE] });
}

/** 1,220 with its VAT, paid by card through the checkout. */
async function paid() {
  const { id } = await makeFiscalOrder({
    number: `ORD-${randomUUID()}`,
    lines: [{ title: "Bag", unitPriceMinor: 1220, netMinor: 1000, taxMinor: 220, kind: "SERVICE" }],
  });
  await prisma.order.update({
    where: { id },
    data: {
      stateKey: "pending_payment",
      paymentStatus: "PENDING",
      paidAt: null,
      paymentIntentId: null,
      guestTokenHash: hashOpaqueToken(GUEST),
    },
  });
  await charged(await pay(id));
  expect(await figures(id)).toMatchObject({ stateKey: "paid", paymentStatus: "PAID" });
  return id;
}
const documents = (orderId: string) =>
  prisma.legalDocument.findMany({ where: { orderId }, include: { lines: true } });

it("🔴 as shipped, a paid order is invoiced, and refuses every change of its amount", async () => {
  const id = await paid();
  const [invoice] = await documents(id);
  expect(invoice).toMatchObject({ kind: "INVOICE", grossMinor: 1220 });
  const added = await add(id, 250);
  expect([added.statusCode, added.json().error.key]).toEqual([409, "order_desk.edit_invoiced"]);
  const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id } });
  const removed = await app.inject({
    method: "DELETE",
    url: `/admin/orders/${id}/lines/${line.id}`,
    headers: H,
  });
  expect(removed.json().error.key).toBe("order_desk.edit_invoiced");
  expect(await figures(id)).toMatchObject({ paymentStatus: "PAID", totalCents: 1220 });
});

it("🔴 issued at dispatch: paid, edited up, the balance paid by a link, handed over, invoiced for the whole", async () => {
  await invoiceAtDispatch();
  const id = await paid();
  expect(await documents(id)).toEqual([]);
  const added = await add(id, 250);
  expect(added.statusCode, added.body).toBe(201);
  const { totalCents } = await row(id);
  expect(totalCents).toBeGreaterThan(1220);

  const landed = await land(tokenOf(await mint(id)));
  expect(landed.json()).toMatchObject({ amountCents: totalCents - 1220 });
  await charged(intentOf((landed.json() as { clientSecret: string }).clientSecret));
  expect(await figures(id)).toMatchObject({ paymentStatus: "PAID", paidCents: totalCents });

  const handed = await move(id, "handed_to_courier");
  expect(handed.statusCode, handed.body).toBe(200);
  const received = await prisma.paymentTransaction.aggregate({
    where: { relatedId: id, status: "CONFIRMED" },
    _sum: { amountMinor: true },
    _count: true,
  });
  expect(received._count).toBe(2);
  const issued = await documents(id);
  expect(issued).toHaveLength(1);
  const [invoice] = issued;
  expect(invoice!.grossMinor).toBe(totalCents);
  expect(invoice!.grossMinor, "what both payments took").toBe(received._sum.amountMinor);
  expect(invoice!.netMinor + invoice!.taxMinor).toBe(totalCents);
  expect(invoice!.lines.map((line) => line.title).sort()).toEqual(["Bag", "Extra"]);
});

it("🔴 one never handed over has no invoice, unless another move of the shop's own issues it", async () => {
  await invoiceAtDispatch();
  const left = await paid();
  expect(await documents(left), "still paid, and never invoiced").toEqual([]);

  await workflow("states", {
    key: "collected",
    name: "Collected",
    category: "COMPLETED",
    isTerminal: true,
    paid: true,
    fulfilled: true,
    stockCommitted: true,
  });
  await workflow("transitions", {
    key: "collect",
    label: "Collected in the shop",
    fromKey: "paid",
    toKey: "collected",
    requiredCapability: "orders:manage",
    effectKeys: [INVOICE],
    allowAdmin: true,
  });
  const res = await move(left, "collected");
  expect(res.statusCode, res.body).toBe(200);
  expect(await documents(left)).toMatchObject([{ kind: "INVOICE", grossMinor: 1220 }]);
});
