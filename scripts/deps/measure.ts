import { relative, resolve } from "node:path";
import type { ICruiseResult } from "dependency-cruiser";
import {
  COMPOSITION_ROOTS,
  isEntryPoint,
  LAYERS,
  MANIFEST_FILE,
  MIXED_FOLDERS,
  MODULE_DEPENDS_ON,
  MODULE_DOMAINS,
  MODULE_IDS,
  type ModuleId,
  type Owner,
} from "./owners.js";
import { dependencyClosure, tableReads, type TableSources } from "./tables.js";

/**
 * What `deps:check` measures (M76 T76.1): the runtime cycles, every import
 * from the kernel into a module, every import from one module into
 * another's internals, and every import of a module's public entry by a module
 * that does not depend on it (#1392). Pure functions over a {@link Graph}, so a test can
 * hand in a graph of five files; {@link cruiseGraph} builds the real one.
 */

export interface Edge {
  /** The imported file, repository-relative. */
  to: string;
  /** `import type` / `export type`: erased by the compiler, so never a runtime edge. */
  typeOnly: boolean;
}

/** Every file under the cruised roots, and what each imports inside them. */
export type Graph = ReadonlyMap<string, readonly Edge[]>;

export interface Measurement {
  /** Each runtime cycle's files, largest first; a cycle of one file is none. */
  runtimeCycles: string[][];
  /** `from -> to`, the kernel importing a module's file, value or type. */
  kernelToModule: string[];
  /** `from -> to`, a module importing another's file other than its public entry. */
  moduleInternals: string[];
  /**
   * `<from> does not depend on <to>: file -> file`, a module importing the
   * public entry of a module that is not among its declared dependencies, or
   * theirs (#1392). The public entry is open to the modules above its owner,
   * not to the ones below: `commerce` depends on `payments`, so an import the
   * other way is a cycle between two modules whatever file it goes through.
   */
  undeclaredDependencies: string[];
  /**
   * Every file, other than an entry point, from which a composition root is
   * reached by value imports: each knows every first-party module (D76.4).
   */
  rootReach: string[];
  /**
   * `file -> Model`, a module's table touched through the Prisma client by
   * code that neither is the module's nor depends on it (#1310, `tables.ts`).
   */
  tableReads: string[];
}

/** The graph dependency-cruiser builds for `src/` with `.dependency-cruiser.cjs`. */
export async function cruiseGraph(
  root: string,
  roots: readonly string[] = ["src"],
): Promise<Graph> {
  const { cruise } = await import("dependency-cruiser");
  const { default: extractDepcruiseOptions } =
    await import("dependency-cruiser/config-utl/extract-depcruise-options");
  const { default: extractTSConfig } =
    await import("dependency-cruiser/config-utl/extract-ts-config");
  const here = process.cwd();
  // dependency-cruiser resolves against the working directory.
  process.chdir(root);
  try {
    const options = await extractDepcruiseOptions(resolve(root, ".dependency-cruiser.cjs"));
    const result = await cruise([...roots], options, undefined, {
      tsConfig: extractTSConfig(resolve(root, "tsconfig.json")),
    });
    const output: ICruiseResult =
      typeof result.output === "string" ? JSON.parse(result.output) : result.output;
    const inside = (path: string) => roots.some((r) => path === r || path.startsWith(`${r}/`));
    const graph = new Map<string, Edge[]>();
    for (const module of output.modules) {
      if (!inside(module.source)) continue;
      graph.set(
        module.source,
        module.dependencies
          .filter((dependency) => inside(dependency.resolved))
          .map((dependency) => ({
            to: dependency.resolved,
            typeOnly: dependency.dependencyTypes.includes("type-only"),
          })),
      );
    }
    return graph;
  } finally {
    process.chdir(here);
  }
}

const moduleOfFolder = (file: string): ModuleId | "kernel" | null => {
  const unit = /^src\/modules\/([a-z][a-z0-9_]*)\//.exec(file)?.[1];
  if (unit === "kernel") return "kernel";
  if (unit && (MODULE_IDS as readonly string[]).includes(unit)) return unit as ModuleId;
  const layered = /^src\/([a-z]+)\/([a-z-]+)\//.exec(file);
  if (layered && (LAYERS as readonly string[]).includes(layered[1]!)) {
    for (const id of MODULE_IDS) if (MODULE_DOMAINS[id].includes(layered[2]!)) return id;
  }
  return null;
};

const inMixedFolder = (file: string) => MIXED_FOLDERS.some((folder) => file.startsWith(folder));

/** Every file's owner, by `owners.ts`'s three steps. */
export function ownership(graph: Graph): Map<string, Owner> {
  const owner = new Map<string, Owner>();
  for (const file of graph.keys()) {
    const found = inMixedFolder(file) ? null : moduleOfFolder(file);
    if (found) owner.set(file, found);
  }
  // Step 3: what each unit's manifest files import.
  const importedBy = new Map<string, Set<Owner>>();
  for (const [file, edges] of graph) {
    const unit = MANIFEST_FILE.exec(file)?.[1] as Owner | undefined;
    if (!unit) continue;
    for (const edge of edges) {
      const units = importedBy.get(edge.to) ?? new Set<Owner>();
      units.add(unit);
      importedBy.set(edge.to, units);
    }
  }
  for (const [file, units] of importedBy) {
    if (file.startsWith("src/modules/") || owner.get(file)) continue;
    const [only] = units;
    if (units.size === 1 && only !== "kernel") owner.set(file, only!);
  }
  // A mixed folder's other files: the one owner of their importers, if any.
  const importers = new Map<string, string[]>();
  for (const [file, edges] of graph) {
    for (const edge of edges) importers.set(edge.to, [...(importers.get(edge.to) ?? []), file]);
  }
  // An importer outside the mixed folders with no owner yet is the kernel's:
  // nothing later can give it another. Only a mixed folder's file is still
  // undecided, so only it is left out of the vote.
  const ownerOf = (file: string): Owner | undefined =>
    owner.get(file) ?? (inMixedFolder(file) ? undefined : "kernel");
  for (let changed = true; changed;) {
    changed = false;
    for (const file of graph.keys()) {
      if (owner.has(file) || !inMixedFolder(file) || importedBy.has(file)) continue;
      const owners = new Set(
        (importers.get(file) ?? []).map(ownerOf).filter((o): o is Owner => !!o),
      );
      if (owners.size === 1) {
        owner.set(file, [...owners][0]!);
        changed = true;
      }
    }
  }
  for (const file of graph.keys()) if (!owner.has(file)) owner.set(file, "kernel");
  return owner;
}

