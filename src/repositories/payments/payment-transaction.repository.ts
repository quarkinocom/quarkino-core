import { whereForOrg } from "../../services/authz/scope.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { PaymentDirection, PaymentTransaction } from "../../generated/prisma/client.js";
import { NotFoundError } from "../../utils/app-error.js";
import { isUniqueViolationOn } from "../../database/unique-violation.js";

/**
 * The payment-transaction repository (M29 T29.24) — the gateway-agnostic record
 * of every attempt to move money. It is append-then-transition: a row is created
 * PENDING and later marked CONFIRMED / FAILED / CANCELLED, once, by its
 * `idempotencyKey` (a retried start writes at most one row) and `providerRef`
 * (a redelivered webhook confirms at most once).
 */

export interface CreatePaymentTransactionInput {
  providerKey: string;
  direction?: PaymentDirection;
  amountMinor: number;
  currencyCode: string;
  relatedType?: string | null;
  relatedId?: string | null;
  /** The organisation of the record it pays for; null is the instance's. Never left unsaid. */
  organizationId: string | null;
  userId?: string | null;
  reason?: string | null;
  /** The payment method the payer chose, where one was named (M81 T81.8). */
  methodKey?: string | null;
  idempotencyKey?: string | null;
  /** The page the payer returns to after the gateway, already checked by the caller (#281). */
  returnUrl?: string | null;
}

/**
 * `PAY-<year>-<6-digit number>` — a human code for receipts (F-167).
 *
 * The number comes from a database sequence, so two attempts started together
 * cannot take the same one: it was a count of the year's codes plus one, and a
 * lost race gave up after five tries. A sequence does not roll back, so a failed
 * create leaves a gap, which a receipt code does not mind. It does not restart
 * with the year; the migration that made it starts it above every code issued.
 */
async function nextTrackingCode(): Promise<string> {
  const [row] = await prisma.$queryRaw<
    { n: bigint }[]
  >`SELECT nextval('payment_transactions_tracking_seq') AS n`;
  return `PAY-${new Date().getFullYear()}-${String(row!.n).padStart(6, "0")}`;
}

/**
 * Create a transaction, or return the existing one carrying the same
 * `idempotencyKey` — so a retried "start payment" produces exactly one attempt.
 * Every row gets a `trackingCode` from the sequence, so no two collide.
 */
/**
 * How many inbound attempts this order has already had (#734).
 *
 * The count, not the rows: it is used to name the NEXT attempt's idempotency
 * key, and a key must be stable for a genuine double-submit and different for a
 * retry. Two concurrent starts of the same attempt count the same number and
 * collide on the key, which is the behaviour that was wanted all along; a start
 * after a terminal attempt counts one more and gets its own row.
 *
 * `IN` only. A refund is money going the other way and is not an attempt to
 * collect this order — counting it would skip a number for no reason and, worse,
 * would make the key depend on whether anybody had been refunded.
 */
export function countPaymentAttemptsForOrder(orderId: string): Promise<number> {
  return prisma.paymentTransaction.count({
    where: { relatedType: "order", relatedId: orderId, direction: "IN" },
  });
}

/**
 * How many attempts through one method on an order ended without money
 * (#9: F-105). It names the next offline attempt: an open one is found again
 * under the same number, and one that was refused or cancelled moves it on.
 */
export function countClosedOrderAttemptsByMethod(
  orderId: string,
  methodKey: string,
): Promise<number> {
  return prisma.paymentTransaction.count({
    where: {
      relatedType: "order",
      relatedId: orderId,
      direction: "IN",
      methodKey,
      status: { in: ["FAILED", "CANCELLED"] },
    },
  });
}

