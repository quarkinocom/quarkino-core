import { prisma } from "../../../database/prisma.js";
import { readOnlyClient, type ReadOnlyClient } from "../../../database/read-only.js";
import { composedDerived } from "../../../modules/composed.js";
import type { CurrencyChange, CurrencyUse } from "./define.js";

/**
 * The currency uses of every unit the process knows, enabled or not (M76
 * T76.2): a disabled module's rows still hold amounts in the currency, and a
 * change made while it is off would meet them when it returns. The data
 * registries read the known units' models for the same reason (M76 D76.4),
 * and recipe removal keeps going through a known module's specs while that
 * module is off (D76.9).
 */
const known = composedDerived<CurrencyUse, readonly CurrencyUse[]>(
  "currencyUses",
  (entries) => entries,
);

let reader: ReadOnlyClient | undefined;

/** One kind of thing that holds a currency, and how many of it. */
export interface CountedUse {
  readonly use: string;
  readonly count: number;
}

/**
 * The uses a refusal answers (#362), from the names the checks give
 * (`orders:3`): each kind once, in the order found. A name with no number after
 * it (`contentType:product`, `default`) is one of its kind.
 */
export function countedUses(found: readonly string[]): CountedUse[] {
  const counts = new Map<string, number>();
  for (const entry of found) {
    const [, use, amount] = /^([^:]+)(?::(.*))?$/.exec(entry) ?? [entry, entry];
    const count = amount !== undefined && /^\d+$/.test(amount) ? Number(amount) : 1;
    counts.set(use!, (counts.get(use!) ?? 0) + count);
  }
  return [...counts].map(([use, count]) => ({ use, count }));
}

/**
 * What stored data forbids `change` to `code`, in the order the checks were
 * composed (the kernel's, then each module's), each named as the refusal lists
 * it. Empty when nothing depends on it.
 */
export async function currencyUsesOf(code: string, change: CurrencyChange): Promise<string[]> {
  reader ??= readOnlyClient(prisma);
  const found: string[] = [];
  for (const use of known.every) {
    if (!use.guards.includes(change)) continue;
    found.push(...(await use.find({ code, change }, reader)));
  }
  return found;
}
