import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EXCERPT_MAX,
  excerptOf,
  insideRepository,
  isBinary,
  matchesIn,
  misplacedImages,
  scan,
} from "../../scripts/neutrality/lib.js";
import {
  DENYLIST,
  EXEMPTIONS,
  IMAGE_FILE,
  IMAGE_HOMES,
  PRIVATE_TERMS_ENV,
  PRIVATE_TERMS_FILE,
  PUBLIC_DENYLIST,
  loadPrivateTerms,
} from "../../scripts/neutrality/policy.js";

/**
 * The neutrality guard (M69 T69.1): no client identity in the core.
 *
 * Nothing in this file spells a denylisted term. Each term carries a `sample` in
 * `policy.ts` — the one file allowed to hold the names — and the cases below
 * build their inputs from those, so the test file is not itself an offender and
 * needs no exemption of its own.
 */

const sample = (id: string): string => {
  const term = DENYLIST.find((each) => each.id === id);
  if (!term) throw new Error(`no term ${id}`);
  return term.sample;
};
// A PUBLIC term's sample, so every case below runs in a checkout without the
// private file too.
const ABBREVIATION = sample("third-party-trademark");

/** An in-memory tree, and a reader that records every path it is asked for. */
function tree(files: Record<string, string | Buffer>) {
  const opened: string[] = [];
  const read = (path: string) => {
    opened.push(path);
    const content = files[path];
    if (content === undefined) return null;
    return typeof content === "string" ? Buffer.from(content) : content;
  };
  return { paths: Object.keys(files), read, opened };
}

describe("the denylist", () => {
  it.each(DENYLIST.map((term) => [term.id, term]))("%s matches its own sample", (_, term) => {
    expect(matchesIn(term.sample.normalize("NFC"), [term])).toHaveLength(1);
  });

  it.each(DENYLIST.filter((term) => term.history).map((term) => [term.id, term]))(
    "%s still catches every spelling an incident produced",
    (_, term) => {
      for (const spelling of term.history!) {
        expect(
          matchesIn(spelling.normalize("NFC"), [term]),
          spelling.length.toString(),
        ).toHaveLength(1);
      }
    },
  );

  it("gives every term a reason, and prints ids that never spell the term", () => {
    for (const term of DENYLIST) {
      expect(term.reason.length, term.id).toBeGreaterThan(20);
      expect(matchesIn(term.id, DENYLIST), term.id).toEqual([]);
    }
  });

  it("🔴 does not fire on `codePointAt` — the false positive the first sweep met (AC7)", () => {
    expect(matchesIn("const cp = str.codePointAt(0);", DENYLIST)).toEqual([]);
  });

  it("does not fire on the agent folder's path or on a crawler's user-agent token", () => {
    for (const line of [
      "see `.claude/skills/testing/SKILL.md`",
      "~/.claude/settings.json",
      'ua: "Mozilla/5.0 (compatible; ClaudeBot/1.0)"',
    ]) {
      expect(matchesIn(line, DENYLIST), line).toEqual([]);
    }
  });

  it("does not treat Italy the country as a client (AC8)", () => {
    for (const line of [
      '{ code: "IT", name: "Italy", isEu: true }',
      "await seedItalianVat(tx); // IT standard rate 22 %",
      "The luxury gift packaging, and a concierge note on immigration",
    ]) {
      expect(matchesIn(line, DENYLIST), line).toEqual([]);
    }
  });

  it("reads a Persian name with a ZWNJ, a space, nothing, or an Arabic yeh between its parts", () => {
    // A term of its own, from an invented two-part name, so the case runs with
    // or without a private list and depends on no entry in one: what it tests
    // is that a term written this way matches every spelling a person types.
    const [head, tail] = ["تلور", "ماسی"] as const;
    const term = {
      id: "invented-two-part-fa",
      pattern: new RegExp(`${head}[\\u200c ]?${tail.slice(0, -1)}[یي]`, "iu"),
      reason: "an invented name, for this test only",
      sample: `${head}\u200c${tail}`,
    };
    for (const spelling of [
      `${head}\u200c${tail}`,
      `${head} ${tail}`,
      `${head}${tail}`,
      `${head}${tail.replace("ی", "ي")}`,
    ]) {
      expect(matchesIn(spelling, [term]), JSON.stringify(spelling)).toHaveLength(1);
    }
    // …and not a different word that shares the first part.
    expect(matchesIn(`${head}ان`, [term])).toEqual([]);
  });

  it("finds a term in any letter case, and every occurrence on a line", () => {
    const line = `${ABBREVIATION.toUpperCase()} and ${ABBREVIATION}`;
    expect(matchesIn(line, DENYLIST)).toHaveLength(2);
  });
});

