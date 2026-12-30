import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type {
  Wallet,
  WalletLedgerEntry,
  WalletHold,
  WalletDirection,
} from "../../generated/prisma/client.js";
import { WalletEntryKind } from "../../generated/prisma/client.js";
import { walletEntryKind } from "../../modules/wallet/public/entry-kinds.js";
import { WALLET_ENTRY_REASON } from "../../modules/wallet/public/entry-reasons.js";
import { WALLET_ENTRY_APPENDED, WALLET_HOLD_EXPIRED } from "../../modules/wallet/public/events.js";
import { emit } from "../../services/events/emit.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { signedAmount } from "../../services/wallet/ledger.js";
import { assertWalletAmountFits } from "../../services/wallet/amount-ceiling.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * The wallet ledger repository (M29 T29.17) — the ONLY code that moves money in
 * a wallet, and where every money-safety invariant is enforced against the
 * database rather than hoped for:
 *
 *   - **append-only** — there is no update or delete of a ledger entry here;
 *   - **idempotent** — a mutation carrying an `idempotencyKey` writes at most one
 *     row, so a retried request (or a redelivered webhook) never charges twice;
 *   - **serialised per wallet** — every balance-changing path takes a
 *     `pg_advisory_xact_lock` on the wallet first, so two concurrent spends can
 *     never both pass the funds check and overdraw;
 *   - **drift-proof** — the materialised `balanceMinor` is asserted equal to the
 *     recomputed ledger sum on entry, and only ever set to a freshly computed
 *     sum, so it cannot silently diverge from the truth.
 */

/** Take the per-wallet advisory lock for the rest of the transaction. */
async function lockWallet(tx: Prisma.TransactionClient, walletId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wallet:${walletId}`}))`;
}

/** The authoritative settled balance: Σ credits − Σ debits, straight from the ledger. */
async function ledgerSettledSum(tx: Prisma.TransactionClient, walletId: string): Promise<number> {
  const rows = await tx.walletLedgerEntry.groupBy({
    by: ["direction"],
    where: { walletId },
    _sum: { amountMinor: true },
  });
  let sum = 0;
  for (const row of rows) {
    const amount = row._sum.amountMinor ?? 0;
    sum += row.direction === "CREDIT" ? amount : -amount;
  }
  return sum;
}

/** The amount currently blocked by ACTIVE holds. */
async function activeHoldSum(tx: Prisma.TransactionClient, walletId: string): Promise<number> {
  const agg = await tx.walletHold.aggregate({
    where: { walletId, status: "ACTIVE" },
    _sum: { amountMinor: true },
  });
  return agg._sum.amountMinor ?? 0;
}

export interface WalletSummary {
  wallet: Wallet;
  settledMinor: number;
  heldMinor: number;
  availableMinor: number;
  /**
   * Whether the materialised counter `wallet.balanceMinor` disagrees with the
   * ledger sum (#943). The write path already refuses to move money across a
   * disagreement; this is the same comparison made on the READ path, because a
   * wallet that is only ever read — frozen, dormant, under investigation — never
   * reaches the write path at all.
   */
  drifted: boolean;
  /**
   * `balanceMinor − settledMinor`: how far the counter is out, and in which
   * direction. Positive means the counter OVERSTATES the money the ledger can
   * account for. `0` whenever `drifted` is false.
   */
  driftMinor: number;
}

/**
 * The live figures for a wallet row the caller **already has**.
 *
 * Split out for the list endpoints, which read the page with one `findMany` and
 * then wanted a summary per row: going back through `getWalletSummary` re-read
 * every row it had just been handed, three statements per row instead of two.
 * The arithmetic is identical; only the redundant fetch is gone.
 */
export async function summariseWallet(wallet: Wallet): Promise<WalletSummary> {
  const [settledMinor, heldMinor] = await Promise.all([
    ledgerSettledSum(prisma, wallet.id),
    activeHoldSum(prisma, wallet.id),
  ]);
  return summaryOf(wallet, settledMinor, heldMinor);
}

/**
 * The same figures for a page of wallets, in two statements however many rows
 * it has (#222): the list of every wallet reads up to a hundred of them.
 */
export async function summariseWallets(wallets: readonly Wallet[]): Promise<WalletSummary[]> {
  if (wallets.length === 0) return [];
  const walletId = { in: wallets.map((wallet) => wallet.id) };
  const [entries, holds] = await Promise.all([
    prisma.walletLedgerEntry.groupBy({
      by: ["walletId", "direction"],
      where: { walletId },
      _sum: { amountMinor: true },
    }),
    prisma.walletHold.groupBy({
      by: ["walletId"],
      where: { walletId, status: "ACTIVE" },
      _sum: { amountMinor: true },
    }),
  ]);
  const settled = new Map<string, number>();
  for (const row of entries) {
    const amount = row._sum.amountMinor ?? 0;
    const signed = row.direction === "CREDIT" ? amount : -amount;
    settled.set(row.walletId, (settled.get(row.walletId) ?? 0) + signed);
  }
  const held = new Map(holds.map((row) => [row.walletId, row._sum.amountMinor ?? 0]));
  return wallets.map((wallet) =>
    summaryOf(wallet, settled.get(wallet.id) ?? 0, held.get(wallet.id) ?? 0),
  );
}

function summaryOf(wallet: Wallet, settledMinor: number, heldMinor: number): WalletSummary {
  // 🔴 The comparison is made HERE, where both operands are, and not at each
  // caller (#943). Every reader of a wallet goes through this function, so a
  // surface added later cannot forget to make it — the same reason #855's rows
  // and total were moved into one function.
  const driftMinor = wallet.balanceMinor - settledMinor;
  return {
    wallet,
    settledMinor,
    heldMinor,
    availableMinor: settledMinor - heldMinor,
    drifted: driftMinor !== 0,
    driftMinor,
  };
}

/** A wallet plus its live settled/held/available figures (read-only). */
export async function getWalletSummary(walletId: string): Promise<WalletSummary | null> {
  const wallet = await prisma.wallet.findUnique({ where: { id: walletId } });
  if (!wallet) return null;
  return summariseWallet(wallet);
}

/**
 * The settled balance of a wallet whose lock the caller holds, and the proof
 * that the stored counter is that balance (M80 T80.3 AC15).
 *
 * The counter is checked against the entry that last set it: one row, read by
 * its key, whose `balanceAfterMinor` was written in the same transaction as the
 * counter. When they agree the counter is the balance, and a wallet of a
 * hundred thousand entries costs what a wallet of ten does. When they do not,
 * nothing is assumed: the ledger is summed, as every write did before, and a
 * counter that is not the sum is drift and stops the write.
 *
 * They disagree without drift in two cases, and both end in the sum agreeing:
 * a wallet no entry of this release has touched, and one the release before
 * this wrote to during an upgrade, which sets the counter and not the pointer.
 */
