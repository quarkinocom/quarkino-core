import { readFileSync, writeFileSync } from "node:fs";
import { problems, readSurface, REVIEW, rewritten } from "./review.js";

/** `npm run gen:surface`: rewrites the tables of the 1.0 surface review. */
const surface = readSurface();
const found = problems(surface);
if (found.length > 0) {
  console.error(`The surface and its marks disagree:\n${found.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
writeFileSync(REVIEW, await rewritten(readFileSync(REVIEW, "utf8"), surface));
console.log(
  `Wrote the surface tables: ${surface.operations.length} operations, ${surface.env.length} env variables, ` +
    `${surface.cli.length} commands, ${surface.features.length} features, ${surface.settings.length} settings.`,
);
process.exit(0);
