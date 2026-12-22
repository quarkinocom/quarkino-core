import { prisma } from "./db.js";

/** Fixtures the editorial round-2 tests share (issue #14). */
export const unique = () => Math.random().toString(36).slice(2, 10);

export async function pageType(config: Record<string, unknown> = { layout: { enabled: true } }) {
  return prisma.contentType.create({
    data: {
      key: `page-${unique()}`,
      name: "Landing",
      kind: "COLLECTION",
      isRoutable: true,
      config: config as never,
    },
  });
}

export async function entryOf(
  contentTypeId: string,
  extra: Record<string, unknown> = {},
): Promise<Awaited<ReturnType<typeof prisma.entry.create>>> {
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: "Home",
      slug: `s${unique()}`,
      urlEncode: `u${unique()}`,
      status: "DRAFT",
      data: {},
      ...extra,
    } as never,
  });
}

export async function blockTypeWithText(key = "headline") {
  const type = await prisma.contentType.create({
    data: { key: `b-${unique()}`, name: "Block", kind: "BLOCK" },
  });
  const def =
    (await prisma.contentFieldDefinition.findUnique({ where: { key } })) ??
    (await prisma.contentFieldDefinition.create({ data: { key, label: key, type: "TEXT" } }));
  await prisma.contentTypeField.create({
    data: { contentTypeId: type.id, fieldId: def.id, sortOrder: 0 },
  });
  return type;
}

export async function blockOn(entryId: string, blockTypeId: string, extra = {}) {
  const column = await prisma.entryColumn.create({
    data: { width: 12, row: { create: { parentEntryId: entryId, shape: "12" } } },
  });
  return prisma.entryBlock.create({
    data: {
      parentEntryId: entryId,
      blockTypeId,
      columnId: column.id,
      data: { headline: "old" },
      ...extra,
    },
  });
}
