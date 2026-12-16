import { prisma } from "../../database/prisma.js";
import type { ChangeField, ChangeRecord } from "../../generated/prisma/client.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { hasCapability, type CapabilitySet } from "../authz/capabilities.js";
import { whereForOrg } from "../authz/scope.js";
import { resolveAdminActors } from "../actor/actor.js";
import { historyListContract } from "../../models/history/history.schemas.js";
import type { ChangeHistoryResult, ChangeRecordDTO } from "../../models/history/history.types.js";
import { trackedModels, isTrackedType, type TrackedType } from "./registry.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Reading a record's change history (M37 T37.1c).
 *
 * ## The permission is per TARGET TYPE, and that is the whole design
 *
 * There is no `history:read`. Reading an order's history requires the right to
 * read orders; reading a content entry's requires the right to read content. A
 * single history permission would have turned this surface into a way around
 * every other gate in the system — the values are here, so whoever may read
 * them must be whoever may read the record they came from.
 *
 * ## And the organisation narrowing happens on the target
 *
 * `change_records` carries no `organization_id`, deliberately: it is polymorphic
 * over target types that are a mix of organisation-scoped and instance-owned,
 * so a column on the history row would be a second, guessable source of truth
 * about an organisation the target already knows. Instead the target is
 * resolved through its own scoped read first, and a target the caller cannot
 * see answers 404 — not 403, which would confirm the id is real.
 */

export interface HistoryReader {
  capabilities: CapabilitySet;
  organizationId: string;
}

/** The tracked type, or a 404 that does not confirm what does exist. */
function definitionFor(targetType: string): asserts targetType is TrackedType {
  if (!isTrackedType(targetType)) {
    throw new NotFoundError({
      messageKey: "history.target_not_tracked",
      params: { targetType },
    });
  }
}

/**
 * Does this target exist, and may this caller see it?
 *
 * Answered against the TARGET's own table, with its own organisation narrowing
 * where it has one. The two organisation-scoped tracked models are `Order` and
 * `Entry`; the rest are instance-owned, which `scoped-tables.ts` records with
 * the reason.
 */
async function assertTargetVisible(
  targetType: TrackedType,
  targetId: string,
  reader: HistoryReader,
): Promise<void> {
  const notFound = () => new NotFoundError({ messageKey: "history.target_not_found" });
  const org = whereForOrg("own_org", reader.organizationId);

  switch (targetType) {
    case "user": {
      const row = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
      if (!row) throw notFound();
      return;
    }
    case "order": {
      const row = await prisma.order.findFirst({
        where: { id: targetId, ...org },
        select: { id: true },
      });
      if (!row) throw notFound();
      return;
    }
    case "entry": {
      const row = await prisma.entry.findFirst({
        where: { id: targetId, ...org },
        select: { id: true },
      });
      if (!row) throw notFound();
      return;
    }
    case "setting": {
      const row = await prisma.setting.findUnique({
        where: { key: targetId },
        select: { key: true },
      });
      if (!row) throw notFound();
      return;
    }
    // A grant row can legitimately be GONE — that is what a revocation is, and
    // its history is the most interesting one there is. Refusing to serve the
    // history of a deleted assignment would hide exactly the act somebody is
    // investigating, so existence is not required for these two.
    case "role_assignment":
    case "role_capability":
      return;
  }
}

/**
 * A field's human label for this locale.
 *
 * Through the message catalog, under a deterministic
 * `history.field.<targetType>.<column>` key. M35's field-metadata contract
 * describes authored field DEFINITIONS on five surfaces and does not model
 * table columns; minting definitions for `stateKey` and `totalCents` purely to
 * borrow its labels would create the second label source that rule exists to
 * prevent. A column with no entry falls back to its own name — ugly and
 * honest, never blank.
 */
export function fieldLabel(targetType: string, field: string, locale: string): string {
  return resolveMessage(`history.field.${targetType}.${field}`, locale, { fallback: field });
}

function toDTO(
  row: ChangeRecord & { fields: ChangeField[] },
  locale: string,
  actors: ReadonlyMap<
    string,
    { id: string; displayName: string; avatarUrl: string | null; deleted: boolean }
  >,
): ChangeRecordDTO {
  return {
    id: row.id,
    batchId: row.batchId,
    operation: row.operation,
    occurredAt: row.occurredAt.toISOString(),
    actorId: row.actorId,
    actorKind: row.actorKind,
    // The system sentinel is not an account, so it resolves to nothing — the
    // `actorKind` is what a client renders it from.
    actor: actors.get(row.actorId) ?? null,
    impersonatorId: row.impersonatorId,
    impersonator: row.impersonatorId ? (actors.get(row.impersonatorId) ?? null) : null,
    changes: row.fields.map((field) => ({
      field: field.field,
      label: fieldLabel(row.targetType, field.field, locale),
      valuesRecorded: field.valuesRecorded,
      oldValue: field.oldValue,
      newValue: field.newValue,
      truncated: field.truncated,
    })),
  };
}

export async function readChangeHistory(
  targetType: string,
  targetId: string,
  reader: HistoryReader,
  locale: string,
  query: ListQueryInput,
): Promise<ChangeHistoryResult> {
  definitionFor(targetType);
  const definition = trackedModels()[targetType];
  if (!hasCapability(reader.capabilities, definition.capability)) {
    // Per target type: reading an order's history is not implied by reading a
    // content entry's (AC3).
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  await assertTargetVisible(targetType, targetId, reader);

  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = historyListContract.resolve(query, dateContext);
  // One `where` for the rows and the count — a total computed from a different
  // predicate than the rows is #531's leak one axis over.
  const filter = { ...where, targetType, targetId };
  const [rows, total] = await prisma.$transaction([
    prisma.changeRecord.findMany({
      where: filter,
      orderBy,
      skip: page.skip,
      take: page.take,
      include: { fields: { orderBy: { field: "asc" } } },
    }),
    prisma.changeRecord.count({ where: filter }),
  ]);

  // One lookup for the page's distinct actors, then a synchronous map — a
  // mapper that could await is a mapper that becomes an N+1.
  const actors = await resolveAdminActors([
    ...rows.map((row) => row.actorId),
    ...rows.map((row) => row.impersonatorId),
  ]);
  return {
    changes: rows.map((row) => toDTO(row, locale, actors)),
    ...pageMeta(total, page),
  };
}
