import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { Reporter } from "../../src/cli/reporter.js";
import { COMMAND_NAMES } from "../../src/cli/run.js";
import { cli } from "../helpers/cli.js";

/**
 * `quarkino` (M74 T74.6): the command line it reads, the exit codes, the
 * `--json` document, and what the compiled CLI may import. The commands that
 * write are exercised against a database in `test/integration/cli.test.ts`.
 */

const REPO = resolve(import.meta.dirname, "../..");
const SCHEMA = JSON.parse(readFileSync(join(REPO, "src/cli/output.schema.json"), "utf8")) as object;
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(SCHEMA);

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
function directory(): string {
  const dir = mkdtempSync(join(tmpdir(), "quarkino-cli-"));
  scratch.push(dir);
  return dir;
}

describe("the command line it reads (AC3)", () => {
  it.each([
    [[], "usage: quarkino"],
    [["nope"], 'quarkino: no command "nope"'],
    [["version", "--nope"], "quarkino version: Unknown option '--nope'"],
    [["install", "--profile", "prod"], 'quarkino install: no profile "prod": dev'],
    [["install", "stray"], "quarkino install: unexpected stray"],
    [
      ["install", "--input", "title=x"],
      "with no recipe named, write --input <recipe>.<name>=<value>",
    ],
    [
      ["install", "--recipe", "shop", "--recipe", "showcase", "--input", "title=x"],
      "with more than one recipe named",
    ],
    [["install", "--recipe", "shop", "--input", "blog.title=x"], 'no recipe "blog" is named'],
    [["recipe"], "usage: quarkino recipe list"],
    [["recipe", "plan"], "usage: quarkino recipe list"],
    [["recipe", "list", "extra"], "usage: quarkino recipe list"],
    [["recipe", "apply", "shop", "--input", "noequals"], "--input noequals: expected name=value"],
    [["data:sync", "--only"], "quarkino data:sync: Option '--only <value>' argument missing"],
    [["secrets:bootstrap", "--rotate", "DATABASE_URL"], "--rotate takes one of"],
    [["doctor", "now"], "quarkino doctor: unexpected now"],
    [["events"], "`events` takes `dead` or `retry`"],
    [["events", "replay"], "`events` takes `dead` or `retry`"],
    [["events", "dead", "some-id"], "`events dead` takes --handler only"],
    [["events", "retry"], "`events retry` takes delivery ids, or --all"],
    [["events", "retry", "--all", "some-id"], "`events retry` takes delivery ids, or --all"],
    [["events", "retry", "some-id", "--handler", "a.b"], "--handler narrows --all"],
  ])(
    "%j exits 3, says why, and prints the usage",
    async (argv, why) => {
      // `secrets:bootstrap` reads the file it would write: never the checkout's.
      const env =
        argv[0] === "secrets:bootstrap" ? { BOOTSTRAP_ENV_FILE: join(directory(), ".env") } : {};
      const run = await cli(argv, { env });
      expect(run.code, run.lines.join("\n")).toBe(3);
      expect(run.stdout).toEqual([]);
      expect(run.stderr.join("\n")).toContain(why);
      expect(run.stderr).toContain("usage: quarkino <command> [--json]");
      // The first `install` case loads the command's whole graph cold: 13.9 s alone
      // with two lanes running (load average 19), the same at 9f0d2889 and 3fa9d741,
      // so it is the load and not a regression; the others take a millisecond.
    },
    60_000,
  );

  it.each([[["help"]], [["--help"]], [["install", "--help"]], [["recipe", "--help"]]])(
    "%j prints the usage and exits 0",
    async (argv) => {
      const run = await cli(argv, { env: {} });
      expect(run.code).toBe(0);
      expect(run.stderr).toContain("exit: 0 done · 1 failed · 2 refused by preflight · 3 usage");
      for (const name of COMMAND_NAMES) expect(run.stderr.join("\n")).toContain(`  ${name}`);
    },
  );

  it("reads --json anywhere on the line", async () => {
    for (const argv of [
      ["--json", "version"],
      ["version", "--json"],
    ]) {
      const run = await cli(argv, { env: {} });
      expect(run.code).toBe(0);
      expect(run.json()).toMatchObject({ command: "version", ok: true, exitCode: 0 });
    }
  });

  it("says what version it is, with the build's variables", async () => {
    const env = {
      QUARKINO_VERSION: "3.1.4",
      QUARKINO_COMMIT: "c0ffee0ddba11fee1dead0123abcde45d34db33f",
      QUARKINO_BUILD_DATE: "2026-09-29T08:00:00Z",
    };
    const run = await cli(["version"], { env });
    expect(run.stdout).toEqual([
      `quarkino 3.1.4 (${env.QUARKINO_COMMIT}), built 2026-09-29T08:00:00Z, Node ${process.version}`,
    ]);
    expect((await cli(["version", "--json"], { env })).json().result).toEqual({
      version: "3.1.4",
      commit: env.QUARKINO_COMMIT,
      buildDate: "2026-09-29T08:00:00Z",
      node: process.version,
    });
  });
});

