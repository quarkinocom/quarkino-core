import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { composeUnits } from "../../src/modules/composition.js";
import { runInComposition } from "../../src/modules/composed.js";
import { defineModule } from "../../src/modules/define.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  WALLET_CHARGE_GUARD,
  WALLET_PROVISION_PLAN,
  defineWalletEntryKind,
  walletApi,
  type WalletChargeRequest,
  type WalletMoveInput,
} from "../../src/modules/wallet/public/index.js";
import { defineDecorator } from "../../src/services/decoration/define.js";
import { assertDecoratorCallsInner } from "../../src/services/decoration/contract.js";
import { provisionWalletsForUser } from "../../src/services/wallet/wallet.service.js";
import { bustFeatureStatesCache } from "../../src/lib/cache/feature-flags-cache.js";
import { ConflictError } from "../../src/utils/app-error.js";
import { setWalletStatus } from "../../src/repositories/wallet/wallet.repository.js";

/**
 * The wallet's contract for another module (M80 T80.3), used the way a project
 * uses it: from a module that is not the shop, in a composition where the shop
 * is not enabled. The module here charges for a lookup it sells. Every case
 * runs on a real database, because every promise the contract makes is one the
 * database keeps: one entry per key, one winner of two charges, a caller's row
 * and its entry committed together.
 */

const LOOKUP = defineWalletEntryKind({
  key: "probe_lookup",
  label: "Lookup",
  direction: "debit",
  labelKey: "probe.kind.lookup",
});
const LOOKUP_REFUND = defineWalletEntryKind({
  key: "probe_lookup_refund",
  label: "Lookup refund",
  direction: "credit",
  labelKey: "probe.kind.lookup_refund",
});
const GRANT = defineWalletEntryKind({
  key: "probe_grant",
  label: "Grant",
  direction: "credit",
  labelKey: "probe.kind.grant",
});

const probe = defineModule({
  id: "probe_service",
  label: "Probe service",
  description: "A module that sells a lookup and charges the wallet for it.",
  dependsOn: ["wallet"],
  contributes: { strategies: [LOOKUP, LOOKUP_REFUND, GRANT] },
});

const selection = selectModules(["wallet", probe]);
const composition = composeUnits(selection.units);
const composed = <T>(work: () => Promise<T>): Promise<T> => runInComposition(composition, work);

let userId: string;

const move = (over: Partial<WalletMoveInput> = {}): WalletMoveInput => ({
  owner: { userId },
  currencyCode: "EUR",
  amountMinor: 70,
  kind: "probe_lookup",
  reference: { type: "probe_lookup", id: "lookup-1" },
  idempotencyKey: "probe:lookup-1",
  ...over,
});

const grant = (amountMinor: number, key = "probe:grant-1") =>
  walletApi.credit(
    move({
      amountMinor,
      kind: "probe_grant",
      reference: { type: "probe_grant", id: key },
      idempotencyKey: key,
    }),
  );

const entries = () => prisma.walletLedgerEntry.findMany({ orderBy: { createdAt: "asc" } });
const debits = async () => (await entries()).filter((e) => e.direction === "DEBIT");

/**
 * Until a session of this database waits on another's lock: the second charge,
 * stopped at the wallet lock the first one holds. A server-side fact; a timer
 * would pass on an idle machine and order nothing on a loaded one.
 */
async function waitForABlockedSession(): Promise<void> {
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
  throw new Error("the second charge never waited: the interleaving was not forced");
}

