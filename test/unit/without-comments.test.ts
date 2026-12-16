import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { REPO_ROOT, withoutComments } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * The comment stripper a dozen textual rules share (#831, W7.26).
 *
 * It used to be two `replace` passes — block comments, then line comments — and
 * a **comment could open one**. A slash-star inside a line comment or a string
 * literal started a block the author never started, and the sweep lost every
 * line up to the next star-slash in the file. A rule that cannot see a line
 * reports it clean, so this is the shape where a green is worth nothing.
 *
 * The cases below are the ones that actually occur in `src/`: a glob in a line
 * comment, a URL in a string, an escaped slash inside a regular expression, and
 * a template literal holding a substitution. Each is asserted from both sides —
 * the code survives, the prose does not — because a stripper that removed
 * nothing would pass every "the code survives" assertion on its own.
 */
describe("withoutComments keeps code a comment could have swallowed", () => {
  it("a glob inside a LINE comment does not open a block comment", () => {
    const source = [
      "// an exact rule edited into `/old/*`, or a pattern",
      "const matchKind = input.matchKind ?? row.matchKind;",
      "/** a real doc comment */",
      "const kept = true;",
    ].join("\n");
    const code = withoutComments(source);
    expect(code).toContain("?? row.matchKind");
    expect(code).toContain("const kept = true;");
    expect(code).not.toContain("an exact rule edited");
    expect(code).not.toContain("a real doc comment");
  });

  it("a glob inside a STRING does not open one either", () => {
    const source = [
      'const rule = "PUT /admin/order-workflow/*";',
      "const after = prisma.order.update({ where });",
    ].join("\n");
    const code = withoutComments(source);
    expect(code).toContain('"PUT /admin/order-workflow/*"');
    expect(code).toContain("prisma.order.update");
  });

  it("a URL in a string is not a line comment", () => {
    const code = withoutComments('const base = "https://example.test/x"; const after = 1;');
    expect(code).toContain("https://example.test/x");
    expect(code).toContain("const after = 1;");
  });

  it("an escaped slash inside a regular expression is not a comment", () => {
    const source = "const RE = /https?:\\/\\//u;\nconst after = 2;";
    const code = withoutComments(source);
    expect(code).toContain("const after = 2;");
    expect(code).toContain("https?:");
  });

  it("a regular expression after `return` is not a division", () => {
    // Written sixteen times in this repository. Read as a division, the pattern
    // is scanned as code — and a pattern holding a slash-slash would then eat
    // the rest of its line, which is the bug this file exists to remove.
    const code = withoutComments(
      "function f(s) {\n  return /https:\\/\\//.test(s);\n}\nconst after = 4;",
    );
    expect(code).toContain("const after = 4;");
    expect(code).toContain(".test(s)");
  });

  it("a division is still a division", () => {
    const code = withoutComments("const half = total / 2;\nconst rest = total / 3; // gone");
    expect(code).toContain("total / 2");
    expect(code).toContain("total / 3");
    expect(code).not.toContain("gone");
  });

  it("a template literal, its substitution and a template nested inside it", () => {
    const source =
      "const q = `bulk.${resource}.${def.action}`;\n" +
      "const n = `outer ${flag ? `inner // not a comment` : `other`} end`;\n" +
      "const after = 3;";
    const code = withoutComments(source);
    expect(code).toContain("${resource}");
    expect(code).toContain("inner // not a comment");
    expect(code).toContain("const after = 3;");
  });

  it("🔴 the case in the repository, end to end", () => {
    // The file that made this measurable: 65 lines of `updateRedirect`
    // disappeared behind a comment two lines above them.
    const source = readFileSync(join(REPO_ROOT, "src/services/seo/redirect.service.ts"), "utf8");
    const code = withoutComments(source);
    expect(code, "the merge the sweep has to see").toContain("?? row.matchKind");
    expect(code, "the write below it").toContain("prisma.redirect.update");
    expect(code, "and the prose above it is still gone").not.toContain(
      "is the same defect arriving",
    );
  });

  it("🔴 nothing in the suite goes back to stripping comments with two replaces", () => {
    // The repair is only worth its diff if the next person cannot re-introduce
    // it by copying a neighbour — which is exactly how sixteen files came to
    // share one blind spot. The idiom is named rather than the behaviour,
    // because the behaviour is what this file already measures above.
    const files = execFileSync("git", ["ls-files", "test/**/*.ts"], { encoding: "utf8" })
      .split("\n")
      .filter((path) => path.endsWith(".ts") && path !== "test/unit/without-comments.test.ts");
    const offenders = files.filter((file) =>
      readFileSync(join(REPO_ROOT, file), "utf8").includes(String.raw`/\/\*[\s\S]*?\*\//g`),
    );
    expect(
      offenders,
      "a test strips comments with a block-comment regex of its own. Use `withoutComments` from " +
        "`test/endpoint/_meta/org-scope-predicates.ts`: the two-pass version runs the BLOCK pass " +
        "first, so a slash-star inside a line comment or a string opens a comment the author " +
        "never opened.\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
    expect(files.length, "the sweep found no test files at all").toBeGreaterThan(100);
  });

  it("🔴 the positive control — the old two-pass strip loses that code", () => {
    // Without this, every assertion above could be satisfied by a stripper that
    // removed nothing at all, and the repair would be unfalsifiable.
    const source = readFileSync(join(REPO_ROOT, "src/services/seo/redirect.service.ts"), "utf8");
    const twoPass = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(twoPass).not.toContain("?? row.matchKind");
    expect(twoPass).not.toContain("prisma.redirect.update");
  });
});
