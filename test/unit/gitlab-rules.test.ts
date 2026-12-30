import { describe, expect, it } from "vitest";
import { evaluate, globMatches } from "../helpers/gitlab-rules.js";

/**
 * The evaluator `project-ci-template.test.ts` holds a project's GitLab
 * pipeline by, against the cases GitLab documents.
 */

describe("the evaluator", () => {
  it("reads GitLab's operators, with && binding tighter than ||", () => {
    const vars = { A: "x", B: "y" };
    expect(evaluate('$A == "x" || $B == "z" && $A == "q"', vars)).toBe(true);
    expect(evaluate('($A == "x" || $B == "z") && $A == "q"', vars)).toBe(false);
    expect(evaluate("$MISSING", vars)).toBe(false);
    expect(evaluate("$MISSING == $ALSO_MISSING", vars)).toBe(true);
    expect(evaluate("$A =~ /^x$/", vars)).toBe(true);
    expect(evaluate("$MISSING =~ /.*/", vars)).toBe(false);
  });

  it("matches `changes` globs as GitLab does: `**/` any depth, none included; `*` inside one", () => {
    expect(globMatches("src/**/*", "src/a.ts")).toBe(true);
    expect(globMatches("src/**/*", "src/a/b/c.ts")).toBe(true);
    expect(globMatches("src/**/reference-data.ts", "src/reference-data.ts")).toBe(true);
    expect(globMatches("src/**/reference-data.ts", "src/x/y/reference-data.ts")).toBe(true);
    expect(globMatches("src/**/reference-data.ts", "src/x/reference-data.test.ts")).toBe(false);
    expect(globMatches("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(globMatches("Dockerfile", "docs/Dockerfile")).toBe(false);
    expect(globMatches("package-lock.json", "package-lock.json")).toBe(true);
  });
});
