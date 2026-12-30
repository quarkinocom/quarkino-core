import { describe, expect, it } from "vitest";
import { readSchemaSource } from "../../helpers/schema-source.js";
import { join } from "node:path";
import { REPO_ROOT } from "./org-scope-predicates.js";

/**
 * One bound for the public `locale` query parameter, expressed once (#929).
 *
 * 🔴 Six of the public content satellites took `locale` from
 * `publicEntryQuerySchema` — `minLength: 2, maxLength: 10` — and the compare
 * route spelled its own out with no bounds at all. Same parameter, same router,
 * two answers: `?locale=z` was a **400 naming the field** on six of them and a
 * **404** on the seventh.
 *
 * On its own that is cosmetic; an unbounded locale resolves nothing and answers
 * 404, and there is no query behind it. It is a rule because #530/#532 made
 * per-part validation a contract, and a route that hand-rolls a parameter the
 * codebase defines centrally is how such a contract decays: the next person to
 * change the shared bound will not know there is a copy that does not get it.
 *
 * ## The census is derived, and the issue's count was one short
 *
 * #929 reported seven satellites, six of them correct. Scanning the router
 * rather than trusting the count found an **eighth** site — the draft preview
 * route — with exactly the same unbounded declaration. That is the second time
 * in this wave an issue's own count undercounted the population, so the rule
 * reads the files.
 */

/** The public routers that serve content under `/content`. */
const ROUTE_FILES = [
  "src/routes/content/content.routes.ts",
  "src/routes/ugc/ugc-content.routes.ts",
] as const;

const SHARED = "publicEntryQuerySchema";

/** Every `querystring:` value in a route file, as source text. */
function querystringBlocks(source: string): string[] {
  const blocks: string[] = [];
  const marker = "querystring:";
  let at = source.indexOf(marker);
  while (at !== -1) {
    const rest = source.slice(at + marker.length);
    const open = rest.indexOf("{");
    const comma = rest.indexOf(",");
    // `querystring: someSchema,` — an identifier, not an inline object.
    if (open === -1 || (comma !== -1 && comma < open)) {
      const name = rest.slice(0, comma === -1 ? undefined : comma).trim();
      blocks.push(resolveIdentifier(source, name));
    } else {
      blocks.push(balanced(rest.slice(open)));
    }
    at = source.indexOf(marker, at + marker.length);
  }
  return blocks;
}

/** The object literal starting at `text[0] === "{"`, to its matching brace. */
function balanced(text: string): string {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "{") depth += 1;
    if (text[index] === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(0, index + 1);
    }
  }
  return text;
}

/** A `const <name> = { … }` declared in the same file, or the bare name. */
function resolveIdentifier(source: string, name: string): string {
  const at = source.indexOf(`const ${name} = {`);
  if (at === -1) return name;
  return balanced(source.slice(source.indexOf("{", at)));
}

describe("the public locale bound lives in one place (#929)", () => {
  const scanned = ROUTE_FILES.map((file) => ({
    file,
    blocks: querystringBlocks(readSchemaSource(join(REPO_ROOT, file))),
  }));

  it("🔴 finds the querystrings it is meant to be scanning", () => {
    // Without this the rule below passes on a parser that matched nothing —
    // the failure mode every source-scanning guard in this suite has had.
    const total = scanned.reduce((sum, entry) => sum + entry.blocks.length, 0);
    expect(total).toBeGreaterThanOrEqual(10);
    // And at least one of them really does carry a locale, or "no offenders"
    // would be measuring the absence of the subject rather than its health.
    expect(scanned.some((entry) => entry.blocks.some((block) => block.includes("locale")))).toBe(
      true,
    );
  });

  it("🔴 every public querystring taking a locale takes the SHARED one", () => {
    const offenders: string[] = [];
    for (const { file, blocks } of scanned) {
      for (const block of blocks) {
        if (!block.includes("locale")) continue;
        if (block.includes(SHARED)) continue;
        offenders.push(`${file}: ${block.replace(/\s+/g, " ").slice(0, 120)}`);
      }
    }
    expect(
      offenders,
      "a public querystring declares its own `locale` instead of taking " +
        `\`${SHARED}\`. Spread \`${SHARED}.properties\` into it — the same parameter answering ` +
        "400 on one route and 404 on its sibling is #929, and a second copy is how the shared " +
        "bound stops being shared.\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("🔴 and the shared bound is a real bound, both directions", () => {
    // The rule above is satisfied by every route naming a schema that bounds
    // nothing. This is what makes it mean something.
    const shared = readSchemaSource(
      join(REPO_ROOT, "src/models/content/content-public.schemas.ts"),
    );
    const at = shared.indexOf(`export const ${SHARED} = {`);
    expect(at, `${SHARED} not found`).toBeGreaterThan(-1);
    const block = balanced(shared.slice(shared.indexOf("{", at)));
    expect(block).toContain("minLength");
    expect(block).toContain("maxLength");
  });
});
