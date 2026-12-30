import { prisma } from "../../../database/prisma.js";
import { BadRequestError } from "../../../utils/app-error.js";
import { defineExporter } from "../define.js";
import type { ExportColumn, ExportColumnType, ExportRow, ExportScope } from "../types.js";
import type { SpreadsheetCell } from "../../../lib/spreadsheet/index.js";
import { Prisma } from "../../../generated/prisma/client.js";
import type { ContentFieldType, EntryStatus } from "../../../generated/prisma/client.js";

/**
 * The content-entry export (M57 T57.3, #372).
 *
 * The half of #372 nobody counted: an importer derives its columns from an
 * exporter, and there was no entry exporter. It earns its place on its own
 * anyway — "give me every product as a spreadsheet" is the second thing a
 * migration asks for, after the customers.
 *
 * ## A `typeKey` filter is REQUIRED, and that is the design (D57.4)
 *
 * An entry's fields are its content type's, and every type declares a different
 * set. Without a type there is no honest column list: the union of every type's
 * fields would be a file whose header changes when an unrelated type gains a
 * field, mostly empty, and impossible to import back. So the filter is required
 * and a request without one is refused rather than served the union.
 *
 * This is the same answer the submissions export reached for forms, arrived at
 * from the other direction — there the form id is what makes the column set
 * knowable, here it is the type key.
 *
 * ## Which field types become columns, and which are REFUSED (D57.14)
 *
 * A spreadsheet is a grid of scalars. Three of the sixteen field types are not
 * scalars in any useful sense and are omitted rather than flattened:
 *
 * - **`GROUP`** is a repeatable list of sub-fields, nested to depth two. A cell
 *   of JSON is a column no operator can edit and no importer can safely accept.
 * - **`GALLERY` and `ALBUM`** are ordered lists of assets with their own
 *   captions and, for an album, an access rule. Same argument, plus the
 *   asset ids mean nothing in the instance a migration is heading for.
 * - **`IMAGE` and `VIDEO`** are single assets, and the id is the whole value.
 *   An id is portable within one instance and meaningless across two, which is
 *   the case this export exists for.
 *
 * The omission is deliberate and it is stated in the description an operator
 * reads, because a column that is quietly absent looks exactly like a bug. What
 * is NOT done is the tempting middle: a JSON cell that round-trips
 * byte-for-byte and cannot be edited is a column pretending to be one.
 *
 * Three types ARE flattened, each losing nothing:
 *
 * - **`MULTISELECT`** — the chosen values, joined. They are a closed vocabulary
 *   of short strings.
 * - **`TAXONOMY`** — the assigned terms' SLUGS, joined. A slug is what an
 *   operator recognises and what survives moving between instances; a term id
 *   is neither.
 * - **`REFERENCE`** — the target entry's slug, for the same reason.
 *
 * ## The one real `owner` scope in the codebase
 *
 * Every other exporter here declares an `ownerNote` explaining why it cannot
 * honour an `:own` grant. `Entry.authorId` genuinely names the operator who
 * wrote the piece, so this one declares `owner` and an `:own` holder gets their
 * own entries rather than a refusal.
 *
 * ## No `personalColumnPermission`, and it is asserted rather than assumed
 *
 * `personal-data.ts` classifies `Entry` as `holds: "personal"` with exactly one
 * personal column — `duplicatedByUserId` — and this export carries neither that
 * nor `authorId`. `defineExporter` refuses a `personalColumnPermission` on an
 * exporter with no personal columns, so declaring one here would fail at boot;
 * the test asserts the current answer explicitly so a later column that IS a
 * person's cannot arrive without the permission arriving with it.
 */

/** Field types a spreadsheet cannot carry, and the reason for each. */
export const UNEXPORTABLE_FIELD_TYPES: Readonly<Record<string, string>> = {
  GROUP:
    "a repeatable list of sub-fields nested to depth two. A cell of JSON is a column nobody can " +
    "edit and no importer can safely accept.",
  GALLERY:
    "an ordered list of assets with their own captions. Not a scalar, and the asset ids mean " +
    "nothing in the instance a migration is heading for.",
  ALBUM:
    "an ordered list of assets with captions and an access rule (M18). The access rule alone is " +
    "a reason not to move it through a spreadsheet.",
  IMAGE:
    "a single asset, and the id is the whole value — portable within one instance, not across.",
  VIDEO: "the same as IMAGE.",
};

/** How a content field's type is written into a file. */
export function columnTypeForField(type: ContentFieldType): ExportColumnType {
  switch (type) {
    case "NUMBER":
      return "number";
    case "BOOLEAN":
      return "boolean";
    case "DATE":
      return "date";
    default:
      // TEXT, TEXTAREA, RICHTEXT, SELECT, URL, MULTISELECT, TAXONOMY and
      // REFERENCE all arrive as text. The last three are joined or resolved
      // before they get here; see `fieldCell`.
      return "text";
  }
}

