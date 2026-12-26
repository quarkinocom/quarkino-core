import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { composeFirstParty } from "../helpers/composition.js";
import {
  appendEntry,
  ensureWallet,
  findWalletMismatches,
  placeHold,
} from "../../src/repositories/wallet/wallet.repository.js";
import { correctWallets } from "../../src/services/wallet/reconciliation.service.js";

// An entry states a fact for other modules (`wallet.entry.appended`), and the
// events a process may state are the composed modules'.
await composeFirstParty();

/**
 * How a write knows the stored balance is the balance (M80 T80.3 AC15).
 *
 * Every write used to sum the wallet's whole ledger and compare it with the
 * counter. That is the right check and the wrong cost: it grows with the
 * wallet, and the wallets that grow are the ones that are used. A write now
 * checks the counter against the entry that last set it, and sums only when
 * the two disagree. These cases hold both halves: the sum is not taken when it
 * is not needed, and a counter nothing accounts for still stops the write.
 */

const credit = (walletId: string, amountMinor: number) =>
  appendEntry({ walletId, direction: "CREDIT", amountMinor, kind: "ADMIN_ADJUST" });
const debit = (walletId: string, amountMinor: number) =>
  appendEntry({ walletId, direction: "DEBIT", amountMinor, kind: "ADMIN_ADJUST" });