describe("the exemptions are pinned (M69, D69.2)", () => {
  it("pins the list, so adding one means reading why", () => {
    const paths = EXEMPTIONS.map((exemption) => exemption.path);
    // The two historical folders, then one entry per file: a folder-wide
    // exemption for the knowledge base or the agent instructions is gone.
    expect(paths.slice(0, 2)).toEqual(["docs/milestones/", "docs/mr/"]);
    expect(paths.filter((path) => path.endsWith("/"))).toEqual(["docs/milestones/", "docs/mr/"]);
    expect(paths.filter((path) => path.startsWith("tools/project-mcp/knowledge/"))).toEqual([
      "tools/project-mcp/knowledge/01-overview.md",
      "tools/project-mcp/knowledge/03-milestones-done.md",
      "tools/project-mcp/knowledge/04-decisions.md",
      "tools/project-mcp/knowledge/05-deployment.md",
      "tools/project-mcp/knowledge/07-frontend-audit.md",
      "tools/project-mcp/knowledge/08-requirements-and-decisions.md",
      "tools/project-mcp/knowledge/10-content-platform-patterns.md",
      "tools/project-mcp/knowledge/12-brand-voice-and-copy.md",
      "tools/project-mcp/knowledge/13-content-catalog.md",
      "tools/project-mcp/knowledge/14-commerce-rules.md",
      "tools/project-mcp/knowledge/15-legal-compliance.md",
      "tools/project-mcp/knowledge/16-legacy-cms-db-study.md",
      "tools/project-mcp/knowledge/17-build-roadmap-and-commerce.md",
      "tools/project-mcp/knowledge/18-quark-api-surface.md",
      "tools/project-mcp/knowledge/19-quark-gap-analysis.md",
      "tools/project-mcp/knowledge/99-notes.md",
      "tools/project-mcp/knowledge/quark-api-surface.json",
    ]);
    expect(
      paths.filter((path) => !path.startsWith("tools/project-mcp/knowledge/")).slice(2),
    ).toEqual([
      ".gitlab-ci.yml",
      "deploy/dokploy/.env.example",
      "deploy/dokploy/README.md",
      "docs/endpoints/openapi.json",
      "scripts/gitlab/gl.mjs",
      "src/plugins/swagger.plugin.ts",
      "scripts/neutrality/policy.ts",
      "scripts/neutrality/private-terms.ts",
    ]);
    for (const exemption of EXEMPTIONS) expect(exemption.reason.length).toBeGreaterThan(10);
  });
});

