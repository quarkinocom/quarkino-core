import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { enHelpdesk } from "../../src/modules/helpdesk/messages/en/helpdesk.js";

/**
 * The operator API handbook names everything an operator client must handle
 * (#182 C13): `docs/helpdesk-operator-api.md`.
 *
 * It is prose, written by hand, so this does not check what it says; it checks
 * that it says something about each thing: every operation under
 * `/admin/helpdesk`, every stream kind the helpdesk declares, and every error
 * key the helpdesk throws. A route, a kind or a refusal added later without a
 * line in the handbook fails here, by name.
 */

const ROOT = join(import.meta.dirname, "..", "..");
const HANDBOOK = readFileSync(join(ROOT, "docs/helpdesk-operator-api.md"), "utf8");

/** Every `/admin/helpdesk` operation, read from the route files, as `METHOD /admin/helpdesk/path/{param}`. */
function operatorOperations(): string[] {
  const dir = join(ROOT, "src/routes/helpdesk");
  const out: string[] = [];
  for (const file of readdirSync(dir).filter((f) => /^admin-.*\.routes\.ts$/.test(f))) {
    const source = readFileSync(join(dir, file), "utf8");
    for (const m of source.matchAll(
      /\bfastify\.(get|post|put|patch|delete)\s*(?:<[^(]*?>)?\(\s*"([^"]+)"/g,
    )) {
      const path = m[2]!.replace(/:(\w+)/g, "{$1}");
      out.push(`${m[1]!.toUpperCase()} /admin/helpdesk${path}`);
    }
  }
  return out;
}

function streamKinds(): string[] {
  const source = readFileSync(join(ROOT, "src/services/helpdesk/realtime/kinds.ts"), "utf8");
  return [...source.matchAll(/=\s*kind\(\s*"(helpdesk\.[a-z_]+)"/g)].map((m) => m[1]!);
}

describe("docs/helpdesk-operator-api.md names what an operator client must handle", () => {
  it("finds the operations, the kinds and the error keys — the check is worthless on an empty scan", () => {
    expect(operatorOperations().length).toBeGreaterThanOrEqual(24);
    expect(streamKinds()).toEqual(
      expect.arrayContaining(["helpdesk.desk", "helpdesk.agent", "helpdesk.queue"]),
    );
  });

  it("🔴 every /admin/helpdesk operation", () => {
    const missing = operatorOperations().filter((op) => !HANDBOOK.includes(`\`${op}\``));
    expect(missing, "an operator operation the handbook does not name: add its row").toEqual([]);
  });

  it("🔴 every stream kind the helpdesk declares", () => {
    const missing = streamKinds().filter((kind) => !HANDBOOK.includes(`\`${kind}\``));
    expect(missing, "a helpdesk stream kind the handbook does not name").toEqual([]);
  });

  it("🔴 every error key the helpdesk throws", () => {
    const keys = Object.keys(enHelpdesk).filter(
      (key) =>
        !key.startsWith("helpdesk.search.") &&
        !key.startsWith("helpdesk.nav.") &&
        // The words a transcript is written with, not refusals.
        !key.startsWith("helpdesk.widget."),
    );
    expect(keys.length).toBeGreaterThanOrEqual(20);
    const missing = keys.filter((key) => !HANDBOOK.includes(`\`${key}\``));
    expect(missing, "a helpdesk refusal the handbook does not name: add it to the table").toEqual(
      [],
    );
  });
});
