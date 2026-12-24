import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";

/**
 * Role data is written in exactly one place (M33 T33.1c).
 *
 * Every write to a role, a grant or an assignment has to bust the capability
 * cache for the users whose answer changed — and a cache busted from six call
 * sites is a cache that will one day be busted from five. A stale positive
 * there is not a slow page, it is a revoked admin who keeps working.
 *
 * So rather than remembering, the rule is mechanical: only
 * `role-admin.service.ts` writes these models. Reads are free anywhere.
 */

/**
 * The modules allowed to write role data, each with the reason.
 *
 * The rule is not "one file" for its own sake — it is "every writer busts the
 * cache for the users whose answer changed". The second test below enforces
 * exactly that on each writer, so adding one here is a claim that gets checked
 * rather than an escape hatch.
 */
const WRITERS: Readonly<Record<string, string>> = {
  "src/services/authz/role-admin.service.ts":
    "the admin surface: every role, grant and assignment change an operator makes.",
  "src/services/authz/grant-sweep.service.ts":
    "the expired-grant sweep (#150). It removes rows that already confer nothing — the read " +
    "paths stopped honouring them at their expiry — and it busts each affected user, so the " +
    "property this rule protects holds. It cannot live in the admin service: it acts as the " +
    "system on a schedule, with no actor and no guards to apply.",
  "src/services/authz/reference-data.ts":
    "the system roles as reference data (M71 T71.3): every install and upgrade reconciles their " +
    "grants with the code. It acts as the system, with no actor, and busts each changed role's " +
    "holders in `afterCommit`, once the rows are committed.",
  "src/data/bootstrap/accounts.ts":
    "the instance's first owner and install tier, given `super_admin` and `developer` once, at " +
    "bootstrap (M71 T71.6), and a demo recipe's account its system role (T71.8). There is no " +
    "actor to run the admin service's guards for: nobody administers the instance yet, and a " +
    "recipe runs as the system. Each account is busted after its transaction commits.",
};

/**
 * A write to role data, through ANY client (#986).
 *
 * 🔴 This was `prisma\.` and nothing else. Six of the nine writes in
 * `role-admin.service.ts` go through a transaction client — `tx.roleAssignment
 * .deleteMany(...)` inside `prisma.$transaction` — so the scan below could see
 * three of them, and a service elsewhere writing role data inside a
 * transaction was invisible to the rule whose whole purpose is to find one.
 *
 * Widening it costs nothing: measured across every tracked file in `src/`, the
 * narrow pattern and the wide one both find zero offenders outside the declared
 * writers. It was a hole with nothing in it, which is the only kind worth
 * closing quietly.
 */
// A call, not a mention: a message key such as `kernel_audit.role.create` names
// the audit action and writes nothing (#20 D14).
const WRITE_CALL =
  /\b\w+\.(role|roleCapability|roleAssignment)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/g;