describe("scan — over an in-memory tree", () => {
  it("names the file, the term and the line of a new offender (AC2)", () => {
    const { paths, read } = tree({
      "src/clean.ts": "export const a = 1;\n",
      "src/x.ts": `export const a = 1;\nexport const site = "${ABBREVIATION}";\n`,
    });
    const result = scan(paths, read, DENYLIST, EXEMPTIONS);
    expect(result.hits).toEqual([
      {
        path: "src/x.ts",
        line: 2,
        term: "third-party-trademark",
        excerpt: `export const site = "${ABBREVIATION}";`,
      },
    ]);
  });

  it("reports a term in the path itself, at line 0", () => {
    const { paths, read } = tree({ [`src/${sample("demo-attribute").toLowerCase()}.ts`]: "x\n" });
    expect(scan(paths, read, DENYLIST, EXEMPTIONS).hits.map((hit) => hit.line)).toEqual([0]);
  });

  it("never opens an exempt file unless asked to count what it hides (AC5)", () => {
    const { paths, read, opened } = tree({
      "docs/mr/old.md": `the ${ABBREVIATION} lane`,
      "docs/milestones/old.md": ABBREVIATION,
      "src/a.ts": "clean",
    });
    const result = scan(paths, read, DENYLIST, EXEMPTIONS);
    expect(result.hits).toEqual([]);
    expect(opened).toEqual(["src/a.ts"]);
  });

  it("counts what each exemption hid when explaining (AC5)", () => {
    const { paths, read } = tree({
      "docs/mr/old.md": `${ABBREVIATION} ${ABBREVIATION}`,
      "docs/milestones/m.md": ABBREVIATION,
    });
    const result = scan(paths, read, DENYLIST, EXEMPTIONS, { countSuppressed: true });
    expect(result.hits).toEqual([]);
    const hidden = new Map([...result.suppressed].map(([exemption, n]) => [exemption.path, n]));
    expect(hidden).toEqual(
      new Map([
        ["docs/mr/", 2],
        ["docs/milestones/", 1],
      ]),
    );
  });

  it("opens only the paths it is given — an ignored `.env` never reaches it (AC6)", () => {
    const { paths, read, opened } = tree({ "src/a.ts": "clean" });
    scan(paths, read, DENYLIST, EXEMPTIONS);
    expect(opened).toEqual(["src/a.ts"]);
  });

  it("skips a binary file the way `git grep -I` does", () => {
    const binary = Buffer.concat([Buffer.from([0x89, 0x50, 0x00]), Buffer.from(ABBREVIATION)]);
    const { paths, read } = tree({ "test/fixtures/a.png": binary });
    const result = scan(paths, read, DENYLIST, EXEMPTIONS);
    expect(result.hits).toEqual([]);
    expect(result.binarySkipped).toBe(1);
    expect(isBinary(Buffer.from("text"))).toBe(false);
  });
});

describe("what it prints, and where it may read (AC10)", () => {
  it("never prints more than 160 characters of a line, and keeps the match in view", () => {
    const line = `${"a".repeat(600)} ${ABBREVIATION} ${"b".repeat(600)}`;
    const [match] = matchesIn(line, DENYLIST);
    const excerpt = excerptOf(line, match!.index, match!.length);
    expect(excerpt.length).toBeLessThanOrEqual(EXCERPT_MAX);
    expect(excerpt).toContain(ABBREVIATION);
    expect(excerptOf(`  short ${ABBREVIATION}  `, 8, ABBREVIATION.length)).toBe(
      `short ${ABBREVIATION}`,
    );
  });

  it("refuses any path that would leave the repository", () => {
    const root = resolve("/repo");
    expect(insideRepository(root, "src/a.ts")).toBe(resolve("/repo/src/a.ts"));
    expect(insideRepository(root, "../etc/passwd")).toBeNull();
    expect(insideRepository(root, "src/../../x")).toBeNull();
    expect(insideRepository(root, "/etc/passwd")).toBeNull();
    expect(insideRepository(root, "")).toBeNull();
  });
});

describe("zero tolerance — the ratchet is gone (T69.7)", () => {
  it("has no baseline file: the check reads none, and nothing may bring one back", () => {
    expect(existsSync(resolve("scripts/neutrality/baseline.json"))).toBe(false);
  });
});

describe("an image may live only where the policy says (#1275)", () => {
  // The scan reads text. The first client's logo was a PNG in `src/assets/`,
  // attached to every email every instance sent, and the scan was green.
  it("refuses an image anywhere outside its homes, whatever its extension's case", () => {
    expect(
      misplacedImages(
        [
          "src/assets/email-logo.png",
          "docs/brand/Mark.SVG",
          "prisma/fixtures/hero.jpeg",
          "public/favicon.ico",
          "test/fixtures/media/focal-source.png",
          "test/fixtures/media/focal-card-width-only.webp",
          "src/app.ts",
          "docs/png-notes.md",
        ],
        IMAGE_FILE,
        IMAGE_HOMES,
      ),
    ).toEqual([
      "docs/brand/Mark.SVG",
      "prisma/fixtures/hero.jpeg",
      "public/favicon.ico",
      "src/assets/email-logo.png",
    ]);
  });

  it("has exactly one home, the synthetic test fixtures", () => {
    expect(IMAGE_HOMES.map((home) => home.path)).toEqual(["test/fixtures/"]);
  });
});

/**
 * The CLI, run for real against a throwaway git repository: what `git ls-files`
 * hands it is the whole of what it reads.
 */
