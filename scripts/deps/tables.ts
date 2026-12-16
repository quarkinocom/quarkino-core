import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODULE_DEPENDS_ON, MODULE_IDS, type ModuleId, type Owner } from "./owners.js";

/**
 * A module's table touched through the Prisma client by code that is not the
 * module's (#1310). `prisma.newsletterSubscriber.findMany` in commerce's
 * customer export is a dependency of commerce on engagement, and it is no
 * import: the import graph cannot hold it.
 *
 * A model's owner is the folder its `.prisma` file is in
 * (`prisma/schema/<unit>/`), which `test/unit/deps-tables.test.ts` holds to the
 * models each unit declares. A file's owner is the import graph's
 * (`ownership`). An edge is `file -> Model`, counted when the model is a
 * module's, the file is not that module's, and the file's owner does not
 * depend on it ({@link MODULE_DEPENDS_ON}, closed): content's tables read by
 * commerce are the dependency commerce declares.
 *
 * What it reads is a delegate call, `<client>.<model>.<method>(`, on any
 * client: `prisma`, a transaction's `tx`, one handed in. What it cannot see:
 * a relation named inside another model's `include` or `select`, and a table
 * named in raw SQL. Both reach the table through a query on a model the file
 * does touch, so the file is in the list or is its owner's; the edge's other
 * end is what is missed.
 */

const MODEL = /^model\s+(\w+)\s*\{/gm;

/** Every model in `prisma/schema/<unit>/*.prisma`, with the unit whose folder holds it. */
export function modelOwners(schemaDir: string): Map<string, Owner> {
  const owners = new Map<string, Owner>();
  for (const unit of ["kernel", ...MODULE_IDS] as const) {
    const folder = join(schemaDir, unit);
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".prisma"))) {
      for (const match of readFileSync(join(folder, file), "utf8").matchAll(MODEL)) {
        owners.set(match[1]!, unit);
      }
    }
  }
  return owners;
}

/** What `id` depends on, and what those depend on. */
export function dependencyClosure(
  id: ModuleId,
  dependsOn: Readonly<Record<ModuleId, readonly ModuleId[]>> = MODULE_DEPENDS_ON,
): ReadonlySet<ModuleId> {
  const seen = new Set<ModuleId>();
  const walk = (from: ModuleId) => {
    for (const next of dependsOn[from]) {
      if (seen.has(next)) continue;
      seen.add(next);
      walk(next);
    }
  };
  walk(id);
  return seen;
}

/** Comments out, line structure kept: a model named in prose is not a call. */
const withoutComments = (source: string) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

/** A delegate's methods: a property that happens to share a model's name has none of them. */
const METHODS = [
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
  "delete",
  "deleteMany",
  "count",
  "aggregate",
  "groupBy",
];
const DELEGATE_CALL = new RegExp(
  `\\b[A-Za-z_$][\\w$]*\\s*\\.\\s*([a-z]\\w*)\\s*\\.\\s*(?:${METHODS.join("|")})\\s*[(<]`,
  "g",
);

const delegateOf = (model: string) => model.charAt(0).toLowerCase() + model.slice(1);

/** The models `source` calls a delegate of, among `models`. */
export function modelsTouched(source: string, models: ReadonlyMap<string, Owner>): string[] {
  const byDelegate = new Map([...models.keys()].map((model) => [delegateOf(model), model]));
  const touched = new Set<string>();
  for (const match of withoutComments(source).matchAll(DELEGATE_CALL)) {
    const model = byDelegate.get(match[1]!);
    if (model) touched.add(model);
  }
  return [...touched].sort();
}

export interface TableSources {
  /** Repository-relative file → its text. */
  readonly files: ReadonlyMap<string, string>;
  readonly models: ReadonlyMap<string, Owner>;
}

/** `file -> Model`, for every delegate call across a module boundary no `dependsOn` covers. */
export function tableReads(
  sources: TableSources,
  owner: ReadonlyMap<string, Owner>,
  dependsOn: Readonly<Record<ModuleId, readonly ModuleId[]>> = MODULE_DEPENDS_ON,
): string[] {
  const edges: string[] = [];
  for (const [file, text] of sources.files) {
    const from = owner.get(file) ?? "kernel";
    const declared = from === "kernel" ? new Set<ModuleId>() : dependencyClosure(from, dependsOn);
    for (const model of modelsTouched(text, sources.models)) {
      const to = sources.models.get(model)!;
      if (to === "kernel" || to === from || declared.has(to)) continue;
      edges.push(`${file} -> ${model}`);
    }
  }
  return edges.sort();
}

/** The sources of the real tree: the files of `graph`, and `prisma/schema/`. */
export function readTableSources(root: string, files: Iterable<string>): TableSources {
  return {
    files: new Map([...files].map((file) => [file, readFileSync(join(root, file), "utf8")])),
    models: modelOwners(join(root, "prisma/schema")),
  };
}
