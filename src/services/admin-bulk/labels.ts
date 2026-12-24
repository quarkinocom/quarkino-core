import { resolveMessage } from "../../i18n/message-catalog.js";
import type { BulkActionDefinition } from "./types.js";

/**
 * A bulk action's name in the reader's language (F-588, #20 D14, D-012 G).
 *
 * The core's actions are named in the kernel's catalogue,
 * `admin.bulk_label.<resource>.<action>`. A module from outside the core names
 * its own with `labelKey`, a message of its own catalogue, since the `admin`
 * namespace is the kernel's. An action with no message keeps the label it
 * declared, with `labelKey` null.
 */
export function bulkActionLabel(
  def: Pick<BulkActionDefinition, "resource" | "action" | "label" | "labelKey">,
  locale: string,
): { label: string; labelKey: string | null } {
  const labelKey = def.labelKey ?? `admin.bulk_label.${def.resource}.${def.action}`;
  const label = resolveMessage(labelKey, locale, { fallback: "" });
  return label === "" ? { label: def.label, labelKey: null } : { label, labelKey };
}
