import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { extractEndpoints, type EndpointRow, type OpenApiSpec } from "./endpoint-inventory/lib.js";
import { renderCollection } from "./endpoint-inventory/collection.js";

/**
 * Generate the API collection from the committed OpenAPI document (#25, M49
 * T49.10).
 *
 *   npm run gen:collection             # write the tree
 *   npm run gen:collection -- --check  # fail if it is stale (used by CI)
 *
 * Reads `docs/endpoints/openapi.json` rather than booting the app. That document
 * is itself generated and checked by `gen:inventory`, so the collection is a
 * derivation of a derivation and this script needs no database — which is the
 * only reason a 623-request tree can be regenerated in a second rather than in a
 * minute. If the spec is stale, `gen:inventory:check` says so first.
 */
const REPO = process.cwd();
const SPEC = join(REPO, "docs", "endpoints", "openapi.json");
const OUT_DIR = join(REPO, "docs", "endpoints", "collection");

/** Every file currently in the tree, as repo-relative paths. */
async function existingFiles(dir: string, prefix = ""): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      for (const [k, v] of await existingFiles(join(dir, entry.name), rel)) found.set(k, v);
    } else {
      found.set(rel, await readFile(join(dir, entry.name), "utf8"));
    }
  }
  return found;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });

  const spec = JSON.parse(await readFile(SPEC, "utf8")) as OpenApiSpec;
  const rows: EndpointRow[] = extractEndpoints(spec);
  const rendered = renderCollection(rows, spec);
  const current = await existingFiles(OUT_DIR);

  if (values.check) {
    // Compared in BOTH directions. A one-way check passes on a tree that still
    // holds requests for endpoints that have been deleted — which is the stale
    // state most likely to mislead somebody, because those requests still open
    // and still look like part of the API.
    const stale: string[] = [];
    for (const [path, content] of rendered) {
      if (current.get(path) !== content) stale.push(path);
    }
    for (const path of current.keys()) {
      if (!rendered.has(path)) stale.push(`${path} (no longer an endpoint)`);
    }
    if (stale.length) {
      console.error(
        `The API collection is out of date — run \`npm run gen:collection\`:\n  ${stale
          .slice(0, 20)
          .join("\n  ")}${stale.length > 20 ? `\n  … and ${stale.length - 20} more` : ""}`,
      );
      process.exit(1);
    }
    console.log(`API collection is up to date (${rows.length} requests).`);
    return;
  }

  // Removed wholesale rather than merged: a request left behind for a deleted
  // endpoint is worse than a missing one, because it still opens.
  await rm(OUT_DIR, { recursive: true, force: true });
  for (const [path, content] of rendered) {
    const full = join(OUT_DIR, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  console.log(
    `Wrote ${rendered.size} files → ${relative(REPO, OUT_DIR)} (${rows.length} requests).`,
  );
}

await main();
