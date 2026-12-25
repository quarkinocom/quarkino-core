import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";
import { prisma } from "../../helpers/db.js";
import { createOrder } from "../../../src/repositories/order/order.repository.js";
import type { OrderWithDetail } from "../../../src/repositories/order/order.repository.js";

/**
 * Shared setup for the customer's own order endpoints (M30 T30.21, #590).
 *
 * The orders in this bundle are built through `createOrder` rather than by
 * driving a checkout, deliberately: five of the six endpoints are READS of an
 * order in a particular state, and reaching `delivered` through the workflow
 * would make every scenario depend on the whole payment and fulfilment chain.
 * What each scenario needs is a row in a known state, and `createOrder` is the
 * repository the checkout itself calls.
 *
 * The one thing that is NOT shortcut is the delivery event. `deliver()` writes
 * a real `OrderEvent` with a real `createdAt`, because the withdrawal window is
 * measured from that row and nothing else — see `deliveredAt` in
 * `claim.service.ts`. A fixture that set `stateKey: "delivered"` alone would
 * make every window scenario pass by never reaching the window check at all.
 */

let seq = 0;

/** A distinct address per actor, so no test can pass on a shared string. */
function unique(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}-${Math.random().toString(36).slice(2)}@example.test`;
}

export interface Customer {
  id: string;
  email: string;
  cookie: string;
}

/** A signed-in customer and the cookie that speaks for them. */
export async function makeCustomer(app: FastifyInstance): Promise<Customer> {
  const user = await prisma.user.create({ data: { email: unique("buyer") } });
  return {
    id: user.id,
    email: user.email!,
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
  };
}

export interface OrderOptions {
  /** Null for a guest order — the lookup's own case. */
  userId?: string | null;
  email?: string;
  stateKey?: string;
  paid?: boolean;
  /** Freeze the rules onto the order, as a modern checkout does. */
  withSnapshot?: boolean;
  /** Strip the per-line net/tax split, as every pre-M29 order lacks it. */
  legacyLines?: boolean;
  totalCents?: number;
  /** The phone on the delivery address, as the buyer typed it at checkout. */
  phone?: string;
  /** No delivery address at all, as a pickup order has. */
  noShipTo?: boolean;
}

/** The frozen rulebook a modern order carries (M29 T29.14). */
export function rulesSnapshot(vatPercent = 22): Record<string, unknown> {
  return {
    version: 1,
    at: new Date().toISOString(),
    currency: { code: "EUR", minorUnit: 2, symbol: "€", symbolPosition: "BEFORE" },
    money: {
      taxBehavior: "inclusive",
      rounding: "line",
      discountTreatment: "before_tax",
      shippingBasis: "highest",
      defaultTaxClassKey: "standard",
    },
    tax: {
      at: new Date().toISOString(),
      supplyKind: "goods",
      behavior: "inclusive",
      originCountry: "IT",
      place: {
        countryCode: "IT",
        regionCode: null,
        postcode: "10121",
        basisUsed: "shipping",
        reason: "shipping",
      },
      evidence: [],
      zone: { key: "eu-it", level: "country" },
      treatment: {
        kind: "standard",
        reverseCharge: false,
        zeroRatedReason: null,
        noteKey: "tax.note.it_standard",
        exemptionReference: null,
        reverseChargeDenied: null,
        certificateExpired: false,
      },
      buyer: {
        isBusiness: false,
        vatIdCountry: null,
        vatIdValid: null,
        vatIdSource: null,
        vatIdUnverified: null,
      },
      rates: { standard: [{ key: "vat_it", percent: vatPercent, compound: false, kind: "VAT" }] },
    },
    pricing: {
      priceListId: null,
      customerGroupKey: null,
      campaignKeys: [],
      baseCurrencyCode: "EUR",
    },
    workflowVersion: 1,
    couponCodes: [],
  };
}

/** The money every fixture order carries, so an assertion can name the figures. */
export const MONEY = {
  subtotalCents: 12000,
  discountCents: 0,
  shippingCents: 0,
  totalCents: 12000,
  netCents: 9836,
  vatCents: 2164,
} as const;

/**
 * An `AddressSnapshot` — the keys checkout and the desk write, and the only
 * keys `shipTo` answers with since #1096. This used `line1` and `postalCode`,
 * which no writer accepts; the response schema passed them through while
 * `shipTo` was open, and would now drop them without a word.
 */
export const SHIP_TO = {
  firstName: "Ada",
  lastName: "Lovelace",
  address1: "1 Analytical Way",
  city: "Turin",
  zip: "10121",
  countryCode: "IT",
} as const;

/** An order in whatever state the scenario needs it. */
export async function makeOrder(options: OrderOptions = {}): Promise<OrderWithDetail> {
  seq += 1;
  const email = options.email ?? unique("guest");
  const total = options.totalCents ?? MONEY.totalCents;
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: options.userId ?? null,
    email,
    subtotalCents: total,
    discountCents: MONEY.discountCents,
    shippingCents: MONEY.shippingCents,
    totalCents: total,
    netCents: MONEY.netCents,
    vatCents: MONEY.vatCents,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    shipTo: options.noShipTo
      ? null
      : { ...SHIP_TO, ...(options.phone ? { phone: options.phone } : {}) },
    lines: [
      {
        productEntryId: null,
        title: "Analytical Engine bag",
        reference: `REF-${seq}`,
        unitPriceCents: total,
        netCents: MONEY.netCents,
        taxCents: MONEY.vatCents,
        taxClassKey: "standard",
      },
    ],
  });

  if (options.legacyLines) {
    // Pre-M29 orders have no per-line split at all — the schema comment says
    // so, and `documentInsufficiency` reads exactly these two columns.
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { netCents: null, taxCents: null },
    });
  }

  const data: Record<string, unknown> = {};
  if (options.stateKey) data.stateKey = options.stateKey;
  if (options.paid) {
    data.paidAt = new Date();
    data.paymentStatus = "PAID";
  }
  if (options.withSnapshot) {
    data.rulesSnapshot = rulesSnapshot();
    data.taxBreakdown = [
      { key: "vat_it", label: "IVA 22%", percent: 22, amountMinor: MONEY.vatCents },
    ];
  }
  if (Object.keys(data).length > 0) {
    await prisma.order.update({ where: { id: order.id }, data });
  }

  return (await prisma.order.findUniqueOrThrow({
    where: { id: order.id },
    include: { lines: true, events: true },
  })) as OrderWithDetail;
}

/**
 * Record a delivery `daysAgo` days back.
 *
 * The withdrawal window is measured from this row's `createdAt` and from
 * nothing else, so `daysAgo` is the only clock any window scenario needs — the
 * test never has to move the real one.
 */
export async function deliver(orderId: string, daysAgo: number): Promise<void> {
  await prisma.order.update({ where: { id: orderId }, data: { stateKey: "delivered" } });
  await prisma.orderEvent.create({
    data: {
      orderId,
      type: "delivered",
      message: "Delivered.",
      createdAt: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000),
    },
  });
}

/** The same, to the minute — for the boundary rather than the day. */
export async function deliverMinutesAgo(orderId: string, minutesAgo: number): Promise<void> {
  await prisma.order.update({ where: { id: orderId }, data: { stateKey: "delivered" } });
  await prisma.orderEvent.create({
    data: {
      orderId,
      type: "delivered",
      message: "Delivered.",
      createdAt: new Date(Date.now() - minutesAgo * 60 * 1000),
    },
  });
}

/** Set one instance setting, for the "does this reprint move" scenarios. */
export async function setSetting(key: string, value: string): Promise<void> {
  await prisma.setting.upsert({
    where: { key },
    create: { key, label: key, value, type: "TEXT", group: "commerce", isPublic: false },
    update: { value },
  });
}

/** A fresh source address, so one test's rate-limit budget is never another's. */
let ipCounter = 0;
export function nextIp(): string {
  ipCounter += 1;
  return `10.30.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}
