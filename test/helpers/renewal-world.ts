import { expect } from "vitest";
import { prisma, resetDatabase } from "./db.js";
import { composeFirstParty } from "./composition.js";
import {
  addTestPaymentProvider,
  removeTestPaymentProvider,
} from "../../src/services/payments/providers/registry.js";
import { authoriseMandate } from "../../src/services/membership/mandate.service.js";
import { createPlan, createPlanCategory } from "../../src/services/membership/plan.service.js";
import { activate } from "../../src/services/membership/subscription.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import type {
  MandateChargeOutcome,
  PaymentProvider,
} from "../../src/services/payments/providers/types.js";

export const DAY = 86_400_000;
export const NOW = new Date("2026-06-01T00:00:00Z");
export const actor = {
  id: "admin_1",
  organizationId: ROOT_ORGANIZATION_ID,
  orgScope: "own_org" as const,
};

/** What reached the fake gateway, and what it answers next. */
export const gateway: {
  outcome: MandateChargeOutcome | Error;
  charges: { idempotencyKey: string; amountMinor: number; currencyCode: string }[];
} = { outcome: { kind: "succeeded", providerRef: "pi_ok", status: "succeeded" }, charges: [] };

const fake: PaymentProvider = {
  key: "fake",
  label: "Fake gateway",
  startPayment: () =>
    Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
  refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
  supportsMandates: true,
  authoriseMandate: (input) =>
    Promise.resolve({
      providerToken: `pm_${input.reference}`,
      displayBrand: "visa",
      displayLast4: "4242",
      status: "succeeded",
    }),
  chargeMandate: (input) => {
    gateway.charges.push({
      idempotencyKey: input.idempotencyKey,
      amountMinor: input.amountMinor,
      currencyCode: input.currencyCode,
    });
    return gateway.outcome instanceof Error
      ? Promise.reject(gateway.outcome)
      : Promise.resolve(gateway.outcome);
  },
  revokeMandate: () => Promise.resolve(),
};

export function removeFakeGateway(): void {
  removeTestPaymentProvider("fake");
}

export interface RenewalWorld {
  planId: string;
  categoryId: string;
  productId: string;
  userId: string;
  mandateId: string;
  subscriptionId: string;
  endsAt: Date;
}

/**
 * A member whose monthly plan ended yesterday and who renews on a stored card:
 * the world every renewal test starts from.
 */
export async function buildRenewalWorld(
  options: { plan?: Record<string, unknown> } = {},
): Promise<RenewalWorld> {
  await composeFirstParty();
  await resetDatabase();
  gateway.charges = [];
  gateway.outcome = { kind: "succeeded", providerRef: "pi_ok", status: "succeeded" };
  addTestPaymentProvider(fake);

  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
  });
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const product = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Gold membership",
      slug: "gold-membership",
      status: "PUBLISHED",
      data: { price_cents: 12000, currency: "EUR", product_kind: "SERVICE" },
    },
  });
  const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
  const planId = (
    await createPlan(actor, {
      key: "gold",
      name: "Gold",
      categoryId,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 1,
      productEntryId: product.id,
      entitlements: ["content.read"],
      ...options.plan,
    } as never)
  ).plan.id;

  const userId = (await prisma.user.create({ data: { email: "a@example.com", firstName: "Ada" } }))
    .id;
  const authorised = await authoriseMandate({
    userId,
    providerKey: "fake",
    providerRef: "pi_present",
    reference: "ref-1",
    currencyCode: "EUR",
  });
  expect(authorised, "the fake offered no mandate to store").not.toBeNull();
  const mandateId = authorised!.mandate.id;

  const startsAt = new Date(NOW.getTime() - 31 * DAY);
  const sub = (await activate({ userId, planId, source: "PURCHASED", startsAt })).subscription;
  await prisma.subscription.update({
    where: { id: sub.id },
    data: { autoRenew: true, mandateId },
  });
  return {
    planId,
    categoryId,
    productId: product.id,
    userId,
    mandateId,
    subscriptionId: sub.id,
    endsAt: sub.endsAt!,
  };
}
