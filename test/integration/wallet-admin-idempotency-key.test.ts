import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-171 — an operator's idempotency key shares no namespace with the system's.
 *
 * Every ledger entry's key is one column. The deposit credit writes
 * `deposit:<id>`; an operator who typed that key for an adjustment took it, and
 * the credit that came later was refused (or answered with the operator's
 * entry). The operator's key is now written `admin:<key>`.
 *
 * And the keys operators already used were stored as typed: their retries are
 * still recognised, which is what the last two scenarios hold.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { seedCurrency, setFeature } = await import("../endpoint/wallet/_fixtures.js");
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");
const { adminAdjustWallet } = await import("../../src/services/wallet/wallet.service.js");
const { creditPaidDeposit } = await import("../../src/services/wallet/wallet-deposit.service.js");

describe("an operator's idempotency key — F-171", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    await seedCurrency("EUR", true);
    await setFeature("wallet", true);
  });

  async function setup() {
    const owner = await prisma.user.create({ data: { email: "owner-171@example.com" } });
    const operator = await prisma.user.create({ data: { email: "op-171@example.com" } });
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: owner.id,
      currencyCode: "EUR",
      code: "main",
      title: "Credit",
      isDefault: true,
    });
    return { owner, operator, wallet };
  }
  const adjust = (
    walletId: string,
    adminId: string,
    idempotencyKey: string | null,
    amountMinor = 500,
  ) =>
    adminAdjustWallet({
      walletId,
      adminId,
      direction: "CREDIT",
      amountMinor,
      reason: "goodwill",
      idempotencyKey,
    });

  it("🔴 F-171: a key like deposit:<id> no longer blocks the deposit's own credit", async () => {
    const { operator, wallet } = await setup();
    const deposit = await prisma.walletDeposit.create({
      data: { walletId: wallet.id, amountMinor: 2_000, currencyCode: "EUR" },
    });

    await adjust(wallet.id, operator.id, `deposit:${deposit.id}`);
    const credited = await creditPaidDeposit(deposit.id);

    expect(
      credited?.status,
      "an operator's key took the key the deposit's credit is written under, and the credit was refused",
    ).toBe("PAID");
    const settled = (await walletRepo.getWalletSummary(wallet.id))?.settledMinor;
    expect(settled).toBe(2_500);
  });

  it("the key is stored with the operator prefix, and a retry of it is one adjustment", async () => {
    const { operator, wallet } = await setup();

    await adjust(wallet.id, operator.id, "invoice-77");
    await adjust(wallet.id, operator.id, "invoice-77");

    expect((await walletRepo.getWalletSummary(wallet.id))?.settledMinor).toBe(500);
    const rows = await prisma.walletLedgerEntry.findMany({ where: { walletId: wallet.id } });
    expect(rows.map((r) => r.idempotencyKey)).toEqual(["admin:invoice-77"]);
    // 🔴 F-040: the audit log says the same, one adjustment and not two.
    expect(await prisma.auditLog.count({ where: { action: "wallet.adjust" } })).toBe(1);
  });

  it("keys operators already used stay idempotent: a retry of an entry stored as typed adds nothing", async () => {
    const { operator, wallet } = await setup();
    // Written by the release before this one: the key as typed.
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 500,
      kind: "ADMIN_ADJUST",
      reason: "goodwill",
      adminId: operator.id,
      idempotencyKey: "invoice-old",
    });

    await adjust(wallet.id, operator.id, "invoice-old");

    expect((await walletRepo.getWalletSummary(wallet.id))?.settledMinor).toBe(500);
    expect(await prisma.walletLedgerEntry.count({ where: { walletId: wallet.id } })).toBe(1);
    // The same old key for another amount is still the refusal it always was.
    await expect(adjust(wallet.id, operator.id, "invoice-old", 900)).rejects.toMatchObject({
      messageKey: "wallet.idempotency_mismatch",
    });
  });

  it("an old entry of the SYSTEM under a key an operator now types is not theirs", async () => {
    const { operator, wallet } = await setup();
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 2_000,
      kind: "DEPOSIT",
      idempotencyKey: "deposit:abc",
    });

    await adjust(wallet.id, operator.id, "deposit:abc");

    expect((await walletRepo.getWalletSummary(wallet.id))?.settledMinor).toBe(2_500);
  });
});
