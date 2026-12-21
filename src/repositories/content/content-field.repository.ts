import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { ContentFieldType } from "../../generated/prisma/enums.js";
import { itemMemberJsonPath } from "../../services/fields/capabilities/repeatable.js";

/**
 * ContentFieldDefinition — the shared pool of reusable content fields. Sibling
 * of the form-field repository; only this layer touches Prisma for content
 * fields.
 */

export interface ContentFieldScalarData {
  key?: string;
  label?: string;
  type?: ContentFieldType;
  placeholder?: string | null;
  helpText?: string | null;
  config?: Prisma.InputJsonValue | null;
  /** The named shape this definition's members came from (M58 T58.4). */
  fieldSetKey?: string | null;
  requiredByDefault?: boolean;
  minLength?: number | null;
  maxLength?: number | null;
  isActive?: boolean;
}

function toScalarWrite(data: ContentFieldScalarData) {
  return {
    ...(data.key !== undefined ? { key: data.key } : {}),
    ...(data.label !== undefined ? { label: data.label } : {}),
    ...(data.type !== undefined ? { type: data.type } : {}),
    ...(data.placeholder !== undefined ? { placeholder: data.placeholder } : {}),
    ...(data.helpText !== undefined ? { helpText: data.helpText } : {}),
    ...(data.config !== undefined
      ? { config: data.config === null ? Prisma.DbNull : data.config }
      : {}),
    ...(data.fieldSetKey !== undefined ? { fieldSetKey: data.fieldSetKey } : {}),
    ...(data.requiredByDefault !== undefined ? { requiredByDefault: data.requiredByDefault } : {}),
    ...(data.minLength !== undefined ? { minLength: data.minLength } : {}),
    ...(data.maxLength !== undefined ? { maxLength: data.maxLength } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
  };
}

/**
 * How many live entries still answer one field INSIDE a repeatable item
 * (M35 T35.2c).
 *
 * Asked before an item field is removed, because removing one is destructive
 * and irreversible: the values go with the declaration and no version history
 * covers a field nobody declares any more.
 *
 * Raw SQL because the question is about the shape of a JSON document — "does
 * any element of this array carry this key" — which Prisma's filter language
 * cannot ask. `jsonb_array_elements` is lateral over the array, so a field that
 * is not an array contributes nothing rather than erroring, and the
 * `?` operator is served by the GIN index on `entries.data`.
 *
 * Soft-deleted entries are excluded. A trashed entry's values are not a reason
 * to refuse an operator a change, and counting them would make the refusal
 * un-clearable without a purge.
 */
export async function countEntriesHoldingItemField(
  fieldKey: string,
  itemFieldPath: string | readonly string[],
): Promise<number> {
  const path = typeof itemFieldPath === "string" ? [itemFieldPath] : itemFieldPath;
  // F-174: a path, not a key. `["address", "street"]` is the `street` of each
  // `address` item inside each item, so a member nested in a group is counted
  // as well as one at the first level. The jsonpath walks every array it meets
  // (lax mode wraps a lone object and skips what is not one), which is what the
  // lateral join did for the single level.
  const jsonPath = itemMemberJsonPath(`$.${JSON.stringify(fieldKey)}`, path);
  const rows = await prisma.$queryRaw<{ n: bigint | null }[]>`
    SELECT COALESCE(SUM(jsonb_array_length(jsonb_path_query_array(e."data", ${jsonPath}::jsonpath))), 0)::bigint AS n
    FROM "entries" e
    WHERE e."deleted_at" IS NULL
      AND jsonb_typeof(e."data" -> ${fieldKey}) = 'array'
  `;
  return Number(rows[0]?.n ?? 0);
}

/**
 * How many live entries hold `option` in the field at `fieldKey` (F-175).
 * A single choice stores the bare string and a multiple one an array of them,
 * so both shapes are asked, as the spec sheet's own count does.
 */
export async function countEntriesHoldingOption(fieldKey: string, option: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*)::bigint AS n
    FROM "entries" e
    WHERE e."deleted_at" IS NULL
      AND (
        e."data" -> ${fieldKey} = to_jsonb(${option}::text)
        OR (
          jsonb_typeof(e."data" -> ${fieldKey}) = 'array'
          AND e."data" -> ${fieldKey} @> jsonb_build_array(${option}::text)
        )
      )
  `;
  return Number(rows[0]?.n ?? 0);
}

/**
 * Entries whose `data` holds a value at this address (#825).
 *
 * Counted by ADDRESS, not by the content types the definition is attached to: a
 * rename changes what `data -> key` means for every row that has one, and an
 * entry can hold a key its current type no longer declares — which is precisely
 * the state an unguarded rename produces. Counting attachments would report `0`
 * for exactly the rows a previous rename orphaned.
 */
export async function countEntriesHoldingField(fieldKey: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*)::bigint AS n
    FROM "entries" e
    WHERE e."deleted_at" IS NULL
      AND e."data" ? ${fieldKey}
  `;
  return Number(rows[0]?.n ?? 0);
}

