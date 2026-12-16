import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { LIST_CONTRACT_REGISTRY } from "../../src/utils/list-query.js";
import { layerDirs } from "../helpers/source-layers.js";

/**
 * Every date-ranged list contract is calendar-aware or accounted for
 * (T62.3, #405).
 *
 * The list layer's `dateCalendar` support is structural — `defineListContract`
 * carries it, `resolve` refuses what its contract did not declare — but a
 * MECHANISM nobody switched on is #405 wearing a new coat: an operator on a
 * Persian instance filters the orders grid and the grid reads their dates as
 * Gregorian. This test held that debt visible as a map of every date-ranged
 * contract that had not declared `calendarAwareDates` — fifty-one of them when
 * the mechanism landed — asserted in both directions so it could only shrink
 * truthfully.
 *
 * #708 emptied it, and the rule is now the plain one: **every** contract with
 * `dateRanges` declares `calendarAwareDates`, and a new one that does not fails
 * here. There is no map to argue a way into. No assertion is a count; nothing
 * here tolerates "roughly this many".
 *
 * The corpus is EXECUTED, not grepped: every module under `src/models` whose
 * source mentions `defineListContract(` is imported, so each definition runs
 * and registers itself in `LIST_CONTRACT_REGISTRY`. A contract this test never
 * saw is a contract whose module failed to import — a loud failure, not a
 * quiet omission (lane contract §4i).
 */

const REPO_ROOT = join(import.meta.dirname, "../..");
const MODELS_ROOT = join(REPO_ROOT, "src", "models");

/** The text predicate that nominates a module for import. */
const DEFINES_CONTRACT = /defineListContract\s*\(/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) return [];
    return [full];
  });
}

const definingFiles = layerDirs(REPO_ROOT, "models")
  .flatMap((dir) => walk(dir))
  .filter((full) => DEFINES_CONTRACT.test(readFileSync(full, "utf8")));

// Importing the registry above already ran `list-query.ts`, which defines the
// two shared model-less contracts (`defaultListContract` and its ascending
// twin). Importing every nominated module here runs the rest.
await Promise.all(definingFiles.map((full) => import(full)));

/** A registry row's display name; the shared defaults have no model. */
function nameOf(row: (typeof LIST_CONTRACT_REGISTRY)[number]): string {
  return row.model ?? "(shared default)";
}

const dateRanged = LIST_CONTRACT_REGISTRY.filter((row) => row.dateRanges.length > 0);
const wired = [...new Set(dateRanged.filter((r) => r.calendarAware).map(nameOf))].sort();
const unwired = [...new Set(dateRanged.filter((r) => !r.calendarAware).map(nameOf))].sort();

/**
 * The debt map, empty since #708, and it stays empty.
 *
 * Until then each line was a date-ranged contract whose resolve site did not
 * build the calendar context, so `dateCalendar` on its endpoint was a 400. M54
 * asked the coordinator whether a NEW contract could join this list at all,
 * because the map grew on every lane that added a surface and the issue's
 * completion condition was unreachable. The answer is no: a new contract
 * declares `calendarAwareDates` and its resolve site builds the context,
 * exactly as the fifty-four wired by #708 do.
 *
 * #708 also answered the question M54 left open about the CUSTOMER's own lists
 * (`/me/phones`, addresses, orders, wallets, posts, sessions): whether they
 * should follow the instance's calendar. They should, and they do:
 *
 *  - It costs nothing unless asked for. The context is built only when the
 *    request names `dateCalendar`, so an ordinary read does no settings lookup.
 *    That lookup was M54's stated concern.
 *  - It is the calendar the customer already reads. The invoice prints its
 *    dates in the instance calendar and reporting timezone (#405), so a
 *    customer filtering their orders from a day on that invoice gets the same
 *    day boundaries it shows.
 *  - The client cannot do it alone. It can convert Persian to Gregorian, but
 *    where a civil day STARTS depends on the instance's reporting timezone,
 *    which is server state. Centralising that was the point of #405.
 *
 * What did not change: the calendar is only ever the request's explicit
 * parameter, never inferred from a locale ("language is not calendar", M62a).
 */
const EXPECTED_UNWIRED: readonly string[] = [];

describe("date-ranged list contracts and the calendar (T62.3)", () => {
  it("the nomination predicate still matches a definition — positive control", () => {
    expect('export const x = defineListContract({\n  model: "X",\n});').toMatch(DEFINES_CONTRACT);
    expect("defineListContract (").toMatch(DEFINES_CONTRACT);
  });

  it("visits the modules it claims to — the corpus, by name and by floor", () => {
    const rels = new Set(definingFiles.map((f) => relative(MODELS_ROOT, f)));
    for (const must of [
      "payments/offline-payment.schemas.ts",
      "order/order.schemas.ts",
      "audit/audit-log.schemas.ts",
      "currency/currency.schemas.ts",
    ]) {
      expect(rels, `corpus lost ${must}`).toContain(must);
    }
    expect(definingFiles.length).toBeGreaterThan(25);
    // And the imports actually registered: far more contracts exist than the
    // named few above. A registry this small means the sweep stopped running.
    expect(LIST_CONTRACT_REGISTRY.length).toBeGreaterThan(40);
  });

  it("every date-ranged contract is wired — by name and by floor", () => {
    // T62.3 wired `PaymentTransaction` as the pattern's proof; M54, M58 and M64
    // wired `Division`, `FieldSet` and `AuditLog` as they were written; #708
    // wired the rest — fifty-four contracts, the two shared defaults among
    // them. A registry this size is the corpus: fifty-nine names measured on
    // 2026-09-22, the shared defaults collapsed into one.
    expect(wired.length, "the date-ranged corpus has collapsed").toBeGreaterThan(53);
    for (const name of [
      "PaymentTransaction",
      "(shared default)",
      "UserPhone",
      "Order",
      "OrderReopen",
      "Remark",
      "LinkCheckResult",
    ]) {
      expect(wired, `${name} is not wired`).toContain(name);
    }
  });

  it("a wired contract has date ranges to interpret", () => {
    const dead = LIST_CONTRACT_REGISTRY.filter((r) => r.calendarAware && r.dateRanges.length === 0);
    // `calendarAwareDates` on a contract with no date parameters advertises an
    // input nothing reads — the declared-but-unenforced shape this repository
    // keeps paying for.
    expect(dead.map(nameOf)).toEqual([]);
  });

  it("no date-ranged contract is unwired — the map is empty and may not regrow", () => {
    expect(
      unwired,
      "These contracts declare `dateRanges` without `calendarAwareDates`, so `dateCalendar` " +
        "on their endpoints is a 400. Declare `calendarAwareDates: [...REPORT_CALENDARS]` and " +
        "build the context at the resolve site:\n" +
        "  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;\n" +
        `  ${unwired.join("\n  ")}`,
    ).toEqual([...EXPECTED_UNWIRED]);
  });
});
