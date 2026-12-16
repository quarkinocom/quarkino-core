import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * A password is written in exactly one way (M34 T34.4c).
 *
 * The policy is only a policy while every write goes through it. A caller that
 * reaches for `hashPassword` directly gets a perfectly valid argon2 hash and
 * skips the length rule, the character classes, the breach list and the reuse
 * window — silently, and with no test failing, because the password it set
 * works fine.
 *
 * So the rule is mechanical rather than remembered: only `password-policy.ts`
 * calls `hashPassword`, and everything else calls `acceptPassword`. This is the
 * same shape as `role-writes.test.ts`, and for the same reason — a discipline
 * enforced by one file is a discipline that survives the person who wrote it.
 */

/**
 * Modules allowed to hash a password directly, with the reason.
 *
 * Adding one is a claim that gets checked: the second test below requires each
 * to be the policy itself or to explain why the policy cannot apply.
 */
const HASHERS: Readonly<Record<string, string>> = {
  "src/utils/password.ts": "the argon2 wrapper itself — it IS `hashPassword`.",
  "src/services/auth/password-policy.ts":
    "the policy. Every other caller goes through `acceptPassword` here, which checks the rules " +
    "and records the history before hashing.",
};

const HASH_CALL = /\bhashPassword\s*\(/g;

function offenders(): string[] {
  const files = execFileSync("git", ["ls-files", "src"], { cwd: process.cwd(), encoding: "utf8" })
    .split("\n")
    .filter(
      (f) =>
        f.endsWith(".ts") &&
        !f.endsWith(".test.ts") && // a test of the hasher is not a caller of it
        !f.startsWith("src/generated/"),
    );

  const hits: string[] = [];
  for (const file of files) {
    if (file in HASHERS) continue;
    for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
      // The import line names it without calling it; only a CALL bypasses.
      if (line.trimStart().startsWith("import ")) continue;
      if (HASH_CALL.test(line)) hits.push(`  ${file}:${index + 1}`);
      HASH_CALL.lastIndex = 0;
    }
  }
  return hits;
}

describe("every password write goes through the policy (M34 T34.4c)", () => {
  it("nothing hashes a password behind the policy's back", () => {
    const hits = offenders();
    expect(
      hits,
      "These hash a password directly, which skips the length rule, the character classes, the " +
        "breach list and the reuse window — silently, because the password they set works fine. " +
        `Call \`acceptPassword\` in src/services/auth/password-policy.ts instead:\n${hits.join("\n")}`,
    ).toEqual([]);
  });

  it("the policy really does hash, and really does check first", () => {
    const source = readFileSync("src/services/auth/password-policy.ts", "utf8");
    // Not vacuous: the designated writer must actually be the writer.
    expect(source.match(HASH_CALL)?.length ?? 0).toBeGreaterThan(0);
    // And the check must come before it, or the door is decorative.
    expect(source.indexOf("assertPasswordAcceptable")).toBeLessThan(
      source.lastIndexOf("hashPassword("),
    );
  });

  it("gives a reason for every exemption", () => {
    for (const [file, reason] of Object.entries(HASHERS)) {
      expect.soft(reason.length, file).toBeGreaterThan(20);
    }
  });
});
