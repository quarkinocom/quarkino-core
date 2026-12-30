import { claimed } from "../../database/record-version.js";
import { deleteIfPresent } from "../../database/claim.js";
import { prisma } from "../../database/prisma.js";
import { bustRedirects } from "../../lib/cache/redirect-cache.js";
import { recordPatternChange, typePatternInForce } from "../../services/seo/address-rules.js";
import { assertPermutation, nextSortOrder } from "../../utils/ordering.js";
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

/** A type's config, with only the fields `namesIn` finds named in it. */
export type ContentTypeNamedFields = Pick<ContentTypeWithFields, "config" | "fields">;

/**
 * A type with the few fields its own config names, for a read that serves those
 * and no others (#334). The product type carries some twenty-four fields, each
 * a wide row of its own, and a product list read and built all of them on every
 * request to serve the ones on its cards, which by default are none: then this
 * is one read of one row.
 */
export async function findContentTypeNamedFields(
  key: string,
  namesIn: (config: unknown) => readonly string[],
): Promise<ContentTypeNamedFields | null> {
  const type = await prisma.contentType.findUnique({
    where: { key },
    select: { id: true, config: true },
  });
  if (!type) return null;
  const names = namesIn(type.config);
  const fields =
    names.length === 0
      ? []
      : await prisma.contentTypeField.findMany({
          where: { contentTypeId: type.id, field: { key: { in: [...names] } } },
          ...contentTypeInclude.fields,
        });
  return { config: type.config, fields };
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
): Promise<{ entries: number; fields: number; templates: number }> {
  const [entries, fields, templates] = await Promise.all([
    prisma.entry.count({ where: { contentTypeId: id } }),
    prisma.contentTypeField.count({ where: { contentTypeId: id } }),
    // F-353: soft-deleted ones too — they are the "stay deleted" memory a
    // cascade would erase, so the seeder would bring the preset back.
    prisma.layoutTemplate.count({ where: { contentTypeId: id } }),
  ]);
  return { entries, fields, templates };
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

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Take the row and read its config under the lock (F-177).
 *
 * A type's `config` is ONE column shared by sections written by different
 * endpoints: the config save writes everything but `sale`, the sale-rules save
 * writes `sale` alone. Each used to build the whole value from a read made
 * before its write and replace the column, so two saves in the same moment
 * overwrote each other and the later one silently took the earlier one's
 * section back. Both writes now read and write inside one transaction that
 * holds this lock, so they run one after the other and each starts from what
 * the other left.
 */
async function lockContentTypeConfig(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<{ config: unknown; updatedAt: Date } | null> {
  const rows = await tx.$queryRaw<{ config: unknown; updated_at: Date }[]>`
    SELECT "config", "updated_at" FROM "content_types" WHERE "id" = ${id} FOR UPDATE`;
  const row = rows[0];
  return row ? { config: row.config, updatedAt: row.updated_at } : null;
}

/**
 * The config save: the sections the caller sent are written, the `sale` section
 * the row holds AT THIS MOMENT is kept (F-177). `data.config` must not carry
 * `sale`; the sale rules have their own endpoint.
 */
export async function updateContentTypeKeepingSale(
  id: string,
  data: ContentTypeScalarData,
  options: {
    /** The version the change is based on; a type that has moved since is not written (#95). */
    expected?: Date | undefined;
    /** Whether a changed path pattern leaves one redirect rule behind it (#304). */
    redirectOldAddresses: boolean;
  },
): Promise<ContentTypeWithFields> {
  const { expected } = options;
  let addressesMoved = false;
  const written = await prisma.$transaction(async (tx) => {
    if (expected) {
      await claimed(
        tx.contentType.updateMany({
          where: { id, updatedAt: expected },
          data: { updatedAt: new Date() },
        }),
      );
    }
    let config = data.config;
    let before: unknown;
    if (config !== undefined) {
      const locked = await lockContentTypeConfig(tx, id);
      before = locked?.config;
      const sale = isJsonObject(locked?.config) ? locked.config.sale : undefined;
      const keep = sale !== undefined && sale !== null;
      if (config === null) {
        config = keep ? { sale } : null;
      } else if (keep) {
        config = { ...(config as Record<string, unknown>), sale };
      }
    }
    const updated = await tx.contentType.update({
      where: { id },
      data: toScalarWrite({ ...data, config }),
      include: contentTypeInclude,
    });
    if (config !== undefined) {
      addressesMoved = await recordPatternChange(tx, {
        subject: { kind: "type", key: updated.key },
        from: typePatternInForce(before),
        to: typePatternInForce(updated.config),
        keepOldAddresses: options.redirectOldAddresses,
      });
    }
    return updated;
  });
  // After the commit, as a moved entry's redirects are.
  if (addressesMoved) await bustRedirects();
  return written;
}

/**
 * The sale-rules save: the `sale` section alone, merged into what the row holds
 * now (F-177). Every other section of the config is left exactly as it is, and
 * a stale token is judged against the locked row, not a read made earlier.
 */
export function mergeContentTypeSale(
  id: string,
  change: {
    enabled?: boolean;
    values: Record<string, Prisma.InputJsonValue | null>;
    /** Keys whose override is taken away, so the rule inherits again (F-356). */
    unset?: readonly string[];
    /** The `updatedAt` the caller read; judged under the lock when given. */
    expectedUpdatedAt?: string;
  },
  /** What must still hold of the values, asked and kept inside the write. */
  before?: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<ContentTypeWithFields | "stale" | null> {
  return prisma.$transaction(async (tx) => {
    await before?.(tx);
    const locked = await lockContentTypeConfig(tx, id);
    if (!locked) return null;
    if (change.expectedUpdatedAt && change.expectedUpdatedAt !== locked.updatedAt.toISOString()) {
      return "stale" as const;
    }
    const whole = isJsonObject(locked.config) ? locked.config : {};
    const stored = isJsonObject(whole.sale) ? whole.sale : {};
    const storedValues = isJsonObject(stored.values) ? stored.values : {};
    const sale = {
      enabled: change.enabled !== undefined ? change.enabled : stored.enabled === true,
      values: Object.fromEntries(
        Object.entries({ ...storedValues, ...change.values }).filter(
          ([key]) => !change.unset?.includes(key),
        ),
      ),
    };
    return tx.contentType.update({
      where: { id },
      data: { config: { ...whole, sale } as Prisma.InputJsonValue },
      include: contentTypeInclude,
    });
  });
}

/** How many entries exist for a type — used to guard `kind` changes / deletes. */
// --- field assignments (the join) ------------------------------------------

/**
 * Attach a field at the requested position if it is free, otherwise after the
 * last one (F-345, #1088), the position read and written under the lock every
 * other writer of this type's positions takes (`nextSortOrder`). Read outside
 * the transaction, two attaches saw the same free position and took it both.
 */
export function attachFieldAtFreePosition(
  contentTypeId: string,
  requested: number | undefined,
  assignment: Omit<ContentFieldAssignment, "sortOrder">,
) {
  return prisma.$transaction(async (tx) => {
    const afterLast = await nextSortOrder(tx, tx.contentTypeField, { contentTypeId });
    const taken =
      requested === undefined
        ? true
        : (await tx.contentTypeField.count({ where: { contentTypeId, sortOrder: requested } })) > 0;
    const sortOrder = requested !== undefined && !taken ? requested : afterLast;
    return attachField(contentTypeId, { ...assignment, sortOrder }, tx);
  });
}

function storedCondition(condition: ContentFieldAssignment["visibleWhen"]) {
  return condition == null ? Prisma.DbNull : { field: condition.field, equals: condition.equals };
}

/** Change an attached field where it stands (#349); false when it is not attached any more. */
export async function updateAttachedField(
  contentTypeId: string,
  fieldId: string,
  change: Partial<Omit<ContentFieldAssignment, "fieldId" | "sortOrder" | "computed">>,
): Promise<boolean> {
  const { visibleWhen, ...rest } = change;
  const { count } = await prisma.contentTypeField.updateMany({
    where: { contentTypeId, fieldId },
    data: {
      ...rest,
      ...(visibleWhen !== undefined ? { visibleWhen: storedCondition(visibleWhen) } : {}),
    },
  });
  return count > 0;
}

export function attachField(
  contentTypeId: string,
  assignment: ContentFieldAssignment,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  const { visibleWhen, computed, ...rest } = assignment;
  return client.contentTypeField.create({
    data: {
      contentTypeId,
      ...rest,
      // Written key by key rather than spread, so the column can only ever
      // hold the two keys the contract declares. `DbNull` and not `null`: a
      // nullable Json column takes two different nulls in Prisma, and the JS
      // one means "the JSON value null", which would store a condition whose
      // every key is missing rather than no condition at all.
      visibleWhen: storedCondition(visibleWhen),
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

/** The keys of the content types these entries are of, each once. */
export async function listTypeKeysOfEntries(entryIds: string[]): Promise<string[]> {
  const types = await prisma.contentType.findMany({
    where: { entries: { some: { id: { in: entryIds } } } },
    select: { key: true },
  });
  return types.map((type) => type.key);
}

/** What decides whether, and where, the entries of these types have a page. */
export function findContentTypesForAddresses(ids: readonly string[]) {
  return prisma.contentType.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, key: true, config: true, isRoutable: true },
  });
}
