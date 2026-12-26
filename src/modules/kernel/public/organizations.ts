import type { Prisma } from "../../../generated/prisma/client.js";
import { defineDecoratable } from "../../../services/decoration/define.js";

/** An organisation whose row was just written, in the transaction that wrote it. */
export interface NewOrganization {
  readonly organizationId: string;
  readonly tx: Prisma.TransactionClient;
}

export type ProvisionOrganization = (organization: NewOrganization) => Promise<void>;

/**
 * What a new organisation is given, in the transaction that makes it (#348).
 * The reference data gives every organisation its rows at an install or an
 * upgrade; one made between two of them had none, and commerce refused its first
 * piece of stock for want of a stock location. The kernel gives it nothing. A
 * decorator calls what it wraps and writes with `tx` alone; its failure fails
 * the create, unlike an account's: an operator can press again, and an
 * organisation without its rows cannot be mended by anybody inside it.
 */
export const ORGANIZATION_PROVISION = defineDecoratable<ProvisionOrganization>({
  id: "kernel.organization.provision",
  since: "1.0.0",
  contractTest: "test/contract/organization-points.test.ts",
  description:
    "What a new organisation is given, in the transaction that creates it. The kernel gives it nothing; a module that keeps a record for every organisation writes it here, with the transaction it is handed. A throw refuses the create.",
});
