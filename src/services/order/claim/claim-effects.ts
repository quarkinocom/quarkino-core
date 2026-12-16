import {
  assertEffectDefinition,
  createEffectRegistry,
  type EffectRegistry,
} from "../../workflow/effect-registry.js";
import { claimEffects } from "./effects.js";
import type { ClaimEffectContext, GuardOutcome } from "./claim-types.js";

/**
 * The claim-effect registry (M40 T40.1a) — the code half of the return process.
 *
 * One instance of the shared registry in `services/workflow/effect-registry.ts`,
 * over the CLAIM context. The order workflow has the other. That sharing is the
 * point: #72 names "a second state machine built beside the first" as the
 * architectural mistake to avoid, and the way to avoid it is to have one
 * mechanism instantiated twice rather than two mechanisms that look alike.
 *
 * What is not shared is the context type, and that is deliberate — it is what
 * stops a claim effect being wired onto an order transition by a typo, at
 * compile time rather than at run time.
 */

export type ClaimEffectKind = "guard" | "pre" | "effect" | "post";

export interface ClaimEffectDefinition {
  key: string;
  kind: ClaimEffectKind;
  description: string;
  run(ctx: ClaimEffectContext, arg?: string): Promise<GuardOutcome | void>;
}

const registry: EffectRegistry<ClaimEffectContext> = createEffectRegistry(
  "claim",
  "claimEffects",
  () => claimEffects,
);

/**
 * A handler, held to the key grammar. Registers nothing (M72 T72.4): commerce
 * contributes the core's list (`effects.ts`), and a module its own.
 */
export function defineClaimEffect(definition: ClaimEffectDefinition): ClaimEffectDefinition {
  return assertEffectDefinition("claim", definition);
}

export function getClaimEffect(reference: string): ClaimEffectDefinition | undefined {
  return registry.get(reference);
}

/** Every registered handler, optionally of one kind — the admin's picker. */
export function listClaimEffects(kind?: ClaimEffectKind): ClaimEffectDefinition[] {
  return registry.list(kind);
}

/**
 * The keys in `references` that name nothing, and the ones whose handler is of
 * the wrong kind for the slot they were put in — both refused at SAVE time, so
 * a transition never fails halfway through because a key was a typo.
 */
export function invalidClaimEffectKeys(references: string[], expected: ClaimEffectKind): string[] {
  return registry.invalidKeys(references, expected);
}

/** `invalidClaimEffectKeys` against every effect the code defines: the shipped graph's check. */
export function invalidDefinedClaimEffectKeys(
  references: string[],
  expected: ClaimEffectKind,
): string[] {
  return registry.invalidDefinedKeys(references, expected);
}
