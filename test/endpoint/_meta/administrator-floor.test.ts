import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";

/**
 * Every path that can remove an administrator takes the floor lock (#1078).
 *
 * ## The rule
 *
 * The instance must always have somebody who can administer it. Two guards
 * answer that question — `administratorFloorRefusal` over the `users` rows and
 * `assertFloorSurvives` over the grants — and **both are counts**. A count
 * cannot serialise itself: under READ COMMITTED every concurrent caller counts
 * the same population, every one passes, and every one writes. Measured before
 * the repair: eight concurrent demotions of eight administrators left zero, and
 * the guard then refused every attempt to promote somebody back.
 *
 * So the rule is mechanical: **a block that asks either question must have
 * taken `lockAdministratorFloor` first.** Not "should"; a path that skips it is
 * not slightly weaker, it is the whole defect, because it never waits for the
 * paths that do.
 *
 * ## Why a scan and not a code review
 *
 * The rule was already broken by duplication once. The `users` half was written
 * out three times, identically, and the grant half is four call sites in one
 * service. Seven places to remember is a rule that will be forgotten, and the
 * failure is silent: the code compiles, every sequential test passes, and the
 * instance locks itself out on a day somebody double-clicks.
 */

const GUARDS = ["administratorFloorRefusal(", "assertFloorSurvives("] as const;
const LOCK = "lockAdministratorFloor(";

function sourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "src"], { cwd: process.cwd(), encoding: "utf8" })
    .trim()
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.includes(".test.") && !f.startsWith("src/generated/"));
}

/** `file :: function` for every block that asks whether the floor survives. */
function askers(): string[] {
  const found: string[] = [];
  for (const file of sourceFiles()) {
    const source = readFileSync(file, "utf8");
    if (!GUARDS.some((guard) => source.includes(guard))) continue;
    for (const block of functionBlocks(source)) {
      // The guards' own definitions ask nothing; they answer.
      if (block.name === "administratorFloorRefusal" || block.name === "assertFloorSurvives") {
        continue;
      }
      if (GUARDS.some((guard) => block.source.includes(guard)))
        found.push(`${file} :: ${block.name}`);
    }
  }
  return found.sort();
}

function locks(entry: string): boolean {
  const [file, name] = entry.split(" :: ");
  const block = functionBlocks(readFileSync(file!, "utf8")).find((b) => b.name === name);
  return block !== undefined && block.source.includes(LOCK);
}

describe("the administrator floor is locked before it is counted (#1078)", () => {
  const found = askers();

  it("every path that asks whether the floor survives has taken the lock", () => {
    const unlocked = found.filter((entry) => !locks(entry));
    expect(
      unlocked,
      "These blocks decide whether removing an administrator is safe, from a COUNT, without " +
        `taking \`${LOCK}\` first. Two of them running at once both count the same population and ` +
        "both write, and the instance is left with nobody who can undo it:\n\n" +
        `${unlocked.map((u) => `  ${u}`).join("\n")}\n`,
    ).toEqual([]);
  });

  it("🔴 the scan still finds the paths it is about", () => {
    // Non-vacuity, and it is not hypothetical here: `functionBlocks` returning
    // an empty list for a module reports zero offenders with total confidence,
    // and the clause above passes. The members rather than the number, so a
    // repair that removes a path is a visible edit and a new path is a failure.
    expect(
      found,
      "The scan found a different set of floor-deciding paths than the one this rule was " +
        "written over. A new one must take the lock; a missing one means the splitter stopped " +
        "seeing the file, which is the way this check goes quietly green.",
    ).toEqual([
      "src/repositories/user/user.repository.ts :: adminFloorRefusalFor",
      "src/repositories/user/user.repository.ts :: deactivateUserIfAllowed",
      "src/repositories/user/user.repository.ts :: demoteAdminIfAllowed",
      "src/repositories/user/user.repository.ts :: softDeleteUserIfAllowed",
      "src/services/authz/role-admin.service.ts :: deleteRoleForAdmin",
      "src/services/authz/role-admin.service.ts :: setRoleAssignmentExpiry",
      "src/services/authz/role-admin.service.ts :: setRoleCapabilities",
      "src/services/authz/role-admin.service.ts :: setUserRoles",
    ]);
  });
});
