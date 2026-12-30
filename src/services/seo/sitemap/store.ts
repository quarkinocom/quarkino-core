import { prisma } from "../../../database/prisma.js";

/**
 * Where the rendered documents are kept: the instance's in `sitemap_shards`,
 * an organisation's own in `organization_sitemap_shards`. Two tables with one
 * reader, so that nothing above this file asks which.
 */
export type SitemapFormat = "xml" | "html" | "json";

export interface ShardKey {
  format: SitemapFormat;
  locale: string;
  shardIndex: number;
}

export interface StoredShard extends ShardKey {
  body: string;
  urlCount: number;
  builtAt: Date;
}

const SELECT = {
  format: true,
  locale: true,
  shardIndex: true,
  body: true,
  urlCount: true,
  builtAt: true,
} as const;

export function findShard(organizationId: string | null, key: ShardKey) {
  return organizationId === null
    ? prisma.sitemapShard.findUnique({
        where: { format_locale_shardIndex: key },
        select: SELECT,
      })
    : prisma.organizationSitemapShard.findUnique({
        where: { organizationId_format_locale_shardIndex: { organizationId, ...key } },
        select: SELECT,
      });
}

export async function hasShardsOf(
  organizationId: string | null,
  format: SitemapFormat,
): Promise<boolean> {
  const found =
    organizationId === null
      ? await prisma.sitemapShard.findFirst({ where: { format }, select: { id: true } })
      : await prisma.organizationSitemapShard.findFirst({
          where: { organizationId, format },
          select: { id: true },
        });
  return found !== null;
}

/** The stored XML shards of a site, in the index's order. */
export function listXmlShards(organizationId: string | null) {
  const query = {
    select: { locale: true, shardIndex: true, builtAt: true },
    orderBy: [{ locale: "asc" as const }, { shardIndex: "asc" as const }],
  };
  return organizationId === null
    ? prisma.sitemapShard.findMany({ where: { format: "xml" }, ...query })
    : prisma.organizationSitemapShard.findMany({
        where: { organizationId, format: "xml" },
        ...query,
      });
}

/** Upsert, never delete-then-insert: the latter has a window with no sitemap. */
export async function storeShard(
  organizationId: string | null,
  key: ShardKey,
  body: string,
  urlCount: number,
): Promise<void> {
  const document = { body, urlCount, builtAt: new Date() };
  if (organizationId === null) {
    await prisma.sitemapShard.upsert({
      where: { format_locale_shardIndex: key },
      create: { ...key, ...document },
      update: document,
    });
    return;
  }
  await prisma.organizationSitemapShard.upsert({
    where: { organizationId_format_locale_shardIndex: { organizationId, ...key } },
    create: { organizationId, ...key, ...document },
    update: document,
  });
}

/** Remove the documents of a site that the last build did not write. */
export async function dropOtherShards(organizationId: string | null, written: ReadonlySet<string>) {
  const stale = (rows: ({ id: string } & Record<keyof ShardKey, unknown>)[]) =>
    rows.filter((row) => !written.has(shardName(row as unknown as ShardKey))).map((row) => row.id);
  const select = { id: true, format: true, locale: true, shardIndex: true } as const;
  if (organizationId === null) {
    const ids = stale(await prisma.sitemapShard.findMany({ select }));
    await prisma.sitemapShard.deleteMany({ where: { id: { in: ids } } });
    return;
  }
  const where = { organizationId };
  const ids = stale(await prisma.organizationSitemapShard.findMany({ where, select }));
  await prisma.organizationSitemapShard.deleteMany({ where: { ...where, id: { in: ids } } });
}

export const shardName = ({ format, locale, shardIndex }: ShardKey) =>
  `${format}:${locale}:${shardIndex}`;

/** The organisations whose own sitemap somebody has asked for. */
export async function organizationsWithShards(): Promise<string[]> {
  const rows = await prisma.organizationSitemapShard.findMany({
    distinct: ["organizationId"],
    select: { organizationId: true },
  });
  return rows.map((row) => row.organizationId);
}

/** When the oldest stored document of any site was built, or null for an empty store. */
export async function oldestShardBuiltAt(): Promise<Date | null> {
  const oldest = { orderBy: { builtAt: "asc" as const }, select: { builtAt: true } };
  const [instance, own] = await Promise.all([
    prisma.sitemapShard.findFirst(oldest),
    prisma.organizationSitemapShard.findFirst(oldest),
  ]);
  const times = [instance, own].flatMap((row) => (row ? [row.builtAt.getTime()] : []));
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}
