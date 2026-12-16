import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format, resolveConfig } from "prettier";
import { cruiseGraph, measure, ownership, type Measurement } from "./measure.js";
import { judge, tighten, type Ratchet } from "./ratchet.js";
import { renderBoundaries } from "./render.js";
import { readTableSources } from "./tables.js";

/**
 * `npm run deps:check` (M76 T76.1): the import graph of `src/` against
 * `scripts/deps/ratchet.json`, which lists every runtime cycle, every import
 * from the kernel into a module, every import into another module's
 * internals, every import of a module's public entry by a module that does
 * not depend on it (#1392), and every read of another module's table through the Prisma
 * client (#1310). Fails when the tree holds anything the ratchet does not, when the
 * ratchet or `docs/module-boundaries.md` holds what the tree no longer does,
 * and, given `--base`, when the ratchet file holds anything it did not hold at
 * the base: it only ever goes down.
 *
 *     npm run deps:check -- [--base <commit>]
 *     npm run deps:check -- --tighten        # writes the ratchet and the page down
 *     npm run deps:check -- --project        # a fork's files alone (#1380)
 *
 * `--project` is the form a project built as a fork runs (D80.6,
 * `scripts/project/gate.ts`). The ratchet is a core file, which a fork may not
 * edit, and it counts what the core already holds: a project's worker that
 * calls `skipWhenFeatureOff` joins a runtime cycle the core has had since
 * before the ratchet. So a fork is not compared with the ratchet. It is held to
 * the two rules a module keeps with no baseline at all: a file under
 * `src/projects/` imports of another module only its public entry, and reads
 * no other module's table.
 */

const ROOT = resolve(import.meta.dirname, "../..");
export const RATCHET = "scripts/deps/ratchet.json";
export const PAGE = "docs/module-boundaries.md";

/** What a project's own files break of the two rules a module keeps (`--project`). */
export function projectOffences(measured: Pick<Measurement, "moduleInternals" | "tableReads">): {
  internals: string[];
  tables: string[];
} {
  const ofProject = (edge: string) => edge.startsWith("src/projects/");
  return {
    internals: measured.moduleInternals.filter(ofProject),
    tables: measured.tableReads.filter(ofProject),
  };
}

const option = (name: string) => {
  const at = process.argv.indexOf(name);
  const value = at === -1 ? undefined : process.argv[at + 1];
  return value && !value.startsWith("--") ? value : undefined;
};

const git = (args: string[]) =>
  spawnSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * The ratchet at `base`. `null` when the commit has no ratchet (the change that
 * introduces it); `undefined` when the commit is not here, even after a
 * fetch, as on a shallow clone that could not reach it.
 */
export function ratchetAt(base: string): Ratchet | null | undefined {
  const hasCommit = () => git(["cat-file", "-e", `${base}^{commit}`]).status === 0;
  if (!hasCommit()) git(["fetch", "--depth=1", "origin", base]);
  if (!hasCommit()) return undefined;
  const shown = git(["show", `${base}:${RATCHET}`]);
  return shown.status === 0 ? (JSON.parse(shown.stdout) as Ratchet) : null;
}

/** As `format:check` would write it, so the gate's two checks agree on the bytes. */
async function pretty(text: string, path: string): Promise<string> {
  const file = resolve(ROOT, path);
  return format(text, { ...(await resolveConfig(file)), filepath: file });
}

const serialise = (ratchet: Ratchet) => pretty(JSON.stringify(ratchet), RATCHET);

