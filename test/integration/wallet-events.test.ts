import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What the wallet says happened, and what it does about a ledger nobody is
 * watching (M80 T80.3): the two facts it states for other modules, the sweep
 * that gives back a hold its caller never resolved, and the audit of every
 * balance against its entries.
 */

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { WALLET_ENTRY_APPENDED, WALLET_HOLD_EXPIRED, defineWalletEntryKind, walletApi } =
  await import("../../src/modules/wallet/public/index.js");
const { sweepExpiredHolds } = await import("../../src/services/wallet/hold-sweep.service.js");
const { reconcileWallets } = await import("../../src/services/wallet/reconciliation.service.js");
const { placeHold } = await import("../../src/repositories/wallet/wallet.repository.js");

type WalletMoveInput = import("../../src/modules/wallet/public/index.js").WalletMoveInput;

const probe = defineModule({
  id: "probe_service",
  label: "Probe service",
  description: "A module that sells a lookup and charges the wallet for it.",
  dependsOn: ["wallet"],
  contributes: {
    strategies: [
      defineWalletEntryKind({
        key: "probe_lookup",
        label: "Lookup",
        direction: "debit",
        labelKey: "probe.kind.lookup",
      }),
      defineWalletEntryKind({
        key: "probe_grant",
        label: "Grant",
        direction: "credit",
        labelKey: "probe.kind.grant",
      }),
    ],
  },
});
const composition = composeUnits(selectModules(["wallet", probe]).units);
const composed = <T>(work: () => Promise<T>): Promise<T> => runInComposition(composition, work);

let userId: string;
let walletId: string;

const move = (over: Partial<WalletMoveInput> = {}): WalletMoveInput => ({
  owner: { userId },
  currencyCode: "EUR",
  amountMinor: 70,
  kind: "probe_lookup",
  reference: { type: "probe_lookup", id: "lookup-1" },
  idempotencyKey: "probe:lookup-1",
  ...over,
});

const stated = async (eventKey: string) =>
  (await prisma.domainEventOutbox.findMany({ where: { eventKey }, orderBy: { id: "asc" } })).map(
    (row) => row.payload,
  );

/** The amounts of the entries stated so far, in order. */
const amountsStated = async () =>
  (await stated("wallet.entry.appended")).map(
    (payload) => (payload as { amountMinor: number }).amountMinor,
  );

const HOUR = 60 * 60_000;
const later = (ms: number) => new Date(Date.now() + ms);

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  userId = (await prisma.user.create({ data: { email: "payer@example.test" } })).id;
  walletId = await composed(
    async () =>
      (
        await walletApi.credit(
          move({
            amountMinor: 100,
            kind: "probe_grant",
            reference: { type: "probe_grant", id: "g-1" },
            idempotencyKey: "probe:grant-1",
          }),
        )
      ).walletId,
  );
});

describe("wallet.entry.appended", () => {
  it("is stated with every entry, and says what the entry is", async () => {
    await composed(async () => {
      const { entry } = await walletApi.charge(move());
      expect(await stated(WALLET_ENTRY_APPENDED.key)).toEqual([
        expect.objectContaining({ direction: "CREDIT", amountMinor: 100, kind: "PROBE_GRANT" }),
        {
          entryId: entry.id,
          walletId,
          userId,
          direction: "DEBIT",
          amountMinor: 70,
          kind: "PROBE_LOOKUP",
          balanceAfterMinor: 30,
          referenceType: "probe_lookup",
          referenceId: "lookup-1",
        },
      ]);
    });
  });

  it("is not stated again for a repeat, nor for an entry that was rolled back", async () => {
    await composed(async () => {
      await walletApi.charge(move());
      await walletApi.charge(move());
      await expect(
        prisma.$transaction(async (tx) => {
          await walletApi.chargeInTx(tx, move({ idempotencyKey: "probe:undone", amountMinor: 5 }));
          throw new Error("the caller changed its mind");
        }),
      ).rejects.toThrow("changed its mind");
      // The grant and the one charge: neither the repeat nor the undone one.
      expect(await amountsStated()).toEqual([100, 70]);
    });
  });

  it("is stated for the debit a capture writes, with the hold's reference", async () => {
    await composed(async () => {
      const { hold } = await walletApi.hold(move());
      // A hold moves nothing, and states nothing: only the grant is there.
      expect(await amountsStated()).toEqual([100]);
      await walletApi.capture(hold.id);
      expect((await stated(WALLET_ENTRY_APPENDED.key))[1]).toMatchObject({
        direction: "DEBIT",
        kind: "PROBE_LOOKUP",
        referenceType: "probe_lookup",
        referenceId: "lookup-1",
      });
    });
  });
});