/** How a multi-valued cell is joined. Matched by the importer, one constant. */
export const LIST_SEPARATOR = "; ";

/** The prefix that keeps a content field's key out of the static column space. */
export const FIELD_PREFIX = "field:";

/** What the file says about the entry itself, before its type's fields. */
const STATIC_COLUMNS: ExportColumn[] = [
  {
    key: "typeKey",
    label: "Content type",
    labelKey: "content_transfer.field.content_type",
    type: "text",
    source: { model: "Entry", column: "contentTypeId" },
  },
  {
    key: "slug",
    label: "Slug",
    labelKey: "content_transfer.field.slug",
    type: "text",
    source: { model: "Entry", column: "slug" },
  },
  {
    key: "locale",
    label: "Locale",
    labelKey: "content_transfer.field.locale",
    type: "text",
    source: { model: "Entry", column: "locale" },
  },
  {
    key: "title",
    label: "Title",
    labelKey: "content_transfer.field.title",
    type: "text",
    source: { model: "Entry", column: "title" },
  },
  {
    key: "status",
    label: "Status",
    labelKey: "content_transfer.field.status",
    type: "text",
    source: { model: "Entry", column: "status" },
  },
  {
    key: "publishedAt",
    label: "Published at",
    labelKey: "content_transfer.field.published_at",
    type: "date",
    source: { model: "Entry", column: "publishedAt" },
  },
  {
    key: "sortOrder",
    label: "Sort order",
    labelKey: "content_transfer.field.sort_order",
    type: "integer",
    source: { model: "Entry", column: "sortOrder" },
  },
  {
    key: "parentSlug",
    label: "Parent slug",
    labelKey: "content_transfer.field.parent_slug",
    type: "text",
    // Sourced on `parentId`, which is what it is derived FROM — the slug is a
    // rendering of that column rather than a computation about the row, so it
    // names a source and is asked the personal-data question like any other.
    source: { model: "Entry", column: "parentId" },
  },
  {
    key: "urlEncode",
    label: "URL key",
    labelKey: "content_transfer.field.url_key",
    type: "text",
    source: { model: "Entry", column: "urlEncode" },
  },
];

interface TypeField {
  key: string;
  label: string;
  type: ContentFieldType;
  taxonomyKey?: string;
}

/** The content type's declared fields, in its own order, minus the unexportable. */
async function fieldsOfType(typeKey: string): Promise<TypeField[]> {
  const type = await prisma.contentType.findUnique({
    where: { key: typeKey },
    select: {
      fields: {
        orderBy: [{ sortOrder: "asc" }],
        select: {
          labelOverride: true,
          field: { select: { key: true, label: true, type: true, config: true } },
        },
      },
    },
  });
  if (!type) {
    throw new BadRequestError({
      messageKey: "transfer.export.entries.unknown_type",
      params: { typeKey },
    });
  }

  return type.fields
    .filter((assignment) => !(assignment.field.type in UNEXPORTABLE_FIELD_TYPES))
    .map((assignment) => {
      const config = (assignment.field.config ?? {}) as { taxonomyKey?: string };
      return {
        key: assignment.field.key,
        label: assignment.labelOverride ?? assignment.field.label,
        type: assignment.field.type,
        ...(config.taxonomyKey ? { taxonomyKey: config.taxonomyKey } : {}),
      };
    });
}

/**
 * The type's fields, as columns (AC3, AC4).
 *
 * Dynamic because they are DATA — an instance decides what a product has, and
 * the answer is rows in `content_type_fields`. Every one sources `Entry.data`,
 * which is where the value is stored and which `personal-data.ts` does not list
 * among `Entry`'s personal columns.
 *
 * Appended after the static set, always, so two exports of two types share
 * their leading columns and read as the same file with a different tail.
 */
async function fieldColumns(filters: Record<string, unknown>): Promise<ExportColumn[]> {
  const typeKey = requireTypeKey(filters);
  const fields = await fieldsOfType(typeKey);
  return fields.map((field) => ({
    key: `${FIELD_PREFIX}${field.key}`,
    label: field.label,
    type: columnTypeForField(field.type),
    source: { model: "Entry", column: "data" },
  }));
}

/**
 * The filter this export cannot run without (D57.4).
 *
 * Refused rather than defaulted: there is no sensible default type, and serving
 * the union would be the file this design exists not to produce.
 */
function requireTypeKey(filters: Record<string, unknown>): string {
  const typeKey = typeof filters.typeKey === "string" ? filters.typeKey.trim() : "";
  if (!typeKey) {
    throw new BadRequestError({ messageKey: "transfer.export.entries.type_required" });
  }
  return typeKey;
}

