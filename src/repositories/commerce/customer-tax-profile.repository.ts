import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/** Persistence for a buyer's tax status (M29 T29.8). */

export interface CustomerTaxProfileWrite {
  isBusiness?: boolean;
  businessName?: string | null;
  vatId?: string | null;
  vatIdCountry?: string | null;
  vatIdValid?: boolean | null;
  vatIdValidatedAt?: Date | null;
  vatIdValidationSource?: string | null;
  vatIdRegisteredName?: string | null;
  vatIdConfirmationNote?: string | null;
  taxExempt?: boolean;
  exemptionReference?: string | null;
  exemptionValidUntil?: Date | null;
  exemptionNote?: string | null;
}

export function findCustomerTaxProfile(userId: string) {
  return prisma.customerTaxProfile.findUnique({ where: { userId } });
}

/** Create or replace a buyer's profile; the whole record is written at once. */
export function upsertCustomerTaxProfile(userId: string, data: CustomerTaxProfileWrite) {
  return prisma.customerTaxProfile.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}

export function deleteCustomerTaxProfile(userId: string) {
  return prisma.customerTaxProfile.deleteMany({ where: { userId } });
}

/** Freeze the tax reasoning onto an order (T29.14 calls this at checkout). */
export function saveOrderTaxSnapshot(orderId: string, snapshot: Prisma.InputJsonValue) {
  return prisma.order.update({ where: { id: orderId }, data: { taxSnapshot: snapshot } });
}
