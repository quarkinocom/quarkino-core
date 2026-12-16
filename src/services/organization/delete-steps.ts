import type { Prisma } from "../../generated/prisma/client.js";
import { composedDerived } from "../../modules/composed.js";

/**
 * What a unit does when an organisation is deleted, inside the transaction
 * that deletes it (M76 T76.2).
 *
 * Deleting an organisation cascades: 35 relations are `onDelete: Cascade`, so
 * the database removes the organisation's rows in every unit's tables without
 * asking. A step is for what must NOT simply go with them: content retires the
 * keys of the short links that cascade away, so a printed code can never be
 * taken by whoever comes next (#1124). The kernel runs the steps; it does not
 * know what any of them keeps.
 *
 * Not a "cascade": the database cascades, and a step keeps what must outlive
 * it. The slot is named for its entries, as every slot is (`reminderScanners`,
 * `orderEffects`); the contract is when a step runs, as with Django's
 * `pre_delete` signal and Rails' `before_destroy` callback: before the row goes,
 * in the same transaction, so a step's write commits or rolls back with the
 * delete. A step that throws rolls the delete back.
 */
export interface OrganizationDeleteStep {
  /** `<unit>.<name>`, unique across every unit: what the step keeps. */
  readonly key: string;
  readonly description: string;
  run(tx: Prisma.TransactionClient, organizationId: string): Promise<void>;
}

const KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export function defineOrganizationDeleteStep(step: OrganizationDeleteStep): OrganizationDeleteStep {
  const name = `Organisation delete step "${String(step?.key)}"`;
  if (typeof step?.key !== "string" || !KEY.test(step.key)) {
    throw new Error(`${name}: its key must be <unit>.<name>, in snake case.`);
  }
  if (typeof step.description !== "string" || step.description.trim() === "") {
    throw new Error(`${name} has no description.`);
  }
  if (typeof step.run !== "function") throw new Error(`${name} has nothing to run.`);
  return Object.freeze({ ...step });
}

const STEPS = composedDerived<OrganizationDeleteStep, readonly OrganizationDeleteStep[]>(
  "organizationDeleteSteps",
  (entries) => entries,
);

/**
 * The steps to run before an organisation is deleted: every unit's the process
 * KNOWS, enabled or not, in composition order (M76 D76.4's known units). A
 * module that is off still has its tables, and its rows cascade with the
 * organisation all the same: its step is what keeps their keys from being
 * reused while it is off. Refused where nothing is composed.
 */
export function organizationDeleteSteps(): readonly OrganizationDeleteStep[] {
  return STEPS.every;
}