describe("--json (AC5)", () => {
  const envFile = () => join(directory(), ".env");
  const cases: [string, string[], Record<string, string>][] = [
    ["version", ["version"], {}],
    ["help", ["help"], {}],
    ["no command", [], {}],
    ["an unknown command", ["nope"], {}],
    ["a bad flag", ["version", "--nope"], {}],
    ["a usage error inside a command", ["install", "--profile", "prod"], {}],
    ["recipe list", ["recipe", "list"], {}],
    ["recipe plan of no recipe", ["recipe", "plan", "no-such-recipe"], {}],
    ["secrets:bootstrap", ["secrets:bootstrap"], { BOOTSTRAP_ENV_FILE: "" }],
    [
      "a refused rotation",
      ["secrets:bootstrap", "--rotate", "OTP_PEPPER"],
      { BOOTSTRAP_ENV_FILE: "" },
    ],
  ];

  it.each(cases)("%s: stdout is one document the schema accepts", async (_name, argv, given) => {
    const env = { ...given };
    if ("BOOTSTRAP_ENV_FILE" in env) env.BOOTSTRAP_ENV_FILE = envFile();
    const run = await cli([...argv, "--json"], { env });
    expect(run.stdout, run.stderr.join("\n")).toHaveLength(1);
    const document = run.json();
    expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
    expect(document.exitCode).toBe(run.code);
    expect(document.ok).toBe(run.code === 0);
    // The text went to stderr, and every error the document names is there too.
    for (const error of (document.errors as string[] | undefined) ?? []) {
      expect(run.stderr.join("\n")).toContain(error);
    }
  });

  it("lists the recipes the modules ship", async () => {
    const run = await cli(["recipe", "list", "--json"], { env: {} });
    const { recipes } = run.json().result as { recipes: { id: string; demo: boolean }[] };
    expect(recipes.map((recipe) => [recipe.id, recipe.demo])).toEqual(
      expect.arrayContaining([
        ["corporate-site", false],
        ["shop", false],
        ["showcase", true],
        ["demo-users", true],
      ]),
    );
    expect(run.stderr.join("\n")).toContain("corporate-site");
  });

  it("the schema refuses what the reporter never writes", () => {
    for (const wrong of [
      { command: "version", ok: true },
      { command: "version", ok: true, exitCode: 4 },
      { command: "version", ok: true, exitCode: 0, stray: 1 },
      { command: "install", ok: true, exitCode: 0, credentials: [{ email: "a@b.test" }] },
    ]) {
      expect(validate(wrong), JSON.stringify(wrong)).toBe(false);
    }
  });
});

describe("🔒 where a generated password goes (AC1, AC6)", () => {
  const credential = { account: "owner", email: "owner@cli.test", password: "p4ss-shown-once" };
  const capture = () => {
    const out = { stdout: "", stderr: "" };
    return {
      out,
      streams: {
        stdout: (text: string) => void (out.stdout += text),
        stderr: (text: string) => void (out.stderr += text),
      },
    };
  };

  it("is shown once, framed, on stderr", () => {
    const { out, streams } = capture();
    const reporter = new Reporter(streams, false);
    reporter.say("✓ owner: owner@cli.test (super_admin), with a generated password");
    reporter.secret(credential);
    reporter.finish("install", 0, { alreadyInstalled: false });
    expect(out.stdout).not.toContain(credential.password);
    expect(out.stderr.split(credential.password)).toHaveLength(2);
    expect(out.stderr).toContain(`password: ${credential.password}\n`);
    expect(out.stderr).toContain("Save it now: it cannot be shown again.");
  });

  it("under --json, is in the document's credentials and nowhere else", () => {
    const { out, streams } = capture();
    const reporter = new Reporter(streams, true);
    reporter.say("✓ owner: owner@cli.test (super_admin), with a generated password");
    reporter.secret(credential);
    reporter.finish("install", 0, { alreadyInstalled: false });
    expect(out.stderr).not.toContain(credential.password);
    const document = JSON.parse(out.stdout) as Record<string, unknown>;
    expect(validate(document)).toBe(true);
    expect(document.credentials).toEqual([credential]);
    expect(out.stdout.split(credential.password)).toHaveLength(2);
  });
});

