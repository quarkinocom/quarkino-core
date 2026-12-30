import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { differences, type OpenApiFile } from "./lib.js";

/**
 * `npx tsx scripts/openapi/same-shapes.ts --base <git ref>` (#20, 1465 A5).
 *
 * That naming shapes changed names and nothing else: the document at `--base`
 * and the one in the tree, every `$ref` resolved in both, are equal operation by
 * operation, descriptions included. `spec:diff` answers whether a client breaks
 * and stays silent on what it holds compatible; this answers whether anything
 * differs at all, so it is for a change that is meant to be names only.
 */
const { values } = parseArgs({
  options: {
    base: { type: "string" },
    file: { type: "string", default: "docs/endpoints/openapi.json" },
  },
});
if (!values.base) throw new Error("same-shapes needs --base <git ref>");

const before = JSON.parse(
  execFileSync("git", ["show", `${values.base}:${values.file}`], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  }),
) as OpenApiFile;
const after = JSON.parse(readFileSync(values.file, "utf8")) as OpenApiFile;

const different = differences(before, after);
const count = (doc: OpenApiFile) => Object.keys(doc.components.schemas).length;
console.log(
  `${values.file} against ${values.base}: ${count(before)} → ${count(after)} named schemas, ` +
    `${Object.keys(before.paths).length} → ${Object.keys(after.paths).length} paths.`,
);
if (different.length > 0) {
  console.error(`${different.length} differ once resolved:\n  ${different.join("\n  ")}`);
  process.exit(1);
}
console.log("Equal once every $ref is resolved.");
