/**
 * What a membership can unlock (M48 T48.2a).
 *
 * #114's argument, stated exactly: a gate checked in four places is a gate with
 * four bugs. This file is the first half of the answer — the closed set of
 * things a plan may confer. The second half is `entitlement.service.ts`, which
 * decides whether a given person holds one.
 *
 * ## Why the keys are code and not rows
 *
 * An operator can invent a plan, a category and a price. They cannot invent an
 * entitlement, because an entitlement is only meaningful if some read path
 * enforces it — and read paths are code. A key with no enforcement behind it is
 * a plan that promises something the server never checks, which is the failure
 * this milestone exists to prevent. So the set is declared here, a plan
 * referencing an unknown key is refused at save (T48.1a AC3), and
 * `test/unit/entitlement-registry.test.ts` refuses a duplicate at boot.
 *
 * ## The initial set is the surfaces T48.2b gates, not a wish list
 *
 * T48.0a asked for "the initial entitlement list — what a membership actually
 * unlocks", and the answer is taken from this milestone's own scope rather than
 * invented beside it: T48.2b enumerates content entry visibility, field
 * visibility, media and album downloads, catalogue visibility and early access,
 * and there is one key per surface. A seventh key would mean a seventh gate,
 * and adding one is a change to this file AND to the path that enforces it —
 * which is the coupling that keeps the two from drifting apart.
 */

/** The surface a key is enforced on — the read path that must check it. */
export type EntitlementSurface = "content" | "media" | "catalog" | "fulfilment";

export interface EntitlementDefinition {
  /** The stable key a plan confers and a gated record requires. */
  readonly key: string;
  /** Which read path enforces it. Reported to the panel, so a plan can say where it applies. */
  readonly surface: EntitlementSurface;
  /**
   * What holding it actually lets somebody do. Required, and phrased for the
   * operator choosing it on a plan rather than for the developer who added it —
   * this string is what makes a plan's promise legible before it is sold.
   */
  readonly description: string;
}

/**
 * The declared entitlements, keyed by their own key.
 *
 * Ordered by surface rather than alphabetically, because the panel groups them
 * that way and an operator building a plan thinks "what does this unlock",
 * never "what begins with c".
 */
export const ENTITLEMENTS: Readonly<Record<string, EntitlementDefinition>> = {
  // --- content (T48.2b) -----------------------------------------------------
  "content.read": {
    key: "content.read",
    surface: "content",
    description: "Read content entries and fields marked members-only.",
  },
  // Separate from `content.read`, and deliberately so: early access is a
  // TIMING privilege over content that becomes public anyway, which is a
  // different thing to sell from content that never does. A plan may grant
  // either without the other.
  "content.early_access": {
    key: "content.early_access",
    surface: "content",
    description: "See entries during their early-access window, before they open to everyone.",
  },

  // --- media (T48.2b) -------------------------------------------------------
  "media.download": {
    key: "media.download",
    surface: "media",
    description: "Download gated media and attachments.",
  },
  // The M18 album tier, which is the one gate that already existed before this
  // milestone and meant nothing (`config.access = members`). It keeps its own
  // key rather than folding into `media.download`: an album is a curated set
  // sold as a set, and an instance may well gate albums without gating every
  // loose attachment.
  "album.download": {
    key: "album.download",
    surface: "media",
    description: "Download albums whose access tier is members-only.",
  },

  // --- catalogue (T48.2b) ---------------------------------------------------
  "catalog.view": {
    key: "catalog.view",
    surface: "catalog",
    description: "See catalogue entries restricted to members.",
  },

  // --- fulfilment (M63 T63.5, #526) -----------------------------------------
  //
  // The fourth surface, and the first that reaches something PHYSICAL. The
  // header above says a seventh key would mean a seventh gate; these two are
  // the sixth and seventh, and D63.6 makes the coupling explicit — each landed
  // in the same commit as the read path that enforces it.
  // `shipping.service.ts` enforces the first; `order-composition.ts` records
  // the second.
  //
  // Both are worth stating in the negative too. `fulfilment.free_shipping` does
  // not make an order free, and it does not discount a fee: it sets the
  // shipping line to zero and says why. `fulfilment.priority_handling` does not
  // promise a delivery date — it marks the order so the fulfilment queue can
  // order by it, which is what it means and all it means.
  "fulfilment.free_shipping": {
    key: "fulfilment.free_shipping",
    surface: "fulfilment",
    description: "Pay nothing for delivery, on every method the shop offers you.",
  },
  "fulfilment.priority_handling": {
    key: "fulfilment.priority_handling",
    surface: "fulfilment",
    description: "Orders are marked for the front of the fulfilment queue.",
  },
} as const;

/** Every declared key, sorted — the panel's picker and the tests' corpus. */
export function entitlementKeys(): string[] {
  return Object.keys(ENTITLEMENTS).sort();
}

/** True when the key is declared. The single question every caller asks. */
export function isEntitlementKey(key: string): boolean {
  return Object.hasOwn(ENTITLEMENTS, key);
}

/**
 * The keys in `keys` that are not declared.
 *
 * Returns the offenders rather than a boolean, because an operator who pasted
 * five keys and mistyped one needs to be told which one — "invalid" sends them
 * back to compare five strings by eye.
 */
export function unknownEntitlementKeys(keys: readonly string[]): string[] {
  return keys.filter((key) => !isEntitlementKey(key));
}

/** The definition for a key, or undefined when it is not declared. */
export function entitlementDefinition(key: string): EntitlementDefinition | undefined {
  return ENTITLEMENTS[key];
}
