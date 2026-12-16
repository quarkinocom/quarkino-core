import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { POST_AS_QUERY } from "./post-as-query.js";
import { ACTIONS } from "../../../src/services/authz/actions.js";

/**
 * A route's declared permission is the right KIND of permission (W2.14).
 *
 * ## The shape this exists for
 *
 * `assertDeclaredPermissions` checks at boot that every route names a
 * permission the catalogue declares. It cannot check that the route named the
 * RIGHT one, and three defects in this wave were exactly that:
 *
 * | endpoint | declared | should be |
 * | --- | --- | --- |
 * | `PUT /admin/features/` — set many | `features.list` | `features.config` (**#952**) |
 * | `POST /admin/content-fields/{id}/deactivate` | `content_types.create` | `.edit` (**#865**) |
 * | `GET /admin/entries/{id}/translations` | `content.*.create` | `.view` |
 *
 * Every one of them is invisible to a test. All five `content_types` actions
 * expand from the single `content:manage` capability, and all three `features`
 * ones from `features:manage`, so a scenario asserting today's behaviour passes
 * whichever permission the route names — in both directions. They become live
 * privilege boundaries the day the fine permissions are grantable, which is the
 * stated direction in `legacy-aliases.ts`, and they will become live silently:
 * nothing fails, an operator simply has a power they were not meant to have, or
 * lacks one they were.
 *
 * So the check is structural. An HTTP method already says which half of the
 * vocabulary a route belongs in, and `catalog.ts` already sorts the actions into
 * those halves. The two only have to be compared.
 *
 * ## Where the facts come from
 *
 * `docs/endpoints/INVENTORY.md`, whose `Permission` column is generated from the
 * operation's `x-permission` — the route's own declaration, resolved through the
 * real prefix. Re-parsing the route files was the first version and it is the
 * measurement mistake this repository keeps making: prefixes live in the plugin
 * registration, not in the route file, and a scan that pairs a URL with the
 * wrong guard produces a confident list of wrong rows.
 *
 * ## The two exemptions, and why only one of them is a list
 *
 * A **write method whose semantics are a query** correctly declares a read
 * permission — an estimate, a preview, a simulation, a validation. That
 * population is already written down, with reasons, in `post-as-query.ts`, and
 * this rule consumes it rather than starting a second list of the same thing.
 *
 * A **read that leaves the building** — `export`, `report` — is a read in this
 * vocabulary and not an exemption at all: `legacy-aliases.ts` puts both in
 * `READ_ONLY`, which is what `readOnlyResources` hands out. `GET
 * /admin/users/export` declaring `users.export` is correct, and the rule says so
 * by construction rather than by naming the endpoint.
 */

const INVENTORY = join(import.meta.dirname, "../../../docs/endpoints/INVENTORY.md");

/**
 * The actions a READ may declare.
 *
 * Deliberately `legacy-aliases.ts`'s `READ_ONLY` and not `catalog.ts`'s `READ`.
 * `READ` is the three finding verbs; `READ_ONLY` is the set a read-only grant
 * actually hands out, and it includes `report` and `export` — taking a copy of
 * something you may already see is a read, and `readOnlyResources` treats it as
 * one everywhere else in the system.
 */
const READ_ACTIONS = new Set(["view", "list", "search", "report", "export"]);

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

interface Row {
  id: string;
  method: string;
  permission: string;
  action: string;
}

function declarations(): Row[] {
  const out: Row[] = [];
  for (const line of readFileSync(INVENTORY, "utf8").split("\n")) {
    if (!line.startsWith("| ") || line.startsWith("| ID") || line.startsWith("| ---")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    const [id, method, permission] = [cells[1], cells[2], cells[6]];
    // An empty Permission on an `/admin` row means the route still uses the
    // coarse capability gate. That is a different fact, tracked elsewhere;
    // this rule is about declarations that exist and are the wrong kind.
    if (!id || !method || !permission) continue;
    out.push({ id, method, permission, action: permission.slice(permission.lastIndexOf(".") + 1) });
  }
  return out;
}

describe("a route declares the kind of permission its method is (#952, #865)", () => {
  it("finds declarations at all — the rule is worthless if the scan is empty", () => {
    // A green assertion over an empty population is indistinguishable from a
    // passing one, and this one parses a generated markdown table: a column
    // moving would empty it silently. There were 453 when this was written.
    expect(declarations().length).toBeGreaterThan(300);
  });

  it("every declared action is one the product declares — the wrong-column check", () => {
    // `measurement-cross-check`: the population is derived by parsing a table,
    // so it is checked against something the system already enforces. A parse
    // that drifted one column left would read test-file paths and sail through
    // both rules below, because neither an action inside `READ_ACTIONS` nor one
    // outside it fails on its own — only the two together say anything.
    const known = new Set<string>(ACTIONS);
    const strange = [...new Set(declarations().map((row) => row.action))]
      .filter((action) => !known.has(action))
      .sort();
    expect(strange, "is the Permission column still the seventh cell?").toEqual([]);
  });

  it("every read action this rule recognises is a real action", () => {
    // The other half of the same worry, in the other direction: a typo in
    // `READ_ACTIONS` would not fail anything — it would quietly stop exempting
    // `export`, or quietly start excusing a verb that does not exist.
    const unknown = [...READ_ACTIONS].filter((action) => !ACTIONS.includes(action as never));
    expect(unknown).toEqual([]);
  });

  it("no write endpoint declares a read permission, unless it is a declared query", () => {
    const offenders = declarations()
      .filter((row) => WRITE_METHODS.has(row.method))
      .filter((row) => READ_ACTIONS.has(row.action))
      .filter((row) => !POST_AS_QUERY[row.id])
      .map((row) => `${row.id} → ${row.permission}`);

    expect(
      offenders,
      "a write route naming a read verb is under-protected the day fine grants become " +
        "expressible, and nothing fails when that day comes. Either declare the write action, " +
        "or — if the endpoint is a POST-shaped read — declare it in `post-as-query.ts` with its " +
        "reason, which is where that claim already lives.",
    ).toEqual([]);
  });

  it("no GET declares a write permission", () => {
    // The converse, and the direction that was actually dense: five reads were
    // gated on the write beside them, in three files, none of them reported by
    // any issue. Over-protection is the quieter failure — the day fine grants
    // arrive, an operator granted `customer_groups.list` cannot list customer
    // groups at all — and it is the one nobody thinks to look for.
    const offenders = declarations()
      .filter((row) => row.method === "GET")
      .filter((row) => !READ_ACTIONS.has(row.action))
      .map((row) => `${row.id} → ${row.permission}`);

    expect(
      offenders,
      "a GET naming a write verb makes the read unreachable for anyone granted only the read. " +
        "Mint the read guard rather than reusing the write one — a file with only write guards " +
        "is how all five of these happened.",
    ).toEqual([]);
  });
});
