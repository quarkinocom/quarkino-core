import { prisma } from "../../database/prisma.js";
import type { Prisma, WalletDeposit, WalletDepositStatus } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * Wallet top-ups (M29 T29.17d) — a `WalletDeposit` records an intent to add store
 * credit, funded through the payment-provider seam. It is created PENDING and,
 * when the gateway confirms, credited to the wallet EXACTLY once (the ledger's
 * `deposit:<id>` idempotency key is the real guard; `creditedEntryId` links the
 * two). A failed or cancelled payment never credits.
 */

export interface CreateWalletDepositInput {
  walletId: string;
  amountMinor: number;
  currencyCode: string;
  reason?: string | null;
  idempotencyKey?: string | null;
}

export async function createWalletDeposit(input: CreateWalletDepositInput): Promise<WalletDeposit> {
  if (input.idempotencyKey) {
    const existing = await prisma.walletDeposit.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return existing;
  }
  try {
    return await prisma.walletDeposit.create({
      data: {
        walletId: input.walletId,
        amountMinor: input.amountMinor,
        currencyCode: input.currencyCode,
        reason: input.reason ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      },
    });
  } catch (error) {
    if (isUniqueViolation(error) && input.idempotencyKey) {
      const row = await prisma.walletDeposit.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (row) return row;
    }
    throw error;
  }
}

export function findWalletDepositById(
  id: string,
  client: Prisma.TransactionClient = prisma,
): Promise<WalletDeposit | null> {
  return client.walletDeposit.findUnique({ where: { id } });
}

/**
 * Record the gateway intent funding the deposit, once it has been started,
 * and the payment method it was started through where the caller names one
 * (M81 T81.10). A second attempt writes both again: the deposit names its
 * latest.
 */
export function attachDepositIntent(
  id: string,
  paymentIntentId: string,
  paymentMethodKey?: string | null,
): Promise<WalletDeposit> {
  return prisma.walletDeposit.update({
    where: { id },
    data: { paymentIntentId, ...(paymentMethodKey ? { paymentMethodKey } : {}) },
  });
}

// ── Reading deposits (M81 T81.10) ────────────────────────────────────────────

/** A deposit with whose wallet it is in: what the staff list answers. */
export type WalletDepositWithOwner = WalletDeposit & { wallet: { ownerUserId: string | null } };

/** What a list of deposits is narrowed by. Every member is optional. */
export interface WalletDepositFilter {
  walletId?: string | undefined;
  /** The owner of the wallet a deposit is in. */
  userId?: string | undefined;
  status?: WalletDepositStatus | undefined;
  /** The product's key as it was when the deposit was opened. */
  productKey?: string | undefined;
  /** The payment method the deposit is being paid through. */
  method?: string | undefined;
  /** Deposits opened at or after this instant. */
  from?: Date | undefined;
  /** Deposits opened before this instant. */
  to?: Date | undefined;
}

function depositWhere(filter: WalletDepositFilter): Prisma.WalletDepositWhereInput {
  return {
    ...(filter.walletId !== undefined ? { walletId: filter.walletId } : {}),
    ...(filter.userId !== undefined ? { wallet: { ownerUserId: filter.userId } } : {}),
    ...(filter.status !== undefined ? { status: filter.status } : {}),
    ...(filter.productKey !== undefined ? { productKey: filter.productKey } : {}),
    ...(filter.method !== undefined ? { paymentMethodKey: filter.method } : {}),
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
 * Deposits, newest first, read after a position (M81 T81.10): one wallet's
 * for the person it belongs to, or every wallet's for staff. In the order of
 * `createdAt` and then `id`, which is a total order, so a deposit opened while
 * a client pages lands above everything it has read and is never repeated.
 */
export function listWalletDepositsAfter(options: {
  filter: WalletDepositFilter;
  /** Prisma `where` for the position to read after (`cursorWhere`). */
  after?: Prisma.WalletDepositWhereInput;
  take: number;
}): Promise<WalletDepositWithOwner[]> {
  return prisma.walletDeposit.findMany({
    where: { AND: [depositWhere(options.filter), options.after ?? {}] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: options.take,
    include: { wallet: { select: { ownerUserId: true } } },
  });
}

/** How many deposits a filter matches: the list's own `where`, so the two cannot disagree. */
export function countWalletDeposits(filter: WalletDepositFilter): Promise<number> {
  return prisma.walletDeposit.count({ where: depositWhere(filter) });
}

/** One deposit of a wallet, or nothing: never a deposit of another wallet. */
export function findWalletDepositIn(
  walletId: string,
  depositId: string,
): Promise<WalletDepositWithOwner | null> {
  return prisma.walletDeposit.findFirst({
    where: { id: depositId, walletId },
    include: { wallet: { select: { ownerUserId: true } } },
  });
}

/** One deposit of any wallet, with its owner: the staff's read. */
export function findWalletDepositWithOwner(
  depositId: string,
): Promise<WalletDepositWithOwner | null> {
  return prisma.walletDeposit.findUnique({
    where: { id: depositId },
    include: { wallet: { select: { ownerUserId: true } } },
  });
}

/** Mark a PENDING deposit PAID and link its credit entry (idempotent no-op otherwise). */
export async function markWalletDepositPaid(
  id: string,
  creditedEntryId: string,
  client: Prisma.TransactionClient = prisma,
): Promise<WalletDeposit> {
  // The `status: "PENDING"` guard means only the first caller flips it; a redeliver
  // updates nothing. Either way the current row is returned.
  await client.walletDeposit.updateMany({
    where: { id, status: "PENDING" },
    data: { status: "PAID", creditedEntryId, paidAt: new Date() },
  });
  return client.walletDeposit.findUniqueOrThrow({ where: { id } });
}

/**
 * Mark a deposit PAID for a payment a gateway confirmed (review P2): an open
 * one, and also one that was closed because its payment looked failed or
 * cancelled, since the money arrived all the same. True when THIS call moved
 * it. False where it is PAID already or in a state no payment moves
 * (`SUPERSEDED`, `REVERSED`): the caller then has money and nowhere to put it,
 * and says so.
 */
export async function markWalletDepositPaidByPayment(
  id: string,
  creditedEntryId: string,
  client: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  const paid = await client.walletDeposit.updateMany({
    where: { id, status: { in: ["PENDING", "FAILED", "CANCELLED"] } },
    data: { status: "PAID", creditedEntryId, paidAt: new Date() },
  });
  return paid.count === 1;
}

/**
 * Hold a deposit's row until the caller's transaction ends (review P2), so
 * that two payments of one deposit that end together decide what becomes of
 * it one after the other and not on what each read before the other wrote.
 */
export async function lockWalletDeposit(
  id: string,
  client: Prisma.TransactionClient,
): Promise<void> {
  await client.$queryRaw`SELECT "id" FROM "wallet_deposits" WHERE "id" = ${id} FOR UPDATE`;
}

/** Move a PENDING deposit to a terminal FAILED/CANCELLED; never touches a PAID one. */
export async function markWalletDepositStatus(
  id: string,
  status: Extract<WalletDepositStatus, "FAILED" | "CANCELLED">,
  client: Prisma.TransactionClient = prisma,
): Promise<WalletDeposit> {
  await client.walletDeposit.updateMany({ where: { id, status: "PENDING" }, data: { status } });
  return client.walletDeposit.findUniqueOrThrow({ where: { id } });
}
