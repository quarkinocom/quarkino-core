import type { ReadOnlyClient } from "../../../database/read-only.js";

/**
 * What stored data depends on a currency (M76 T76.2, IDEA-76.4): the checks
 * the kernel's currency administration asks before it deactivates a currency
 * or changes its minor unit.
 *
 * The currencies are the kernel's; the amounts in them are mostly a module's.
 * Every amount is an integer of the currency's minor units, so a new minor
 * unit silently rescales every amount already stored in it, and a currency
 * something still prices in cannot be switched off. The kernel cannot count a
 * module's rows, so each unit whose data can hold a currency contributes a
 * check (`contributes.currencyUses`), and the kernel asks every check of every
 * unit the process knows, enabled or not: a module that is off keeps its
 * rows, and re-enabling it must find them as they were (M72 T72.3, M76 D76.4).
 *
 * 🔒 A check only reads. It is handed a read-only client (`ReadOnlyClient`:
 * reads, no write, no transaction, no raw SQL) and must use it and nothing
 * else: a question asked before a change must not make one, and a disabled
 * module's check runs while its module is off.
 */

/** What is about to happen to a currency. */
export type CurrencyChange = "deactivate" | "minorUnit";

export const CURRENCY_CHANGES: readonly CurrencyChange[] = Object.freeze([
  "deactivate",
  "minorUnit",
]);

/** The question a check answers. */
export interface CurrencyQuestion {
  /** The ISO 4217 code, upper-case. */
  readonly code: string;
  readonly change: CurrencyChange;
}

export interface CurrencyUse {
  /** `<unit>.<name>`, unique across every unit: the unit is the one contributing it. */
  readonly key: string;
  /** The changes the data this check finds forbids. It is asked about these only. */
  readonly guards: readonly CurrencyChange[];
  /**
   * The stored data that depends on the currency, each named as the refusal
   * lists it for an operator to act on (`orders:3`, `contentType:product`),
   * or nothing. 🔒 Reads through `db` and only through `db`; never writes.
   */
  find(question: CurrencyQuestion, db: ReadOnlyClient): Promise<readonly string[]>;
}

const KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9-]*$/;

/** Holds a check to its shape; `defineCurrencyUse` and the composition both call it. */
export function assertCurrencyUse(use: CurrencyUse): void {
  const name = `Currency use "${String(use?.key)}"`;
  if (typeof use?.key !== "string" || !KEY.test(use.key)) {
    throw new Error(`${name}: its key must be <unit>.<name>, in lower case.`);
  }
  const guards: unknown = use.guards;
  if (!Array.isArray(guards) || guards.length === 0) {
    throw new Error(`${name} guards no change: say which of ${CURRENCY_CHANGES.join(", ")}.`);
  }
  const changes: readonly unknown[] = CURRENCY_CHANGES;
  for (const change of guards as readonly unknown[]) {
    if (!changes.includes(change)) {
      throw new Error(`${name} guards "${String(change)}", which is not a change a currency has.`);
    }
  }
  if (new Set(guards).size !== guards.length) {
    throw new Error(`${name} lists a change twice.`);
  }
  if (typeof use.find !== "function") {
    throw new Error(`${name} does not implement \`find\`.`);
  }
}

/**
 * `count` rows of `name` as the refusal lists them (`wallets:2`), or nothing:
 * how a check that counts one table answers.
 */
export const counted = (name: string, count: number): readonly string[] =>
  count > 0 ? [`${name}:${count}`] : [];

/** The unit a check's key names as its contributor. */
export const useUnit = (key: string): string => key.slice(0, key.indexOf("."));

export function defineCurrencyUse(use: CurrencyUse): CurrencyUse {
  assertCurrencyUse(use);
  return Object.freeze({ ...use, guards: Object.freeze([...use.guards]) });
}
