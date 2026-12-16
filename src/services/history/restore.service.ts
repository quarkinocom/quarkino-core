import { prisma } from "../../database/prisma.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { hasCapability } from "../authz/capabilities.js";
import { bustSettingGroupCaches, invalidateSetting } from "../settings/setting-invalidation.js";
import { captureChange } from "./capture.js";
import { trackedModels, isTrackedType } from "./registry.js";
import type { HistoryReader } from "./history.service.js";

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

/**
 * Read a stored value back into the shape its column holds.
 *
 * The inverse of the capture's renderer, and deliberately lossy in one narrow
 * way: a JSON string that looks like a number (`"5"`) comes back as the number
 * 5, because the rendered form is the same for both. That is acceptable HERE —
 * the only restorable model is `setting`, whose values are authored by an
 * operator who can see and correct the result — and it is the reason a model
 * does not become restorable without somebody deciding it is.
 */
function parseStored(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function restoreChange(request: RestoreRequest, reader: HistoryReader) {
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

  const data = Object.fromEntries(
    wanted.map((field) => [field.field, parseStored(field.oldValue)]),
  );

  // Only `setting` is restorable today, so this is a switch with one arm rather
  // than a generic writer. That is deliberate: a generic one would silently
  // start working for the next model added to `restorable`, without anybody
  // checking that its invariants survive being rewound.
  const { before, after } = await prisma.$transaction(async (tx) => {
    const before = await tx.setting.findUnique({ where: { key: targetId } });
    if (!before) throw new NotFoundError({ messageKey: "history.target_not_found" });
    const after = await tx.setting.update({ where: { key: targetId }, data });
    await captureChange(tx, targetType, { before, after, operation: "RESTORE" });
    return { before, after };
  });
  // A restore is an edit of the setting, and owes what an edit owes: the pages
  // that baked the value in, and the caches that resolve its group, the one it
  // left as well as the one it is back in (#1311).
  await bustSettingGroupCaches(before.group, after.group);
  await invalidateSetting({ key: after.key, level: "instance" });
  return after;
}