/** One field's value, as a cell. */
function fieldCell(field: TypeField, data: Record<string, unknown>): SpreadsheetCell {
  const value = data[field.key];
  if (value === null || value === undefined) return "";

  switch (field.type) {
    case "BOOLEAN":
      return Boolean(value);
    case "NUMBER":
      return typeof value === "number" ? value : Number(value);
    case "MULTISELECT":
      return Array.isArray(value) ? value.map((item) => String(item)).join(LIST_SEPARATOR) : "";
    default:
      return typeof value === "string" ? value : JSON.stringify(value);
  }
}

interface EntryRelations {
  parentSlug: Map<string, string>;
  /** entry id → taxonomy key → the assigned terms' slugs, in a stable order. */
  terms: Map<string, Map<string, string[]>>;
  /** entry id → field key → the referenced entry's slug. */
  references: Map<string, Map<string, string>>;
}

/**
 * Everything a page needs from other tables, in a FIXED number of queries.
 *
 * Three reads for the whole page rather than three per row — the N+1 the
 * customer export's aggregates name, in its other common shape. `page` calls
 * this once and `count` never does.
 */
async function relationsFor(
  rows: { id: string; parentId: string | null; data: unknown }[],
  fields: TypeField[],
  scope: ExportScope,
): Promise<EntryRelations> {
  const ids = rows.map((row) => row.id);
  const parentIds = [...new Set(rows.map((row) => row.parentId).filter((id) => id !== null))];

  const referenceFields = fields.filter((field) => field.type === "REFERENCE");
  const referencedIds = [
    ...new Set(
      rows.flatMap((row) => {
        const data = (row.data ?? {}) as Record<string, unknown>;
        return referenceFields
          .map((field) => data[field.key])
          .filter((value): value is string => typeof value === "string" && value.length > 0);
      }),
    ),
  ];

  const [parents, assignments, referenced] = await Promise.all([
    parentIds.length === 0
      ? []
      : prisma.entry.findMany({
          // The narrowing is spread HERE rather than handed in pre-built, so
          // `organization-scope-reads.test.ts` can see it. It could not see the
          // first version — a `scopeWhere` parameter two hops from its builder
          // is a narrowing the scanner has no way to verify, and M53's Rule B
          // is that whoever built the parameter must demonstrably have put the
          // organisation in it. Prose would not have satisfied that, and should
          // not have.
          where: { id: { in: parentIds }, ...scope.where },
          select: { id: true, slug: true },
        }),
    ids.length === 0
      ? []
      : prisma.entryTerm.findMany({
          where: { entryId: { in: ids } },
          orderBy: [{ termId: "asc" }],
          select: {
            entryId: true,
            term: { select: { slug: true, taxonomy: { select: { key: true } } } },
          },
        }),
    referencedIds.length === 0
      ? []
      : prisma.entry.findMany({
          where: { id: { in: referencedIds }, ...scope.where },
          select: { id: true, slug: true },
        }),
  ]);

  const terms = new Map<string, Map<string, string[]>>();
  for (const assignment of assignments) {
    const byTaxonomy = terms.get(assignment.entryId) ?? new Map<string, string[]>();
    const key = assignment.term.taxonomy.key;
    byTaxonomy.set(key, [...(byTaxonomy.get(key) ?? []), assignment.term.slug]);
    terms.set(assignment.entryId, byTaxonomy);
  }

  const slugById = new Map(referenced.map((entry) => [entry.id, entry.slug]));
  const references = new Map<string, Map<string, string>>();
  for (const row of rows) {
    const data = (row.data ?? {}) as Record<string, unknown>;
    const byField = new Map<string, string>();
    for (const field of referenceFields) {
      const target = data[field.key];
      // A reference the caller's scope does not reach resolves to nothing
      // rather than to an id: an id would disclose that a row exists, and the
      // slug of an entry they may not see is the disclosure itself.
      if (typeof target === "string") {
        const slug = slugById.get(target);
        if (slug) byField.set(field.key, slug);
      }
    }
    references.set(row.id, byField);
  }

  return { parentSlug: new Map(parents.map((entry) => [entry.id, entry.slug])), terms, references };
}

