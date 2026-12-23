import { prisma } from "../../database/prisma.js";
import type { DivisionPackInstall, Prisma } from "../../generated/prisma/client.js";

/** The installs of every pack, by key. */
export async function listPackInstalls(): Promise<Map<string, DivisionPackInstall>> {
  const rows = await prisma.divisionPackInstall.findMany({ orderBy: { key: "asc" } });
  return new Map(rows.map((row) => [row.key, row]));
}

export function findPackInstall(key: string): Promise<DivisionPackInstall | null> {
  return prisma.divisionPackInstall.findUnique({ where: { key } });
}

/**
 * Mark a pack's job as asked for, unless one is already running: true when this
 * call marked it. One statement, so two operators clicking at once start one job.
 */
export async function claimPackJob(
  key: string,
  status: "INSTALLING" | "UNINSTALLING",
  requestedById: string | null,
): Promise<boolean> {
  const claimed = await prisma.$executeRaw`
    INSERT INTO "division_pack_installs" ("key", "status", "requested_by_id", "updated_at")
    VALUES (${key}, ${status}::"division_pack_status", ${requestedById}, now())
    ON CONFLICT ("key") DO UPDATE
       SET "status" = EXCLUDED."status",
           "requested_by_id" = EXCLUDED."requested_by_id",
           "error" = NULL,
           "updated_at" = now()
     WHERE "division_pack_installs"."status" NOT IN ('INSTALLING', 'UNINSTALLING')
  `;
  return claimed === 1;
}

export function updatePackInstall(
  key: string,
  data: Prisma.DivisionPackInstallUpdateInput,
): Promise<DivisionPackInstall> {
  return prisma.divisionPackInstall.update({ where: { key }, data });
}

/** How many of a pack's places the tree holds, and how many of them are retired. */
export async function countPackRows(key: string): Promise<{ total: number; retired: number }> {
  const [total, retired] = await Promise.all([
    prisma.division.count({ where: { packKey: key } }),
    prisma.division.count({ where: { packKey: key, isActive: false } }),
  ]);
  return { total, retired };
}

/** A pack's places in the tree that its file no longer lists: an update reports them, never deletes them. */
export function countDroppedRows(key: string, listed: readonly string[]): Promise<number> {
  return prisma.division.count({ where: { packKey: key, sourceKey: { notIn: [...listed] } } });
}

export interface RemovalPlan {
  /** Places deleted, deepest first. */
  remove: Array<{ id: string; depth: number }>;
  /** Places retired instead, and why each kind of reason applies. */
  retire: string[];
  because: { address: number; shippingZone: number; promotion: number; placeBelow: number };
}

type Client = Prisma.TransactionClient | typeof prisma;

/**
 * The provinces a pack binds by ISO code and does not own (the kernel's): an
 * uninstall leaves them, with the names in other languages the pack gave them.
 */
export async function countBoundProvinces(
  key: string,
  isoCodes: string[],
  client: Client = prisma,
): Promise<number> {
  if (isoCodes.length === 0) return 0;
  return client.division.count({
    where: {
      level: "PROVINCE",
      isoCode: { in: isoCodes },
      // Not `NOT: { packKey: key }`: that is NULL, so false, for the kernel's own rows.
      OR: [{ packKey: null }, { packKey: { not: key } }],
    },
  });
}

/**
 * What uninstalling a pack would do. A place is deleted unless something still
 * needs it, in which case it is retired, with every place of the pack above it:
 *
 * - an address names it;
 * - a shipping zone lists it;
 * - a promotion's rule names it;
 * - a place that is not the pack's (one an operator added) sits under it.
 *
 * Read across organisations, as `deleteDivisionForAdmin` reads the zones: the
 * tree is the instance's.
 */
export async function planPackRemoval(key: string, client: Client = prisma): Promise<RemovalPlan> {
  const rows = await client.division.findMany({
    where: { packKey: key },
    select: { id: true, path: true, depth: true },
  });
  const ids = rows.map((row) => row.id);
  const plan: RemovalPlan = {
    remove: [],
    retire: [],
    because: { address: 0, shippingZone: 0, promotion: 0, placeBelow: 0 },
  };
  if (ids.length === 0) return plan;
  const own = new Map(rows.map((row) => [row.id, row]));

  const [addressed, zoned, promoted, below] = await Promise.all([
    client.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT "division_id" AS id FROM "addresses" WHERE "division_id" = ANY(${ids}::text[])
    `,
    client.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT z.id
        FROM "shipping_zones", LATERAL unnest("division_ids") AS z(id)
       WHERE "division_ids" && ${ids}::text[]
    `,
    client.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT d.id
        FROM "coupon_rulebook_versions" v,
             LATERAL jsonb_array_elements(v."rules") AS r,
             LATERAL jsonb_array_elements_text(r->'config'->'divisionIds') AS d(id)
       WHERE r->>'type' = 'SHIP_TO_DIVISION'
    `,
    client.$queryRaw<{ path: string }[]>`
      SELECT "path" FROM "divisions"
       WHERE "pack_key" IS DISTINCT FROM ${key}
         AND string_to_array(trim(both '/' from "path"), '/') && ${ids}::text[]
    `,
  ]);

  const keep = new Set<string>();
  /** Keep `id` if it is the pack's, and every place of the pack above a path. */
  const hold = (id: string | null, path: string) => {
    if (id && own.has(id)) keep.add(id);
    for (const ancestor of path.split("/").filter(Boolean))
      if (own.has(ancestor)) keep.add(ancestor);
  };
  for (const [list, reason] of [
    [addressed, "address"],
    [zoned, "shippingZone"],
    [promoted, "promotion"],
  ] as const) {
    for (const { id } of list) {
      const row = own.get(id);
      if (!row) continue;
      plan.because[reason] += 1;
      hold(id, row.path);
    }
  }
  for (const { path } of below) {
    plan.because.placeBelow += 1;
    hold(null, path);
  }
  for (const row of rows) {
    if (keep.has(row.id)) plan.retire.push(row.id);
    else plan.remove.push({ id: row.id, depth: row.depth });
  }
  plan.remove.sort((a, b) => b.depth - a.depth);
  return plan;
}

/**
 * Uninstall a pack in one transaction: delete what nothing needs, retire the
 * rest, forget the ledger's record of the pack (so a later install creates its
 * places again, rather than reading them as deleted by an operator), and remove
 * the install row. The provinces it bound are the kernel's, and stay.
 */
export async function removePack(key: string, definition: string): Promise<RemovalPlan> {
  return prisma.$transaction(
    async (tx) => {
      const plan = await planPackRemoval(key, tx);
      const ids = plan.remove.map((row) => row.id);
      for (let start = 0; start < ids.length; start += 1000) {
        await tx.translation.deleteMany({
          where: { entityType: "division", entityId: { in: ids.slice(start, start + 1000) } },
        });
      }
      // Deepest first: a parent is refused while a child names it.
      const depths = [...new Set(plan.remove.map((row) => row.depth))];
      for (const depth of depths) {
        await tx.division.deleteMany({
          where: {
            id: { in: plan.remove.filter((row) => row.depth === depth).map((row) => row.id) },
          },
        });
      }
      if (plan.retire.length > 0) {
        await tx.division.updateMany({
          where: { id: { in: plan.retire } },
          data: { isActive: false },
        });
      }
      await tx.referenceDataLedger.deleteMany({ where: { definition } });
      await tx.divisionPackInstall.deleteMany({ where: { key } });
      return plan;
    },
    { maxWait: 10_000, timeout: 120_000 },
  );
}
