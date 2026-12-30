import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readSchemaSource } from "../../helpers/schema-source.js";
import { layerDirs } from "../../helpers/source-layers.js";

/**
 * BUG-API-01 (#530) AC9 — a request schema may not forget `additionalProperties`.
 *
 * The defect this guards against was silent in both directions. With Fastify's
 * default `removeAdditional: true`, a schema that DID declare
 * `additionalProperties: false` rejected nothing — the property was quietly
 * deleted and the caller got a 200. With `removeAdditional: false`, a schema
 * that does NOT declare it becomes more permissive still: the undeclared
 * property is now kept and handed to the service.
 *
 * Either way the schema and the behaviour disagree, and nothing fails. So the
 * declaration is made mandatory here rather than left to review — this is the
 * rule that stops the seventy-second schema shipping without it.
 *
 * A schema that genuinely needs to accept arbitrary keys declares
 * `additionalProperties: true` (or a subschema) explicitly. What is refused is
 * silence.
 */

/** `fooBodySchema`, `listUsersQuerySchema`, `idParamsSchema`, … */
const REQUEST_SCHEMA =
  /export const (\w*(?:Body|Query|Querystring|Params)\w*Schema)\s*=\s*\{([\s\S]*?)\n\} as const;/g;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

interface Declaration {
  file: string;
  name: string;
  declares: boolean;
}

function collect(): Declaration[] {
  return layerDirs(process.cwd(), "models")
    .flatMap((dir) => walk(dir))
    .flatMap((file) => {
      const source = readSchemaSource(file);
      const found: Declaration[] = [];
      for (const match of source.matchAll(REQUEST_SCHEMA)) {
        found.push({
          file: relative(process.cwd(), file),
          name: match[1]!,
          declares: /additionalProperties/.test(match[2]!),
        });
      }
      return found;
    });
}

describe("request schemas declare their additionalProperties posture (#530 AC9)", () => {
  const declarations = collect();

  it("finds the request schemas at all — the matcher itself must not rot", () => {
    // If a refactor changes the naming convention this file silently stops
    // guarding anything, so assert it is still finding a realistic number.
    expect(declarations.length).toBeGreaterThan(200);
  });

  it("every body, query and params schema declares additionalProperties", () => {
    const silent = declarations.filter((d) => !d.declares);
    const report = silent.map((d) => `  ${d.file}  ${d.name}`).join("\n");
    expect(
      silent,
      silent.length === 0
        ? ""
        : `${silent.length} request schema(s) do not declare additionalProperties.\n` +
            "Add `additionalProperties: false` to refuse undeclared properties, or " +
            "`additionalProperties: true` if the shape is genuinely open — but say which.\n" +
            report,
    ).toEqual([]);
  });
});