/** The narrowing, from the caller's scope and the request's filters. */
function entryWhere(filters: Record<string, unknown>, scopeWhere: Record<string, unknown>) {
  const status = typeof filters.status === "string" ? filters.status : undefined;
  const range = (from: unknown, to: unknown) => {
    const bounds: Record<string, Date> = {};
    if (typeof from === "string" && from) bounds.gte = new Date(from);
    if (typeof to === "string" && to) bounds.lte = new Date(to);
    return Object.keys(bounds).length > 0 ? bounds : undefined;
  };
  const updatedAt = range(filters.updatedFrom, filters.updatedTo);
  return {
    ...scopeWhere,
    contentType: { key: requireTypeKey(filters) },
    ...(typeof filters.locale === "string" && filters.locale ? { locale: filters.locale } : {}),
    ...(status ? { status: status as EntryStatus } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export const entriesExport = defineExporter({
  key: "content.entries",
  label: "Content entries",
  labelKey: "content_transfer.export.content_entries.label",
  description:
    "Entries of ONE content type, with that type's own fields as columns. The content type is required — " +
    "an entry's columns are its type's, so the union of every type would be a file whose header " +
    "changes when an unrelated type gains a field. Group, gallery, album, image and video fields " +
    "are deliberately absent: a spreadsheet cannot carry them and an asset id means nothing in " +
    "another instance. Taxonomy, reference and multi-select fields are written as slugs and " +
    "values joined by “; ”.",
  descriptionKey: "content_transfer.export.content_entries.description",
  permission: "content_types.export",
  fileStem: "entries",
  // The grid this exporter is the file version of (T57.8): a saved view may
  // drive an export only of the screen it was saved on.
  savedViewResource: "entries",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    // `typeKey` is not marked required here because the engine coerces filters
    // through this schema before the definition sees them, and a missing one
    // must be refused with a message an operator can act on rather than with a
    // schema error naming a JSON path. `requireTypeKey` does it.
    properties: {
      typeKey: {
        type: "string",
        label: "Content type",
        labelKey: "content_transfer.filter.content_type.label",
      },
      locale: {
        type: "string",
        label: "Language",
        labelKey: "content_transfer.filter.language.label",
      },
      status: {
        type: "string",
        label: "Status",
        labelKey: "content_transfer.filter.status.label",
        options: [
          {
            value: "DRAFT",
            label: "Draft",
            labelKey: "content_transfer.filter.status.option.draft",
          },
          {
            value: "PUBLISHED",
            label: "Published",
            labelKey: "content_transfer.filter.status.option.published",
          },
          {
            value: "ARCHIVED",
            label: "Archived",
            labelKey: "content_transfer.filter.status.option.archived",
          },
        ],
      },
      updatedFrom: {
        type: "string",
        label: "Changed from",
        labelKey: "content_transfer.filter.updated_from.label",
      },
      updatedTo: {
        type: "string",
        label: "Changed until",
        labelKey: "content_transfer.filter.updated_to.label",
      },
    },
  },
  scope: {
    model: "Entry",
    listPermission: "content_types.list",
    // The one real owner column in the codebase: `Entry.authorId` names the
    // operator who wrote the piece, so an `:own` grant has an honest meaning
    // here and is honoured rather than refused.
    owner: { field: "authorId", column: Prisma.raw('"author_id"') },
  },
  columns: STATIC_COLUMNS,
  dynamicColumns: (filters) => fieldColumns(filters),
  cursorField: "id",

  count: (context) =>
    prisma.entry.count({ where: entryWhere(context.filters, context.scope.where) }),

  page: async (context, after) => {
    const typeKey = requireTypeKey(context.filters);
    const fields = await fieldsOfType(typeKey);
    const rows = await prisma.entry.findMany({
      where: entryWhere(context.filters, context.scope.where),
      orderBy: { id: "asc" },
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
      select: {
        id: true,
        slug: true,
        locale: true,
        title: true,
        status: true,
        publishedAt: true,
        sortOrder: true,
        parentId: true,
        urlEncode: true,
        data: true,
      },
    });

    const relations = await relationsFor(rows, fields, context.scope);

    const out: ExportRow[] = rows.map((entry) => {
      const data = (entry.data ?? {}) as Record<string, unknown>;
      const row: ExportRow = {
        typeKey,
        slug: entry.slug,
        locale: entry.locale,
        title: entry.title,
        status: entry.status,
        publishedAt: entry.publishedAt?.toISOString() ?? "",
        sortOrder: entry.sortOrder,
        parentSlug: entry.parentId ? (relations.parentSlug.get(entry.parentId) ?? "") : "",
        urlEncode: entry.urlEncode,
      };
      for (const field of fields) {
        const key = `${FIELD_PREFIX}${field.key}`;
        if (field.type === "TAXONOMY") {
          const slugs = field.taxonomyKey
            ? (relations.terms.get(entry.id)?.get(field.taxonomyKey) ?? [])
            : [];
          row[key] = slugs.join(LIST_SEPARATOR);
          continue;
        }
        if (field.type === "REFERENCE") {
          row[key] = relations.references.get(entry.id)?.get(field.key) ?? "";
          continue;
        }
        row[key] = fieldCell(field, data);
      }
      return row;
    });

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});
