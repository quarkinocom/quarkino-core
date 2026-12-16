import { deleteIfPresent } from "../../database/claim.js";
import { prisma } from "../../database/prisma.js";
import { assertPermutation } from "../../utils/ordering.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { ContentTypeKind } from "../../generated/prisma/enums.js";
import type { FieldCondition } from "../../services/fields/types.js";
import type { FieldComputation } from "../../services/fields/compute.js";

/**
 * ContentType — a content blueprint plus its field assignments. Sibling of the
 * form repository. A type is always loadable with its ordered fields (each with
 * its definition), like `FormWithFields`.
 */

const contentTypeInclude = {
  fields: {
    include: { field: true },
    orderBy: { sortOrder: "asc" },
  },
} satisfies Prisma.ContentTypeInclude;

export type ContentTypeWithFields = Prisma.ContentTypeGetPayload<{
  include: typeof contentTypeInclude;
}>;

export interface ContentTypeScalarData {
  key?: string;
  name?: string;
  kind?: ContentTypeKind;
  description?: string | null;
  isRoutable?: boolean;
  isActive?: boolean;
  searchable?: boolean;
  config?: Prisma.InputJsonValue | null;
}

export interface ContentFieldAssignment {
  fieldId: string;
  sortOrder: number;
  required: boolean;
  labelOverride: string | null;
  group: string | null;
  /** The visibility condition, already validated against this type's fields. */
  visibleWhen?: FieldCondition | null;
  /** 🔒 Permissions, already checked to be reachable by some capability. */
  readPermission?: string | null;
  writePermission?: string | null;
  /** The derivation, already validated against this type's fields (M58 T58.5). */
  computed?: FieldComputation | null;
}

function toScalarWrite(data: ContentTypeScalarData) {
  return {
    ...(data.key !== undefined ? { key: data.key } : {}),
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.kind !== undefined ? { kind: data.kind } : {}),
    ...(data.description !== undefined ? { description: data.description } : {}),
    ...(data.isRoutable !== undefined ? { isRoutable: data.isRoutable } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
    ...(data.searchable !== undefined ? { searchable: data.searchable } : {}),
    ...(data.config !== undefined
      ? { config: data.config === null ? Prisma.DbNull : data.config }
      : {}),
  };
}

export function listContentTypes(kind?: ContentTypeKind) {
  return prisma.contentType.findMany({
    where: kind ? { kind } : {},
    orderBy: { createdAt: "asc" },
  });
}

/**
 * The paginated read behind `GET /admin/content-types` (#531). The unpaginated
 * sibling stays: case administration needs every type to build its picker.
 */
export async function listContentTypesPage(
  kind: ContentTypeKind | undefined,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.ContentTypeWhereInput;
    orderBy?: Prisma.ContentTypeOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), ...(kind ? { kind } : {}) };
  const [rows, total] = await prisma.$transaction([
    prisma.contentType.findMany({ where, orderBy: orderBy ?? { createdAt: "asc" }, skip, take }),
    prisma.contentType.count({ where }),
  ]);
  return { rows, total };
}

export function findContentTypeById(id: string): Promise<ContentTypeWithFields | null> {
  return prisma.contentType.findUnique({ where: { id }, include: contentTypeInclude });
}

export function findContentTypeByKey(key: string): Promise<ContentTypeWithFields | null> {
  return prisma.contentType.findUnique({ where: { key }, include: contentTypeInclude });
}

/** The subset of the given keys that exist (batch existence check). */
export async function existingContentTypeKeys(keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await prisma.contentType.findMany({
    where: { key: { in: keys } },
    select: { key: true },
  });
  return new Set(rows.map((r) => r.key));
}

/**
 * How much still depends on a type, instance-wide (M71 T71.8): its entries in
 * every organisation, deleted ones included (they can be restored), and the
 * fields attached to it. A type is instance-wide, so the count is too.
 */
