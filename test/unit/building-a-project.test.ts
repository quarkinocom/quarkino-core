import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { FIRST_PARTY_MODULES, MODULES } from "../../src/modules/index.js";
import { PROJECT_MODULES } from "../../src/projects/index.js";
import { walletFeatures } from "../../src/services/features/wallet.features.js";
import {
  filesUnder,
  linkedPaths,
  namedPaths,
  npmCommands,
  ROOT,
  unknownCommands,
} from "../helpers/doc-paths.js";

/**
 * `docs/building-a-project.md` and the reference module it is written against
 * (M80 T80.14).
 *
 * A guide rots when the code moves. This holds what a test can: every file and
 * every command the guide names exists, every step points at the reference
 * module, and the module keeps the boundary the guide tells a project to keep.
 * A changed BEHAVIOUR is caught elsewhere, because the reference module's own
 * tests run in the gate (`test/fixtures/modules/metered-lookup/`). The tags it
 * names are held with the handbook's, in `test/unit/handbook.test.ts`.
 */

const GUIDE = "docs/building-a-project.md";
const REFERENCE = "test/fixtures/modules/metered-lookup";
const guide = readFileSync(join(ROOT, GUIDE), "utf8");

describe("docs/building-a-project.md", () => {
  it("names only files that exist (AC2)", () => {
    const paths = [
      ...new Set([
        ...linkedPaths(GUIDE, guide),
        ...namedPaths(guide, /^(src|test|scripts|docs|prisma|deploy)\//),
      ]),
    ];
    expect(paths.length).toBeGreaterThan(40);
    const missing = paths.filter((path) => !existsSync(join(ROOT, path)));
    expect(missing, "the guide names files that are not there").toEqual([]);
  });

  it("names only npm commands that exist (AC2)", () => {
    const commands = npmCommands(guide);
    expect(commands.length).toBeGreaterThan(10);
    expect(unknownCommands(commands)).toEqual([]);
  });

  it("points every step that has one at a file of the reference module", () => {
    const steps = guide.split(/^## /m).slice(1);
    const numbered = steps.filter((step) => /^\d+\. /.test(step));
    expect(numbered).toHaveLength(16);
    // Steps 1, 14, 15 and 16 are about the repository, the document and the
    // deployment: there is no module file to show for them.
    const withoutOne = numbered
      .filter((step) => !step.includes(`../${REFERENCE}/`))
      .map((step) => step.slice(0, step.indexOf(".")));
    expect(withoutOne).toEqual(["1", "14", "15", "16"]);
    // Step 10b sits between two numbers (M81 T81.6), and is held to the same.
    const lettered = steps.filter((step) => /^\d+[a-z]\. /.test(step));
    expect(lettered.map((step) => step.slice(0, step.indexOf(".")))).toEqual(["10b"]);
    for (const step of lettered) expect(step).toContain(`../${REFERENCE}/`);
  });

  it("names the issue for each thing it calls not possible yet, and leaves no placeholder (AC6)", () => {
    const gaps = guide.split("**Not possible yet.**").slice(1);
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) expect(gap.split("\n\n")[0]).toMatch(/#\d{3,}/);
    expect(guide).not.toMatch(/ISSUE_[A-Z_]+|DRY_RUN_[A-Z_]+|TODO|TBD/);
  });
});

describe("what the fork trial met on an instance, as the guide states it (M82 T82.8)", () => {
  it("says the wallet feature is off on a new instance only while it is", () => {
    const wallet = walletFeatures.find((feature) => feature.key === "wallet");
    expect(wallet?.defaultEnabled).toBe(false);
    expect(guide).toContain(
      "**The `wallet` feature is off on a new instance** (`defaultEnabled: false`)",
    );
  });

  it("says nothing reads projects/project.json at run time only while no runtime file does", () => {
    expect(guide).toContain("Nothing reads `projects/project.json` at run time.");
    const readers = filesUnder("src")
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => readFileSync(join(ROOT, file), "utf8").includes("project.json"));
    expect(readers).toEqual([]);
  });
});

describe("the reference module keeps the boundary the guide teaches (AC1)", () => {
  /** Where each import of a non-test file of the module lands, as a repository path. */
  const imports = filesUnder(REFERENCE)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap((file) =>
      [...readFileSync(join(ROOT, file), "utf8").matchAll(/from "(\.{1,2}\/[^"]+)"/g)].map(
        (match) => ({
          file,
          to: relative(ROOT, join(ROOT, dirname(file), match[1]!)).replace(/\.js$/, ".ts"),
        }),
      ),
    );

  it("imports of another module only what its public folder exports", () => {
    expect(imports.length).toBeGreaterThan(30);
    const ids = FIRST_PARTY_MODULES.map((module) => module.id);
    const inside = imports.filter(({ to }) =>
      ids.some(
        (id) => to.startsWith(`src/modules/${id}/`) && !to.startsWith(`src/modules/${id}/public/`),
      ),
    );
    expect(inside, "the reference module reaches inside a module").toEqual([]);
    // And not around the public folder either: a module's services and
    // repositories are its own, whatever folder they are in.
    const around = imports.filter(({ to }) =>
      /^src\/(services|repositories|controllers|routes|models)\/(wallet|commerce|content|engagement)\//.test(
        to,
      ),
    );
    expect(around, "the reference module reaches around a module's public folder").toEqual([]);
  });

  it("is a test fixture: no build knows it, so no image and no API document carries it", () => {
    const ids = MODULES.modules.map((module) => module.id);
    expect(ids).not.toContain("metered_lookup");
    // The core ships the project's list empty; a fork fills it.
    expect(PROJECT_MODULES).toEqual([]);
    const build = JSON.parse(readFileSync(join(ROOT, "tsconfig.build.json"), "utf8")) as {
      include?: string[];
    };
    expect((build.include ?? []).some((glob) => glob.startsWith("test"))).toBe(false);
  });
});
