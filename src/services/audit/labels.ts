import { resolveMessage } from "../../i18n/message-catalog.js";
import { bulkActionLabel } from "../admin-bulk/labels.js";
import { getBulkAction } from "../admin-bulk/registry.js";
import { declaredAuditAction, isKernelAuditAction } from "./audit.service.js";
import { auditActionUnit } from "./define.js";

/**
 * An audit action's name in the reader's language (#20 D14, D-012 G).
 *
 * A log row carries the action's key (`user.deactivate`). Its name is a
 * message of the unit that declares it: the kernel's `kernel_audit.<action>`,
 * a module's `<unit>_audit.<subject>.<verb>` in its own catalogue. The bulk
 * family (`bulk.<resource>.<action>`) is computed, not declared, and is named
 * by the bulk action it records. An action with no message answers the label
 * it was declared with; one nothing declares any more answers its key. Either
 * way `actionLabelKey` is null.
 */
const BULK = /^bulk\.([^.]+)\.([^.]+)$/;

function keyOf(action: string): string {
  if (isKernelAuditAction(action)) return `kernel_audit.${action}`;
  const unit = auditActionUnit(action);
  return `${unit}_audit.${action.slice(unit.length + 1)}`;
}

export function auditActionLabel(
  action: string,
  locale: string,
): { actionLabel: string; actionLabelKey: string | null } {
  const declared = declaredAuditAction(action);
  if (!declared) {
    const bulk = BULK.exec(action);
    const def = bulk ? getBulkAction(bulk[1]!, bulk[2]!) : undefined;
    if (!def) return { actionLabel: action, actionLabelKey: null };
    const named = bulkActionLabel(def, locale);
    return { actionLabel: named.label, actionLabelKey: named.labelKey };
  }
  const labelKey = keyOf(action);
  const label = resolveMessage(labelKey, locale, { fallback: "" });
  return label === ""
    ? { actionLabel: declared.label, actionLabelKey: null }
    : { actionLabel: label, actionLabelKey: labelKey };
}

/** A log row as the response carries it: its action named in the reader's language. */
export function withActionLabel<T extends { action: string }>(
  row: T,
  locale: string,
): T & { actionLabel: string; actionLabelKey: string | null } {
  return { ...row, ...auditActionLabel(row.action, locale) };
}
