import type { PrismaClient } from "../../src/generated/prisma/client.js";

/**
 * Tables left out of every digest, each with its reason.
 *
 * `sitemap_shards` is the sitemap rendered from the entries (D47.1), rebuilt by
 * a timer 30 seconds after a content write (`requestSitemapRegeneration`). The
 * timer lives in the module, so a rebuild one test in a file asked for can land
 * inside a later test's comparison: the M72 gate's run failed the showcase
 * recipe's apply-then-remove on exactly that, loaded, and it passed alone. What
 * the shards say is the entries', which are compared; whether a rebuild fell
 * inside the window is timing.
 */
export const REBUILT_ON_A_TIMER: Readonly<Record<string, string>> = {
  sitemap_shards: "rendered from the entries on a 30-second debounce; the entries are compared",
};

/**
 * Every row of every table, hashed per table (M71 T71.8, shared in T71.9).
 * Equal digests mean nothing was written: no insert, update or delete,
 * including in a table nobody expected to reach, except the ones
 * {@link REBUILT_ON_A_TIMER} names.
 */
export async function tableDigests(
  prisma: PrismaClient,
  options: {
    /** Columns left out of a table's digest, by table: bookkeeping such as `updated_at`. */
    ignore?: Readonly<Record<string, readonly string[]>>;
  } = {},
): Promise<Map<string, string>> {
  const tables = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
  );
  const digests = new Map<string, string>();
  for (const { name } of tables) {
    if (name in REBUILT_ON_A_TIMER) continue;
    const ignored = options.ignore?.[name] ?? [];
    const text =
      ignored.length === 0
        ? "t::text"
        : `(to_jsonb(t) - ARRAY[${ignored.map((column) => `'${column}'`).join(", ")}]::text[])::text`;
    const [row] = await prisma.$queryRawUnsafe<Array<{ digest: string | null }>>(
      `SELECT md5(string_agg(md5(${text}), '' ORDER BY md5(${text}))) AS digest FROM "${name}" t`,
    );
    digests.set(name, row?.digest ?? "empty");
  }
  return digests;
}

/** The whole database as one string: equal before and after means untouched. */
export async function fingerprint(prisma: PrismaClient): Promise<string> {
  return [...(await tableDigests(prisma))].map(([name, digest]) => `${name}:${digest}`).join("\n");
}

/** The tables whose rows differ between two digests, sorted. */
export function changedTables(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter((name) => before.get(name) !== after.get(name)).sort();
}
