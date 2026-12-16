import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEPENDENCY_FILES,
  offence,
  PROJECT_FOLDERS,
  SHARED_FILES,
} from "../../scripts/project/core-untouched.js";
import {
  everyPage,
  GUIDE,
  isTeamPath,
  MAP,
  page,
  PAGE_ROOTS,
  pages,
  read,
  section,
  tableRows,
  cellPaths,
  ENTRY,
  CONTRACTS,
} from "../helpers/handbook-pages.js";
import {
  citedDecisions,
  cloneTags,
  decisionRecords,
  headingAnchors,
  isLiteral,
  linkedAnchors,
  linkedPaths,
  namedPaths,
  namedTags,
  npmCommands,
  ROOT,
  unknownCommands,
} from "../helpers/doc-paths.js";

/**
 * The project handbook, `docs/handbook/` (M82 T82.9, T82.10).
 *
 * A handbook is read by a team that cannot tell a stale page from a true one,
 * so what a test can hold, it holds: every file, heading, `npm run` command,
 * release tag and decision a page names exists; the map of the tree says of
 * each path what `project:check` says of it, and has a row for every entry at
 * the top of the tree; the contracts page lists every promise of the support
 * policy and copies no count the catalogue could change. The guide,
 * `docs/building-a-project.md`, is held to the same tags here, and to its
 * paths and commands in its own test.
 */

describe("docs/handbook/", () => {
  it("links every one of its pages from the entry page (AC1)", () => {
    expect(pages).toEqual(expect.arrayContaining([ENTRY, MAP, CONTRACTS]));
    const linked = new Set(linkedPaths(ENTRY, page(ENTRY)));
    expect(pages.filter((path) => path !== ENTRY && !linked.has(path))).toEqual([]);
  });

  it("names only files that exist (AC4)", () => {
    const named = everyPage().flatMap(([path, body]) =>
      [...linkedPaths(path, body), ...namedPaths(body, PAGE_ROOTS)].map((target) => ({
        path,
        target,
      })),
    );
    expect(named.length).toBeGreaterThan(80);
    // The core team's working files are not a project's to have: that they
    // exist is held for the core by `handbook-team-paths.test.ts` (#1460).
    const missing = named.filter(
      ({ target }) => isLiteral(target) && !isTeamPath(target) && !existsSync(join(ROOT, target)),
    );
    expect(missing, "a handbook page names a file that is not there").toEqual([]);
  });

  it("links only headings that exist", () => {
    const anchors = everyPage()
      .flatMap(([path, body]) => linkedAnchors(path, body))
      .filter(({ path }) => path.endsWith(".md"));
    expect(anchors.length).toBeGreaterThan(10);
    const cache = new Map<string, Set<string>>();
    const headings = (path: string) =>
      cache.get(path) ?? cache.set(path, headingAnchors(read(path))).get(path)!;
    expect(anchors.filter(({ path, anchor }) => !headings(path).has(anchor))).toEqual([]);
  });

  it("names only npm commands that exist (AC4)", () => {
    const commands = npmCommands(
      everyPage()
        .map(([, body]) => body)
        .join("\n"),
    );
    expect(commands.length).toBeGreaterThan(8);
    expect(unknownCommands(commands)).toEqual([]);
  });

  it("cites only decisions that are on file", () => {
    const records = decisionRecords();
    const all = [...records.values()].map(read).join("\n");
    const cited = citedDecisions(
      everyPage()
        .map(([, body]) => body)
        .join("\n"),
    );
    expect(cited.records.length).toBeGreaterThan(3);
    expect(cited.records.filter((record) => !records.has(record))).toEqual([]);
    // A decision id (`D82.2`) is a heading or a row of the record that took it.
    expect(cited.decisions.length).toBeGreaterThan(3);
    expect(
      cited.decisions.filter((id) => !new RegExp(`\\b${id.replace(".", "\\.")}\\b`).test(all)),
    ).toEqual([]);
  });

  it("leaves only placeholders that name the task that fills them", () => {
    for (const [path, body] of everyPage()) {
      expect(body, path).not.toMatch(/\bTODO\b|\bTBD\b|\bFIXME\b|ISSUE_[A-Z_]+/);
      for (const [marker] of body.matchAll(/(?:Waiting on|Not written yet)[^\n]{0,40}/g)) {
        expect(marker, `${path}: a placeholder names no task`).toMatch(/T82\.\d+/);
      }
    }
  });

  it("names the issue for each thing it calls not possible yet", () => {
    const gaps = section(page(ENTRY), "## Not possible yet")
      .split(/\n(?=- \*\*)/)
      .filter((item) => item.startsWith("- **"));
    expect(gaps.length).toBeGreaterThan(2);
    for (const gap of gaps) expect(gap, gap.slice(0, 60)).toMatch(/#\d{3,}/);
  });
});

describe("the release tags the handbook and the guide name", () => {
  /** What `projects/project.json` says in the guide's example: the release a fork is cut from. */
  const exampleCore = /"core": "(v[^"]+)"/.exec(read(GUIDE))?.[1];
  const named = namedTags([...everyPage().map(([, body]) => body), read(GUIDE)].join("\n"));
  const tags = cloneTags();

  it("are read in every form a page writes them", () => {
    expect(
      namedTags("fork from v1.1.0, take `v2.0.0-rc.1`; 2.0.0+trial.7 is a build, not a tag"),
    ).toEqual(["v1.1.0", "v2.0.0-rc.1"]);
    expect(exampleCore).toMatch(/^v\d+\.\d+\.\d+/);
    expect(named).toContain(exampleCore);
  });

  // A shallow clone holds only the tags that point into what it fetched, so
  // there a missing tag proves nothing: the case is skipped, and says so in
  // the run's summary. A full clone (a developer's, the gate's) answers.
  it.skipIf(tags === null)("exist, except the one the guide's example forks from", () => {
    const missing = (list: readonly string[]) =>
      list.filter((tag) => tag !== exampleCore && !tags!.has(tag));
    // The guide once forked from `v1.1.0`, which was never cut: it is refused.
    expect(missing(["v1.1.0"])).toEqual(["v1.1.0"]);
    expect(missing(named), "a page names a release that was never tagged").toEqual([]);
  });
});