export async function createPaymentTransaction(
  input: CreatePaymentTransactionInput,
): Promise<PaymentTransaction> {
  if (input.idempotencyKey) {
    const existing = await prisma.paymentTransaction.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return existing;
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await prisma.paymentTransaction.create({
        data: {
          providerKey: input.providerKey,
          direction: input.direction ?? "IN",
          amountMinor: input.amountMinor,
          currencyCode: input.currencyCode,
          relatedType: input.relatedType ?? null,
          relatedId: input.relatedId ?? null,
          organizationId: input.organizationId,
          userId: input.userId ?? null,
          reason: input.reason ?? null,
          methodKey: input.methodKey ?? null,
          idempotencyKey: input.idempotencyKey ?? null,
          returnUrl: input.returnUrl ?? null,
          trackingCode: await nextTrackingCode(),
        },
      });
    } catch (error) {
      // A concurrent create raced us to the same idempotency key — return the winner.
      if (input.idempotencyKey && isUniqueViolationOn(error, "idempotency_key")) {
        const row = await prisma.paymentTransaction.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (row) return row;
      }
      // A code somebody wrote by hand, past the sequence: take the next number.
      if (isUniqueViolationOn(error, "tracking_code")) continue;
      throw error;
    }
  }
  throw new Error("could not allocate a unique payment tracking code");
}

/** A payment method's key changed: the attempts made through it follow (F-168). */
export async function renameMethodKeyInTx(
  tx: Prisma.TransactionClient,
  fromKey: string,
  toKey: string,
): Promise<void> {
  await tx.paymentTransaction.updateMany({
    where: { methodKey: fromKey },
    data: { methodKey: toKey },
  });
}

/**
 * Record the gateway's own reference once the payment has been started, and
 * the method that took it where the payer named none and the provider chose.
 */
export function attachProviderRef(
  id: string,
  providerRef: string,
  methodKey?: string,
): Promise<PaymentTransaction> {
  return prisma.paymentTransaction.update({
    where: { id },
    data: { providerRef, ...(methodKey ? { methodKey } : {}) },
  });
}

export function findPaymentTransactionById(id: string): Promise<PaymentTransaction | null> {
  return prisma.paymentTransaction.findUnique({ where: { id } });
}

export function findPaymentTransactionByProviderRef(
  providerRef: string,
): Promise<PaymentTransaction | null> {
  return prisma.paymentTransaction.findUnique({ where: { providerRef } });
}

/** The attempt a gateway's charge paid (review P3): at most one per provider, by the index. */
export function findPaymentTransactionByCharge(
  providerKey: string,
  providerChargeId: string,
): Promise<PaymentTransaction | null> {
  return prisma.paymentTransaction.findFirst({ where: { providerKey, providerChargeId } });
}

/**
 * Whether a write lost at the index that holds one charge to one attempt
 * (review P3): the charge the confirmation names already paid another.
 */
export const isChargeAlreadyUsed = (error: unknown): boolean =>
  isUniqueViolationOn(error, "provider_charge_id");

/**
 * Move a PENDING offline attempt to CLAIMED — the customer has submitted a
 * receipt and it is now awaiting an admin's confirmation (M29 T29.25). Idempotent
 * and one-directional: a re-submission over an already-claimed row updates its
 * receipt without re-transitioning, and a settled row cannot be dragged back.
 * `changed` is true only on the first PENDING→CLAIMED move.
 */
export async function claimPaymentTransaction(
  id: string,
  detail: { bankRef?: string | null; receiptAssetId?: string | null } = {},
): Promise<{ transaction: PaymentTransaction; changed: boolean }> {
  const receipt = {
    ...(detail.bankRef !== undefined ? { bankRef: detail.bankRef } : {}),
    ...(detail.receiptAssetId !== undefined ? { receiptAssetId: detail.receiptAssetId } : {}),
  };

  // The claim, with its precondition in the write (#1019). `changed` told the
  // caller "you are the one who moved this attempt out of PENDING", and it was
  // computed from a value read in a previous statement — so two customers
  // uploading a receipt at the same moment were BOTH told they had claimed it,
  // and both notifications went out.
  const claimed = await prisma.paymentTransaction.updateMany({
    where: { id, status: "PENDING" },
    data: { ...receipt, status: "CLAIMED", claimedAt: new Date() },
  });

  // Losing the claim is not the same as having nothing to do: a second receipt
  // for an attempt somebody already claimed still belongs on the row. Recorded
  // without touching the status, and without claiming to have changed
  // anything — which is idiom D's recovery branch, kept narrow by naming the
  // status it is allowed to write under.
  if (claimed.count === 0 && Object.keys(receipt).length > 0) {
    await prisma.paymentTransaction.updateMany({
      where: { id, status: "CLAIMED" },
      data: receipt,
    });
  }

  const transaction = await prisma.paymentTransaction.findUnique({ where: { id } });
  if (!transaction) throw new NotFoundError({ messageKey: "payment.transaction_not_found" });
  return { transaction, changed: claimed.count === 1 };
}