/** Tarjan's strongly connected components over the value edges only (AC3). */
export function runtimeCycles(graph: Graph): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  let next = 0;
  const visit = (start: string) => {
    // Iterative, so a deep chain cannot overflow the call stack.
    const work: Array<{ node: string; edges: string[]; at: number }> = [];
    const enter = (node: string) => {
      index.set(node, next);
      low.set(node, next);
      next += 1;
      stack.push(node);
      onStack.add(node);
      const edges = (graph.get(node) ?? []).filter((e) => !e.typeOnly).map((e) => e.to);
      work.push({ node, edges, at: 0 });
    };
    enter(start);
    while (work.length > 0) {
      const frame = work.at(-1)!;
      if (frame.at < frame.edges.length) {
        const to = frame.edges[frame.at++]!;
        if (!graph.has(to)) continue;
        if (!index.has(to)) enter(to);
        else if (onStack.has(to))
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(to)!));
        continue;
      }
      work.pop();
      const parent = work.at(-1);
      if (parent) low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = [];
        for (;;) {
          const member = stack.pop()!;
          onStack.delete(member);
          component.push(member);
          if (member === frame.node) break;
        }
        if (component.length > 1) found.push(component.sort());
      }
    }
  };
  for (const node of [...graph.keys()].sort()) if (!index.has(node)) visit(node);
  return found.sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));
}

/** A module's public entry: `src/modules/<id>/public/**` or `src/modules/<id>/index.ts`. */
const isPublicEntry = (file: string, id: ModuleId) =>
  file.startsWith(`src/modules/${id}/public/`) || file === `src/modules/${id}/index.ts`;

/** A file of the project built on this core: `src/projects/**` (`src/projects/index.ts`). */
const isProjectFile = (file: string) => file.startsWith("src/projects/");

export function measure(
  graph: Graph,
  owner: ReadonlyMap<string, Owner> = ownership(graph),
  /** The sources the table reads are measured in; none where a caller measures imports only. */
  tables?: TableSources,
  dependsOn: Readonly<Record<ModuleId, readonly ModuleId[]>> = MODULE_DEPENDS_ON,
): Measurement {
  const kernelToModule = new Set<string>();
  const moduleInternals = new Set<string>();
  const undeclaredDependencies = new Set<string>();
  for (const [file, edges] of graph) {
    if (COMPOSITION_ROOTS.includes(file)) continue;
    const from = owner.get(file) ?? "kernel";
    for (const edge of edges) {
      const to = owner.get(edge.to) ?? "kernel";
      if (to === "kernel" || to === from) continue;
      // A project's file (D80.6) is nobody's in `owners.ts`, so it reads as
      // the kernel's, and it is not: it is a module's, held to a module's rule.
      if (from === "kernel" && !isProjectFile(file)) kernelToModule.add(`${file} -> ${edge.to}`);
      else if (!isPublicEntry(edge.to, to)) moduleInternals.add(`${file} -> ${edge.to}`);
      // The direction (#1392). A type-only import counts: it is erased at run
      // time and still does not compile on an instance without the module. A
      // project's file is left out, because a project declares what it depends
      // on in its own manifest and `owners.ts` restates only the first-party ones.
      else if (from !== "kernel" && !dependencyClosure(from, dependsOn).has(to)) {
        undeclaredDependencies.add(`${from} does not depend on ${to}: ${file} -> ${edge.to}`);
      }
    }
  }
  return {
    runtimeCycles: runtimeCycles(graph),
    kernelToModule: [...kernelToModule].sort(),
    moduleInternals: [...moduleInternals].sort(),
    undeclaredDependencies: [...undeclaredDependencies].sort(),
    rootReach: rootReach(graph),
    tableReads: tables ? tableReads(tables, owner) : [],
  };
}

/**
 * The files a composition root is reached from by value imports, entry points
 * left out (D76.4). Through an entry point too: a file that imports `app.ts`
 * knows every module as surely as `app.ts` does. A type-only import carries no
 * module to run time, so it reaches nothing.
 */
export function rootReach(graph: Graph): string[] {
  const importers = new Map<string, string[]>();
  for (const [file, edges] of graph) {
    for (const edge of edges) {
      if (!edge.typeOnly) importers.set(edge.to, [...(importers.get(edge.to) ?? []), file]);
    }
  }
  const reached = new Set<string>();
  const stack = [...COMPOSITION_ROOTS];
  while (stack.length > 0) {
    for (const importer of importers.get(stack.pop()!) ?? []) {
      if (reached.has(importer)) continue;
      reached.add(importer);
      stack.push(importer);
    }
  }
  return [...reached]
    .filter((file) => !COMPOSITION_ROOTS.includes(file) && !isEntryPoint(file))
    .sort();
}

/** Repository-relative, forward slashes: the form every list here uses. */
export const repoPath = (root: string, file: string) => relative(root, file).split("\\").join("/");