/**
 * Move every stored value from one address to the other, in two statements
 * (#825). Returns the number of entry rows rewritten — the figure the audit
 * entry carries, because "a rename was forced" without a count says nothing
 * about how much it moved.
 *
 * ## Versions are rewritten too, and that is the arguable half
 *
 * An `EntryVersion` is a snapshot, and rewriting a snapshot normally falsifies
 * the record. Not here: the VALUES are untouched, only the address moves. A
 * version exists so an editor can restore content, and a version addressed under
 * a key nothing declares any more restores nothing — it would re-orphan the
 * values the rename just rescued, one rollback later. Preserving the old address
 * would preserve a fact nobody can use at the cost of the thing versions are for.
 *
 * ## What `||` does when both addresses exist
 *
 * The old value wins. That can only happen when a row already held the new key
 * without any definition declaring it — orphaned data from an earlier rename —
 * and the live field's values are the ones worth keeping. The refusal message
 * names both counts so an operator forcing this has been told.
 */
export async function renameFieldKeyInEntries(
  tx: Prisma.TransactionClient,
  oldKey: string,
  newKey: string,
): Promise<number> {
  const entries = await tx.$executeRaw`
    UPDATE "entries"
    SET "data" = ("data" - ${oldKey}) || jsonb_build_object(${newKey}::text, "data" -> ${oldKey})
    WHERE "deleted_at" IS NULL
      AND "data" ? ${oldKey}
  `;
  await tx.$executeRaw`
    UPDATE "entry_versions"
    SET "data" = ("data" - ${oldKey}) || jsonb_build_object(${newKey}::text, "data" -> ${oldKey})
    WHERE "data" ? ${oldKey}
  `;
  return entries;
}

/**
 * Entries **of one content type** holding a value at this address (#844).
 *
 * Scoped to the type, unlike `countEntriesHoldingField`, and the difference is
 * the whole point: detaching a field from one type orphans its values on that
 * type's entries and leaves every other type that shares the definition
 * untouched. A count over all entries would report a consequence this act does
 * not have, which is worse than no count — an operator who sees 400 and only 12
 * of them are theirs has been told something false.
 */