export function findLatestPaymentTransactionFor(
  relatedType: string,
  relatedId: string,
  direction: PaymentDirection = "IN",
): Promise<PaymentTransaction | null> {
  return prisma.paymentTransaction.findFirst({
    where: { relatedType, relatedId, direction },
    orderBy: { createdAt: "desc" },
  });
}

export function listPaymentTransactionsFor(
  relatedType: string,
  relatedId: string,
): Promise<PaymentTransaction[]> {
  return prisma.paymentTransaction.findMany({
    where: { relatedType, relatedId },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * The latest attempt for each of several records of one kind, by the record's
 * id (M81 T81.10): one statement for a page of them. A record with no attempt
 * is absent.
 */
export async function findLatestPaymentTransactionsFor(
  relatedType: string,
  relatedIds: readonly string[],
): Promise<Map<string, PaymentTransaction>> {
  const latest = new Map<string, PaymentTransaction>();
  if (relatedIds.length === 0) return latest;
  const rows = await prisma.paymentTransaction.findMany({
    where: { relatedType, relatedId: { in: [...relatedIds] }, direction: "IN" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  // Newest first, so the first row met for a record is its latest.
  for (const row of rows) {
    if (row.relatedId !== null && !latest.has(row.relatedId)) latest.set(row.relatedId, row);
  }
  return latest;
}

/**
 * The ways the money of each of `relatedIds` came in: every confirmed incoming
 * payment's gateway and method, oldest first, in one query for a page.
 */
export async function findConfirmedIncomingWaysFor(
  relatedType: string,
  relatedIds: readonly string[],
): Promise<{ relatedId: string; providerKey: string; methodKey: string | null }[]> {
  if (relatedIds.length === 0) return [];
  const rows = await prisma.paymentTransaction.findMany({
    where: {
      relatedType,
      relatedId: { in: [...relatedIds] },
      direction: "IN",
      status: "CONFIRMED",
    },
    select: { relatedId: true, providerKey: true, methodKey: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.flatMap((row) =>
    row.relatedId === null ? [] : [{ ...row, relatedId: row.relatedId }],
  );
}

/**
 * Whose payments an operator reads (#222): the acting organisation's, and every
 * one of a kind whose queue they hold across organisations. A payment of no
 * organisation is the instance's, and for whoever speaks for it.
 */
export interface PaymentRowsReach {
  organizationId: string;
  /** The kinds with a desk of their own that the operator reads everywhere. */
  kindsEverywhere: readonly string[];
  kindsWithADesk: readonly string[];
  /** Whether they read everywhere the payments of the kinds without one. */
  restEverywhere: boolean;
}

/** Whether that is every payment there is. */
const readsEverything = ({ kindsEverywhere, kindsWithADesk, restEverywhere }: PaymentRowsReach) =>
  restEverywhere && kindsWithADesk.every((kind) => kindsEverywhere.includes(kind));

export interface AdminTransactionFilters {
  trackingCode?: string;
  providerKey?: string;
  status?: PaymentTransaction["status"];
  relatedType?: string;
  relatedId?: string;
  opsFlag?: string;
  /** Whose payments the caller reads (#222): `rowsInReach` in the settlement service. */
  inReach: PaymentRowsReach;
  /** Kinds the caller may not review, left out of what they are shown (M81 T81.8). */
  excludeRelatedTypes?: readonly string[];
  amountMin?: number;
  amountMax?: number;
  /** The list contract's date range and sort (#544 T544.5). */
  listFilter?: Prisma.PaymentTransactionWhereInput;
  orderBy?: Prisma.PaymentTransactionOrderByWithRelationInput[];
  skip?: number;
  take?: number;
}

/** The admin transactions grid (M29 T29.25d): filtered, newest-first, paginated. */
export async function listPaymentTransactionsForAdmin(
  filters: AdminTransactionFilters,
): Promise<{ rows: PaymentTransaction[]; total: number }> {
  const { inReach } = filters;
  const amount =
    filters.amountMin !== undefined || filters.amountMax !== undefined
      ? {
          amountMinor: {
            ...(filters.amountMin !== undefined ? { gte: filters.amountMin } : {}),
            ...(filters.amountMax !== undefined ? { lte: filters.amountMax } : {}),
          },
        }
      : {};
  // The contract's fragment is ANDed rather than merged (#694): `amount` is
  // built above out of the caller's own bounds, and neither side can see which
  // keys the other writes.
  const where: Prisma.PaymentTransactionWhereInput = {
    AND: [
      filters.listFilter ?? {},
      // Everything is said by no condition at all, which is also what counts fastest.
      readsEverything(inReach)
        ? {}
        : {
            OR: [
              whereForOrg("own_org", inReach.organizationId),
              { relatedType: { in: [...inReach.kindsEverywhere] } },
              // `notIn` alone drops a row with no kind at all.
              ...(inReach.restEverywhere
                ? [{ relatedType: null }, { relatedType: { notIn: [...inReach.kindsWithADesk] } }]
                : []),
            ],
          },
      {
        ...(filters.trackingCode
          ? { trackingCode: { contains: filters.trackingCode, mode: "insensitive" } }
          : {}),
        ...(filters.providerKey ? { providerKey: filters.providerKey } : {}),
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.relatedType ? { relatedType: filters.relatedType } : {}),
        ...(filters.relatedId ? { relatedId: filters.relatedId } : {}),
        ...(filters.opsFlag ? { opsFlag: filters.opsFlag } : {}),
        ...amount,
      },
      // A row with no kind at all is not one of the excluded kinds: `notIn`
      // alone drops every NULL.
      filters.excludeRelatedTypes?.length
        ? {
            OR: [
              { relatedType: null },
              { relatedType: { notIn: [...filters.excludeRelatedTypes] } },
            ],
          }
        : {},
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.paymentTransaction.findMany({
      where,
      orderBy: filters.orderBy ?? { createdAt: "desc" },
      skip: filters.skip,
      take: filters.take,
    }),
    prisma.paymentTransaction.count({ where }),
  ]);
  return { rows, total };
}

/** What a terminal status is written with. */
export interface TerminalDetail {
  bankRef?: string | null;
  /** Why it ended without money, where a person said: what the payer is shown. */
  reason?: string | null;
  /**
   * The gateway's own id of the charge that paid, written with a CONFIRMED
   * (review P3). Unique per provider: a charge that already paid another
   * attempt makes the write fail on that index, and nothing is settled.
   */
  providerChargeId?: string | null;
  /**
   * A CONFIRMED that may also be written over a FAILED or CANCELLED attempt
   * (review P2): the caller holds a gateway's word that the money arrived
   * after the attempt was closed. Never over a CONFIRMED one.
   */
  reopen?: boolean;
}

/** An attempt nobody has settled: what every settlement may move. */
const IN_FLIGHT = ["PENDING", "CLAIMED"] as const;
/** One that ended without money: what only a gateway's confirmation may move again. */
const ENDED_UNPAID = ["FAILED", "CANCELLED"] as const;

/**
 * Move an in-flight transaction to a terminal state, stamping the moment, in
 * the caller's database transaction. A PENDING online attempt (a webhook, a
 * return) and a CLAIMED offline one (an operator confirming a receipt) both
 * settle here. True when THIS call moved it; false once it has already
 * settled, so a replayed webhook or a double-click cannot double-confirm.
 *
 * With `reopen`, a CONFIRMED is also written over an attempt that ended
 * without money (review P2). It is the same conditional write with two more
 * statuses in its precondition, so it is still decided by the database and
 * still moves the row once: nothing leaves CONFIRMED.
 *
 * 🔒 `settle` (`services/payments/payment-settlement.service.ts`) is the one
 * caller, and what it paid for is told in the same transaction (M81 T81.8,
 * D81.6): a second caller would be a confirmation nobody compared with the
 * amount. `test/unit/payment-terminal-writer.test.ts` holds that.
 */
export async function settlePaymentTransactionInTx(
  tx: Prisma.TransactionClient,
  id: string,
  status: "CONFIRMED" | "FAILED" | "CANCELLED",
  extra: TerminalDetail = {},
): Promise<boolean> {
  const stampField =
    status === "CONFIRMED" ? "confirmedAt" : status === "FAILED" ? "failedAt" : "cancelledAt";
  const late = status === "CONFIRMED" && extra.reopen === true;

  // The precondition travels WITH the write (#884). Only an in-flight attempt
  // may settle; a terminal one is frozen. Read-then-check-then-write let two
  // concurrent callbacks both see PENDING, both write, and — the part that did
  // the damage — both return `changed: true`, so the caller drove the order to
  // paid two and three times: two stock commits, two coupon counts, and the
  // customer's confirmation email once per winner.
  //
  // `changed` is now the database's answer rather than this function's opinion
  // about a value it read a moment ago. See docs/concurrency-contract.md,
  // idiom A. A second settlement arriving while the first is still inside its
  // transaction waits here on the row, and then matches nothing.
  const settled = await tx.paymentTransaction.updateMany({
    where: { id, status: { in: [...IN_FLIGHT, ...(late ? ENDED_UNPAID : [])] } },
    data: {
      status,
      [stampField]: new Date(),
      ...(extra.bankRef !== undefined ? { bankRef: extra.bankRef } : {}),
      ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
      ...(status === "CONFIRMED" && extra.providerChargeId
        ? { providerChargeId: extra.providerChargeId }
        : {}),
    },
  });
  return settled.count === 1;
}

/**
 * The same move in a transaction of its own, with nothing told to anybody: the
 * row and no more. A fixture's way to a terminal row; nothing in `src/` calls
 * it, because a status written here reaches no payable kind.
 */
export async function settlePaymentTransaction(
  id: string,
  status: "CONFIRMED" | "FAILED" | "CANCELLED",
  extra: TerminalDetail = {},
): Promise<{ transaction: PaymentTransaction; changed: boolean }> {
  const changed = await prisma.$transaction((tx) =>
    settlePaymentTransactionInTx(tx, id, status, extra),
  );
  // The read-back is idiom D: `count === 0` has three causes the caller has to
  // tell apart — no such row (404), already in this status (a benign replay),
  // and already terminal in another (also benign, and deliberately not an
  // error, because a provider that sends CONFIRMED after CANCELLED is telling
  // us something an operator should see rather than something a 500 should
  // hide).
  const transaction = await prisma.paymentTransaction.findUnique({ where: { id } });
  if (!transaction) throw new NotFoundError({ messageKey: "payment.transaction_not_found" });
  return { transaction, changed };
}

/**
 * Mark an attempt for an operator (M81 T81.8): a message key saying what must
 * be looked at. True when this call wrote the mark, so the alert that goes
 * with it is sent once however often a gateway repeats itself.
 */
export async function flagPaymentTransaction(id: string, flag: string): Promise<boolean> {
  const flagged = await prisma.paymentTransaction.updateMany({
    where: { id, OR: [{ opsFlag: null }, { opsFlag: { not: flag } }] },
    data: { opsFlag: flag },
  });
  return flagged.count === 1;
}

/**
 * Take a mark off an attempt (review P4, P6): only that mark, so a second
 * thing wrong with the attempt stays said. True when THIS call took it off,
 * which is what lets one caller of several claim the work the mark asks for.
 */
export async function clearPaymentTransactionFlag(id: string, flag: string): Promise<boolean> {
  const cleared = await prisma.paymentTransaction.updateMany({
    where: { id, opsFlag: flag },
    data: { opsFlag: null },
  });
  return cleared.count === 1;
}

/**
 * Whether a record still has an attempt nobody has settled (review P2): what
 * a kind asks before it closes a record because ONE of its attempts ended.
 * In the settlement's transaction the attempt being closed is already written
 * closed, so it does not count itself.
 */
export async function hasOpenPaymentTransactionFor(
  relatedType: string,
  relatedId: string,
  client: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  const open = await client.paymentTransaction.count({
    where: { relatedType, relatedId, direction: "IN", status: { in: [...IN_FLIGHT] } },
  });
  return open > 0;
}

/**
 * Whether a receipt for this record is waiting for an operator (#9: F-104): an
 * incoming attempt the payer has claimed and nobody has confirmed or refused.
 */
export async function hasClaimedPaymentFor(
  relatedType: string,
  relatedId: string,
): Promise<boolean> {
  const claimed = await prisma.paymentTransaction.count({
    where: { relatedType, relatedId, direction: "IN", status: "CLAIMED" },
  });
  return claimed > 0;
}

/**
 * Whether money for this record may still arrive (#275): an IN attempt nobody
 * has settled, PENDING at a gateway or CLAIMED with a receipt.
 */
export async function hasOpenPaymentFor(relatedType: string, relatedId: string): Promise<boolean> {
  const open = await prisma.paymentTransaction.count({
    where: { relatedType, relatedId, direction: "IN", status: { in: [...IN_FLIGHT] } },
  });
  return open > 0;
}

/**
 * The payer withdraws an attempt of their own that is still open (M81 T81.8):
 * the owner and the open status are in the write, so another person's id and
 * a settled attempt both match nothing.
 */
export function findPaymentTransactionOf(
  id: string,
  userId: string,
): Promise<PaymentTransaction | null> {
  return prisma.paymentTransaction.findFirst({ where: { id, userId, direction: "IN" } });
}

/** One page of a person's own payments, newest first, strictly after a position. */
export function listPaymentTransactionsOf(input: {
  userId: string;
  status?: PaymentTransaction["status"];
  relatedType?: string;
  after: { key: Date; id: string } | null;
  take: number;
}): Promise<PaymentTransaction[]> {
  return prisma.paymentTransaction.findMany({
    where: {
      userId: input.userId,
      direction: "IN",
      ...(input.status ? { status: input.status } : {}),
      ...(input.relatedType ? { relatedType: input.relatedType } : {}),
      ...(input.after
        ? {
            OR: [
              { createdAt: { lt: input.after.key } },
              { createdAt: input.after.key, id: { lt: input.after.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: input.take,
  });
}

/**
 * Keep what a gateway's return named that a later re-check needs (#174), on
 * an attempt still waiting for its answer. A closed attempt keeps what it had:
 * nothing re-checks it.
 */
export async function keepReturnFields(
  id: string,
  fields: Readonly<Record<string, string>>,
): Promise<void> {
  await prisma.paymentTransaction.updateMany({
    where: { id, status: "PENDING" },
    data: { returnFields: { ...fields } },
  });
}

/**
 * The attempts the re-check asks about (#174): still PENDING, started through
 * one of `providerKeys`, given a reference, and at least `startedBefore` old.
 * Oldest first and bounded, so one tick's work is bounded whatever the backlog.
 */
export function listPaymentsToRecheck(input: {
  providerKeys: readonly string[];
  startedBefore: Date;
  limit: number;
}): Promise<PaymentTransaction[]> {
  if (input.providerKeys.length === 0) return Promise.resolve([]);
  return prisma.paymentTransaction.findMany({
    where: {
      status: "PENDING",
      direction: "IN",
      providerKey: { in: [...input.providerKeys] },
      providerRef: { not: null },
      createdAt: { lte: input.startedBefore },
    },
    orderBy: { createdAt: "asc" },
    take: input.limit,
  });
}