describe("an operator's recipe file that is not one (AC4)", () => {
  const invalid = {
    schemaVersion: 1,
    id: "custom",
    version: "1.0.0",
    title: "Custom",
    steps: [{ kind: "setting", key: "site-title", value: "x" }],
  };

  it.each([
    ["recipe apply", ["recipe", "apply", "./custom.recipe.json"]],
    ["recipe plan", ["recipe", "plan", "./custom.recipe.json"]],
    ["install --recipe", ["install", "--recipe", "./custom.recipe.json"]],
  ])("%s exits 1, naming the file and the path inside it", async (_name, argv) => {
    const dir = directory();
    writeFileSync(join(dir, "custom.recipe.json"), JSON.stringify(invalid));
    const run = await cli(argv, { env: {}, cwd: dir });
    expect(run.code, run.lines.join("\n")).toBe(1);
    expect(run.stderr[0]).toBe(`✖ ${join(dir, "custom.recipe.json")} is not a valid recipe:`);
    expect(run.stderr.join("\n")).toMatch(/ {2}✖ step "site-title" \/steps\/0\S* /);
  });

  it("exits 1 for a file that is not there, naming it", async () => {
    const dir = directory();
    const run = await cli(["recipe", "apply", "./missing.recipe.json"], { env: {}, cwd: dir });
    expect(run.code).toBe(1);
    expect(run.stderr.join("\n")).toContain(join(dir, "missing.recipe.json"));
  });
});

/**
 * AC7: `node dist/cli.js` runs in an image without the test toolchain. Every
 * module `src/cli.ts` can load, statically or on demand, is walked: a bare
 * import must be Node's or a runtime dependency, and nothing may come from
 * `test/`. A type-only import is erased by the compiler and does not count;
 * under `verbatimModuleSyntax`, `import { type A }` is kept, and does.
 */
describe("what the compiled CLI loads (AC7)", () => {
  const { dependencies } = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
  };
  const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
  const packageOf = (specifier: string) =>
    specifier.startsWith("@")
      ? specifier.split("/").slice(0, 2).join("/")
      : specifier.split("/")[0]!;

  function runtimeImports(file: string): string[] {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isImportDeclaration(node) &&
        !node.importClause?.isTypeOnly &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        found.push(node.moduleSpecifier.text);
      } else if (
        ts.isExportDeclaration(node) &&
        !node.isTypeOnly &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        found.push(node.moduleSpecifier.text);
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        found.push(node.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  }

  function resolveLocal(from: string, specifier: string): string {
    const target = resolve(dirname(from), specifier);
    if (target.endsWith(".json")) return target;
    return target.replace(/\.js$/, ".ts");
  }

  it("imports only Node, runtime dependencies and its own source", () => {
    const seen = new Set<string>();
    const queue = [join(REPO, "src/cli.ts")];
    const bare = new Map<string, string>();
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      if (file.endsWith(".json")) continue;
      for (const specifier of runtimeImports(file)) {
        if (specifier.startsWith(".")) queue.push(resolveLocal(file, specifier));
        else if (!bare.has(specifier)) bare.set(specifier, relative(REPO, file));
      }
    }
    const files = [...seen].map((file) => relative(REPO, file));
    // It reached the commands it loads on demand, not only the entry.
    expect(files).toEqual(
      expect.arrayContaining([
        "src/cli/install.ts",
        "src/cli/sync.ts",
        "src/cli/recipe.ts",
        "src/cli/version.ts",
        "src/cli/secrets.ts",
        "src/data/install.ts",
      ]),
    );
    expect(files.filter((file) => !file.startsWith("src/"))).toEqual([]);
    const outside = [...bare].filter(
      ([specifier]) => !builtins.has(specifier) && !(packageOf(specifier) in dependencies),
    );
    expect(outside.map(([specifier, file]) => `${specifier} (from ${file})`)).toEqual([]);
    // It parses every file the CLI reaches with the compiler: 2.2 s alone,
    // 16.3 s in the full gate on a machine at a load average of 58, which the
    // default 15 s cannot hold. A walk, not a hang, so it gets its own budget.
  }, 60_000);
});