describe("the balance a write trusts", () => {
  let walletId: string;

  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    const user = await prisma.user.create({ data: { email: "ledger@example.test" } });
    walletId = (
      await ensureWallet({ ownerUserId: user.id, currencyCode: "EUR", code: "main", title: "Main" })
    ).id;
  });

  const wallet = () => prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });

  it("names, on the wallet, the entry that left its balance", async () => {
    expect((await wallet()).lastEntryId).toBeNull();
    await credit(walletId, 500);
    const { entry } = await debit(walletId, 120);
    expect(await wallet()).toMatchObject({ balanceMinor: 380, lastEntryId: entry.id });
    expect(entry.balanceAfterMinor).toBe(380);
  });

  it("gives every entry a number of its own, later ones higher", async () => {
    const { entry: first } = await credit(walletId, 500);
    const { entry: second } = await debit(walletId, 120);
    expect(first.code).toEqual(expect.any(Number));
    expect(second.code!).toBeGreaterThan(first.code!);
    await expect(
      prisma.walletLedgerEntry.create({
        data: {
          walletId,
          direction: "CREDIT",
          amountMinor: 1,
          kindKey: "ADMIN_ADJUST",
          code: first.code,
        },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("does not sum the ledger while the counter and its entry agree", async () => {
    await credit(walletId, 500);
    // An entry the counter does not account for. Only a sum of the ledger
    // would see it, so a write that goes through took none. (That it is there
    // at all is what the reconciliation job reports; the write path is not
    // where a ledger is audited.)
    await prisma.walletLedgerEntry.create({
      data: { walletId, direction: "CREDIT", amountMinor: 9_999, kindKey: "ADMIN_ADJUST" },
    });
    await expect(debit(walletId, 100)).resolves.toMatchObject({ created: true, balanceMinor: 400 });
    await expect(
      placeHold({ walletId, amountMinor: 400, kind: "ADMIN_ADJUST" }),
    ).resolves.toMatchObject({ created: true });
  });

  it("refuses to move money across a counter its last entry does not explain", async () => {
    await credit(walletId, 500);
    await prisma.wallet.update({ where: { id: walletId }, data: { balanceMinor: 5_000 } });
    await expect(debit(walletId, 100)).rejects.toMatchObject({
      messageKey: "wallet.balance_drift",
    });
    await expect(credit(walletId, 100)).rejects.toMatchObject({
      messageKey: "wallet.balance_drift",
    });
    await expect(
      placeHold({ walletId, amountMinor: 100, kind: "ADMIN_ADJUST" }),
    ).rejects.toMatchObject({ messageKey: "wallet.balance_drift" });
    expect(await prisma.walletLedgerEntry.count()).toBe(1);
    expect(await prisma.walletHold.count()).toBe(0);
  });

  it("takes a write of the release before it for what it is, and not for drift", async () => {
    await credit(walletId, 500);
    const pointer = (await wallet()).lastEntryId;
    // As 1.0 writes during an upgrade: the entry and the counter, neither the
    // balance the entry left nor the pointer to it.
    await prisma.walletLedgerEntry.create({
      data: { walletId, direction: "DEBIT", amountMinor: 200, kind: "ORDER_PAYMENT" },
    });
    await prisma.wallet.update({ where: { id: walletId }, data: { balanceMinor: 300 } });
    expect((await wallet()).lastEntryId).toBe(pointer);

    const { entry, balanceMinor } = await debit(walletId, 50);
    expect(balanceMinor).toBe(250);
    // And the next write is back on the one-row check.
    expect(await wallet()).toMatchObject({ balanceMinor: 250, lastEntryId: entry.id });
  });

  it("sums a wallet no entry of this release has touched, once", async () => {
    await prisma.walletLedgerEntry.create({
      data: { walletId, direction: "CREDIT", amountMinor: 700, kind: "DEPOSIT" },
    });
    await prisma.wallet.update({ where: { id: walletId }, data: { balanceMinor: 700 } });
    const { entry } = await debit(walletId, 100);
    expect(await wallet()).toMatchObject({ balanceMinor: 600, lastEntryId: entry.id });
  });

  it("charges a wallet of 100 000 entries inside the write budget (AC15)", async () => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO wallet_ledger_entries (id, wallet_id, direction, amount_minor, kind_key, balance_after_minor, created_at)
       SELECT 'bulk' || g, $1, 'CREDIT'::wallet_direction, 1, 'ADMIN_ADJUST', g, now() - ((100001 - g) || ' seconds')::interval
         FROM generate_series(1, 100000) g`,
      walletId,
    );
    await prisma.wallet.update({
      where: { id: walletId },
      data: { balanceMinor: 100_000, lastEntryId: "bulk100000" },
    });
    await prisma.$executeRawUnsafe(`ANALYZE wallet_ledger_entries`);

    const took: number[] = [];
    for (let run = 0; run < 9; run += 1) {
      const started = performance.now();
      await debit(walletId, 1);
      took.push(performance.now() - started);
    }
    expect((await wallet()).balanceMinor).toBe(99_991);
    // Tier 3's "good" for a request (docs/performance-budget.md), which a
    // charge is a part of. The median, so one slow run on a shared runner is
    // not the result.
    const median = took.sort((a, b) => a - b)[4]!;
    expect(median, `medians of ${took.map((ms) => ms.toFixed(1)).join(", ")} ms`).toBeLessThan(100);
  }, 120_000);

  it("🔴 a drifted wallet is set to what its ledger says, and takes writes again (#348)", async () => {
    await credit(walletId, 500);
    await debit(walletId, 120);
    await prisma.wallet.update({ where: { id: walletId }, data: { balanceMinor: 9999 } });
    await expect(credit(walletId, 1)).rejects.toMatchObject({ messageKey: "wallet.balance_drift" });

    expect(await correctWallets()).toEqual([{ walletId, fromMinor: 9999, toMinor: 380 }]);
    expect(await findWalletMismatches(10)).toEqual([]);
    expect(await prisma.walletLedgerEntry.count({ where: { walletId } })).toBe(2);
    await credit(walletId, 1);
    expect((await wallet()).balanceMinor).toBe(381);
    expect(
      await prisma.auditLog.findMany({
        where: { action: "wallet.balance_corrected" },
        select: { targetId: true, metadata: true },
      }),
    ).toMatchObject([{ targetId: walletId, metadata: { fromMinor: 9999, toMinor: 380 } }]);
    // Nothing left to correct, and nothing is written about it.
    expect(await correctWallets()).toEqual([]);
  });

  it("a last entry that says another number than the ledger's sum is not believed", async () => {
    const { entry } = await credit(walletId, 500);
    await prisma.$executeRaw`UPDATE "wallet_ledger_entries" SET "balance_after_minor" = 700 WHERE "id" = ${entry.id}`;
    await prisma.wallet.update({ where: { id: walletId }, data: { balanceMinor: 700 } });
    expect(await correctWallets()).toEqual([{ walletId, fromMinor: 700, toMinor: 500 }]);
    expect(await findWalletMismatches(10)).toEqual([]);
    await debit(walletId, 500);
    expect((await wallet()).balanceMinor).toBe(0);
  });
});
