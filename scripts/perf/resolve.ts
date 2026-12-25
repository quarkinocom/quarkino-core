import type { PrismaClient } from "../../src/generated/prisma/client.js";
import { lookupPlan, readPath, type BenchEntry } from "./manifest.js";

/**
 * The real values an entry's path parameters take: one row per model, chosen
 * by the entry's `lookup` (#1134). Resolved per entry, because a member's
 * order is found through the member, and an unroutable draft is never a slug.
 *
 * Shared by `perf:bench:all` and `perf:compare`, so the two measure the same
 * resource for the same manifest row.
 */
export async function resolveValues(
  prisma: PrismaClient,
  entry: BenchEntry,
  actorId: string | undefined,
): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const plan of lookupPlan(entry, actorId)) {
    const delegate = (
      prisma as unknown as Record<string, { findFirst(a: unknown): Promise<unknown> }>
    )[plan.model];
    if (!delegate) {
      throw new Error(`${entry.id} resolves against "${plan.model}", which is not a model.`);
    }
    const row = await delegate.findFirst({
      select: plan.select,
      ...(plan.where ? { where: plan.where } : {}),
      ...(plan.orderBy ? { orderBy: plan.orderBy } : {}),
    });
    for (const [name, path] of Object.entries(plan.parameters)) {
      const value = readPath(row, path);
      if (value === undefined || value === null) {
        throw new Error(
          `${entry.id}: no ${plan.model} row to take "${name}" from` +
            (plan.where ? ` under ${JSON.stringify(plan.where)}` : "") +
            ". Seed it first: npm run perf:seed -- --member",
        );
      }
      values[name] = String(value);
    }
  }
  return values;
}
