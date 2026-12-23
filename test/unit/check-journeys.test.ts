import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * `journeys:check` (scripts/check-journeys.mjs) is the gate's only guard that a
 * new operation is told in a user journey. It ran in no gate command for a
 * week, and failed unseen at 923 of 954. Each way it can fail is shown here on
 * a tree of its own, so a change to the script that stops one from firing is
 * a red test, not a quiet green.
 */

const SCRIPT = resolve(__dirname, "../../scripts/check-journeys.mjs");
const trees: string[] = [];

interface Tree {
  api: string[];
  manifest: Record<string, string[]>;
  readmeCounts?: Record<string, number>;
  files: Record<string, string>;
}

const feature = (rows: string[], body = "") =>
  `# A feature\n\n${body}\n\n## Operations told here\n\n| Operation | Journey | Scenario document |\n| --- | --- | --- |\n${rows
    .map((id) => `| \`${id}\` | J1 | - |`)
    .join("\n")}\n`;

function run(tree: Tree): { status: number | null; out: string } {
  const root = mkdtempSync(join(tmpdir(), "check-journeys-"));
  trees.push(root);
  const paths: Record<string, Record<string, object>> = {};
  for (const id of tree.api) {
    const [method, path] = id.split(" ") as [string, string];
    (paths[path] ??= {})[method.toLowerCase()] = {};
  }
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  write("docs/endpoints/openapi.json", JSON.stringify({ paths }));
  write(
    "docs/journeys/manifest.json",
    JSON.stringify(
      Object.fromEntries(
        Object.entries(tree.manifest).map(([f, operations]) => [f, { title: f, operations }]),
      ),
    ),
  );
  const counts =
    tree.readmeCounts ??
    Object.fromEntries(Object.entries(tree.manifest).map(([f, ops]) => [f, ops.length]));
  write(
    "docs/journeys/README.md",
    `# Journeys\n\n| Folder | What | Operations |\n| --- | --- | --- |\n${Object.entries(counts)
      .map(([f, n]) => `| [\`${f}\`](${f}/README.md) | x | ${n} |`)
      .join("\n")}\n`,
  );
  for (const [file, text] of Object.entries(tree.files)) write(`docs/journeys/${file}`, text);
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: "utf8" });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

afterEach(() => {
  for (const root of trees.splice(0)) rmSync(root, { recursive: true, force: true });
});

const GOOD: Tree = {
  api: ["GET /a", "POST /b/{id}"],
  manifest: { "01-one": ["GET /a"], "02-two": ["POST /b/{id}"] },
  files: {
    "01-one/README.md": "# One\n",
    "01-one/a.md": feature(["GET /a"], "See [two](../02-two/b.md)."),
    "02-two/README.md": "# Two\n",
    "02-two/b.md": feature(["POST /b/{id}"]),
  },
};

describe("journeys:check", () => {
  it("passes a tree where every operation is told once, in its folder", () => {
    const { status, out } = run(GOOD);
    expect(out).toContain("2 of 2 operations told; 0 problem(s)");
    expect(status).toBe(0);
  });

  it("🔴 fails an operation of the API that is in no folder of the manifest", () => {
    const { status, out } = run({ ...GOOD, api: [...GOOD.api, "DELETE /c"] });
    expect(out).toContain("DELETE /c: in no folder of the manifest");
    expect(status).toBe(1);
  });

  it("🔴 fails an operation of the manifest that the API does not have", () => {
    const { status, out } = run({
      ...GOOD,
      manifest: { ...GOOD.manifest, "01-one": ["GET /a", "GET /gone"] },
      readmeCounts: { "01-one": 2, "02-two": 1 },
    });
    expect(out).toContain("GET /gone: in the manifest, and the API has no such operation");
    expect(status).toBe(1);
  });

  it("🔴 fails an operation that no journey tells", () => {
    const { status, out } = run({
      ...GOOD,
      files: { ...GOOD.files, "02-two/b.md": feature([]) },
    });
    expect(out).toContain("POST /b/{id}: told nowhere (02-two)");
    expect(status).toBe(1);
  });

  it("🔴 fails an operation told in two files", () => {
    const { status, out } = run({
      ...GOOD,
      files: { ...GOOD.files, "01-one/again.md": feature(["GET /a"]) },
    });
    expect(out).toMatch(/GET \/a: told twice, in .* and .*/);
    expect(status).toBe(1);
  });

  it("🔴 fails an operation told in another folder than the manifest's", () => {
    const { status, out } = run({
      ...GOOD,
      files: {
        ...GOOD.files,
        "01-one/a.md": feature(["GET /a", "POST /b/{id}"]),
        "02-two/b.md": feature([]),
      },
    });
    expect(out).toContain("POST /b/{id}: the manifest puts it in 02-two");
    expect(status).toBe(1);
  });

  it("🔴 fails a relative link that leads nowhere", () => {
    const { status, out } = run({
      ...GOOD,
      files: { ...GOOD.files, "01-one/a.md": feature(["GET /a"], "See [it](nowhere.md).") },
    });
    expect(out).toContain("a link leads nowhere: nowhere.md");
    expect(status).toBe(1);
  });

  it("🔴 fails a folder count in the README that is not the manifest's", () => {
    const { status, out } = run({ ...GOOD, readmeCounts: { "01-one": 1, "02-two": 7 } });
    expect(out).toContain("02-two says 7 operations, the manifest holds 1");
    expect(status).toBe(1);
  });

  it("🔴 fails a folder of the manifest with no row in the README", () => {
    const { status, out } = run({ ...GOOD, readmeCounts: { "01-one": 1 } });
    expect(out).toContain("no row for 02-two in the table of folders");
    expect(status).toBe(1);
  });
});
