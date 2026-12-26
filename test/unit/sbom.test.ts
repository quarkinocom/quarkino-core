import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { licenceFindings, strengthOf, type Lockfile } from "../../scripts/licences/lib.js";
import {
  allComponents,
  atVersion,
  bomFindings,
  componentKey,
  DEVELOPMENT,
  SBOM_FILE,
  shippedPackages,
  SPEC_VERSION,
  withoutDevelopment,
  type Bom,
  type BomComponent,
} from "../../scripts/sbom/bom.js";
import { GENERATOR, generatorArgs } from "../../scripts/sbom/generate.js";
// @ts-expect-error -- a semantic-release plugin in plain JavaScript, with no declarations.
import { prepare } from "../../scripts/release/sbom.mjs";

/**
 * The SBOM a release attaches (#1224), held to the lockfile.
 *
 * What runs here is everything but the generator: it is installed from the
 * registry on first use, and the suite needs no network. The generator runs in
 * the `sbom` CI job on a merge request that changes the dependencies, and in
 * the release job, where `npm run sbom` refuses a document {@link bomFindings}
 * finds anything wrong with. These tests hold that refusal to what it says.
 */

const ROOT = join(import.meta.dirname, "../..");
const LOCK = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")) as Lockfile;
const ROOT_PACKAGE = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

/** A lockfile shipping `a` (and `b` under it), with `t` a dev tool that also reaches `b`. */
const LOCKFILE: Lockfile = {
  lockfileVersion: 3,
  packages: {
    "": { dependencies: { a: "^1.0.0" }, devDependencies: { t: "^2.0.0" } },
    "node_modules/a": { version: "1.0.0", dependencies: { b: "^1.0.0" } },
    "node_modules/b": { version: "1.1.0" },
    "node_modules/t": { version: "2.0.0", dev: true, dependencies: { b: "^1.0.0", u: "^1.0.0" } },
    "node_modules/u": { version: "1.0.0", dev: true },
  },
} as Lockfile;

const ROOT_REF = "app@0.0.0-development";
const component = (name: string, version: string, extra: Partial<BomComponent> = {}) => ({
  type: "library",
  name,
  version,
  "bom-ref": `${ROOT_REF}|${name}@${version}`,
  purl: `pkg:npm/${name}@${version}`,
  ...extra,
});
const development = [{ name: DEVELOPMENT, value: "true" }];

/** What the generator writes for {@link LOCKFILE}: the dev tool `t` marked, `u` nested in it. */
function raw(): Bom {
  return {
    bomFormat: "CycloneDX",
    specVersion: SPEC_VERSION,
    metadata: {
      component: {
        type: "application",
        name: "app",
        version: "0.0.0-development",
        "bom-ref": ROOT_REF,
        purl: "pkg:npm/app@0.0.0-development",
      },
    },
    components: [
      component("a", "1.0.0"),
      component("b", "1.1.0"),
      component("t", "2.0.0", {
        properties: development,
        components: [component("u", "1.0.0", { properties: development })],
      }),
    ],
    dependencies: [
      { ref: ROOT_REF, dependsOn: [`${ROOT_REF}|a@1.0.0`, `${ROOT_REF}|t@2.0.0`] },
      { ref: `${ROOT_REF}|a@1.0.0`, dependsOn: [`${ROOT_REF}|b@1.1.0`] },
      { ref: `${ROOT_REF}|b@1.1.0` },
      { ref: `${ROOT_REF}|t@2.0.0`, dependsOn: [`${ROOT_REF}|b@1.1.0`, `${ROOT_REF}|u@1.0.0`] },
      { ref: `${ROOT_REF}|u@1.0.0` },
    ],
  };
}

describe("the document a release attaches is the shipped tree's (#1224)", () => {
  it("takes out what the generator marks development, what it nests, and every edge to it", () => {
    const bom = withoutDevelopment(raw());
    expect(allComponents(bom).map(componentKey)).toEqual(["a@1.0.0", "b@1.1.0"]);
    expect(bom.dependencies).toEqual([
      { ref: ROOT_REF, dependsOn: [`${ROOT_REF}|a@1.0.0`] },
      { ref: `${ROOT_REF}|a@1.0.0`, dependsOn: [`${ROOT_REF}|b@1.1.0`] },
      { ref: `${ROOT_REF}|b@1.1.0` },
    ]);
  });

  it("carries the version being released, in the root and in every reference under it", () => {
    const bom = atVersion(withoutDevelopment(raw()), "1.2.0");
    expect(bom.metadata?.component).toMatchObject({
      version: "1.2.0",
      "bom-ref": "app@1.2.0",
      purl: "pkg:npm/app@1.2.0",
    });
    expect(allComponents(bom).map((c) => c["bom-ref"])).toEqual([
      "app@1.2.0|a@1.0.0",
      "app@1.2.0|b@1.1.0",
    ]);
    expect(JSON.stringify(bom)).not.toContain("0.0.0-development");
    // A dependency's own version is not the root's, even where it is the same string.
    expect(allComponents(bom).map(componentKey)).toEqual(["a@1.0.0", "b@1.1.0"]);
  });

  it("passes the shipped tree, and names what is missing, extra, marked or unaddressed", () => {
    expect(bomFindings(withoutDevelopment(raw()), LOCKFILE)).toEqual([]);

    // The generator's own document still holds the dev tool.
    expect(bomFindings(raw(), LOCKFILE)).toEqual([
      "t@2.0.0 is listed and not shipped",
      "u@1.0.0 is listed and not shipped",
      "t@2.0.0 is marked development",
      "u@1.0.0 is marked development",
    ]);

    const missing = withoutDevelopment(raw());
    missing.components = missing.components!.filter((c) => c.name !== "b");
    expect(bomFindings(missing, LOCKFILE)).toEqual(["b@1.1.0 is shipped and not listed"]);

    const unaddressed = withoutDevelopment(raw());
    delete unaddressed.components![0]!.purl;
    expect(bomFindings(unaddressed, LOCKFILE)).toEqual(["a@1.0.0 has no package URL"]);

    expect(
      bomFindings(
        { ...withoutDevelopment(raw()), bomFormat: "SPDX", specVersion: "1.5" },
        LOCKFILE,
      ),
    ).toEqual(['bomFormat is "SPDX", not CycloneDX', 'specVersion is "1.5", not 1.6']);
  });

  it("is held to the tree licences:check judges: every production dependency, and no dev tool", () => {
    // The population `bomFindings` compares with, read from the real lockfile.
    const shipped = [...shippedPackages(LOCK)].map((key) => key.slice(0, key.lastIndexOf("@")));
    for (const name of Object.keys(ROOT_PACKAGE.dependencies))
      expect(shipped, name).toContain(name);
    // The Prisma CLI applies the migrations and tsx runs the operator scripts, in the image (#1447).
    for (const name of ["prisma", "tsx"]) {
      expect(Object.keys(ROOT_PACKAGE.devDependencies), name).not.toContain(name);
      expect(shipped, name).toContain(name);
    }
    // A dev tool nothing in `dependencies` reaches is not in it. (`@types/node`
    // and two others are dev dependencies a production package also needs.)
    for (const name of ["vitest", "eslint", "prettier", "semantic-release"]) {
      expect(Object.keys(ROOT_PACKAGE.devDependencies), name).toContain(name);
      expect(shipped, name).not.toContain(name);
    }
    expect(shippedPackages(LOCKFILE)).toEqual(new Set(["a@1.0.0", "b@1.1.0"]));
  });
});