async function settledUnderLock(tx: Prisma.TransactionClient, wallet: Wallet): Promise<number> {
  if (wallet.lastEntryId) {
    const last = await tx.walletLedgerEntry.findUnique({
      where: { id: wallet.lastEntryId },
      select: { walletId: true, balanceAfterMinor: true },
    });
    if (last?.walletId === wallet.id && last.balanceAfterMinor === wallet.balanceMinor) {
      return wallet.balanceMinor;
    }
  }
  const settled = await ledgerSettledSum(tx, wallet.id);
  // Drift guard: the cached balance must equal the recomputed ledger sum.
  if (wallet.balanceMinor !== settled) {
    throw new ConflictError({ messageKey: "wallet.balance_drift" });
  }
  return settled;
}

const LEGACY_KINDS: ReadonlySet<string> = new Set(Object.values(WalletEntryKind));

/** The enum value 1.0 stored for `kind`, where it is one of that release's six. */
function legacyKind(kind: string): WalletEntryKind | null {
  return LEGACY_KINDS.has(kind) ? (kind as WalletEntryKind) : null;
}

/** What an entry is: its registered kind, or the enum of a row 1.0 wrote. */
export function entryKindOf(entry: Pick<WalletLedgerEntry, "kindKey" | "kind">): string {
  return entry.kindKey ?? entry.kind ?? "";
}

/**
 * Refuse a kind no composed unit declared, and one written against its
 * direction (M80 T80.3 AC8). Both are a calling module's mistake, found on its
 * first write rather than in a report a quarter later.
 */
function assertKind(kind: string, direction: WalletDirection): void {
  const declared = walletEntryKind(kind);
  if (!declared) {
    throw new BadRequestError({ messageKey: "wallet.unknown_kind", params: { kind } });
  }
  if (declared.direction !== "both" && declared.direction !== direction.toLowerCase()) {
    throw new BadRequestError({
      messageKey: "wallet.kind_wrong_direction",
      params: { kind, direction },
    });
  }
}

/** The reference type an order has, wherever it is named the old way or the new. */
const ORDER_REFERENCE = "order";

/**
 * The record an entry is about. A caller's own reference wins; an entry that
 * names an order, a top-up or a transfer the old way is readable as one too.
 */
function referenceOf(input: {
  referenceType?: string | null | undefined;
  referenceId?: string | null | undefined;
  orderId?: string | null | undefined;
  depositId?: string | null | undefined;
  transferId?: string | null | undefined;
}): { type: string; id: string } | null {
  if (input.referenceType && input.referenceId) {
    return { type: input.referenceType, id: input.referenceId };
  }
  if (input.orderId) return { type: ORDER_REFERENCE, id: input.orderId };
  if (input.depositId) return { type: "wallet_deposit", id: input.depositId };
  if (input.transferId) return { type: "wallet_transfer", id: input.transferId };
  return null;
}

export interface AppendEntryInput {
  walletId: string;
  direction: WalletDirection;
  /** Must be a positive integer; the direction carries the sign. */
  amountMinor: number;
  /** A registered kind in its stored form (`ORDER_PAYMENT`): `entry-kinds.ts`. */
  kind: string;
  reason?: string | null;
  orderId?: string | null;
  /** The caller's own record this entry is about (M80 T80.3). */
  referenceType?: string | null;
  referenceId?: string | null;
  depositId?: string | null;
  transferId?: string | null;
  counterpartyWalletId?: string | null;
  adminId?: string | null;
  /** A cross-currency conversion leg's applied rate (decimal string) + fee. */
  exchangeRate?: string | null;
  feeMinor?: number | null;
  /** When present, a repeat writes nothing and returns the first entry. */
  idempotencyKey?: string | null;
}

export interface AppendResult {
  entry: WalletLedgerEntry;
  /** False when the key had already been applied — the caller must treat it as a no-op. */
  created: boolean;
  balanceMinor: number;
}

/**
 * Append one ledger entry inside an already-open, wallet-locked transaction.
 * The heart of the module: idempotency, the funds check, the drift assertion and
 * the balance update all live here so no caller can skip one.
 */
async function appendEntryLocked(
  tx: Prisma.TransactionClient,
  input: AppendEntryInput,
): Promise<AppendResult> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new ConflictError({ messageKey: "wallet.invalid_amount" });
  }
  // More than the column holds (M81 T81.10): refused with a key, before the
  // database refuses it without one.
  assertWalletAmountFits(input.amountMinor);
  assertKind(input.kind, input.direction);

  // Idempotency, evaluated under the wallet lock: a repeat is a silent no-op.
  if (input.idempotencyKey) {
    const existing = await tx.walletLedgerEntry.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      // The same key is the same request. One that names another wallet,
      // another amount, direction or kind is a different request wearing its
      // key, and answering it with the first one's entry would tell a caller
      // that money moved which did not (M80 T80.3 AC2).
      if (
        existing.walletId !== input.walletId ||
        existing.direction !== input.direction ||
        existing.amountMinor !== input.amountMinor ||
        entryKindOf(existing) !== input.kind
      ) {
        throw new ConflictError({ messageKey: "wallet.idempotency_mismatch" });
      }
      // The balance as it stands, which is what a repeat is told: the first
      // call's answer may be many entries old by now.
      const current = await tx.wallet.findUniqueOrThrow({
        where: { id: existing.walletId },
        select: { balanceMinor: true },
      });
      return { entry: existing, created: false, balanceMinor: current.balanceMinor };
    }
  }

  const wallet = await tx.wallet.findUnique({ where: { id: input.walletId } });
  if (!wallet) throw new NotFoundError({ messageKey: "wallet.not_found" });

  const settled = await settledUnderLock(tx, wallet);

  if (input.direction === "DEBIT") {
    const held = await activeHoldSum(tx, input.walletId);
    if (settled - held < input.amountMinor) {
      throw new ConflictError({ messageKey: "wallet.insufficient_funds" });
    }
  }

  // Exactly one entry is added, so the new sum is the old one plus its signed
  // amount — no second aggregate needed, and it stays the recomputed truth.
  const balanceMinor = settled + signedAmount(input.direction, input.amountMinor);
  // The other half of the ceiling: an amount that fits, and a balance it would
  // leave that does not. Every entry of every caller is written here, so this
  // is the one place a balance can be stopped before it overflows.
  assertWalletAmountFits(balanceMinor);
  const reference = referenceOf(input);
  const entry = await tx.walletLedgerEntry.create({
    data: {
      walletId: input.walletId,
      direction: input.direction,
      amountMinor: input.amountMinor,
      kindKey: input.kind,
      // The enum the release before this one reads: its six kinds, and nothing
      // for a kind a module registered since (expand and contract).
      kind: legacyKind(input.kind),
      // Written under the wallet lock, so it is the balance this entry left.
      balanceAfterMinor: balanceMinor,
      reason: input.reason ?? null,
      // Still filled where the reference is an order: it is the column the
      // release before this one reads, and what the API answers as `orderId`.
      orderId: input.orderId ?? (reference?.type === ORDER_REFERENCE ? reference.id : null),
      referenceType: reference?.type ?? null,
      referenceId: reference?.id ?? null,
      depositId: input.depositId ?? null,
      transferId: input.transferId ?? null,
      counterpartyWalletId: input.counterpartyWalletId ?? null,
      adminId: input.adminId ?? null,
      exchangeRate: input.exchangeRate ?? null,
      feeMinor: input.feeMinor ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
    },
  });

  // The counter and the entry that set it, in one statement: after a crash
  // they agree or neither was written.
  await tx.wallet.update({
    where: { id: input.walletId },
    data: { balanceMinor, lastEntryId: entry.id },
  });
  // Stated with the entry, so it is delivered if and only if the entry is.
  await emit(tx, WALLET_ENTRY_APPENDED, {
    entryId: entry.id,
    walletId: wallet.id,
    ...(wallet.ownerUserId ? { userId: wallet.ownerUserId } : {}),
    direction: input.direction,
    amountMinor: input.amountMinor,
    kind: input.kind,
    balanceAfterMinor: balanceMinor,
    ...(reference ? { referenceType: reference.type, referenceId: reference.id } : {}),
  });
  return { entry, created: true, balanceMinor };
}

