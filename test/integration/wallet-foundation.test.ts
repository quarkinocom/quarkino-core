import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { composeFirstParty } from "../helpers/composition.js";
import {
  appendEntry,
  ensureWallet,
  getWalletSummary,
  placeHold,
  releaseHold,
  settleHold,
  transfer,
  type CreateWalletInput,
} from "../../src/repositories/wallet/wallet.repository.js";

// An order's payment is the shop's kind of entry (M80 T80.3): the ledger takes
// it where the shop is composed, and these cases write it.
await composeFirstParty();

/**
 * M29 T29.17 — the wallet ledger foundation, where the money-safety invariants
 * are proven against a real database: no balance is created from nowhere, no
 * retried or concurrent operation can charge twice or overdraw, and the
 * materialised balance always equals the append-only ledger.
 */

async function makeUser(email: string) {
  return prisma.user.create({ data: { email } });
}

async function makeWallet(userId: string, over: Partial<CreateWalletInput> = {}) {
  return ensureWallet({
    ownerUserId: userId,
    currencyCode: "EUR",
    code: over.code ?? "store-credit-eur",
    title: over.title ?? "Store credit",
    isDefault: over.isDefault ?? true,
    ...over,
  });
}

/**
 * Until a session of this database waits on another's lock: the loser's
 * insert, blocked on the winner's uncommitted key. An observable server-side
 * fact, as `numbering-series.test.ts` waits for one; a timer would pass on an
 * idle machine and order nothing on a loaded one.
 */
async function waitForABlockedInsert(): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const [row] = await prisma.$queryRaw<{ blocked: number }[]>`
      SELECT count(*)::int AS blocked
        FROM pg_stat_activity
       WHERE datname = current_database()
         AND cardinality(pg_blocking_pids(pid)) > 0
    `;
    if ((row?.blocked ?? 0) > 0) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("the loser's insert never blocked: the interleaving was not forced");
}

/** The recomputed settled balance straight from the ledger rows. */
async function ledgerSum(walletId: string): Promise<number> {
  const entries = await prisma.walletLedgerEntry.findMany({ where: { walletId } });
  return entries.reduce(
    (s, e) => s + (e.direction === "CREDIT" ? e.amountMinor : -e.amountMinor),
    0,
  );
}

