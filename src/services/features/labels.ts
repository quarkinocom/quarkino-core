import { resolveMessage } from "../../i18n/message-catalog.js";
import type { FeatureDefinition } from "./types.js";

/**
 * The feature catalogue's words in the reader's language (#20 D14, D-012 G).
 *
 * The sidebar's mechanism: a feature names its label and description messages
 * (`labelKey`, `descriptionKey`) in the namespace of the unit that contributes
 * it, and they are resolved here in the request's language, the literal where
 * the key is absent or has no message. A group's heading is the message of the
 * unit whose features sit in it, or the kernel's for a group two units share.
 * A module from outside the core does the same in its own catalogue:
 * `<module>_feature.<key>.*` and `<module>_feature.group.<group>`.
 */

const inLocale = (key: string | undefined, literal: string, locale: string): string =>
  key ? resolveMessage(key, locale, { fallback: literal }) : literal;

/** A feature's own label and description, as the catalogue answers them. */
export function featureText(
  def: Pick<FeatureDefinition, "label" | "labelKey" | "description" | "descriptionKey">,
  locale: string,
): { label: string; labelKey: string | null; description: string; descriptionKey: string | null } {
  return {
    label: inLocale(def.labelKey, def.label, locale),
    labelKey: def.labelKey ?? null,
    description: inLocale(def.descriptionKey, def.description, locale),
    descriptionKey: def.descriptionKey ?? null,
  };
}

/** A unit's key for a group heading, its prefix written out for the reachability census. */
const HEADING_OF: Readonly<Record<string, (group: string) => string>> = {
  kernel: (group) => `kernel_feature.group.${group}`,
  commerce: (group) => `commerce_feature.group.${group}`,
  content: (group) => `content_feature.group.${group}`,
  engagement: (group) => `engagement_feature.group.${group}`,
  payments: (group) => `payments_feature.group.${group}`,
  wallet: (group) => `wallet_feature.group.${group}`,
  chat_bots: (group) => `chat_bots_feature.group.${group}`,
  helpdesk: (group) => `helpdesk_feature.group.${group}`,
};

/** The unit a feature comes from, read off its key's namespace. */
const unitOf = (def: Pick<FeatureDefinition, "labelKey">): string | undefined =>
  def.labelKey?.split("_feature.")[0];

/** The groups of the features given, in their first order, each with its heading. */
export function featureGroups(
  defs: readonly Pick<FeatureDefinition, "group" | "labelKey">[],
  locale: string,
): { key: string; label: string; labelKey: string | null }[] {
  const units = new Map<string, Set<string | undefined>>();
  for (const def of defs) {
    const set = units.get(def.group) ?? new Set<string | undefined>();
    set.add(unitOf(def));
    units.set(def.group, set);
  }
  return [...units].map(([group, from]) => {
    const unit = from.size === 1 ? [...from][0] : "kernel";
    if (!unit) return { key: group, label: group, labelKey: null };
    const labelKey = HEADING_OF[unit]?.(group) ?? `${unit}_feature.group.${group}`;
    const label = resolveMessage(labelKey, locale, { fallback: "" });
    // A unit that names no heading for its group: the group's own key, as before.
    if (label === "") return { key: group, label: group, labelKey: null };
    return { key: group, label, labelKey };
  });
}