/**
 * Append a ledger entry inside a CALLER-provided transaction (M29 T29.17c). The
 * wallet is locked for the rest of that transaction, so a wallet move made by an
 * order effect commits or rolls back atomically WITH the order-state change —
 * there is never a window where the wallet was debited but the order did not
 * move. Same idempotency + funds + drift guarantees as the standalone version.
 */
export async function appendEntryInTx(
  tx: Prisma.TransactionClient,
  input: AppendEntryInput,
): Promise<AppendResult> {
  await lockWallet(tx, input.walletId);
  return appendEntryLocked(tx, input);
}

/** Append a ledger entry in its own serialized, wallet-locked transaction. */
export function appendEntry(input: AppendEntryInput): Promise<AppendResult> {
  return prisma.$transaction((tx) => appendEntryInTx(tx, input));
}

export interface PlaceHoldInput {
  walletId: string;
  amountMinor: number;
  reason?: string | null;
  orderId?: string | null;
  /** The caller's own record the hold is for, and the kind its capture is written with. */
  referenceType?: string | null;
  referenceId?: string | null;
  kind?: string | null;
  /** When the sweep gives it back if nobody resolved it; never, when absent. */
  expiresAt?: Date | null;
  idempotencyKey?: string | null;
}

export interface PlaceHoldResult {
  hold: WalletHold;
  created: boolean;
}

/**
 * Block funds without spending them. Refused when the available balance cannot
 * cover the amount — the same funds check a debit runs, so a hold can never let
 * a later spend overdraw. Idempotent by key.
 */
export async function placeHoldInTx(
  tx: Prisma.TransactionClient,
  input: PlaceHoldInput,
): Promise<PlaceHoldResult> {
  await lockWallet(tx, input.walletId);
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new ConflictError({ messageKey: "wallet.invalid_amount" });
  }
  // No balance covers it, so the funds check would refuse it too; this says
  // why, and says it for a caller that sent a number by mistake (M81 T81.10).
  assertWalletAmountFits(input.amountMinor);
  // A hold names the kind its capture is written with, so a kind nobody
  // declared is refused here and not when the work it paid for has been done.
  if (input.kind) assertKind(input.kind, "DEBIT");
  if (input.idempotencyKey) {
    const existing = await tx.walletHold.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      if (existing.walletId !== input.walletId || existing.amountMinor !== input.amountMinor) {
        throw new ConflictError({ messageKey: "wallet.idempotency_mismatch" });
      }
      return { hold: existing, created: false };
    }
  }
  const wallet = await tx.wallet.findUnique({ where: { id: input.walletId } });
  if (!wallet) throw new NotFoundError({ messageKey: "wallet.not_found" });
  const settled = await settledUnderLock(tx, wallet);
  const held = await activeHoldSum(tx, input.walletId);
  if (settled - held < input.amountMinor) {
    throw new ConflictError({ messageKey: "wallet.insufficient_funds" });
  }
  const reference = referenceOf(input);
  const hold = await tx.walletHold.create({
    data: {
      walletId: input.walletId,
      amountMinor: input.amountMinor,
      reason: input.reason ?? null,
      orderId: input.orderId ?? (reference?.type === ORDER_REFERENCE ? reference.id : null),
      referenceType: reference?.type ?? null,
      referenceId: reference?.id ?? null,
      kindKey: input.kind ?? null,
      expiresAt: input.expiresAt ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
    },
  });
  return { hold, created: true };
}

/** Place a hold in its own wallet-locked transaction. */
export function placeHold(input: PlaceHoldInput): Promise<PlaceHoldResult> {
  return prisma.$transaction((tx) => placeHoldInTx(tx, input));
}

/** Free an ACTIVE hold inside a caller-provided transaction (idempotent). */
export async function releaseHoldInTx(
  tx: Prisma.TransactionClient,
  holdId: string,
  /** Leave a hold whose expiry was taken off: its owner resolves it. */
  options: { unlessKept?: boolean } = {},
): Promise<WalletHold> {
  const hold = await tx.walletHold.findUnique({ where: { id: holdId } });
  if (!hold) throw new NotFoundError({ messageKey: "wallet.hold_not_found" });
  await lockWallet(tx, hold.walletId);
  // 🔴 The status is claimed, not compared (#1077). It was read ABOVE the lock,
  // so the second caller woke holding a value that stopped being true while it
  // waited — and then wrote anyway, re-stamping `resolvedAt` to its own time and
  // returning the stale row as though it had released the hold.
  await tx.walletHold.updateMany({
    where: {
      id: holdId,
      status: "ACTIVE",
      ...(options.unlessKept ? { expiresAt: { not: null } } : {}),
    },
    data: { status: "RELEASED", resolvedAt: new Date() },
  });
  // Idiom D's read-back, and it is also the honest answer: the row as it stands,
  // whether this call moved it or found it already moved.
  return tx.walletHold.findUniqueOrThrow({ where: { id: holdId } });
}

/** Free an ACTIVE hold; already-resolved holds are a no-op (idempotent). */
export function releaseHold(holdId: string): Promise<WalletHold> {
  return prisma.$transaction((tx) => releaseHoldInTx(tx, holdId));
}

/**
 * Take the expiry off an ACTIVE hold: from here its owner resolves it, and the
 * sweep leaves it alone (#1378). False when the hold is no longer active, which
 * is the sweep or a release having reached it first.
 *
 * Claimed under the wallet's lock, as the sweep's release is, so exactly one
 * of the two has the hold.
 */
export async function keepHoldInTx(tx: Prisma.TransactionClient, holdId: string): Promise<boolean> {
  const hold = await tx.walletHold.findUnique({ where: { id: holdId } });
  if (!hold) return false;
  await lockWallet(tx, hold.walletId);
  const claimed = await tx.walletHold.updateMany({
    where: { id: holdId, status: "ACTIVE" },
    data: { expiresAt: null },
  });
  return claimed.count === 1;
}

