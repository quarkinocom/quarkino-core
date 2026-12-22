import { access, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { format, resolveConfig } from "prettier";
import "dotenv/config";
import { buildApp } from "../src/app.js";
import { applyPlaceholderSecrets } from "../test/setup/hermetic-env.js";
import { BUNDLES } from "./endpoint-inventory/bundle-map.js";
import { foldExistingWork, type ScannedFile } from "./endpoint-inventory/existing-work.js";
import {
  crossLaneRouteCollisions,
  renderBundleSections,
  resolveBundles,
  sizeWarnings,
  spliceBundleSections,
  validateBundleDefs,
} from "./endpoint-inventory/bundles.js";
import {
  extractEndpoints,
  parseScenarioDoc,
  type EndpointRow,
  type OpenApiSpec,
} from "./endpoint-inventory/lib.js";

/**
 * Generate the M30 bundle sections in the milestone breakdown (T30.7).
 *
 *   npm run gen:bundles              # rewrite the generated block
 *   npm run gen:bundles -- --check   # fail if it is stale or the map is broken (CI)
 *
 * The checks run in both modes, because a map that leaves an endpoint
 * unassigned must never be written out looking complete — that is precisely the
 * failure this whole mechanism exists to prevent.
 */
const REPO = process.cwd();
const DOC = join(REPO, "docs", "milestones", "M30-endpoint-qa-performance.md");
const SCENARIOS_DIR = join(REPO, "docs", "endpoints", "scenarios");
const TEST_DIR = join(REPO, "test");

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Every declared route file must be a real file, or the lane map means nothing. */
async function missingRoutes(): Promise<string[]> {
  const declared = [...new Set(BUNDLES.flatMap((b) => b.routes))];
  const missing: string[] = [];
  for (const route of declared) {
    if (!(await exists(join(REPO, route)))) missing.push(route);
  }
  return missing;
}

/** Every file under a directory, recursively, as repo-relative paths. */
async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(relative(REPO, full));
  }
  return out;
}

/**
 * The starting point every bundle section now states instead of assuming.
 *
 * Read here rather than in `bundles.ts` so that module stays pure and its rules
 * stay unit-testable against strings — the same split `lib.ts` uses.
 */
async function readExistingWork(rows: EndpointRow[]) {
  const documented = new Set<string>();
  for (const file of await walk(SCENARIOS_DIR)) {
    if (!file.endsWith(".md")) continue;
    const doc = parseScenarioDoc(await readFile(join(REPO, file), "utf8"), file);
    documented.add(doc.frontMatter.id);
  }

  const files: ScannedFile[] = [];
  for (const file of await walk(TEST_DIR)) {
    if (!file.endsWith(".test.ts")) continue;
    files.push({ file, source: await readFile(join(REPO, file), "utf8") });
  }

  const { byPath, specWalkers } = foldExistingWork(
    rows.map((row) => row.path),
    files,
  );
  return { view: { documented, byPath }, specWalkers, scanned: files.length };
}

function fail(heading: string, lines: string[]): never {
  console.error(`${heading}\n  ${lines.join("\n  ")}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });

  const structural = validateBundleDefs(BUNDLES);
  if (structural.length) fail("The bundle map is structurally invalid:", structural);

  const gone = await missingRoutes();
  if (gone.length) {
    fail("Bundles declare route files that do not exist:", gone);
  }

  const collisions = crossLaneRouteCollisions(BUNDLES);
  if (collisions.length) {
    fail(
      "Route files are claimed by bundles in different lanes — those lanes cannot run concurrently:",
      collisions.map((c) => `${c.route} — ${c.bundles.join(", ")} (lanes ${c.lanes.join(", ")})`),
    );
  }

  // The app's env schema requires five variables with no default. Locally they come
  // from `.env`; in CI there is none, which is what failed job 17950 (BUG-CI-01).
  applyPlaceholderSecrets();

  // Every module, whatever this shell's QUARKINO_MODULES says (M70 T70.4 AC7):
  // an artifact described from a narrowed app would silently lose paths.
  const app = await buildApp({ modules: "all", storageRuntime: false });
  await app.ready();
  const rows = extractEndpoints(app.swagger() as unknown as OpenApiSpec);

  const { assignments, orphans, duplicates } = resolveBundles(rows, BUNDLES);
  if (orphans.length) {
    fail(
      `${orphans.length} endpoint(s) belong to no bundle — every endpoint must be someone's work:`,
      orphans,
    );
  }
  if (duplicates.length) {
    fail(
      "Endpoints claimed by more than one bundle:",
      duplicates.map((d) => `${d.id} — ${d.bundles.join(", ")}`),
    );
  }

  const oversized = sizeWarnings(assignments).filter((w) => w.includes("over the cap"));
  if (oversized.length) fail("Bundles exceed the ten-endpoint cap:", oversized);

  const { view, specWalkers, scanned } = await readExistingWork(rows);
  const block = renderBundleSections(assignments, view);
  const document = await readFile(DOC, "utf8");
  // The milestone document is prettier-managed (unlike the endpoint inventory,
  // which is in .prettierignore because prettier and the table generator fight
  // over it). Format here so the generator's output is what `format:check`
  // expects — otherwise every regeneration leaves the gate red.
  const next = await format(spliceBundleSections(document, block), {
    ...(await resolveConfig(DOC)),
    filepath: DOC,
  });

  if (values.check) {
    if (next !== document) {
      // The document now derives each bundle's starting point from the suite,
      // so ADDING A TEST can make it stale — which is surprising to a lane that
      // never opened this file. Say so, rather than leaving them to guess.
      console.error(
        "docs/milestones/M30-endpoint-qa-performance.md is out of date — run `npm run gen:bundles`.\n" +
          "  Its bundle sections state what the suite already reaches, so a new or moved test under\n" +
          "  test/endpoint/, test/integration/ or test/contract/ is enough to change them.",
      );
      process.exit(1);
    }
    console.log(`Bundle map is up to date (${BUNDLES.length} bundles, ${rows.length} endpoints).`);
  } else {
    await writeFile(DOC, next, "utf8");
    const undersized = sizeWarnings(assignments);
    console.log(
      `Wrote ${BUNDLES.length} bundles covering ${rows.length} endpoints → ${DOC.replace(`${REPO}/`, "")}.`,
    );
    console.log(
      `Existing work read from ${scanned} test files; ${view.byPath.size} of ${rows.length} paths are reached by one.`,
    );
    // Never silent: an exclusion that nobody sees is how a measurement starts
    // flattering itself.
    if (specWalkers.length) {
      console.log(
        `Excluded as OpenAPI walkers rather than endpoint tests:\n  ${specWalkers.join("\n  ")}`,
      );
    }
    if (undersized.length) console.log(`Notes:\n  ${undersized.join("\n  ")}`);
  }

  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 2000))]);
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
