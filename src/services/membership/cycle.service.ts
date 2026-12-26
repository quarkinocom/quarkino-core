import { SERVICE_KIND } from "../catalog/product-kind.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { resolvePaymentTermDays } from "../commerce/commerce-settings.js";
import { createInvoiceDocument } from "../invoice/invoice.service.js";
import { notify } from "../notifications/notify.js";
import { contactLabel } from "../notifications/record-contact.js";
import {
  currencyFromSnapshot,
  isReverseCharge,
  jurisdictionsFromSnapshot,
  readOrderRulesSnapshot,
  readTaxBreakdown,
  taxNoteKeyFromSnapshot,
} from "../order/order-rules-snapshot.js";
import type { RenewalPrice } from "./renewal-price.js";

/**
 * A renewal cycle (F-159): the period a member was asked to pay for again, what
 * it cost, whether it was paid, and the one invoice issued for it.
 *
 * Opened when the first try of a renewal is claimed, so a cycle that fails has a
 * record as well as one that succeeds. Every function that writes one takes the
 * caller's transaction and runs under the subscription's row lock, which the
 * caller holds: the cycle, the attempt and the end date move together or not at
 * all.
 *
 * No order is created. A renewal is not a basket, and an order built to carry
 * an invoice would be counted by every report that counts orders.
 */

export interface OpenCycleInput {
  subscriptionId: string;
  periodKey: string;
  /** What the renewal would add, for a cycle that is not paid (yet). */
  periodStart: Date;
  periodEnd: Date;
  price: RenewalPrice;
}

/** The cycle a period belongs to, opened if it is the first try, repriced if it is a new one. */
export async function openCycle(
  tx: Prisma.TransactionClient,
  input: OpenCycleInput,
): Promise<{ id: string; cycleNumber: number }> {
  const money = {
    netMinor: input.price.netMinor,
    taxMinor: input.price.taxMinor,
    grossMinor: input.price.amountMinor,
    currencyCode: input.price.currencyCode,
    invoiceBasis: input.price.basis as unknown as Prisma.InputJsonValue,
  };
  const existing = await tx.subscriptionCycle.findUnique({
    where: {
      subscriptionId_periodKey: {
        subscriptionId: input.subscriptionId,
        periodKey: input.periodKey,
      },
    },
    select: { id: true, cycleNumber: true, status: true },
  });
  if (existing) {
    // A new try is priced anew; a cycle that is already decided is left alone.
    if (existing.status === "OPEN") {
      await tx.subscriptionCycle.update({
        where: { id: existing.id },
        data: { ...money, periodStart: input.periodStart, periodEnd: input.periodEnd },
      });
    }
    return existing;
  }
  const last = await tx.subscriptionCycle.aggregate({
    where: { subscriptionId: input.subscriptionId },
    _max: { cycleNumber: true },
  });
  return tx.subscriptionCycle.create({
    data: {
      subscriptionId: input.subscriptionId,
      cycleNumber: (last._max.cycleNumber ?? 0) + 1,
      periodKey: input.periodKey,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      ...money,
    },
    select: { id: true, cycleNumber: true },
  });
}

/** The cycle already open for a period, for a try that repeats an earlier one. */
export function findCycle(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  periodKey: string,
): Promise<{ id: string; cycleNumber: number } | null> {
  return tx.subscriptionCycle.findUnique({
    where: { subscriptionId_periodKey: { subscriptionId, periodKey } },
    select: { id: true, cycleNumber: true },
  });
}

/** The money moved: the cycle is paid, for the period that was actually added. */
export async function markCyclePaid(
  tx: Prisma.TransactionClient,
  cycleId: string,
  paid: { at: Date; periodStart: Date; periodEnd: Date },
): Promise<void> {
  await tx.subscriptionCycle.updateMany({
    where: { id: cycleId, status: { not: "PAID" } },
    data: {
      status: "PAID",
      paidAt: paid.at,
      periodStart: paid.periodStart,
      periodEnd: paid.periodEnd,
    },
  });
}

/** Nothing more will be tried: the cycle failed. */
export async function markCycleFailed(cycleId: string): Promise<void> {
  await prisma.subscriptionCycle.updateMany({
    where: { id: cycleId, status: "OPEN" },
    data: { status: "FAILED" },
  });
}

/**
 * Issue the invoice of a paid cycle, once.
 *
 * Under the cycle's own row lock, and the unique `documentId` is the backstop: a
 * second run finds the document and returns it. Uses the order invoice's own
 * numbering and content hash (`createInvoiceDocument`), with no order behind it.
 */