describe("where-things-live.md, held to project:check (T82.9)", () => {
  type Row = { path: string; whose: string };
  const rowsOf = (heading: string): Row[] =>
    tableRows(section(page(MAP), heading)).flatMap(([paths, whose]) =>
      cellPaths(paths!).map((path) => ({ path, whose: whose! })),
    );
  const map = rowsOf("## The map");
  const docs = rowsOf("### Inside `docs/`");

  /** A file under `path`, its placeholders filled the way a project would. */
  const sample = (path: string) => {
    const filled = path
      .replace("<module>", "trial_lookup")
      .replace("<timestamp>", "20990101000000")
      .replace("<name>", "first");
    return filled.endsWith("/") ? `${filled}example.ts` : filled;
  };

  /** What the map's word for an owner means, asked of `offence()` (AC2). */
  function disagrees({ path, whose }: Row): string | null {
    const file = sample(path);
    const added = offence({ status: "A", path: file });
    const changed = offence({ status: "M", path: file });
    const ok = (() => {
      switch (whose) {
        case "yours":
          return added === null && changed === null && !DEPENDENCY_FILES.has(file);
        case "new only":
          return added === null && changed !== null;
        case "shared":
          return DEPENDENCY_FILES.has(file) || (SHARED_FILES.has(file) && changed === null);
        case "core":
        case "core team":
          return added !== null && !DEPENDENCY_FILES.has(file);
        default:
          return false;
      }
    })();
    return ok ? null : `${path}: the map says "${whose}"; project:check says ${added ?? "yours"}`;
  }

  it("calls each path what project:check calls it, in both directions (AC2)", () => {
    expect(map.length).toBeGreaterThan(30);
    expect([...map, ...docs].map(disagrees).filter(Boolean)).toEqual([]);
    // And the reverse: every folder the rule gives a project, and every file it
    // lets a command rewrite, is on the map as such.
    const named = (whose: string) =>
      map.filter((row) => row.whose === whose).map((row) => row.path);
    expect(named("yours")).toEqual(expect.arrayContaining([...PROJECT_FOLDERS]));
    expect(named("shared")).toEqual(expect.arrayContaining([...SHARED_FILES, ...DEPENDENCY_FILES]));
  });

  it("names the core team's working files as such (AC3)", () => {
    const whose = new Map([...map, ...docs].map((row) => [row.path, row.whose]));
    for (const path of [".claude/", "tools/", ".mcp.json", "docs/milestones/", "docs/mr/"]) {
      expect(whose.get(path), path).toBe("core team");
    }
    const working = section(page(MAP), "## The core team's working files");
    for (const path of [
      ".claude/",
      "tools/project-mcp/",
      "docs/milestones/",
      "docs/mr/",
      "docs/ISSUES.md",
    ]) {
      expect(working, path).toContain(`\`${path}\``);
    }
  });
});

describe("contracts.md (T82.10)", () => {
  const body = page(CONTRACTS);
  const firstWords = (phrase: string) =>
    phrase
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, "")
      .split(/\s+/)
      .slice(0, 3)
      .join(" ");

  it("lists every promise of the support policy, each with the page that defines it (AC1)", () => {
    const promises = section(read("docs/support-policy.md"), "## What a version promises")
      .split(/\n(?=- )/)
      .filter((item) => item.startsWith("- "))
      .map((item) => firstWords(item.slice(2)));
    expect(promises.length).toBeGreaterThan(5);
    const rows = tableRows(section(body, "## What is stable"));
    const byPromise = new Map(rows.map((row) => [firstWords(row[0]!), row[1]!]));
    expect(promises.filter((promise) => !byPromise.has(promise))).toEqual([]);
    for (const promise of promises) {
      expect(byPromise.get(promise), promise).toMatch(/\]\(|`[\w./-]+\/[\w./-]+`/);
    }
  });

  it("says how stable the extension points are by linking the catalogue, never by a count (AC2)", () => {
    expect(linkedAnchors(CONTRACTS, body)).toContainEqual({
      path: "docs/extension-points.md",
      anchor: "the-catalogue",
    });
    expect(body).not.toMatch(/\d+\s+(?:[\w-]+\s+)?(?:points?|slots?|experimental)\b/i);
    expect(body).not.toMatch(/\b(?:points?|slots?|experimental)\W{1,3}\d/i);
  });

  it("links the policy, the catalogue, the data contract and the upgrade-note rules", () => {
    const linked = new Set(linkedPaths(CONTRACTS, body));
    for (const path of [
      "docs/support-policy.md",
      "docs/extension-points.md",
      "docs/data-contract.md",
      "docs/upgrade-notes/README.md",
      "docs/api-versioning.md",
    ]) {
      expect(linked, path).toContain(path);
    }
  });

  it("names the check that refuses each thing a project may not rely on, or says none does (AC3)", () => {
    const rows = tableRows(section(body, "## What you may rely on, and what refuses the rest"));
    expect(rows.length).toBeGreaterThan(5);
    for (const [, never, refusal] of rows) {
      expect(refusal, never).toMatch(/`npm run [a-z][a-z0-9:-]*|review only/i);
    }
  });
});
