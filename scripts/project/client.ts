import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validatorFindings } from "../endpoint-inventory/document-rules.js";
import { PROJECT_DOCUMENT } from "./openapi.js";

/**
 * A typed client from an API document, generated and typechecked (M82 T82.4,
 * D82.4).
 *
 *     npm run project:client                 # docs/projects/openapi.json, into a temporary folder
 *     npm run project:client -- --out client # into ./client, to hand to a front end
 *     npm run gen:client:check               # the core's own document (the gate's generators)
 *     npm run project:client -- --core --out client # the core's document, kept: what the admin panel runs
 *
 * A document is a contract only if a client can be made from it. The core's
 * passed four generators by hand once (#1131, M31's spike) and nothing held it
 * there; a project's had never been tried. So this generates the client the
 * admin panel's decision chose (`@hey-api/openapi-ts`, its SDK functions over
 * the fetch client, M31) and typechecks the output under `strict` with the
 * repository's own TypeScript. A document a generator cannot read, or that
 * yields a client that does not compile, fails here, where the change is made.
 *
 * The generator is a pinned dev dependency, not a one-off `npx`: the gate
 * runs offline from the mirror (`npx` would fetch at run time, a version
 * nobody reviewed), and hey-api asks to be pinned exactly ("This package is in
 * initial development", <https://heyapi.dev/openapi-ts/get-started>). Its
 * output changes between minors; a bump is a reviewed change of this file's
 * dependency, never a range.
 *
 * The client is generated, not committed (D82.4): `--out` writes it where the
 * caller says, and never into a tracked folder of the core.
 */

export const CORE_DOCUMENT = "docs/endpoints/openapi.json";

/** The generator's plugins: types, one SDK function per operation, the fetch client. */
export const PLUGINS = ["@hey-api/typescript", "@hey-api/sdk", "@hey-api/client-fetch"] as const;

/** What the generated folder is compiled with: strict, and nothing from this repository's settings. */
const STRICT_CONFIG = {
  compilerOptions: {
    strict: true,
    noEmit: true,
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    lib: ["ES2022", "DOM", "DOM.Iterable"],
    skipLibCheck: false,
    types: [],
  },
  include: ["**/*.ts"],
};

/** Written into every folder this generates: the one sign that emptying it again loses nothing. */
export const MARKER = ".generated-api-client";

/**
 * Why `out` may not be generated into, or null. The folder is emptied first,
 * so it must be new, empty, or one this wrote before; and never hold a file
 * git tracks, so no run can delete or shadow a file of the repository.
 */
export function outProblem(out: string, root: string = process.cwd()): string | null {
  if (existsSync(out) && readdirSync(out).length > 0 && !existsSync(join(out, MARKER))) {
    return `${out} is not empty and was not written by this command: give a new folder.`;
  }
  const tracked = spawnSync("git", ["ls-files", "--", out], { cwd: root, encoding: "utf8" });
  if (tracked.status === 0 && tracked.stdout.trim() !== "") {
    return `${out} holds files the repository tracks: the client is generated, never committed (D82.4).`;
  }
  return null;
}

export interface ClientResult {
  readonly ok: boolean;
  /** The step that failed, and its first lines, when one did. */
  readonly problem?: string;
  readonly out: string;
  /** The functions `sdk.gen.ts` exports, by name. */
  readonly functions: readonly string[];
}

/** The names `sdk.gen.ts` exports as functions. */
export function sdkFunctions(source: string): string[] {
  return [...source.matchAll(/^export const (\w+) = </gm)].map((match) => match[1]!);
}

/** The first `lines` lines of a long output, so a failure fits a first screen. */
const firstLines = (text: string, lines = 20): string =>
  text.split("\n").filter(Boolean).slice(0, lines).join("\n");

/**
 * Generate the client of `document` into `out` (emptied first), then compile
 * it under `strict`. Never throws for a bad document: the result says what
 * failed.
 */
export async function generateClient(document: string, out: string): Promise<ClientResult> {
  // The generator reads past what it cannot resolve: a response that names a
  // schema that does not exist became a client that compiles (measured, the
  // test's AC2). So the document is validated first, by the rules every
  // committed document keeps, and a dangling reference is named here.
  const invalid = await validatorFindings(JSON.parse(readFileSync(document, "utf8")) as unknown);
  if (invalid.length > 0) {
    return {
      ok: false,
      out,
      functions: [],
      problem: `${document} is not a document a client can be made from:\n${firstLines(invalid.join("\n"))}`,
    };
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const { createClient } = await import("@hey-api/openapi-ts");
  try {
    await createClient({
      input: document,
      output: out,
      plugins: [...PLUGINS],
      logs: { level: "silent" },
    });
  } catch (error) {
    return {
      ok: false,
      out,
      functions: [],
      problem: `the generator refused ${document}: ${firstLines((error as Error).message)}`,
    };
  }
  // After the generator, which empties its output folder before it writes.
  writeFileSync(
    join(out, MARKER),
    "Generated by scripts/project/client.ts. Its next run empties it.\n",
  );
  const sdk = join(out, "sdk.gen.ts");
  const functions = existsSync(sdk) ? sdkFunctions(readFileSync(sdk, "utf8")) : [];
  writeFileSync(join(out, "tsconfig.json"), `${JSON.stringify(STRICT_CONFIG, null, 2)}\n`);
  const tsc = resolve(import.meta.dirname, "../../node_modules/typescript/bin/tsc");
  const compiled = spawnSync(process.execPath, [tsc, "-p", join(out, "tsconfig.json")], {
    encoding: "utf8",
  });
  if (compiled.status !== 0) {
    return {
      ok: false,
      out,
      functions,
      problem: `the client does not compile under strict:\n${firstLines(`${compiled.stdout}${compiled.stderr}`)}`,
    };
  }
  return { ok: true, out, functions };
}

function option(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  const value = at >= 0 ? argv[at + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

async function main(argv: readonly string[]): Promise<number> {
  const core = argv.includes("--core");
  const document = core ? CORE_DOCUMENT : PROJECT_DOCUMENT;
  const command = core ? "gen:client:check" : "project:client";
  if (!existsSync(document)) {
    console.error(
      `${command}: no ${document}.` +
        (core
          ? ""
          : " Write it with `npm run project:openapi` (the core's own is checked by gen:client:check)."),
    );
    return 2;
  }
  const given = option(argv, "--out");
  const out = given ? resolve(given) : mkdtempSync(join(tmpdir(), "api-client-"));
  const refused = given ? outProblem(out) : null;
  if (refused) {
    console.error(`${command}: ${refused}`);
    return 2;
  }
  const started = Date.now();
  const result = await generateClient(document, out);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (!given) rmSync(out, { recursive: true, force: true });
  if (!result.ok) {
    console.error(`${command}: ${result.problem}`);
    return 1;
  }
  console.log(
    `${command}: ${result.functions.length} SDK functions from ${document}, compiled under ` +
      `strict, in ${seconds}s${given ? `, in ${relative(process.cwd(), out) || "."}` : ""}.`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
}