export async function countContentTypeDependents(
  id: string,
): Promise<{ entries: number; fields: number }> {
  const [entries, fields] = await Promise.all([
    prisma.entry.count({ where: { contentTypeId: id } }),
    prisma.contentTypeField.count({ where: { contentTypeId: id } }),
  ]);
  return { entries, fields };
}

/** Delete a type nothing depends on, and say whether it was there (`removeContentType`). */
export function deleteContentType(id: string): Promise<boolean> {
  return deleteIfPresent(prisma.contentType, { id });
}

export function createContentType(
  data: ContentTypeScalarData & { key: string; name: string; kind: ContentTypeKind },
): Promise<ContentTypeWithFields> {
  return prisma.contentType.create({
    data: toScalarWrite(data) as Prisma.ContentTypeCreateInput,
    include: contentTypeInclude,
  });
}

export function updateContentType(
  id: string,
  data: ContentTypeScalarData,
): Promise<ContentTypeWithFields> {
  return prisma.contentType.update({
    where: { id },
    data: toScalarWrite(data),
    include: contentTypeInclude,
  });
}

/** How many entries exist for a type — used to guard `kind` changes / deletes. */
// --- field assignments (the join) ------------------------------------------

export function attachField(contentTypeId: string, assignment: ContentFieldAssignment) {
  const { visibleWhen, computed, ...rest } = assignment;
  return prisma.contentTypeField.create({
    data: {
      contentTypeId,
      ...rest,
      // Written key by key rather than spread, so the column can only ever
      // hold the two keys the contract declares. `DbNull` and not `null`: a
      // nullable Json column takes two different nulls in Prisma, and the JS
      // one means "the JSON value null", which would store a condition whose
      // every key is missing rather than no condition at all.
      visibleWhen:
        visibleWhen == null
          ? Prisma.DbNull
          : { field: visibleWhen.field, equals: visibleWhen.equals },
      // Serialised through `JSON.parse(JSON.stringify(...))` rather than spread:
      // a computation is a recursive tree, and writing it key by key would mean
      // a second implementation of its shape here.
      computed:
        computed == null
          ? Prisma.DbNull
          : (JSON.parse(JSON.stringify(computed)) as Prisma.InputJsonValue),
    },
  });
}

export function detachField(contentTypeId: string, fieldId: string) {
  return prisma.contentTypeField.deleteMany({ where: { contentTypeId, fieldId } });
}

/**
 * Renumbers a type's field assignments to match `orderedFieldIds` exactly, in a
 * single transaction so a failure leaves the previous order intact.
 *
 * 🔴 This comment used to end "Ids not belonging to the type are ignored by the
 * scoped `updateMany`", recorded as intended behaviour (#843). It is the right
 * answer for a cross-type WRITE and the wrong one for TOTALITY: the foreign id
 * was correctly prevented from writing anything and still **consumed an index**,
 * so naming somebody else's field shifted this type's whole order by one. The
 * guard against the cross-type write was what produced the cross-type effect.
 *
 * The scoping stays — it is the wall behind the check — and `assertPermutation`
 * now refuses the request before any of it runs.
 */
export function reorderFields(contentTypeId: string, orderedFieldIds: string[]) {
  return prisma.$transaction(async (tx) => {
    const attached = await tx.contentTypeField.findMany({
      where: { contentTypeId },
      select: { fieldId: true },
    });
    // 🔴 Read and asserted INSIDE the transaction that renumbers (#975). The
    // scoped `updateMany` below already refuses to write a field belonging to
    // another type — and still lets it CONSUME an index, which is how a foreign
    // id used to shift this type's whole order by one.
    assertPermutation(
      attached.map((row) => row.fieldId),
      orderedFieldIds,
      "content.field_reorder_not_a_permutation",
    );
    for (const [index, fieldId] of orderedFieldIds.entries()) {
      await tx.contentTypeField.updateMany({
        where: { contentTypeId, fieldId },
        data: { sortOrder: index },
      });
    }
  });
}
