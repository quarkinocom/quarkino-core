import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cellPaths,
  everyPage,
  isTeamPath,
  MAP,
  page,
  PAGE_ROOTS,
  section,
  tableRows,
} from "../helpers/handbook-pages.js";
import { isLiteral, linkedPaths, namedPaths, ROOT } from "../helpers/doc-paths.js";
import { trackedFiles } from "../helpers/tracked-files.js";

/**
 * The cases of the handbook's tests that look for the core team's own working
 * files in the tree (#1460).
 *
 * `.claude/`, `tools/`, `.mcp.json`, `docs/milestones/`, `docs/mr/` and
 * `docs/ISSUES.md` are the core team's (`TEAM_PATHS` in
 * `scripts/project/gate.ts`), and the handbook names them so a project's team
 * knows what it may ignore. A project's checkout need not carry them, so a
 * case that holds them to exist, or counts the top of the tree against the
 * map, fails there for what the checkout lacks. These are those cases, moved
 * out of `handbook.test.ts` so that file runs in a project in full; the
 * project gate leaves this one out, and the core's gate runs it.
 */

describe("the handbook, against the core team's working files (#1460)", () => {
  it("names the core team's files only where they are", () => {
    const missing = everyPage()
      .flatMap(([path, body]) =>
        [...linkedPaths(path, body), ...namedPaths(body, PAGE_ROOTS)].map((target) => ({
          path,
          target,
        })),
      )
      .filter(
        ({ target }) => isLiteral(target) && isTeamPath(target) && !existsSync(join(ROOT, target)),
      );
    expect(missing, "a handbook page names a team file that is not there").toEqual([]);
  });
});

describe("where-things-live.md, against the whole tree (T82.9, #1460)", () => {
  type Row = { path: string; whose: string };
  const rowsOf = (heading: string): Row[] =>
    tableRows(section(page(MAP), heading)).flatMap(([paths, whose]) =>
      cellPaths(paths!).map((path) => ({ path, whose: whose! })),
    );
  const map = rowsOf("## The map");
  const docs = rowsOf("### Inside `docs/`");

  it("has a row for every entry at the top of the tree, and every folder of docs/", () => {
    const tracked = trackedFiles([], ROOT);
    const top = new Set(
      tracked.map((file) => (file.includes("/") ? `${file.split("/")[0]}/` : file)),
    );
    const docFolders = new Set(
      tracked
        .filter((file) => /^docs\/[^/]+\//.test(file))
        .map((file) => `${file.split("/").slice(0, 2).join("/")}/`),
    );
    const onMap = new Set(map.map((row) => row.path));
    const onDocs = new Set(docs.map((row) => row.path));
    expect(top.size).toBeGreaterThan(20);
    expect(
      [...top].filter((entry) => !onMap.has(entry)),
      "not on the map",
    ).toEqual([]);
    expect(
      [...docFolders].filter((folder) => !onDocs.has(folder)),
      "not under Inside docs/",
    ).toEqual([]);
    // Every path the two tables name is in the tree, or is a project's.
    const absent = [...map, ...docs]
      .map((row) => row.path)
      .filter((path) => isLiteral(path) && !existsSync(join(ROOT, path)));
    expect(absent).toEqual([]);
  });
});