describe("walletApi, from a module that is not the shop", () => {
  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    userId = (await prisma.user.create({ data: { email: "payer@example.test" } })).id;
  });

  it("runs where commerce is not composed", () => {
    expect(selection.units.map((unit) => unit.id)).not.toContain("commerce");
    expect(selection.units.map((unit) => unit.id)).toContain("probe_service");
  });

  it("opens a wallet for a person who is credited and has none", async () => {
    await composed(async () => {
      const granted = await grant(500);
      expect(granted).toMatchObject({ created: true, balanceMinor: 500 });
      const wallets = await prisma.wallet.findMany({ where: { ownerUserId: userId } });
      expect(wallets).toHaveLength(1);
      expect(wallets[0]).toMatchObject({
        id: granted.walletId,
        currencyCode: "EUR",
        isDefault: true,
      });
    });
  });

  it("refuses to take from a person with no wallet in the currency", async () => {
    await composed(async () => {
      await expect(walletApi.charge(move())).rejects.toMatchObject({
        messageKey: "wallet.no_wallet",
      });
    });
  });

  it("writes one entry for one key, and says which call wrote it (AC1)", async () => {
    await composed(async () => {
      await grant(500);
      const first = await walletApi.charge(move());
      const second = await walletApi.charge(move());
      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.entry.id).toBe(first.entry.id);
      expect(second.balanceMinor).toBe(430);
      expect(await debits()).toHaveLength(1);
      expect(first.entry).toMatchObject({
        kindKey: "PROBE_LOOKUP",
        // Not one of the six kinds 1.0 knew, so its enum column says nothing.
        kind: null,
        referenceType: "probe_lookup",
        referenceId: "lookup-1",
        balanceAfterMinor: 430,
      });
    });
  });

  it("refuses a key that comes back with another amount, and writes nothing (AC2)", async () => {
    await composed(async () => {
      await grant(500);
      await walletApi.charge(move());
      await expect(walletApi.charge(move({ amountMinor: 71 }))).rejects.toMatchObject({
        messageKey: "wallet.idempotency_mismatch",
      });
      expect(await debits()).toHaveLength(1);
    });
  });

  it("refuses a movement with no key, or with no record it is about", async () => {
    await composed(async () => {
      await grant(500);
      await expect(walletApi.charge(move({ idempotencyKey: " " }))).rejects.toMatchObject({
        messageKey: "wallet.idempotency_key_required",
      });
      await expect(
        walletApi.charge(move({ reference: { type: "probe_lookup", id: "" } })),
      ).rejects.toMatchObject({ messageKey: "wallet.reference_required" });
      expect(await debits()).toHaveLength(0);
    });
  });

  it("lets one of two charges through when the balance covers only one (AC3)", async () => {
    await composed(async () => {
      await grant(100);
      let letFirstCommit!: () => void;
      const firstMayCommit = new Promise<void>((resolve) => (letFirstCommit = resolve));
      let firstHasCharged!: () => void;
      const firstCharged = new Promise<void>((resolve) => (firstHasCharged = resolve));

      // The first charge is written and its transaction is held open, so the
      // wallet lock is held with it: the second arrives while the first has
      // spent the money and not yet committed.
      const first = prisma.$transaction(async (tx) => {
        const charged = await walletApi.chargeInTx(tx, move({ idempotencyKey: "probe:a" }));
        firstHasCharged();
        await firstMayCommit;
        return charged;
      });
      await firstCharged;
      const second = walletApi.charge(move({ idempotencyKey: "probe:b" })).then(
        (charged) => ({ ok: true as const, charged }),
        (error: { messageKey?: string }) => ({ ok: false as const, error }),
      );
      await waitForABlockedSession();
      letFirstCommit();

      expect((await first).created).toBe(true);
      const lost = await second;
      expect(lost.ok).toBe(false);
      expect(!lost.ok && lost.error.messageKey).toBe("wallet.insufficient_funds");
      expect(await debits()).toHaveLength(1);
      const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: userId } });
      expect(wallet.balanceMinor).toBe(30);
    });
  });

  it("keeps a held amount out of reach, and out of the balance until it is captured (AC4)", async () => {
    await composed(async () => {
      const { walletId } = await grant(100);
      const { hold, created } = await walletApi.hold(move({ idempotencyKey: "probe:hold-1" }));
      expect(created).toBe(true);
      expect(hold).toMatchObject({
        status: "ACTIVE",
        amountMinor: 70,
        kindKey: "PROBE_LOOKUP",
        referenceType: "probe_lookup",
        referenceId: "lookup-1",
      });
      await expect(
        walletApi.charge(move({ amountMinor: 31, idempotencyKey: "probe:other" })),
      ).rejects.toMatchObject({ messageKey: "wallet.insufficient_funds" });
      expect(
        (await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } })).balanceMinor,
      ).toBe(100);

      const captured = await walletApi.capture(hold.id);
      expect(captured.hold.status).toBe("SETTLED");
      expect(captured.entry).toMatchObject({
        direction: "DEBIT",
        amountMinor: 70,
        kindKey: "PROBE_LOOKUP",
        referenceType: "probe_lookup",
        referenceId: "lookup-1",
        balanceAfterMinor: 30,
      });
      // Captured again, it is the same debit and no second one.
      expect((await walletApi.capture(hold.id)).entry?.id).toBe(captured.entry?.id);
      expect(await debits()).toHaveLength(1);
    });
  });

  it("captures a part of a hold and frees the rest, and never more than was held", async () => {
    await composed(async () => {
      const { walletId } = await grant(100);
      const { hold } = await walletApi.hold(move({ idempotencyKey: "probe:hold-2" }));
      await expect(walletApi.capture(hold.id, { amountMinor: 71 })).rejects.toMatchObject({
        messageKey: "wallet.invalid_amount",
      });
      expect((await prisma.walletHold.findUniqueOrThrow({ where: { id: hold.id } })).status).toBe(
        "ACTIVE",
      );
      await walletApi.capture(hold.id, { amountMinor: 20 });
      expect(
        (await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } })).balanceMinor,
      ).toBe(80);
      // The 50 that was held and not taken is spendable again.
      await expect(
        walletApi.charge(move({ amountMinor: 80, idempotencyKey: "probe:rest" })),
      ).resolves.toMatchObject({ created: true, balanceMinor: 0 });
    });
  });

  it("writes the debit about another record than the hold's where the capture says so", async () => {
    await composed(async () => {
      await grant(100);
      // Held for a basket; what it pays is the order the basket became.
      const { hold } = await walletApi.hold(
        move({ reference: { type: "basket", id: "b-1" }, idempotencyKey: "probe:basket" }),
      );
      const { entry } = await walletApi.capture(hold.id, {
        reference: { type: "order", id: "ord-1" },
        reason: "paid",
      });
      expect(entry).toMatchObject({
        referenceType: "order",
        referenceId: "ord-1",
        // The column the release before this one reads, still filled for an order.
        orderId: "ord-1",
        reason: "paid",
        kindKey: "PROBE_LOOKUP",
      });
      expect(await walletApi.findHold("probe:basket")).toMatchObject({
        id: hold.id,
        status: "SETTLED",
        referenceType: "basket",
      });
      expect(await walletApi.findHold("probe:never")).toBeNull();
    });
  });

  it("gives a released hold back, and refuses to capture it afterwards", async () => {
    await composed(async () => {
      await grant(100);
      const { hold } = await walletApi.hold(move({ idempotencyKey: "probe:hold-3" }));
      expect((await walletApi.release(hold.id)).status).toBe("RELEASED");
      await expect(walletApi.capture(hold.id)).rejects.toMatchObject({
        messageKey: "wallet.hold_not_active",
      });
      expect(await debits()).toHaveLength(0);
    });
  });

  describe("withCharge", () => {
    it("takes the money when the work is done (AC5)", async () => {
      await composed(async () => {
        await grant(100);
        const answer = await walletApi.withCharge(
          move(),
          async ({ holdId }) => {
            // While the work runs the money is set aside, not gone.
            const hold = await prisma.walletHold.findUniqueOrThrow({ where: { id: holdId } });
            expect(hold.status).toBe("ACTIVE");
            expect(await debits()).toHaveLength(0);
            return "found";
          },
          { timeoutMs: 5_000 },
        );
        expect(answer).toBe("found");
        const taken = await debits();
        expect(taken).toHaveLength(1);
        expect(taken[0]).toMatchObject({
          amountMinor: 70,
          kindKey: "PROBE_LOOKUP",
          referenceType: "probe_lookup",
          referenceId: "lookup-1",
        });
        expect((await prisma.walletHold.findFirstOrThrow()).status).toBe("SETTLED");
      });
    });

    it("gives it back when the work fails, and the caller sees the work's own error (AC5)", async () => {
      await composed(async () => {
        await grant(100);
        const failure = new Error("the upstream said no");
        await expect(
          walletApi.withCharge(move(), () => Promise.reject(failure), { timeoutMs: 5_000 }),
        ).rejects.toBe(failure);
        expect(await debits()).toHaveLength(0);
        expect((await prisma.walletHold.findFirstOrThrow()).status).toBe("RELEASED");
        // All of it is spendable again.
        await expect(
          walletApi.charge(move({ amountMinor: 100, idempotencyKey: "probe:after" })),
        ).resolves.toMatchObject({ created: true });
      });
    });

    it("gives it back when the work outlives its time, and a late answer takes nothing (AC6)", async () => {
      await composed(async () => {
        await grant(100);
        let finishLate!: (value: string) => void;
        const late = new Promise<string>((resolve) => (finishLate = resolve));
        await expect(
          walletApi.withCharge(move(), () => late, { timeoutMs: 20 }),
        ).rejects.toMatchObject({ messageKey: "wallet.charge_timed_out" });
        expect((await prisma.walletHold.findFirstOrThrow()).status).toBe("RELEASED");

        finishLate("too late");
        await late;
        await new Promise((resolve) => setImmediate(resolve));
        expect(await debits()).toHaveLength(0);
        expect((await prisma.walletHold.findFirstOrThrow()).status).toBe("RELEASED");
      });
    });

    it("refuses a second run under a key that already has a hold", async () => {
      await composed(async () => {
        await grant(500);
        await walletApi.withCharge(move(), () => Promise.resolve(1), { timeoutMs: 5_000 });
        let ran = false;
        await expect(
          walletApi.withCharge(
            move(),
            () => {
              ran = true;
              return Promise.resolve(2);
            },
            { timeoutMs: 5_000 },
          ),
        ).rejects.toMatchObject({ messageKey: "wallet.hold_not_active" });
        expect(ran).toBe(false);
        expect(await debits()).toHaveLength(1);

        await walletApi.hold(move({ idempotencyKey: "probe:open" }));
        await expect(
          walletApi.withCharge(move({ idempotencyKey: "probe:open" }), () => Promise.resolve(3), {
            timeoutMs: 5_000,
          }),
        ).rejects.toMatchObject({ messageKey: "wallet.charge_in_progress" });
      });
    });

    it("does not hold anything for a time that is not one", async () => {
      await composed(async () => {
        await grant(100);
        await expect(
          walletApi.withCharge(move(), () => Promise.resolve(1), { timeoutMs: 0 }),
        ).rejects.toMatchObject({ messageKey: "wallet.invalid_timeout" });
        expect(await prisma.walletHold.count()).toBe(0);
      });
    });
  });

  it("refuses a kind no module declared, naming it, and one written against its direction (AC8)", async () => {
    await composed(async () => {
      await grant(100);
      await expect(walletApi.charge(move({ kind: "probe_unheard_of" }))).rejects.toMatchObject({
        messageKey: "wallet.unknown_kind",
        messageParams: { kind: "PROBE_UNHEARD_OF" },
      });
      await expect(walletApi.charge(move({ kind: "probe_grant" }))).rejects.toMatchObject({
        messageKey: "wallet.kind_wrong_direction",
      });
      await expect(
        walletApi.hold(move({ kind: "probe_unheard_of", idempotencyKey: "probe:h" })),
      ).rejects.toMatchObject({ messageKey: "wallet.unknown_kind" });
      expect(await debits()).toHaveLength(0);
      expect(await prisma.walletHold.count()).toBe(0);
    });
  });

  it("refunds a charge once, however often it is asked (AC9)", async () => {
    await composed(async () => {
      await grant(100);
      await walletApi.charge(move());
      const refund = { idempotencyKey: "probe:lookup-1", kind: "probe_lookup_refund" };
      const first = await walletApi.refundCharge(refund);
      const second = await walletApi.refundCharge(refund);
      const third = await walletApi.refundCharge(refund);
      expect([first.created, second.created, third.created]).toEqual([true, false, false]);
      expect(third.balanceMinor).toBe(100);
      const credits = (await entries()).filter((e) => e.kindKey === "PROBE_LOOKUP_REFUND");
      expect(credits).toHaveLength(1);
      expect(credits[0]).toMatchObject({
        direction: "CREDIT",
        amountMinor: 70,
        referenceType: "probe_lookup",
        referenceId: "lookup-1",
      });
    });
  });

  it("finds no charge to refund under a key that made none, or that made a credit (AC9)", async () => {
    await composed(async () => {
      await grant(100);
      await expect(
        walletApi.refundCharge({ idempotencyKey: "probe:never", kind: "probe_lookup_refund" }),
      ).rejects.toMatchObject({ messageKey: "wallet.charge_not_found" });
      await expect(
        walletApi.refundCharge({ idempotencyKey: "probe:grant-1", kind: "probe_lookup_refund" }),
      ).rejects.toMatchObject({ messageKey: "wallet.charge_not_found" });
      expect(await entries()).toHaveLength(1);
    });
  });

  it("gives nothing out of a frozen wallet, and still lets money in (AC10)", async () => {
    await composed(async () => {
      const { walletId } = await grant(100);
      await setWalletStatus(walletId, "FROZEN");
      await expect(walletApi.charge(move())).rejects.toMatchObject({ messageKey: "wallet.frozen" });
      await expect(walletApi.hold(move({ idempotencyKey: "probe:h" }))).rejects.toMatchObject({
        messageKey: "wallet.frozen",
      });
      await expect(grant(50, "probe:grant-2")).resolves.toMatchObject({
        created: true,
        balanceMinor: 150,
      });
      expect(await debits()).toHaveLength(0);
    });
  });

  it("writes the caller's row and the entry together, or neither (AC13)", async () => {
    await composed(async () => {
      await grant(100);
      const rolledBack = new Error("the caller changed its mind");
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.featureFlag.create({ data: { key: "probe_callers_row", enabled: true } });
          await walletApi.chargeInTx(tx, move());
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
      expect(await debits()).toHaveLength(0);
      expect(
        await prisma.featureFlag.findUnique({ where: { key: "probe_callers_row" } }),
      ).toBeNull();
      expect((await prisma.wallet.findFirstOrThrow()).balanceMinor).toBe(100);

      await prisma.$transaction(async (tx) => {
        await tx.featureFlag.create({ data: { key: "probe_callers_row", enabled: true } });
        await walletApi.chargeInTx(tx, move());
      });
      expect(await debits()).toHaveLength(1);
      expect(
        await prisma.featureFlag.findUnique({ where: { key: "probe_callers_row" } }),
      ).not.toBeNull();
    });
  });

  it("never reaches a wallet that is somebody else's, whatever id it is handed", async () => {
    await composed(async () => {
      const { walletId } = await grant(100);
      const other = await prisma.user.create({ data: { email: "other@example.test" } });
      await expect(
        walletApi.charge(move({ owner: { userId: other.id, walletId } })),
      ).rejects.toMatchObject({ messageKey: "wallet.not_found" });
      await expect(
        walletApi.credit(
          move({
            owner: { userId: other.id, walletId },
            kind: "probe_grant",
            idempotencyKey: "probe:grant-x",
          }),
        ),
      ).rejects.toMatchObject({ messageKey: "wallet.not_found" });
      expect(await entries()).toHaveLength(1);
      // The owner's own id for it works, and is the same wallet.
      await expect(walletApi.charge(move({ owner: { userId, walletId } }))).resolves.toMatchObject({
        walletId,
        created: true,
      });
    });
  });
});

