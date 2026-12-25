import type { Prisma } from "../../generated/prisma/client.js";
import { composedDerived } from "../../modules/composed.js";

/**
 * What a unit does when a person is erased, beyond what the personal-data map
 * says of its columns (#182 C12).
 *
 * The map nulls, blanks and deletes. It cannot close a person's open tickets,
 * revoke a credential that is not a column it can null, find a guest's rows
 * by an address the account PROVED, or delete a stored file. A step is for
 * that. It is not the deferred erasure's discharge step (`discharge-steps.ts`),
 * which runs when a fiscal document a legal obligation kept finally goes.
 *
 * ## When it runs
 *
 * Inside the erasure's transaction, BEFORE the map: the map is about to null
 * the column a step finds the person's rows by, and tombstone the address it
 * may match them on. Whatever it throws undoes the erasure. It writes through
 * `tx` and nothing else.
 *
 * What cannot be rolled back (a stored file, a realtime event, a write on
 * another connection) is the step's `settle`: a function it returns, called
 * once the erasure has committed, as the stored exports are removed only once
 * the erasure has gone through (F-172). A refused erasure settles nothing. A
 * settle that throws is logged and the erasure stands.
 */
export interface AccountErasureStep {
  /** `<unit>.<name>`, unique across every unit: what the step does. */
  readonly key: string;
  readonly description: string;
  run(tx: Prisma.TransactionClient, subject: ErasureStepSubject): Promise<ErasureSettle | void>;
}

/** Who is erased, as a step reads them: before the map has touched the account. */
export interface ErasureStepSubject {
  readonly id: string;
  /** As stored; null for an account without one. */
  readonly email: string | null;
  /**
   * The account's address when it PROVED it, else null (F-089): what the
   * kernel's erasure matches a guest's rows by. Only a proved address may reach
   * rows that name an address and no account: an operator can give an account
   * an address nobody confirmed, and erasing what a guest wrote with it would
   * erase somebody else's.
   */
  readonly verifiedEmail: string | null;
}

/** What a step leaves for after the commit. */
export type ErasureSettle = () => Promise<void>;

const KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export function defineAccountErasureStep(step: AccountErasureStep): AccountErasureStep {
  const name = `Account erasure step "${String(step?.key)}"`;
  if (typeof step?.key !== "string" || !KEY.test(step.key)) {
    throw new Error(`${name}: its key must be <unit>.<name>, in snake case.`);
  }
  if (typeof step.description !== "string" || step.description.trim() === "") {
    throw new Error(`${name} has no description.`);
  }
  if (typeof step.run !== "function") throw new Error(`${name} has nothing to run.`);
  return Object.freeze({ ...step });
}

const STEPS = composedDerived<AccountErasureStep, readonly AccountErasureStep[]>(
  "accountErasureSteps",
  (entries) => entries,
);

/**
 * The steps an erasure runs: every unit's the process KNOWS, enabled or not, in
 * composition order. A module that is off still holds the person's rows, and
 * the request is theirs all the same. Refused where nothing is composed.
 */
export function accountErasureSteps(): readonly AccountErasureStep[] {
  return STEPS.every;
}
