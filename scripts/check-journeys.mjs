// Every operation of the API is told in exactly one journey (docs/journeys).
//
//   node scripts/check-journeys.mjs
//
// Reads the "Operations told here" table of each feature file, and compares it
// with docs/journeys/manifest.json and with the OpenAPI document. Fails on an
// operation told nowhere, in two files, in another folder than the manifest's,
// or that does not exist; on a relative link that leads nowhere; and on a
// folder count in the README's table that is not the manifest's.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = "docs/journeys";
const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
const openapi = JSON.parse(readFileSync("docs/endpoints/openapi.json", "utf8"));
const METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const problems = [];

const real = new Set(
  Object.entries(openapi.paths).flatMap(([path, item]) =>
    Object.keys(item)
      .filter((method) => METHODS.has(method))
      .map((method) => `${method.toUpperCase()} ${path}`),
  ),
);
const folderOf = new Map();
for (const [folder, { operations }] of Object.entries(manifest)) {
  for (const id of operations) {
    if (folderOf.has(id)) problems.push(`${id}: in the manifest twice`);
    folderOf.set(id, folder);
    if (!real.has(id)) problems.push(`${id}: in the manifest, and the API has no such operation`);
  }
}
for (const id of real) if (!folderOf.has(id)) problems.push(`${id}: in no folder of the manifest`);

const told = new Map();
for (const folder of readdirSync(ROOT).filter((name) => statSync(join(ROOT, name)).isDirectory())) {
  for (const name of readdirSync(join(ROOT, folder)).filter((file) => file.endsWith(".md"))) {
    const file = join(ROOT, folder, name);
    const text = readFileSync(file, "utf8");
    for (const [, target] of text.replace(/```[\s\S]*?```/g, "").matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|#|mailto:)/.test(target)) continue;
      const path = join(dirname(file), decodeURIComponent(target.split("#")[0]));
      if (!existsSync(path)) problems.push(`${file}: a link leads nowhere: ${target}`);
    }
    const section = text.split(/^## Operations told here\s*$/m)[1];
    if (section === undefined) continue;
    for (const [, id] of section.matchAll(/^\|\s*`((?:GET|POST|PUT|PATCH|DELETE) [^`]+)`/gm)) {
      if (told.has(id)) problems.push(`${id}: told twice, in ${told.get(id)} and ${file}`);
      told.set(id, file);
      if (!real.has(id)) problems.push(`${file}: ${id}: the API has no such operation`);
      else if (folderOf.has(id) && folderOf.get(id) !== folder) {
        problems.push(`${file}: ${id}: the manifest puts it in ${folderOf.get(id)}`);
      }
    }
  }
}
// The README's table of folders gives each folder's count of operations; it is
// read here so it cannot fall behind the manifest again (it said 895 at 923).
const readme = readFileSync(join(ROOT, "README.md"), "utf8");
for (const [folder, { operations }] of Object.entries(manifest)) {
  const row = readme.match(
    new RegExp(`^\\|\\s*\\[\`${folder}\`\\][^\\n]*\\|\\s*(\\d+)\\s*\\|\\s*$`, "m"),
  );
  if (!row) problems.push(`${ROOT}/README.md: no row for ${folder} in the table of folders`);
  else if (Number(row[1]) !== operations.length) {
    problems.push(
      `${ROOT}/README.md: ${folder} says ${row[1]} operations, the manifest holds ${operations.length}`,
    );
  }
}
const only = process.argv[2];
const missing = [...folderOf].filter(([id, f]) => !told.has(id) && (!only || f === only));
for (const [id, folder] of missing) problems.push(`${id}: told nowhere (${folder})`);
const shown = only ? problems.filter((line) => line.includes(only)) : problems;
for (const line of shown) console.error(`✖ ${line}`);
console.log(`${told.size} of ${real.size} operations told; ${shown.length} problem(s)`);
process.exit(shown.length > 0 ? 1 : 0);