/**
 * The two questions the wallet lets a project answer (M80 T80.3): whether a
 * charge may be made at all, and which wallets a new account is given. Held
 * with a module that answers both, beside the one that only charges.
 */
describe("a module that answers for the wallet", () => {
  const asked: WalletChargeRequest[] = [];

  /** No more than 100 a movement: a limit of the project's, with its own key. */
  const limit = defineDecorator(WALLET_CHARGE_GUARD, {
    key: "probe_policy.limit",
    order: 100,
    decorate: (inner) => async (charge) => {
      await inner(charge);
      asked.push(charge);
      if (charge.amountMinor > 100) {
        throw new ConflictError({ messageKey: "probe.over_the_limit" });
      }
    },
  });

  /** Every account gets a points wallet beside whatever the wallet plans itself. */
  const points = defineDecorator(WALLET_PROVISION_PLAN, {
    key: "probe_policy.points",
    order: 100,
    decorate: (inner) => async (account) => [
      ...(await inner(account)),
      { currencyCode: "EUR", code: "points", title: "Points", purpose: "points" },
    ],
  });

  const policy = defineModule({
    id: "probe_policy",
    label: "Probe policy",
    description: "A module with a limit per charge and a wallet of its own for every account.",
    dependsOn: ["wallet"],
    contributes: { decorators: [limit, points] },
  });
  const withPolicy = composeUnits(selectModules(["wallet", probe, policy]).units);
  const governed = <T>(work: () => Promise<T>): Promise<T> => runInComposition(withPolicy, work);

  beforeEach(async () => {
    asked.length = 0;
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
    userId = (await prisma.user.create({ data: { email: "payer@example.test" } })).id;
  });

  it("refuses a charge the guard refuses, with the guard's key, and writes nothing (AC11)", async () => {
    await governed(async () => {
      const { walletId } = await grant(1_000);
      await expect(walletApi.charge(move({ amountMinor: 101 }))).rejects.toMatchObject({
        messageKey: "probe.over_the_limit",
      });
      await expect(
        walletApi.hold(move({ amountMinor: 101, idempotencyKey: "probe:h" })),
      ).rejects.toMatchObject({ messageKey: "probe.over_the_limit" });
      let ran = false;
      await expect(
        walletApi.withCharge(
          move({ amountMinor: 101, idempotencyKey: "probe:w" }),
          () => {
            ran = true;
            return Promise.resolve(1);
          },
          { timeoutMs: 5_000 },
        ),
      ).rejects.toMatchObject({ messageKey: "probe.over_the_limit" });
      expect(ran).toBe(false);
      expect(await debits()).toHaveLength(0);
      expect(await prisma.walletHold.count()).toBe(0);
      expect(asked[0]).toEqual({
        operation: "charge",
        userId,
        walletId,
        currencyCode: "EUR",
        amountMinor: 101,
        kind: "probe_lookup",
        reference: { type: "probe_lookup", id: "lookup-1" },
      });
      expect(asked.map((charge) => charge.operation)).toEqual(["charge", "hold", "hold"]);
    });
  });

  it("lets through what the guard allows, and is not asked about a credit", async () => {
    await governed(async () => {
      await grant(1_000);
      expect(asked).toHaveLength(0);
      await expect(walletApi.charge(move({ amountMinor: 100 }))).resolves.toMatchObject({
        created: true,
      });
      expect(asked).toHaveLength(1);
    });
  });

  it("is not asked again about a movement its key already made", async () => {
    await governed(async () => {
      await grant(1_000);
      await walletApi.charge(move());
      await walletApi.charge(move());
      const { hold } = await walletApi.hold(move({ idempotencyKey: "probe:h" }));
      await walletApi.hold(move({ idempotencyKey: "probe:h" }));
      // A capture is the hold's own money: it was allowed when it was held.
      await walletApi.capture(hold.id);
      expect(asked.map((charge) => charge.operation)).toEqual(["charge", "hold"]);
    });
  });

  it("is asked before the wallet is locked, so a guard may read the wallet", async () => {
    const reading = defineDecorator(WALLET_CHARGE_GUARD, {
      key: "probe_reader.reads",
      order: 100,
      decorate: (inner) => async (charge) => {
        await inner(charge);
        // Another session: it would wait for ever on a lock this call held.
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wallet:${charge.walletId}`}))`;
        });
      },
    });
    const reader = defineModule({
      id: "probe_reader",
      label: "Probe reader",
      description: "A guard that takes the wallet's lock itself, and gives it back.",
      dependsOn: ["wallet"],
      contributes: { decorators: [reading] },
    });
    await runInComposition(
      composeUnits(selectModules(["wallet", probe, reader]).units),
      async () => {
        await grant(1_000);
        await expect(walletApi.charge(move())).resolves.toMatchObject({ created: true });
      },
    );
  });

  it("gives a new account the wallets the plan names, the wallet's own first", async () => {
    await governed(async () => {
      const wallets = await provisionWalletsForUser(userId);
      expect(wallets.map((wallet) => [wallet.code, wallet.purpose, wallet.isDefault])).toEqual([
        ["main-eur", "store_credit", true],
        ["points", "points", false],
      ]);
      // Asked again, it opens nothing new.
      await provisionWalletsForUser(userId);
      expect(await prisma.wallet.count({ where: { ownerUserId: userId } })).toBe(2);
    });
    // Where no module answers, the plan is the wallet's two settings.
    await composed(async () => {
      const other = await prisma.user.create({ data: { email: "other@example.test" } });
      const wallets = await provisionWalletsForUser(other.id);
      expect(wallets.map((wallet) => wallet.code)).toEqual(["main-eur"]);
    });
  });

  it("has decorators that call what they wrap", async () => {
    await governed(async () => {
      await assertDecoratorCallsInner(limit, {
        args: [
          {
            operation: "charge",
            userId,
            walletId: "w",
            currencyCode: "EUR",
            amountMinor: 1,
            kind: "probe_lookup",
            reference: { type: "t", id: "i" },
          },
        ],
        returns: undefined,
      });
      await assertDecoratorCallsInner(points, { args: [{ userId }], returns: [] });
    });
  });
});