/** A capability-cache bust, as a call rather than as a mention. */
const BUST_CALL = /\b(invalidateUser|invalidateRole)\(/;

/**
 * The write-carrying functions that deliberately do NOT bust, each with why.
 *
 * Keyed `file → function`, so a rename or a move re-opens the question rather
 * than silently carrying the exemption along — the same discipline the scope
 * registry next door applies.
 */
const WRITES_WITHOUT_BUST: Readonly<Record<string, string>> = {
  "src/services/authz/role-admin.service.ts → createRoleForAdmin":
    "a role that has just been created has no holders, so there is no cached answer anywhere to " +
    "change. The capabilities it is created WITH are part of the same insert, and the first user " +
    "to be given the role is given it through `setUserRoles`, which busts.",
  "src/services/authz/role-admin.service.ts → claimRole":
    "it moves the role's `updated_at` and nothing else, to claim the version a change is based on " +
    "(#95); both of its callers bust the role after their transaction, `invalidateRole`.",
  // Found by #1320: the store's members belonged to no block at all, so the
  // rule never asked about either write.
  "src/services/authz/reference-data.ts → roleStore.create":
    "a system role the sync has just created has no holders, so no cached answer changes: " +
    "`createRoleForAdmin`'s reason, for the install.",
  "src/services/authz/reference-data.ts → roleStore.update":
    "the bust is the store's own `afterCommit`, two members below, which the sync calls with the " +
    "updated keys once its transaction has committed; `reconcileGrants` below says why not inside.",
  "src/services/authz/reference-data.ts → reconcileGrants":
    "called only from the roles store's `update`, inside the sync's transaction. The bust is the " +
    "store's `afterCommit`, which the sync calls once that transaction has committed: a bust " +
    "inside it would let a request that read between the two cache the old grants again. " +
    "`reference-data-kernel.test.ts` proves a holder's answer changes.",
  "src/data/bootstrap/accounts.ts → grantSystemRoles":
    "called only inside a transaction: bootstrap's (M71 T71.6), or `grantSystemRolesNow`'s for a " +
    "demo recipe's account (T71.8). Each caller busts its accounts once it commits, for the same " +
    "reason the sync's `afterCommit` does: a bust inside would let a read between the two cache " +
    "the old answer. `bootstrap.test.ts` proves an account resolved before bootstrap answers " +
    "with its new role after it.",
};

function offenders(): string[] {
  const files = execFileSync("git", ["ls-files", "src"], { cwd: process.cwd(), encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith(".ts"));

  const hits: string[] = [];
  for (const file of files) {
    if (file in WRITERS) continue;
    for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
      const found = line.match(WRITE_CALL);
      if (found) hits.push(`  ${file}:${index + 1}  ${found.join(", ")}`);
    }
  }
  return hits;
}

describe("only one module writes role data (M33 T33.1c)", () => {
  it("no service writes roles, grants or assignments behind the admin service's back", () => {
    const hits = offenders();
    expect(
      hits,
      "Role data must be written through src/services/authz/role-admin.service.ts, which busts " +
        "the capability cache for the affected users. A write elsewhere leaves a stale positive — " +
        `a revoked admin who keeps working.\n${hits.join("\n")}`,
    ).toEqual([]);
  });

  it("every designated writer really does write, and busts — the rule is not vacuous", () => {
    for (const file of Object.keys(WRITERS)) {
      const source = readFileSync(file, "utf8");
      expect.soft(source.match(WRITE_CALL)?.length ?? 0, file).toBeGreaterThan(0);
      // The property the rule exists for, checked on each writer rather than
      // assumed of the first one.
      expect.soft(source, file).toMatch(/invalidateUser|invalidateRole/);
    }
    // The admin surface busts BOTH ways: a role edit and an assignment change
    // reach different sets of users.
    const admin = readFileSync("src/services/authz/role-admin.service.ts", "utf8");
    expect(admin).toContain("invalidateRole");
    expect(admin).toContain("invalidateUser");
  });

  /**
   * 🔴 #986. The test above is a substring search over a whole FILE, and the
   * header's stated fear is "a cache busted from six call sites is a cache that
   * will one day be busted from five". Six satisfies `toMatch` exactly as well
   * as seven does, so the one degradation the rule was written to catch is the
   * one it could not see — measured by removing the bust at the end of
   * `setRoleAssignmentExpiry`, after which this file and all twenty-one
   * `_meta/` files stayed green and a single hand-written scenario in
   * `roles/grant-expiry.test.ts` was the entire defence.
   *
   * The claim is per call site; the check is now per FUNCTION, which is the
   * granularity a call site lives at and the finest one a textual scan can
   * honestly reach.
   */
  it("every function that writes role data busts in that same function (#986)", () => {
    const missing: string[] = [];
    const exercised = new Set<string>();
    let writingFunctions = 0;

    for (const file of Object.keys(WRITERS)) {
      for (const fn of functionBlocks(readFileSync(file, "utf8"))) {
        if (!new RegExp(WRITE_CALL.source).test(fn.source)) continue;
        writingFunctions += 1;
        const key = `${file} → ${fn.name}`;
        // The bust FIRST, and the exemption only when there is none — so a
        // function that starts busting leaves its exemption unexercised and the
        // staleness assertion below reports it. The other order would let a
        // declared exception outlive the reason for it, silently, which is the
        // failure mode this whole rule is about.
        if (BUST_CALL.test(fn.source)) continue;
        if (key in WRITES_WITHOUT_BUST) {
          exercised.add(key);
          continue;
        }
        missing.push(key);
      }
    }

    expect(
      missing,
      "A write to role data must bust the capability cache for the users whose answer changed, in " +
        "the function that performs it. If it genuinely cannot change any cached answer, say so in " +
        `WRITES_WITHOUT_BUST with the reason.\n${missing.join("\n")}`,
    ).toEqual([]);

    // A declared exception that no longer describes anything is the stale half
    // of the same rule: the function was renamed, moved, or now busts.
    expect(
      Object.keys(WRITES_WITHOUT_BUST).filter((key) => !exercised.has(key)),
      "an exception nothing exercised: the function was renamed, stopped writing, or now busts",
    ).toEqual([]);

    // Non-vacuity. A splitter that returned nothing, or a regex that matched
    // nothing, would satisfy every assertion above over an empty population —
    // which is exactly how this rule failed in the first place.
    expect(writingFunctions, "the scan found no writing functions at all").toBeGreaterThanOrEqual(
      7,
    );
  });
});
