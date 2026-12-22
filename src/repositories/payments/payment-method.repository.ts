import { prisma } from "../../database/prisma.js";
import { renameMethodKeyInTx } from "./payment-transaction.repository.js";
import type { Prisma, PaymentMethod } from "../../generated/prisma/client.js";

/**
 * The payment-method (path) repository (M29 T29.25) — configured instances that
 * bind a provider to its credentials, currencies and branding. Soft-deleted via
 * `deletedAt` (the admin Trash tab), so a method with transactions behind it is
 * never hard-removed out from under them.
 */

const live = { deletedAt: null } satisfies Prisma.PaymentMethodWhereInput;

/** Enabled, non-deleted methods a checkout may offer, cheapest lookup first. */
export function listActivePaymentMethods(): Promise<PaymentMethod[]> {
  return prisma.paymentMethod.findMany({
    where: { ...live, enabled: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

/** Admin listing, split by online/offline and optionally including the trash. */
export async function listPaymentMethodsForAdminPage(
  opts: { offline?: boolean; trashed?: boolean },
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.PaymentMethodWhereInput;
    orderBy?: Prisma.PaymentMethodOrderByWithRelationInput[];
  },
) {
  const where: Prisma.PaymentMethodWhereInput = {
    ...(filter ?? {}),
    ...(opts.trashed ? { deletedAt: { not: null } } : live),
    // The trash is split as the live list is (#93): it used to answer both kinds.
    ...(opts.offline === undefined ? {} : { isOffline: opts.offline }),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.paymentMethod.findMany({
      where,
      orderBy: orderBy ?? [{ sortOrder: "asc" }, { createdAt: "asc" }],
      skip,
      take,
    }),
    prisma.paymentMethod.count({ where }),
  ]);
  return { rows, total };
}

export function findPaymentMethodById(id: string): Promise<PaymentMethod | null> {
  return prisma.paymentMethod.findUnique({ where: { id } });
}

export function findPaymentMethodByKey(key: string): Promise<PaymentMethod | null> {
  return prisma.paymentMethod.findFirst({ where: { key, ...live } });
}

/** Methods by their keys, deleted ones included: a payment made through one still names it. */
export function findPaymentMethodsByKeys(keys: readonly string[]): Promise<PaymentMethod[]> {
  if (keys.length === 0) return Promise.resolve([]);
  return prisma.paymentMethod.findMany({ where: { key: { in: [...keys] } } });
}

export function createPaymentMethod(data: Prisma.PaymentMethodCreateInput): Promise<PaymentMethod> {
  return prisma.paymentMethod.create({ data });
}

export function updatePaymentMethod(
  id: string,
  data: Prisma.PaymentMethodUpdateInput,
): Promise<PaymentMethod> {
  return prisma.paymentMethod.update({ where: { id }, data });
}

/**
 * Change a method's key and carry it to what names the method by it (F-168):
 * the payments made through it, and the top-ups bought through it. A payment is
 * known to be one that awaits a receipt by the method it was started through, so
 * a key changed under it would strand the payer who is holding its instructions.
 */
export function renamePaymentMethod(
  id: string,
  fromKey: string,
  data: Prisma.PaymentMethodUpdateInput & { key: string },
): Promise<PaymentMethod> {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.paymentMethod.update({ where: { id }, data });
    if (updated.key !== fromKey) {
      await renameMethodKeyInTx(tx, fromKey, updated.key);
      await tx.walletDeposit.updateMany({
        where: { paymentMethodKey: fromKey },
        data: { paymentMethodKey: updated.key },
      });
    }
    return updated;
  });
}

/** Soft-delete (move to trash) or restore. */
export function setPaymentMethodDeleted(id: string, deleted: boolean): Promise<PaymentMethod> {
  return prisma.paymentMethod.update({
    where: { id },
    data: { deletedAt: deleted ? new Date() : null },
  });
}

/** How many payment attempts a method has behind it (the grid badge): by its own key. */
export function countTransactionsForMethod(methodKey: string): Promise<number> {
  return prisma.paymentTransaction.count({ where: { methodKey } });
}
