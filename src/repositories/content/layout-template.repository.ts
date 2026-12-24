import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { ListDateContext, ListQueryInput } from "../../utils/list-query.js";
import { resolvePage } from "../../utils/pagination.js";
import { layoutTemplateListContract } from "../../models/content/layout-template.schemas.js";

/**
 * LayoutTemplate and its mirrored structure (M46 T46.2a). Only this layer
 * touches Prisma for templates.
 *
 * Every read excludes soft-deleted templates. The soft delete exists for the
 * SEEDER — it is how a preset the owner threw away stays thrown away across a
 * re-seed — so a template that is deleted must be invisible everywhere else, or
 * the mechanism becomes a way for deleted things to keep showing up.
 */

const templateInclude = {
  contentType: { select: { name: true } },
  rows: {
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    include: {
      columns: {
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        include: { blocks: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] } },
      },
    },
  },
} satisfies Prisma.LayoutTemplateInclude;

export type TemplateWithStructure = Prisma.LayoutTemplateGetPayload<{
  include: typeof templateInclude;
}>;

export function findTemplateById(id: string): Promise<TemplateWithStructure | null> {
  return prisma.layoutTemplate.findFirst({
    where: { id, deletedAt: null },
    include: templateInclude,
  });
}

export function findTemplateByKey(key: string): Promise<TemplateWithStructure | null> {
  return prisma.layoutTemplate.findFirst({
    where: { key, deletedAt: null },
    include: templateInclude,
  });
}

/**
 * Whether a key has EVER been used, soft-deleted rows included.
 *
 * The seeder's question, and deliberately not `findTemplateByKey`'s: a preset
 * the owner deleted must not be recreated, and a read that hides it would make
 * the seeder recreate it every release.
 */
export async function templateKeyTaken(key: string): Promise<boolean> {
  return (await prisma.layoutTemplate.count({ where: { key } })) > 0;
}

/** Which templates a list keeps, beside its search and dates. */
export interface TemplateFilters {
  contentTypeId?: string;
  /** Only those made for no type in particular, or only those made for one. */
  forAnyType?: boolean;
  /** Only those the instance shipped with, or only those operators made. */
  isSeeded?: boolean;
}

export async function listTemplates(
  query: ListQueryInput,
  { contentTypeId, forAnyType, isSeeded }: TemplateFilters = {},
  /** Built by the service when the request names a calendar — a repository reads no settings. */
  dateContext?: ListDateContext,
): Promise<{ items: TemplateWithStructure[]; total: number }> {
  const page = resolvePage(query);
  const resolved = layoutTemplateListContract.resolve(query, dateContext);
  const where: Prisma.LayoutTemplateWhereInput = {
    deletedAt: null,
    // F-354: "which may I use here" includes the templates made for any type,
    // which is what applying accepts.
    ...(contentTypeId ? { OR: [{ contentTypeId }, { contentTypeId: null }] } : {}),
    ...(isSeeded === undefined ? {} : { isSeeded }),
    // Under the type's own condition and not beside it, so both can be asked.
    AND: [
      resolved.where,
      forAnyType === undefined ? {} : { contentTypeId: forAnyType ? null : { not: null } },
    ],
  };
  const [items, total] = await Promise.all([
    prisma.layoutTemplate.findMany({
      where,
      orderBy: resolved.orderBy,
      skip: page.skip,
      take: page.pageSize,
      include: templateInclude,
    }),
    prisma.layoutTemplate.count({ where }),
  ]);
  return { items, total };
}

/** One row of a template's structure, as the writers describe it. */
export interface TemplateRowInput {
  shape: string;
  widths: readonly number[];
  columns: { blocks: { blockTypeId: string; data: Prisma.InputJsonValue | null }[] }[];
}

export interface TemplateScalarInput {
  key: string;
  name: string;
  description?: string | null;
  contentTypeId?: string | null;
}

/**
 * Create a template and its whole structure in one transaction.
 *
 * Whole, and not row-by-row: a template that exists with half its rows is a
 * template somebody will apply, and the page they get is one nobody designed.
 */
export function createTemplate(
  scalar: TemplateScalarInput,
  rows: readonly TemplateRowInput[],
  opts: { isSeeded?: boolean } = {},
): Promise<TemplateWithStructure> {
  return prisma.layoutTemplate.create({
    data: {
      key: scalar.key,
      name: scalar.name,
      description: scalar.description ?? null,
      contentTypeId: scalar.contentTypeId ?? null,
      isSeeded: opts.isSeeded ?? false,
      rows: {
        create: rows.map((row, rowIndex) => ({
          shape: row.shape,
          sortOrder: rowIndex,
          columns: {
            create: row.widths.map((width, columnIndex) => ({
              width,
              sortOrder: columnIndex,
              blocks: {
                create: (row.columns[columnIndex]?.blocks ?? []).map((block, blockIndex) => ({
                  blockTypeId: block.blockTypeId,
                  sortOrder: blockIndex,
                  ...(block.data === null ? {} : { data: block.data }),
                })),
              },
            })),
          },
        })),
      },
    },
    include: templateInclude,
  });
}

export function updateTemplateScalars(
  id: string,
  data: Partial<Omit<TemplateScalarInput, "key">>,
): Promise<TemplateWithStructure> {
  return prisma.layoutTemplate.update({
    where: { id },
    data: {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(data.contentTypeId !== undefined ? { contentTypeId: data.contentTypeId } : {}),
    },
    include: templateInclude,
  });
}

/** Soft delete — see this file's header for why it is not a hard one. */
export function softDeleteTemplate(id: string) {
  return prisma.layoutTemplate.update({ where: { id }, data: { deletedAt: new Date() } });
}
