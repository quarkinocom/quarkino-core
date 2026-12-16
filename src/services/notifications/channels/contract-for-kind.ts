import { CONTRACT_FOR_KIND, type RenderContract } from "../render/contracts.js";
import type { ChannelKind } from "./kinds.js";

/**
 * What a kind's template is authored AS (M41 T41.1d).
 *
 * A kind may have providers speaking more than one contract — `sms` covers a
 * free-text gateway and a pattern-approved one, and both are legitimate SMS. So
 * the template row carries BOTH: the copy a free-text gateway sends, and the
 * provider-side reference plus argument order a pattern gateway needs. Which
 * one is used is decided by the channel that actually carries the message, at
 * send time, and that is why the render is per contract rather than per kind.
 *
 * These two helpers are what the admin surface asks: which editor to show, and
 * whether to show the pattern fields at all.
 */

/** The contract the kind's copy is authored in. */
export function contractForKind(kind: ChannelKind): RenderContract {
  return CONTRACT_FOR_KIND[kind][0]!;
}

/** May a channel of this kind be pattern-approved, needing a reference? */
export function kindSupportsPattern(kind: ChannelKind): boolean {
  return CONTRACT_FOR_KIND[kind].includes("pattern");
}
