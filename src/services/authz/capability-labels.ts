import { resolveMessage } from "../../i18n/message-catalog.js";

/**
 * A capability's name in the reader's language (#20 D14, D-012 G).
 *
 * A capability is a key (`orders:manage`) and nothing more, so the role
 * editor showed the key. Its name is a message of the unit that declares it,
 * `<owner>_capability.<resource>.<action>`, derived from the key and written
 * with each unit's prefix spelled out so the message reachability census sees
 * the family. A module from outside the core names its capabilities the same
 * way in its own catalogue (`<module>_capability.<resource>.<action>`); one
 * whose unit has no message for it answers its key, with `labelKey` null.
 */
const KEY_OF: Readonly<Record<string, (rest: string) => string>> = {
  kernel: (rest) => `kernel_capability.${rest}`,
  commerce: (rest) => `commerce_capability.${rest}`,
  content: (rest) => `content_capability.${rest}`,
  engagement: (rest) => `engagement_capability.${rest}`,
  wallet: (rest) => `wallet_capability.${rest}`,
  payments: (rest) => `payments_capability.${rest}`,
  helpdesk: (rest) => `helpdesk_capability.${rest}`,
};

/** The message key a capability's name has, in the namespace of the unit that declares it. */
export function capabilityLabelKey(capability: string, owner: string): string {
  const rest = capability.replace(":", ".");
  return KEY_OF[owner]?.(rest) ?? `${owner}_capability.${rest}`;
}

/** A capability's name as the catalogue answers it. */
export function capabilityLabel(
  capability: string,
  owner: string,
  locale: string,
): { label: string; labelKey: string | null } {
  const labelKey = capabilityLabelKey(capability, owner);
  if (resolveMessage(labelKey, "en", { fallback: "" }) === "")
    return { label: capability, labelKey: null };
  return { label: resolveMessage(labelKey, locale, { fallback: capability }), labelKey };
}
