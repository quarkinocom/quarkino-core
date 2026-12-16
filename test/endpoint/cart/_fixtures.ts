import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";
import { prisma } from "../../helpers/db.js";
import { bustCurrencyCache } from "../../../src/services/currency/currency.service.js";
import { bustSaleRules } from "../../../src/services/commerce/sale-rules/resolve.js";
import { bustFeatureStatesCache } from "../../../src/lib/cache/feature-flags-cache.js";

/**
 * Shared fixtures for the cart bundle (M30 T30.12).
 *
 * Local to the area rather than in `test/helpers/`, which a lane session may
 * not touch: a harness change mid-round invalidates every other lane's results
 * (`parallel-sessions` rule 3).
 *
 * Everything here builds the SAME shapes `test/integration/cart-api.test.ts`
 * builds, deliberately. Two fixture recipes for one domain drift apart, and the
 * day they do, one suite is testing a shop that cannot exist.
 */

/** A cart response body, as the schema declares it. */
export interface CartBody {
  cart: {
    id: string;
    giftPackaging: boolean;
    /** Whether anything in the basket has to be SENT somewhere (#840). */
    requiresShipping: boolean;
    note: string | null;
    lines: {
      productId: string;
      title: string;
      slug: string;
      unitPriceMinor: number;
      compareAtMinor: number | null;
      onSale: boolean;
      availability: string;
    }[];
    removed: { productEntryId: string; reason: string }[];
    repriced: { productEntryId: string; fromMinor: number; toMinor: number }[];
    coupons: {
      code: string;
      description: string | null;
      discountMinor: number;
      freeShipping: boolean;
    }[];
    couponsDropped: { code: string | null; reason: string }[];
    money: {
      currency: { code: string; minorUnit: number; symbol: string; symbolPosition: string };
      subtotalMinor: number;
      chargesMinor: number;
      discountMinor: number;
      totalMinor: number;
      netMinor: number;
      giftPackaging?: number;
      tax: {
        totalMinor: number;
        exemptAmountMinor?: number;
        zeroRatedReason?: string;
        breakdown: { key: string; label: string; percent: number; amountMinor: number }[];
      } | null;
    };
  };
}

/** Everything a cart read needs before it can price anything. */
export async function seedShop(): Promise<void> {
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  const standard = await prisma.taxClass.create({
    data: { key: "standard", name: "Standard", isDefault: true },
  });
  const world = await prisma.taxZone.create({
    data: { key: "world", name: "Everywhere", isDefault: true },
  });
  await prisma.taxRate.create({
    data: {
      taxClassId: standard.id,
      taxZoneId: world.id,
      name: "IT 22%",
      components: [{ key: "vat", label: "VAT", percent: 22 }],
      validFrom: new Date("2020-01-01T00:00:00.000Z"),
    },
  });
  await bustCurrencyCache();
}

/**
 * Replaces the default tax rate with one of a different percentage.
 *
 * The vehicle for AC 5: a cart read under a different tax rule must return a
 * different tax component. It rewrites the RATE rather than the price, so a
 * total that moved can only have moved through the tax resolver.
 */
export async function setVatPercent(percent: number, label = "VAT"): Promise<void> {
  await prisma.taxRate.updateMany({
    data: { components: [{ key: "vat", label, percent }] },
  });
  await bustCurrencyCache();
}

/** Set a shop rule on the product type and drop the cached bundle. */
export async function setSaleRule(values: Prisma.InputJsonObject): Promise<void> {
  await productType();
  await prisma.contentType.update({
    where: { key: "product" },
    data: { config: { sale: { enabled: true, values } } },
  });
  await bustSaleRules();
}

/**
 * Writes a GLOBAL commerce setting.
 *
 * 🔴 Not the same lever as {@link setSaleRule}, and the difference is the whole
 * reason this exists. `reserveCart` calls `getReservationConfig()` with **no
 * type key**, and `resolveSaleRules(undefined)` never reads a content type's
 * config at all — so a reservation rule written on the product type does not
 * reach the cart. The legacy global Setting row does. Written the other way
 * first, and the reserve went on succeeding with reservations "off", which
 * reads exactly like a missing guard.
 */
export async function setCommerceSetting(
  key: string,
  type: "BOOLEAN" | "NUMBER" | "TEXT",
  value: unknown,
): Promise<void> {
  await prisma.setting.upsert({
    where: { key },
    update: { value: value as never },
    create: { key, group: "commerce", label: key, type, value: value as never },
  });
  await bustSaleRules();
}

/**
 * 🔴 The flag map is cached and only the service's own write path busts it, so
 * a raw upsert lands UNDERNEATH the cache and the next read still sees the old
 * value. The bust is the reason this is a function and not two lines at the
 * call site.
 */
export async function setFeature(key: string, enabled: boolean): Promise<void> {
  await prisma.featureFlag.upsert({
    where: { key },
    update: { enabled },
    create: { key, enabled },
  });
  await bustFeatureStatesCache();
}

export async function productType(): Promise<string> {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  return type.id;
}

/** A published, in-stock, priced product — the thing a cart can hold. */
export async function makeProduct(
  slug: string,
  priceCents: number,
  availability = "in_stock",
): Promise<{ id: string }> {
  const contentTypeId = await productType();
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: slug,
      slug,
      status: "PUBLISHED",
      data: { price_cents: priceCents, availability },
    },
  });
}

/** The `cart_token` cookie a response set, in `Cookie:` header form. */
export function cartCookie(res: LightMyRequestResponse): string {
  const cookie = res.cookies.find((c) => c.name === "cart_token");
  return cookie ? `cart_token=${cookie.value}` : "";
}

/** The raw `Set-Cookie` line for `cart_token`, for attribute assertions. */
export function cartSetCookieHeader(res: LightMyRequestResponse): string {
  const raw = res.headers["set-cookie"];
  const lines = Array.isArray(raw) ? raw : raw === undefined ? [] : [String(raw)];
  return lines.find((line) => line.startsWith("cart_token=")) ?? "";
}

/** Opens a fresh guest cart and returns its cookie. */
export async function openGuestCart(app: FastifyInstance): Promise<string> {
  const res = await app.inject({ method: "GET", url: "/cart" });
  return cartCookie(res);
}

/** Adds a line to the cart identified by `cookie`. */
export function addLine(
  app: FastifyInstance,
  cookie: string,
  productId: string,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "POST",
    url: "/cart/lines",
    headers: { cookie },
    payload: { productId },
  });
}

/** Reads the cart identified by `cookie`. */
export function readCart(
  app: FastifyInstance,
  cookie: string,
  query = "",
): Promise<LightMyRequestResponse> {
  return app.inject({ method: "GET", url: `/cart${query}`, headers: { cookie } });
}

/** A guest cart holding one product at `priceCents`. */
export async function cartWith(
  app: FastifyInstance,
  slug: string,
  priceCents: number,
): Promise<{ cookie: string; productId: string }> {
  const product = await makeProduct(slug, priceCents);
  const cookie = await openGuestCart(app);
  await addLine(app, cookie, product.id);
  return { cookie, productId: product.id };
}