async function main(): Promise<void> {
  const started = Date.now();
  const graph = await cruiseGraph(ROOT);
  const measured = measure(graph, ownership(graph), readTableSources(ROOT, graph.keys()));
  const ratchetFile = resolve(ROOT, RATCHET);
  const pageFile = resolve(ROOT, PAGE);
  const ratchet: Ratchet = existsSync(ratchetFile)
    ? (JSON.parse(readFileSync(ratchetFile, "utf8")) as Ratchet)
    : {
        runtimeCycles: [],
        moduleInternals: [],
        rootReach: [],
        tableReads: [],
        undeclaredDependencies: [],
      };
  const summary =
    `${measured.runtimeCycles.length} runtime cycle(s) over ` +
    `${measured.runtimeCycles.flat().length} files (largest ` +
    `${Math.max(0, ...measured.runtimeCycles.map((c) => c.length))}), ` +
    `${measured.kernelToModule.length} kernel → module import(s), ` +
    `${measured.moduleInternals.length} module → module-internal import(s), ` +
    `${measured.undeclaredDependencies.length} import(s) of a public entry without the dependency, ` +
    `${measured.rootReach.length} file(s) reaching a composition root, ` +
    `${measured.tableReads.length} read(s) of another module's table`;

  if (process.argv.includes("--project")) {
    const { internals, tables } = projectOffences(measured);
    const files = [...graph.keys()].filter((file) => file.startsWith("src/projects/")).length;
    console.log(`deps:check --project: ${files} file(s) under src/projects/.`);
    const tell = (title: string, lines: readonly string[]) => {
      if (lines.length === 0) return;
      console.error(`\n${title}`);
      for (const line of lines) console.error(`  ✖ ${line}`);
    };
    tell(
      "A project's file imports of another module only its public entry (src/modules/<id>/public/):",
      internals,
    );
    tell(
      "A project's file reads another module's table. Ask that module through its public entry:",
      tables,
    );
    const failed = internals.length + tables.length > 0;
    console.log(`\ndeps:check --project ${failed ? "failed" : "passed"}.`);
    process.exitCode = failed ? 1 : 0;
    return;
  }

  if (process.argv.includes("--tighten")) {
    // The first ratchet is the measurement itself; after that, only lower.
    const next = tighten(measured, existsSync(ratchetFile) ? ratchet : measured);
    writeFileSync(ratchetFile, await serialise(next));
    writeFileSync(pageFile, await pretty(renderBoundaries(next), PAGE));
    console.log(`deps:check --tighten: wrote ${RATCHET} and ${PAGE}: ${summary}.`);
    return;
  }

  const base = option("--base");
  const baseRatchet = base ? ratchetAt(base) : undefined;
  const { grown, stale, loosened, forbidden } = judge(measured, ratchet, baseRatchet);
  const page = existsSync(pageFile) ? readFileSync(pageFile, "utf8") : "";
  const pageStale = page !== (await pretty(renderBoundaries(ratchet), PAGE));

  console.log(`deps:check: ${summary}, in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
  if (!base) console.log("  No --base: the ratchet was not compared with an earlier one.");
  else if (baseRatchet === undefined) {
    console.log(`  ⚠ The base ${base} is not in this clone: the ratchet was not compared with it.`);
  } else if (baseRatchet === null) {
    console.log(`  The base ${base} has no ratchet: this change introduces it.`);
  }
  const report = (title: string, lines: readonly string[]) => {
    if (lines.length === 0) return;
    console.error(`\n${title}`);
    for (const line of lines) console.error(`  ✖ ${line}`);
  };
  report(
    "The kernel imports no module (M76 T76.8). The rule is hard: there is no baseline to add to.",
    forbidden,
  );
  report("The tree grew past the ratchet. Remove the import; the ratchet does not grow:", grown);
  report(
    `The ratchet holds more than it did at ${base}: it only goes down, and an entry written by hand is refused:`,
    loosened,
  );
  report(
    `The ratchet holds what the tree no longer does. Write it down: npm run deps:check -- --tighten`,
    stale,
  );
  if (pageStale && stale.length === 0) {
    console.error(`\n  ✖ ${PAGE} is not the ratchet's page: npm run deps:check -- --tighten`);
  }
  const failed = forbidden.length + grown.length + loosened.length + stale.length > 0 || pageStale;
  console.log(`\ndeps:check ${failed ? "failed" : "passed"}.`);
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
