import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Lockfile } from "../licences/lib.js";
import {
  allComponents,
  atVersion,
  bomFindings,
  SBOM_FILE,
  SPEC_VERSION,
  withoutDevelopment,
  type Bom,
} from "./bom.js";

/**
 * `npm run sbom` — the CycloneDX SBOM of the shipped dependency tree (#1224).
 *
 *   npm run sbom                      # sbom.cdx.json, at the package's version
 *   npm run sbom -- --version 1.2.0   # what the release job writes
 *
 * Installs the pinned generator into `scripts/sbom/tool/` the first time (the
 * one step that needs the registry), runs it over the lockfile, takes out the
 * development half, sets the release's version and holds the result to the
 * lockfile (`bom.ts`). The output is reproducible: no timestamp and no serial
 * number, sorted lists, so the release's asset and a local run at the same
 * commit and version are the same bytes.
 */

const ROOT = join(import.meta.dirname, "../..");
const TOOL = join(ROOT, "scripts/sbom/tool");

/** The generator, as `scripts/sbom/tool/package.json` pins it, beside the JSON validator it needs. */
export const GENERATOR = { name: "@cyclonedx/cyclonedx-npm", version: "7.0.1" } as const;

const installedVersion = (): string | null => {
  const manifest = join(TOOL, "node_modules", GENERATOR.name, "package.json");
  if (!existsSync(manifest)) return null;
  return (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
};

/** The generator's arguments: the tree without `dev`, from the lockfile, validated by the tool. */
export function generatorArgs(output: string): string[] {
  return [
    "--omit",
    "dev",
    "--package-lock-only",
    "--output-reproducible",
    "--validate",
    "--spec-version",
    SPEC_VERSION,
    "--output-format",
    "JSON",
    "--output-file",
    output,
    // Level 2, the one at which the tool says it validated (`INFO  | BOM result appears valid`).
    "-vv",
  ];
}

function fail(message: string): never {
  console.error(`sbom: ${message}`);
  process.exit(1);
}

function main(argv: readonly string[]): void {
  const at = (flag: string) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const out = at("--out") ?? SBOM_FILE;

  if (installedVersion() !== GENERATOR.version) {
    // `--ignore-scripts`: nothing in the tool's tree needs one. The JSON validator
    // is plain JavaScript, and the manifest leaves out the XML one, a native module.
    const install = spawnSync(
      "npm",
      ["ci", "--prefix", TOOL, "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: ROOT, stdio: "inherit" },
    );
    if (install.status !== 0) fail(`could not install ${GENERATOR.name} into ${TOOL}`);
  }

  const scratch = mkdtempSync(join(tmpdir(), "sbom-"));
  try {
    const raw = join(scratch, "raw.cdx.json");
    const run = spawnSync(
      process.execPath,
      [
        join(TOOL, "node_modules", GENERATOR.name, "bin/cyclonedx-npm-cli.js"),
        ...generatorArgs(raw),
      ],
      { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    if (run.status !== 0) fail(`${GENERATOR.name} failed:\n${run.stderr}`);
    // 6.x skipped its validation, with a warning and a zero exit, when its
    // validator was not installed; 7.x fails above. A document nobody validated is
    // not passed on, whichever the tool does.
    if (!run.stderr.includes("BOM result appears valid")) {
      fail(`${GENERATOR.name} did not validate the document:\n${run.stderr}`);
    }

    const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")) as Lockfile;
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
    const bom = atVersion(
      withoutDevelopment(JSON.parse(readFileSync(raw, "utf8")) as Bom),
      at("--version") ?? pkg.version,
    );
    const findings = bomFindings(bom, lock);
    if (findings.length > 0) {
      fail(`the document is not the shipped tree:\n  ${findings.join("\n  ")}`);
    }
    writeFileSync(join(ROOT, out), `${JSON.stringify(bom, null, 2)}\n`);
    console.log(
      `sbom: ${out} — CycloneDX ${SPEC_VERSION} of ${bom.metadata?.component?.name}@` +
        `${bom.metadata?.component?.version}: ${allComponents(bom).length} components, every ` +
        "shipped package of the lockfile and nothing else, validated by the generator.",
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
