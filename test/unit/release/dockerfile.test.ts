import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The `Dockerfile`, read as instructions (M74 T74.4).
 *
 * AC9: the version, the commit and the build date come in as build args below
 * the last expensive layer, so a rebuild that changes only them reuses every
 * layer above. Measured on 2026-09-29: a second build with a different
 * `QUARKINO_COMMIT` showed all eight steps `CACHED`.
 *
 * And the install: `npm ci` runs the root package's lifecycle scripts, so a
 * file they run must be in the image before it. `prepare` running
 * `scripts/hooks/install.mjs` (M69) with only the package files copied is
 * what broke the image build, and no merge-request pipeline builds the image.
 */

const REPO = join(import.meta.dirname, "../../..");
const lines = readFileSync(join(REPO, "Dockerfile"), "utf8")
  .replace(/\\\n/g, " ")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#"));
const at = (predicate: (line: string) => boolean) => lines.findIndex(predicate);
const lastIndex = (predicate: (line: string) => boolean) =>
  lines.reduce((found, line, index) => (predicate(line) ? index : found), -1);

describe("the runtime stage (#1447)", () => {
  const manifest = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    scripts: Record<string, string>;
    bin: Record<string, string>;
  };
  const stages = lines.filter((line) => /^FROM /.test(line));
  const runtime = lines.slice(lastIndex((line) => /^FROM /.test(line)));

  it("is a second stage: the build's toolchain and source are not in it", () => {
    expect(stages).toEqual([
      "FROM node:26-trixie-slim AS build",
      "FROM node:26-trixie-slim AS app",
    ]);
    expect(runtime.filter((line) => /^RUN npm ci\b/.test(line))).toEqual([]);
    expect(runtime).not.toContain("COPY . .");
    expect(runtime.join("\n")).not.toMatch(/python3|make|g\+\+|\bcurl\b|xz-utils|unzip/);
  });

  it("takes from the build the compiled code, a production-only node_modules, and what the CLI reads", () => {
    expect(lines).toContain("RUN npm prune --omit=dev --ignore-scripts");
    const prune = at((line) => line.startsWith("RUN npm prune"));
    const app = at((line) => line === "FROM node:26-trixie-slim AS app");
    expect(prune).toBeGreaterThan(
      at((line) => line === "RUN npm run build" || line.endsWith("&& npm run build")),
    );
    expect(prune).toBeLessThan(app);
    const copied = runtime.filter((line) => line.startsWith("COPY --from=build ")).join("\n");
    for (const path of [
      "node_modules",
      "dist",
      "prisma",
      "vendor",
      "docker",
      "release-policy.json",
    ]) {
      expect(copied, path).toContain(`/app/${path}`);
    }
  });

  it("has what an instance runs in dependencies: the Prisma CLI for the migrations, tsx for the operator scripts", () => {
    // `src/cli/migrate.ts` runs `npx --no prisma migrate deploy`; the image has no other way to get it.
    expect(Object.keys(manifest.dependencies)).toContain("prisma");
    expect(Object.keys(manifest.devDependencies)).not.toContain("prisma");
    expect(readFileSync(join(REPO, "src/cli/migrate.ts"), "utf8")).toContain(
      'spawnSync("npx", ["--no", "prisma", "migrate", "deploy"',
    );
    // `docs/production-checklist.md` tells an operator to run these in the container;
    // they import the source, so tsx, the source and the scripts are in it.
    const checklist = readFileSync(join(REPO, "docs/production-checklist.md"), "utf8");
    for (const script of ["fiscal:audit", "privacy:discharge-erasures"]) {
      expect(checklist, script).toContain(`npm run ${script}`);
      expect(manifest.scripts[script], script).toMatch(/^tsx scripts\//);
    }
    expect(Object.keys(manifest.dependencies)).toContain("tsx");
    const copied = runtime.filter((line) => line.startsWith("COPY --from=build ")).join("\n");
    for (const path of ["src", "scripts", "tsconfig.json"])
      expect(copied, path).toContain(`/app/${path}`);
  });

  it("starts the API and the worker compiled, not through tsx", () => {
    expect(manifest.bin.quarkino).toBe("dist/cli.js");
    expect(lines.filter((line) => /^(CMD|ENTRYPOINT)/.test(line)).join("\n")).not.toContain("tsx");
  });
});