/** The holds whose time is up and that nobody has resolved, oldest first. */
export function listExpiredHolds(now: Date, take: number): Promise<WalletHold[]> {
  return prisma.walletHold.findMany({
    where: { status: "ACTIVE", expiresAt: { lte: now } },
    orderBy: { expiresAt: "asc" },
    take,
  });
}

/**
 * Give back a hold whose time is up, in its own transaction, and say so
 * (`wallet.hold.expired`). False when it was not this call that released it:
 * a capture or a release that arrived first has the hold, and the sweep
 * leaves it as it found it.
 */
export function expireHold(holdId: string, now: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const hold = await tx.walletHold.findUnique({ where: { id: holdId } });
    if (!hold) return false;
    await lockWallet(tx, hold.walletId);
    // The claim, as in a release: the status read above the lock decides nothing.
    const claimed = await tx.walletHold.updateMany({
      where: { id: holdId, status: "ACTIVE", expiresAt: { lte: now } },
      data: { status: "RELEASED", resolvedAt: now },
    });
    if (claimed.count === 0) return false;
    await emit(tx, WALLET_HOLD_EXPIRED, {
      holdId: hold.id,
      walletId: hold.walletId,
      amountMinor: hold.amountMinor,
      ...(hold.referenceType && hold.referenceId
        ? { referenceType: hold.referenceType, referenceId: hold.referenceId }
        : {}),
    });
    return true;
  });
}

/** A wallet whose stored balance its ledger does not account for. */
export interface WalletMismatch {
  walletId: string;
  /** The counter on the wallet row. */
  balanceMinor: number;
  /** Σ credits − Σ debits of its ledger. */
  ledgerMinor: number;
  /** The balance its last entry says it left; null when the wallet names none. */
  lastEntryMinor: number | null;
}

/**
 * Every wallet whose counter is not the sum of its ledger, or is not what its
 * last entry left (M80 T80.3). One statement, so the counter and the entries
 * it is compared with are of one snapshot: a write that lands meanwhile is
 * wholly in it or wholly out.
 */
export async function findWalletMismatches(take: number): Promise<WalletMismatch[]> {
  const rows = await prisma.$queryRaw<
    { id: string; balance_minor: number; ledger_minor: bigint; last_entry_minor: number | null }[]
  >`
    SELECT w."id", w."balance_minor",
           COALESCE(s."sum", 0) AS ledger_minor,
           last."balance_after_minor" AS last_entry_minor
      FROM "wallets" w
      LEFT JOIN (
            SELECT "wallet_id",
                   SUM(CASE WHEN "direction" = 'CREDIT' THEN "amount_minor" ELSE -"amount_minor" END) AS "sum"
              FROM "wallet_ledger_entries"
             GROUP BY "wallet_id"
           ) s ON s."wallet_id" = w."id"
      LEFT JOIN "wallet_ledger_entries" last ON last."id" = w."last_entry_id"
     WHERE w."balance_minor" <> COALESCE(s."sum", 0)
        OR (last."balance_after_minor" IS NOT NULL AND last."balance_after_minor" <> w."balance_minor")
     ORDER BY w."id"
     LIMIT ${take}
  `;
  return rows.map((row) => ({
    walletId: row.id,
    balanceMinor: row.balance_minor,
    ledgerMinor: Number(row.ledger_minor),
    lastEntryMinor: row.last_entry_minor,
  }));
}

export interface SettleHoldDetail {
  /** The kind the debit is written with; the hold's own where this names none. */
  kind?: string | null;
  reason?: string | null;
  orderId?: string | null;
  /**
   * The record the debit is about, where it is not the one the hold was placed
   * for: a hold is placed for a basket, and what it pays is the order.
   */
  referenceType?: string | null;
  referenceId?: string | null;
  /**
   * Take less than was held (M80 T80.3): the rest goes back to the available
   * balance with the hold. Never more: a capture cannot spend what was not set
   * aside for it.
   */
  amountMinor?: number | null;
}

/**
 * Turn an ACTIVE hold into a real spend: mark it SETTLED and append the matching
 * DEBIT in the same transaction. Already-settled holds return their existing
 * entry (idempotent) — the money leaves exactly once.
 */
export async function settleHoldInTx(
  tx: Prisma.TransactionClient,
  holdId: string,
  detail: SettleHoldDetail = {},
): Promise<{ hold: WalletHold; entry: WalletLedgerEntry | null }> {
  const hold = await tx.walletHold.findUnique({ where: { id: holdId } });
  if (!hold) throw new NotFoundError({ messageKey: "wallet.hold_not_found" });
  await lockWallet(tx, hold.walletId);

  // The hold is SETTLED first so the debit's funds check sees it freed — the
  // money it reserved is exactly the money now leaving.
  //
  // 🔴 And settling it is the CLAIM (#1077). `hold` was read above the lock, so
  // every branch below used to be decided from a value the wait had made stale.
  //
  // The money was safe anyway, and that is the part worth reading: the second
  // DEBIT is stopped by `appendEntryLocked`'s `hold-settle:<id>` idempotency
  // key, twenty lines down — NOT by the status check that looks like the guard.
  // Remove that key for an unrelated reason and the hold is debited twice. What
  // the status check actually failed to protect was the record: `resolvedAt` was
  // re-stamped to the later call's time, and the second caller was told it had
  // settled a hold it did not settle.
  const kind = detail.kind ?? hold.kindKey;
  if (!kind) throw new BadRequestError({ messageKey: "wallet.unknown_kind", params: { kind: "" } });
  const amountMinor = detail.amountMinor ?? hold.amountMinor;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > hold.amountMinor) {
    throw new ConflictError({ messageKey: "wallet.invalid_amount" });
  }
  // Refused before the claim: a kind nobody declared must leave the hold as it
  // found it. (In a caller's transaction a throw after the claim rolls back
  // with it; the order says so without relying on that.)
  assertKind(kind, "DEBIT");

  const claimed = await tx.walletHold.updateMany({
    where: { id: holdId, status: "ACTIVE" },
    data: { status: "SETTLED", resolvedAt: new Date() },
  });
  if (claimed.count === 0) {
    // Idiom D: what the claim could not say is why it matched nothing.
    const current = await tx.walletHold.findUniqueOrThrow({ where: { id: holdId } });
    if (current.status !== "SETTLED") {
      throw new ConflictError({ messageKey: "wallet.hold_not_active" });
    }
    const entry = current.settledEntryId
      ? await tx.walletLedgerEntry.findUnique({ where: { id: current.settledEntryId } })
      : null;
    return { hold: current, entry };
  }
  const settledHold = await tx.walletHold.findUniqueOrThrow({ where: { id: holdId } });
  const { entry } = await appendEntryLocked(tx, {
    walletId: hold.walletId,
    direction: "DEBIT",
    amountMinor,
    kind,
    reason: detail.reason ?? hold.reason,
    orderId: detail.orderId ?? hold.orderId,
    referenceType: detail.referenceType ?? hold.referenceType,
    referenceId: detail.referenceType ? (detail.referenceId ?? null) : hold.referenceId,
    idempotencyKey: `hold-settle:${hold.id}`,
  });
  await tx.walletHold.update({ where: { id: holdId }, data: { settledEntryId: entry.id } });
  return { hold: settledHold, entry };
}

