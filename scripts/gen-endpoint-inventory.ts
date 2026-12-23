import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import "dotenv/config";
import { buildApp } from "../src/app.js";
import { applyPlaceholderSecrets } from "../test/setup/hermetic-env.js";
import {
  deriveCells,
  extractEndpoints,
  parseScenarioDoc,
  perfFileNameFor,
  renderGraphYaml,
  renderInventoryMarkdown,
  renderMermaid,
  renderOpenApi,
  rateLimitDispositionProblems,
  renderRateLimits,
  renderScenarioScaffold,
  scenarioFileNameFor,
  validateArtifacts,
  type Artifacts,
  type EndpointRow,
  type OpenApiSpec,
  type PerfRecordLike,
  type ScenarioDoc,
} from "./endpoint-inventory/lib.js";

/**
 * Generate the endpoint inventory, dependency graph and Mermaid diagram from
 * the live OpenAPI spec plus the per-endpoint artifacts (M25 T25.4, reworked in
 * M30 T30.3). Boots the app the same way the tests do, so the dev/test database
 * must be up.
 *
 *   npm run gen:inventory              # write the three artifacts
 *   npm run gen:inventory -- --check   # fail if they are stale (used by CI)
 *   npm run gen:scenarios -- --area cart   # scaffold missing scenario documents
 *
 * The outputs are **generated**: nothing reads them back, so hand-editing them
 * is pointless rather than merely discouraged. Every fact lives with its
 * endpoint — see `scripts/endpoint-inventory/lib.ts` for the split.
 */
const REPO = process.cwd();
const OUT_DIR = join(REPO, "docs", "endpoints");
const INVENTORY = join(OUT_DIR, "INVENTORY.md");
const GRAPH = join(OUT_DIR, "endpoints.graph.yaml");
const MERMAID = join(OUT_DIR, "endpoints.graph.mmd");
// The spec itself (M49 T49.6). #21 diffs it against `main`; #25 generates the
// API collection from it. Both need a FILE, and `app.swagger()` is built at
// boot and discarded.
const OPENAPI = join(OUT_DIR, "openapi.json");
// The rate-limit policy report (M49 T49.8, #26 AC1/AC8). Under the same
// `--check` as everything else here, so the next review of the policy is a diff
// rather than a re-audit.
const RATE_LIMITS = join(OUT_DIR, "RATE-LIMITS.md");
const SCENARIOS_DIR = join(OUT_DIR, "scenarios");
const PERF_DIR = join(OUT_DIR, "perf");
const TEST_DIR = join(REPO, "test", "endpoint");

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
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

async function loadArtifacts(): Promise<Artifacts> {
  const docs = new Map<string, ScenarioDoc>();
  for (const file of await walk(SCENARIOS_DIR)) {
    if (!file.endsWith(".md")) continue;
    const markdown = await readFile(join(REPO, file), "utf8");
    const doc = parseScenarioDoc(markdown, file); // throws with the file named
    if (docs.has(doc.frontMatter.id)) {
      throw new Error(`two scenario documents both declare id "${doc.frontMatter.id}" (${file})`);
    }
    docs.set(doc.frontMatter.id, doc);
  }

  const perf = new Map<string, PerfRecordLike>();
  for (const file of await walk(PERF_DIR)) {
    if (!file.endsWith(".json")) continue;
    const record = JSON.parse(await readFile(join(REPO, file), "utf8")) as PerfRecordLike & {
      id?: string;
    };
    if (typeof record.id === "string") perf.set(record.id, record);
  }

  const testFiles = new Set((await walk(TEST_DIR)).filter((f) => f.endsWith(".test.ts")));
  return { docs, testFiles, perf };
}

function render(rows: EndpointRow[], artifacts: Artifacts, spec: unknown) {
  return {
    [INVENTORY]: renderInventoryMarkdown(rows, artifacts),
    [GRAPH]: renderGraphYaml(rows, artifacts),
    [MERMAID]: renderMermaid(rows, artifacts),
    [OPENAPI]: renderOpenApi(spec),
    [RATE_LIMITS]: renderRateLimits(rows),
  };
}

async function scaffoldScenarios(rows: EndpointRow[], artifacts: Artifacts, area?: string) {
  let written = 0;
  for (const row of rows) {
    if (area && row.area !== area) continue;
    if (artifacts.docs.has(row.id)) continue; // never overwrite a real document
    const path = join(SCENARIOS_DIR, row.area, scenarioFileNameFor(row.id));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, renderScenarioScaffold(row), "utf8");
    written += 1;
  }
  console.log(
    `Scaffolded ${written} scenario document${written === 1 ? "" : "s"}${area ? ` for area "${area}"` : ""}.`,
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      check: { type: "boolean", default: false },
      scaffold: { type: "boolean", default: false },
      area: { type: "string" },
    },
  });

  // The app's env schema requires five variables with no default. Locally they come
  // from `.env`; in CI there is none, which is what failed job 17950 (BUG-CI-01).
  applyPlaceholderSecrets();

  // Every module, whatever this shell's QUARKINO_MODULES says (M70 T70.4 AC7):
  // an artifact described from a narrowed app would silently lose paths.
  const app = await buildApp({ modules: "all", storageRuntime: false });
  await app.ready();
  const spec = app.swagger();
  const rows = extractEndpoints(spec as unknown as OpenApiSpec);

  const artifacts = await loadArtifacts();
  // M49 T49.9 — a finding without a disposition is not done, so the generator
  // refuses to write a report that would have an empty disposition in it. The
  // check belongs here rather than in a review: the report is the thing that
  // would otherwise carry the silence.
  const problems = [...validateArtifacts(rows, artifacts), ...rateLimitDispositionProblems(rows)];
  if (problems.length) {
    console.error(`Endpoint artifacts are inconsistent:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }

  if (values.scaffold) {
    await scaffoldScenarios(rows, artifacts, values.area);
    await Promise.race([app.close(), new Promise((r) => setTimeout(r, 2000))]);
    process.exit(0);
  }

  const rendered = render(rows, artifacts, spec);

  if (values.check) {
    const stale: string[] = [];
    for (const [path, content] of Object.entries(rendered)) {
      if ((await readIfExists(path)) !== content) stale.push(relative(REPO, path));
    }
    if (stale.length) {
      console.error(
        `These generated artifacts are out of date — run \`npm run gen:inventory\`:\n  ${stale.join("\n  ")}`,
      );
      process.exit(1);
    }
    console.log(`Endpoint artifacts are up to date (${rows.length} endpoints).`);
    await Promise.race([app.close(), new Promise((r) => setTimeout(r, 2000))]);
    process.exit(0);
  }

  await mkdir(OUT_DIR, { recursive: true });
  await Promise.all(
    Object.entries(rendered).map(([path, content]) => writeFile(path, content, "utf8")),
  );

  const documented = rows.filter((r) => artifacts.docs.has(r.id)).length;
  const benched = rows.filter((r) => artifacts.perf.has(r.id)).length;
  const tested = rows.filter((r) => deriveCells(r, artifacts).status.includes("☑ tests")).length;
  console.log(
    `Wrote ${rows.length} endpoints → docs/endpoints/ ` +
      `(${documented} documented, ${tested} tested, ${benched} benchmarked).`,
  );

  // The booted app holds queue/Redis connections whose teardown can linger and
  // keep the event loop alive. Everything is on disk, so release best-effort and
  // exit deterministically.
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 2000))]);
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

export { perfFileNameFor };
