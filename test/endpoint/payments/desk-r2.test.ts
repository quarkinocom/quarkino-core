import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { createInvoice } = await import("../../fixtures/modules/payable-invoices/module.js");
const { METHOD, MODULES, prepareStorage, resetAll, started } = await import("./_fixtures.js");

/** Round 2 of the payments desk: what its audit rows and its flags say (F-531, F-532). */
let app: FastifyInstance;

beforeAll(async () => {
  await prepareStorage();
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetAll(resetDatabase);
  vi.clearAllMocks();
});

const pending = async () => {
  const owner = await asUser(app);
  const invoice = await createInvoice({ userId: owner.id, amountMinor: 900 });
  return started(app, owner.cookie, invoice.id, METHOD.offline);
};
const post = (cookie: string, id: string, action: "confirm" | "reject", body?: unknown) =>
  app.inject({
    method: "POST",
    url: `/admin/payments/transactions/${id}/${action}`,
    headers: { cookie },
    ...(body === undefined ? {} : { payload: body as never }),
  });
const audits = (action: string, id: string) =>
  prisma.auditLog.count({ where: { action, targetId: id } });

describe("POST /admin/payments/transactions/{id}/confirm — F-531: audited by the call that settled", () => {
  it("🔴 a repeat writes no second 'confirmed' row", async () => {
    const desk = await asAdminWithCapability(app, ["payments:review"]);
    const payment = await pending();
    for (let i = 0; i < 3; i++) {
      expect((await post(desk.cookie, payment.transactionId, "confirm")).statusCode).toBe(200);
    }
    expect(await audits("payment_transaction.confirmed", payment.transactionId)).toBe(1);
  });

  it("🔴 two confirms at once write one row, the loser's included", async () => {
    const desk = await asAdminWithCapability(app, ["payments:review"]);
    const payment = await pending();
    const both = await Promise.all([
      post(desk.cookie, payment.transactionId, "confirm"),
      post(desk.cookie, payment.transactionId, "confirm"),
    ]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await audits("payment_transaction.confirmed", payment.transactionId)).toBe(1);
  });
});

describe("POST /admin/payments/transactions/{id}/reject — F-531: audited by the call that settled", () => {
  it("🔴 a repeat writes no second 'rejected' row", async () => {
    const desk = await asAdminWithCapability(app, ["payments:review"]);
    const payment = await pending();
    const reason = "Not our account.";
    for (let i = 0; i < 2; i++) {
      expect(
        (await post(desk.cookie, payment.transactionId, "reject", { reason })).statusCode,
      ).toBe(200);
    }
    expect(await audits("payment_transaction.rejected", payment.transactionId)).toBe(1);
  });
});

describe("POST /admin/payments/transactions/{id}/confirm — F-532: the mismatch mark ends with the settlement", () => {
  it("🔴 mismatch, then the correct confirmation, leaves opsFlag null", async () => {
    const desk = await asAdminWithCapability(app, ["payments:review"]);
    const payment = await pending();
    await prisma.paymentTransaction.update({
      where: { id: payment.transactionId },
      data: { opsFlag: "payments.amount_mismatch" },
    });
    expect((await post(desk.cookie, payment.transactionId, "confirm")).statusCode).toBe(200);
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: payment.transactionId },
    });
    expect(row.status).toBe("CONFIRMED");
    expect(row.opsFlag).toBeNull();
  });
});
