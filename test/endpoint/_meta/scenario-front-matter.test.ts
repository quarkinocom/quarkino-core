import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { parseScenarioDoc } from "../../../scripts/endpoint-inventory/lib.js";

/**
 * Every scenario document's front matter parses — all offenders in one run (#1005).
 *
 * `gen:inventory` throws on the FIRST malformed document and exits, so the error
 * names one file when three were broken. Fixing what the message names and
 * re-running produces a different file's error: a fix-and-push loop driven by the
 * generator would have taken three pushes. This reports the whole set.
 *
 * It also fails in the right place. The generators are `chained: true` in
 * `scripts/gate/definition.ts` and `&&`-joined, so one bad document takes
 * `gen:inventory:check`, `gen:bundles:check` and `gen:collection:check` with it —
 * three gate steps, thirteen minutes into the coordinator's run, on somebody
 * else's branch. Here it costs a lane a second in its own fast check.
 *
 * 🔴 And the generator's failure is not obviously a failure. It still writes
 * `INVENTORY.md`, structurally complete and scenario-blank: no counts, no test
 * paths, every checkbox clear. That is indistinguishable at a glance from a lane
 * that documented nothing, and the only thing that said otherwise was the exit
 * code.
 *
 * The parser is IMPORTED rather than reimplemented. A second front-matter reader
 * living in the test tree would agree with the generator until the day somebody
 * changed one of them, and the disagreement would be silent exactly where the
 * rule does its work.
 */
describe("scenario document front matter (#1005)", () => {
  const ROOT = new URL("../../../docs/endpoints/scenarios/", import.meta.url).pathname;

  function markdownFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...markdownFiles(full));
      else if (entry.name.endsWith(".md")) out.push(full);
    }
    return out;
  }

  const files = markdownFiles(ROOT);

  it("parses in every scenario document, and names all of them when it does not", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const name = relative(ROOT, file);
      try {
        parseScenarioDoc(readFileSync(file, "utf8"), name);
      } catch (error) {
        offenders.push(`${name} — ${(error as Error).message.split("\n")[0]}`);
      }
    }
    expect(
      offenders,
      `these scenario documents do not parse. Each one takes THREE gate steps with it, because the\n` +
        `generators group is chained — and the run still writes INVENTORY.md, scenario-blank, which\n` +
        `reads like a lane that documented nothing:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  it("the scan is non-vacuous, and the parser it uses genuinely refuses", () => {
    // A floor well under the current 749: it catches the walk finding nothing
    // because a path moved, not the tree shrinking.
    expect(files.length, "the walk reached no scenario documents").toBeGreaterThan(500);

    // The positive control is #1005's own defect. Inside a YAML flow sequence `{`
    // opens a flow mapping, so an unquoted path parameter is a parse error rather
    // than a one-item list — which is why this went unnoticed until the first
    // `dependsOn` naming a parameterised path was written.
    // Built from the shape a real document has — the first draft named the key
    // `endpoint:` and threw for a missing `id`, so the `toThrow()` below passed
    // while proving nothing about braces. The paired must-NOT-throw assertion is
    // what caught that.
    const broken = [
      "---",
      "id: PUT /admin/orders/drafts/{id}/shipping",
      "auth: admin",
      "test: test/endpoint/admin/order-desk.test.ts",
      "dependsOn: [POST /admin/orders/drafts/{id}/lines]",
      "---",
      "",
      "# body",
    ].join("\n");
    expect(() => parseScenarioDoc(broken, "control.md")).toThrow();

    // And the same document with the item quoted must NOT throw, or the control
    // above would pass for a reason that has nothing to do with the braces.
    expect(() =>
      parseScenarioDoc(
        broken.replace("[POST", '["POST').replace("lines]", 'lines"]'),
        "control.md",
      ),
    ).not.toThrow();
  });
});