describe("npm run neutrality:check — against a temporary repository", () => {
  const tsx = resolve("node_modules/.bin/tsx");
  const cli = resolve("scripts/neutrality/check.ts");
  let repo: string;
  let outside: string;

  const git = (...args: string[]) => {
    const run = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr);
  };
  const check = (...args: string[]) =>
    spawnSync(tsx, [cli, ...args], { cwd: repo, encoding: "utf8" });
  const write = (path: string, content: string) => {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), content);
  };

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "neutrality-repo-"));
    outside = mkdtempSync(join(tmpdir(), "neutrality-outside-"));
    git("init", "-q");
    write("src/a.ts", "export const a = 1;\n");
    write(".gitignore", ".env\n");
    write(".env", `JWT_SECRET=${ABBREVIATION}\n`); // ignored: never read
    write("notes.txt", `${ABBREVIATION}\n`); // untracked: never read
    writeFileSync(join(outside, "secret.txt"), `${ABBREVIATION}\n`);
    symlinkSync(join(outside, "secret.txt"), join(repo, "linked.txt")); // tracked, points out
    git("add", "src/a.ts", ".gitignore", "linked.txt");
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("reads neither an ignored `.env`, an untracked file, nor a symlink out of the tree (AC6, AC10)", () => {
    const run = check();
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("no client identity anywhere");
  }, 30_000);

  it("fails a tracked offender with no baseline — zero tolerance — naming path, term and line (AC2)", () => {
    write("src/x.ts", `// ok\nexport const site = "${ABBREVIATION}";\n`);
    git("add", "src/x.ts");
    const run = check();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`src/x.ts:2  [third-party-trademark]`);
    git("rm", "-q", "--cached", "src/x.ts");
  }, 30_000);

  it("fails a tracked image outside test/fixtures, and passes the same image inside it (#1275)", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    mkdirSync(join(repo, "src/assets"), { recursive: true });
    writeFileSync(join(repo, "src/assets/logo.png"), png);
    git("add", "src/assets/logo.png");
    const refused = check();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("src/assets/logo.png");
    git("rm", "-q", "--cached", "src/assets/logo.png");

    mkdirSync(join(repo, "test/fixtures"), { recursive: true });
    writeFileSync(join(repo, "test/fixtures/logo.png"), png);
    git("add", "test/fixtures/logo.png");
    const allowed = check();
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
    git("rm", "-q", "--cached", "test/fixtures/logo.png");
  }, 30_000);

  it("--explain names every exemption and what it hid (AC5)", () => {
    const run = check("--explain");
    expect(run.status).toBe(0);
    for (const exemption of EXEMPTIONS) expect(run.stdout).toContain(exemption.reason);
  }, 30_000);

  it("fails on ONE hit even with a baseline file left in the tree — none is read (T69.7)", () => {
    write("test/a.test.ts", `${ABBREVIATION}\n`);
    write("scripts/neutrality/baseline.json", JSON.stringify({ files: { "test/a.test.ts": 1 } }));
    git("add", "test/a.test.ts", "scripts/neutrality/baseline.json");
    const run = check();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("test/a.test.ts:1  [third-party-trademark]");
    git("rm", "-q", "--cached", "test/a.test.ts", "scripts/neutrality/baseline.json");
  }, 30_000);

  it("refuses --update-baseline, and any other argument, instead of ignoring it (T69.7 AC2)", () => {
    for (const arg of ["--update-baseline", "--baseline", "src/"]) {
      const run = check(arg);
      expect(run.status, arg).toBe(2);
      expect(run.stderr).toContain("the flags are --explain and --staged");
    }
  }, 30_000);

  describe("--staged — what the commit adds, read from the index (IDEA-69.1, #1157)", () => {
    it("catches a term staged and then cleaned only in the working tree", () => {
      write("src/staged.ts", `export const s = "${ABBREVIATION}";\n`);
      git("add", "src/staged.ts");
      write("src/staged.ts", "export const s = 1;\n"); // clean on disk, not in the index
      const run = check("--staged");
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("src/staged.ts:1  [third-party-trademark]");
      git("rm", "-q", "--cached", "-f", "src/staged.ts");
    }, 30_000);

    it("does not blame a staged file for what only the working tree holds", () => {
      write("src/clean.ts", "export const c = 1;\n");
      git("add", "src/clean.ts");
      write("src/clean.ts", `export const c = "${ABBREVIATION}";\n`);
      const run = check("--staged");
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      git("rm", "-q", "--cached", "-f", "src/clean.ts");
    }, 30_000);

    it("reads only what is staged — an unstaged tracked offender is the gate's, not the hook's", () => {
      write("src/tracked.ts", "export const t = 1;\n");
      git("add", "src/tracked.ts");
      git("-c", "user.email=a@example.test", "-c", "user.name=a", "commit", "-q", "-m", "t");
      write("src/tracked.ts", `export const t = "${ABBREVIATION}";\n`); // modified, unstaged
      const run = check("--staged");
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("0 staged files");
      git("checkout", "--", "src/tracked.ts");
    }, 30_000);

    it("refuses a staged image outside test/fixtures/, and never follows a staged symlink", () => {
      mkdirSync(join(repo, "public"), { recursive: true });
      writeFileSync(join(repo, "public/mark.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]));
      git("add", "public/mark.png");
      const image = check("--staged");
      expect(image.status).toBe(1);
      expect(image.stderr).toContain("public/mark.png");
      git("rm", "-q", "--cached", "public/mark.png");

      symlinkSync(join(outside, "secret.txt"), join(repo, "linked-staged.txt"));
      git("add", "linked-staged.txt");
      const link = check("--staged");
      expect(link.stderr).toBe("");
      expect(link.status).toBe(0);
      git("rm", "-q", "--cached", "linked-staged.txt");
    }, 30_000);
  });
});

