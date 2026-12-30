import { resolveMessage } from "../../i18n/message-catalog.js";
import type { MovementKindDefinition } from "./movement-kinds.js";
import { reasonDefinition } from "./reason-registry.js";

/**
 * The stock vocabulary in the reader's language (#212, backlog 1474).
 *
 * A kind is code, so what it means is a message. A reason is a row an operator
 * may rename: the shipped name has a message, and the row is read by it while
 * its name is still the shipped one. A renamed reason, and one an operator
 * added, is their own word in every language, with `labelKey` null.
 *
 * The label stands beside `name` and does not replace it: a form that sends back
 * the `name` it read would otherwise store a translation as the operator's word.
 */
export function movementKindMeaning(
  kind: MovementKindDefinition,
  locale: string,
): { label: string; labelKey: string; meaning: string; meaningKey: string } {
  const labelKey = `inventory.movement_kind.${kind.key}.label`;
  const meaningKey = `inventory.movement_kind.${kind.key}.meaning`;
  return {
    label: resolveMessage(labelKey, locale, { fallback: kind.key }),
    labelKey,
    meaning: resolveMessage(meaningKey, locale, { fallback: kind.meaning }),
    meaningKey,
  };
}

export function withReasonLabel<T extends { key: string; name: string }>(
  reason: T,
  locale: string,
): T & { label: string; labelKey: string | null } {
  if (reasonDefinition(reason.key)?.name !== reason.name) {
    return { ...reason, label: reason.name, labelKey: null };
  }
  const labelKey = `inventory.reason_label.${reason.key}`;
  return {
    ...reason,
    label: resolveMessage(labelKey, locale, { fallback: reason.name }),
    labelKey,
  };
}
