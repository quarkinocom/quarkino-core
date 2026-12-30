import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readSchemaSource } from "../../helpers/schema-source.js";
import { functionBlocks } from "./function-blocks.js";

/**
 * The entry CREATE and the entry UPDATE write the same columns (#860).
 *
 * ## The sentence this file exists for
 *
 * > the update path goes through the shared scalar writer and is correct; the
 * > create builds its own literal — key by key, deliberately, and one key short
 *
 * `isTemplate` was declared on the request schema, documented at length,
 * defaulted by the service, carried in the repository's input type, and absent
 * from `createEntry`'s `data` literal. Every layer agreed except the one that
 * writes. The request was a 201, the response said `isTemplate: false` to a
 * caller who had sent `true`, and nothing reads a response back to notice.
 *
 * 🔴 **One more assertion about one key would not have caught it, and will not
 * catch the next one.** The defect is not in `isTemplate`; it is in a literal
 * that has to be edited by hand every time a column is added, beside a spread
 * that never does. So what is pinned here is the AGREEMENT between the two,
 * derived from the code on both sides.
 *
 * ## What is pinned, and in which directions
 *
 * 1. Every property declared on BOTH body schemas is written by BOTH paths.
 *    This is #860's exact shape: a key the update honours and the create drops.
 * 2. Every column the update writes is either written by the create too, or
 *    classified below — and a classification is only valid while the create
 *    body schema does NOT declare that key. Add `scheduledPublishAt` to the
 *    create request and its row stops excusing anything.
 * 3. Both directions: a classified key that the create has since started
 *    writing, or that the update no longer writes, fails as a stale row.
 *
 * ## What this cannot see
 *
 * It reads text, so a create that wrote the column somewhere other than its own
 * `data` literal — a later `update` inside the same service, say — reads as a
 * miss. That is the safe direction: the fix is to write it where the row is
 * created, which is what the rule is asking for.
 */

const REPO = "src/repositories/content/entry.repository.ts";
const SCHEMAS = "src/models/content/content-entry.schemas.ts";

/**
 * Columns the UPDATE writes and the CREATE deliberately does not.
 *
 * The reason is prose, and the MACHINE-checked half is the condition in rule 2:
 * a row here is only an excuse while the create body schema does not declare
 * the key. That is what keeps this from becoming a list of things that used to
 * be true.
 */
const CREATE_OMITS: Record<string, string> = {
  scheduledPublishAt:
    "Not on the create request at all — a schedule is set on an entry that exists, " +
    "through PATCH, and the create would have nothing to schedule against (§3.3).",
  scheduledUnpublishAt: "The same, from the other end of the window.",
};

function read(path: string): string {
  return readFileSync(path, "utf8");
}

/** The keys of the object literal that starts at the first `{` from `from`. */
function literalKeys(source: string, from: number): string[] {
  const open = source.indexOf("{", from);
  const keys: string[] = [];
  let depth = 0;
  let i = open;
  for (; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) break;
    } else if (depth === 1) {
      const rest = source.slice(i);
      const key = /^([A-Za-z_]\w*)\s*:/.exec(rest);
      if (key?.[1] && /[\s{,]/.test(source[i - 1] ?? "")) keys.push(key[1]);
    }
  }
  // A conditional spread writes its key too: `...(x !== undefined ? { k: … })`.
  const block = source.slice(open, i);
  for (const m of block.matchAll(/\.\.\.\([^)]*?\?\s*\{\s*(\w+):/g)) {
    if (m[1]) keys.push(m[1]);
  }
  return [...new Set(keys)];
}

function fnSource(path: string, name: string): string {
  const fn = functionBlocks(read(path)).find((one) => one.name === name);
  expect(fn, `${name} is gone from ${path} — this rule has lost its subject`).toBeTruthy();
  return fn!.source;
}

/** The columns `toScalarWrite` spreads — the UPDATE path's column set. */
function updateColumns(): string[] {
  const source = fnSource(REPO, "toScalarWrite");
  const found = [...source.matchAll(/data\.(\w+) !== undefined/g)].map((m) => m[1] ?? "");
  return [...new Set(found.filter(Boolean))];
}

/** The columns `createEntry`'s own `data` literal writes. */
function createColumns(): string[] {
  const source = fnSource(REPO, "createEntry");
  const at = source.indexOf(".entry.create(");
  expect(at, "createEntry no longer creates through `entry.create(`").toBeGreaterThan(-1);
  return literalKeys(source, source.indexOf("data: {", at));
}

/** The property names of one exported `*BodySchema` object. */
function schemaProperties(name: string): string[] {
  const source = readSchemaSource(SCHEMAS);
  const at = source.indexOf(`export const ${name} =`);
  expect(at, `${name} is gone from ${SCHEMAS}`).toBeGreaterThan(-1);
  return literalKeys(source, source.indexOf("properties: {", at));
}

describe("the entry create and the entry update write the same columns", () => {
  it("derives a non-trivial column set from each side", () => {
    // The guard on the guard: a regex that stopped matching would make every
    // assertion below vacuously true, and a green empty sweep is the failure
    // this repo has been caught by more than once.
    expect(updateColumns().length).toBeGreaterThan(8);
    expect(createColumns().length).toBeGreaterThan(8);
    expect(schemaProperties("createEntryBodySchema").length).toBeGreaterThan(4);
    expect(schemaProperties("updateEntryBodySchema").length).toBeGreaterThan(4);
  });

  it("writes every property BOTH request schemas declare, on BOTH paths (#860)", () => {
    const create = new Set(createColumns());
    const update = new Set(updateColumns());
    const shared = schemaProperties("createEntryBodySchema").filter((key) =>
      schemaProperties("updateEntryBodySchema").includes(key),
    );
    expect(
      shared.length,
      "the two request schemas share nothing — check the extractor",
    ).toBeGreaterThan(3);

    const dropped = shared.filter((key) => !create.has(key) || !update.has(key));
    expect(
      dropped,
      "a property both requests accept that one of the two write paths does not persist — " +
        "the request is a 201 or a 200 and the column keeps its old value",
    ).toEqual([]);
  });

  it("writes on create every column the update writes, or classifies it", () => {
    const create = new Set(createColumns());
    const missing = updateColumns().filter((key) => !create.has(key));
    const unclassified = missing.filter((key) => !(key in CREATE_OMITS));
    expect(
      unclassified,
      "a column the update writes and the create does not, with no reason recorded",
    ).toEqual([]);

    // The machine-checked half of a classification: it only excuses a key the
    // create REQUEST cannot carry. The moment the schema accepts it, the row
    // stops being an excuse and this fails.
    const declared = new Set(schemaProperties("createEntryBodySchema"));
    for (const key of Object.keys(CREATE_OMITS)) {
      expect
        .soft(
          declared.has(key),
          `${key} is declared on the create request now, so "${CREATE_OMITS[key]}" no longer holds`,
        )
        .toBe(false);
    }
  });

  it("keeps no stale classification", () => {
    const create = new Set(createColumns());
    const update = new Set(updateColumns());
    for (const [key, reason] of Object.entries(CREATE_OMITS)) {
      expect.soft(reason.length, `${key} needs a reason, not a placeholder`).toBeGreaterThan(30);
      expect.soft(update.has(key), `${key} is no longer written by the update either`).toBe(true);
      expect
        .soft(create.has(key), `${key} IS written by the create now — drop its row`)
        .toBe(false);
    }
  });
});
