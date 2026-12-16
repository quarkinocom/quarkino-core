import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No path changes stock without going through the write point (M38 T38.3b AC5).
 *
 * This is the test that gives the ledger its force. `recordMovement()` being the
 * only writer is a property of the CODEBASE, not of any one file, and a property
 * nobody can run is one that stops being true quietly — usually six months
 * later, in a feature whose author had no reason to know the rule existed.
 *
 * So the rule is read off the source. Anything outside `services/inventory` that
 * writes `stock_movements`, or moves a unit's `quantity`, fails here by name,
 * with the sentence explaining what to do instead.
 *
 * ## What is deliberately NOT policed
 *
 * `availability`. A hold is a claim on stock, not a movement of it: reserving a
 * piece leaves it exactly where it was, and writing a ledger row for it would
 * make the balance disagree with the shelf. Movements are written where goods
 * actually arrive or leave — a sale, a return, a write-off, an adjustment — and
 * `reservation.repository.ts` writes one at precisely those two moments.
 */

const ROOT = join(import.meta.dirname, "../..");
const SRC = join(ROOT, "src");

/** Files allowed to write the ledger: the module that owns it. */
const OWNERS = ["src/services/inventory/ledger.ts"];

/**
 * Files allowed to move `quantity` on a unit besides the ledger — none, and the
 * empty list is the point. It exists so that adding one is a deliberate edit
 * with a reason beside it, rather than a diff nobody notices.
 */
const QUANTITY_WRITERS: string[] = [];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "generated") continue; // Prisma's own client is not ours to police
      out.push(...sourceFiles(full));
    } else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

const FILES = sourceFiles(SRC).map((f) => ({
  path: relative(ROOT, f).replaceAll("\\", "/"),
  source: readFileSync(f, "utf8"),
}));

describe("the stock ledger has one writer (M38 T38.3b AC5)", () => {
  it("reads a real source tree, so the rules below are not vacuous", () => {
    expect(FILES.length).toBeGreaterThan(300);
    expect(FILES.some((f) => f.path === OWNERS[0])).toBe(true);
  });

  it("nothing outside the ledger module writes a stock movement", () => {
    const offenders = FILES.filter(
      (f) =>
        !OWNERS.includes(f.path) &&
        (/\bstockMovement\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\b/.test(
          f.source,
        ) ||
          /INSERT\s+INTO\s+"?stock_movements"?/i.test(f.source)),
    ).map((f) => f.path);

    expect(
      offenders,
      "Stock moves through `recordMovement()` in services/inventory/ledger.ts, and only " +
        "there — that is what makes the cached figure a total that reconciles rather " +
        "than a number somebody edited. Call it, inside the same transaction as the " +
        "state change:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("nothing outside the ledger module moves a unit's cached quantity", () => {
    const allowed = new Set([...OWNERS, ...QUANTITY_WRITERS]);
    const offenders = FILES.filter((f) => {
      if (allowed.has(f.path)) return false;
      // A `productUnit` write that mentions `quantity` — the cached balance —
      // rather than any of the unit's other columns.
      const writes = f.source.match(/productUnit\.(update|updateMany|upsert)\([\s\S]{0,400}?\)/g);
      return (writes ?? []).some((call) => /\bquantity\b/.test(call));
    }).map((f) => f.path);

    expect(
      offenders,
      "A unit's `quantity` is the running total of its movements. Setting it " +
        "directly makes it a second opinion about the ledger, which is exactly " +
        "the drift T38.3c has to hunt for. Write a movement instead:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("there is no way to edit or delete a movement, anywhere", () => {
    // Append-only is a property of the API surface too, not only of the table.
    // A helper that existed would be called, and the trigger's refusal would
    // surface as a 500 in whatever called it.
    const ledger = FILES.find((f) => f.path === OWNERS[0])!.source;
    expect(ledger).not.toMatch(/stockMovement\.(update|updateMany|delete|deleteMany|upsert)\b/);
    expect(ledger).not.toMatch(/export function (update|delete)Movement/);
  });
});