describe("the generator (#1224)", () => {
  const tool = JSON.parse(
    readFileSync(join(ROOT, "scripts/sbom/tool/package-lock.json"), "utf8"),
  ) as Lockfile;

  it("is CycloneDX's own, pinned exactly with its whole tree in a lockfile of its own", () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, "scripts/sbom/tool/package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    // The last three are the JSON validator: from 7.0 the generator installs none
    // (its optional peers), and without one it refuses `--validate`.
    expect(manifest.dependencies).toEqual({
      [GENERATOR.name]: GENERATOR.version,
      ajv: expect.stringMatching(/^\d+\.\d+\.\d+$/) as string,
      "ajv-formats": expect.stringMatching(/^\d+\.\d+\.\d+$/) as string,
      "ajv-formats-draft2019": expect.stringMatching(/^\d+\.\d+\.\d+$/) as string,
    });
    expect(tool.packages[`node_modules/${GENERATOR.name}`]?.version).toBe(GENERATOR.version);
    // Not in the root's lockfile: the root `npm ci` installs nothing of it.
    expect(LOCK.packages[`node_modules/${GENERATOR.name}`]).toBeUndefined();
  });

  it("is permissive throughout, by the rules licences:check holds a shipped package to", () => {
    const licence = tool.packages[`node_modules/${GENERATOR.name}`]?.license;
    expect(licence).toBe("Apache-2.0");
    expect(strengthOf(licence as string)).toBe("permissive");
    const { findings, checked } = licenceFindings(tool, {}, () => null);
    expect(checked).toBeGreaterThan(25);
    expect(findings.map((finding) => finding.message)).toEqual([]);
  });

  it("is asked for the tree without dev, from the lockfile, validated, reproducible, in 1.6", () => {
    const args = generatorArgs("out.json");
    expect(args.join(" ")).toBe(
      "--omit dev --package-lock-only --output-reproducible --validate --spec-version 1.6 " +
        "--output-format JSON --output-file out.json -vv",
    );
  });

  it("writes a file git does not track", () => {
    const ignored = spawnSync("git", ["check-ignore", "-q", SBOM_FILE], { cwd: ROOT });
    expect(ignored.status).toBe(0);
  });
});

describe("the release step that writes it (scripts/release/sbom.mjs)", () => {
  const scratch: string[] = [];
  afterAll(() => {
    for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  });

  /** A package whose `sbom` script records its arguments, or fails. */
  function project(exitCode: number): string {
    const dir = mkdtempSync(join(tmpdir(), "sbom-step-"));
    scratch.push(dir);
    writeFileSync(
      join(dir, "record.mjs"),
      "import { writeFileSync } from 'node:fs';\n" +
        "writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));\n" +
        `process.exit(${exitCode});\n`,
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "p", private: true, scripts: { sbom: "node record.mjs" } }),
    );
    return dir;
  }
  const logger = { log: () => undefined };

  it("runs `npm run sbom` at the version being released", () => {
    const cwd = project(0);
    prepare({}, { nextRelease: { version: "1.2.0" }, logger, cwd, options: {} });
    expect(JSON.parse(readFileSync(join(cwd, "args.json"), "utf8"))).toEqual([
      "--version",
      "1.2.0",
    ]);
  });

  it("stops the release, before its tag, when the command fails", () => {
    const cwd = project(1);
    expect(() =>
      prepare({}, { nextRelease: { version: "1.2.0" }, logger, cwd, options: {} }),
    ).toThrow(/npm run sbom failed/);
  });

  it("writes nothing in a dry run, where semantic-release calls it too", () => {
    const cwd = project(0);
    prepare({}, { nextRelease: { version: "1.2.0" }, logger, cwd, options: { dryRun: true } });
    expect(existsSync(join(cwd, "args.json"))).toBe(false);
  });
});
