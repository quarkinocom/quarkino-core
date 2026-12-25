import { deleteIfPresent } from "../../database/claim.js";
import { prisma } from "../../database/prisma.js";
import { whereForOrg, type OrgScope } from "../../services/authz/scope.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * The shop's gift wrapping: the options, their prices per currency, and the one
 * a basket chose. Only this file touches the three tables.
 */

const withPrices = {
  prices: { orderBy: { currencyCode: "asc" } },
} satisfies Prisma.GiftPackagingOptionInclude;

export type GiftPackagingOptionWithPrices = Prisma.GiftPackagingOptionGetPayload<{
  include: typeof withPrices;
}>;

export interface GiftPackagingPriceInput {
  currencyCode: string;
  amountMinor: number;
}

export interface GiftPackagingOptionData {
  key: string;
  name: string;
  nameKey: string | null;
  imageAssetId: string | null;
  isActive: boolean;
  position: number;
}

/** Every option an operator's reach covers, in the order a storefront offers them. */
export function listGiftPackagingOptions(
  scope: OrgScope,
  organizationId: string,
): Promise<GiftPackagingOptionWithPrices[]> {
  return prisma.giftPackagingOption.findMany({
    where: whereForOrg(scope, organizationId),
    include: withPrices,
    orderBy: [{ position: "asc" }, { key: "asc" }],
  });
}

/** One option by id, within the operator's reach. */
export function findGiftPackagingOption(
  id: string,
  scope: OrgScope,
  organizationId: string,
): Promise<GiftPackagingOptionWithPrices | null> {
  return prisma.giftPackagingOption.findFirst({
    where: { id, ...whereForOrg(scope, organizationId) },
    include: withPrices,
  });
}

export function giftPackagingKeyTaken(
  organizationId: string,
  key: string,
  exceptId?: string,
): Promise<boolean> {
  return prisma.giftPackagingOption
    .count({ where: { organizationId, key, ...(exceptId ? { id: { not: exceptId } } : {}) } })
    .then((count) => count > 0);
}

export function createGiftPackagingOption(
  organizationId: string,
  data: GiftPackagingOptionData,
  prices: readonly GiftPackagingPriceInput[],
): Promise<GiftPackagingOptionWithPrices> {
  return prisma.giftPackagingOption.create({
    data: { organizationId, ...data, prices: { create: prices.map((price) => ({ ...price })) } },
    include: withPrices,
  });
}

/**
 * Changes an option; `prices`, when given, replaces every price it had, in one
 * transaction, so a basket never reads half the old list and half the new.
 */
export function updateGiftPackagingOption(
  id: string,
  data: Partial<GiftPackagingOptionData>,
  prices?: readonly GiftPackagingPriceInput[],
): Promise<GiftPackagingOptionWithPrices> {
  return prisma.$transaction(async (tx) => {
    if (prices) {
      await tx.giftPackagingPrice.deleteMany({ where: { optionId: id } });
      if (prices.length > 0) {
        await tx.giftPackagingPrice.createMany({
          data: prices.map((price) => ({ optionId: id, ...price })),
        });
      }
    }
    return tx.giftPackagingOption.update({ where: { id }, data, include: withPrices });
  });
}

/** Removes an option, its prices and every basket's choice of it (they cascade). */
/**
 * Deletes an option, and turns the wrapping off in the baskets that chose it.
 *
 * 🔴 The choice rows cascade away with the option; a basket left with its flag
 * on and no choice would read as "wrap it, in the first option offered", and
 * be charged for a wrapping nobody chose. So the flag goes in the same
 * transaction, before the rows that say which baskets they were.
 */
export function deleteGiftPackagingOption(id: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.cart.updateMany({
      where: { giftPackagingChoice: { some: { optionId: id } } },
      data: { giftPackaging: false },
    });
    // False for the loser of two concurrent deletes, never a P2025.
    return deleteIfPresent(tx.giftPackagingOption, { id });
  });
}

/**
 * The options a basket in this organisation and currency is offered: active,
 * and with a price in that currency. One query; the price list holds the one
 * price that applies.
 */
export function listOfferedGiftPackaging(
  organizationId: string,
  currencyCode: string,
): Promise<GiftPackagingOptionWithPrices[]> {
  return prisma.giftPackagingOption.findMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      isActive: true,
      prices: { some: { currencyCode } },
    },
    include: { prices: { where: { currencyCode } } },
    orderBy: [{ position: "asc" }, { key: "asc" }],
  });
}

/** Which option a basket chose, or null when it chose none by key. */
export async function findCartGiftPackagingChoice(cartId: string): Promise<string | null> {
  const choice = await prisma.cartGiftPackaging.findUnique({
    where: { cartId_scope: { cartId, scope: "cart" } },
    select: { optionId: true },
  });
  return choice?.optionId ?? null;
}

/** Sets which option a basket chose, or clears it with null. */
export async function setCartGiftPackagingChoice(
  cartId: string,
  optionId: string | null,
): Promise<void> {
  if (optionId === null) {
    await prisma.cartGiftPackaging.deleteMany({ where: { cartId, scope: "cart" } });
    return;
  }
  await prisma.cartGiftPackaging.upsert({
    where: { cartId_scope: { cartId, scope: "cart" } },
    create: { cartId, scope: "cart", optionId },
    update: { optionId },
  });
}