describe("a hold nobody resolved, and wallet.hold.expired", () => {
  it("is good until the wallet_hold_max_age_minutes setting says, an hour where it says nothing", async () => {
    await composed(async () => {
      const before = Date.now();
      const { hold } = await walletApi.hold(move());
      const expires = hold.expiresAt!.getTime();
      expect(expires).toBeGreaterThanOrEqual(before + HOUR);
      expect(expires).toBeLessThanOrEqual(Date.now() + HOUR);

      const { hold: short } = await walletApi.hold(
        move({ amountMinor: 1, idempotencyKey: "probe:short" }),
        { expiresInMs: 5_000 },
      );
      expect(short.expiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
      const { hold: owned } = await walletApi.hold(
        move({ amountMinor: 1, idempotencyKey: "probe:owned" }),
        { expiresInMs: null },
      );
      expect(owned.expiresAt).toBeNull();
    });
  });

  it("outlives the work it pays for, however long that may take", async () => {
    await composed(async () => {
      let expiresAt: Date | null = null;
      await walletApi.withCharge(
        move(),
        async ({ holdId }) => {
          expiresAt = (await prisma.walletHold.findUniqueOrThrow({ where: { id: holdId } }))
            .expiresAt;
        },
        { timeoutMs: 3 * HOUR },
      );
      expect(expiresAt!.getTime()).toBeGreaterThan(Date.now() + 3 * HOUR);
    });
  });

  it("is given back by the sweep, with the money, and an operator is told once (AC7)", async () => {
    await composed(async () => {
      // The caller placed its hold and died: no capture, no release.
      const { hold } = await walletApi.hold(move());
      await expect(
        walletApi.charge(move({ amountMinor: 100, idempotencyKey: "probe:all" })),
      ).rejects.toMatchObject({ messageKey: "wallet.insufficient_funds" });

      // Before its time the sweep leaves it alone.
      expect(await sweepExpiredHolds()).toEqual({ released: 0, resolvedMeanwhile: 0 });
      expect(notifyMock.notify).not.toHaveBeenCalled();

      expect(await sweepExpiredHolds(later(2 * HOUR))).toEqual({
        released: 1,
        resolvedMeanwhile: 0,
      });
      expect(await prisma.walletHold.findUniqueOrThrow({ where: { id: hold.id } })).toMatchObject({
        status: "RELEASED",
      });
      await expect(
        walletApi.charge(move({ amountMinor: 100, idempotencyKey: "probe:all" })),
      ).resolves.toMatchObject({ created: true, balanceMinor: 0 });

      expect(notifyMock.notify).toHaveBeenCalledTimes(1);
      expect(notifyMock.notify).toHaveBeenCalledWith(
        "wallet.hold_expired",
        expect.objectContaining({
          holdId: hold.id,
          walletId,
          amountMinor: "70",
          referenceType: "probe_lookup",
          referenceId: "lookup-1",
        }),
        { dedupeKey: `wallet-hold-expired:${hold.id}` },
      );
      expect(await stated(WALLET_HOLD_EXPIRED.key)).toEqual([
        {
          holdId: hold.id,
          walletId,
          amountMinor: 70,
          referenceType: "probe_lookup",
          referenceId: "lookup-1",
        },
      ]);

      // And once is once.
      expect(await sweepExpiredHolds(later(3 * HOUR))).toEqual({
        released: 0,
        resolvedMeanwhile: 0,
      });
      expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    });
  });

  it("is left alone when it has no expiry, as an order's hold, or was resolved first", async () => {
    await composed(async () => {
      const { hold: orders } = await placeHold({ walletId, amountMinor: 10, orderId: "ord-1" });
      const { hold: captured } = await walletApi.hold(
        move({ amountMinor: 20, idempotencyKey: "probe:captured" }),
      );
      await walletApi.capture(captured.id);

      expect(await sweepExpiredHolds(later(48 * HOUR))).toEqual({
        released: 0,
        resolvedMeanwhile: 0,
      });
      const after = await prisma.walletHold.findMany({ orderBy: { amountMinor: "asc" } });
      expect(after.map((hold) => [hold.id, hold.status])).toEqual([
        [orders.id, "ACTIVE"],
        [captured.id, "SETTLED"],
      ]);
      expect(notifyMock.notify).not.toHaveBeenCalled();
      expect(await stated(WALLET_HOLD_EXPIRED.key)).toEqual([]);
    });
  });
});

describe("the reconciliation of every wallet with its ledger", () => {
  it("finds nothing where every balance is its ledger's, and tells nobody", async () => {
    await composed(async () => {
      await walletApi.charge(move());
      const { hold } = await walletApi.hold(move({ amountMinor: 10, idempotencyKey: "probe:h" }));
      await walletApi.capture(hold.id);
      expect(await reconcileWallets()).toEqual({ mismatched: 0, wallets: [] });
      expect(notifyMock.notify).not.toHaveBeenCalled();
    });
  });

  it("names a wallet whose counter is not its ledger's sum, and changes nothing", async () => {
    await composed(async () => {
      await prisma.wallet.update({ where: { id: walletId }, data: { balanceMinor: 5_000 } });
      const report = await reconcileWallets();
      expect(report.wallets).toEqual([
        { walletId, balanceMinor: 5_000, ledgerMinor: 100, lastEntryMinor: 100 },
      ]);
      expect(await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } })).toMatchObject({
        balanceMinor: 5_000,
        status: "ACTIVE",
      });
      expect(notifyMock.notify).toHaveBeenCalledTimes(1);
      expect(notifyMock.notify).toHaveBeenCalledWith(
        "wallet.reconciliation_mismatch",
        { count: "1", wallets: `${walletId}: stored 5000, ledger 100, last entry 100` },
        { dedupeKey: expect.stringMatching(/^wallet-reconcile:\d{4}-\d\d-\d\d:/) },
      );
    });
  });

  it("names a wallet with an entry its counter never took in: the one a write cannot see", async () => {
    await composed(async () => {
      await prisma.walletLedgerEntry.create({
        data: { walletId, direction: "CREDIT", amountMinor: 9_999, kindKey: "PROBE_GRANT" },
      });
      // The write path goes on: its one-row check has nothing to object to.
      await expect(walletApi.charge(move())).resolves.toMatchObject({ created: true });
      expect((await reconcileWallets()).wallets).toEqual([
        { walletId, balanceMinor: 30, ledgerMinor: 10_029, lastEntryMinor: 30 },
      ]);
    });
  });

  it("names a wallet whose last entry left another balance than the one stored", async () => {
    await composed(async () => {
      const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
      await prisma.walletLedgerEntry.update({
        where: { id: wallet.lastEntryId! },
        data: { balanceAfterMinor: 99 },
      });
      expect((await reconcileWallets()).wallets).toEqual([
        { walletId, balanceMinor: 100, ledgerMinor: 100, lastEntryMinor: 99 },
      ]);
    });
  });
});