export async function issueCycleInvoice(
  cycleId: string,
): Promise<{ id: string; documentNumber: string } | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "subscription_cycles" WHERE "id" = ${cycleId} FOR UPDATE`;
    const cycle = await tx.subscriptionCycle.findUnique({
      where: { id: cycleId },
      include: {
        document: { select: { id: true, documentNumber: true } },
        attempts: { where: { outcome: "SUCCEEDED" }, select: { providerRef: true }, take: 1 },
        subscription: {
          select: {
            user: { select: { email: true, phone: true, firstName: true, lastName: true } },
            order: { select: { shipTo: true } },
          },
        },
      },
    });
    if (!cycle || cycle.status !== "PAID") return null;
    if (cycle.document) return cycle.document;

    const basis = (cycle.invoiceBasis ?? {}) as {
      rulesSnapshot?: unknown;
      taxBreakdown?: unknown;
      lineTitle?: string;
      lineKind?: string;
      taxClassKey?: string | null;
    };
    const snapshot = readOrderRulesSnapshot(basis.rulesSnapshot);
    const user = cycle.subscription.user;
    const ship = (cycle.subscription.order?.shipTo ?? {}) as Record<string, unknown>;
    const text = (value: unknown): string | null =>
      typeof value === "string" && value.trim() ? value : null;
    const paidAt = cycle.paidAt ?? new Date();
    const vat = (snapshot?.tax.buyer as { vatNumber?: string | null } | undefined)?.vatNumber;

    const document = await createInvoiceDocument(tx, {
      orderId: null,
      issuedAt: paidAt,
      effectiveAt: paidAt,
      termDays: await resolvePaymentTermDays(null),
      buyer: {
        name: [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || null,
        email: user.email,
        phone: user.email ? null : user.phone,
        vatNumber: vat ?? null,
        address: text(ship.address1),
        postalCode: text(ship.zip),
        city: text(ship.city),
        countryCode: text(ship.countryCode),
      },
      currency: currencyFromSnapshot(snapshot, cycle.currencyCode).code,
      netMinor: cycle.netMinor,
      taxMinor: cycle.taxMinor,
      grossMinor: cycle.grossMinor,
      discountMinor: 0,
      shippingMinor: 0,
      taxBreakdown: readTaxBreakdown(basis.taxBreakdown),
      jurisdictions: jurisdictionsFromSnapshot(snapshot),
      reverseCharge: isReverseCharge(snapshot),
      taxNoteKey: taxNoteKeyFromSnapshot(snapshot),
      paymentReference: cycle.attempts[0]?.providerRef ?? null,
      lines: [
        {
          title: basis.lineTitle ?? "Membership",
          reference: null,
          quantity: 1,
          unitPriceMinor: cycle.netMinor,
          netMinor: cycle.netMinor,
          taxMinor: cycle.taxMinor,
          taxClassKey: basis.taxClassKey ?? null,
          kind: basis.lineKind ?? SERVICE_KIND.key,
        },
      ],
    });
    await tx.subscriptionCycle.update({
      where: { id: cycleId },
      data: { documentId: document.id },
    });
    return document;
  });
}

/**
 * Issue the invoice of a cycle that was just paid, without ever failing the
 * caller: a renewal that was paid stays paid whatever the paper does. A failure
 * is logged and told to the operators, and {@link issueMissingCycleInvoices}
 * tries again from the sweep.
 */
export async function issueCycleInvoiceSafely(cycleId: string): Promise<void> {
  try {
    await issueCycleInvoice(cycleId);
  } catch (error) {
    logger.error({ cycleId, error }, "a renewal was paid and its invoice could not be issued");
    try {
      const cycle = await prisma.subscriptionCycle.findUnique({
        where: { id: cycleId },
        select: {
          cycleNumber: true,
          subscription: {
            select: {
              plan: { select: { name: true } },
              user: { select: { email: true, phone: true } },
            },
          },
        },
      });
      await notify(
        "membership.invoice_not_issued.ops",
        {
          planName: cycle?.subscription.plan.name ?? "",
          customerEmail: cycle ? contactLabel(cycle.subscription.user) : "",
          cycleNumber: String(cycle?.cycleNumber ?? ""),
          reason: error instanceof Error ? error.message.slice(0, 200) : "unknown",
        },
        { dedupeKey: `membership.invoice_not_issued.ops-${cycleId}` },
      );
    } catch (notifyError) {
      logger.warn({ cycleId, notifyError }, "the ops notice for a missing invoice failed too");
    }
  }
}

/** The sweep's share: paid cycles that still have no invoice. */
export async function issueMissingCycleInvoices(limit = 100): Promise<number> {
  const rows = await prisma.subscriptionCycle.findMany({
    // A renewal's cycle has a period key; a purchase's has none and is invoiced
    // by its order. In the WHERE, so a page of purchases cannot hide the
    // renewals that are missing theirs.
    where: { status: "PAID", documentId: null, periodKey: { not: null } },
    select: { id: true },
    orderBy: { paidAt: "asc" },
    take: limit,
  });
  let issued = 0;
  for (const row of rows) {
    await issueCycleInvoiceSafely(row.id);
    const after = await prisma.subscriptionCycle.findUnique({
      where: { id: row.id },
      select: { documentId: true },
    });
    if (after?.documentId) issued += 1;
  }
  return issued;
}
