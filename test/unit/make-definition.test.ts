import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The definition scaffolds (M57 T57.11, #374).
 *
 * ## What is actually being asserted, and why it needs a real process
 *
 * A scaffold that drifts from the real definitions is worse than none: it
 * teaches the next author a shape the guards no longer accept, and they find out
 * at boot. So this does not inspect the template as a string. It RUNS the
 * command, IMPORTS what it wrote, and lets `defineExporter` / `defineImporter`
 * decide — the same code that decides at process start.
 *
 * Then it runs prettier, eslint and `tsc` over the output, because "it compiles"
 * and "it survives the gate" are different claims and only the second one keeps
 * a scaffold usable.
 *
 * ## Everything is written under `test/tmp/`, which is git-ignored
 *
 * Not into the conventional `definitions` directories under `src`. Vitest runs files in parallel workers
 * and several guards in this suite scan the whole source tree — a probe
 * definition appearing under `src/` mid-run would be read by whichever scanner
 * happened to be looking, which is a flake nobody could reproduce.
 */

// The exporters are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const REPO_ROOT = join(import.meta.dirname, "../..");
const OUT = join(REPO_ROOT, "test/tmp/scaffold");

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Run the real command, and return what an operator would see. */
function make(kind: "exporter" | "importer", args: string[]): RunResult {
  try {
    const stdout = execFileSync(
      "npx",
      ["tsx", "scripts/make-definition.ts", kind, ...args, "--out", OUT],
      { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: failure.status ?? 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

/**
 * Run one of the gate's own tools, and put its output in the failure.
 *
 * `execFileSync` with piped stdio throws an error whose message is only the
 * command line, so a broken template failed here saying "tsc exited non-zero"
 * and nothing about what it objected to. The whole value of this case is the
 * next author reading the reason.
 */
function run(tool: string, args: string[]): void {
  try {
    execFileSync("npx", [tool, ...args], { cwd: REPO_ROOT, encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    throw new Error(
      `the generated definition does not pass \`${tool}\`:\n${failure.stdout ?? ""}${failure.stderr ?? ""}`,
      { cause: error },
    );
  }
}

const EXPORTER = join(OUT, "widgets.export.ts");
const IMPORTER = join(OUT, "gadgets.import.ts");

beforeAll(() => {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
});
afterAll(() => rmSync(OUT, { recursive: true, force: true }));

describe("AC1 / AC2 — what it writes passes the boot guards, as generated", () => {
  it("writes an exporter that `defineExporter` accepts", async () => {
    const run = make("exporter", [
      "shop.widgets",
      "--model",
      "Redirect",
      "--permission",
      "links.export",
      "--list-permission",
      "links.list",
    ]);
    expect(run.stderr, run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(existsSync(EXPORTER)).toBe(true);

    // The guards run at MODULE LOAD, so importing it is the assertion. A throw
    // here is `defineExporter` refusing the template, which is the failure this
    // test exists to catch before an author meets it at process start.
    const module = (await import(EXPORTER)) as { widgetsExport: Record<string, unknown> };
    expect(module.widgetsExport).toMatchObject({ key: "shop.widgets", permission: "links.export" });
    expect((module.widgetsExport.columns as unknown[]).length).toBeGreaterThan(0);
    // 15.2 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("writes an importer that names its exporter and marks every computed column read-only", async () => {
    const run = make("importer", [
      "shop.gadgets",
      "--exporter",
      "seo.redirects",
      "--permission",
      "links.edit",
    ]);
    expect(run.stderr, run.stderr).toBe("");
    expect(run.status).toBe(0);

    const module = (await import(IMPORTER)) as {
      gadgetsImport: { exporterKey: string; readOnly: string[]; match: { columns: string[] } };
    };
    const importer = module.gadgetsImport;

    expect(importer.exporterKey).toBe("seo.redirects");
    // A match rule with no columns is one of the three things `define.ts`
    // refuses, and the one a copy-paste most often loses.
    expect(importer.match.columns.length).toBeGreaterThan(0);

    // AC2's real content: the computed columns are worked out FROM the paired
    // exporter rather than left to the author. `seo.redirects` has two, and
    // `defineImporter` refuses a definition that leaves either writable.
    const { getExporter } = await import("../../src/services/export/registry.js");
    const computed = getExporter("seo.redirects")!
      .columns.filter((column) => column.computed)
      .map((column) => column.key);
    expect(
      computed.length,
      "the fixture exporter has no computed columns to prove this with",
    ).toBeGreaterThan(0);
    for (const key of computed) expect(importer.readOnly).toContain(key);
    // 10.1 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);
});

describe("what it refuses", () => {
  it("AC3 — refuses rather than overwriting a file that is already there", () => {
    // The exporter above wrote this path. The second run is the one that
    // happens by accident.
    expect(existsSync(EXPORTER)).toBe(true);
    const again = make("exporter", [
      "shop.widgets",
      "--model",
      "Redirect",
      "--permission",
      "links.export",
      "--list-permission",
      "links.list",
    ]);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("refusing to overwrite");
    // ...and it really did not touch it.
    expect(readFileSync(EXPORTER, "utf8")).toContain('key: "shop.widgets"');
    // 9.3 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("AC4 — refuses a key that is not dotted snake_case, naming the pattern", () => {
    const run = make("exporter", ["ShopWidgets", "--model", "Redirect"]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("dotted snake_case");
    expect(run.stderr, "the refusal does not say what a valid key looks like").toContain("[a-z]");
  });

  it("refuses a permission the catalogue does not declare, naming the file to edit", () => {
    const run = make("exporter", [
      "shop.things",
      "--model",
      "Redirect",
      "--permission",
      "shop_things.export",
    ]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("services/authz/catalog.ts");
    expect(existsSync(join(OUT, "things.export.ts"))).toBe(false);
  });

  it("refuses a model that `scoped-tables.ts` does not classify", () => {
    const run = make("exporter", ["shop.mystery", "--model", "NotAModel"]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("scoped-tables.ts");
  });
});

describe("AC5 — it does not edit the registry, it prints the line", () => {
  it("leaves the registry and every manifest byte-identical and tells the author what to add", () => {
    const registry = join(REPO_ROOT, "src/services/export/registry.ts");
    const manifest = join(REPO_ROOT, "src/modules/content/back-office.ts");
    const before = readFileSync(registry, "utf8");
    const manifestBefore = readFileSync(manifest, "utf8");

    const run = make("exporter", [
      "shop.printed",
      "--model",
      "Redirect",
      "--permission",
      "links.export",
      "--list-permission",
      "links.list",
    ]);

    expect(run.status).toBe(0);
    expect(readFileSync(registry, "utf8")).toBe(before);
    expect(readFileSync(manifest, "utf8")).toBe(manifestBefore);
    // A manifest edited by a script is where two parallel lanes conflict in a
    // file neither of them read. The definition is the owning module's to
    // contribute (M76 D76.4): the kernel's registry lists none.
    expect(run.stdout).toContain("src/modules/<module>/back-office.ts");
    expect(run.stdout).toContain(
      'import { printedExport } from "../../../test/tmp/scaffold/printed.export.js";',
    );
    expect(run.stdout).toContain("printedExport,   // inside `exporters`");
  });
});

describe("AC6 — the generated file survives the gate unchanged", () => {
  it("passes format:check, lint and typecheck as written", () => {
    // This case reads what the cases above wrote. Asserted rather than assumed:
    // run alone — under `-t`, or after a `.only` upstream — there would be
    // nothing to check, and three tools reporting no problems about no files is
    // the shape of a green that means "never looked".
    const files = [EXPORTER, IMPORTER, join(OUT, "printed.export.ts")];
    for (const file of files) {
      expect(existsSync(file), `${file} was never generated — this case checked nothing`).toBe(
        true,
      );
    }

    // Prettier and eslint are run through their own CLIs on the real files, so
    // the answer is the one `npm run format:check` and `npm run lint` would
    // give — not a re-implementation of their rules.
    run("prettier", ["--check", ...files]);
    run("eslint", files);

    // `tsc` needs a project. This one extends the repo's own, so the strictness
    // is the repo's — `noUncheckedIndexedAccess`, `verbatimModuleSyntax` and
    // the rest — and only the root file list is narrowed to the probes.
    const probe = join(OUT, "tsconfig.probe.json");
    writeFileSync(
      probe,
      JSON.stringify({
        extends: "../../../tsconfig.json",
        compilerOptions: { noEmit: true },
        include: files.map((file) => `./${file.slice(OUT.length + 1)}`),
      }),
      "utf8",
    );
    run("tsc", ["-p", probe]);
  }, 120_000);
});