export async function settleHold(
  holdId: string,
  detail: SettleHoldDetail = {},
): Promise<{ hold: WalletHold; entry: WalletLedgerEntry | null }> {
  return prisma.$transaction((tx) => settleHoldInTx(tx, holdId, detail));
}

export interface TransferInput {
  fromWalletId: string;
  toWalletId: string;
  amountMinor: number;
  reason?: string | null;
  adminId?: string | null;
  idempotencyKey?: string | null;
  /**
   * Refuse, under the wallets' locks, when either wallet is not ACTIVE (F-166).
   * A customer's own move sets it: the status the service read before the lock
   * is not the status the lock protects, and a freeze that landed in between
   * would otherwise be passed.
   */
  requireActive?: boolean;
}

export interface TransferResult {
  transferId: string;
  debit: WalletLedgerEntry;
  credit: WalletLedgerEntry;
  created: boolean;
}

/**
 * Move funds between two wallets in one transaction: a DEBIT on the source and a
 * CREDIT on the destination of the SAME magnitude, sharing a `transferId`. The
 * pair is atomic and conserves money exactly — the system's total never changes.
 * Both wallets are locked in id order so two opposing transfers cannot deadlock.
 */
export function transfer(input: TransferInput): Promise<TransferResult> {
  if (input.fromWalletId === input.toWalletId) {
    throw new ConflictError({ messageKey: "wallet.transfer_same_wallet" });
  }
  // Lock both wallets in a stable order so two opposing transfers cannot deadlock.
  const lockOrder = [input.fromWalletId, input.toWalletId].sort();
  const transferId = input.idempotencyKey ?? `transfer:${globalThis.crypto.randomUUID()}`;
  return prisma.$transaction(async (tx) => {
    for (const walletId of lockOrder) await lockWallet(tx, walletId);

    // Idempotent: a repeat of the same transfer returns the original pair.
    const existingDebit = await tx.walletLedgerEntry.findUnique({
      where: { idempotencyKey: `${transferId}:out` },
    });
    if (existingDebit) {
      const existingCredit = await tx.walletLedgerEntry.findFirst({
        where: { idempotencyKey: `${transferId}:in` },
      });
      return { transferId, debit: existingDebit, credit: existingCredit!, created: false };
    }

    const [from, to] = await Promise.all([
      tx.wallet.findUnique({ where: { id: input.fromWalletId } }),
      tx.wallet.findUnique({ where: { id: input.toWalletId } }),
    ]);
    if (!from || !to) throw new NotFoundError({ messageKey: "wallet.not_found" });
    if (input.requireActive && (from.status !== "ACTIVE" || to.status !== "ACTIVE")) {
      throw new ValidationError({ walletId: "wallet.frozen" }, { messageKey: "wallet.frozen" });
    }
    if (from.currencyCode !== to.currencyCode) {
      throw new ConflictError({ messageKey: "wallet.currency_mismatch" });
    }

    const { entry: debit } = await appendEntryLocked(tx, {
      walletId: input.fromWalletId,
      direction: "DEBIT",
      amountMinor: input.amountMinor,
      kind: "TRANSFER",
      reason: input.reason ?? null,
      transferId,
      counterpartyWalletId: input.toWalletId,
      adminId: input.adminId ?? null,
      idempotencyKey: `${transferId}:out`,
    });
    const { entry: credit } = await appendEntryLocked(tx, {
      walletId: input.toWalletId,
      direction: "CREDIT",
      amountMinor: input.amountMinor,
      kind: "TRANSFER",
      reason: input.reason ?? null,
      transferId,
      counterpartyWalletId: input.fromWalletId,
      adminId: input.adminId ?? null,
      idempotencyKey: `${transferId}:in`,
    });
    return { transferId, debit, credit, created: true };
  });
}

export interface MergeBalanceInput {
  /** A wallet of the absorbed account. */
  fromWalletId: string;
  /** The surviving account's wallet of the same currency. */
  toWalletId: string;
  /** The merge's own key for this wallet: both entries are written under it. */
  mergeKey: string;
}

export interface MergeBalanceResult {
  /** What moved: the absorbed wallet's whole settled balance, or 0. */
  amountMinor: number;
  /** Why nothing may move, where something stands in the way. Nothing was written. */
  blocked?: "wallet_hold" | "wallet_frozen";
}

/**
 * Move a wallet's whole balance to another of the same currency because their
 * two accounts became one (M81 T81.12): a DEBIT of kind `ACCOUNT_MERGE_OUT`
 * and a CREDIT of kind `ACCOUNT_MERGE_IN` of the same magnitude, under one
 * key, in the caller's transaction. Value is conserved exactly, and the
 * ledger of neither wallet is rewritten: the absorbed account's history stays
 * its own and ends at zero.
 *
 * Both wallets are locked, in id order, before anything is read, so the two
 * things that block a merge are decided against a wallet nobody is writing:
 *
 * - an ACTIVE hold is a promise of part of this balance to somebody (an order
 *   being paid, a module's metered call). Moving the balance from under it
 *   would let the capture fail or the release credit nobody;
 * - a FROZEN wallet is one an operator, or a refund the store reported, has
 *   stopped. A merge must not be the way money leaves a wallet that was
 *   frozen so that it could not.
 *
 * A repeat under the same key writes nothing, as every entry with a key does.
 */
export async function moveBalanceForMergeInTx(
  tx: Prisma.TransactionClient,
  input: MergeBalanceInput,
): Promise<MergeBalanceResult> {
  if (input.fromWalletId === input.toWalletId) {
    throw new ConflictError({ messageKey: "wallet.transfer_same_wallet" });
  }
  for (const walletId of [input.fromWalletId, input.toWalletId].sort()) {
    await lockWallet(tx, walletId);
  }
  const [from, to] = await Promise.all([
    tx.wallet.findUnique({ where: { id: input.fromWalletId } }),
    tx.wallet.findUnique({ where: { id: input.toWalletId } }),
  ]);
  if (!from || !to) throw new NotFoundError({ messageKey: "wallet.not_found" });
  if (from.currencyCode !== to.currencyCode) {
    throw new ConflictError({ messageKey: "wallet.currency_mismatch" });
  }
  if (from.status === "FROZEN") return { amountMinor: 0, blocked: "wallet_frozen" };
  // Counted, not summed: every ACTIVE hold is one somebody will resolve
  // against this wallet, whatever it is for.
  if ((await tx.walletHold.count({ where: { walletId: from.id, status: "ACTIVE" } })) > 0) {
    return { amountMinor: 0, blocked: "wallet_hold" };
  }

  const amountMinor = await settledUnderLock(tx, from);
  if (amountMinor <= 0) return { amountMinor: 0 };
  const shared = {
    amountMinor,
    transferId: input.mergeKey,
    reason: WALLET_ENTRY_REASON.accountMerge,
  };
  await appendEntryLocked(tx, {
    ...shared,
    walletId: from.id,
    direction: "DEBIT",
    kind: "ACCOUNT_MERGE_OUT",
    counterpartyWalletId: to.id,
    idempotencyKey: `${input.mergeKey}:out`,
  });
  await appendEntryLocked(tx, {
    ...shared,
    walletId: to.id,
    direction: "CREDIT",
    kind: "ACCOUNT_MERGE_IN",
    counterpartyWalletId: from.id,
    idempotencyKey: `${input.mergeKey}:in`,
  });
  return { amountMinor };
}

