import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";

/**
 * A grant is not read without its expiry (#150).
 *
 * Time-bounded grants have the shape that keeps catching this codebase out: a
 * new column whose meaning lives in every read rather than in one write. Nine
 * places resolve authority from a role assignment or a membership, and eight of
 * them had to start filtering on a date. The ninth — the invalidation list —
 * must NOT, and that is exactly why a rule beats a checklist: the difference
 * between "forgot" and "decided" is invisible unless somebody writes it down.
 *
 * The rule: a function that reads `roleAssignment` or `membership` rows must
 * take the expiry into account, or be listed below with the reason it does not.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");

/**
 * How a read declares that it has taken the expiry into account.
 *
 * The HELPERS, not a mention of `expiresAt`. A read could otherwise select the
 * column and never look at it, which is the "a parameter is not a control"
 * defect the sibling rule had to add a second check to catch.
 */
const EXPIRY_AWARE =
  /liveGrantFilter\(|UNBOUNDED_GRANT|includeExpired|isExpired\(|effectiveStatus\(/;

/**
 * …and the helper reached through a NAME defined in the same file (#1078).
 *
 * 🔴 A textual scan cannot see a filter that has been given a name. #1078
 * extracted a triplicated guard into one function and moved its
 * `...UNBOUNDED_GRANT` spread into a module-level `FLOOR_GRANT` const — the read
 * was as expiry-aware as it had ever been, and this rule reported it as
 * unfiltered, because the token had left the block.
 *
 * The answer is not to declare it deliberately unfiltered, which would be a lie
 * written into a registry of reasons, and not to put the token back in a comment,
 * which is the guard agreeing with a word. A block is expiry-aware if it
 * references a const **defined in the same file** whose own definition is. Same
 * file only: a name resolved across modules is a name this scan cannot check,
 * and an exemption that can be granted from anywhere is not an exemption.
 */
function expiryAwareNames(source: string): string[] {
  const names: string[] = [];
  const pattern = /^const\s+(\w+)\s*=\s*\{([\s\S]*?)^\}/gm;
  for (const match of source.matchAll(pattern)) {
    if (EXPIRY_AWARE.test(match[2]!)) names.push(match[1]!);
  }
  return names;
}

function accountsForExpiry(file: string, block: string, source: string): boolean {
  if (EXPIRY_AWARE.test(block)) return true;
  void file;
  return expiryAwareNames(source).some((name) =>
    // Named, or spread: `...NAME` is the same const, `other.NAME` is not.
    new RegExp(`(?:(?<![\\w.])|(?<=\\.{3}))${name}(?![\\w])`).test(block),
  );
}

/**
 * Reads that deliberately see expired grants, each with its reason. Keyed
 * `file → function`, so a rename re-opens the question.
 */
const DELIBERATELY_UNFILTERED: Record<string, string> = {
  "actor.ts → colleaguesAmong":
    "how an organisation reads the name of somebody it gave a role, on what they did while they " +
    "held it (#222): an expired membership still names their work. It grants nothing.",
  // --- #181: departments read a membership to SAY what state it is in -------
  "department.repository.ts → findOrganizationMembership":
    "adding a person to a department reads their membership to refuse anything but an ACTIVE, " +
    "unexpired one; the service applies `effectiveStatus` to the row, which is the expiry check, " +
    "so an expired membership is refused with its reason rather than looking like no membership.",
  "department.repository.ts → findOrganizationMemberships":
    "the member list shows each member's membership as `effectiveStatus` computes it, EXPIRED " +
    "included, so an operator can see why a member is not in force. It grants nothing: the reach " +
    "read is `findDepartmentIdsOf`, which filters on the expiry.",
  // --- M81 T81.12: a merge refuses on the safe side of an expiry -------------
  // The read moved out of `absorb.ts → refuseAdministrators` with the M81
  // review's A5, which asks the same question of a session hand-off.
  "role-holder.ts → holdsARole":
    "an account with ANY role assignment is not merged, a lapsed one included: the grant is the " +
    "trace that the account was staff, and a merge that waited for a grant to lapse would be a " +
    "way to end a staff account, or to hand its rows to a customer, by patience. The session " +
    "hand-off reads it the same way (review A5): a lapsed grant is renewed by one write, and a " +
    "code issued in between would open the panel's account from a chat link.",
  "role-holder.ts → holdsNoRole":
    "the same rule as `holdsARole`, as a query, read by the broadcast audiences (review Q7): an " +
    "account with any assignment, a lapsed one included, is not a customer an announcement to " +
    "every account is for. Read otherwise than `holdsARole`, an account would be refused a merge " +
    "as staff and sent a customer's broadcast in the same week.",
  "absorb.ts → refuseAcrossOrganizations":
    "the two accounts' memberships are compared as sets, expired ones included: an organisation " +
    "that once admitted an account still holds rows about it, and a merge across organisations " +
    "is refused whether or not the membership is current.",
  // --- the row is the SUBJECT of the operation, not a source of authority ---
  "role.repository.ts → userIdsWithRole":
    "the invalidation list. An expired holder may still have a warm cache entry, and skipping " +
    "them would leave exactly the stale answer the bust exists to remove.",
  "last-administrator.ts → lockOrganizationsOfRole":
    "which organisations to lock before a role is changed (#301), a lapsed membership's included: " +
    "it only locks one more. Who administers them is `administeredAmong`, undated grants only.",
  "last-administrator.ts → assertNotLastOrganizationAdmin":
    "which organisations to lock before an account is closed (#301), a lapsed membership's " +
    "included: it only locks one more. The decision is `administeredAmong`, undated grants only.",
  "role-admin.service.ts → readUserRoles":
    "the administration surface. A panel that cannot show 'expired last Tuesday' leaves an " +
    "operator staring at somebody who quietly lost access for no visible reason.",
  "role-admin.service.ts → setRoleAssignmentExpiry":
    "it READS the assignment in order to bound it. Filtering out an expired grant would make " +
    "'extend this contractor by a month' fail for exactly the people who need it.",
  "role-admin.service.ts → deleteRoleForAdmin":
    "collects every holder of a role about to be deleted, so their cached answer can be busted " +
    "and their entry restrictions moved. An expired holder still has both.",
  "role-admin.service.ts → countRoleHolders":
    "how many grants a deletion would take away, `deleteRoleForAdmin`'s refusal. A lapsed grant " +
    "or membership is still a row that names the role and can be extended, so it counts; an " +
    "invitation past its date can never be accepted, and is filtered out.",
  "role-admin.service.ts → setUserRoles":
    "replaces the set. `skipDuplicates` leaves existing rows alone, which is what preserves an " +
    "expiry already set on one; the read is of the roles, not of who may act.",
  "export-bundle.ts → buildExportBundle":
    "the person's own data export (#547). It answers 'what does this instance hold about me', " +
    "and a grant that lapsed last month is still held — hiding it would make the export less " +
    "complete than the record it is supposed to reproduce. Each entry carries its `expiresAt`, " +
    "so the reader can tell a live grant from a spent one.",
  "grant-sweep.service.ts → sweepExpiredGrants":
    "the sweep. It exists to find expired rows, so filtering them out would make it a no-op.",
  "accounts.ts → grantSystemRoles":
    "bootstrap asks whether the first owner holds the role at all (M71 T71.6), as a demo " +
    "recipe's grant does for its account (T71.8). A (user, role) " +
    "pair is unique whatever its expiry, so a lapsed grant is made permanent rather than " +
    "duplicated; the read decides what to write, never what anybody may do.",
  "membership-admin.service.ts → *":
    "the administration surface for memberships. Every read here either shows an operator the " +
    "rows as they stand — expiries included — or is the write that sets one. The RESOLUTION " +
    "path is `membership.service.ts`, and that one narrows.",
  "invitation.service.ts → *":
    "invitations create memberships; they do not read one to decide what somebody may do. The " +
    "invitation's own `expiresAt` is a separate credential expiry, enforced there.",
};

function sourceFiles(dir = join(REPO_ROOT, "src"), out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") sourceFiles(p, out);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(relative(REPO_ROOT, p));
    }
  }
  return out;
}

/** The two delegates that carry a grant, and the nested-relation forms of each. */
const GRANT_READ =
  /\.(roleAssignment|membership)\.(findMany|findFirst|findUnique|findUniqueOrThrow|count|aggregate|groupBy)|roleAssignments:\s*\{|memberships:\s*\{/;

describe("a grant is not read without its expiry (#150)", () => {
  const FILES = sourceFiles();

  it("scans the whole source tree, so the rule below is not vacuous", () => {
    expect(FILES.length).toBeGreaterThan(300);
    expect(FILES.every((f) => !f.startsWith("src/generated/"))).toBe(true);
  });

  function grantReads(): { file: string; name: string; source: string }[] {
    const out: { file: string; name: string; source: string }[] = [];
    for (const file of FILES) {
      const source = readFileSync(join(REPO_ROOT, file), "utf8");
      if (!GRANT_READ.test(source)) continue;
      for (const block of functionBlocks(source)) {
        if (GRANT_READ.test(block.source)) {
          out.push({ file, name: block.name, source: block.source });
        }
      }
    }
    return out;
  }

  function exemptionFor(file: string, fn: string): string | undefined {
    const base = file.slice(file.lastIndexOf("/") + 1);
    return DELIBERATELY_UNFILTERED[`${base} → ${fn}`] ?? DELIBERATELY_UNFILTERED[`${base} → *`];
  }

  it("finds the reads it is supposed to police", () => {
    const reads = grantReads();
    // If this ever drops to a handful, the regex has stopped matching and the
    // rule below is agreeing with everything.
    expect(reads.length).toBeGreaterThan(8);
    expect(
      reads.some(
        (r) => r.file.endsWith("capability-resolver.ts") || r.file.endsWith("role.repository.ts"),
      ),
    ).toBe(true);
  });

  it("every read either filters on the expiry or says why it does not", () => {
    const offenders = grantReads().filter(
      (r) =>
        !accountsForExpiry(r.file, r.source, readFileSync(join(REPO_ROOT, r.file), "utf8")) &&
        !exemptionFor(r.file, r.name),
    );
    const report = offenders.map((r) => `  ${r.file} → ${r.name}`).join("\n");
    expect(
      offenders.map((r) => `${r.file} → ${r.name}`),
      offenders.length === 0
        ? ""
        : `${offenders.length} read(s) of a grant do not take its expiry into account.\n` +
            "Spread `liveGrantFilter()` into the where clause, or add the function to " +
            "DELIBERATELY_UNFILTERED in this file WITH the reason it must see expired rows.\n" +
            report,
    ).toEqual([]);
  });

  it("every exemption still names a real read — a stale one is a hole in the rule", () => {
    const present = new Set(
      grantReads().flatMap((r) => {
        const base = r.file.slice(r.file.lastIndexOf("/") + 1);
        return [`${base} → ${r.name}`, `${base} → *`];
      }),
    );
    const stale = Object.keys(DELIBERATELY_UNFILTERED).filter((key) => !present.has(key));
    expect(stale).toEqual([]);
  });
});
