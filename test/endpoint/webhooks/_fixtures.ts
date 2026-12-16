import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";
import { prisma } from "../../helpers/db.js";
import { createOrder } from "../../../src/repositories/order/order.repository.js";
import type { OrderWithDetail } from "../../../src/repositories/order/order.repository.js";

/**
 * Shared setup for the four inbound machine surfaces (M30 T30.22, #591).
 *
 * 🔴 EVERY SIGNATURE HERE IS COMPUTED OVER THE STRING THAT IS SENT.
 *
 * Each of the four routes installs its own content-type parser so the handler
 * receives the raw body, because a signature over a re-serialised body proves
 * nothing about the bytes the provider sent. A fixture that built the signature
 * from an object and then let `inject` serialise it separately would agree with
 * the implementation by luck and stop agreeing the moment key order changed. So
 * `sign()` takes a **string**, and the same string is the payload.
 */

/** The house pattern: HMAC-SHA256 over the raw body, hex. */
export function sign(raw: string, secret: string): string {
  return createHmac("sha256", secret).update(raw).digest("hex");
}

/** Stripe's own scheme: HMAC over `<timestamp>.<raw>`, with the timestamp echoed. */
export function stripeSignature(raw: string, secret: string, at = new Date()): string {
  const t = Math.floor(at.getTime() / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
}

export const STRIPE_SECRET = "whsec_t30_22";
export const PAYMENT_SECRET = "paysec_t30_22";
export const CARRIER_SECRET = "shipsec_t30_22";
export const TWILIO_SECRET = "twilio-hook-secret-t30-22";

/** Arm all three env-configured surfaces. Call in `beforeEach`. */
export function armEnvSecrets(): void {
  process.env.STRIPE_WEBHOOK_SECRET = STRIPE_SECRET;
  process.env.PAYMENT_WEBHOOK_SECRET = PAYMENT_SECRET;
  process.env.SHIPPING_WEBHOOK_SECRET = CARRIER_SECRET;
}

let seq = 0;

/** A pending order with a Stripe intent, ready to be settled by a webhook. */
export async function pendingOrder(
  options: { withSnapshot?: boolean } = {},
): Promise<OrderWithDetail> {
  seq += 1;
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: `machine-${seq}-${Math.random().toString(36).slice(2)}@example.test`,
    subtotalCents: 12000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 12000,
    netCents: 9836,
    vatCents: 2164,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [
      {
        productEntryId: null,
        title: "Bag",
        reference: `R-${seq}`,
        unitPriceCents: 12000,
        ...(options.withSnapshot
          ? { netCents: 9836, taxCents: 2164, taxClassKey: "standard" }
          : {}),
      },
    ],
  });
  await prisma.order.update({
    where: { id: order.id },
    data: {
      paymentIntentId: `pi_${order.id}`,
      paymentStatus: "PENDING",
      // An order that can produce a fiscal document behaves DIFFERENTLY under a
      // concurrent replay, because the document's unique constraint rolls the
      // losing transaction back. See the stripe document's §🔴 and issue #882 —
      // this flag is the difference between the two rows of that table.
      ...(options.withSnapshot ? { rulesSnapshot: RULES_SNAPSHOT } : {}),
    },
  });
  return (await prisma.order.findUniqueOrThrow({
    where: { id: order.id },
    include: { lines: true, events: true },
  })) as OrderWithDetail;
}

/** The minimum frozen rulebook `documentInsufficiency` accepts. */
export const RULES_SNAPSHOT = {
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
      noteKey: null,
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
    rates: { standard: [{ key: "vat_it", percent: 22, compound: false, kind: "VAT" }] },
  },
  pricing: { priceListId: null, customerGroupKey: null, campaignKeys: [], baseCurrencyCode: "EUR" },
  workflowVersion: 1,
  couponCodes: [],
} as const;

/** Post a raw string to one of the `x-signature` surfaces. */
export function postSigned(
  app: FastifyInstance,
  url: string,
  raw: string,
  signature: string | undefined,
) {
  return app.inject({
    method: "POST",
    url,
    headers: {
      "content-type": "application/json",
      ...(signature === undefined ? {} : { "x-signature": signature }),
    },
    payload: raw,
  });
}

/** Post a raw string to the Stripe surface. */
export function postStripe(app: FastifyInstance, raw: string, signature?: string) {
  return app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: {
      "content-type": "application/json",
      ...(signature === undefined ? {} : { "stripe-signature": signature }),
    },
    payload: raw,
  });
}

/**
 * A verified Stripe event, ready to send.
 *
 * A `payment_intent.succeeded` says what Stripe received, as Stripe's does:
 * the whole of `pendingOrder`'s total unless the test says otherwise. A
 * confirmation is compared with what was owed before anything settles
 * (M81 T81.8, D81.6), so an event that named no amount would settle nothing.
 */
export function stripeEvent(id: string, type: string, object: Record<string, unknown>): string {
  const said =
    type === "payment_intent.succeeded"
      ? { amount_received: 12000, currency: "eur", ...object }
      : object;
  return JSON.stringify({ id, type, data: { object: said } });
}
