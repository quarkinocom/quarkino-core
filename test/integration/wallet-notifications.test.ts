import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M29 T29.18 — wallet balance notifications. Proves a customer is told once per
 * ledger entry when their balance moves (credited / debited), deduped by the
 * entry id, and that an idempotent no-op (a repeat) never re-notifies (AC8). The
 * payload carries only amount/currency/balance — no secret (AC11).
 */

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { composeFirstParty } = await import("../helpers/composition.js");
// An entry states a fact for other modules (`wallet.entry.appended`), and the
// events a process may state are the composed modules'.
await composeFirstParty();
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");
const { adminAdjustWallet } = await import("../../src/services/wallet/wallet.service.js");
const { transferBetweenWalletsForCustomer } =
  await import("../../src/services/wallet/wallet-transfer.service.js");

describe("wallet balance notifications (T29.18)", () => {
  beforeAll(async () => {
    await resetDatabase();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
  });

  /**
   * The staff member making the adjustment, who is NOT the wallet's owner.
   *
   * These tests used to pass the customer's own id as `adminId` — a shortcut
   * that made the actor and the subject the same person, which
   * `adminAdjustWallet` now refuses outright (#942, four-eyes). The shortcut
   * was never realistic: an adjustment is something staff do to a customer's
   * balance, and a fixture that collapses the two cannot see a rule about them
   * being different.
   */
  async function staff() {
    const user = await prisma.user.create({
      data: { email: `staff-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
    });
    return user.id;
  }

  async function customerWallet(email = "buyer@x.com", creditMinor = 0) {
    const user = await prisma.user.create({ data: { email } });
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: user.id,
      currencyCode: "EUR",
      code: `main-${Math.random().toString(36).slice(2)}`,
      title: "Store credit",
    });
    if (creditMinor > 0) {
      await walletRepo.appendEntry({
        walletId: wallet.id,
        direction: "CREDIT",
        amountMinor: creditMinor,
        kind: "ADMIN_ADJUST",
        reason: "seed",
      });
      vi.clearAllMocks(); // ignore the seed credit (done via repo, not the service)
    }
    return { user, wallet };
  }

  it("an admin credit notifies the customer once, with amount + new balance", async () => {
    const { wallet } = await customerWallet();
    await adminAdjustWallet({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 5000,
      reason: "goodwill",
      adminId: await staff(),
    });
    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    const [event, ctx, opts] = notifyMock.notify.mock.calls[0]!;
    expect(event).toBe("wallet.credited");
    expect(ctx).toMatchObject({
      amount: "50.00",
      currency: "EUR",
      balance: "50.00",
      formattedAmount: "EUR 50.00",
      formattedBalance: "EUR 50.00",
    });
    expect(opts.user).toBe("buyer@x.com");
    expect(opts.dedupeKey).toMatch(/^wallet-entry:/);
    // No secret leaks into the payload.
    expect(JSON.stringify(ctx)).not.toMatch(/secret|token|key/i);
  });

  it("an admin debit notifies wallet.debited with the reduced balance", async () => {
    const { wallet } = await customerWallet("debit@x.com", 10000);
    await adminAdjustWallet({
      walletId: wallet.id,
      direction: "DEBIT",
      amountMinor: 3000,
      reason: "correction",
      adminId: await staff(),
    });
    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    const [event, ctx] = notifyMock.notify.mock.calls[0]!;
    expect(event).toBe("wallet.debited");
    expect(ctx).toMatchObject({ balance: "70.00" });
  });

  it("an idempotent repeat does not re-notify (deduped by ledger entry)", async () => {
    const { wallet } = await customerWallet("idem@x.com");
    const adminId = await staff();
    const adjust = () =>
      adminAdjustWallet({
        walletId: wallet.id,
        direction: "CREDIT",
        amountMinor: 2000,
        reason: "promo",
        adminId: adminId,
        idempotencyKey: "promo-1",
      });
    await adjust();
    await adjust(); // same idempotency key → no new ledger entry
    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
  });

  it("a transfer notifies both legs — money out of one wallet and into another", async () => {
    const { user, wallet: from } = await customerWallet("mover@x.com", 20000);
    const to = await walletRepo.ensureWallet({
      ownerUserId: user.id,
      currencyCode: "EUR",
      code: "second-eur",
      title: "Savings",
    });

    await transferBetweenWalletsForCustomer(user.id, {
      fromWalletId: from.id,
      toWalletId: to.id,
      amountMinor: 8000,
    });
    expect(notifyMock.notify).toHaveBeenCalledTimes(2);
    const events = notifyMock.notify.mock.calls.map((c) => c[0]);
    expect(events).toContain("wallet.debited");
    expect(events).toContain("wallet.credited");
  });

  it("🔴 the message's reason is in the customer's language, and an operator's words as written", async () => {
    const { user, wallet: from } = await customerWallet("reader@x.com", 20000);
    await prisma.user.update({ where: { id: user.id }, data: { locale: "fa" } });
    const to = await walletRepo.ensureWallet({
      ownerUserId: user.id,
      currencyCode: "EUR",
      code: "second-eur",
      title: "Savings",
    });
    await transferBetweenWalletsForCustomer(user.id, {
      fromWalletId: from.id,
      toWalletId: to.id,
      amountMinor: 8000,
    });
    await adminAdjustWallet({
      walletId: from.id,
      direction: "CREDIT",
      amountMinor: 100,
      reason: "wallet transfer",
      adminId: await staff(),
    });
    expect(notifyMock.notify.mock.calls.map((c) => c[1].reason)).toEqual([
      "انتقال بین کیف پول‌ها",
      "انتقال بین کیف پول‌ها",
      "wallet transfer",
    ]);
  });
});
