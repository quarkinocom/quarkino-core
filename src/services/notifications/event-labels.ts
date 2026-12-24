import { resolveMessage } from "../../i18n/message-catalog.js";
import { currentComposition } from "../../modules/composed.js";
import type { NotificationEventDefinition } from "./events/define.js";
import { getEventDefinition } from "./events/registry.js";

/**
 * A notification event's name in the reader's language (#20 D14, D-012 G).
 *
 * An event's name is a message of the unit that declares it,
 * `<unit>_event.<event key>.label`, derived from the key and written with each
 * first-party unit's prefix spelled out so the message reachability census sees
 * the family. A module from outside the core names its events the same way in
 * its own catalogue.
 *
 * The row's `label` converges to the code's on every sync, so it is the code's
 * word while it equals the definition's: a row whose event is no longer
 * declared, or whose unit names no message, answers the stored label, with
 * `labelKey` null. Descriptions stay as written: they are the code's notes
 * to an operator, not copy, and are not translated.
 */
const KEY_OF: Readonly<Record<string, (event: string) => string>> = {
  kernel: (event) => `kernel_event.${event}.label`,
  commerce: (event) => `commerce_event.${event}.label`,
  content: (event) => `content_event.${event}.label`,
  engagement: (event) => `engagement_event.${event}.label`,
  wallet: (event) => `wallet_event.${event}.label`,
  payments: (event) => `payments_event.${event}.label`,
  helpdesk: (event) => `helpdesk_event.${event}.label`,
};

/** The unit that declares each composed event. */
function eventOwners(): ReadonlyMap<string, string> {
  const owned =
    currentComposition()?.slot<NotificationEventDefinition>("notificationEvents").owned ?? [];
  return new Map(owned.map(({ entry, owner }) => [entry.key, owner]));
}

/** The message key an event's name has, in the namespace of the unit that declares it. */
export function eventLabelKey(event: string, owner: string): string {
  return KEY_OF[owner]?.(event) ?? `${owner}_event.${event}.label`;
}

/** An event's name as the panel shows it, from what the row stores. */
export function eventLabel(
  event: string,
  stored: string,
  locale: string,
): { label: string; labelKey: string | null } {
  const def = getEventDefinition(event);
  const owner = eventOwners().get(event);
  if (!def || !owner || def.label !== stored) return { label: stored, labelKey: null };
  const labelKey = eventLabelKey(event, owner);
  if (resolveMessage(labelKey, "en", { fallback: "" }) === "") {
    return { label: stored, labelKey: null };
  }
  return { label: resolveMessage(labelKey, locale, { fallback: stored }), labelKey };
}

/** An event as the response carries it: its name in the reader's language, and the key. */
export function localizeEvent<T extends { key: string; label: string }>(
  event: T,
  locale: string,
): T & { labelKey: string | null } {
  return { ...event, ...eventLabel(event.key, event.label, locale) };
}
