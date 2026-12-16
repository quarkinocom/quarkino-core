import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { generateStorefrontKey } from "../../src/services/organization/storefront-key.service.js";

/**
 * A test's storefront key comes from the generator (#1329).
 *
 * Four fixtures wrote their own, as `sf_` and three ids of
 * `Math.random().toString(36).slice(2, 10)`. That id is eight characters
 * unless the number's base-36 form is shorter, which it is about five times in
 * a million; the key was then under the resolver's 24, refused as
 * `storefront.unknown_key` before any lookup, and the test read a 400's body
 * as a search result. Seen once on the runner, and never twice in a row.
 */

const tracked = (pattern: string): string[] =>
  execFileSync("git", ["grep", "-l", "-F", pattern, "--", "test"], { encoding: "utf8" })
    .split("\n")
    .filter((file) => file !== "" && file !== "test/unit/storefront-key-fixtures.test.ts");

describe("a test's storefront key", () => {
  it("is never assembled from interpolated parts", () => {
    let files: string[] = [];
    try {
      files = tracked("`sf_${");
    } catch {
      // `git grep` exits 1 where nothing matches.
    }
    // A literal of a fixed shape (`sf_${"x".repeat(24)}`) is a key that resolves to nothing, said on purpose.
    const assembled = files.filter((file) =>
      execFileSync("git", ["grep", "-h", "-F", "`sf_${", "--", file], { encoding: "utf8" })
        .split("\n")
        .some((line) => line.includes("`sf_${") && !line.includes('`sf_${"')),
    );
    expect(assembled, "use generateStorefrontKey()").toEqual([]);
  });

  it("the id those fixtures used is not of one length, and the generator's key is", () => {
    // 0.5 is "i" in base 36: the shortest case of what the fixtures sliced.
    expect((0.5).toString(36).slice(2, 10)).toHaveLength(1);
    for (let i = 0; i < 2000; i++) {
      expect(generateStorefrontKey()).toMatch(/^sf_[A-Za-z0-9_-]{24}$/);
    }
  });
});