describe("wallet foundation (T29.17)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.currency.create({ data: { code: "USD", name: "US Dollar", symbol: "$" } });
  });

  it("credits then debits, and the materialised balance tracks the ledger (AC1)", async () => {
    const user = await makeUser("a@x.com");
    const wallet = await makeWallet(user.id);
    await appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 10000,
      kind: "ADMIN_ADJUST",
    });
    await appendEntry({
      walletId: wallet.id,
      direction: "DEBIT",
      amountMinor: 3000,
      kind: "ADMIN_ADJUST",
    });

    const summary = await getWalletSummary(wallet.id);
    expect(summary?.settledMinor).toBe(7000);
    expect(summary?.availableMinor).toBe(7000);
    expect(summary?.wallet.balanceMinor).toBe(7000);
    expect(await ledgerSum(wallet.id)).toBe(7000);
  });

  it("refuses a debit beyond the available balance — no negative balance", async () => {
    const user = await makeUser("b@x.com");
    const wallet = await makeWallet(user.id);
    await appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 5000,
      kind: "ADMIN_ADJUST",
    });
    await expect(
      appendEntry({
        walletId: wallet.id,
        direction: "DEBIT",
        amountMinor: 5001,
        kind: "ORDER_PAYMENT",
      }),
    ).rejects.toMatchObject({ messageKey: "wallet.insufficient_funds" });
    expect((await getWalletSummary(wallet.id))?.settledMinor).toBe(5000);
  });

  it("is idempotent — a repeated key writes one row, charges once (AC3)", async () => {
    const user = await makeUser("c@x.com");
    const wallet = await makeWallet(user.id);
    await appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 8000,
      kind: "DEPOSIT",
    });

    const key = "order-42-payment";
    const a = await appendEntry({
      walletId: wallet.id,
      direction: "DEBIT",
      amountMinor: 3000,
      kind: "ORDER_PAYMENT",
      idempotencyKey: key,
    });
    const b = await appendEntry({
      walletId: wallet.id,
      direction: "DEBIT",
      amountMinor: 3000,
      kind: "ORDER_PAYMENT",
      idempotencyKey: key,
    });
    expect(a.entry.id).toBe(b.entry.id);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(
      await prisma.walletLedgerEntry.count({
        where: { walletId: wallet.id, kind: "ORDER_PAYMENT" },
      }),
    ).toBe(1);
    expect((await getWalletSummary(wallet.id))?.settledMinor).toBe(5000);
  });

  it("two concurrent debits of the same balance — exactly one wins (AC2)", async () => {
    const user = await makeUser("d@x.com");
    const wallet = await makeWallet(user.id);
    await appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 5000,
      kind: "DEPOSIT",
    });

    const results = await Promise.allSettled([
      appendEntry({
        walletId: wallet.id,
        direction: "DEBIT",
        amountMinor: 5000,
        kind: "ORDER_PAYMENT",
      }),
      appendEntry({
        walletId: wallet.id,
        direction: "DEBIT",
        amountMinor: 5000,
        kind: "ORDER_PAYMENT",
      }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    const summary = await getWalletSummary(wallet.id);
    expect(summary?.settledMinor).toBe(0);
    expect(summary!.settledMinor).toBeGreaterThanOrEqual(0);
  });

  it("a hold reserves funds; settling spends them once; releasing frees them", async () => {
    const user = await makeUser("e@x.com");
    const wallet = await makeWallet(user.id);
    await appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 10000,
      kind: "DEPOSIT",
    });

    const { hold } = await placeHold({
      walletId: wallet.id,
      amountMinor: 4000,
      orderId: "o1",
      idempotencyKey: "hold-o1",
    });
    let summary = await getWalletSummary(wallet.id);
    expect(summary?.settledMinor).toBe(10000); // balance untouched
    expect(summary?.availableMinor).toBe(6000); // but available is reduced

    // A hold cannot be double-placed under the same key.
    const again = await placeHold({
      walletId: wallet.id,
      amountMinor: 4000,
      idempotencyKey: "hold-o1",
    });
    expect(again.created).toBe(false);

    // Settling turns it into a debit — exactly once, even if called twice.
    await settleHold(hold.id, { kind: "ORDER_PAYMENT", orderId: "o1" });
    await settleHold(hold.id, { kind: "ORDER_PAYMENT", orderId: "o1" });
    summary = await getWalletSummary(wallet.id);
    expect(summary?.settledMinor).toBe(6000);
    expect(summary?.availableMinor).toBe(6000);
    expect(
      await prisma.walletLedgerEntry.count({ where: { walletId: wallet.id, direction: "DEBIT" } }),
    ).toBe(1);
  });

  it("releasing a hold restores available without touching the balance", async () => {
    const user = await makeUser("f@x.com");
    const wallet = await makeWallet(user.id);
    await appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 10000,
      kind: "DEPOSIT",
    });
    const { hold } = await placeHold({ walletId: wallet.id, amountMinor: 4000 });
    await releaseHold(hold.id);
    await releaseHold(hold.id); // idempotent
    const summary = await getWalletSummary(wallet.id);
    expect(summary?.availableMinor).toBe(10000);
    expect(summary?.settledMinor).toBe(10000);
  });

  it("a transfer conserves money — the system total never changes", async () => {
    const user = await makeUser("g@x.com");
    const from = await makeWallet(user.id, { code: "w-from" });
    const to = await makeWallet(user.id, { code: "w-to", isDefault: false });
    await appendEntry({
      walletId: from.id,
      direction: "CREDIT",
      amountMinor: 9000,
      kind: "DEPOSIT",
    });

    const before = (await ledgerSum(from.id)) + (await ledgerSum(to.id));
    const result = await transfer({
      fromWalletId: from.id,
      toWalletId: to.id,
      amountMinor: 3500,
      idempotencyKey: "t1",
    });
    expect(result.created).toBe(true);
    const after = (await ledgerSum(from.id)) + (await ledgerSum(to.id));
    expect(after).toBe(before); // conservation

    expect((await getWalletSummary(from.id))?.settledMinor).toBe(5500);
    expect((await getWalletSummary(to.id))?.settledMinor).toBe(3500);

    // Idempotent: the same transfer twice moves the money once.
    const repeat = await transfer({
      fromWalletId: from.id,
      toWalletId: to.id,
      amountMinor: 3500,
      idempotencyKey: "t1",
    });
    expect(repeat.created).toBe(false);
    expect((await getWalletSummary(from.id))?.settledMinor).toBe(5500);
  });

  it("a transfer across mismatched currencies is refused", async () => {
    const user = await makeUser("h@x.com");
    const eur = await makeWallet(user.id, { code: "w-eur" });
    const usd = await makeWallet(user.id, { code: "w-usd", currencyCode: "USD", isDefault: false });
    await appendEntry({
      walletId: eur.id,
      direction: "CREDIT",
      amountMinor: 5000,
      kind: "DEPOSIT",
    });
    await expect(
      transfer({ fromWalletId: eur.id, toWalletId: usd.id, amountMinor: 1000 }),
    ).rejects.toMatchObject({ messageKey: "wallet.currency_mismatch" });
  });

  it("ensureWallet is idempotent — provisioning never duplicates (AC for auto-provision)", async () => {
    const user = await makeUser("i@x.com");
    const a = await makeWallet(user.id);
    const b = await makeWallet(user.id);
    expect(a.id).toBe(b.id);
    expect(await prisma.wallet.count({ where: { ownerUserId: user.id } })).toBe(1);
  });

  /**
   * The provisioning at sign-up and the lazy one on every wallet read (M76
   * T76.2 keeps both) can meet: an operator opens a new customer's wallets
   * while the door that created the account is still provisioning them.
   * `ensureWallet` is insert-first (`docs/concurrency-contract.md`, idiom B):
   * the `(owner_user_id, code)` key decides, and the loser reads the winner.
   *
   * The interleaving is forced, not raced (lane contract §4a-quinquies): the
   * winner's row is written in a transaction held open, the loser's read runs
   * and finds nothing, its insert blocks on the winner's key, and only then
   * does the winner commit. A raced pair would pass against a check-then-insert
   * whenever the pool happened to serialise it.
   */
  it("ensureWallet under a forced interleaving: the loser's insert meets the winner's key and returns its row", async () => {
    const user = await makeUser("race@x.com");
    const code = "main-eur";

    // The guarantee is the index, so the index is asserted, not only its outcome.
    const [index] = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
       WHERE tablename = 'wallets' AND indexdef LIKE 'CREATE UNIQUE INDEX%'
         AND indexdef LIKE '%(owner_user_id, code)%'
    `;
    expect(index?.indexdef, "the key that decides the race").toBeDefined();

    let commitWinner!: () => void;
    const winnerMayCommit = new Promise<void>((resolve) => (commitWinner = resolve));
    let winnerId = "";
    const winner = prisma.$transaction(
      async (tx) => {
        const row = await tx.wallet.create({
          data: { ownerUserId: user.id, currencyCode: "EUR", code, title: "Store credit" },
        });
        winnerId = row.id;
        await winnerMayCommit;
      },
      { timeout: 20_000 },
    );
    // The winner's row exists, uncommitted, before the loser reads.
    while (!winnerId) await new Promise((resolve) => setImmediate(resolve));

    const loser = makeWallet(user.id, { code });
    await waitForABlockedInsert();
    commitWinner();
    await winner;

    const got = await loser;
    expect(got.id).toBe(winnerId);
    expect(await prisma.wallet.count({ where: { ownerUserId: user.id, code } })).toBe(1);
  });
});
