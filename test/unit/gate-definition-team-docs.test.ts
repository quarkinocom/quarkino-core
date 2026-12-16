import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GATE } from "../../scripts/gate/definition.js";

/**
 * The one case of `gate-definition.test.ts` that reads the core team's own
 * working files (#1460).
 *
 * It scans the team's instruction set (`.claude/`, `tools/project-mcp/knowledge`,
 * `docs/milestones/lane-contract.md`) for a runnable copy of the gate, so it
 * needs those files to be there and fails, with `ENOENT` or a scan that matched
 * nothing, in a project's checkout that does not carry them. It is its own file
 * so `scripts/project/gate.ts` can leave it out of a project's suite and leave
 * the rest of `gate-definition.test.ts`, which reads only the core's CI file
 * and `package.json`, running there. In the core it runs as it always did.
 */
describe("the gate is defined once (#698)", () => {
  it("🔒 fails when a document starts spelling the commands out again", () => {
    // The third direction, and the one that was missed. `.gitlab-ci.yml`'s own header
    // said the gate was five commands — inside the file whose disagreement with the
    // documentation is what #698 is about — and the scan that found it found ten more.
    // The issue said there were two.
    //
    // Scope is the instruction set: what a lane reads to learn what to run. Milestone
    // breakdowns under `docs/milestones/M*` and the merge-request bodies in `docs/mr/`
    // are records of what a past gate was and are deliberately out of it, as is
    // `99-notes.md`, which is machine-appended and never committed by hand.
    const files = execFileSync(
      "git",
      [
        "ls-files",
        ".claude",
        ".gitlab-ci.yml",
        "tools/project-mcp/knowledge",
        "docs/milestones/lane-contract.md",
        "README.md",
      ],
      { encoding: "utf8", cwd: new URL("../..", import.meta.url).pathname },
    )
      .trim()
      .split("\n")
      .filter((file) => /\.(md|ya?ml)$/.test(file) && !file.endsWith("99-notes.md"));

    expect(files.length, "the scan matched no documents at all").toBeGreaterThan(5);

    const ids = GATE.map((step) => step.id);
    const namesIn = (text: string) =>
      ids.filter((id) => new RegExp(`(?<![\\w:])${id.replace(":", "\\:")}(?![\\w:])`).test(text));

    const offences: string[] = [];
    for (const file of files) {
      const text = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
      // Three or more gate commands INVOKED within a few lines of each other: a list
      // somebody is meant to run, which is the thing that must exist exactly once.
      //
      // A sliding window rather than a fenced block, and that is not a stylistic
      // choice. The first version of this scan parsed ``` fences, and the sabotage
      // that planted a twelfth copy PASSED: the copy went inside the merge-request
      // template, which is itself inside a ```markdown fence, and the nested opener
      // ended the outer block before the commands. The guard was green because it had
      // stopped reading, which is the exact defect this lane exists to remove.
      const lines = text.split("\n");
      for (let at = 0; at < lines.length; at += 1) {
        const window = lines.slice(at, at + 8).join("\n");
        const invoked = new Set(
          [...window.matchAll(/npm (?:run ([a-z0-9:_-]+)|(test)\b)/g)]
            .map((match) => match[1] ?? match[2]!)
            .filter((id) => ids.includes(id)),
        );
        if (invoked.size >= 3) {
          offences.push(`${file}:${at + 1}: a runnable list of ${[...invoked].join(", ")}`);
          at += 8;
        }
      }
      // A line that calls itself a gate and then enumerates.
      text.split("\n").forEach((line, index) => {
        if (!/gate/i.test(line)) return;
        const named = namesIn(line);
        if (named.length >= 3) offences.push(`${file}:${index + 1}: ${named.join(", ")}`);
      });
    }

    // The scanner, proven on a planted copy before its silence is believed — and
    // planted in the nested-fence position that defeated the first version of it.
    const planted = [
      "```markdown",
      "## Checklist",
      "- [ ] Green gate:",
      "```bash",
      "npm run typecheck && npm run lint && npm run build",
      "```",
    ].join("\n");
    const plantedLines = planted.split("\n");
    let plantedHits = 0;
    for (let at = 0; at < plantedLines.length; at += 1) {
      const window = plantedLines.slice(at, at + 8).join("\n");
      const invoked = new Set(
        [...window.matchAll(/npm (?:run ([a-z0-9:_-]+)|(test)\b)/g)].map((m) => m[1] ?? m[2]!),
      );
      if (invoked.size >= 3) plantedHits += 1;
    }
    expect(
      plantedHits,
      "the scanner cannot see a copy nested inside another fence",
    ).toBeGreaterThan(0);

    expect(
      offences,
      "a document is listing the gate's commands again. There is one list, in " +
        "`scripts/gate/definition.ts`; point the reader at `npm run gate` instead. Eleven " +
        "copies existed when #698 was fixed and not one of them was complete — the harm is " +
        "not the duplication, it is that every copy is shorter than the gate and reads as " +
        "authoritative (#698)",
    ).toEqual([]);
  });
});
