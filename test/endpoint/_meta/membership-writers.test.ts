import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Who may create a membership (#306, #182 T1).
 *
 * `kernel.members` (`src/services/organization/person-relations.ts`) ties a
 * person to an organisation by an ACTIVE membership, and so lets that
 * organisation's operators see them and open a ticket in their name. It may,
 * because a membership is written in two places only, and neither is an
 * operator's act:
 *
 * - `acceptInvitation`, signed in as the invited person: their own act;
 * - the baseline's trigger that enrols each new account in the root
 *   organisation, which `kernel.members` leaves out.
 *
 * A third writer (an admin route that adds a member, a recipe, a raw INSERT)
 * would let an operator make the relation `person-reach.ts` forbids. This test
 * fails when one appears; the fix is to make `kernel.members` ask for the
 * person's own act, not to list the new writer here.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");

/** The writers `kernel.members` counts on, `file → why`. */
const ALLOWED: Record<string, string> = {
  "src/services/organization/invitation.service.ts":
    "acceptInvitation: the invited person, signed in, accepts their own invitation.",
  "prisma/migrations/00000000000000_baseline/migration.sql":
    "the trigger that enrols each new account in the root organisation, which kernel.members excludes.",
};

/** A Prisma create of a membership, top-level or nested, or a raw INSERT. */
const WRITES = [
  /\bmemberships?\s*\.\s*(?:create|createMany|createManyAndReturn|upsert)\s*\(/,
  /\bmemberships?\s*:\s*\{\s*(?:create|createMany|connectOrCreate|upsert)\b/,
  /INSERT\s+INTO\s+"?memberships"?/i,
];

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "node_modules" || name === "generated") continue;
    if (statSync(path).isDirectory()) filesUnder(path, out);
    else if (/\.(ts|sql)$/.test(name)) out.push(path);
  }
  return out;
}

describe("who may create a membership (#306 kernel.members)", () => {
  it("only the invitation's acceptance and the root's enrolment trigger write one", () => {
    const writers = ["src", "scripts", "prisma/migrations"]
      .flatMap((dir) => filesUnder(join(REPO_ROOT, dir)))
      .filter((file) => WRITES.some((pattern) => pattern.test(readFileSync(file, "utf8"))))
      .map((file) => relative(REPO_ROOT, file));
    const unexpected = writers.filter((file) => !(file in ALLOWED));
    expect(
      unexpected,
      "a new place writes a membership. kernel.members counts every ACTIVE membership as the " +
        "person's own act (accepting an invitation); a membership an operator can write would let " +
        "them make the relation that opens a person to their organisation. Make kernel.members ask " +
        "for the person's act instead of listing this file",
    ).toEqual([]);
    // A writer that is gone leaves a stale reason behind.
    expect(Object.keys(ALLOWED).filter((file) => !writers.includes(file))).toEqual([]);
  });
});
