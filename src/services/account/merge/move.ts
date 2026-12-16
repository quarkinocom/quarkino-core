import type { Prisma } from "../../../generated/prisma/client.js";
import { delegateName } from "../../privacy/erasure.service.js";
import type { MergeContext } from "./define.js";

/**
 * The two statements a merge is made of (M81 T81.12), through the client's
 * own delegates so a column is named as the schema names it.
 *
 * A step that moves a model with a unique index on its user column uses
 * {@link moveRowsWhereFree}: the survivor's row wins, and the absorbed
 * account's clashing row is left where it is. Nothing here deletes.
 */

interface Delegate {
  findMany(args: { where: unknown; select: unknown }): Promise<Record<string, unknown>[]>;
  updateMany(args: { where: unknown; data: unknown }): Promise<{ count: number }>;
}

function delegate(tx: Prisma.TransactionClient, model: string): Delegate {
  const found = (tx as unknown as Record<string, Delegate | undefined>)[delegateName(model)];
  if (!found?.updateMany) throw new Error(`No Prisma delegate for "${model}".`);
  return found;
}

/** Re-point every row of `model` that names the absorbed account in `column`. */
export async function moveRows(
  tx: Prisma.TransactionClient,
  model: string,
  column: string,
  { fromUserId, intoUserId }: MergeContext,
): Promise<number> {
  const result = await delegate(tx, model).updateMany({
    where: { [column]: fromUserId },
    data: { [column]: intoUserId },
  });
  return result.count;
}

export interface MoveWhereFree {
  /** The field naming the account. */
  readonly column: string;
  /**
   * The other fields of each unique index that `column` is part of: one list
   * per index. An index on `column` alone is `[[]]`: at most one row per
   * account, so the survivor's wins whenever it has one.
   */
  readonly unique: readonly (readonly string[])[];
  /** Narrows both sides: the rows of one owner type in a polymorphic table. */
  readonly scope?: Readonly<Record<string, unknown>>;
  /** Also written on each row that moves. */
  readonly set?: Readonly<Record<string, unknown>>;
}

/**
 * Re-point the rows the survivor has no equal of, and leave the rest.
 *
 * A null in an index's other fields clashes with nothing, as in the database:
 * two rows whose `postId` is null are not one reaction to one post.
 */
export async function moveRowsWhereFree(
  tx: Prisma.TransactionClient,
  model: string,
  rule: MoveWhereFree,
  { fromUserId, intoUserId }: MergeContext,
): Promise<{ moved: number; stayed: number }> {
  const rows = delegate(tx, model);
  const scope = rule.scope ?? {};
  const fields = [...new Set(rule.unique.flat())];
  const mine = await rows.findMany({
    where: { ...scope, [rule.column]: intoUserId },
    select: Object.fromEntries([rule.column, ...fields].map((field) => [field, true])),
  });

  const clashes: Record<string, unknown>[] = [];
  for (const index of rule.unique) {
    if (index.length === 0) {
      // One row per account: whatever the survivor has, it keeps.
      if (mine.length > 0) clashes.push({});
      continue;
    }
    for (const row of mine) {
      if (index.some((field) => row[field] === null || row[field] === undefined)) continue;
      clashes.push(Object.fromEntries(index.map((field) => [field, row[field]])));
    }
  }

  const theirs = { ...scope, [rule.column]: fromUserId };
  const free =
    clashes.length === 0
      ? theirs
      : clashes.some((clash) => Object.keys(clash).length === 0)
        ? null
        : { ...theirs, NOT: { OR: clashes } };
  const moved =
    free === null
      ? 0
      : (
          await rows.updateMany({
            where: free,
            data: { ...(rule.set ?? {}), [rule.column]: intoUserId },
          })
        ).count;
  const stayed = (await rows.findMany({ where: theirs, select: { [rule.column]: true } })).length;
  return { moved, stayed };
}
