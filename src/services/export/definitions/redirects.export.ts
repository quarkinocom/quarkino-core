import { prisma } from "../../../database/prisma.js";
import { defineExporter } from "../define.js";
import type { ExportColumn, ExportRow } from "../types.js";

/**
 * The redirect export, and the column contract its importer reads back
 * (M57 T57.5, #496).
 *
 * A site migration arrives as thousands of redirects. The transfer engine
 * already handles exactly that shape — a flat table with one natural key — so
 * this is the definition that turns a week of paste-into-the-admin into one
 * file.
 *
 * ## `Redirect` is instance-wide, and the scope says so
 *
 * `scoped-tables.ts` declares it `global_()`: a redirect is a rule about this
 * instance's own URL space, not an organisation's record. So there is no
 * organisation column to narrow on and no owner column to honour an `:own`
 * grant with, and `ownerNote` says which of those it is rather than leaving a
 * reader to guess that the omission was deliberate.
 *
 * ## Two columns are COMPUTED so the importer cannot write them
 *
 * `targetKind` is derived from the target by `redirect-target.ts` — a file that
 * could set it independently could declare an external URL "internal" and walk
 * straight past the open-redirect allow-list. `hitCount` is a running total the
 * resolver maintains; an import that accepted one would silently reset the
 * evidence an operator uses to decide which redirects still matter.
 *
 * Marking them `computed` is not documentation. `defineImporter` REFUSES at
 * module load any importer that leaves a computed column writable, so the two
 * are read-only by a guard rather than by everybody remembering.
 */
export const REDIRECT_COLUMNS: ExportColumn[] = [
  {
    key: "sourcePath",
    label: "Source path",
    labelKey: "content_transfer.field.source_path",
    type: "text",
    source: { model: "Redirect", column: "sourcePath" },
  },
  {
    key: "target",
    label: "Target",
    labelKey: "content_transfer.field.target",
    type: "text",
    source: { model: "Redirect", column: "target" },
  },
  {
    key: "statusCode",
    label: "Status code",
    labelKey: "content_transfer.field.status_code",
    type: "integer",
    source: { model: "Redirect", column: "statusCode" },
  },
  {
    key: "enabled",
    label: "Enabled",
    labelKey: "content_transfer.field.enabled",
    type: "boolean",
    source: { model: "Redirect", column: "enabled" },
  },
  /**
   * The matching mode and its order (M65 T65.1).
   *
   * Both are WRITABLE, and that is the point of including them: without
   * `matchKind` a round trip would export `/old/*` and re-import it as an exact
   * redirect from the literal path `/old/*` — a rule that matches nothing,
   * arriving silently, in a file whose whole purpose is moving thousands of
   * rules between instances.
   */
  {
    key: "matchKind",
    label: "Match kind",
    labelKey: "content_transfer.field.match_kind",
    type: "text",
    source: { model: "Redirect", column: "matchKind" },
  },
  {
    key: "sortOrder",
    label: "Order",
    labelKey: "content_transfer.field.order",
    type: "integer",
    source: { model: "Redirect", column: "sortOrder" },
  },
  {
    key: "provenance",
    label: "Provenance",
    labelKey: "content_transfer.field.provenance",
    type: "text",
    source: { model: "Redirect", column: "provenance" },
  },
  {
    key: "note",
    label: "Note",
    labelKey: "content_transfer.field.note",
    type: "text",
    source: { model: "Redirect", column: "note" },
  },
  {
    key: "targetKind",
    label: "Target kind",
    labelKey: "content_transfer.field.target_kind",
    type: "text",
    computed: "derived from the target by the open-redirect validator, never stated independently",
  },
  {
    key: "hitCount",
    label: "Hits",
    labelKey: "content_transfer.field.hits",
    type: "integer",
    computed: "how many times the resolver has served this redirect",
  },
];

export const redirectsExport = defineExporter({
  key: "seo.redirects",
  label: "Redirects",
  labelKey: "content_transfer.export.seo_redirects.label",
  description:
    "Every redirect rule, with the target kind and the hit count as read-only context. Re-import " +
    "the file to bulk-edit them: the source path is the key, and a row that would close a " +
    "redirect loop is refused with the chain named.",
  descriptionKey: "content_transfer.export.seo_redirects.description",
  // `links.export`, added to the catalogue for this definition. A redirect
  // table is a map of an instance's old URL space, which is worth its own
  // permission rather than arriving free with the right to edit one.
  permission: "links.export",
  fileStem: "redirects",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      enabled: {
        type: "boolean",
        label: "Enabled",
        labelKey: "content_transfer.filter.enabled.label",
      },
      provenance: {
        type: "string",
        label: "Origin",
        labelKey: "content_transfer.filter.origin.label",
        options: [
          {
            value: "MANUAL",
            label: "Made by a person",
            labelKey: "content_transfer.filter.origin.option.manual",
          },
          {
            value: "AUTOMATIC",
            label: "Made by the system",
            labelKey: "content_transfer.filter.origin.option.automatic",
          },
        ],
        description: "Whether a person made the redirect or the system did.",
        descriptionKey: "content_transfer.filter.origin.description",
      },
      matchKind: {
        type: "string",
        label: "Match kind",
        labelKey: "content_transfer.filter.match_kind.label",
        options: [
          {
            value: "exact",
            label: "One exact address",
            labelKey: "content_transfer.filter.match_kind.option.exact",
          },
          {
            value: "pattern",
            label: "A pattern of addresses",
            labelKey: "content_transfer.filter.match_kind.option.pattern",
          },
          {
            value: "address",
            label: "A changed address pattern of a type",
            labelKey: "content_transfer.filter.match_kind.option.address",
          },
        ],
      },
    },
  },
  scope: {
    model: "Redirect",
    listPermission: "links.list",
    ownerNote:
      "a redirect is a rule about this instance's own URL space rather than any operator's " +
      "record — `Redirect` carries no author column, and `created_by_id` names whoever typed it " +
      "rather than whoever is responsible for it.",
  },
  columns: REDIRECT_COLUMNS,
  cursorField: "id",

  count: (context) => prisma.redirect.count({ where: redirectWhere(context.filters) }),

  page: async (context, after) => {
    const rows = await prisma.redirect.findMany({
      where: redirectWhere(context.filters),
      orderBy: { id: "asc" },
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
    });

    const out: ExportRow[] = rows.map((redirect) => ({
      sourcePath: redirect.sourcePath,
      target: redirect.target,
      statusCode: redirect.statusCode,
      enabled: redirect.enabled,
      matchKind: redirect.matchKind,
      sortOrder: redirect.sortOrder,
      provenance: redirect.provenance,
      note: redirect.note ?? "",
      targetKind: redirect.targetKind,
      hitCount: redirect.hitCount,
    }));

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});

/**
 * The filters, applied to the query.
 *
 * No scope predicate is spread here and that is not an omission: `Redirect` is
 * `global_()`, so `context.scope.where` is empty for every caller, and adding
 * it would suggest a narrowing that does not exist.
 */
function redirectWhere(filters: Record<string, unknown>) {
  return {
    ...(typeof filters.enabled === "boolean" ? { enabled: filters.enabled } : {}),
    ...(typeof filters.provenance === "string" && filters.provenance
      ? { provenance: filters.provenance }
      : {}),
    ...(typeof filters.matchKind === "string" && filters.matchKind
      ? { matchKind: filters.matchKind }
      : {}),
  };
}
