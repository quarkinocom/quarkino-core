import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { parseBoundary } from "../../../utils/list-query.js";
import { speaksForTheInstance } from "../../authz/org-reach.js";
import { defineExporter } from "../define.js";
import type { ExportColumn, ExportRow } from "../types.js";

/**
 * The audit log as a file (#1470 D15): the file version of
 * `GET /admin/audit-logs/`, with the same filters and the same reach.
 *
 * ## The reach is the list's, and the engine does not give it
 *
 * `AuditLog` is the instance's own record, declared `instance` in the scope
 * map, so the engine's scope fragment is empty for every caller. The list
 * narrows a tenant's operator to the entries recorded in their organisation
 * (#1113), and an export that did not would hand the same operator, as a file,
 * what the screen refuses them. So the narrowing is applied here, by the same
 * rule: the root organisation, or a grant held `:all_orgs`, reads everything,
 * and any other reach reads its own organisation's entries.
 *
 * ## Who and what is the person's
 *
 * `personal-data.ts` names `actorId`, `impersonatorId` and `metadata` as the
 * columns that can identify somebody, so an operator without
 * `users.personal.export` gets the entries without them: what was done, to
 * what, and when. The metadata is "ids and flags only" by the writer's own
 * rule, and is gated anyway because the rule is a convention and the column is
 * a bag.
 */

export const AUDIT_LOG_COLUMNS: ExportColumn[] = [
  {
    key: "id",
    label: "Entry id",
    labelKey: "kernel_transfer.field.entry_id",
    type: "text",
    source: { model: "AuditLog", column: "id" },
  },
  {
    key: "createdAt",
    label: "Recorded at",
    labelKey: "kernel_transfer.field.recorded_at",
    // An instant, not a day: entries within one day are told apart by it.
    type: "text",
    source: { model: "AuditLog", column: "createdAt" },
  },
  {
    key: "action",
    label: "Action",
    labelKey: "kernel_transfer.field.action",
    type: "text",
    source: { model: "AuditLog", column: "action" },
  },
  {
    key: "targetType",
    label: "Target type",
    labelKey: "kernel_transfer.field.target_type",
    type: "text",
    source: { model: "AuditLog", column: "targetType" },
  },
  {
    key: "targetId",
    label: "Target id",
    labelKey: "kernel_transfer.field.target_id",
    type: "text",
    source: { model: "AuditLog", column: "targetId" },
  },
  {
    key: "organizationId",
    label: "Organisation",
    labelKey: "kernel_transfer.field.organisation",
    type: "text",
    source: { model: "AuditLog", column: "organizationId" },
  },
  {
    key: "actorId",
    label: "Actor id",
    labelKey: "kernel_transfer.field.actor_id",
    type: "text",
    source: { model: "AuditLog", column: "actorId" },
  },
  {
    key: "impersonatorId",
    label: "Acting operator id",
    labelKey: "kernel_transfer.field.acting_operator_id",
    type: "text",
    source: { model: "AuditLog", column: "impersonatorId" },
  },
  {
    key: "metadata",
    label: "Metadata",
    labelKey: "kernel_transfer.field.metadata",
    type: "text",
    source: { model: "AuditLog", column: "metadata" },
  },
];

export const auditLogsExport = defineExporter({
  key: "system.audit_logs",
  label: "Audit log",
  labelKey: "kernel_transfer.export.system_audit_logs.label",
  description:
    "The audit trail, one row per entry, oldest first, narrowed like the list: by action, the " +
    "record it was done to, actor and date. The actor, the acting operator and the metadata are the personal columns.",
  descriptionKey: "kernel_transfer.export.system_audit_logs.description",
  permission: "audit.export",
  personalColumnPermission: "users.personal.export",
  fileStem: "audit-log",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: {
        type: "string",
        label: "Action",
        labelKey: "kernel_transfer.filter.action.label",
      },
      targetType: {
        type: "string",
        label: "Target type",
        labelKey: "kernel_transfer.filter.target_type.label",
        description: "What kind of record the action was done to.",
        descriptionKey: "kernel_transfer.filter.target_type.description",
      },
      targetId: {
        type: "string",
        label: "Target id",
        labelKey: "kernel_transfer.filter.target_id.label",
        description: "Only what was done to this one record. Give its kind too.",
        descriptionKey: "kernel_transfer.filter.target_id.description",
      },
      actorId: {
        type: "string",
        label: "Done by",
        labelKey: "kernel_transfer.filter.actor.label",
        description: "Only what this account did.",
        descriptionKey: "kernel_transfer.filter.actor.description",
      },
      createdFrom: {
        type: "string",
        label: "Recorded from",
        labelKey: "kernel_transfer.filter.recorded_from.label",
      },
      createdTo: {
        type: "string",
        label: "Recorded before",
        labelKey: "kernel_transfer.filter.recorded_to.label",
      },
    },
  },
  scope: {
    model: "AuditLog",
    listPermission: "audit.list",
    ownerNote:
      "an entry's `actor_id` is the operator who did the act, not an owner of the record: narrowing " +
      "on it would give each operator the entries about themselves, which is the one view of an " +
      "audit trail nobody should be limited to.",
  },
  columns: AUDIT_LOG_COLUMNS,
  cursorField: "id",

  count: (context) => prisma.auditLog.count({ where: auditWhere(context) }),

  page: async (context, after) => {
    const rows = await prisma.auditLog.findMany({
      where: auditWhere(context),
      orderBy: { id: "asc" },
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
    });
    const out: ExportRow[] = rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId ?? "",
      organizationId: row.organizationId,
      actorId: row.actorId ?? "",
      impersonatorId: row.impersonatorId ?? "",
      metadata: row.metadata === null ? "" : JSON.stringify(row.metadata),
    }));
    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});

/** The filters and the reach, as the one `where` both the count and the pages use. */
function auditWhere(context: {
  filters: Record<string, unknown>;
  scope: { organizationId: string; orgScope: "own_org" | "all_orgs" };
}): Prisma.AuditLogWhereInput {
  const { filters, scope } = context;
  const text = (key: string): string | undefined =>
    typeof filters[key] === "string" && filters[key] ? filters[key] : undefined;
  // The lists' own reading of an edge: what is not ISO is refused, and the
  // upper edge is outside the range.
  const from = parseBoundary(filters.createdFrom, "createdFrom");
  const to = parseBoundary(filters.createdTo, "createdTo");
  return {
    ...(speaksForTheInstance(scope) ? {} : { organizationId: scope.organizationId }),
    ...(text("action") ? { action: text("action") } : {}),
    ...(text("targetType") ? { targetType: text("targetType") } : {}),
    ...(text("targetId") ? { targetId: text("targetId") } : {}),
    ...(text("actorId") ? { actorId: text("actorId") } : {}),
    ...(from || to
      ? {
          createdAt: {
            ...(from ? { gte: from } : {}),
            ...(to ? { lt: to } : {}),
          },
        }
      : {}),
  };
}
