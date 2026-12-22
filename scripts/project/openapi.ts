import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import "dotenv/config";
import { documentProblems } from "../endpoint-inventory/document-rules.js";
import { renderOpenApi } from "../endpoint-inventory/lib.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import { modulesProblem, PROJECT_FILE, ProjectFileError, readProjectFile } from "./project-file.js";

/**
 * A project's own API document (M82 T82.3, D82.3; #1380's first slice).
 *
 *     npm run project:openapi              # write docs/projects/openapi.json
 *     npm run project:openapi -- --check   # fail when it is stale, or breaks a rule
 *
 * The document is the whole one of the instance the project deploys: the
 * modules `projects/project.json` names, the core's and the project's, as the
 * instance composes them. A front end calls `/auth` and `/me` as much as the
 * project's routes, so a document of the project's routes alone would
 * generate no usable client; and a core release that changes what the
 * project's clients see then shows in the project's own `spec:diff`.
 *
 * It is rendered by the core's own renderer (`renderOpenApi`), so the two
 * documents differ only in what is composed, and held to the core's rules
 * (`document-rules.ts`): 3.1.0, valid, no `nullable`. Like `gen:inventory` it
 * boots the app, so the database must be up, and it fills the secrets a
 * shell lacks with placeholders: no setting, secret or database row reaches
 * the document, which is built from route schemas alone.
 *
 * `info.version` is the API contract's (`API_CONTRACT_VERSION`, #1353), as in
 * the core's document: the build a project runs is `/admin/system/info`'s to
 * say. The breakdown asked for the build version here; the core decided
 * otherwise first, and a committed document whose version moved with every
 * build would be stale on every pipeline.
 *
 * The core's own checkout has no project file, and this refuses there: the
 * core's document is `gen:inventory`'s.
 */

export const PROJECT_DOCUMENT = "docs/projects/openapi.json";

type Operations = Map<string, string>;
type Document = { paths?: Record<string, Record<string, unknown>> };

const METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

/** Each operation of `document` as `METHOD /path`, with its definition serialised. */
export function operationsOf(document: unknown): Operations {
  const operations: Operations = new Map();
  for (const [path, item] of Object.entries((document as Document).paths ?? {})) {
    for (const [method, operation] of Object.entries(item)) {
      if (METHODS.has(method)) {
        operations.set(`${method.toUpperCase()} ${path}`, JSON.stringify(operation));
      }
    }
  }
  return operations;
}

/** What differs between the committed document and the fresh one, operation by operation. */
export function staleOperations(committed: unknown, fresh: unknown): string[] {
  const before = operationsOf(committed);
  const after = operationsOf(fresh);
  const lines: string[] = [];
  for (const [operation, definition] of after) {
    if (!before.has(operation)) lines.push(`added: ${operation}`);
    else if (before.get(operation) !== definition) lines.push(`changed: ${operation}`);
  }
  for (const operation of before.keys()) {
    if (!after.has(operation)) lines.push(`removed: ${operation}`);
  }
  return lines;
}

/** The module ids the instance runs: the file's, or what an unset `QUARKINO_MODULES` means. */
export async function instanceModules(named: readonly string[] | undefined): Promise<string[]> {
  if (named) return [...named];
  const { defaultModuleIds } = await import("../../src/modules/selection.js");
  return defaultModuleIds();
}

/** The document of an instance running `modules`, rendered as the core renders its own. */
export async function renderInstanceDocument(
  modules: readonly (string | ModuleDefinition)[],
): Promise<string> {
  const { applyPlaceholderSecrets } = await import("../../test/setup/hermetic-env.js");
  applyPlaceholderSecrets();
  const { buildApp } = await import("../../src/app.js");
  const app = await buildApp({ modules, storageRuntime: false });
  try {
    await app.ready();
    return renderOpenApi(app.swagger());
  } finally {
    // Queue and Redis handles can linger past a close; the document is built.
    await Promise.race([app.close(), new Promise((done) => setTimeout(done, 2000))]);
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const check = argv.includes("--check");
  const root = process.cwd();
  const file = readProjectFile(root);
  if (file === null) {
    console.error(
      `project:openapi: no ${PROJECT_FILE}. This is the core's checkout, or a fork that has not ` +
        "described itself: the core's document is `npm run gen:inventory`'s.",
    );
    return 2;
  }
  const problem = file.modules ? await modulesProblem(file.modules) : null;
  if (problem) throw new ProjectFileError(problem);
  const modules = await instanceModules(file.modules);
  if (!file.modules) {
    console.log(
      `${PROJECT_FILE} names no modules: the document is of every module an instance runs by ` +
        `default (${modules.join(", ")}).`,
    );
  }

  const rendered = await renderInstanceDocument(modules);
  const fresh = JSON.parse(rendered) as unknown;
  const problems = await documentProblems(fresh);
  if (problems.length > 0) {
    console.error(
      `project:openapi: the document of this instance breaks ${problems.length} rule(s) every ` +
        `committed document keeps (scripts/endpoint-inventory/document-rules.ts):\n  ` +
        problems.join("\n  "),
    );
    return 1;
  }

  const target = join(root, PROJECT_DOCUMENT);
  if (check) {
    const committed = await readFile(target, "utf8").catch(() => null);
    if (committed === rendered) {
      console.log(
        `${PROJECT_DOCUMENT} is current: ${operationsOf(fresh).size} operations, modules ` +
          `${modules.join(", ")}.`,
      );
      return 0;
    }
    const lines =
      committed === null
        ? ["the file is not there"]
        : staleOperations(JSON.parse(committed), fresh);
    console.error(
      `${PROJECT_DOCUMENT} is out of date — run \`npm run project:openapi\` and commit it:\n  ` +
        (lines.length > 0
          ? lines
          : ["no operation differs: a schema, a tag or the info does"]
        ).join("\n  "),
    );
    return 1;
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, rendered, "utf8");
  console.log(`Wrote ${PROJECT_DOCUMENT}: ${operationsOf(fresh).size} operations.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(error instanceof ProjectFileError ? error.exitCode : 1);
    });
}
