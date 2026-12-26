import { parseEffectKey } from "./effect-registry.js";
import type { ResolvedOrderTransition } from "./types.js";

/**
 * The notice a shipped move gives from the code, where its row names none (#69).
 *
 * 🔴 Not in the shipped workflow. A stored `post.notify:<event>` is read at boot
 * by whatever release runs on the database, and one that does not send the event
 * refuses to start (`stored-keys.ts`): an instance that upgraded and had to go
 * back could not. A notice an operator puts on the move is stored, and replaces
 * this one. Once the event is in the oldest release an instance may go back to,
 * the row may name it.
 */
const ANNOUNCED: Readonly<Record<string, string>> = {
  refund: "post.notify:order.refunded",
};

/** A move's post-effects: what its row names, and the notice the code gives it. */
export function postEffectKeysOf(
  transition: Pick<ResolvedOrderTransition, "key" | "postEffectKeys">,
): readonly string[] {
  const announced = ANNOUNCED[transition.key];
  const names = transition.postEffectKeys.some((k) => parseEffectKey(k).key === "post.notify");
  return announced && !names
    ? [...transition.postEffectKeys, announced]
    : transition.postEffectKeys;
}
