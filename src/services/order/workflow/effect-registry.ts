import {
  assertEffectDefinition,
  createEffectRegistry,
  parseEffectKey,
  type EffectRegistry,
} from "../../workflow/effect-registry.js";
import { orderEffects } from "./effects.js";
import type { OrderEffectDefinition, OrderEffectKind, OrderEffectContext } from "./types.js";

/**
 * The order-effect registry (M29 T29.13) — the code half of the workflow.
 *
 * A transition names its work by key (`effect.mark_pieces_sold`,
 * `post.notify:order.shipped`). This registry is the ONLY source of those
 * handlers, which is the security property that makes an editable workflow
 * safe: data selects behaviour from a closed set, and can never describe it.
 *
 * Keys may be **parameterised** with `key:argument` — `post.notify:order.shipped`
 * resolves the `post.notify` handler and hands it `order.shipped`. That keeps
 * one notification handler serving every event instead of one registry entry
 * per email.
 *
 * ## Since M40 this is one instance of a shared registry
 *
 * The mechanism moved to `services/workflow/effect-registry.ts` so the CLAIM
 * workflow could have the same one rather than a second engine beside it — the
 * architectural mistake #72 names. Nothing about the order workflow changed:
 * same keys, same validation, same closed set. What is not shared is the
 * CONTEXT type, and that is deliberate: it is what stops a claim effect being
 * wired onto an order transition by a typo.
 */

const registry: EffectRegistry<OrderEffectContext> = createEffectRegistry(
  "order",
  "orderEffects",
  () => orderEffects,
);

export { parseEffectKey };

/**
 * A handler, held to the key grammar. Registers nothing (M72 T72.4): commerce
 * contributes the core's list (`effects.ts`), and a module its own.
 */
export function defineOrderEffect(definition: OrderEffectDefinition): OrderEffectDefinition {
  return assertEffectDefinition("order", definition);
}

export function getOrderEffect(reference: string): OrderEffectDefinition | undefined {
  return registry.get(reference);
}

/** Every registered handler, optionally of one kind — the admin's picker. */
export function listOrderEffects(kind?: OrderEffectKind): OrderEffectDefinition[] {
  return registry.list(kind);
}

/**
 * The keys in `references` that name nothing, and the ones whose handler is of
 * the wrong kind for the slot they were put in. Both are configuration errors
 * the admin write path refuses — a transition must never fail halfway through
 * because a key was a typo.
 */
export function invalidEffectKeys(references: string[], expected: OrderEffectKind): string[] {
  return registry.invalidKeys(references, expected);
}

/** `invalidEffectKeys` against every effect the code defines: the shipped graph's check. */
export function invalidDefinedEffectKeys(
  references: string[],
  expected: OrderEffectKind,
): string[] {
  return registry.invalidDefinedKeys(references, expected);
}

/**
 * The same question in two parts: what names nothing, and what is in the wrong
 * list (#700). See `classifyKeys` on the shared registry.
 */
export function classifyEffectKeys(
  references: string[],
  expected: OrderEffectKind,
): { unknown: string[]; misplaced: { reference: string; actual: OrderEffectKind }[] } {
  return registry.classifyKeys(references, expected);
}

/**
 * Test seam: a handler every composition resolves, where `defineOrderEffect`'s
 * would resolve only where no app composed its modules (M72 T72.3).
 */
export function defineOrderEffectForTest(definition: OrderEffectDefinition): OrderEffectDefinition {
  return registry.defineForTest(definition);
}