export interface ConvertInput {
  fromWalletId: string;
  toWalletId: string;
  /** Debited from the source: the principal being converted PLUS any fee. */
  debitMinor: number;
  /** Credited to the destination: the converted principal, in dest currency. */
  creditMinor: number;
  /** The fee portion of the debit, in the source currency's minor units. */
  feeMinor: number;
  /** The applied rate (dest major per 1 source major), snapshotted on both legs. */
  exchangeRate: string;
  reason?: string | null;
  adminId?: string | null;
  idempotencyKey?: string | null;
  /** As on {@link TransferInput}: both wallets must be ACTIVE, checked under the locks (F-166). */
  requireActive?: boolean;
}

/**
 * Convert funds between two wallets of DIFFERENT currencies (M29 T29.17e): DEBIT
 * the source by principal + fee, CREDIT the destination the converted principal,
 * both legs stamped with the rate that produced them. Unlike a same-currency
 * `transfer`, the legs do NOT sum to zero (different currencies, plus the fee is
 * revenue) — but each wallet's own ledger stays exact, and the source's funds
 * check still forbids an overdraw. Amounts are computed by the money layer above;
 * this only writes them atomically and idempotently.
 */
export function convertBetweenWallets(input: ConvertInput): Promise<TransferResult> {
  if (input.fromWalletId === input.toWalletId) {
    throw new ConflictError({ messageKey: "wallet.transfer_same_wallet" });
  }
  const lockOrder = [input.fromWalletId, input.toWalletId].sort();
  const transferId = input.idempotencyKey ?? `convert:${globalThis.crypto.randomUUID()}`;
  return prisma.$transaction(async (tx) => {
    for (const walletId of lockOrder) await lockWallet(tx, walletId);

    const existingDebit = await tx.walletLedgerEntry.findUnique({
      where: { idempotencyKey: `${transferId}:out` },
    });
    if (existingDebit) {
      const existingCredit = await tx.walletLedgerEntry.findFirst({
        where: { idempotencyKey: `${transferId}:in` },
      });
      return { transferId, debit: existingDebit, credit: existingCredit!, created: false };
    }

    const [from, to] = await Promise.all([
      tx.wallet.findUnique({ where: { id: input.fromWalletId } }),
      tx.wallet.findUnique({ where: { id: input.toWalletId } }),
    ]);
    if (!from || !to) throw new NotFoundError({ messageKey: "wallet.not_found" });
    if (input.requireActive && (from.status !== "ACTIVE" || to.status !== "ACTIVE")) {
      throw new ValidationError({ walletId: "wallet.frozen" }, { messageKey: "wallet.frozen" });
    }
    if (from.currencyCode === to.currencyCode) {
      // Same currency is a plain transfer; a conversion must cross currencies.
      throw new ConflictError({ messageKey: "wallet.currency_mismatch" });
    }

    const { entry: debit } = await appendEntryLocked(tx, {
      walletId: input.fromWalletId,
      direction: "DEBIT",
      amountMinor: input.debitMinor,
      kind: "TRANSFER",
      reason: input.reason ?? null,
      transferId,
      counterpartyWalletId: input.toWalletId,
      adminId: input.adminId ?? null,
      exchangeRate: input.exchangeRate,
      feeMinor: input.feeMinor,
      idempotencyKey: `${transferId}:out`,
    });
    const { entry: credit } = await appendEntryLocked(tx, {
      walletId: input.toWalletId,
      direction: "CREDIT",
      amountMinor: input.creditMinor,
      kind: "TRANSFER",
      reason: input.reason ?? null,
      transferId,
      counterpartyWalletId: input.fromWalletId,
      adminId: input.adminId ?? null,
      exchangeRate: input.exchangeRate,
      idempotencyKey: `${transferId}:in`,
    });
    return { transferId, debit, credit, created: true };
  });
}

// --- wallet lifecycle ------------------------------------------------------

export interface CreateWalletInput {
  ownerUserId: string;
  currencyCode: string;
  code: string;
  title: string;
  purpose?: string | null;
  /** The owner's default in this currency, where they have none yet. */
  isDefault?: boolean;
  /**
   * With `isDefault`: takes the place of the default they have. For a person's
   * choice; an automatic wallet never takes the default from a chosen one.
   */
  replacesDefault?: boolean;
}

/**
 * Create a wallet, or return the existing one with the same (owner, code) — the
 * unique index makes this idempotent, which is what lets auto-provisioning run
 * from a registration hook AND a backfill without ever making a duplicate.
 */
export async function ensureWallet(input: CreateWalletInput): Promise<Wallet> {
  return (await ensureWalletReporting(input)).wallet;
}

/**
 * {@link ensureWallet}, saying whether THIS call made the row (F-534): a caller
 * that audits or answers "created" must not do so for one that was already
 * there, or that a concurrent call made first.
 */
export async function ensureWalletReporting(
  input: CreateWalletInput,
): Promise<{ wallet: Wallet; created: boolean }> {
  const existing = await prisma.wallet.findUnique({
    where: { ownerUserId_code: { ownerUserId: input.ownerUserId, code: input.code } },
  });
  if (existing) return { wallet: existing, created: false };
  try {
    const wallet = await prisma.$transaction(async (tx) => {
      // One default per owner and currency (#348): checkout, refunds and
      // cashback take the first they find, so a second one was never used.
      const defaults = {
        ownerUserId: input.ownerUserId,
        currencyCode: input.currencyCode,
        isDefault: true,
      };
      let isDefault = input.isDefault ?? false;
      if (isDefault) {
        // Two made at once wait here, and the second sees the first.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wallet-default:${input.ownerUserId}:${input.currencyCode}`}))`;
        if (input.replacesDefault) {
          await tx.wallet.updateMany({ where: defaults, data: { isDefault: false } });
        } else {
          isDefault = (await tx.wallet.count({ where: defaults })) === 0;
        }
      }
      return tx.wallet.create({
        data: {
          ownerType: "USER",
          ownerUserId: input.ownerUserId,
          currencyCode: input.currencyCode,
          code: input.code,
          title: input.title,
          purpose: input.purpose ?? null,
          isDefault,
        },
      });
    });
    return { wallet, created: true };
  } catch (error) {
    // A concurrent create raced us to the unique key — return the winner.
    if (isUniqueViolation(error)) {
      const row = await prisma.wallet.findUnique({
        where: { ownerUserId_code: { ownerUserId: input.ownerUserId, code: input.code } },
      });
      if (row) return { wallet: row, created: false };
    }
    throw error;
  }
}