describe("the version build args (AC9)", () => {
  const ARGS = ["QUARKINO_VERSION", "QUARKINO_COMMIT", "QUARKINO_BUILD_DATE"];

  it("declares each, with a development default for a build that passes none", () => {
    expect(lines.filter((line) => line.startsWith("ARG "))).toEqual([
      "ARG QUARKINO_VERSION=0.0.0-development",
      "ARG QUARKINO_COMMIT=unknown",
      "ARG QUARKINO_BUILD_DATE=unknown",
    ]);
  });

  it("bakes each into the environment and the OCI labels", () => {
    const env = lines.find((line) => line.startsWith("ENV QUARKINO_VERSION"))!;
    const label = lines.find((line) => line.startsWith("LABEL "))!;
    for (const name of ARGS) expect(env).toContain(`${name}=$${name}`);
    expect(label).toContain("org.opencontainers.image.version=$QUARKINO_VERSION");
    expect(label).toContain("org.opencontainers.image.revision=$QUARKINO_COMMIT");
    expect(label).toContain("org.opencontainers.image.created=$QUARKINO_BUILD_DATE");
  });

  it("puts all of it below the last RUN, so changing it rebuilds no layer", () => {
    const lastRun = lastIndex((line) => line.startsWith("RUN "));
    const first = at(
      (line) => /^(ARG|ENV|LABEL) /.test(line) && /QUARKINO_(VERSION|COMMIT|BUILD_DATE)/.test(line),
    );
    expect(first).toBeGreaterThan(lastRun);
  });
});

describe("the renderer's toolchain (#1299)", () => {
  const source = at((line) => /^COPY \. \.$/.test(line));
  const download = at((line) => /^RUN node scripts\/vendor\/renderer\.mjs$/.test(line));

  it("is downloaded above the source, so a source change reuses the layer", () => {
    expect(download).toBeGreaterThan(0);
    expect(download).toBeLessThan(source);
    expect(lines.slice(0, download)).toContain(
      "COPY scripts/vendor/renderer.mjs scripts/vendor/renderer.mjs",
    );
  });

  it("can be: the script reads no file of the repository but itself", () => {
    const script = readFileSync(join(REPO, "scripts/vendor/renderer.mjs"), "utf8");
    // Its only imports are Node's, and every path it builds is under vendor/.
    const imports = [...script.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1]!);
    expect(imports.length).toBeGreaterThan(0);
    for (const specifier of imports) expect(specifier, specifier).toMatch(/^node:/);
    const joined = [...script.matchAll(/join\((ROOT|VENDOR|BIN_DIR|FONT_DIR)\b/g)].map(
      (match) => match[1]!,
    );
    expect(joined.filter((base) => base === "ROOT")).toHaveLength(1);
    expect(script).toContain('const VENDOR = join(ROOT, "vendor");');
    // And the source copy cannot overwrite what it downloaded.
    expect(readFileSync(join(REPO, ".dockerignore"), "utf8").split("\n")).toContain("vendor");
  });
});

describe("the install layer", () => {
  const manifest = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const LIFECYCLE = ["preinstall", "install", "postinstall", "prepare"];
  const install = at((line) => /^RUN npm ci\b/.test(line));
  const copied = lines
    .slice(0, install)
    .filter((line) => line.startsWith("COPY "))
    .flatMap((line) => line.split(/\s+/).slice(1, -1));

  it("installs with npm ci, once", () => {
    expect(install).toBeGreaterThan(0);
    expect(lines.filter((line) => /^RUN npm ci\b/.test(line))).toHaveLength(1);
  });

  it("has every file a root lifecycle script runs copied in before npm ci", () => {
    const needed = LIFECYCLE.flatMap((name) =>
      [...(manifest.scripts[name] ?? "").matchAll(/\bnode\s+(\S+\.m?[jt]s)\b/g)].map(
        (match) => match[1]!,
      ),
    );
    expect(needed).toContain("scripts/hooks/install.mjs");
    for (const file of needed) expect(copied, file).toContain(file);
  });

  it("names every root lifecycle script this test can read", () => {
    for (const name of LIFECYCLE) {
      const script = manifest.scripts[name];
      if (script === undefined) continue;
      expect(script, name).toMatch(/^node \S+\.m?[jt]s$/);
    }
  });
});

describe("the user it runs as (B5 of #1467)", () => {
  const entrypoint = readFileSync(join(REPO, "docker/entrypoint.sh"), "utf8");

  it("is node, through the entrypoint, for the API, the worker and the media-writing commands", () => {
    expect(lines).toContain('ENTRYPOINT ["/app/docker/entrypoint.sh"]');
    expect(lines).toContain("ENV QUARKINO_RUN_AS=node");
    expect(entrypoint).toMatch(/^ {2}exec setpriv --reuid=node --regid=node --init-groups /m);
    // A container started as another user runs the command and nothing else.
    expect(entrypoint.trimEnd().endsWith('exec "$@"')).toBe(true);
  });

  it("owns the bundle's media directory, so a fresh volume is node's", () => {
    expect(lines.join("\n")).toMatch(/RUN install -d -o node -g node \/var\/lib\/quarkino\/media/);
  });

  it("is executable in the repository, where COPY takes its mode from", () => {
    expect(statSync(join(REPO, "docker/entrypoint.sh")).mode & 0o111).toBe(0o111);
  });
});
