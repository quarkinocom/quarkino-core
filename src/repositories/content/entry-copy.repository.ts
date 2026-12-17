import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * The rows a duplicated entry carries, written in ONE transaction (M45 T45.1a).
 *
 * Every function here takes the transaction client rather than reaching for
 * `prisma`. That is the whole point of the file: the precedent's replication
 * runs inside one `DB::transaction`, and a copy that half-succeeds is worse
 * than one that never started — the operator sees a piece in the list, opens
 * it, and finds a body with no blocks and a spec sheet with no answers.
 *
 * Nothing here decides WHAT to copy. The dispositions live in
 * `services/content/duplicate/model-copy.ts`, declared per model with a reason;
 * this is only the writing.
 */

/** What one cloned row needs to know about the entry it is being written under. */
export interface CopyTarget {
  sourceEntryId: string;
  targetEntryId: string;
}

/**
 * Clone the entry's layout — rows, their columns, and the blocks in them.
 *
 * Written top-down in one pass because the ids have to be remapped as it goes:
 * a block names its column, and a nested row names the block it sits inside, so
 * the copy cannot be a set of independent `createMany` calls over the source's
 * ids. The old id → new id map is returned so a caller that needs to point
 * something else at the copy can.
 */
export async function copyEntryLayout(
  tx: Prisma.TransactionClient,
  target: CopyTarget,
): Promise<{ rows: number; columns: number; blocks: number }> {
  const rows = await tx.entryRow.findMany({
    where: { parentEntryId: target.sourceEntryId },
    orderBy: [{ depth: "asc" }, { sortOrder: "asc" }],
    include: {
      columns: {
        orderBy: { sortOrder: "asc" },
        include: { blocks: { orderBy: { sortOrder: "asc" } } },
      },
    },
  });

  // Depth-ascending, so a nested row's containing block always exists by the
  // time the row is written. `MAX_NESTING_DEPTH` is one, but the order is
  // derived from the stored depth rather than from that fact.
  const blockIdMap = new Map<string, string>();
  let columns = 0;
  let blocks = 0;

  for (const row of rows) {
    const parentBlockId = row.parentBlockId ? blockIdMap.get(row.parentBlockId) : null;
    // A nested row whose container block was not copied has nowhere to go. It
    // cannot happen from a whole-entry copy — the block is in the same set —
    // and dropping it silently is the failure this whole milestone is about, so
    // it is skipped only when the source itself was already orphaned.
    if (row.parentBlockId && !parentBlockId) continue;
    const created = await tx.entryRow.create({
      data: {
        parentEntryId: target.targetEntryId,
        parentBlockId: parentBlockId ?? null,
        depth: row.depth,
        shape: row.shape,
        sortOrder: row.sortOrder,
      },
    });
    for (const column of row.columns) {
      const createdColumn = await tx.entryColumn.create({
        data: { rowId: created.id, width: column.width, sortOrder: column.sortOrder },
      });
      columns += 1;
      for (const block of column.blocks) {
        const createdBlock = await tx.entryBlock.create({
          data: {
            parentEntryId: target.targetEntryId,
            blockTypeId: block.blockTypeId,
            columnId: createdColumn.id,
            sortOrder: block.sortOrder,
            data: block.data as Prisma.InputJsonValue,
            // A members-only or scheduled block stays so on the copy (F-052).
            requiresEntitlement: block.requiresEntitlement,
            visibleFrom: block.visibleFrom,
            visibleUntil: block.visibleUntil,
          },
        });
        blockIdMap.set(block.id, createdBlock.id);
        blocks += 1;
      }
    }
  }

  return { rows: rows.length, columns, blocks };
}

/** Clone the entry↔term assignments. */
export async function copyEntryTerms(
  tx: Prisma.TransactionClient,
  target: CopyTarget,
): Promise<number> {
  const terms = await tx.entryTerm.findMany({
    where: { entryId: target.sourceEntryId },
    select: { termId: true },
  });
  if (terms.length === 0) return 0;
  const written = await tx.entryTerm.createMany({
    data: terms.map((t) => ({ entryId: target.targetEntryId, termId: t.termId })),
    skipDuplicates: true,
  });
  return written.count;
}

