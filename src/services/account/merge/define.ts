import type { Prisma } from "../../../generated/prisma/client.js";
import { ConflictError, ForbiddenError } from "../../../utils/app-error.js";

/**
 * The words a merge of two accounts is written in (M81 T81.12, D81.10): what a
 * model says a merge does to its rows, and a step a unit contributes.
 *
 * Types and two refusals, importing no registry: a model's declaration and a
 * unit's step are both written with these, and neither may import what reads
 * them back.
 */

/**
 * What a merge does to the columns of a model that name a user.
 *
 * - `moves`: the row is the person's, and is re-pointed at the surviving
 *   account in one statement the kernel writes.
 * - `stays`: the row is the history of what the absorbed account did (a login
 *   attempt, an audit entry, an act of an operator), and is left with it.
 * - `{ step }`: a merge step handles it, named by its key: a row that can clash
 *   with the survivor's, or that is worth something.
 * - `not_personal`: the column looks like a user's and is not one.
 */
export type MergeDecision = "moves" | "stays" | "not_personal" | { readonly step: string };

/** What a model declares of a merge, as the plan reads it. */
export interface ModelMerge {
  readonly merge: MergeDecision;
  /** Why, wherever the answer is not `moves`. */
  readonly because?: string;
  /**
   * The columns `moves` re-points, where they are not the one column the
   * model's personal-data link names: an order names its buyer and the person
   * who referred them.
   */
  readonly columns?: readonly string[];
}

export interface MergeContext {
  readonly fromUserId: string;
  readonly intoUserId: string;
}

/**
 * What a step says it did, for the audit entry of the merge: counts and keys,
 * never a person's data (an identifier, a subject, an address).
 */
export type MergeStepNote = Readonly<Record<string, string | number | boolean | readonly string[]>>;

/**
 * One unit's part of a merge. It runs inside the merge's transaction, after
 * both accounts are locked; whatever it throws undoes the whole merge.
 *
 * 🔒 A step writes through `tx` and nothing else. A write on another
 * connection is not undone when a later step refuses, and waits on the locks
 * this transaction holds.
 */
export interface AccountMergeStep {
  /** `<unit>.<name>`, keyed for the unit that contributes it. */
  readonly key: string;
  /** Lower runs first. Steps of one order run by key. */
  readonly order: number;
  run(tx: Prisma.TransactionClient, context: MergeContext): Promise<MergeStepNote | void>;
}

const STEP_KEY = /^[a-z][a-z0-9_]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9_]*$/;

export function assertAccountMergeStep(step: AccountMergeStep): void {
  const name = `Account merge step "${String(step?.key)}"`;
  if (typeof step?.key !== "string" || !STEP_KEY.test(step.key)) {
    throw new Error(`${name}: its key is \`<unit>.<name>\`, lower case, as wallet.balances.`);
  }
  if (!Number.isInteger(step.order) || step.order < 0) {
    throw new Error(`${name}: \`order\` is a whole number, and the lower runs first.`);
  }
  if (typeof step.run !== "function") {
    throw new Error(`${name}: \`run\` is what it does to the two accounts, inside the merge.`);
  }
}

/** A merge step, for a unit's `accountMergeSteps`. */
export function defineAccountMergeStep(step: AccountMergeStep): AccountMergeStep {
  assertAccountMergeStep(step);
  return Object.freeze({ ...step });
}

/** The unit a step's key names. */
export const mergeStepUnit = (key: string): string => key.slice(0, key.indexOf("."));

export function isStepDecision(decision: MergeDecision): decision is { readonly step: string } {
  return typeof decision === "object" && decision !== null;
}

/**
 * The merge cannot run while something stands in its way that somebody can
 * clear: a hold on a balance, a frozen wallet. Nothing was changed; the same
 * merge may be asked again.
 */
export function mergeBlocked(reason: string): ConflictError {
  return new ConflictError({ messageKey: "account.merge_blocked", params: { reason } });
}

/** These two accounts are never merged: one is an administrator's, or is closed. */
export function mergeRefused(reason: string): ForbiddenError {
  return new ForbiddenError({ messageKey: "account.merge_refused", params: { reason } });
}
