import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { prisma } from "../../helpers/db.js";
import { shippingFixture } from "../../fixtures/shipping.js";

/**
 * Shared fixtures for the checkout bundle (M30 T30.20).
 *
 * Local to the area rather than in `test/helpers/`, which a lane session may
 * not touch (`parallel-sessions` rule 3).
 *
 * The recipe deliberately mirrors `test/integration/checkout.test.ts` — a
 * second way of building a shop drifts from the first, and the day it does one
 * suite is testing a shop that cannot exist.
 */

export const ADDRESS = {
  address1: "Via Roma 1",
  city: "Rome",
  zip: "00100",
  countryCode: "IT",
} as const;

export interface Shop {
  homeMethodId: string;
  pickupMethodId: string;
}

/** Countries, shipping methods and the order workflow — everything a checkout needs. */
export async function seedShop(): Promise<Shop> {
  // Without a Currency row the order's money resolves to the ISO "no currency"
  // code XXX and every figure on it is meaningless. Seeded here so a money
  // assertion in this area is about the shop rather than about the fixture.
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "\u20ac", minorUnit: 2, isDefault: true },
  });
  await prisma.country.createMany({
    data: [
      { code: "IT", name: "Italy", isEu: true },
      { code: "US", name: "United States", isEu: false },
    ],
  });
  const { methods } = await shippingFixture();
  return { homeMethodId: methods.express, pickupMethodId: methods.pickup };
}

/** A commerce setting, e.g. `checkout_guest_enabled`. */
export async function setSetting(key: string, value: boolean | number | string): Promise<void> {
  const type =
    typeof value === "boolean" ? "BOOLEAN" : typeof value === "number" ? "NUMBER" : "TEXT";
  await prisma.setting.upsert({
    where: { key },
    update: { value: value as never },
    create: { key, group: "commerce", label: key, type, value: value as never },
  });
}

export async function makeProduct(
  slug: string,
  priceCents: number,
  availability = "in_stock",
): Promise<{ id: string }> {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      status: "PUBLISHED",
      data: { price_cents: priceCents, availability, reference: `REF-${slug}` },
    },
  });
}

export function cartCookie(res: LightMyRequestResponse): string {
  const cookie = res.cookies.find((c) => c.name === "cart_token");
  return cookie ? `cart_token=${cookie.value}` : "";
}

/** A guest cart holding one fresh product. */
export async function guestCartWith(
  app: FastifyInstance,
  slug: string,
  priceCents = 120_000,
): Promise<{ cookie: string; productId: string }> {
  const product = await makeProduct(slug, priceCents);
  const start = await app.inject({ method: "GET", url: "/cart" });
  const cookie = cartCookie(start);
  await app.inject({
    method: "POST",
    url: "/cart/lines",
    headers: { cookie },
    payload: { productId: product.id },
  });
  return { cookie, productId: product.id };
}

/** An offline (bank transfer) payment method, created through the admin door. */
export async function makeOfflineMethod(
  app: FastifyInstance,
  adminCookie: string,
  key = "bank",
): Promise<void> {
  const res = await app.inject({
    method: "POST",
    url: "/admin/payments/methods",
    headers: { cookie: adminCookie },
    payload: {
      key,
      title: "Bank transfer",
      description: "Wire to IBAN IT00 0000, then submit the receipt.",
      providerKey: "offline",
      isOffline: true,
      currencyCodes: ["EUR"],
    },
  });
  if (res.statusCode !== 201) {
    throw new Error(
      `could not create the offline method: ${res.statusCode} ${res.body.slice(0, 200)}`,
    );
  }
}

export interface OrderBody {
  order: {
    id: string;
    number?: string;
    email: string | null;
    status: string;
    totalMinor?: number;
  };
}

/**
 * Runs a guest checkout end to end and returns the created order.
 *
 * 🔴 Guest checkout is OFF by default (`checkout_guest_enabled`), so this turns
 * it on. A fixture that forgets gets a 403 that looks nothing like the refusal
 * the ownership scenarios are about, which is at least a loud failure — unlike
 * the wallet area, where the two 404s are indistinguishable.
 */
export async function guestCheckout(
  app: FastifyInstance,
  shop: Shop,
  slug: string,
  email = `${slug}@example.com`,
): Promise<{ orderId: string; cookie: string; response: LightMyRequestResponse }> {
  const { cookie } = await guestCartWith(app, slug);
  const response = await app.inject({
    method: "POST",
    url: "/checkout",
    headers: { cookie },
    payload: {
      shippingMethodId: shop.homeMethodId,
      address: ADDRESS,
      email,
      consentAccepted: true,
    },
  });
  const body = response.json() as OrderBody;
  return { orderId: body.order?.id ?? "", cookie, response };
}
