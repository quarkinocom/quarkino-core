import { composedDerived } from "../../modules/composed.js";

/**
 * What a unit takes away before a fiscal document goes, when a postponed
 * erasure of it is carried out (`deferred-erasure.service.ts`, B8).
 *
 * The kernel deletes the document and its lines. A step is for what a unit
 * made from the document and keeps elsewhere: commerce's rendered pages, whose
 * files hold the buyer's name and whose rows hold the document by a RESTRICT
 * key.
 *
 * A step runs before the transaction that deletes the document, because a file
 * cannot be rolled back with it. The delete can still fail after the step, and
 * a step that throws leaves the request pending; either way the next run calls
 * it again for the same document, so it must be safe to repeat and must take
 * away only what can be made again from the document.
 */
export interface ErasureDischargeStep {
  /** `<unit>.<name>`, unique across every unit: what the step takes away. */
  readonly key: string;
  readonly description: string;
  run(legalDocumentId: string): Promise<void>;
}

const KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export function defineErasureDischargeStep(step: ErasureDischargeStep): ErasureDischargeStep {
  const name = `Erasure discharge step "${String(step?.key)}"`;
  if (typeof step?.key !== "string" || !KEY.test(step.key)) {
    throw new Error(`${name}: its key must be <unit>.<name>, in snake case.`);
  }
  if (typeof step.description !== "string" || step.description.trim() === "") {
    throw new Error(`${name} has no description.`);
  }
  if (typeof step.run !== "function") throw new Error(`${name} has nothing to run.`);
  return Object.freeze({ ...step });
}

const STEPS = composedDerived<ErasureDischargeStep, readonly ErasureDischargeStep[]>(
  "erasureDischargeSteps",
  (entries) => entries,
);

/**
 * The steps to run before a document goes: every unit's the process KNOWS,
 * enabled or not, in composition order (M76 D76.4's known units). A module
 * that is off still has its tables and its files, and the person's request
 * comes due all the same. Refused where nothing is composed.
 */
export function erasureDischargeSteps(): readonly ErasureDischargeStep[] {
  return STEPS.every;
}
