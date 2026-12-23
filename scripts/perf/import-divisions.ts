import "../../src/config/load-env.js";
import { buildApp } from "../../src/app.js";
import { prisma, resetDatabase } from "../../test/helpers/db.js";
import { plantIran } from "../../test/helpers/division-packs.js";
import { asAdminWithCapability } from "../../test/helpers/actors.js";
import { resolvePermissions } from "../../src/services/authz/permission-resolver.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { getImporter } from "../../src/services/import/registry.js";
import { getExporter } from "../../src/services/export/registry.js";
import { resolveExportScope } from "../../src/services/export/gate.js";
import { resolveImportColumns } from "../../src/services/import/dynamic-columns.js";
import { parseImportFile } from "../../src/services/import/parse-file.js";
import { previewImport } from "../../src/services/import/preview.js";
import {
  applyImport,
  IMPORT_WORKER_LIMITS,
  type ApplyMode,
} from "../../src/services/import/apply.js";

/**
 * The divisions import at the size of a real migration, run as the worker runs
 * it (`?background=true`): the worker's transaction bounds and row cap, and
 * progress reported as it goes.
 *
 * ## Why this is a script and not a test
 *
 * 30,000 rows take minutes per phase, far beyond what a CI shard should spend
 * on one file, and a test that is skipped by default would read green while
 * proving nothing. The worker's own logic (the phases, the claim, the outcome on
 * the job) is tested in `test/integration/import-divisions.test.ts` on the
 * shipped sample; what only size can show is here: that one all-or-nothing
 * transaction holds the whole file inside the worker's bounds.
 *
 * What it leaves out: reading the upload from storage and parsing the bytes
 * the route stored (the parse is timed; the read is a single object get).
 *
 * ⚠️ It RESETS the database it is pointed at, like the test suite. Run it only
 * against your own test database.
 *
 * Measured (development machine, 2026-12-23): 30,000 rows, all-or-nothing:
 * parse 0.1 s, preview 332 s (11.1 ms a row), apply 443 s (14.8 ms a row),
 * 150 progress reports each, no row refused.
 *
 * Usage: `tsx scripts/perf/import-divisions.ts [rows=30000] [all_or_nothing|best_effort]`
 * Prints one line of JSON.
 */

const target = Number(process.argv[2] ?? 30_000);
const mode = (process.argv[3] ?? "all_or_nothing") as ApplyMode;
const KEY = "geo.divisions";
const HEADER = ["key", "parent", "level", "name", "name_fa", "iso", "latitude", "longitude"];

/** One province, cities under it, neighbourhoods under each city: `target` rows in all. */
function file(): Buffer {
  const lines = [HEADER.join(","), "teh,IR,PROVINCE,Tehran,تهران,IR-23,,"];
  const perCity = 99;
  const cities = Math.ceil((target - 1) / (perCity + 1));
  let rows = 1;
  for (let c = 0; c < cities && rows < target; c += 1) {
    lines.push(`c${c},teh,CITY,City ${c},شهر ${c},,35.${c % 1000},51.${c % 1000}`);
    rows += 1;
    for (let n = 0; n < perCity && rows < target; n += 1) {
      lines.push(`c${c}-n${n},c${c},NEIGHBOURHOOD,Quarter ${n},محله ${n},,,`);
      rows += 1;
    }
  }
  return Buffer.from(`${lines.join("\r\n")}\r\n`, "utf8");
}

const mark = (label: string) => console.error(`[bench] ${label}`);

async function main() {
  mark("start");
  const app = await buildApp({ modules: "all" });
  await app.ready();
  mark("app ready");
  await resetDatabase();
  mark("reset");
  await plantIran(["IR-23"]);
  const who = await asAdminWithCapability(app, ["settings:manage"]);
  const actor = {
    id: who.user.id,
    organizationId: ROOT_ORGANIZATION_ID,
    grants: await resolvePermissions(who.user.id),
  };
  const scope = resolveExportScope(getExporter(KEY)!, actor);
  const importer = await resolveImportColumns(getImporter(KEY)!, {}, scope, actor.grants);
  // A fresh scope per run, as the routes and the worker resolve one: the
  // importer remembers the keys a run has seen on it.
  const context = () => ({ scope: resolveExportScope(getExporter(KEY)!, actor), now: new Date() });
  const progress: Record<string, number[]> = { preview: [], apply: [] };
  const clock = () => performance.now();

  let at = clock();
  const bytes = file();
  const parsed = await parseImportFile(bytes, "csv", importer);
  const parseMs = clock() - at;

  at = clock();
  const preview = await previewImport(importer, parsed, context(), {
    transaction: IMPORT_WORKER_LIMITS.transaction,
    onProgress: async (percent) => void progress.preview!.push(percent),
  });
  const previewMs = clock() - at;

  at = clock();
  const applied = await applyImport(importer, parsed, context(), {
    mode,
    ...IMPORT_WORKER_LIMITS,
    onProgress: async (percent) => void progress.apply!.push(percent),
  });
  const applyMs = clock() - at;

  const places = await prisma.division.count({ where: { sourceKey: { startsWith: "custom:" } } });
  console.log(
    JSON.stringify({
      rows: parsed.rows.length,
      bytes: bytes.length,
      mode,
      parseMs: Math.round(parseMs),
      previewMs: Math.round(previewMs),
      applyMs: Math.round(applyMs),
      msPerRow: {
        preview: +(previewMs / parsed.rows.length).toFixed(1),
        apply: +(applyMs / parsed.rows.length).toFixed(1),
      },
      previewCounts: preview.counts,
      applyCounts: applied.counts,
      abortedWithoutWriting: applied.abortedWithoutWriting,
      places,
      progressReports: { preview: progress.preview!.length, apply: progress.apply!.length },
      firstFailure: applied.failures[0] ?? null,
    }),
  );
  await app.close();
  await prisma.$disconnect();
  // Schedulers and connections the app opened would keep the process alive.
  process.exit(0);
}

await main();