export async function countTypeEntriesHoldingField(
  contentTypeId: string,
  fieldKey: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*)::bigint AS n
    FROM "entries" e
    WHERE e."deleted_at" IS NULL
      AND e."content_type_id" = ${contentTypeId}
      AND e."data" ? ${fieldKey}
  `;
  return Number(rows[0]?.n ?? 0);
}

export async function listContentFieldsPage(
  includeInactive: boolean,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.ContentFieldDefinitionWhereInput;
    orderBy?: Prisma.ContentFieldDefinitionOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), ...(includeInactive ? {} : { isActive: true }) };
  const [rows, total] = await prisma.$transaction([
    prisma.contentFieldDefinition.findMany({
      where,
      orderBy: orderBy ?? { createdAt: "asc" },
      skip,
      take,
    }),
    prisma.contentFieldDefinition.count({ where }),
  ]);
  return { rows, total };
}

export function findContentFieldById(id: string) {
  return prisma.contentFieldDefinition.findUnique({ where: { id } });
}

export function findContentFieldByKey(key: string) {
  return prisma.contentFieldDefinition.findUnique({ where: { key } });
}

export function createContentField(
  data: ContentFieldScalarData & { key: string; label: string; type: ContentFieldType },
) {
  return prisma.contentFieldDefinition.create({
    data: toScalarWrite(data) as Prisma.ContentFieldDefinitionCreateInput,
  });
}

export function updateContentField(
  id: string,
  data: ContentFieldScalarData,
  // The rename path writes the definition and moves the stored values in ONE
  // transaction (#825), so this takes the client rather than opening its own.
  client: Prisma.TransactionClient = prisma,
) {
  return client.contentFieldDefinition.update({ where: { id }, data: toScalarWrite(data) });
}

/** Soft-retire a field so it leaves the picker without breaking historical use. */
export function deactivateContentField(id: string) {
  return prisma.contentFieldDefinition.update({ where: { id }, data: { isActive: false } });
}

/** How many content types currently attach this field (blocks a hard delete). */
export function countAssignmentsForField(fieldId: string) {
  return prisma.contentTypeField.count({ where: { fieldId } });
}

/**
 * The content types that attach this field (#1422): each one's composed pages
 * render the definition, so an edit to it is an edit to all of them.
 */
export async function listTypeIdsAttachingField(fieldId: string): Promise<string[]> {
  const rows = await prisma.contentTypeField.findMany({
    where: { fieldId },
    select: { contentTypeId: true },
  });
  return rows.map((row) => row.contentTypeId);
}

export function deleteContentField(id: string) {
  return prisma.contentFieldDefinition.delete({ where: { id } });
}

/**
 * Rewrite every stored value at one address through `migrate` (#1089).
 *
 * The widening twin of {@link renameFieldKeyInEntries}: that one moves values
 * between addresses without touching them, this one rewrites values in place
 * without moving them. Both run inside the caller's transaction, so a failure
 * leaves the definition and the entries as they were (W8.22 AC6).
 *
 * Read-modify-write per row rather than one SQL expression, and deliberately:
 * the migration is a TypeScript function declared beside the pair it belongs to
 * in `field-widening.ts`, where a reviewer can read it next to the reason the
 * pair is lossless. Expressing each one as jsonb SQL would put the rule in a
 * second place and in a second language. The volume is bounded by how many
 * entries hold a value at one field's address on one content type, and a
 * conversion is a rare, deliberate, operator-initiated act.
 *
 * Versions are rewritten too, for the reason the rename gives: a snapshot whose
 * values no longer satisfy the live declaration restores content the editor
 * then cannot save.
 */
export async function migrateFieldValuesInEntries(
  tx: Prisma.TransactionClient,
  key: string,
  migrate: (value: unknown) => unknown,
): Promise<number> {
  let rewritten = 0;

  const entries = await tx.entry.findMany({
    where: { deletedAt: null, data: { path: [key], not: Prisma.DbNull } },
    select: { id: true, data: true },
  });
  for (const row of entries) {
    const data = { ...(row.data as Record<string, unknown>) };
    data[key] = migrate(data[key]);
    await tx.entry.update({ where: { id: row.id }, data: { data: data as Prisma.InputJsonValue } });
    rewritten += 1;
  }

  const versions = await tx.entryVersion.findMany({
    where: { data: { path: [key], not: Prisma.DbNull } },
    select: { id: true, data: true },
  });
  for (const row of versions) {
    const data = { ...(row.data as Record<string, unknown>) };
    data[key] = migrate(data[key]);
    await tx.entryVersion.update({
      where: { id: row.id },
      data: { data: data as Prisma.InputJsonValue },
    });
  }

  return rewritten;
}