/** The entry a key wrote, in the caller's transaction or outside one. */
export function findEntryByIdempotencyKey(
  idempotencyKey: string,
  db: Prisma.TransactionClient = prisma,
): Promise<WalletLedgerEntry | null> {
  return db.walletLedgerEntry.findUnique({ where: { idempotencyKey } });
}

/** The credits written about one record under one kind, but for one key. */
export async function sumCreditsForReference(
  where: { referenceType: string; referenceId: string; kind: string; exceptKey?: string },
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  const { exceptKey, kind, ...record } = where;
  const legacy = legacyKind(kind);
  const { _sum } = await db.walletLedgerEntry.aggregate({
    where: {
      ...record,
      direction: "CREDIT",
      OR: [{ kindKey: kind }, ...(legacy ? [{ kind: legacy }] : [])],
      ...(exceptKey ? { idempotencyKey: { not: exceptKey } } : {}),
    },
    _sum: { amountMinor: true },
  });
  return _sum?.amountMinor ?? 0;
}

/**
 * Each credit given about any of `referenceIds` under one kind, oldest first,
 * in one query: how much, in the wallet's currency, and when. Nothing else of
 * the entry (no operator, no reason, no key).
 */
export async function listCreditsForReferences(where: {
  referenceType: string;
  referenceIds: readonly string[];
  kind: string;
}): Promise<{ referenceId: string; amountMinor: number; currencyCode: string; at: Date }[]> {
  if (where.referenceIds.length === 0) return [];
  const legacy = legacyKind(where.kind);
  const rows = await prisma.walletLedgerEntry.findMany({
    where: {
      referenceType: where.referenceType,
      referenceId: { in: [...where.referenceIds] },
      direction: "CREDIT",
      OR: [{ kindKey: where.kind }, ...(legacy ? [{ kind: legacy }] : [])],
    },
    select: {
      referenceId: true,
      amountMinor: true,
      createdAt: true,
      wallet: { select: { currencyCode: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => ({
    referenceId: row.referenceId ?? "",
    amountMinor: row.amountMinor,
    currencyCode: row.wallet.currencyCode,
    at: row.createdAt,
  }));
}

/** The hold a key placed, in the caller's transaction or outside one. */
export function findHoldByIdempotencyKey(
  idempotencyKey: string,
  db: Prisma.TransactionClient = prisma,
): Promise<WalletHold | null> {
  return db.walletHold.findUnique({ where: { idempotencyKey } });
}

/** The ledger entry written under an idempotency key, if any. */
export function findLedgerEntryByKey(idempotencyKey: string): Promise<WalletLedgerEntry | null> {
  return prisma.walletLedgerEntry.findUnique({ where: { idempotencyKey } });
}

export function findWalletById(walletId: string): Promise<Wallet | null> {
  return prisma.wallet.findUnique({ where: { id: walletId } });
}

/** Freeze or reactivate a wallet (M29 T29.17f). A frozen wallet takes no spend. */
/** Who froze a wallet, and why: an operator, or the refund of a top-up. */
export interface WalletFreeze {
  reason?: string | null;
  byId?: string | null;
  depositId?: string | null;
}

export function setWalletStatus(
  walletId: string,
  status: "ACTIVE" | "FROZEN",
  freeze: WalletFreeze = {},
): Promise<Wallet> {
  // Under the wallet's lock, as every move of its money is (F-166): a freeze waits
  // for the move in flight and every move after it sees the freeze.
  return prisma.$transaction(async (tx) => {
    await lockWallet(tx, walletId);
    if (status === "ACTIVE") {
      return tx.wallet.update({
        where: { id: walletId },
        data: {
          status,
          frozenAt: null,
          frozenReason: null,
          frozenById: null,
          frozenDepositId: null,
        },
      });
    }
    // Frozen already: who froze it first stands, and what is new is added to it.
    // A refund does not hide an operator's freeze, nor an operator the refund.
    const now = await tx.wallet.findUniqueOrThrow({ where: { id: walletId } });
    const known = now.status === "FROZEN" ? now : null;
    return tx.wallet.update({
      where: { id: walletId },
      data: {
        status,
        // One frozen before this was kept is known from now on, so its reason shows.
        frozenAt: known?.frozenAt ?? new Date(),
        frozenReason: freeze.reason ?? known?.frozenReason ?? null,
        frozenById: known?.frozenById ?? freeze.byId ?? null,
        frozenDepositId: known?.frozenDepositId ?? freeze.depositId ?? null,
      },
    });
  });
}

/**
 * Set a wallet's counter to the sum of its ledger (#348), under its lock. The
 * ledger is append-only and is what the balance means; the counter is derived.
 * The pointer to the last entry is dropped where that entry's own word is
 * another number, so the next write sums, as for a wallet that names none.
 * Null where it already adds up.
 */
export function rewriteWalletBalance(
  walletId: string,
): Promise<{ fromMinor: number; toMinor: number } | null> {
  return prisma.$transaction(async (tx) => {
    await lockWallet(tx, walletId);
    const wallet = await tx.wallet.findUniqueOrThrow({ where: { id: walletId } });
    const settled = await ledgerSettledSum(tx, walletId);
    const last = wallet.lastEntryId
      ? await tx.walletLedgerEntry.findUnique({
          where: { id: wallet.lastEntryId },
          select: { balanceAfterMinor: true },
        })
      : null;
    const pointerAgrees = last?.balanceAfterMinor == null || last.balanceAfterMinor === settled;
    if (wallet.balanceMinor === settled && pointerAgrees) return null;
    await tx.wallet.update({
      where: { id: walletId },
      data: { balanceMinor: settled, ...(pointerAgrees ? {} : { lastEntryId: null }) },
    });
    return { fromMinor: wallet.balanceMinor, toMinor: settled };
  });
}

export function listWalletsForUser(userId: string): Promise<Wallet[]> {
  return prisma.wallet.findMany({
    where: { ownerUserId: userId },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
}

/**
 * The paginated read behind the two wallet LIST endpoints (#531). The
 * unpaginated sibling stays for checkout wallet resolution and provisioning,
 * which must consider every wallet the user owns to pick one.
 */
export async function listWalletsPage(
  /** Whose wallets; left out, everybody's (#222). */
  userId: string | undefined,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.WalletWhereInput;
    orderBy?: Prisma.WalletOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), ...(userId !== undefined ? { ownerUserId: userId } : {}) };
  const [rows, total] = await prisma.$transaction([
    prisma.wallet.findMany({
      where,
      orderBy: orderBy ?? [{ isDefault: "desc" }, { createdAt: "asc" }],
      skip,
      take,
    }),
    prisma.wallet.count({ where }),
  ]);
  return { rows, total };
}

export interface WalletEntryPageOptions {
  skip?: number;
  take?: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.WalletLedgerEntryWhereInput;
  orderBy?: Prisma.WalletLedgerEntryOrderByWithRelationInput[];
}

/**
 * One page of a wallet's ledger, **and the total of the set it was drawn
 * from** (#855).
 *
 * \u{1F534} One function rather than a `list` and a `count`, and the reason is the
 * defect this replaces. `countWalletEntries(walletId)` took no filter
 * parameter at all \u2014 so it was not a call-site slip, the signature could not
 * express the right answer \u2014 and both readers passed the contract's `where` to
 * the rows and only the id to the count. A filtered page reported the
 * unfiltered total: `?createdFrom=2030-01-01` answered **0 entries, total 3**,
 * and every pager built on it offered pages that were all empty.
 *
 * The `where` is built ONCE here and spent twice. A parameter would have been
 * the smaller diff and would have left the next caller free to forget it; a
 * pair that cannot be separated cannot disagree.
 *
 * Both doors go through this: the customer's own history and the operator's
 * view of it were wrong in the same way, from the same pair.
 */
export async function listWalletEntriesPage(
  walletId: string,
  opts: WalletEntryPageOptions = {},
): Promise<{ entries: WalletLedgerEntry[]; total: number }> {
  const where: Prisma.WalletLedgerEntryWhereInput = { ...(opts.filter ?? {}), walletId };
  const [entries, total] = await Promise.all([
    prisma.walletLedgerEntry.findMany({
      where,
      orderBy: opts.orderBy ?? { createdAt: "desc" },
      skip: opts.skip ?? 0,
      take: opts.take ?? 50,
    }),
    prisma.walletLedgerEntry.count({ where }),
  ]);
  return { entries, total };
}

/** What a statement is narrowed by: a kind, and the instants it lies between. */
export interface WalletStatementFilter {
  /** A registered kind in its stored form (`ORDER_PAYMENT`). */
  kind?: string | undefined;
  /** Entries written at or after this instant. */
  from?: Date | undefined;
  /** Entries written before this instant. */
  to?: Date | undefined;
}

function statementWhere(
  walletId: string,
  filter: WalletStatementFilter,
): Prisma.WalletLedgerEntryWhereInput {
  const legacy = filter.kind === undefined ? null : legacyKind(filter.kind);
  return {
    walletId,
    ...(filter.kind === undefined
      ? {}
      : {
          // An entry the release before this one wrote has the enum and no key.
          OR: [{ kindKey: filter.kind }, ...(legacy ? [{ kindKey: null, kind: legacy }] : [])],
        }),
    ...(filter.from || filter.to
      ? {
          createdAt: {
            ...(filter.from ? { gte: filter.from } : {}),
            ...(filter.to ? { lt: filter.to } : {}),
          },
        }
      : {}),
  };
}

/**
 * A wallet's statement, newest first, read after a position rather than by
 * page number (M80 T80.4).
 *
 * In the order of `code`, not of `createdAt`. An entry's time is when its
 * transaction began, and a transaction that began early and wrote late puts an
 * entry in the past of a reader who has already paged beyond it. Its code is
 * drawn while the wallet's lock is held, so within one wallet the codes are in
 * the order the entries were written: a new entry is always the newest, and a
 * reader paging towards older ones can never have passed where it lands.
 */
export function listWalletEntriesAfter(
  walletId: string,
  options: {
    filter?: WalletStatementFilter;
    /** Prisma `where` for the position to read after (`cursorWhere`). */
    after?: Prisma.WalletLedgerEntryWhereInput;
    take: number;
  },
): Promise<WalletLedgerEntry[]> {
  return prisma.walletLedgerEntry.findMany({
    where: { AND: [statementWhere(walletId, options.filter ?? {}), options.after ?? {}] },
    orderBy: [{ code: "desc" }, { id: "desc" }],
    take: options.take,
  });
}

/** One entry of a wallet, or nothing: never an entry of another wallet. */
export function findWalletEntry(
  walletId: string,
  entryId: string,
): Promise<WalletLedgerEntry | null> {
  return prisma.walletLedgerEntry.findFirst({ where: { id: entryId, walletId } });
}

export interface WalletKindTotal {
  kind: string;
  direction: WalletDirection;
  count: number;
  totalMinor: number;
}

export interface WalletStatementTotals {
  /** The settled balance before the first entry of the range. */
  openingMinor: number;
  /** The settled balance after its last. */
  closingMinor: number;
  kinds: WalletKindTotal[];
}

/**
 * What a range of a wallet's ledger adds up to, by kind and direction, and the
 * balance on either side of it (M80 T80.4). Summed by the database: a client
 * that added up the pages it had read would be right only until the next
 * entry was written between two of them.
 */
export async function summariseWalletEntries(
  walletId: string,
  range: { from?: Date | undefined; to?: Date | undefined },
): Promise<WalletStatementTotals> {
  const from = range.from ?? null;
  const to = range.to ?? null;
  const [kinds, edges] = await Promise.all([
    prisma.$queryRaw<{ kind: string; direction: WalletDirection; count: bigint; total: bigint }[]>`
      SELECT COALESCE("kind_key", "kind"::text) AS kind, "direction",
             COUNT(*) AS count, SUM("amount_minor") AS total
        FROM "wallet_ledger_entries"
       WHERE "wallet_id" = ${walletId}
         AND (${from}::timestamp IS NULL OR "created_at" >= ${from}::timestamp)
         AND (${to}::timestamp IS NULL OR "created_at" < ${to}::timestamp)
       GROUP BY 1, 2
       ORDER BY 1, 2`,
    prisma.$queryRaw<{ opening: bigint | null; closing: bigint | null }[]>`
      SELECT SUM(CASE WHEN "direction" = 'CREDIT' THEN "amount_minor" ELSE -"amount_minor" END)
               FILTER (WHERE ${from}::timestamp IS NOT NULL AND "created_at" < ${from}::timestamp)
               AS opening,
             SUM(CASE WHEN "direction" = 'CREDIT' THEN "amount_minor" ELSE -"amount_minor" END)
               FILTER (WHERE ${to}::timestamp IS NULL OR "created_at" < ${to}::timestamp)
               AS closing
        FROM "wallet_ledger_entries"
       WHERE "wallet_id" = ${walletId}`,
  ]);
  return {
    openingMinor: Number(edges[0]?.opening ?? 0),
    closingMinor: Number(edges[0]?.closing ?? 0),
    kinds: kinds.map((row) => ({
      kind: row.kind,
      direction: row.direction,
      count: Number(row.count),
      totalMinor: Number(row.total),
    })),
  };
}

/** What a person's wallets hold, one balance per currency, by code. */
export async function balancesOfOwner(
  ownerUserId: string,
): Promise<{ currency: string; balanceMinor: number }[]> {
  const rows = await prisma.wallet.groupBy({
    by: ["currencyCode"],
    _sum: { balanceMinor: true },
    where: { ownerUserId },
    orderBy: { currencyCode: "asc" },
  });
  return rows.map((row) => ({
    currency: row.currencyCode,
    balanceMinor: row._sum.balanceMinor ?? 0,
  }));
}
