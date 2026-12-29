import { resolveMessage } from "../../i18n/message-catalog.js";
import { currentComposition } from "../../modules/composed.js";
import type { NotificationEventDefinition } from "./events/define.js";
import { NOTIFICATION_GROUPS, type NotificationGroupKey } from "./events/groups.js";
import { getEventDefinition } from "./events/registry.js";

/**
 * A notification event's name and its description in the reader's language (#20
 * D14, D-012 G, #212).
 *
 * Both are messages of the unit that declares the event,
 * `<unit>_event.<event key>.label` and `….description`, derived from the key and
 * written with each first-party unit's prefix spelled out so the message
 * reachability census sees the family. A module from outside the core names its
 * events the same way in its own catalogue.
 *
 * The row's `label` converges to the code's on every sync, so it is the code's
 * word while it equals the definition's: a row whose event is no longer
 * declared, or whose unit names no message, answers the stored label, with
 * `labelKey` null.
 *
 * The `description` of a definition is a note for whoever works on the code: why
 * the event exists, and which rule it follows. What an operator reads is the
 * message: what sends it, and who receives it. The stored note is answered only
 * for an event that has no message, with `descriptionKey` null.
 */
const KEYS_OF: Readonly<Record<string, (event: string) => EventMessageKeys>> = {
  kernel: (event) => ({
    label: `kernel_event.${event}.label`,
    description: `kernel_event.${event}.description`,
  }),
  commerce: (event) => ({
    label: `commerce_event.${event}.label`,
    description: `commerce_event.${event}.description`,
  }),
  content: (event) => ({
    label: `content_event.${event}.label`,
    description: `content_event.${event}.description`,
  }),
  engagement: (event) => ({
    label: `engagement_event.${event}.label`,
    description: `engagement_event.${event}.description`,
  }),
  wallet: (event) => ({
    label: `wallet_event.${event}.label`,
    description: `wallet_event.${event}.description`,
  }),
  payments: (event) => ({
    label: `payments_event.${event}.label`,
    description: `payments_event.${event}.description`,
  }),
  helpdesk: (event) => ({
    label: `helpdesk_event.${event}.label`,
    description: `helpdesk_event.${event}.description`,
  }),
};

interface EventMessageKeys {
  label: string;
  description: string;
}

/** The unit that declares each composed event. */
function eventOwners(): ReadonlyMap<string, string> {
  const owned =
    currentComposition()?.slot<NotificationEventDefinition>("notificationEvents").owned ?? [];
  return new Map(owned.map(({ entry, owner }) => [entry.key, owner]));
}

/** The message keys an event has, in the namespace of the unit that declares it. */
export function eventMessageKeys(event: string, owner: string): EventMessageKeys {
  return (
    KEYS_OF[owner]?.(event) ?? {
      label: `${owner}_event.${event}.label`,
      description: `${owner}_event.${event}.description`,
    }
  );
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
  const labelKey = eventMessageKeys(event, owner).label;
  if (resolveMessage(labelKey, "en", { fallback: "" }) === "") {
    return { label: stored, labelKey: null };
  }
  return { label: resolveMessage(labelKey, locale, { fallback: stored }), labelKey };
}

/** What sends an event and who receives it, as the panel shows it. */
export function eventDescription(
  event: string,
  stored: string | null,
  locale: string,
): { description: string | null; descriptionKey: string | null } {
  const owner = eventOwners().get(event);
  const descriptionKey =
    owner && getEventDefinition(event) ? eventMessageKeys(event, owner).description : null;
  const description = descriptionKey
    ? resolveMessage(descriptionKey, locale, { fallback: "" })
    : "";
  return description === ""
    ? { description: stored, descriptionKey: null }
    : { description, descriptionKey };
}

interface StoredEvent {
  key: string;
  label: string;
  description: string | null;
  group: NotificationGroupKey;
}

/** An event as the response carries it: its words in the reader's language, and their keys. */
export function localizeEvent<T extends StoredEvent>(event: T, locale: string) {
  const { labelKey: groupLabelKey } = NOTIFICATION_GROUPS[event.group];
  return {
    ...event,
    ...eventLabel(event.key, event.label, locale),
    ...eventDescription(event.key, event.description, locale),
    groupLabel: resolveMessage(groupLabelKey, locale, { fallback: event.group }),
    groupLabelKey,
  };
}
