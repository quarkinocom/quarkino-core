import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { composeFirstParty } from "../helpers/composition.js";
import {
  appendEntry,
  ensureWallet,
  placeHold,
  releaseHold,
  settleHold,
} from "../../src/repositories/wallet/wallet.repository.js";

// An order's payment is the shop's kind of entry (M80 T80.3): the ledger takes
// it where the shop is composed, and these cases write it.
await composeFirstParty();

/**
 * #1077 — a hold's status is decided by the write that moves it.
 *
 * Both `releaseHoldInTx` and `settleHoldInTx` read the hold, THEN took the
 * wallet's advisory lock, then branched on the value they had read. The lock
 * serialises the region; it does not make a decision taken before it correct.
 * The second caller woke holding a value that had stopped being true while it
 * waited, and wrote anyway.
 *
 * ## 🔴 The money was never at risk, and that is the part worth reading
 *
 * The second DEBIT is stopped by `appendEntryLocked`'s `hold-settle:<id>`
 * idempotency key — **not** by the status check twenty lines above it. The guard
 * that looks like the guard is not the one holding: remove that key for an
 * unrelated reason and the hold is debited twice, with every status check still
 * in place and every test still green.
 *
 * What the status check actually failed to protect is the record, which is what
 * these scenarios assert: `resolvedAt` was re-stamped to the later call's time,
 * and the second caller was handed a row saying it had settled a hold it did not
 * settle. A dispute is read from those two facts.
 */

describe("#1077 — a hold is resolved once, and says so", () => {
  let walletId: string;

  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€" },
    });
    const user = await prisma.user.create({ data: { email: "w@example.com" } });
    const wallet = await ensureWallet({
      ownerUserId: user.id,
      currencyCode: "EUR",
      code: "store-credit-eur",
      title: "Store credit",
      isDefault: true,
    });
    walletId = wallet.id;
    await appendEntry({
      walletId,
      direction: "CREDIT",
      amountMinor: 50_000,
      kind: "ADMIN_ADJUST",
    });
  });

  const aHold = async (amountMinor = 1_000) =>
    (await placeHold({ walletId, amountMinor, reason: "test" })).hold;

  it("eight concurrent settlements leave one resolution time, and one debit", async () => {
    const hold = await aHold();

    const answers = await Promise.all(
      Array.from({ length: 8 }, () => settleHold(hold.id, { kind: "ORDER_PAYMENT" })),
    );

    const row = await prisma.walletHold.findUniqueOrThrow({ where: { id: hold.id } });
    expect(row.status).toBe("SETTLED");
    // Every caller is handed the SAME resolution — the one that actually
    // happened. Re-stamping is what the stale branch did.
    const stamps = new Set(answers.map((a) => a.hold.resolvedAt?.toISOString()));
    expect(stamps, "the later callers re-stamped a hold they did not settle").toEqual(
      new Set([row.resolvedAt?.toISOString()]),
    );
    const debits = await prisma.walletLedgerEntry.count({
      where: { walletId, direction: "DEBIT" },
    });
    expect(debits).toBe(1);
  });

  it("eight concurrent releases leave one resolution time", async () => {
    const hold = await aHold();

    const answers = await Promise.all(Array.from({ length: 8 }, () => releaseHold(hold.id)));

    const row = await prisma.walletHold.findUniqueOrThrow({ where: { id: hold.id } });
    expect(row.status).toBe("RELEASED");
    const stamps = new Set(answers.map((a) => a.resolvedAt?.toISOString()));
    expect(stamps, "a later caller re-stamped a hold it did not release").toEqual(
      new Set([row.resolvedAt?.toISOString()]),
    );
  });

  it("a release that lost to a settlement is told what the hold IS, not what it read", async () => {
    // The answer the stale branch got wrong in the other direction: it returned
    // the row as it had read it, so a caller that lost was handed `ACTIVE`.
    const hold = await aHold();
    await settleHold(hold.id, { kind: "ORDER_PAYMENT" });

    const answer = await releaseHold(hold.id);

    expect(answer.status).toBe("SETTLED");
  });

  it("🔴 non-vacuity — a single settle and a single release still resolve their hold", async () => {
    // Without this, every scenario above passes against a repository that
    // refuses to resolve anything: one unchanging stamp, and no debit.
    const settled = await aHold();
    const answer = await settleHold(settled.id, { kind: "ORDER_PAYMENT" });
    expect(answer.hold.status).toBe("SETTLED");
    expect(answer.hold.resolvedAt).not.toBeNull();
    expect(answer.entry?.amountMinor).toBe(1_000);

    const released = await aHold();
    expect((await releaseHold(released.id)).status).toBe("RELEASED");
  });
});
