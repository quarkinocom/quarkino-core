import { prisma } from "../db.js";
import { uid, type RowFactoryKit } from "./kit.js";

/** The rows of the payments module that carry an organisation of their own (#222). */
export const PAYMENTS_ROW_FACTORIES: RowFactoryKit = {
  PaymentTransaction: (organizationId) =>
    prisma.paymentTransaction.create({
      data: {
        organizationId,
        providerKey: "offline",
        amountMinor: 100,
        currencyCode: "EUR",
        relatedType: "order",
        relatedId: uid(),
      },
    }),
};
