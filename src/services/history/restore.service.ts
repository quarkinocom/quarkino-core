import { prisma } from "../../database/prisma.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { hasCapability } from "../authz/capabilities.js";
import type { OrganizationContext } from "../settings/setting-resolution.js";
import { restoreSettingForAdmin } from "../settings/settings.service.js";
import { restoreMessageOverrideForAdmin } from "../i18n/message-admin.service.js";
import { HistoryTargetType } from "./constants.js";
import { trackedModels, isTrackedType } from "./registry.js";
import type { HistoryReader } from "./history.service.js";

/** Who restores: a reader, and the organisation they act in (F-035). */
export interface HistoryRestorer extends HistoryReader {
  organization?: OrganizationContext | null;
}

/**
 * Putting a value back (M37 T37.1d).
 *
 * ## Restorable is a per-model decision, and the default is no
 *
 * Restoring a value that a later change depended on can violate an invariant
 * that nothing here can see. So a model is restorable only where somebody said
 * so and said why, and at launch exactly one is: `setting`. The other five each
 * have a specific reason recorded in the registry, and two of them are worth
 * repeating because they are not squeamishness:
 *
 * **Role grants are not restorable.** Re-granting a capability has to pass the
 * four guards on the grant path — you cannot grant what you do not hold, you
 * cannot act on a role at or above your own, system roles are immutable, and
 * the instance must keep an administrator. A generic "put it back" would walk
 * around all four, which would make this endpoint the easiest privilege
 * escalation in the system.
 *
 * **Orders are not restorable.** Rewinding a total does not rewind the payment
 * that was taken against it, and a ledger that disagrees with its order is
 * worse than an order with a wrong total, because the disagreement is silent.
 *
 * ## A restore is an edit, asked what an edit is asked
 *
 * It goes through the owning service (F-035): for a setting, the group's own
 * right, the publish rule and the value's rules as they stand now.
 *
 * ## A restore is a new change, never an erasure of history
 *
 * It is captured like any other write, with `operation: RESTORE`. The history
 * is append-only: an undo that removed the row it undid would let anybody
 * launder a change by making it and then reverting it.
 */

/** What a restore needs from the request's caller. */
export interface RestoreRequest {
  targetType: string;
  targetId: string;
  /** The change being undone. */
  changeRecordId: string;
  /** The columns to put back; every recorded one when absent. */
  fields?: readonly string[];
}

export async function restoreChange(request: RestoreRequest, reader: HistoryRestorer) {
  const { targetType, targetId, changeRecordId } = request;
  if (!isTrackedType(targetType)) {
    throw new NotFoundError({ messageKey: "history.target_not_tracked", params: { targetType } });
  }
  const definition = trackedModels()[targetType];
  if (!hasCapability(reader.capabilities, definition.capability)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  if (!definition.restorable) {
    throw new ConflictError({ messageKey: "history.not_restorable", params: { targetType } });
  }

  const record = await prisma.changeRecord.findFirst({
    where: { id: changeRecordId, targetType, targetId },
    include: { fields: true },
  });
  if (!record) throw new NotFoundError({ messageKey: "history.batch_not_found" });

  const wanted = request.fields?.length
    ? record.fields.filter((field) => request.fields!.includes(field.field))
    : record.fields;
  if (wanted.length === 0) {
    throw new ConflictError({ messageKey: "history.nothing_to_restore" });
  }
  const named = request.fields?.find((field) => !record.fields.some((row) => row.field === field));
  if (named) {
    throw new ConflictError({ messageKey: "history.field_not_in_batch", params: { field: named } });
  }
  // You cannot restore what was never recorded (AC4). A field captured as
  // "changed, and no values" has no old value to put back, and inventing one
  // would be worse than refusing.
  const withheld = wanted.find((field) => !field.valuesRecorded);
  if (withheld) {
    throw new ConflictError({ messageKey: "history.values_not_recorded" });
  }

  // F-036: a value cut at the history's cap is a prefix, and writing it back
  // would store half a value as if it were the whole one.
  if (wanted.some((field) => field.truncated)) {
    throw new ConflictError({ messageKey: "history.value_truncated" });
  }
  // F-036: the batch of a creation has no "before" to go back to; its old
  // values are nulls that stand for "did not exist".
  if (record.operation === "CREATE") {
    throw new ConflictError({ messageKey: "history.creation_not_restorable" });
  }
  // F-038: a secret's value is not the history's to give back, even from a row
  // written before the capture withheld it and not yet scrubbed. Putting an
  // old envelope back would also undo a rotation.
  const secret = definition.withheldFor?.({ key: targetId }) ?? [];
  if (wanted.some((field) => secret.includes(field.field))) {
    throw new ConflictError({ messageKey: "history.values_not_recorded" });
  }

  // A switch with one arm per restorable model rather than a generic writer.
  // That is deliberate: a generic one would silently start working for the
  // next model added to `restorable`, without anybody checking that its
  // invariants survive being rewound. And each write goes through its owning
  // service (F-035), so a restore is asked what an edit is asked, and owes
  // what an edit owes.
  if (targetType === HistoryTargetType.MessageOverride) {
    return restoreMessageOverrideForAdmin(
      targetId,
      wanted.map((field) => ({ field: field.field, text: field.oldValue })),
      reader.organization,
    );
  }
  return restoreSettingForAdmin(
    targetId,
    wanted.map((field) => ({ field: field.field, text: field.oldValue })),
    reader.capabilities,
    reader.organization,
  );
}