describe("the private terms (names stay out of the public file)", () => {
  const privateFile = existsSync(PRIVATE_TERMS_FILE);

  it.skipIf(!privateFile)(
    "🔴 the public policy file contains none of the private terms, samples or spellings",
    async () => {
      const { terms } = await loadPrivateTerms();
      expect(terms.length).toBeGreaterThan(0);
      const text = readFileSync(
        resolve(import.meta.dirname, "../../scripts/neutrality/policy.ts"),
        "utf8",
      );
      for (const term of terms) {
        expect(text.toLowerCase(), term.id).not.toContain(term.sample.toLowerCase());
        for (const spelling of term.history ?? []) {
          expect(text.toLowerCase(), term.id).not.toContain(spelling.toLowerCase());
        }
      }
      const result = scan(["scripts/neutrality/policy.ts"], () => Buffer.from(text), terms, []);
      expect(result.hits).toEqual([]);
    },
  );

  it("keeps no private id in the public list", async () => {
    const { terms } = await loadPrivateTerms();
    const ids = new Set(PUBLIC_DENYLIST.map((term) => term.id));
    for (const term of terms) expect(ids.has(term.id), term.id).toBe(false);
  });

  it("runs on the public terms alone when the private file is absent and no variable is set", async () => {
    const loaded = await loadPrivateTerms("/nonexistent/private-terms.ts", {});
    expect(loaded).toEqual({ terms: [], source: "none" });
    const { paths, read } = tree({ "src/x.ts": `export const s = "${ABBREVIATION}";\n` });
    expect(scan(paths, read, PUBLIC_DENYLIST, []).hits).toHaveLength(1);
  });

  it("takes the terms from the environment variable when there is no file", async () => {
    const payload = Buffer.from(
      JSON.stringify([
        {
          id: "env-term",
          pattern: "zzq[-_ ]?marker",
          flags: "i",
          reason: "a test term",
          sample: "zzq-marker",
        },
      ]),
    ).toString("base64");
    const loaded = await loadPrivateTerms("/nonexistent/private-terms.ts", {
      [PRIVATE_TERMS_ENV]: payload,
    });
    expect(loaded.source).toBe("env");
    expect(matchesIn("a ZZQ marker line", loaded.terms)).toHaveLength(1);
    expect(matchesIn(loaded.terms[0]!.sample, loaded.terms)).toHaveLength(1);
  });

  it("fails loudly on a variable that is set but unreadable", async () => {
    await expect(
      loadPrivateTerms("/nonexistent/private-terms.ts", { [PRIVATE_TERMS_ENV]: "not base64 json" }),
    ).rejects.toThrow();
  });
});