/** Clone the spec sheet — the form choice, its disable-lists, and the answers. */
export async function copyEntrySpec(
  tx: Prisma.TransactionClient,
  target: CopyTarget,
): Promise<{ sheet: boolean; values: number }> {
  const spec = await tx.entrySpec.findUnique({ where: { entryId: target.sourceEntryId } });
  if (!spec) return { sheet: false, values: 0 };

  await tx.entrySpec.create({
    data: {
      entryId: target.targetEntryId,
      specFormId: spec.specFormId,
      disabledGroupIds: spec.disabledGroupIds,
      disabledKeyIds: spec.disabledKeyIds,
    },
  });
  const values = await tx.specValue.findMany({
    where: { entryId: target.sourceEntryId },
    select: { specKeyId: true, value: true },
  });
  if (values.length === 0) return { sheet: true, values: 0 };
  const written = await tx.specValue.createMany({
    data: values.map((v) => ({
      entryId: target.targetEntryId,
      specKeyId: v.specKeyId,
      value: v.value as Prisma.InputJsonValue,
    })),
    skipDuplicates: true,
  });
  return { sheet: true, values: written.count };
}

/**
 * Clone the authored per-currency prices.
 *
 * Unit-scoped rows are left behind: `productUnitId` names a physical piece of
 * the SOURCE, and a copy has no units of its own until somebody makes some. A
 * price pointing at another entry's unit would price the wrong thing.
 */
export async function copyEntryPrices(
  tx: Prisma.TransactionClient,
  target: CopyTarget,
): Promise<number> {
  const prices = await tx.entryPrice.findMany({
    where: { entryId: target.sourceEntryId, productUnitId: null },
  });
  if (prices.length === 0) return 0;
  const written = await tx.entryPrice.createMany({
    data: prices.map((p) => ({
      entryId: target.targetEntryId,
      currencyCode: p.currencyCode,
      priceListId: p.priceListId,
      amountMinor: p.amountMinor,
      compareAtMinor: p.compareAtMinor,
      validFrom: p.validFrom,
      validTo: p.validTo,
    })),
    skipDuplicates: true,
  });
  return written.count;
}

/**
 * Clone the machine-written markers (M45 T45.2d).
 *
 * A copy of a machine-translated page is still machine-translated. Dropping the
 * markers would declare the copy human-reviewed the moment it was made — the
 * one way to launder unreviewed machine output into a publishable state.
 */
export async function copyEntryFieldOrigins(
  tx: Prisma.TransactionClient,
  target: CopyTarget,
): Promise<number> {
  const origins = await tx.entryFieldOrigin.findMany({
    where: { entryId: target.sourceEntryId },
  });
  if (origins.length === 0) return 0;
  const written = await tx.entryFieldOrigin.createMany({
    data: origins.map((origin) => ({
      entryId: target.targetEntryId,
      fieldPath: origin.fieldPath,
      origin: origin.origin,
      sourceLocale: origin.sourceLocale,
      sourceRevision: origin.sourceRevision,
      providerKey: origin.providerKey,
    })),
    skipDuplicates: true,
  });
  return written.count;
}

/**
 * The entries that name `entryId` through their type's inheritance field.
 *
 * Read from `entry_references` rather than by scanning `data`, because that
 * table is the reconciled mirror of exactly these edges and is indexed on
 * `toEntryId`. Soft-deleted children are excluded: they are not part of the
 * thing being copied.
 */
export async function findInheritedChildIds(
  toEntryId: string,
  fieldKey: string,
): Promise<string[]> {
  const rows = await prisma.entryReference.findMany({
    where: { toEntryId, fieldKey, fromEntry: { deletedAt: null } },
    select: { fromEntryId: true },
    orderBy: { fromEntryId: "asc" },
  });
  return rows.map((r) => r.fromEntryId);
}
